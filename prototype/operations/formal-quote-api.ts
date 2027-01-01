// Isolated development quote workflow. Only the customer-safe snapshot crosses
// the associate/customer boundary. The same SQLite transaction locks the
// private V7 costing, formal document, status and audit event.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import { csvCell, hasRole, type Actor } from '../../shared/model.js';
import { catalogueItemSchema, businessDate } from '../../shared/proposal.js';
import { OperationsRuleError } from '../../shared/operations-rules.js';
import { calculateFormalQuote, quoteRequestSchema, quoteReviewSchema, quoteDecisionSchema,
  quoteSummaryHeaders,quotePrivateHeaders,quoteLockedLineHeaders,type CalculatedQuote,type QuoteReview } from '../../shared/formal-quote.js';

const prefix='/api/operations/quotes/';
type Sender=(m:{to:string;subject:string;text:string})=>Promise<void>;
type Row={id:string;tenant_id:string;proposal_id:string;customer_id:string;assessment_id:string;owner_id:string;requested_by:string;approved_by:string|null;
  reference:string;status:string;version:number;requested_waiver:number;requested_at:string;snapshot_json:string|null;
  response_json:string|null;delivery_status:string;token_digest:string|null;token_expires:number|null;delivery_started:number|null};
type Proposal={id:string;customer_id:string;assessment_id:string;owner_id:string;reference:string;catalogue_version:number;snapshot_json:string};
type Customer={id:string;code:string;name:string;email:string;version:number};
type User={id:string;name:string;role:string;status:string};
type Decision={decision:string;date:string;channel:string;contact:string;evidence:string;recordedBy:string|null;recordedAt:string};
type Snapshot={proposalReference:string;customerCode:string;customerName:string;customerVersion:number;catalogueVersion:number;quote:CalculatedQuote};
const idSchema=z.object({id:z.uuid()}).strict();
const versionSchema=z.object({id:z.uuid(),version:z.number().int().positive()}).strict();
const approveSchema=z.object({review:quoteReviewSchema,previewDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const tokenSchema=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const publicResponse=z.object({token:tokenSchema,decision:z.enum(['Accepted','Declined']),contact:z.string().trim().min(1).max(160)}).strict();
const ok=(body:unknown,status=200)=>({status,body});
const err=(error:string,status=409)=>ok({error},status);
class Rejected extends Error{constructor(public code:string,public status=409){super(code);}}
const must=(v:unknown,code:string,status=409)=>{if(!v)throw new Rejected(code,status);};
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const csv=(rows:readonly (readonly unknown[])[])=>rows.map(row=>row.map(csvCell).join(',')).join('\r\n');
const rand=(v:number)=>v/100;
const read=(r:Row)=>r.snapshot_json?JSON.parse(r.snapshot_json) as Snapshot:null;
const response=(r:Row)=>r.response_json?JSON.parse(r.response_json) as Decision:null;

export function createFormalQuoteWorkflow(db:DatabaseSync,clock:()=>number,write:<T>(fn:()=>T)=>T,origin:string,sendQuote?:Sender,paid:(tenant:string,id:string)=>boolean=()=>false){
  db.exec(`
    CREATE TABLE IF NOT EXISTS ops_quotes(
      id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,proposal_id TEXT NOT NULL REFERENCES ops_proposals(id),
      customer_id TEXT NOT NULL REFERENCES ops_customers(id),assessment_id TEXT NOT NULL REFERENCES ops_needs(id),
      owner_id TEXT NOT NULL REFERENCES users(id),requested_by TEXT NOT NULL REFERENCES users(id),approved_by TEXT REFERENCES users(id),
      reference TEXT NOT NULL UNIQUE,status TEXT NOT NULL CHECK(status IN ('Requested','Issued','Accepted','Declined','Cancelled')),
      version INTEGER NOT NULL,requested_waiver INTEGER NOT NULL,requested_at TEXT NOT NULL,snapshot_json TEXT,response_json TEXT,
      delivery_status TEXT NOT NULL DEFAULT 'not-sent',token_digest TEXT,token_expires INTEGER,delivery_started INTEGER,
      UNIQUE(tenant_id,proposal_id));
    CREATE INDEX IF NOT EXISTS ops_quotes_customer ON ops_quotes(tenant_id,customer_id);
    CREATE UNIQUE INDEX IF NOT EXISTS ops_quote_single_acceptance ON ops_quotes(tenant_id,assessment_id) WHERE status='Accepted';
    CREATE UNIQUE INDEX IF NOT EXISTS ops_quote_token ON ops_quotes(token_digest) WHERE token_digest IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ops_quote_events(sequence INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,quote_id TEXT NOT NULL REFERENCES ops_quotes(id),
      actor_id TEXT REFERENCES users(id),actor_kind TEXT NOT NULL,action TEXT NOT NULL,at TEXT NOT NULL);
  `);
  const today=()=>businessDate(clock()),now=()=>new Date(clock()).toISOString();
  const row=(id:string,tenant:string)=>{
    const r=db.prepare('SELECT * FROM ops_quotes WHERE tenant_id=? AND id=?').get(tenant,id) as unknown as Row|undefined;
    if(!r)throw new Rejected('NOT_FOUND',404);return r;
  };
  const proposal=(id:string,tenant:string)=>{
    const p=db.prepare('SELECT * FROM ops_proposals WHERE tenant_id=? AND id=?').get(tenant,id) as unknown as Proposal|undefined;
    if(!p)throw new Rejected('NOT_FOUND',404);return p;
  };
  const customer=(id:string,tenant:string)=>{
    const c=db.prepare('SELECT id,code,name,email,version FROM ops_customers WHERE tenant_id=? AND id=?').get(tenant,id) as Customer|undefined;
    if(!c)throw new Rejected('NOT_FOUND',404);return c;
  };
  const checkCustomer=(c:Customer,version:number,tenant:string)=>{
    must(c.version===version,'STALE_CUSTOMER_VERSION');
    must(!db.prepare("SELECT 1 FROM ops_customer_amendments WHERE tenant_id=? AND customer_id=? AND workflow_version=0 AND confirmation_status='pending'").get(tenant,c.id),'CUSTOMER_REVIEW_REQUIRED');
  };
  const user=(id:string)=>db.prepare('SELECT id,name,role,status FROM users WHERE id=?').get(id) as User|undefined;
  const event=(r:Row,actor:string|null,kind:string,action:string)=>db.prepare('INSERT INTO ops_quote_events(tenant_id,quote_id,actor_id,actor_kind,action,at) VALUES(?,?,?,?,?,?)').run(r.tenant_id,r.id,actor,kind,action,now());
  const effectiveStatus=(r:Row)=>r.status==='Issued'&&read(r)!.quote.validUntil<today()?'Expired':r.status;
  const nextStep=(r:Row)=>({Requested:'Await Head Office approval',Issued:'Await customer decision',Accepted:'Await invoice and verified payment',Declined:'No order',Cancelled:'No order',Expired:'Request a fresh proposal and quote'}[effectiveStatus(r)]??'');
  db.exec(`CREATE TABLE IF NOT EXISTS ops_quote_revisions(
    previous TEXT PRIMARY KEY REFERENCES ops_quotes(id), replacement TEXT UNIQUE NOT NULL REFERENCES ops_quotes(id),
    reason TEXT NOT NULL, editor TEXT NOT NULL, changed TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ops_labour_tickets(
    id TEXT PRIMARY KEY, quote_id TEXT NOT NULL REFERENCES ops_quotes(id), line_no INTEGER NOT NULL,
    technician TEXT, equipment TEXT, version INTEGER NOT NULL, created TEXT NOT NULL, UNIQUE(quote_id,line_no));
    CREATE TABLE IF NOT EXISTS ops_ticket_changes(
    ticket TEXT NOT NULL REFERENCES ops_labour_tickets(id), version INTEGER NOT NULL, actor TEXT, at TEXT NOT NULL,
    technician TEXT, equipment TEXT, PRIMARY KEY(ticket,version));`);
  function checkTech(id:string|null){
    if(id){const u=user(id);must(u?.status==='active'&&['associate','technician'].includes(u.role),'INVALID_TECHNICIAN');}
  }
  function document(r:Row){
    const s=read(r);if(!s)return null;
    const q=s.quote;
    return {reference:r.reference,proposalReference:s.proposalReference,customerCode:s.customerCode,customerName:s.customerName,
      labour:(q.labour??[]).map(({description,amountCents})=>({description,amountCents})),labourCents:q.labourCents??0,
      issuedDate:q.issuedDate,validUntil:q.validUntil,lines:q.lines.map(({privateReview,...safe})=>({...safe,lineReference:r.reference+'-L'+safe.lineNumber})),
      standardCents:q.standardCents,discountCents:q.discountCents,productTotalCents:q.productTotalCents,deliveryMode:q.deliveryMode,
      deliveryChargeCents:q.deliveryChargeCents,freeDelivery:q.freeDelivery,vatCents:0,totalCents:q.totalCents};
  }
  function view(r:Row,actor:Actor){
    const admin=hasRole(actor,'Admin'),s=read(r),d=response(r);
    const delivery=r.delivery_status==='sent'&&r.token_expires!==null&&r.token_expires<=clock()?'expired':r.delivery_status;
    return {id:r.id,reference:r.reference,proposalId:r.proposal_id,status:effectiveStatus(r),version:r.version,document:document(r),
      requestedAt:r.requested_at,deliveryStatus:delivery,nextStep:nextStep(r),
      response:d?{decision:d.decision,date:d.date,channel:d.channel}:null,
      ...(actor.oid===r.owner_id||admin?{myRequestedWaiverCents:r.requested_waiver}:{}),
      ...(s?{myPayoutCents:s.quote.payouts.find(a=>a.associateCode===actor.oid)?.payoutCents??0}:{}),
      ...(admin?{ownerId:r.owner_id,requestedBy:r.requested_by,approvedBy:r.approved_by,privateSnapshot:s,responseEvidence:d}:{}),
      canRequestWaiver:actor.oid===r.owner_id&&user(r.owner_id)?.role==='associate'&&r.status==='Requested'};
  }
  function activeQuote(r:Row){
    must(effectiveStatus(r)==='Issued','QUOTE_NOT_ACTIONABLE');
    const s=read(r)!;checkCustomer(customer(r.customer_id,r.tenant_id),s.customerVersion,r.tenant_id);
    must(!db.prepare("SELECT 1 FROM ops_quotes WHERE tenant_id=? AND assessment_id=? AND status='Accepted' AND id<>?").get(r.tenant_id,r.assessment_id,r.id),'ASSESSMENT_ALREADY_ACCEPTED');
    return s;
  }
  function calculate(rev:QuoteReview,actor:Actor){
    const r=row(rev.id,actor.tid);
    must(r.status==='Requested'&&r.version===rev.version,'STALE_QUOTE');
    const p=proposal(r.proposal_id,actor.tid),draft=JSON.parse(p.snapshot_json),c=customer(r.customer_id,actor.tid);
    checkCustomer(c,draft.customerVersion,actor.tid);
    must(!db.prepare("SELECT 1 FROM ops_quotes WHERE tenant_id=? AND assessment_id=? AND status='Accepted'").get(r.tenant_id,r.assessment_id),'ASSESSMENT_ALREADY_ACCEPTED');
    const state=db.prepare('SELECT version FROM ops_catalogue_state WHERE tenant_id=?').get(actor.tid) as {version:number}|undefined;
    must(state?.version===rev.catalogueVersion,'STALE_CATALOGUE');
    const items=(db.prepare('SELECT item_json FROM ops_catalogue_items WHERE tenant_id=?').all(actor.tid) as {item_json:string}[]).map(v=>catalogueItemSchema.parse(JSON.parse(v.item_json)));
    if(rev.secondAssociateId){const u=user(rev.secondAssociateId);must(u?.role==='associate'&&u.status==='active','INVALID_ASSOCIATE');}
    const owner=user(r.owner_id);
    must(owner,'INVALID_ASSOCIATE');
    for(const line of rev.labour??[])checkTech(line.technicianId);
    const q=calculateFormalQuote({selection:draft.lines,items,review:rev,today:today(),ownerId:r.owner_id,ownerIsAssociate:owner!.role==='associate',requestedWaiverCents:r.requested_waiver});
    // Product identity/specifications must not silently change under the same
    // sales code. A price-only change is shown explicitly in HO preview.
    for(const l of q.lines){
      const old=draft.lines.find((x:{salesCode:string})=>x.salesCode.toUpperCase()===l.salesCode.toUpperCase());
      must(old&&['description','category','brand','condition','specification','ramGB','storage','screenSize'].every(k=>old[k]===(l as any)[k]),'PRODUCT_SELECTION_CHANGED');
    }
    const snapshot:Snapshot={proposalReference:p.reference,customerCode:c.code,customerName:c.name,customerVersion:c.version,catalogueVersion:rev.catalogueVersion,quote:q};
    const digest=hash(JSON.stringify([actor.oid,r.id,r.version,snapshot]));
    return {r,snapshot,digest,proposalEstimateCents:draft.totalCents};
  }
  function decide(r:Row,d:Decision){
    activeQuote(r);
    db.prepare("UPDATE ops_quotes SET status=?,version=version+1,response_json=?,token_digest=NULL,token_expires=NULL,delivery_status=CASE WHEN delivery_status IN ('sent','sending') THEN 'closed' ELSE delivery_status END WHERE id=?").run(d.decision,JSON.stringify(d),r.id);
    if(d.decision==='Accepted'){
      for(const [i,line] of (read(r)!.quote.labour??[]).entries()){
        const id=randomUUID(),at=now();
        const tech=line.technicianId&&user(line.technicianId)?.status==='active'?line.technicianId:null;
        db.prepare('INSERT INTO ops_labour_tickets VALUES(?,?,?,?,NULL,1,?)').run(id,r.id,i+1,tech,at);
        db.prepare('INSERT INTO ops_ticket_changes VALUES(?,1,?,?,?,NULL)').run(id,d.recordedBy,at,tech);
        event(r,d.recordedBy,d.recordedBy?'staff':'customer-email','ticket-created:'+id);
      }
    }
    event(r,d.recordedBy,d.recordedBy?'staff':'customer-email','quote-'+d.decision.toLowerCase());
  }
  async function deliver(r:Row,actor:Actor){
    if(!sendQuote)return err('DELIVERY_NOT_CONFIGURED',503);
    const job=write(()=>{
      const fresh=row(r.id,actor.tid);must(fresh.version===r.version,'STALE_QUOTE');
      const s=activeQuote(fresh),c=customer(fresh.customer_id,actor.tid);
      must(c.email,'NO_RECORDED_EMAIL');
      must(!(fresh.delivery_status==='sending'&&fresh.delivery_started!==null&&fresh.delivery_started+600000>clock()),'DELIVERY_IN_PROGRESS');
      const token=randomBytes(32).toString('base64url'),digest=hash(token);
      // Expiry is midnight following the last valid day, in Johannesburg.
      const expiry=Date.parse(s.quote.validUntil+'T00:00:00+02:00')+86400000;
      db.prepare("UPDATE ops_quotes SET delivery_status='sending',token_digest=?,token_expires=?,delivery_started=?,version=version+1 WHERE id=?").run(digest,expiry,clock(),fresh.id);
      event(fresh,actor.oid,'staff','quote-delivery-started');
      return {token,digest,to:c.email,reference:fresh.reference,validUntil:s.quote.validUntil};
    });
    let sent=false;
    try{await sendQuote({to:job.to,subject:'Die Ding Dokter — quotation '+job.reference,text:'Your approved quotation is ready for review. Please review the full quotation and record your acceptance or decline using this private link, valid through '+job.validUntil+'. Acceptance does not confirm payment or reserve supplier stock. Do not forward the link.\n\n'+origin+'/quote-response#token='+job.token});sent=true;}catch{/* No token or provider error logs. */}
    return write(()=>{
      const changed=db.prepare("UPDATE ops_quotes SET delivery_status=?,token_digest=CASE WHEN ? THEN token_digest ELSE NULL END,token_expires=CASE WHEN ? THEN token_expires ELSE NULL END,version=version+1 WHERE tenant_id=? AND id=? AND token_digest=? AND status='Issued' AND delivery_status='sending'").run(sent?'sent':'failed',sent?1:0,sent?1:0,actor.tid,r.id,job.digest);
      if(changed.changes===1)event(r,actor.oid,'staff',sent?'quote-delivery-sent':'quote-delivery-failed');
      return ok({quote:view(row(r.id,actor.tid),actor)});
    });
  }
  function publicHandle(path:string,payload:unknown){
    try{
      const isDecision=path===prefix+'respond/decision';
      const p=isDecision?publicResponse.parse(payload):z.object({token:tokenSchema}).strict().parse(payload);
      return write(()=>{
        const r=db.prepare("SELECT * FROM ops_quotes WHERE token_digest=? AND token_expires>? AND delivery_status='sent' AND status='Issued'").get(hash(p.token),clock()) as unknown as Row|undefined;
        if(!r)return err('QUOTE_LINK_UNAVAILABLE',404);
        try{activeQuote(r);}catch{return err('QUOTE_LINK_UNAVAILABLE',404);}
        if(!isDecision)return ok({document:document(r)});
        if(!('decision' in p))return err('QUOTE_LINK_UNAVAILABLE',404);
        decide(r,{decision:p.decision,date:today(),channel:'Customer link',contact:p.contact,evidence:'Confirmed via single-use link sent to recorded customer email',recordedBy:null,recordedAt:now()});
        return ok({status:p.decision});
      });
    }catch(e){if(e instanceof ZodError||e instanceof Rejected)return err('QUOTE_LINK_UNAVAILABLE',404);throw e;}
  }
  async function handle(path:string,actor:Actor,payload:unknown){
    const admin=hasRole(actor,'Admin'),tenant=actor.tid;
    try{
      must(hasRole(actor,'Admin','Manager','SalesRep'),'FORBIDDEN',403);
      if(path===prefix+'for-proposal'){
        const {id}=idSchema.parse(payload);const p=proposal(id,tenant);
        const r=db.prepare('SELECT * FROM ops_quotes WHERE tenant_id=? AND proposal_id=?').get(tenant,p.id) as unknown as Row|undefined;
        const draft=JSON.parse(p.snapshot_json);
        const context=admin&&r?.status==='Requested'?{
          catalogueVersion:(db.prepare('SELECT version FROM ops_catalogue_state WHERE tenant_id=?').get(tenant) as {version:number}|undefined)?.version??0,
          products:(db.prepare('SELECT item_json FROM ops_catalogue_items WHERE tenant_id=?').all(tenant) as {item_json:string}[]).map(x=>catalogueItemSchema.parse(JSON.parse(x.item_json))).filter(x=>draft.lines.some((l:{salesCode:string})=>l.salesCode.toUpperCase()===x.salesCode.toUpperCase())),
          associates:db.prepare("SELECT id,name FROM users WHERE role='associate' AND status='active' AND id<>? ORDER BY name").all(r.owner_id)
        }:null;
        const eligible= !r?db.prepare("SELECT id,reference,version,status FROM ops_quotes WHERE tenant_id=? AND assessment_id=? AND customer_id=? AND status IN ('Issued','Accepted')").all(tenant,p.assessment_id,p.customer_id):[];
        const technicians=admin?db.prepare("SELECT id,name FROM users WHERE status='active' AND role IN ('associate','technician') ORDER BY name").all():[];
        return ok({eligible,technicians,quote:r?view(r,actor):null,reviewContext:context,canRequestWaiver:p.owner_id===actor.oid&&user(actor.oid)?.role==='associate'});
      }
      if(path===prefix+'list'){
        const {id}=idSchema.parse(payload);customer(id,tenant);
        const rows=db.prepare('SELECT * FROM ops_quotes WHERE tenant_id=? AND customer_id=? ORDER BY rowid DESC LIMIT 51').all(tenant,id) as unknown as Row[];
        return ok({quotes:rows.slice(0,50).map(r=>view(r,actor)),more:rows.length>50});
      }
      if(path===prefix+'revise'){
        const input=versionSchema.extend({proposalId:z.uuid(),cancelAccepted:z.literal(true).optional(),reason:z.string().trim().min(1).max(400)}).strict().parse(payload);
        return write(()=>{
          const old=row(input.id,tenant),p=proposal(input.proposalId,tenant);
          must(old.version===input.version,'STALE_QUOTE');const accepted=old.status==='Accepted';
          if(accepted){
            must(input.cancelAccepted===true,'EXPLICIT_CANCELLATION_REQUIRED');
            must(!db.prepare('SELECT 1 FROM ops_transfer_posts p JOIN ops_orders o ON o.id=p.target_id WHERE o.tenant_id=? AND o.quote_id=?').get(tenant,old.id),'TRANSFER_REVERSAL_REQUIRED');
            const linked=db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM ops_labour_tickets WHERE quote_id=?)
              OR EXISTS(SELECT 1 FROM ops_orders o WHERE o.quote_id=? AND o.tenant_id=? AND
                (EXISTS(SELECT 1 FROM ops_receipts r WHERE r.order_id=o.id)
                OR EXISTS(SELECT 1 FROM ops_supplier_draft_lines l WHERE l.order_id=o.id)))`).get(old.id,old.id,tenant);
            must(!linked||admin,'HEAD_OFFICE_REVIEW_REQUIRED',403);
            event(old,actor.oid,'staff',linked?'head-office-cancellation-approved':'accepted-cancellation-confirmed');
          }else activeQuote(old);
          must(p.assessment_id===old.assessment_id&&p.customer_id===old.customer_id,'WRONG_CUSTOMER_OR_NEEDS');
          checkCustomer(customer(old.customer_id,tenant),JSON.parse(p.snapshot_json).customerVersion,tenant);
          must(!db.prepare('SELECT 1 FROM ops_quotes WHERE proposal_id=?').get(p.id),'PROPOSAL_ALREADY_QUOTED');
          const id=randomUUID(),ref=accepted?'DDD-Q-'+id.replaceAll('-','').toUpperCase():nextQuoteReference(old.reference);
          db.prepare("UPDATE ops_quotes SET status='Cancelled',version=version+1,token_digest=NULL,token_expires=NULL,delivery_status='closed' WHERE id=?").run(old.id);
          db.prepare("INSERT INTO ops_quotes(id,tenant_id,proposal_id,customer_id,assessment_id,owner_id,requested_by,reference,status,version,requested_waiver,requested_at) VALUES(?,?,?,?,?,?,?,?,'Requested',1,?,?)").run(id,tenant,p.id,p.customer_id,p.assessment_id,old.owner_id,actor.oid,ref,old.requested_waiver,now());
          db.prepare('INSERT INTO ops_quote_revisions VALUES(?,?,?,?,?)').run(old.id,id,input.reason,actor.oid,now());
          event(old,actor.oid,'staff','superseded-by:'+ref);
          const replacement=row(id,tenant);event(replacement,actor.oid,'staff','revised-from:'+old.reference);
          return ok({quote:view(replacement,actor)},201);
        });
      }
      if(path===prefix+'tickets'){
        const {id}=idSchema.parse(payload),r=row(id,tenant);
        const items=db.prepare('SELECT * FROM ops_labour_tickets WHERE quote_id=? ORDER BY line_no').all(r.id);
        const cleared=r.status==='Accepted'&&items.length>0&&paid(tenant,r.id);
        return ok({tickets:items.map(t=>{
          const l=read(r)!.quote.labour[Number(t.line_no)-1];
          const ready=!l.needsEquipment||!!t.equipment;
          const assigned=t.technician&&user(String(t.technician))?.status==='active';
          return {id:t.id,version:t.version,description:l.description,technicianId:t.technician,
            ...(admin?{equipment:t.equipment}:{}),paymentCleared:cleared,equipmentReady:ready,authorised:!!assigned&&cleared&&ready,
            ...(admin||t.technician===actor.oid?{technicianCents:l.sla?Math.round(l.amountCents*0.6):l.amountCents}:{})};
        })});
      }
      if(path===prefix+'assign-ticket'){
        must(admin,'FORBIDDEN',403);
        const p=versionSchema.extend({technicianId:z.uuid().nullable(),equipment:z.string().trim().min(1).max(300).nullable()}).strict().parse(payload);
        return write(()=>{
          const t=db.prepare('SELECT * FROM ops_labour_tickets WHERE id=?').get(p.id);
          if(!t)throw new Rejected('NOT_FOUND',404);
          const r=row(String(t.quote_id),tenant);must(r.status==='Accepted','QUOTE_NOT_ACTIONABLE');must(t.version===p.version,'STALE_TICKET');checkTech(p.technicianId);
          db.prepare('UPDATE ops_labour_tickets SET technician=?,equipment=?,version=version+1 WHERE id=?').run(p.technicianId,p.equipment,p.id);
          db.prepare('INSERT INTO ops_ticket_changes VALUES(?,?,?,?,?,?)').run(p.id,p.version+1,actor.oid,now(),p.technicianId,p.equipment);
          event(r,actor.oid,'staff','ticket-updated:'+p.id);return ok({version:p.version+1});
        });
      }
      if(path===prefix+'request'){
        const {proposalId,waiverCents}=quoteRequestSchema.parse(payload);
        return write(()=>{
          const p=proposal(proposalId,tenant),draft=JSON.parse(p.snapshot_json),c=customer(p.customer_id,tenant);checkCustomer(c,draft.customerVersion,tenant);
          const own=p.owner_id===actor.oid&&user(actor.oid)?.role==='associate';
          must(waiverCents===0||own,'FORBIDDEN',403);
          const existing=db.prepare('SELECT * FROM ops_quotes WHERE tenant_id=? AND proposal_id=?').get(tenant,p.id) as unknown as Row|undefined;
          if(existing){
            if(own&&existing.status==='Requested'&&existing.requested_waiver!==waiverCents){
              db.prepare('UPDATE ops_quotes SET requested_waiver=?,version=version+1 WHERE id=?').run(waiverCents,existing.id);
              event(existing,actor.oid,'staff','quote-owner-waiver-updated');
            }
            return ok({quote:view(row(existing.id,tenant),actor)});
          }
          must(!db.prepare("SELECT 1 FROM ops_quotes WHERE tenant_id=? AND assessment_id=? AND status='Accepted'").get(tenant,p.assessment_id),'ASSESSMENT_ALREADY_ACCEPTED');
          const id=randomUUID(),reference='DDD-Q-'+id.replaceAll('-','').toUpperCase();
          db.prepare("INSERT INTO ops_quotes(id,tenant_id,proposal_id,customer_id,assessment_id,owner_id,requested_by,reference,status,version,requested_waiver,requested_at) VALUES(?,?,?,?,?,?,?,?,'Requested',1,?,?)").run(id,tenant,p.id,p.customer_id,p.assessment_id,p.owner_id,actor.oid,reference,waiverCents,now());
          const r=row(id,tenant);event(r,actor.oid,'staff','quote-requested');return ok({quote:view(r,actor)},201);
        });
      }
      if(path===prefix+'preview'||path===prefix+'approve'){
        must(admin,'FORBIDDEN',403);
        const rev=path===prefix+'preview'?quoteReviewSchema.parse(payload):approveSchema.parse(payload).review;
        return write(()=>{
          const result=calculate(rev,actor);
          if(path===prefix+'preview')return ok({snapshot:result.snapshot,previewDigest:result.digest,proposalEstimateCents:result.proposalEstimateCents,reference:result.r.reference});
          const {previewDigest}=approveSchema.parse(payload);must(previewDigest===result.digest,'QUOTE_PREVIEW_CHANGED');
          db.prepare("UPDATE ops_quotes SET snapshot_json=?,approved_by=?,status='Issued',version=version+1 WHERE id=? AND status='Requested'").run(JSON.stringify(result.snapshot),actor.oid,result.r.id);
          event(result.r,actor.oid,'staff','quote-issued');return ok({quote:view(row(result.r.id,tenant),actor)},201);
        });
      }
      if(path===prefix+'decision'){
        const p=quoteDecisionSchema.parse(payload);
        return write(()=>{
          const r=row(p.id,tenant);must(r.version===p.version,'STALE_QUOTE');
          const s=activeQuote(r);must(p.decisionDate>=s.quote.issuedDate&&p.decisionDate<=today()&&p.decisionDate<=s.quote.validUntil,'INVALID_DECISION_DATE');
          decide(r,{decision:p.decision,date:p.decisionDate,channel:p.channel,contact:p.contact,evidence:p.evidence,recordedBy:actor.oid,recordedAt:now()});
          return ok({quote:view(row(r.id,tenant),actor)});
        });
      }
      if(path===prefix+'cancel'){
        must(admin,'FORBIDDEN',403);const p=versionSchema.parse(payload);
        return write(()=>{
          const r=row(p.id,tenant);must(r.version===p.version&&['Requested','Issued'].includes(r.status),'STALE_QUOTE');
          db.prepare("UPDATE ops_quotes SET status='Cancelled',version=version+1,token_digest=NULL,token_expires=NULL,delivery_status='closed' WHERE id=?").run(r.id);
          event(r,actor.oid,'staff','quote-cancelled');return ok({quote:view(row(r.id,tenant),actor)});
        });
      }
      if(path===prefix+'send'){
        must(admin,'FORBIDDEN',403);const p=versionSchema.parse(payload),r=row(p.id,tenant);must(r.version===p.version,'STALE_QUOTE');
        return await deliver(r,actor);
      }
      if(path===prefix+'export'){
        must(admin,'FORBIDDEN',403);const {id}=idSchema.parse(payload);
        return write(()=>{
          const r=row(id,tenant),s=read(r),q=s?.quote,d=response(r),p=proposal(r.proposal_id,tenant),draft=JSON.parse(p.snapshot_json);
          const summaryCsv=csv([quoteSummaryHeaders,[r.reference,p.reference,draft.customerCode,draft.customerVersion,effectiveStatus(r),q?.issuedDate,q?.validUntil,q?rand(q.productTotalCents):null,q?rand(q.deliveryChargeCents):null,q?rand(q.totalCents):null,d?.date,d?.channel,nextStep(r)]]);
          const registerCsv=csv([quotePrivateHeaders,[r.reference,p.reference,draft.customerCode,draft.customerVersion,r.owner_id,r.requested_by,r.approved_by,effectiveStatus(r),q?.issuedDate,q?.validUntil,s?.catalogueVersion,q?rand(q.standardCents):null,q?rand(q.landedCents):null,q?rand(q.reserveCents):null,q?rand(q.commissionPoolCents):null,q?rand(q.ownerAllocationCents):null,q?rand(q.ownerWaiverCents):null,q?.secondAssociateId,q?rand(q.secondAllocationCents):null,q?rand(q.secondWaiverCents):null,q?rand(q.companyReductionCents):null,q?rand(q.productTotalCents):null,q?rand(q.deliveryChargeCents):null,q?rand(q.totalCents):null,q?rand(q.retainedCents):null,q?.approvalEvidence,d?.date,d?.channel,d?.contact,d?.evidence,d?.recordedBy,d?.recordedAt,r.version]]);
          const linesCsv=csv([quoteLockedLineHeaders,...(q?.lines??[]).map(l=>{const a=l.privateReview;return [r.reference,r.reference+'-L'+l.lineNumber,l.salesCode,[l.description,l.specification,l.storage,l.screenSize,l.condition].filter(Boolean).join(' · '),l.quantity,rand(l.retailCents),rand(l.lineCents),rand(a.costCents),rand(a.landedCents),rand(a.landedCents*l.quantity),rand(a.commissionCents),rand(a.commissionCents*l.quantity),rand(a.reserveCents),a.supplierCode,a.supplierSku,a.internalSku,a.stock,a.feedDate,a.reviewDate,a.stockEvidence,a.productClass,a.delivery,a.markupBp];})]);
          event(r,actor.oid,'staff','quote-exported-for-sheets');return ok({summaryCsv,registerCsv,linesCsv});
        });
      }
      if(path===prefix+'audit'){
        must(admin,'FORBIDDEN',403);
        const {after=0}=z.object({after:z.number().int().nonnegative().optional()}).strict().parse(payload);
        const entries=db.prepare('SELECT sequence,quote_id AS quoteId,actor_id AS actorId,actor_kind AS actorKind,action,at FROM ops_quote_events WHERE tenant_id=? AND sequence>? ORDER BY sequence LIMIT 101').all(tenant,after);
        return ok({entries:entries.slice(0,100),nextAfter:entries.length>100?entries[99].sequence:null});
      }
      return err('NOT_FOUND',404);
    }catch(e){
      if(e instanceof Rejected)return err(e.code,e.status);
      if(e instanceof ZodError)return err('INVALID_QUOTE_REQUEST',400);
      if(e instanceof OperationsRuleError)return ok({error:'QUOTE_REVIEW_BLOCKED',message:e.message},409);
      throw e;
    }
  }
  return {handle,publicHandle};
}

function nextQuoteReference(reference: string) {
  const match = /-R(\d+)$/.exec(reference);
  const base = match ? reference.slice(0, match.index) : reference;
  const revision = match ? Number(match[1]) + 1 : 1;
  return base + '-R' + String(revision).padStart(2, '0');
}

