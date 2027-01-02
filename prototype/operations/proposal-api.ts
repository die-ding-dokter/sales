// Development-only, tenant-scoped customer needs and safe proposal persistence.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { z, ZodError } from 'zod';
import { csvCell, hasRole, type Actor } from '../../shared/model.js';
import { assessmentSchema, catalogueItemSchema, cataloguePublishSchema, catalogueSearchSchema,
  needsCreateSchema, proposalCreateSchema, parseCatalogueCsv, businessDate, availableProduct,
  searchCatalogue, calculateProposal, ProposalRuleError, canonicalSalesCode, type CatalogueItem } from '../../shared/proposal.js';

const prefix='/api/operations/';
const idSchema=z.object({id:z.uuid()}).strict();
const empty=z.object({}).strict();
const digest=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ok=(body:unknown,status=200)=>({status,body});
const error=(code:string,status=409)=>ok({error:code},status);
class Rejected extends Error {constructor(public code:string,public status=409){super(code);}}
const demand=(condition:unknown,code:string,status=409)=>{if(!condition)throw new Rejected(code,status);};
type CustomerRow={id:string;code:string;name:string;version:number};
type State={version:number;published_at:string};
type NeedsRow={id:string;customer_id:string;customer_version:number;customer_code:string;owner_id:string;reference:string;created_at:string;assessment_json:string;request_digest:string};
type ProposalRow={id:string;customer_id:string;assessment_id:string;owner_id:string;created_by:string;reference:string;created_at:string;catalogue_version:number;request_digest:string;snapshot_json:string};
export function createSalesWorkflow(db:DatabaseSync,clock:()=>number,write:<T>(fn:()=>T)=>T){
  db.exec(`
    CREATE TABLE IF NOT EXISTS ops_catalogue_state(tenant_id TEXT PRIMARY KEY,version INTEGER NOT NULL,published_at TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id));
    CREATE TABLE IF NOT EXISTS ops_catalogue_items(tenant_id TEXT NOT NULL,sales_code TEXT NOT NULL,item_json TEXT NOT NULL,PRIMARY KEY(tenant_id,sales_code));
    CREATE TABLE IF NOT EXISTS ops_needs(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,customer_id TEXT NOT NULL REFERENCES ops_customers(id),
      customer_version INTEGER NOT NULL,customer_code TEXT NOT NULL,owner_id TEXT NOT NULL REFERENCES users(id),
      reference TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,assessment_json TEXT NOT NULL,request_id TEXT NOT NULL,request_digest TEXT NOT NULL,UNIQUE(tenant_id,request_id));
    CREATE TABLE IF NOT EXISTS ops_proposals(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,customer_id TEXT NOT NULL REFERENCES ops_customers(id),
      assessment_id TEXT NOT NULL REFERENCES ops_needs(id),owner_id TEXT NOT NULL REFERENCES users(id),created_by TEXT NOT NULL REFERENCES users(id),
      reference TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,catalogue_version INTEGER NOT NULL,request_id TEXT NOT NULL,request_digest TEXT NOT NULL,snapshot_json TEXT NOT NULL,UNIQUE(tenant_id,request_id));
    CREATE TABLE IF NOT EXISTS ops_sales_audit(sequence INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),target_id TEXT NOT NULL,action TEXT NOT NULL,at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ops_needs_customer ON ops_needs(tenant_id,customer_id);
    CREATE INDEX IF NOT EXISTS ops_proposals_customer ON ops_proposals(tenant_id,customer_id);
  `);
  const now=()=>new Date(clock()).toISOString(),today=()=>businessDate(clock());
  const customer=(id:string,tenant:string)=>{
    const row=db.prepare('SELECT id,code,name,version FROM ops_customers WHERE tenant_id=? AND id=?').get(tenant,id) as CustomerRow|undefined;
    if(!row)throw new Rejected('NOT_FOUND',404);
    return row;
  };
  const currentCustomer=(id:string,version:number,tenant:string)=>{
    const c=customer(id,tenant);
    demand(c.version===version,'STALE_CUSTOMER_VERSION');
    demand(!db.prepare("SELECT 1 FROM ops_customer_amendments WHERE tenant_id=? AND customer_id=? AND workflow_version=0 AND confirmation_status='pending'").get(tenant,id),'CUSTOMER_REVIEW_REQUIRED');
    return c;
  };
  const state=(tenant:string)=>db.prepare('SELECT version,published_at FROM ops_catalogue_state WHERE tenant_id=?').get(tenant) as State|undefined;
  const products=(tenant:string)=>(db.prepare('SELECT item_json FROM ops_catalogue_items WHERE tenant_id=?').all(tenant) as {item_json:string}[]).map(r=>catalogueItemSchema.parse(JSON.parse(r.item_json)));
  const getNeeds=(id:string,tenant:string)=>{
    const r=db.prepare('SELECT * FROM ops_needs WHERE tenant_id=? AND id=?').get(tenant,id) as unknown as NeedsRow|undefined;
    if(!r)throw new Rejected('NOT_FOUND',404);return r;
  };
  const needsView=(r:NeedsRow,admin:boolean)=>({id:r.id,customerId:r.customer_id,customerCode:r.customer_code,customerVersion:r.customer_version,reference:r.reference,createdAt:r.created_at,assessment:assessmentSchema.parse(JSON.parse(r.assessment_json)),...(admin?{ownerId:r.owner_id}:{})});
  const proposalView=(r:ProposalRow,admin:boolean)=>({id:r.id,customerId:r.customer_id,assessmentId:r.assessment_id,reference:r.reference,createdAt:r.created_at,catalogueVersion:r.catalogue_version,...JSON.parse(r.snapshot_json),...(admin?{ownerId:r.owner_id,createdBy:r.created_by}:{})});
  const audit=(a:Actor,target:string,action:string)=>db.prepare('INSERT INTO ops_sales_audit(tenant_id,actor_id,target_id,action,at) VALUES(?,?,?,?,?)').run(a.tid,a.oid,target,action,now());
  const reference=(kind:string,id:string)=>'DDD-'+kind+'-'+id.replaceAll('-','').toUpperCase();
  function handle(path:string,actor:Actor,payload:unknown){
    const admin=hasRole(actor,'Admin'),tenant=actor.tid;
    try{
      demand(hasRole(actor,'Admin','Manager','SalesRep'),'FORBIDDEN',403);
      if(path===prefix+'catalogue/status'){
        empty.parse(payload);const s=state(tenant),items=products(tenant),date=today();
        return ok({version:s?.version??0,publishedAt:s?.published_at??null,count:items.length,current:items.filter(p=>availableProduct(p,date)).length});
      }
      if(path===prefix+'catalogue/publish'){
        demand(admin,'FORBIDDEN',403);
        const {csv,expectedVersion}=cataloguePublishSchema.parse(payload);
        let items:CatalogueItem[];try{items=parseCatalogueCsv(csv);}catch(e){if(e instanceof ZodError||e instanceof ProposalRuleError)return error('INVALID_CATALOGUE',400);throw e;}
        return write(()=>{
          const last=state(tenant)?.version??0;
          demand(last===expectedVersion,'STALE_CATALOGUE');
          const version=last+1;
          db.prepare('DELETE FROM ops_catalogue_items WHERE tenant_id=?').run(tenant);
          const insert=db.prepare('INSERT INTO ops_catalogue_items(tenant_id,sales_code,item_json) VALUES(?,?,?)');
          for(const p of items)insert.run(tenant,canonicalSalesCode(p.salesCode),JSON.stringify(p));
          const at=now();
          db.prepare('INSERT INTO ops_catalogue_state VALUES(?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET version=excluded.version,published_at=excluded.published_at,actor_id=excluded.actor_id').run(tenant,version,at,actor.oid);
          audit(actor,String(version),'catalogue-published');
          return ok({version,publishedAt:at,count:items.length,current:items.filter(p=>availableProduct(p,today())).length});
        });
      }
      if(path===prefix+'needs/create'){
        const p=needsCreateSchema.parse(payload),hash=digest([actor.oid,p]);
        return write(()=>{
          const previous=db.prepare('SELECT * FROM ops_needs WHERE tenant_id=? AND request_id=?').get(tenant,p.requestId) as unknown as NeedsRow|undefined;
          if(previous){demand(previous.request_digest===hash,'REQUEST_REUSED');return ok({needs:needsView(previous,admin)});}
          const c=currentCustomer(p.customerId,p.customerVersion,tenant),id=randomUUID(),ref=reference('NA',id),at=now();
          db.prepare('INSERT INTO ops_needs VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,tenant,c.id,c.version,c.code,actor.oid,ref,at,JSON.stringify(p.assessment),p.requestId,hash);
          audit(actor,id,'needs-created');return ok({needs:needsView(getNeeds(id,tenant),admin)},201);
        });
      }
      if(path===prefix+'needs/list'){
        const {id}=idSchema.parse(payload);customer(id,tenant);
        const rows=db.prepare('SELECT * FROM ops_needs WHERE tenant_id=? AND customer_id=? ORDER BY rowid DESC LIMIT 51').all(tenant,id) as unknown as NeedsRow[];
        return ok({needs:rows.slice(0,50).map(r=>needsView(r,admin)),more:rows.length>50});
      }
      if(path===prefix+'catalogue/search'){
        const p=catalogueSearchSchema.parse(payload);
        // Read the current version and its items in one transaction.
        return write(()=>{
          const n=getNeeds(p.assessmentId,tenant);currentCustomer(n.customer_id,n.customer_version,tenant);
          const date=today(),version=state(tenant)?.version??0;
          const results=searchCatalogue(products(tenant),date,assessmentSchema.parse(JSON.parse(n.assessment_json)),p.mode,p.category,p.query);
          return ok({catalogueVersion:version,items:results.slice(0,100),more:results.length>100});
        });
      }
      if(path===prefix+'proposals/create'){
        const p=proposalCreateSchema.parse(payload),hash=digest([actor.oid,p]);
        return write(()=>{
          const previous=db.prepare('SELECT * FROM ops_proposals WHERE tenant_id=? AND request_id=?').get(tenant,p.requestId) as unknown as ProposalRow|undefined;
          if(previous){demand(previous.request_digest===hash,'REQUEST_REUSED');return ok({proposal:proposalView(previous,admin)});}
          const n=getNeeds(p.assessmentId,tenant),c=currentCustomer(n.customer_id,n.customer_version,tenant);
          demand(state(tenant)?.version===p.catalogueVersion,'STALE_CATALOGUE');
          const a=assessmentSchema.parse(JSON.parse(n.assessment_json)),estimate=calculateProposal(products(tenant),p.lines,today(),a);
          const id=randomUUID(),ref=reference('PD',id),at=now();
          // Publish only customer-safe line fields. Catalogue notes are internal to sales selection.
          const lines=estimate.lines.map(({notes,availability,lastUpdated,matchesAssessment,...line})=>line);
          const snapshot={status:'Draft',customerCode:c.code,customerName:c.name,customerVersion:c.version,needsReference:n.reference,requirement:a.requirement,lines,totalCents:estimate.totalCents,validUntil:estimate.validUntil,freeDeliveryEstimate:estimate.freeDeliveryEstimate};
          db.prepare('INSERT INTO ops_proposals VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,tenant,c.id,n.id,n.owner_id,actor.oid,ref,at,p.catalogueVersion,p.requestId,hash,JSON.stringify(snapshot));
          audit(actor,id,'proposal-draft-created');
          const r=db.prepare('SELECT * FROM ops_proposals WHERE id=? AND tenant_id=?').get(id,tenant) as unknown as ProposalRow;
          return ok({proposal:proposalView(r,admin)},201);
        });
      }
      if(path===prefix+'proposals/list'){
        const {id}=idSchema.parse(payload);customer(id,tenant);
        const rows=db.prepare('SELECT * FROM ops_proposals WHERE tenant_id=? AND customer_id=? ORDER BY rowid DESC LIMIT 51').all(tenant,id) as unknown as ProposalRow[];
        return ok({proposals:rows.slice(0,50).map(r=>proposalView(r,admin)),more:rows.length>50});
      }
      if(path===prefix+'proposals/get'){
        const {id}=idSchema.parse(payload);
        const r=db.prepare('SELECT * FROM ops_proposals WHERE tenant_id=? AND id=?').get(tenant,id) as unknown as ProposalRow|undefined;
        if(!r)return error('NOT_FOUND',404);return ok({proposal:proposalView(r,admin)});
      }
      if(path===prefix+'sales/export'){
        demand(admin,'FORBIDDEN',403);const {id}=idSchema.parse(payload);
        const r=db.prepare('SELECT * FROM ops_proposals WHERE tenant_id=? AND id=?').get(tenant,id) as unknown as ProposalRow|undefined;
        if(!r)return error('NOT_FOUND',404);
        const n=getNeeds(r.assessment_id,tenant),a=assessmentSchema.parse(JSON.parse(n.assessment_json)),p=proposalView(r,true);
        const csv=(rows:unknown[][])=>rows.map(row=>row.map(csvCell).join(',')).join('\r\n');
        const needsCsv=csv([
          ['Needs reference','Customer code','Confirmed record version','Original associate ID','Requirement / intended use','Product category','Preferred brand','Condition','Minimum RAM (GB)','Maximum unit budget (R)','Next follow-up','Recorded at'],
          [n.reference,n.customer_code,n.customer_version,n.owner_id,a.requirement,a.criteria.category,a.criteria.brand,a.criteria.condition,a.criteria.minRamGB,a.criteria.maxUnitBudgetCents===null?null:a.criteria.maxUnitBudgetCents/100,a.followUpDate,n.created_at]
        ]);
        const draftCsv=csv([
          ['Proposal reference','Needs reference','Customer code','Confirmed record version','Original associate ID','Prepared by ID','Catalogue version','Product code (SKU)','Product description / specifications','Quantity','Unit estimate (R)','Line estimate (R)','Estimate valid until','Generated at','Status'],
          ...p.lines.map((l:{salesCode:string;description:string;specification:string;ramGB:number|null;storage:string;screenSize:string;condition:string;quantity:number;retailCents:number;lineCents:number})=>[
            r.reference,n.reference,p.customerCode,p.customerVersion,r.owner_id,r.created_by,r.catalogue_version,l.salesCode,
            [l.description,l.specification,l.ramGB===null?'':l.ramGB+' GB RAM',l.storage,l.screenSize,l.condition].filter(Boolean).join(' · '),l.quantity,l.retailCents/100,l.lineCents/100,p.validUntil,r.created_at,'Draft'
          ])
        ]);
        write(()=>audit(actor,id,'proposal-exported-for-sheets'));
        return ok({needsCsv,draftCsv});
      }
      if(path===prefix+'sales/audit'){
        demand(admin,'FORBIDDEN',403);const {after=0}=z.object({after:z.number().int().nonnegative().optional()}).strict().parse(payload);
        const rows=db.prepare('SELECT sequence,actor_id AS actorId,target_id AS targetId,action,at FROM ops_sales_audit WHERE tenant_id=? AND sequence>? ORDER BY sequence LIMIT 101').all(tenant,after);
        return ok({entries:rows.slice(0,100),nextAfter:rows.length>100?rows[99].sequence:null});
      }
      return error('NOT_FOUND',404);
    }catch(e){
      if(e instanceof Rejected)return error(e.code,e.status);
      if(e instanceof ZodError)return error('INVALID_SALES_REQUEST',400);
      if(e instanceof ProposalRuleError)return error('PRODUCT_SELECTION_CHANGED');
      throw e;
    }
  }
  return {handle};
}
