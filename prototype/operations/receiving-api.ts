// Isolated approved-account physical receipt and custody ledger.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {z,ZodError} from 'zod';
import {csvCell,hasRole,type Actor} from '../../shared/model.js';
import {businessDate} from '../../shared/proposal.js';
import {locationSchema,assignReceivingSchema,receiptSchema,receiptResolutionSchema,receivingQueueSchema,locationHeaders,receivingAssignmentHeaders,goodsReceiptHeaders,stockCustodyHeaders} from '../../shared/receiving.js';
const prefix='/api/operations/receiving/';
class Rejected extends Error{constructor(public code:string,public status=409){super(code);}}
function must(v:unknown,code:string,status=409):asserts v{if(!v)throw new Rejected(code,status);}
const ok=(body:unknown,status=200)=>({status,body});
const ref=(k:string,id:string)=>'DDD-'+k+'-'+id.replaceAll('-','').toUpperCase();
const key=(s:string)=>s.normalize('NFKC').trim().toUpperCase();
const csv=(rows:readonly (readonly unknown[])[])=>rows.map(r=>r.map(csvCell).join(',')).join('\r\n');
type Location={id:string;reference:string;tenant_id:string;code:string;name:string;receiver_id:string;request_id:string;request_json:string;actor_id:string;created_at:string};
type Assignment={id:string;reference:string;tenant_id:string;line_reference:string;po_reference:string;order_reference:string;location_id:string;receiver_id:string;sales_code:string;description:string;quantity:number;serial_required:number;dispatched_date:string;evidence:string;request_id:string;request_json:string;actor_id:string;created_at:string};
type Receipt={id:string;reference:string;tenant_id:string;assignment_id:string;request_id:string;request_json:string;received_date:string;delivery_note:string;delivery_key:string;method:string;courier:string;waybill:string;quantity:number;condition:string;serials_json:string;initial_status:string;hold_reason:string;evidence:string;actor_id:string;created_at:string};
type Resolution={receipt_id:string;tenant_id:string;request_id:string;request_json:string;decision:string;quantity:number;serials_json:string;evidence:string;actor_id:string;created_at:string};
type Source={lineReference:string;poReference:string;orderReference:string;salesCode:string;description:string;quantity:number;serialRequired:boolean;dispatchDate:string;unassignedQuantity:number};
export function createReceivingWorkflow(db:DatabaseSync,clock:()=>number,write:<T>(fn:()=>T)=>T){
 db.exec(`
  CREATE TABLE IF NOT EXISTS ops_stock_locations(id TEXT PRIMARY KEY,reference TEXT UNIQUE NOT NULL,tenant_id TEXT NOT NULL,code TEXT NOT NULL,name TEXT NOT NULL,receiver_id TEXT NOT NULL REFERENCES users(id),request_id TEXT NOT NULL,request_json TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(tenant_id,code),UNIQUE(tenant_id,request_id));
  CREATE TABLE IF NOT EXISTS ops_receiving_assignments(id TEXT PRIMARY KEY,reference TEXT UNIQUE NOT NULL,tenant_id TEXT NOT NULL,line_reference TEXT NOT NULL,po_reference TEXT NOT NULL,order_reference TEXT NOT NULL,location_id TEXT NOT NULL REFERENCES ops_stock_locations(id),receiver_id TEXT NOT NULL REFERENCES users(id),sales_code TEXT NOT NULL,description TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),serial_required INTEGER NOT NULL CHECK(serial_required IN (0,1)),dispatched_date TEXT NOT NULL,evidence TEXT NOT NULL,request_id TEXT NOT NULL,request_json TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(tenant_id,request_id));
  CREATE TABLE IF NOT EXISTS ops_goods_receipts(id TEXT PRIMARY KEY,reference TEXT UNIQUE NOT NULL,tenant_id TEXT NOT NULL,assignment_id TEXT NOT NULL REFERENCES ops_receiving_assignments(id),request_id TEXT NOT NULL,request_json TEXT NOT NULL,received_date TEXT NOT NULL,delivery_note TEXT NOT NULL,delivery_key TEXT NOT NULL,method TEXT NOT NULL,courier TEXT NOT NULL,waybill TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>=0),condition TEXT NOT NULL,serials_json TEXT NOT NULL,initial_status TEXT NOT NULL,hold_reason TEXT NOT NULL,evidence TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(tenant_id,request_id),UNIQUE(tenant_id,assignment_id,delivery_key));
  CREATE TABLE IF NOT EXISTS ops_goods_receipt_resolutions(receipt_id TEXT PRIMARY KEY REFERENCES ops_goods_receipts(id),tenant_id TEXT NOT NULL,request_id TEXT NOT NULL,request_json TEXT NOT NULL,decision TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>=0),serials_json TEXT NOT NULL,evidence TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(tenant_id,request_id));
  CREATE TABLE IF NOT EXISTS ops_stock_custody(id TEXT PRIMARY KEY,reference TEXT UNIQUE NOT NULL,tenant_id TEXT NOT NULL,receipt_id TEXT NOT NULL REFERENCES ops_goods_receipts(id),assignment_id TEXT NOT NULL REFERENCES ops_receiving_assignments(id),location_id TEXT NOT NULL REFERENCES ops_stock_locations(id),quantity INTEGER NOT NULL CHECK(quantity>0),serial TEXT,serial_key TEXT,actor_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(tenant_id,serial_key));
  CREATE TABLE IF NOT EXISTS ops_receiving_events(sequence INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),target_id TEXT NOT NULL,action TEXT NOT NULL,at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS ops_receiving_receiver ON ops_receiving_assignments(tenant_id,receiver_id);
 `);
 const now=()=>new Date(clock()).toISOString(),today=()=>businessDate(clock());
 const admin=(a:Actor)=>hasRole(a,'Admin');
 const event=(a:Actor,id:string,action:string)=>db.prepare('INSERT INTO ops_receiving_events(tenant_id,actor_id,target_id,action,at) VALUES(?,?,?,?,?)').run(a.tid,a.oid,id,action,now());
 const loc=(tid:string,id:string)=>{const v=db.prepare('SELECT * FROM ops_stock_locations WHERE tenant_id=? AND id=?').get(tid,id) as Location|undefined;must(v,'NOT_FOUND',404);return v;};
 const assignment=(a:Actor,id:string)=>{const v=db.prepare('SELECT * FROM ops_receiving_assignments WHERE tenant_id=? AND id=?').get(a.tid,id) as Assignment|undefined;must(v&&(admin(a)||v.receiver_id===a.oid),'NOT_FOUND',404);return v;};
 const resolution=(r:Receipt)=>db.prepare('SELECT * FROM ops_goods_receipt_resolutions WHERE tenant_id=? AND receipt_id=?').get(r.tenant_id,r.id) as Resolution|undefined;
 const receipts=(x:Assignment)=>db.prepare('SELECT * FROM ops_goods_receipts WHERE tenant_id=? AND assignment_id=? ORDER BY rowid').all(x.tenant_id,x.id) as Receipt[];
 const confirmed=(x:Assignment)=>(db.prepare('SELECT COALESCE(SUM(quantity),0) AS n FROM ops_stock_custody WHERE tenant_id=? AND assignment_id=?').get(x.tenant_id,x.id) as {n:number}).n;
 const held=(x:Assignment)=>receipts(x).some(r=>r.initial_status==='Held'&&!resolution(r));
 const receiptCount=(r:Receipt)=>(db.prepare('SELECT COALESCE(SUM(quantity),0) AS n FROM ops_stock_custody WHERE tenant_id=? AND receipt_id=?').get(r.tenant_id,r.id) as {n:number}).n;
 function receiptView(r:Receipt,a:Actor){const decision=resolution(r),qty=receiptCount(r);return {id:r.id,reference:r.reference,receivedDate:r.received_date,deliveryNote:r.delivery_note,method:r.method,courier:r.courier,waybill:r.waybill,receivedQuantity:r.quantity,condition:r.condition,serials:JSON.parse(r.serials_json) as string[],confirmedQuantity:qty,confirmedSerials:decision?JSON.parse(decision.serials_json) as string[]:r.initial_status==='Confirmed'?JSON.parse(r.serials_json) as string[]:[],status:decision?(decision.decision==='Reject / return review'?'Rejected — return review':decision.quantity===r.quantity?'Resolved — confirmed':'Resolved — confirmed with return review'):r.initial_status,holdReason:r.hold_reason,recordedAt:r.created_at,...(admin(a)?{evidence:r.evidence,actorId:r.actor_id,resolution:decision}:{} )};}
 function assignmentView(x:Assignment,a:Actor){const l=loc(a.tid,x.location_id),done=confirmed(x);return {id:x.id,reference:x.reference,locationCode:l.code,locationName:l.name,salesCode:x.sales_code,description:x.description,quantity:x.quantity,serialRequired:!!x.serial_required,dispatchedDate:x.dispatched_date,confirmedQuantity:done,outstandingQuantity:x.quantity-done,status:held(x)?'Held for Head Office':done===x.quantity?'Received':done?'Partially received':'Awaiting receipt',receipts:receipts(x).map(r=>receiptView(r,a)),...(admin(a)?{poReference:x.po_reference,lineReference:x.line_reference,orderReference:x.order_reference,receiverId:x.receiver_id,evidence:x.evidence,assignedBy:x.actor_id,assignedAt:x.created_at}:{} )};}
 function sources(tid:string):Source[]{
   const rows=db.prepare(`SELECT l.line_reference,l.quantity,l.order_reference,l.order_id,r.reference AS po_reference,d.dispatch_date,o.snapshot_json,q.snapshot_json AS quote_json,q.reference AS quote_reference
    FROM ops_supplier_draft_lines l JOIN ops_supplier_po_releases r ON l.draft_id=r.draft_id AND l.tenant_id=r.tenant_id
    JOIN ops_supplier_po_dispatches d ON l.draft_id=d.draft_id AND l.tenant_id=d.tenant_id
    JOIN ops_orders o ON l.order_id=o.id AND l.tenant_id=o.tenant_id JOIN ops_quotes q ON o.quote_id=q.id AND o.tenant_id=q.tenant_id
    WHERE l.tenant_id=? ORDER BY r.reference,l.line_reference`).all(tid) as Array<{line_reference:string;quantity:number;order_reference:string;order_id:string;po_reference:string;dispatch_date:string;snapshot_json:string;quote_json:string;quote_reference:string}>;
   return rows.map(r=>{const safe=(JSON.parse(r.snapshot_json) as {invoice:{lines:Array<{lineReference:string;salesCode:string;description:string;quantity:number}>}}).invoice.lines.find(l=>l.lineReference===r.line_reference);const privateLine=(JSON.parse(r.quote_json) as {quote:{lines:Array<{lineNumber:number;privateReview:{productClass:string}}>}}).quote.lines.find(l=>r.quote_reference+'-L'+l.lineNumber===r.line_reference);
     must(safe&&privateLine&&safe.quantity===r.quantity,'RECEIVING_LOCKED_LINE_MISMATCH');const assigned=(db.prepare('SELECT COALESCE(SUM(quantity),0) AS n FROM ops_receiving_assignments WHERE tenant_id=? AND line_reference=?').get(tid,r.line_reference) as {n:number}).n;
     return {lineReference:r.line_reference,poReference:r.po_reference,orderReference:r.order_reference,salesCode:safe.salesCode,description:safe.description,quantity:r.quantity,serialRequired:['New laptop','Refurbished laptop','Desktop/other system'].includes(privateLine.privateReview.productClass),dispatchDate:r.dispatch_date,unassignedQuantity:r.quantity-assigned};});
 }
 function activeUser(id:string){const user=db.prepare("SELECT id,name,role FROM users WHERE id=? AND status='active'").get(id);must(user,'RECEIVER_NOT_ACTIVE');return user;}
 function createLocation(a:Actor,p:z.infer<typeof locationSchema>){
   const prior=db.prepare('SELECT * FROM ops_stock_locations WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId) as Location|undefined;
   if(prior){must(prior.request_json===JSON.stringify(p)&&prior.actor_id===a.oid,'LOCATION_REQUEST_CONFLICT');return ok({location:prior});}
   activeUser(p.receiverId);must(!db.prepare('SELECT 1 FROM ops_stock_locations WHERE tenant_id=? AND code=?').get(a.tid,p.code),'LOCATION_CODE_EXISTS');
   const id=randomUUID();db.prepare('INSERT INTO ops_stock_locations VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,ref('LOC',id),a.tid,p.code,p.name,p.receiverId,p.requestId,JSON.stringify(p),a.oid,now());event(a,id,'receiving-location-created');return ok({location:loc(a.tid,id)},201);
 }
 function assign(a:Actor,p:z.infer<typeof assignReceivingSchema>){
   const prior=db.prepare('SELECT * FROM ops_receiving_assignments WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId) as Assignment|undefined;
   if(prior){must(prior.request_json===JSON.stringify(p)&&prior.actor_id===a.oid,'RECEIVING_ASSIGNMENT_CONFLICT');return ok({assignment:assignmentView(prior,a)});}
   const l=loc(a.tid,p.locationId);activeUser(l.receiver_id);const s=sources(a.tid).find(x=>x.lineReference===p.lineReference);must(s&&s.unassignedQuantity>=p.quantity,'RECEIVING_ASSIGNMENT_EXCEEDS_DISPATCH');
   const id=randomUUID();db.prepare('INSERT INTO ops_receiving_assignments VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,ref('RA',id),a.tid,s.lineReference,s.poReference,s.orderReference,l.id,l.receiver_id,s.salesCode,s.description,p.quantity,s.serialRequired?1:0,s.dispatchDate,p.evidence,p.requestId,JSON.stringify(p),a.oid,now());
   event(a,id,'receiving-assigned');return ok({assignment:assignmentView(assignment(a,id),a)},201);
 }
 function serialProblem(tid:string,serials:string[],qty:number,required:boolean){
   if((required||serials.length>0)&&serials.length!==qty)return 'Serial count mismatch';
   const keys=serials.map(key);if(new Set(keys).size!==keys.length)return 'Duplicate serial in receipt';
   if(keys.some(k=>db.prepare('SELECT 1 FROM ops_stock_custody WHERE tenant_id=? AND serial_key=?').get(tid,k)))return 'Serial already confirmed in custody';
   return '';
 }
 function postCustody(a:Actor,x:Assignment,r:Receipt,qty:number,serials:string[]){
   must(qty>0&&qty<=x.quantity-confirmed(x),'RECEIPT_QTY_EXCEEDS_ASSIGNMENT');must(!serialProblem(a.tid,serials,qty,!!x.serial_required),'RECEIPT_SERIAL_REVIEW_REQUIRED');
   const rows=serials.length?serials.map(s=>({quantity:1,serial:s})): [{quantity:qty,serial:null}];
   for(const row of rows){const id=randomUUID();db.prepare('INSERT INTO ops_stock_custody VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,ref('STK',id),a.tid,r.id,x.id,x.location_id,row.quantity,row.serial,row.serial===null?null:key(row.serial),a.oid,now());}
 }
 function record(a:Actor,p:z.infer<typeof receiptSchema>){
   const x=assignment(a,p.id);
   const old=db.prepare('SELECT * FROM ops_goods_receipts WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId) as Receipt|undefined;
   if(old){must(old.request_json===JSON.stringify(p)&&old.actor_id===a.oid,'RECEIPT_REQUEST_CONFLICT');return ok({assignment:assignmentView(x,a),receipt:receiptView(old,a)});}
   must(!held(x),'RECEIVING_EXCEPTION_OPEN');must(confirmed(x)<x.quantity,'RECEIVING_ALREADY_COMPLETE');
   must(p.receivedDate>=x.dispatched_date&&p.receivedDate<=today(),'RECEIVING_DATE_INVALID');
   const deliveryKey=JSON.stringify([key(p.deliveryNote),p.method,key(p.courier),key(p.waybill)]);
   must(!db.prepare('SELECT 1 FROM ops_goods_receipts WHERE tenant_id=? AND assignment_id=? AND delivery_key=?').get(a.tid,x.id,deliveryKey),'DUPLICATE_GOODS_RECEIPT');
   const remaining=x.quantity-confirmed(x);
   const problem=p.condition!=='Matched'?p.condition:p.receivedQuantity===0?'No units reported':p.receivedQuantity>remaining?'Excess quantity':serialProblem(a.tid,p.serials,p.receivedQuantity,!!x.serial_required);
   const id=randomUUID(),status=problem?'Held':'Confirmed';
   db.prepare('INSERT INTO ops_goods_receipts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,ref('GR',id),a.tid,x.id,p.requestId,JSON.stringify(p),p.receivedDate,p.deliveryNote,deliveryKey,p.method,p.courier,p.waybill,p.receivedQuantity,p.condition,JSON.stringify(p.serials),status,problem,p.evidence,a.oid,now());
   const r=db.prepare('SELECT * FROM ops_goods_receipts WHERE tenant_id=? AND id=?').get(a.tid,id) as Receipt;
   if(!problem)postCustody(a,x,r,p.receivedQuantity,p.serials);
   event(a,id,problem?'goods-receipt-held':'goods-receipt-confirmed');return ok({assignment:assignmentView(x,a),receipt:receiptView(r,a)},201);
 }
 function resolveReceipt(a:Actor,p:z.infer<typeof receiptResolutionSchema>){
   const r=db.prepare('SELECT * FROM ops_goods_receipts WHERE tenant_id=? AND id=?').get(a.tid,p.id) as Receipt|undefined;must(r,'NOT_FOUND',404);const x=assignment(a,r.assignment_id);
   const old=resolution(r);if(old){must(old.request_json===JSON.stringify(p)&&old.actor_id===a.oid,'RECEIPT_RESOLUTION_LOCKED');return ok({assignment:assignmentView(x,a)});}
   must(r.initial_status==='Held','RECEIPT_NOT_HELD');must(!db.prepare('SELECT 1 FROM ops_goods_receipt_resolutions WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId),'RECEIPT_RESOLUTION_CONFLICT');
   must(p.acceptedQuantity<=r.quantity&&p.acceptedQuantity<=x.quantity-confirmed(x),'RECEIPT_QTY_EXCEEDS_ASSIGNMENT');
   if(p.decision==='Confirm matched units')postCustody(a,x,r,p.acceptedQuantity,p.serials);
   db.prepare('INSERT INTO ops_goods_receipt_resolutions VALUES(?,?,?,?,?,?,?,?,?,?)').run(r.id,a.tid,p.requestId,JSON.stringify(p),p.decision,p.acceptedQuantity,JSON.stringify(p.serials),p.evidence,a.oid,now());
   event(a,r.id,'goods-receipt-resolved');return ok({assignment:assignmentView(x,a)},201);
 }
 function queue(a:Actor,query:string){
   const rows=(admin(a)?db.prepare('SELECT * FROM ops_receiving_assignments WHERE tenant_id=? ORDER BY rowid DESC').all(a.tid):db.prepare('SELECT * FROM ops_receiving_assignments WHERE tenant_id=? AND receiver_id=? ORDER BY rowid DESC').all(a.tid,a.oid)) as Assignment[];
   const q=key(query),selected=rows.filter(x=>!q||key(x.reference+' '+x.sales_code+' '+x.description+(admin(a)?' '+x.po_reference:'')).includes(q));
   return ok({assignments:selected.slice(0,100).map(x=>assignmentView(x,a)),more:selected.length>100,...(admin(a)?{locations:(db.prepare('SELECT id,reference,code,name,receiver_id AS receiverId FROM ops_stock_locations WHERE tenant_id=? ORDER BY code').all(a.tid)),receivers:db.prepare("SELECT id,name,role FROM users WHERE status='active' ORDER BY name").all(),sources:sources(a.tid).filter(s=>s.unassignedQuantity>0&&(!q||key(s.poReference+' '+s.salesCode+' '+s.description).includes(q))).slice(0,100)}:{})});
 }
 function exportRegisters(a:Actor){
   const locations=db.prepare('SELECT * FROM ops_stock_locations WHERE tenant_id=? ORDER BY code').all(a.tid) as Location[],assignments=db.prepare('SELECT * FROM ops_receiving_assignments WHERE tenant_id=? ORDER BY rowid').all(a.tid) as Assignment[];
   const receiptRows=assignments.flatMap(x=>receipts(x).map(r=>{const v=receiptView(r,a),dec=resolution(r);return [r.reference,x.reference,loc(a.tid,x.location_id).code,r.received_date,r.delivery_note,r.method,r.courier,r.waybill,r.quantity,r.condition,JSON.parse(r.serials_json).join(' | '),r.initial_status,r.hold_reason,r.actor_id,r.created_at,r.evidence,v.confirmedQuantity,v.status,dec?.decision??'',dec?.evidence??'',dec?.actor_id??'',dec?.created_at??''];}));
   const custody=db.prepare('SELECT c.reference,r.reference AS receipt_ref,x.reference AS assignment_ref,x.order_reference,l.code,x.sales_code,c.quantity,c.serial,c.actor_id,c.created_at FROM ops_stock_custody c JOIN ops_goods_receipts r ON c.receipt_id=r.id AND c.tenant_id=r.tenant_id JOIN ops_receiving_assignments x ON c.assignment_id=x.id AND c.tenant_id=x.tenant_id JOIN ops_stock_locations l ON c.location_id=l.id AND c.tenant_id=l.tenant_id WHERE c.tenant_id=? ORDER BY c.rowid').all(a.tid) as Array<Record<string,unknown>>;
   return ok({locationsCsv:csv([locationHeaders,...locations.map(l=>[l.reference,l.code,l.name,l.receiver_id,l.actor_id,l.created_at])]),assignmentsCsv:csv([receivingAssignmentHeaders,...assignments.map(x=>{const v=assignmentView(x,a);return [x.reference,x.po_reference,x.line_reference,x.order_reference,loc(a.tid,x.location_id).code,x.receiver_id,x.sales_code,x.description,x.quantity,x.serial_required?'Yes':'No',v.confirmedQuantity,v.outstandingQuantity,v.status,x.evidence,x.actor_id,x.created_at];})]),receiptsCsv:csv([goodsReceiptHeaders,...receiptRows]),custodyCsv:csv([stockCustodyHeaders,...custody.map(c=>[c.reference,c.receipt_ref,c.assignment_ref,c.order_reference,c.code,c.sales_code,c.quantity,c.serial??'','Confirmed receipt — order reserved',c.actor_id,c.created_at])])});
 }
 function handle(path:string,a:Actor,payload:unknown){
   try{
     must(hasRole(a,'Admin','SalesRep'),'FORBIDDEN',403);
     if(path===prefix+'queue')return queue(a,receivingQueueSchema.parse(payload).query);
     if(path===prefix+'record'){const p=receiptSchema.parse(payload);return write(()=>record(a,p));}
     must(admin(a),'FORBIDDEN',403);
     if(path===prefix+'location'){const p=locationSchema.parse(payload);return write(()=>createLocation(a,p));}
     if(path===prefix+'assign'){const p=assignReceivingSchema.parse(payload);return write(()=>assign(a,p));}
     if(path===prefix+'resolve'){const p=receiptResolutionSchema.parse(payload);return write(()=>resolveReceipt(a,p));}
     if(path===prefix+'export'){z.object({}).strict().parse(payload);return exportRegisters(a);}
     return ok({error:'NOT_FOUND'},404);
   }catch(e){if(e instanceof Rejected)return ok({error:e.code},e.status);if(e instanceof ZodError)return ok({error:'INVALID_RECEIVING_REQUEST'},400);throw e;}
 }
 return {handle};
}
