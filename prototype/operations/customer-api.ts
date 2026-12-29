// Isolated development pilot only: customer register backed by the existing
// invitation database. The HTTP adapter authenticates transport and supplies
// the server-side session cookie; no browser-supplied actor is trusted.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import { createCustomer, canSeeCustomer, customerSchema, customerDetailsSchema, type Customer } from '../../shared/customer.js';
import { actorFromSession } from '../../shared/session-actor.js';
import { DomainError, hasRole } from '../../shared/model.js';

type Auth = { session(token: string): unknown };
type Result = { status: number; body: unknown };
type Row = { id: string; code: string; tenant_id: string; owner_id: string;
  name: string; email: string; phone: string; kind: Customer['kind'];
  created_at: string; updated_at: string; version: number; details_json: string };
const routePrefix = '/api/operations/customers';
const querySchema = z.object({ query: z.string().trim().min(2).max(160) }).strict();
const amendmentSchema = z.object({id:z.string().min(1).max(100),version:z.number().int().positive(),changes:z.object({name:z.string().optional(),email:z.string().optional(),phone:z.string().optional(),kind:z.enum(['Individual','Business']).optional(),...customerDetailsSchema.shape}).strict()}).strict();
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

export function createCustomerApi({auth, path, clock=Date.now}: {
  auth: Auth; path: string; clock?: () => number
}) {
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
  } catch (error) { db.close(); throw error; }
  const write = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); db.exec('COMMIT'); return result; }
    catch(error) { db.exec('ROLLBACK'); throw error; }
  };

  async function handle({method, pathname, session, payload}: {
    method: string; pathname: string; session?: string; payload: unknown
  }): Promise<Result> {
    try {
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
        const q=normal(querySchema.parse(payload).query);
        const rows=db.prepare(`SELECT * FROM ops_customers WHERE tenant_id=?
          AND (lower(code)=? OR lower(id)=?
          OR instr(name_search,?)>0 OR instr(email_search,?)>0 OR instr(phone_search,?)>0)
          ORDER BY name_search,id LIMIT 51`).all(actor.tid,q,q,q,q,q) as unknown as Row[];
        const visible=rows.filter(r=>canSeeCustomer(actor,toCustomer(r)));
        return {status:200,body:{customers:visible.slice(0,50).map(r=>view(r,admin)),more:visible.length>50}};
      }
      if (pathname === routePrefix+'/amend') {
        if (!hasRole(actor,'SalesRep','Manager','Admin')) throw new DomainError(403,'Sales access is required.');
        const {id,version,changes}=amendmentSchema.parse(payload);
        return write(() => {
          const row=db.prepare('SELECT * FROM ops_customers WHERE id=? AND tenant_id=?').get(id,actor.tid) as unknown as Row|undefined;
          if (!row || !canSeeCustomer(actor,toCustomer(row))) return {status:404,body:{error:'NOT_FOUND'}};
          if (row.version!==version) return {status:409,body:{error:'STALE_CUSTOMER_VERSION'}};
          const before=customerSchema.parse({name:row.name,email:row.email,phone:row.phone,kind:row.kind,...readDetails(row)});
          const after=customerSchema.parse({...before,...changes});
          if (JSON.stringify(before)===JSON.stringify(after)) return {status:200,body:{customer:view(row,admin)}};
          const {name,email,phone,kind,...details}=after;
          const at=new Date(clock()).toISOString(), amendmentId=randomUUID();
          const updated:Row={...row,name,email,phone,kind,details_json:JSON.stringify(details),updated_at:at,version:version+1};
          db.prepare('UPDATE ops_customers SET name=?,email=?,phone=?,kind=?,details_json=?,name_search=?,email_search=?,phone_search=?,updated_at=?,version=? WHERE id=? AND tenant_id=? AND version=?').run(name,email,phone,kind,updated.details_json,normal(name),normal(email),normal(phone),at,updated.version,id,actor.tid,version);
          db.prepare('INSERT INTO ops_customer_amendments(id,tenant_id,customer_id,actor_id,at,version,before_json,after_json) VALUES(?,?,?,?,?,?,?,?)').run(amendmentId,actor.tid,id,actor.oid,at,updated.version,JSON.stringify(before),JSON.stringify(after));
          db.prepare('INSERT INTO ops_customer_audit(tenant_id,actor_id,target_id,action,at) VALUES(?,?,?,?,?)').run(actor.tid,actor.oid,id,'customer-amended',at);
          return {status:200,body:{customer:view(updated,admin),amendmentId,confirmationStatus:'pending'}};
        });
      }
      if (pathname === routePrefix+'/audit') {
        if (!admin) throw new DomainError(403,'Head office access required.');
        const {after=0}=auditSchema.parse(payload);
        const rows=db.prepare(`SELECT sequence,actor_id AS actorId,target_id AS customerId,action,at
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

