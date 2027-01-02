// Isolated development pilot only: customer register backed by the existing
// invitation database. The HTTP adapter authenticates transport and supplies
// the server-side session cookie; no browser-supplied actor is trusted.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { z, ZodError } from 'zod';
import { createCustomer, canSeeCustomer, customerSchema, customerDetailsSchema, type Customer } from '../../shared/customer.js';
import { actorFromSession } from '../../shared/session-actor.js';
import { DomainError, hasRole } from '../../shared/model.js';
import { createSalesWorkflow } from './proposal-api.js';
import { createFormalQuoteWorkflow } from './formal-quote-api.js';
import { createOrderWorkflow } from './order-api.js';
import { createReceivingWorkflow } from './receiving-api.js';

type Auth = { session(token: string): unknown };
type ConfirmationMessage = { to: string; subject: string; text: string };
type Sender = (message: ConfirmationMessage) => Promise<void>;
type Amendment = {
  id:string; tenant_id:string; customer_id:string; actor_id:string; at:string; version:number;
  before_json:string; after_json:string; confirmation_status:string; workflow_version:number;
  delivery_status:string; token_digest:string|null; token_expires:number|null;
  delivery_started:number|null; decision_at:string|null;
};
const confirmationTTL=48*60*60*1000;
const deliveryTimeout=10*60*1000;
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
// Only customer-facing facts may be included in an external confirmation.
// Internal notes, lifecycle status and follow-up tasks require a separate staff workflow.
const customerFacingFields = ['name','email','phone','kind','customerType','contactPerson','province','deliveryAddress','billingAddress'] as const;
const tokenSchema=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const targetSchema=z.object({id:z.uuid()}).strict();
const reviewSchema=z.object({token:tokenSchema}).strict();
const decisionSchema=z.object({token:tokenSchema,decision:z.enum(['approve','reject'])}).strict();
const denied=()=>({status:404,body:{error:'CONFIRMATION_UNAVAILABLE'}});
type Result = { status: number; body: unknown };
type Row = { id: string; code: string; tenant_id: string; owner_id: string;
  name: string; email: string; phone: string; kind: Customer['kind'];
  created_at: string; updated_at: string; version: number; details_json: string };
const routePrefix = '/api/operations/customers';
const querySchema = z.object({ query: z.string().trim().max(160).refine(q=>q.length!==1), offset: z.number().int().nonnegative().safe().optional() }).strict();
const amendmentSchema = z.object({id:z.string().min(1).max(100),version:z.number().int().positive(),changes:z.object({name:z.string().optional(),email:z.string().optional(),phone:z.string().optional(),kind:z.enum(['Individual','Business']).optional(),...customerDetailsSchema.pick({customerType:true,contactPerson:true,province:true,deliveryAddress:true,billingAddress:true}).shape}).strict()}).strict();
const auditSchema = z.object({ after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional() }).strict();
const normal = (value: string) => value.normalize('NFKC').toLowerCase();
// Whitelist persisted optional metadata; no arbitrary JSON keys cross the API.
const readDetails = (r: Row) => customerDetailsSchema.parse(JSON.parse(r.details_json));
const toCustomer = (r: Row): Customer => ({
  id:r.id, tenantId:r.tenant_id, ownerId:r.owner_id, name:r.name, email:r.email,
  phone:r.phone, kind:r.kind, ...readDetails(r), createdAt:r.created_at, updatedAt:r.updated_at, version:r.version
});
const view = (r: Row, admin: boolean) => ({
  id:r.id, code:r.code, name:r.name, email:r.email, phone:r.phone, kind:r.kind,
  createdAt:r.created_at, updatedAt:r.updated_at, version:r.version,
  ...readDetails(r), customerType:readDetails(r).customerType ?? (r.kind==='Individual'?'Private':'Business'),
  ...(admin ? {ownerId:r.owner_id} : {})
});

