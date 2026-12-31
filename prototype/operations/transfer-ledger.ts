// Development ledger only. Actor comes from the authenticated server session.
import type {DatabaseSync} from 'node:sqlite';
import type {Actor} from '../../shared/model.js';
import {randomUUID} from 'node:crypto';

function valid(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
function required(value: string) {
  valid(typeof value === 'string' && value.trim() && value.length <= 200, 'INVALID_FIELD');
  return value.trim();
}
const ref = (kind:string) => 'DDD-'+kind+'-'+randomUUID().replaceAll('-','').toUpperCase();

export function transferLedger(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ops_transfer_requests(
      reference TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL,
      origin TEXT NOT NULL REFERENCES ops_stock_locations(id),
      destination TEXT NOT NULL REFERENCES ops_stock_locations(id),
      product TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0),
      reason TEXT NOT NULL, created TEXT NOT NULL, CHECK(origin<>destination));
    CREATE TABLE IF NOT EXISTS ops_transfer_approvals(
      transfer TEXT PRIMARY KEY REFERENCES ops_transfer_requests(reference),
      custody TEXT NOT NULL REFERENCES ops_stock_custody(id),
      method TEXT NOT NULL CHECK(method IN ('HAND','COURIER')),
      actor TEXT NOT NULL, approved TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ops_transfer_parcels(
      reference TEXT PRIMARY KEY, transfer TEXT NOT NULL REFERENCES ops_transfer_approvals(transfer),
      tenant TEXT NOT NULL, request_key TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0),
      party TEXT NOT NULL, waybill TEXT, handover TEXT UNIQUE,
      actor TEXT NOT NULL, issued TEXT NOT NULL,
      CHECK((waybill IS NULL)<>(handover IS NULL)), UNIQUE(tenant,request_key),
      UNIQUE(tenant,party COLLATE NOCASE,waybill COLLATE NOCASE));
    CREATE TRIGGER IF NOT EXISTS transfer_no_edit BEFORE UPDATE ON ops_transfer_parcels
      BEGIN SELECT RAISE(ABORT,'LOCKED'); END;
    CREATE TRIGGER IF NOT EXISTS transfer_no_delete BEFORE DELETE ON ops_transfer_parcels
      BEGIN SELECT RAISE(ABORT,'LOCKED'); END;
  `);
  function write<T>(a:Actor,action:string,fn:()=>T & {reference:string}) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      db.prepare('INSERT INTO ops_receiving_events(tenant_id,actor_id,target_id,action,at) VALUES(?,?,?,?,?)')
        .run(a.tid,a.oid,result.reference,action,new Date().toISOString());
      db.exec('COMMIT');
      return result;
    } catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  function admin(a:Actor){ valid(a.roles.includes('Admin'),'HEAD_OFFICE_ONLY'); }
  return {
    request(a:Actor,origin:string,destination:string,product:string,quantity:number,reason:string) {
      valid(a.roles.includes('SalesRep')||a.roles.includes('Admin'),'DENIED');
      valid(Number.isSafeInteger(quantity)&&quantity>0,'QUANTITY');
      return write(a,'TRANSFER_REQUEST',()=>{
        valid(db.prepare('SELECT id FROM ops_stock_locations WHERE tenant_id=? AND id IN (?,?)')
          .all(a.tid,origin,destination).length===2,'ROUTE');
        const reference=ref('TR');
        db.prepare('INSERT INTO ops_transfer_requests VALUES(?,?,?,?,?,?,?,?,?)')
          .run(reference,a.tid,a.oid,origin,destination,required(product),quantity,required(reason),new Date().toISOString());
        return {reference};
      });
    },
    approve(a:Actor,transfer:string,custody:string,method:'HAND'|'COURIER') {
      admin(a);
      return write(a,'TRANSFER_APPROVED',()=>{
        valid(db.prepare(`SELECT 1 FROM ops_transfer_requests r
          JOIN ops_stock_custody c ON c.tenant_id=r.tenant AND c.location_id=r.origin
          JOIN ops_receiving_assignments x ON x.id=c.assignment_id AND x.tenant_id=r.tenant AND x.sales_code=r.product
          WHERE r.tenant=? AND r.reference=? AND c.id=? AND r.quantity<=c.quantity-
          (SELECT COALESCE(SUM(t.quantity),0) FROM ops_transfer_approvals p
           JOIN ops_transfer_requests t ON t.reference=p.transfer WHERE p.custody=c.id)`)
          .get(a.tid,transfer,custody),'UNAVAILABLE');
        db.prepare('INSERT INTO ops_transfer_approvals VALUES(?,?,?,?,?)')
          .run(transfer,custody,method,a.oid,new Date().toISOString());
        return {reference:transfer};
      });
    },
    activate(a:Actor,transfer:string,key:string,quantity:number,party:string,verifiedWaybill?:string) {
      admin(a);
      key=required(key);
      party=required(party);
      valid(Number.isSafeInteger(quantity)&&quantity>0,'QUANTITY');
      return write(a,'PARCEL_ACTIVATION_CHECK',()=>{
        const approval=db.prepare(`SELECT p.method,r.quantity FROM ops_transfer_approvals p
          JOIN ops_transfer_requests r ON r.reference=p.transfer WHERE r.tenant=? AND p.transfer=?`)
          .get(a.tid,transfer);
        valid(approval,'NOT_APPROVED');
        const hand=approval.method==='HAND';
        valid(hand ? verifiedWaybill===undefined : typeof verifiedWaybill==='string','METHOD');
        const waybill=hand?null:required(verifiedWaybill!);
        const prior=db.prepare('SELECT * FROM ops_transfer_parcels WHERE tenant=? AND request_key=?').get(a.tid,key);
        if(prior){
          valid(prior.transfer===transfer && prior.quantity===quantity && prior.party===party &&
            prior.actor===a.oid && prior.waybill===waybill,'REPLAY_CONFLICT');
          return {reference:String(prior.reference),tracking:String(prior.handover??prior.waybill)};
        }
        const used=db.prepare('SELECT SUM(quantity) AS n FROM ops_transfer_parcels WHERE transfer=?').get(transfer);
        valid(quantity<=Number(approval.quantity)-Number(used?.n??0),'OVERALLOCATED');
        const reference=ref('PKG'),handover=hand?ref('HO'):null;
        db.prepare('INSERT INTO ops_transfer_parcels VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(reference,transfer,a.tid,key,quantity,party,waybill,handover,a.oid,new Date().toISOString());
        return {reference,tracking:handover??waybill!};
      });
    }
  };
}
