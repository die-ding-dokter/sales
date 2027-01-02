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
    CREATE TABLE IF NOT EXISTS ops_transfer_notices(
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, recipient TEXT NOT NULL,
      target TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, created TEXT NOT NULL,
      seen TEXT, UNIQUE(tenant,recipient,target,kind));
    CREATE TABLE IF NOT EXISTS ops_transfer_moves(
      parcel TEXT NOT NULL REFERENCES ops_transfer_parcels(reference),
      step TEXT NOT NULL CHECK(step IN ('DEPART','REPORT','RESOLVE')),
      state TEXT NOT NULL CHECK(state IN ('IN_TRANSIT','HELD','RECEIVED')),
      actor TEXT NOT NULL, quantity INTEGER NOT NULL, serial TEXT NOT NULL,
      condition TEXT NOT NULL, evidence TEXT NOT NULL, recorded TEXT NOT NULL,
      PRIMARY KEY(parcel,step));
    CREATE TRIGGER IF NOT EXISTS moves_no_edit BEFORE UPDATE ON ops_transfer_moves
      BEGIN SELECT RAISE(ABORT,'LOCKED'); END;
    CREATE TRIGGER IF NOT EXISTS moves_no_delete BEFORE DELETE ON ops_transfer_moves
      BEGIN SELECT RAISE(ABORT,'LOCKED'); END;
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
  function notice(tenant:string,target:string,kind:string,message:string,...recipients:string[]) {
    for(const recipient of new Set(recipients))
      db.prepare('INSERT INTO ops_transfer_notices VALUES(?,?,?,?,?,?,?,NULL)')
        .run(randomUUID(),tenant,required(recipient),target,kind,message,new Date().toISOString());
  }
  function route(a:Actor,transfer:string) {
    const row=db.prepare(`SELECT r.actor,r.product,r.quantity,s.receiver_id sender,d.receiver_id receiver,
      s.code origin,d.code destination FROM ops_transfer_requests r
      JOIN ops_stock_locations s ON s.id=r.origin AND s.tenant_id=r.tenant
      JOIN ops_stock_locations d ON d.id=r.destination AND d.tenant_id=r.tenant
      WHERE r.reference=? AND r.tenant=?`).get(transfer,a.tid);
    valid(row,'ROUTE');
    return {sender:String(row.sender),receiver:String(row.receiver),requester:String(row.actor),
      summary:transfer+' '+row.origin+' → '+row.destination+' '+row.product+' × '+row.quantity};
  }
  function movement(a:Actor,parcel:string,step:'DEPART'|'REPORT'|'RESOLVE',qty:number,
    serial:string,condition:string,evidence:string) {
    valid(Number.isSafeInteger(qty)&&qty>=0 && typeof serial==='string' && serial.length<=200,'INVALID_REPORT');
    evidence=required(evidence);
    serial=serial.normalize('NFKC').trim().toUpperCase();
    valid(['GOOD','DAMAGED','MISSING','OTHER'].includes(condition),'CONDITION');
    return write(a,step,()=>{
      const p=db.prepare(`SELECT p.transfer,p.quantity,c.serial_key,b.actor approver
        FROM ops_transfer_parcels p JOIN ops_transfer_approvals b ON b.transfer=p.transfer
        JOIN ops_stock_custody c ON c.id=b.custody AND c.tenant_id=p.tenant
        WHERE p.reference=? AND p.tenant=?`).get(parcel,a.tid);
      valid(p,'NOT_FOUND');
      const r=route(a,String(p.transfer));
      if(step==='RESOLVE') admin(a);
      else valid(a.roles.includes('SalesRep')||a.roles.includes('Admin'),'DENIED');
      if(step!=='RESOLVE') valid(a.oid===(step==='DEPART'?r.sender:r.receiver),'WRONG_OFFICE');
      const get=(k:string)=>db.prepare('SELECT * FROM ops_transfer_moves WHERE parcel=? AND step=?').get(parcel,k);
      const prior=get(step);
      if(prior){
        valid(prior.actor===a.oid && prior.quantity===qty && prior.serial===serial &&
          prior.condition===condition && prior.evidence===evidence,'REPLAY_CONFLICT');
        return {reference:parcel,state:String(prior.state)};
      }
      if(step==='REPORT') valid(get('DEPART'),'NOT_DISPATCHED');
      if(step==='RESOLVE') valid(get('REPORT')?.state==='HELD','NO_EXCEPTION');
      const exact=qty===p.quantity && serial===(p.serial_key??'') && condition==='GOOD';
      valid(step==='REPORT'||exact,'MISMATCH');
      const state=step==='DEPART'?'IN_TRANSIT':exact?'RECEIVED':'HELD';
      db.prepare('INSERT INTO ops_transfer_moves VALUES(?,?,?,?,?,?,?,?,?)')
        .run(parcel,step,state,a.oid,qty,serial,condition,evidence,new Date().toISOString());
      notice(a.tid,parcel,state,r.summary+' · '+parcel+' · '+state,
        r.sender,r.receiver,String(p.approver),r.requester);
      return {reference:parcel,state};
    });
  }
  return {
    custody(a:Actor,parcel:string){
      admin(a);
      const row=db.prepare(`SELECT p.reference,p.transfer,p.quantity,b.custody,
        COALESCE(m.state,'RESERVED') state,
        CASE WHEN m.state='RECEIVED' THEN r.destination
             WHEN m.state IS NULL THEN r.origin ELSE NULL END location_id
        FROM ops_transfer_parcels p JOIN ops_transfer_requests r ON r.reference=p.transfer
        JOIN ops_transfer_approvals b ON b.transfer=p.transfer
        LEFT JOIN ops_transfer_moves m ON m.parcel=p.reference
        WHERE p.tenant=? AND p.reference=?
        ORDER BY CASE m.step WHEN 'RESOLVE' THEN 3 WHEN 'REPORT' THEN 2 ELSE 1 END DESC LIMIT 1`)
        .get(a.tid,parcel);
      valid(row,'NOT_FOUND');
      return row;
    },
    inbox(a:Actor){
      return db.prepare('SELECT * FROM ops_transfer_notices WHERE tenant=? AND recipient=? ORDER BY rowid')
        .all(a.tid,a.oid);
    },
    read(a:Actor,id:string){
      valid(db.prepare('UPDATE ops_transfer_notices SET seen=COALESCE(seen,?) WHERE tenant=? AND recipient=? AND id=?')
        .run(new Date().toISOString(),a.tid,a.oid,id).changes,'NOT_FOUND');
    },
    depart:(a:Actor,id:string,n:number,serial:string,evidence:string)=>movement(a,id,'DEPART',n,serial,'GOOD',evidence),
    receive:(a:Actor,id:string,n:number,serial:string,condition:string,evidence:string)=>movement(a,id,'REPORT',n,serial,condition,evidence),
    resolve:(a:Actor,id:string,n:number,serial:string,evidence:string)=>movement(a,id,'RESOLVE',n,serial,'GOOD',evidence),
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
        const r=route(a,transfer);
        notice(a.tid,transfer,'APPROVED',r.summary+' · Pack and hold for Head Office '+method+' instructions.',r.requester,r.sender);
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
        const r=route(a,transfer);
        notice(a.tid,reference,'TRACKING',r.summary+' · '+reference+' × '+quantity+' · '+(hand?'Handover':'Waybill')+' '+(handover??waybill)+' · Await departure confirmation.',r.requester,r.sender,r.receiver);
        return {reference,tracking:handover??waybill!};
      });
    }
  };
}
