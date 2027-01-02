// Head Office-only development staging. Imports never create receipts or release POs.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {csvCell,hasRole,type Actor} from '../../shared/model.js';
import {businessDate} from '../../shared/proposal.js';
import {bankKey,bankRegisterHeaders,bankBatchHeaders,bankMonthlyHeaders,parseBankCsv,inspectNativeBankCsv,importSchema,bankListSchema,bankReviewSchema,monthlySchema,type BankInput} from '../../shared/bank.js';
import {receiptInputSchema} from '../../shared/order.js';
import type {z} from 'zod';
type ReceiptInput=z.infer<typeof receiptInputSchema>;
type Order={id:string;reference:string;invoiceReference:string;quoteReference:string;version:number;acceptedDate:string;outstandingCents:number};
type Receipt={reference:string;order_id:string;bank_key:string;credit_date:string;amount_cents:number};
type Item={seq:number;id:string;tenant_id:string;bank_key:string;bank_reference:string;credit_date:string;payment_reference:string;amount_cents:number;batch_id:string;version:number;state:string;order_reference:string|null;receipt_reference:string|null;review_evidence:string|null;reviewed_by:string|null;reviewed_at:string|null};
type Batch={id:string;tenant_id:string;kind:'Daily'|'Monthly';month:string;source:string;at:string;actor_id:string;hash:string;row_count:number;net_cents:number;opening_cents:number|null;closing_cents:number|null;rows_json:string|null};
class Rejected extends Error{constructor(public code:string,public status=409){super(code);}}
function must(value:unknown,code:string,status=409):asserts value{if(!value)throw new Rejected(code,status);}
const ok=(body:unknown,status=200)=>({body,status});
const csv=(rows:readonly (readonly unknown[])[])=>rows.map(row=>row.map(csvCell).join(',')).join('\r\n');
const rand=(v:number|null)=>v===null?'':v/100;
const prefix='/api/operations/bank/';
const same=(a:Item,b:BankInput)=>a.credit_date===b.date&&a.amount_cents===b.amountCents&&bankKey(a.payment_reference)===bankKey(b.paymentReference);
export function createBankWorkflow(db:DatabaseSync,clock:()=>number,write:<T>(fn:()=>T)=>T,orders:(tenant:string)=>Order[],record:(actor:Actor,p:ReceiptInput)=>{receipt:{reference:string}}){
 db.exec(`
 CREATE TABLE IF NOT EXISTS ops_bank_batches(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,kind TEXT NOT NULL,month TEXT NOT NULL,source TEXT NOT NULL,at TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),hash TEXT NOT NULL,row_count INTEGER NOT NULL,net_cents INTEGER NOT NULL,opening_cents INTEGER,closing_cents INTEGER,rows_json TEXT,UNIQUE(tenant_id,hash));
 CREATE TABLE IF NOT EXISTS ops_bank_items(seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,bank_key TEXT NOT NULL,bank_reference TEXT NOT NULL,credit_date TEXT NOT NULL,payment_reference TEXT NOT NULL,amount_cents INTEGER NOT NULL,batch_id TEXT NOT NULL REFERENCES ops_bank_batches(id),version INTEGER NOT NULL,state TEXT NOT NULL,order_reference TEXT,receipt_reference TEXT,review_evidence TEXT,reviewed_by TEXT REFERENCES users(id),reviewed_at TEXT,UNIQUE(tenant_id,bank_key));
 CREATE INDEX IF NOT EXISTS ops_bank_items_date ON ops_bank_items(tenant_id,credit_date);
 CREATE TABLE IF NOT EXISTS ops_bank_events(seq INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),action TEXT NOT NULL,target_id TEXT NOT NULL,at TEXT NOT NULL,detail TEXT NOT NULL);
 `);
 const now=()=>new Date(clock()).toISOString(),today=()=>businessDate(clock());
 const event=(a:Actor,action:string,id:string,detail:string)=>db.prepare('INSERT INTO ops_bank_events(tenant_id,actor_id,action,target_id,at,detail) VALUES(?,?,?,?,?,?)').run(a.tid,a.oid,action,id,now(),detail);
 const item=(tenant:string,key:string)=>db.prepare('SELECT * FROM ops_bank_items WHERE tenant_id=? AND bank_key=?').get(tenant,key) as Item|undefined;
 const existingReceipt=(tenant:string,key:string)=>db.prepare('SELECT reference,order_id,bank_key,credit_date,amount_cents FROM ops_receipts WHERE tenant_id=? AND bank_key=?').get(tenant,key) as Receipt|undefined;
 const items=(tenant:string,month:string)=>db.prepare('SELECT * FROM ops_bank_items WHERE tenant_id=? AND substr(credit_date,1,7)=? ORDER BY seq').all(tenant,month) as Item[];
 const batches=(tenant:string,month:string)=>db.prepare('SELECT * FROM ops_bank_batches WHERE tenant_id=? AND month=? ORDER BY rowid').all(tenant,month) as Batch[];
 const cancelledOrder=(tenant:string,id:string)=>db.prepare("SELECT o.reference,o.invoice_reference FROM ops_orders o JOIN ops_quotes q ON q.id=o.quote_id AND q.tenant_id=o.tenant_id WHERE o.tenant_id=? AND o.id=? AND q.status='Cancelled'").get(tenant,id) as {reference:string;invoice_reference:string}|undefined;
 const suggestions=(x:Item,os:Order[])=>x.amount_cents>0?os.filter(o=>[o.reference,o.invoiceReference,o.quoteReference].some(v=>bankKey(v)===bankKey(x.payment_reference))):[];
 const view=(x:Item,os:Order[])=>{
  const s=suggestions(x,os),prior=existingReceipt(x.tenant_id,x.bank_key),previousOrder=prior?os.find(o=>o.id===prior.order_id)??cancelledOrder(x.tenant_id,prior.order_id):undefined;
  return {id:x.id,version:x.version,seq:x.seq,bankReference:x.bank_reference,date:x.credit_date,paymentReference:x.payment_reference,amountCents:x.amount_cents,batchId:x.batch_id,state:x.state,
   suggestedInvoice:s.length===1?s[0].invoiceReference:null,suggestedOrder:s.length===1?s[0].reference:null,suggestedOutstandingCents:s.length===1?s[0].outstandingCents:null,
   priorReceipt:prior?{reference:prior.reference,orderReference:previousOrder?.reference??null,consistent:prior.credit_date===x.credit_date&&prior.amount_cents===x.amount_cents}:null,
   orderReference:x.order_reference,receiptReference:x.receipt_reference,evidence:x.review_evidence,reviewedBy:x.reviewed_by,reviewedAt:x.reviewed_at};
 };
 const batchView=(b:Batch)=>({id:b.id,kind:b.kind,month:b.month,source:b.source,at:b.at,importedBy:b.actor_id,rowCount:b.row_count,netCents:b.net_cents,openingCents:b.opening_cents,closingCents:b.closing_cents});
 function monthly(b:Batch){
  const final=JSON.parse(b.rows_json!) as BankInput[],daily=items(b.tenant_id,b.month),byKey=new Map(daily.map(x=>[x.bank_key,x])),expected=new Map(final.map(x=>[x.bankKey,x]));
  const missing=final.filter(r=>!byKey.has(r.bankKey)),extra=daily.filter(r=>!expected.has(r.bank_key)),conflicts=final.filter(r=>byKey.has(r.bankKey)&&!same(byKey.get(r.bankKey)!,r));
  const unreviewed=daily.filter(r=>['Pending','Held'].includes(r.state));
  const rs=db.prepare('SELECT reference,order_id,bank_key,credit_date,amount_cents FROM ops_receipts WHERE tenant_id=? AND substr(credit_date,1,7)=?').all(b.tenant_id,b.month) as Receipt[];
  const badReceipts=rs.filter(r=>{const d=byKey.get(r.bank_key);return !d||d.state!=='Matched'||d.receipt_reference!==r.reference||d.credit_date!==r.credit_date||d.amount_cents!==r.amount_cents;});
  const balanceDifferenceCents=b.closing_cents!-b.opening_cents!-b.net_cents;
  const closedPeriod=b.month<today().slice(0,7);
  const ready=closedPeriod&&!missing.length&&!extra.length&&!conflicts.length&&!unreviewed.length&&!badReceipts.length&&!balanceDifferenceCents;
  return {id:b.id,month:b.month,missing:missing.map(r=>r.bankReference),extra:extra.map(r=>r.bank_reference),conflicts:conflicts.map(r=>r.bankReference),unreviewed:unreviewed.map(r=>r.bank_reference),badReceipts:badReceipts.map(r=>r.reference),balanceDifferenceCents,closedPeriod,status:ready?'Balanced for review':'Review required'};
 }
 function rowCsv(x:Item,os:Order[]){const v=view(x,os);return [v.bankReference,v.date,v.paymentReference,rand(v.amountCents),v.batchId,v.state,v.suggestedInvoice??'',v.orderReference??'',v.receiptReference??'',v.evidence??'',v.reviewedBy??'',v.reviewedAt??''];}
 function batchCsv(b:Batch){return [b.id,b.kind,b.month,b.source,b.at,b.actor_id,b.row_count,rand(b.net_cents),rand(b.opening_cents),rand(b.closing_cents)];}
 async function handle(path:string,a:Actor,payload:unknown){
  try{
   must(hasRole(a,'Admin'),'FORBIDDEN',403);const tenant=a.tid;
   if(path===prefix+'import'){
    const parsed=importSchema.safeParse(payload);must(parsed.success,'INVALID_STATEMENT',400);const p=parsed.data;
    let rows:BankInput[];
    try{
     const native=inspectNativeBankCsv(p.csv);
     if(native){must(p.kind==='Daily','NATIVE_DAILY_FILE_ONLY',400);return ok({nativePreview:native,staged:false});}
     rows=parseBankCsv(p.csv);
    }catch(e){if(e instanceof Rejected)throw e;throw new Rejected('INVALID_STATEMENT_OR_DUPLICATE_ROW',400);}
    must(p.month<=today().slice(0,7)&&rows.every(x=>x.date.slice(0,7)===p.month&&x.date<=today()),'INVALID_STATEMENT_DATE',400);
    must(rows.length||p.kind==='Monthly','EMPTY_DAILY_STATEMENT',400);
    const net=rows.reduce((n,r)=>n+r.amountCents,0);
    const opening=p.kind==='Monthly'?p.openingCents:null,closing=p.kind==='Monthly'?p.closingCents:null;
    const hash=createHash('sha256').update(JSON.stringify([p.kind,p.month,opening,closing,[...rows].sort((a,b)=>a.bankKey.localeCompare(b.bankKey)).map(r=>[r.bankKey,r.date,bankKey(r.paymentReference),r.amountCents])])).digest('hex');
    return write(()=>{
     const prior=db.prepare('SELECT * FROM ops_bank_batches WHERE tenant_id=? AND hash=?').get(tenant,hash) as Batch|undefined;
     if(prior)return ok({batch:batchView(prior),replayed:true,...(prior.kind==='Monthly'?{report:monthly(prior)}:{})});
     const id=randomUUID();
     if(p.kind==='Daily')for(const r of rows){const old=item(tenant,r.bankKey);must(!old||same(old,r),'BANK_REFERENCE_CONFLICT');const recorded=existingReceipt(tenant,r.bankKey);must(!recorded||recorded.credit_date===r.date&&recorded.amount_cents===r.amountCents,'BANK_RECEIPT_CONFLICT');}
     db.prepare('INSERT INTO ops_bank_batches VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,tenant,p.kind,p.month,p.source,now(),a.oid,hash,rows.length,net,opening,closing,p.kind==='Monthly'?JSON.stringify(rows):null);
     let inserted=0;
     if(p.kind==='Daily')for(const r of rows){if(item(tenant,r.bankKey))continue;db.prepare("INSERT INTO ops_bank_items(id,tenant_id,bank_key,bank_reference,credit_date,payment_reference,amount_cents,batch_id,version,state) VALUES(?,?,?,?,?,?,?,?,1,'Pending')").run(randomUUID(),tenant,r.bankKey,r.bankReference,r.date,r.paymentReference,r.amountCents,id);inserted++;}
     event(a,'statement-imported',id,p.kind+' / '+rows.length+' rows / '+inserted+' new');
     const b=db.prepare('SELECT * FROM ops_bank_batches WHERE id=?').get(id) as Batch;
     return ok({batch:batchView(b),inserted,replayed:false,...(b.kind==='Monthly'?{report:monthly(b)}:{})},201);
    });
   }
   if(path===prefix+'list'||path===prefix+'export'){
    const parsed=bankListSchema.safeParse(payload);must(parsed.success,'INVALID_BANK_REQUEST',400);const p=parsed.data,os=orders(tenant),bs=batches(tenant,p.month),rs=items(tenant,p.month);
    if(path===prefix+'export'){
     must(rs.length<=997&&bs.length<=997,'EXPORT_CAPACITY_REVIEW');
     return write(()=>{event(a,'bank-register-exported',p.month,'Private values-only export');return ok({transactionsCsv:csv([bankRegisterHeaders,...rs.map(x=>rowCsv(x,os))]),batchesCsv:csv([bankBatchHeaders,...bs.map(batchCsv)]),monthlyCsv:csv([bankMonthlyHeaders,...bs.filter(b=>b.kind==='Monthly').map(b=>{const r=monthly(b);return [r.id,r.month,r.missing.length,r.extra.length,r.conflicts.length,r.unreviewed.length,r.badReceipts.length,rand(r.balanceDifferenceCents),r.status];})])});});
    }
    const page=rs.filter(r=>r.seq>(p.after??0)).slice(0,51);
    return ok({items:page.slice(0,50).map(x=>view(x,os)),nextAfter:page.length>50?page[49].seq:null,batches:bs.slice(-50).map(batchView),transactionCount:rs.length,pendingCount:rs.filter(r=>['Pending','Held'].includes(r.state)).length});
   }
   if(path===prefix+'monthly'){
    const parsed=monthlySchema.safeParse(payload);must(parsed.success,'INVALID_BANK_REQUEST',400);
    const b=db.prepare("SELECT * FROM ops_bank_batches WHERE id=? AND tenant_id=? AND kind='Monthly'").get(parsed.data.id,tenant) as Batch|undefined;must(b,'NOT_FOUND',404);return ok({report:monthly(b)});
   }
   if(path===prefix+'review'){
    const parsed=bankReviewSchema.safeParse(payload);must(parsed.success,'INVALID_BANK_REVIEW',400);const p=parsed.data;
    return write(()=>{
     const x=db.prepare('SELECT * FROM ops_bank_items WHERE id=? AND tenant_id=?').get(p.id,tenant) as Item|undefined;must(x,'NOT_FOUND',404);
     must(x.version===p.version,'STALE_BANK_ITEM');must(['Pending','Held'].includes(x.state),'ALREADY_REVIEWED');
     let state:string=p.action==='Hold'?'Held':p.action,orderRef:string|null=null,receiptRef:string|null=null;
     const os=orders(tenant),prior=existingReceipt(tenant,x.bank_key);
     if(p.action==='Match'){
      must(x.amount_cents>0,'CREDIT_REQUIRED');
      const historical=prior&&cancelledOrder(tenant,prior.order_id);
      if(prior&&historical){
        must([historical.reference,historical.invoice_reference].some(ref=>bankKey(ref)===bankKey(p.orderReference))&&prior.credit_date===x.credit_date&&prior.amount_cents===x.amount_cents,'BANK_RECEIPT_CONFLICT');
        receiptRef=prior.reference;
        orderRef=historical.reference;
      }else{
      const o=os.find(o=>bankKey(o.reference)===bankKey(p.orderReference)||bankKey(o.invoiceReference)===bankKey(p.orderReference));must(o,'ORDER_NOT_FOUND',404);
      if(prior){must(prior.order_id===o.id&&prior.credit_date===x.credit_date&&prior.amount_cents===x.amount_cents,'BANK_RECEIPT_CONFLICT');receiptRef=prior.reference;}
      else {must(x.credit_date>=o.acceptedDate&&x.amount_cents<=o.outstandingCents,'PAYMENT_EXCEPTION_REVIEW');const result=record(a,{id:o.id,version:o.version,bankReference:x.bank_reference,creditDate:x.credit_date,amountCents:x.amount_cents,evidence:'Bank import '+x.batch_id+'; '+p.evidence,confirmed:true});receiptRef=result.receipt.reference;}
      orderRef=o.reference;
      }
      state='Matched';
     }else if(p.action!=='Hold'){
      must(!prior,'BANK_RECEIPT_CONFLICT');
      must(p.action==='Non-sale credit'?x.amount_cents>0:x.amount_cents<0,'WRONG_TRANSACTION_SIGN');
     }
     db.prepare('UPDATE ops_bank_items SET version=version+1,state=?,order_reference=?,receipt_reference=?,review_evidence=?,reviewed_by=?,reviewed_at=? WHERE id=?').run(state,orderRef,receiptRef,p.evidence,a.oid,now(),x.id);
     event(a,'transaction-reviewed',x.id,JSON.stringify({previous:x.state,state,orderRef,receiptRef,evidence:p.evidence}));
     return ok({item:view(item(tenant,x.bank_key)!,orders(tenant))});
    });
   }
   return ok({error:'NOT_FOUND'},404);
  }catch(e){if(e instanceof Rejected)return ok({error:e.code},e.status);throw e;}
 }
 return {handle,hasStaged:(tenant:string,key:string)=>!!item(tenant,key)};
}