export function createCustomerApi({auth, path, clock=Date.now, confirmationOrigin='http://localhost:5173', sendConfirmation, sendQuote}: {
  auth: Auth; path: string; clock?: () => number; confirmationOrigin?: string; sendConfirmation?: Sender; sendQuote?: Sender
}) {
  // This adapter remains an isolated development service. The configured link
  // origin is never taken from a request, Host header or pasted customer data.
  const confirmationURL=new URL(confirmationOrigin);
  if(confirmationURL.origin!==confirmationOrigin || !(confirmationURL.protocol==='http:'&&['localhost','127.0.0.1'].includes(confirmationURL.hostname)&&confirmationURL.port==='5173' || confirmationURL.protocol==='https:'&&/^[a-z0-9-]+-5173\.app\.github\.dev$/.test(confirmationURL.hostname)&&!confirmationURL.port))
    throw Error('Exact confirmation origin required');
  if (!auth || typeof auth.session !== 'function' || !path) throw Error('Development configuration required');
  // Same private development SQLite file and internal user IDs, no second user registry.
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS ops_customers(
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL,
        owner_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL,
        email TEXT NOT NULL, phone TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('Individual','Business')),
        name_search TEXT NOT NULL, email_search TEXT NOT NULL, phone_search TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL, details_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS ops_customers_owner ON ops_customers(tenant_id,owner_id);
      CREATE TABLE IF NOT EXISTS ops_customer_amendments(
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, customer_id TEXT NOT NULL REFERENCES ops_customers(id),
        actor_id TEXT NOT NULL REFERENCES users(id), at TEXT NOT NULL, version INTEGER NOT NULL,
        before_json TEXT NOT NULL, after_json TEXT NOT NULL, confirmation_status TEXT NOT NULL DEFAULT 'pending'
      );
      CREATE TABLE IF NOT EXISTS ops_customer_audit(
        sequence INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id), target_id TEXT NOT NULL REFERENCES ops_customers(id),
        action TEXT NOT NULL, at TEXT NOT NULL
      );
    `);
    // Additive migration preserves existing accounts, customer IDs and codes.
    const columns = db.prepare('PRAGMA table_info(ops_customers)').all() as {name:string}[];
    if (!columns.some(c=>c.name==='details_json'))
      db.exec("ALTER TABLE ops_customers ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}'");
    // Prior pilot stored already-applied pending changes. Preserve them exactly;
    // never send a token or automatically roll them back. They require HO review.
    const amendmentColumns=db.prepare('PRAGMA table_info(ops_customer_amendments)').all() as {name:string}[];
    const additions:Record<string,string>={
      workflow_version:'INTEGER NOT NULL DEFAULT 0',delivery_status:"TEXT NOT NULL DEFAULT 'legacy-review'",
      token_digest:'TEXT',token_expires:'INTEGER',delivery_started:'INTEGER',decision_at:'TEXT'
    };
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const [name,definition] of Object.entries(additions))
        if(!amendmentColumns.some(c=>c.name===name))db.exec('ALTER TABLE ops_customer_amendments ADD COLUMN '+name+' '+definition);
      const auditColumns=db.prepare('PRAGMA table_info(ops_customer_audit)').all() as {name:string}[];
      if(!auditColumns.some(c=>c.name==='actor_kind'))db.exec("ALTER TABLE ops_customer_audit ADD COLUMN actor_kind TEXT NOT NULL DEFAULT 'staff'");
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ops_customer_confirmation_digest ON ops_customer_amendments(token_digest) WHERE token_digest IS NOT NULL; CREATE INDEX IF NOT EXISTS ops_customer_amendment_customer ON ops_customer_amendments(tenant_id,customer_id);');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  } catch (error) { db.close(); throw error; }
  const write = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); db.exec('COMMIT'); return result; }
    catch(error) { db.exec('ROLLBACK'); throw error; }
  };

  let sales: ReturnType<typeof createSalesWorkflow>;
  try { sales=createSalesWorkflow(db,clock,write); } catch(error) { db.close(); throw error; }
  let quotes: ReturnType<typeof createFormalQuoteWorkflow>;
  try { quotes=createFormalQuoteWorkflow(db,clock,write,confirmationOrigin,sendQuote,(tenant,id)=>orders.paymentCleared(tenant,id)); } catch(error) { db.close(); throw error; }
  let orders: ReturnType<typeof createOrderWorkflow>;
  try { orders=createOrderWorkflow(db,clock,write); } catch(error) { db.close(); throw error; }
  let receiving: ReturnType<typeof createReceivingWorkflow>;
  try { receiving=createReceivingWorkflow(db,clock,write); } catch(error) { db.close(); throw error; }
  const customerRow=(id:string,tenant:string)=>db.prepare('SELECT * FROM ops_customers WHERE id=? AND tenant_id=?').get(id,tenant) as unknown as Row|undefined;
  const amendmentRow=(id:string,tenant:string)=>db.prepare('SELECT * FROM ops_customer_amendments WHERE id=? AND tenant_id=?').get(id,tenant) as unknown as Amendment|undefined;
  const pendingRow=(row:Row)=>db.prepare("SELECT * FROM ops_customer_amendments WHERE tenant_id=? AND customer_id=? AND confirmation_status='pending' ORDER BY rowid DESC LIMIT 1").get(row.tenant_id,row.id) as unknown as Amendment|undefined;
  const statusView=(a:Amendment)=>({id:a.id,confirmationStatus:a.confirmation_status,deliveryStatus:a.delivery_status==='sent'&&a.token_expires!==null&&a.token_expires<=clock()?'expired':a.delivery_status,requestedAt:a.at,decisionAt:a.decision_at});
  const customerView=(row:Row,admin:boolean)=>{
    const last=pendingRow(row)??db.prepare('SELECT * FROM ops_customer_amendments WHERE tenant_id=? AND customer_id=? ORDER BY rowid DESC LIMIT 1').get(row.tenant_id,row.id) as unknown as Amendment|undefined;
    return {...view(row,admin),...(last?{amendment:statusView(last)}:{})};
  };
  const audit=(tenant:string,actorId:string,customerId:string,action:string,actorKind='staff')=>
    db.prepare('INSERT INTO ops_customer_audit(tenant_id,actor_id,target_id,action,at,actor_kind) VALUES(?,?,?,?,?,?)').run(tenant,actorId,customerId,action,new Date(clock()).toISOString(),actorKind);

  // Durable pending request first, then delivery attempt; no raw token is
  // persisted or returned to an associate. Failed sends invalidate the token.
  async function deliver(id:string,tenant:string,by:string) {
    if(!sendConfirmation)return;
    const job=write(()=>{
      const a=amendmentRow(id,tenant);
      if(!a||a.workflow_version!==1||a.confirmation_status!=='pending')return;
      const now=clock();
      if(a.delivery_status==='manual-review'||(a.delivery_status==='sending'&&a.delivery_started!==null&&a.delivery_started+deliveryTimeout>now))return;
      const before=customerSchema.parse(JSON.parse(a.before_json));
      if(!before.email)return;
      const token=randomBytes(32).toString('base64url'),hash=digest(token);
      db.prepare("UPDATE ops_customer_amendments SET delivery_status='sending',token_digest=?,token_expires=?,delivery_started=? WHERE id=?").run(hash,now+confirmationTTL,now,id);
      const row=customerRow(a.customer_id,tenant);
      if(!row)throw Error('Missing customer');
      return {token,hash,to:before.email,code:row.code,customerId:a.customer_id};
    });
    if(!job)return;
    let delivered=false;
    try{
      await sendConfirmation({
        to:job.to,subject:'Die Ding Dokter — confirm your customer details',
        text:'A change to your customer record ('+job.code+') was requested. Review the proposed details and approve or reject them using the private link below. Your existing details remain unchanged until approval. This single-use link expires in 48 hours. If you did not request a change, reject it or contact Head Office.\n\n'+confirmationOrigin+'/confirm#token='+job.token
      });
      delivered=true;
    }catch{/* Never log provider bodies, address or link. */}
    write(()=>{
      const changed=db.prepare("UPDATE ops_customer_amendments SET delivery_status=?,token_digest=?,token_expires=? WHERE id=? AND tenant_id=? AND token_digest=? AND confirmation_status='pending' AND delivery_status='sending'")
        .run(delivered?'sent':'failed',delivered?job.hash:null,delivered?clock()+confirmationTTL:null,id,tenant,job.hash);
      if(changed.changes===1) audit(tenant,by,job.customerId,delivered?'customer-confirmation-sent':'customer-confirmation-delivery-failed');
    });
  }

  // Public capability endpoints: possession of the sent, unexpired token
  // authorizes only this one pending request. No session or record lookup.
  function confirmation(pathname:string,payload:unknown):Result {
    const decision=pathname===routePrefix+'/confirm/decision';
    const parsed=decision?decisionSchema.parse(payload):reviewSchema.parse(payload);
    const token=parsed.token;
    return write(()=>{
      const a=db.prepare("SELECT * FROM ops_customer_amendments WHERE token_digest=? AND workflow_version=1 AND confirmation_status='pending' AND delivery_status='sent' AND token_expires>?").get(digest(token),clock()) as unknown as Amendment|undefined;
      if(!a)return denied();
      const row=customerRow(a.customer_id,a.tenant_id);
      // Version and before-image must still match: fail closed on drift.
      if(!row||row.version!==a.version-1)return denied();
      const before=customerSchema.parse(JSON.parse(a.before_json)),after=customerSchema.parse(JSON.parse(a.after_json));
      const current=customerSchema.parse({name:row.name,email:row.email,phone:row.phone,kind:row.kind,...readDetails(row)});
      if(JSON.stringify(before)!==JSON.stringify(current))return denied();
      const changes=customerFacingFields.filter(key=>before[key]!==after[key]).map(key=>({field:key,before:before[key]??'',after:after[key]??''}));
      if(!decision)return {status:200,body:{customerCode:row.code,changes}};
      const approve='decision' in parsed&&parsed.decision==='approve';
      const at=new Date(clock()).toISOString();
      if(approve){
        const {name,email,phone,kind,...details}=after;
        const changed=db.prepare('UPDATE ops_customers SET name=?,email=?,phone=?,kind=?,details_json=?,name_search=?,email_search=?,phone_search=?,updated_at=?,version=? WHERE id=? AND tenant_id=? AND version=?')
          .run(name,email,phone,kind,JSON.stringify(details),normal(name),normal(email),normal(phone),at,a.version,row.id,row.tenant_id,row.version);
        if(changed.changes!==1)throw Error('Record version changed');
      }
      db.prepare("UPDATE ops_customer_amendments SET confirmation_status=?,decision_at=?,token_digest=NULL,token_expires=NULL WHERE id=?").run(approve?'approved':'rejected',at,a.id);
      // The original request actor is a FK anchor only, not the confirmer.
      audit(a.tenant_id,a.actor_id,row.id,approve?'customer-amendment-approved':'customer-amendment-rejected','customer-email');
      return {status:200,body:{confirmationStatus:approve?'approved':'rejected'}};
    });
  }

  async function handle({method, pathname, session, payload}: {
    method: string; pathname: string; session?: string; payload: unknown
  }): Promise<Result> {
    try {
      if(method==='POST'&&(pathname===routePrefix+'/confirm/review'||pathname===routePrefix+'/confirm/decision'))
        return confirmation(pathname,payload);
      if(method==='POST'&&['/api/operations/quotes/respond/review','/api/operations/quotes/respond/decision'].includes(pathname))
        return quotes.publicHandle(pathname,payload);
      const actor = await actorFromSession(session ?? '', token => {
        try { return auth.session(token); }
        catch (error) {
          if (error && typeof error === 'object' && 'code' in error &&
              (error.code === 'UNAUTHENTICATED' || error.code === 'FORBIDDEN'))
            throw new DomainError(error.code === 'UNAUTHENTICATED' ? 401 : 403, 'Access denied.');
          throw error;
        }
      });
      const admin = hasRole(actor,'Admin');
      if (method !== 'POST') return {status:405,body:{error:'METHOD_NOT_ALLOWED'}};
      if (pathname.startsWith('/api/operations/receiving/')) return receiving.handle(pathname,actor,payload);
      if (pathname.startsWith('/api/operations/orders/')||pathname.startsWith('/api/operations/bank/')) return await orders.handle(pathname,actor,payload);
      if (pathname.startsWith('/api/operations/quotes/')) return await quotes.handle(pathname,actor,payload);
      if (/^\/api\/operations\/(catalogue|needs|proposals|sales)\//.test(pathname)) return sales.handle(pathname,actor,payload);
      if (pathname === routePrefix) {
        const customer = createCustomer(payload, actor, randomUUID(), new Date(clock()).toISOString());
        const code = 'DDD-C-' + randomBytes(8).toString('hex').toUpperCase();
        const row: Row={id:customer.id,code,tenant_id:customer.tenantId,owner_id:customer.ownerId,
          name:customer.name,email:customer.email,phone:customer.phone,kind:customer.kind,
          created_at:customer.createdAt,updated_at:customer.updatedAt,version:customer.version,
          details_json:JSON.stringify(customerDetailsSchema.parse({
            customerType:customer.customerType,contactPerson:customer.contactPerson,province:customer.province,
            deliveryAddress:customer.deliveryAddress,billingAddress:customer.billingAddress,status:customer.status,
            followUpDate:customer.followUpDate,notes:customer.notes
          }))};
        write(() => {
          db.prepare(`INSERT INTO ops_customers
            (id,code,tenant_id,owner_id,name,email,phone,kind,name_search,email_search,phone_search,created_at,updated_at,version,details_json)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id,row.code,row.tenant_id,row.owner_id,
              row.name,row.email,row.phone,row.kind,normal(row.name),normal(row.email),normal(row.phone),
              row.created_at,row.updated_at,row.version,row.details_json);
          db.prepare('INSERT INTO ops_customer_audit(tenant_id,actor_id,target_id,action,at) VALUES(?,?,?,?,?)')
            .run(actor.tid,actor.oid,row.id,'customer-created',row.created_at);
        });
        return {status:201,body:{customer:view(row,admin)}};
      }
      if (pathname === routePrefix+'/search') {
        if (!hasRole(actor,'SalesRep','Manager','Admin')) throw new DomainError(403,'Sales access is required.');
        const {query,offset=0}=querySchema.parse(payload);
        const q=normal(query);
        const rows=db.prepare(`SELECT * FROM ops_customers WHERE tenant_id=?
          AND (lower(code)=? OR lower(id)=?
          OR instr(name_search,?)>0 OR instr(email_search,?)>0 OR instr(phone_search,?)>0)
          ORDER BY name_search,id LIMIT 51 OFFSET ?`).all(actor.tid,q,q,q,q,q,offset) as unknown as Row[];
        const visible=rows.filter(r=>canSeeCustomer(actor,toCustomer(r)));
        return {status:200,body:{customers:visible.slice(0,50).map(r=>customerView(r,admin)),more:visible.length>50}};
      }
      if (pathname === routePrefix+'/amend') {
        if (!hasRole(actor,'SalesRep','Manager','Admin')) throw new DomainError(403,'Sales access is required.');
        const {id,version,changes}=amendmentSchema.parse(payload);
        const result=write(() => {
          const row=customerRow(id,actor.tid);
          if (!row || !canSeeCustomer(actor,toCustomer(row))) return {status:404,body:{error:'NOT_FOUND'}};
          if (row.version!==version) return {status:409,body:{error:'STALE_CUSTOMER_VERSION'}};
          if(pendingRow(row))return {status:409,body:{error:'AMENDMENT_PENDING'}};
          const before=customerSchema.parse({name:row.name,email:row.email,phone:row.phone,kind:row.kind,...readDetails(row)});
          const after=customerSchema.parse({...before,...changes});
          if (JSON.stringify(before)===JSON.stringify(after)) return {status:200,body:{customer:customerView(row,admin)}};
          const amendmentId=randomUUID(),at=new Date(clock()).toISOString();
          const delivery=before.email?'queued':'manual-review';
          db.prepare('INSERT INTO ops_customer_amendments(id,tenant_id,customer_id,actor_id,at,version,before_json,after_json,workflow_version,delivery_status) VALUES(?,?,?,?,?,?,?,?,1,?)')
            .run(amendmentId,actor.tid,id,actor.oid,at,version+1,JSON.stringify(before),JSON.stringify(after),delivery);
          audit(actor.tid,actor.oid,id,'customer-amendment-requested');
          return {status:202,body:{customer:customerView(row,admin),amendmentId,confirmationStatus:'pending'}};
        });
        const amendmentId='amendmentId' in result.body?result.body.amendmentId:undefined;
        if(result.status===202&&typeof amendmentId==='string'){
          await deliver(amendmentId,actor.tid,actor.oid);
          const row=customerRow(id,actor.tid);
          if(row)return {status:202,body:{customer:customerView(row,admin),amendmentId,confirmationStatus:'pending'}};
        }
        return result;
      }
      if(pathname===routePrefix+'/amend/pending'){
        if(!admin)throw new DomainError(403,'Head office access required.');
        z.object({}).strict().parse(payload);
        const rows=db.prepare(`SELECT * FROM ops_customers c WHERE tenant_id=? AND EXISTS
          (SELECT 1 FROM ops_customer_amendments a WHERE a.customer_id=c.id AND a.tenant_id=c.tenant_id AND a.confirmation_status='pending')
          ORDER BY name_search,id LIMIT 51`).all(actor.tid) as unknown as Row[];
        return {status:200,body:{customers:rows.slice(0,50).map(r=>({id:r.id,code:r.code,name:r.name,amendment:statusView(pendingRow(r)!)})),more:rows.length>50}};
      }
      if(pathname===routePrefix+'/amend/retry'||pathname===routePrefix+'/amend/cancel'){
        if(!admin)throw new DomainError(403,'Head office access required.');
        const {id}=targetSchema.parse(payload);
        const a=amendmentRow(id,actor.tid);
        if(!a)return {status:404,body:{error:'NOT_FOUND'}};
        if(a.workflow_version!==1||a.confirmation_status!=='pending')return {status:409,body:{error:'AMENDMENT_NOT_ACTIONABLE'}};
        if(pathname.endsWith('/retry')){
          if(!sendConfirmation)return {status:503,body:{error:'DELIVERY_NOT_CONFIGURED'}};
          if(a.delivery_status==='manual-review')return {status:409,body:{error:'MANUAL_REVIEW_REQUIRED'}};
          await deliver(id,actor.tid,actor.oid);
        }else{
          const cancelled=write(()=>{
            const result=db.prepare("UPDATE ops_customer_amendments SET confirmation_status='cancelled',decision_at=?,token_digest=NULL,token_expires=NULL WHERE id=? AND tenant_id=? AND confirmation_status='pending' AND workflow_version=1")
              .run(new Date(clock()).toISOString(),id,actor.tid);
            if(result.changes===1)audit(actor.tid,actor.oid,a.customer_id,'customer-amendment-cancelled');
            return result.changes===1;
          });
          if(!cancelled)return {status:409,body:{error:'AMENDMENT_NOT_ACTIONABLE'}};
        }
        const row=customerRow(a.customer_id,actor.tid);
        if(!row)return {status:404,body:{error:'NOT_FOUND'}};
        return {status:200,body:{customer:customerView(row,admin)}};
      }
      if (pathname === routePrefix+'/audit') {
        if (!admin) throw new DomainError(403,'Head office access required.');
        const {after=0}=auditSchema.parse(payload);
        const rows=db.prepare(`SELECT sequence,CASE WHEN actor_kind='staff' THEN actor_id ELSE NULL END AS actorId,CASE WHEN actor_kind='customer-email' THEN actor_id ELSE NULL END AS requestActorId,actor_kind AS actorKind,target_id AS customerId,action,at
          FROM ops_customer_audit WHERE tenant_id=? AND sequence>? ORDER BY sequence LIMIT 101`)
          .all(actor.tid,after) as unknown as {sequence:number; actorId:string; customerId:string; action:string; at:string}[];
        const entries=rows.slice(0,100);
        return {status:200,body:{entries,nextAfter:rows.length>100?entries[entries.length-1].sequence:null}};
      }
      return {status:404,body:{error:'NOT_FOUND'}};
    } catch(error) {
      if (error instanceof ZodError) return {status:400,body:{error:'INVALID_CUSTOMER_REQUEST'}};
      if (error instanceof DomainError) return {status:error.status,body:{error:error.status===401?'UNAUTHENTICATED':'FORBIDDEN'}};
      // Never send DB internals, customer values, tokens or stack traces to the browser.
      return {status:500,body:{error:'DEVELOPMENT_SERVER_ERROR'}};
    }
  }
  return Object.freeze({handle,close:()=>db.close()});
}

