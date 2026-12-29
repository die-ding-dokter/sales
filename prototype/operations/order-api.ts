// Private, isolated development workflow. Acceptance never equals payment.
// One immutable order/invoice per accepted quote; one receipt per unique bank credit.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {ZodError,type z} from 'zod';
import {createBankWorkflow} from './bank-api.js';
import {csvCell,hasRole,type Actor} from '../../shared/model.js';
import {businessDate} from '../../shared/proposal.js';
import {paymentGate,type PaymentEvidence} from '../../shared/operations-rules.js';
import {type CalculatedQuote} from '../../shared/formal-quote.js';
import {orderIdSchema,orderIssueSchema,receiptInputSchema,orderSummaryHeaders,orderRegisterHeaders,paymentLogHeaders,receiptRegisterHeaders} from '../../shared/order.js';
const prefix='/api/operations/orders/';
type QuoteRow={id:string;tenant_id:string;reference:string;customer_id:string;owner_id:string;approved_by:string|null;status:string;version:number;snapshot_json:string|null;response_json:string|null};
type Lock={customerCode:string;customerName:string;customerVersion:number;quote:CalculatedQuote};
type Response={decision:string;date:string;channel:string;contact:string;evidence:string};
type Customer={code:string;version:number;details_json:string};
type OrderRow={id:string;tenant_id:string;quote_id:string;customer_id:string;owner_id:string;reference:string;invoice_reference:string;issue_date:string;accepted_date:string;created_by:string;version:number;snapshot_json:string};
type ReceiptRow={id:string;tenant_id:string;order_id:string;reference:string;bank_reference:string;bank_key:string;credit_date:string;receipt_date:string;amount_cents:number;cumulative_cents:number;outstanding_cents:number;evidence:string;verified_by:string;created_at:string};
type SafeInvoice={customerCode:string;customerName:string;customerVersion:number;billingAddress:string;quoteReference:string;lines:Array<{lineReference:string;salesCode:string;description:string;specification:string;condition:string;quantity:number;retailCents:number;lineCents:number}>;standardCents:number;discountCents:number;productTotalCents:number;deliveryMode:string;deliveryChargeCents:number;vatCents:0;totalCents:number};
type Snapshot={invoice:SafeInvoice;lockedLandedCents:number;quoteApprovedBy:string;lockedLineRefs:string[]};
class Rejected extends Error{constructor(public code:string,public status=409){super(code);}}
function must(value:unknown,code:string,status=409):asserts value{if(!value)throw new Rejected(code,status);}
const ok=(body:unknown,status=200)=>({status,body});
const csv=(rows:readonly (readonly unknown[])[])=>rows.map(row=>row.map(csvCell).join(',')).join('\r\n');
const rand=(cents:number)=>cents/100;
const ref=(kind:string,id:string)=>'DDD-'+kind+'-'+id.replaceAll('-','').toUpperCase();
const parse=(o:OrderRow)=>JSON.parse(o.snapshot_json) as Snapshot;
const bankKey=(s:string)=>s.normalize('NFKC').replace(/\s+/g,' ').trim().toUpperCase();

export function createOrderWorkflow(db:DatabaseSync,clock:()=>number,write:<T>(fn:()=>T)=>T){
  db.exec(`
    CREATE TABLE IF NOT EXISTS ops_orders(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,quote_id TEXT NOT NULL REFERENCES ops_quotes(id),
      customer_id TEXT NOT NULL REFERENCES ops_customers(id),owner_id TEXT NOT NULL REFERENCES users(id),reference TEXT NOT NULL UNIQUE,
      invoice_reference TEXT NOT NULL UNIQUE,issue_date TEXT NOT NULL,accepted_date TEXT NOT NULL,created_by TEXT NOT NULL REFERENCES users(id),
      version INTEGER NOT NULL,snapshot_json TEXT NOT NULL,UNIQUE(tenant_id,quote_id));
    CREATE INDEX IF NOT EXISTS ops_orders_customer ON ops_orders(tenant_id,customer_id);
    CREATE TABLE IF NOT EXISTS ops_receipts(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES ops_orders(id),
      reference TEXT NOT NULL UNIQUE,bank_reference TEXT NOT NULL,bank_key TEXT NOT NULL,credit_date TEXT NOT NULL,receipt_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK(amount_cents>0),cumulative_cents INTEGER NOT NULL,outstanding_cents INTEGER NOT NULL CHECK(outstanding_cents>=0),
      evidence TEXT NOT NULL,verified_by TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(tenant_id,bank_key));
    CREATE TABLE IF NOT EXISTS ops_order_events(sequence INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES ops_orders(id),
      actor_id TEXT NOT NULL REFERENCES users(id),action TEXT NOT NULL,receipt_id TEXT REFERENCES ops_receipts(id),at TEXT NOT NULL);
  `);
  const today=()=>businessDate(clock()),now=()=>new Date(clock()).toISOString();
  const quote=(id:string,tenant:string)=>{const q=db.prepare('SELECT * FROM ops_quotes WHERE id=? AND tenant_id=?').get(id,tenant) as QuoteRow|undefined;must(q,'NOT_FOUND',404);return q;};
  const order=(id:string,tenant:string)=>{const o=db.prepare('SELECT * FROM ops_orders WHERE id=? AND tenant_id=?').get(id,tenant) as OrderRow|undefined;must(o,'NOT_FOUND',404);return o;};
  const byQuote=(id:string,tenant:string)=>db.prepare('SELECT * FROM ops_orders WHERE quote_id=? AND tenant_id=?').get(id,tenant) as OrderRow|undefined;
  const receipts=(o:OrderRow)=>db.prepare('SELECT * FROM ops_receipts WHERE tenant_id=? AND order_id=? ORDER BY rowid').all(o.tenant_id,o.id) as ReceiptRow[];
  const event=(o:OrderRow,a:Actor,action:string,receiptId:string|null=null)=>db.prepare('INSERT INTO ops_order_events(tenant_id,order_id,actor_id,action,receipt_id,at) VALUES(?,?,?,?,?,?)').run(o.tenant_id,o.id,a.oid,action,receiptId,now());
  function amounts(o:OrderRow,rs:ReceiptRow[]){
    const s=parse(o);
    const p:PaymentEvidence[]=rs.map(r=>({reference:r.bank_key,orderReference:o.reference,creditDate:r.credit_date,verifiedDate:r.receipt_date,amountCents:r.amount_cents,verifiedBy:r.verified_by,evidenceReference:r.evidence,confirmed:true}));
    return paymentGate({reference:o.reference,invoiceReference:o.invoice_reference,approvedCents:s.invoice.totalCents,acceptedDate:o.accepted_date,approvedBy:o.created_by,lockedLineCount:s.lockedLineRefs.length,lockedLandedCents:s.lockedLandedCents},p);
  }
  function safeReceipt(o:OrderRow,r:ReceiptRow){return {reference:r.reference,orderReference:o.reference,invoiceReference:o.invoice_reference,customerCode:parse(o).invoice.customerCode,customerName:parse(o).invoice.customerName,creditDate:r.credit_date,receiptDate:r.receipt_date,amountCents:r.amount_cents,cumulativeCents:r.cumulative_cents,outstandingCents:r.outstanding_cents};}
  function view(o:OrderRow,a:Actor){
    const s=parse(o),rs=receipts(o),p=amounts(o,rs);
    return {id:o.id,reference:o.reference,invoiceReference:o.invoice_reference,invoiceDate:o.issue_date,acceptedDate:o.accepted_date,version:o.version,invoice:s.invoice,
      verifiedCents:p.clearedCents,outstandingCents:p.outstandingCents,paymentStatus:p.cleared?'Cleared':p.clearedCents?'Partially paid':'Unpaid',
      nextStep:p.cleared?'Await separate Head Office reconciliation and purchasing review':'Await verified bank credit',
      purchaseReleased:false,receipts:rs.map(r=>safeReceipt(o,r)),
      ...(hasRole(a,'Admin')?{ownerId:o.owner_id,createdBy:o.created_by,quoteApprovedBy:s.quoteApprovedBy,lockedLandedCents:s.lockedLandedCents,lockedLineRefs:s.lockedLineRefs,privateReceipts:rs.map(r=>({reference:r.reference,bankReference:r.bank_reference,evidence:r.evidence,verifiedBy:r.verified_by}))}:{})};
  }
  function issuedSnapshot(q:QuoteRow):Snapshot{
    must(q.status==='Accepted'&&q.snapshot_json&&q.response_json&&q.approved_by,'ACCEPTED_QUOTE_REQUIRED');
    const s=JSON.parse(q.snapshot_json) as Lock,d=JSON.parse(q.response_json) as Response;
    must(d.decision==='Accepted'&&d.date&&d.evidence&&d.contact&&d.date>=s.quote.issuedDate&&d.date<=s.quote.validUntil&&d.date<=today(),'ACCEPTANCE_EVIDENCE_REQUIRED');
    const c=db.prepare('SELECT code,version,details_json FROM ops_customers WHERE id=? AND tenant_id=?').get(q.customer_id,q.tenant_id) as Customer|undefined;
    must(c&&c.code===s.customerCode&&c.version===s.customerVersion,'CUSTOMER_REVIEW_REQUIRED');
    must(!db.prepare("SELECT 1 FROM ops_customer_amendments WHERE tenant_id=? AND customer_id=? AND confirmation_status='pending'").get(q.tenant_id,q.customer_id),'CUSTOMER_REVIEW_REQUIRED');
    const k=s.quote;
    must(Number.isSafeInteger(k.totalCents)&&k.totalCents>0&&k.vatCents===0&&k.totalCents===k.productTotalCents+k.deliveryChargeCents&&k.lines.length>0,'QUOTE_SNAPSHOT_INVALID');
    const lines=k.lines.map(l=>({lineReference:q.reference+'-L'+l.lineNumber,salesCode:l.salesCode,description:l.description,specification:l.specification,condition:l.condition,quantity:l.quantity,retailCents:l.retailCents,lineCents:l.lineCents}));
    must(new Set(lines.map(l=>l.lineReference)).size===lines.length&&lines.every(l=>Number.isSafeInteger(l.quantity)&&l.quantity>0&&l.lineCents===l.quantity*l.retailCents)&&lines.reduce((n,l)=>n+l.lineCents,0)===k.standardCents&&k.standardCents-k.discountCents===k.productTotalCents,'QUOTE_SNAPSHOT_INVALID');
    return {invoice:{customerCode:s.customerCode,customerName:s.customerName,customerVersion:s.customerVersion,billingAddress:String(JSON.parse(c.details_json).billingAddress??''),quoteReference:q.reference,lines,standardCents:k.standardCents,discountCents:k.discountCents,productTotalCents:k.productTotalCents,deliveryMode:k.deliveryMode,deliveryChargeCents:k.deliveryChargeCents,vatCents:0,totalCents:k.totalCents},lockedLandedCents:k.landedCents,quoteApprovedBy:q.approved_by,lockedLineRefs:lines.map(l=>l.lineReference)};
  }
  function verifyCredit(a:Actor,p:z.infer<typeof receiptInputSchema>){
    const tenant=a.tid;
    const o=order(p.id,tenant),k=bankKey(p.bankReference);
          const prior=db.prepare('SELECT * FROM ops_receipts WHERE tenant_id=? AND bank_key=?').get(tenant,k) as ReceiptRow|undefined;
          if(prior){must(prior.order_id===o.id&&prior.amount_cents===p.amountCents&&prior.credit_date===p.creditDate&&prior.evidence===p.evidence,'DUPLICATE_BANK_CREDIT');return {body:{order:view(o,a),receipt:safeReceipt(o,prior)},status:200};}
          must(o.version===p.version,'STALE_ORDER');must(p.creditDate>=o.accepted_date&&p.creditDate<=today(),'INVALID_CREDIT_DATE');
          const balance=amounts(o,receipts(o));must(!balance.cleared&&p.amountCents<=balance.outstandingCents,'OVERPAYMENT_REVIEW_REQUIRED');
          const id=randomUUID(),cumulative=balance.clearedCents+p.amountCents,outstanding=balance.outstandingCents-p.amountCents;
          db.prepare('INSERT INTO ops_receipts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,tenant,o.id,ref('R',id),p.bankReference,k,p.creditDate,today(),p.amountCents,cumulative,outstanding,p.evidence,a.oid,now());
          db.prepare('UPDATE ops_orders SET version=version+1 WHERE id=? AND tenant_id=?').run(o.id,tenant);
          event(o,a,'bank-credit-verified-receipt-issued',id);
          const r=db.prepare('SELECT * FROM ops_receipts WHERE id=?').get(id) as ReceiptRow;
          return {body:{order:view(order(o.id,tenant),a),receipt:safeReceipt(o,r)},status:201};
  }
  const bank=createBankWorkflow(db,clock,write,tenant=>(db.prepare('SELECT * FROM ops_orders WHERE tenant_id=?').all(tenant) as OrderRow[]).map(o=>({
    id:o.id,reference:o.reference,invoiceReference:o.invoice_reference,quoteReference:parse(o).invoice.quoteReference,version:o.version,acceptedDate:o.accepted_date,outstandingCents:amounts(o,receipts(o)).outstandingCents
  })),(a,p)=>verifyCredit(a,p).body);
  async function handle(path:string,a:Actor,payload:unknown){
    const admin=hasRole(a,'Admin'),tenant=a.tid;
    try{
      must(hasRole(a,'Admin','Manager','SalesRep'),'FORBIDDEN',403);
      if(path.startsWith('/api/operations/bank/'))return await bank.handle(path,a,payload);
      if(path===prefix+'for-quote'){const {id}=orderIdSchema.parse(payload);quote(id,tenant);const o=byQuote(id,tenant);return ok({order:o?view(o,a):null});}
      if(path===prefix+'get'){const {id}=orderIdSchema.parse(payload);return ok({order:view(order(id,tenant),a)});}
      if(path===prefix+'issue'){
        must(admin,'FORBIDDEN',403);const p=orderIssueSchema.parse(payload);
        return write(()=>{const q=quote(p.quoteId,tenant);const existing=byQuote(q.id,tenant);if(existing)return ok({order:view(existing,a)});
          must(q.version===p.quoteVersion,'STALE_QUOTE');const snapshot=issuedSnapshot(q),d=JSON.parse(q.response_json!) as Response,id=randomUUID();
          db.prepare('INSERT INTO ops_orders VALUES(?,?,?,?,?,?,?,?,?,?,1,?)').run(id,tenant,q.id,q.customer_id,q.owner_id,ref('O',id),ref('INV',id),today(),d.date,a.oid,JSON.stringify(snapshot));
          const o=order(id,tenant);event(o,a,'order-invoice-issued');return ok({order:view(o,a)},201);
        });
      }
      if(path===prefix+'verify-credit'){
        must(admin,'FORBIDDEN',403);const p=receiptInputSchema.parse(payload);
        return write(()=>{must(!bank.hasStaged(tenant,bankKey(p.bankReference)),'BANK_REVIEW_REQUIRED');return verifyCredit(a,p);});
      }
      if(path===prefix+'export'){
        must(admin,'FORBIDDEN',403);const {id}=orderIdSchema.parse(payload);
        return write(()=>{const o=order(id,tenant),s=parse(o),rs=receipts(o),v=view(o,a);
          const summary=[o.reference,s.invoice.quoteReference,o.invoice_reference,s.invoice.customerCode,s.invoice.customerName,o.accepted_date,o.issue_date,rand(s.invoice.totalCents),rand(v.verifiedCents),rand(v.outstandingCents),v.paymentStatus,rs.length,v.nextStep];
          const register=[o.reference,s.invoice.quoteReference,s.invoice.customerCode,o.owner_id,o.accepted_date,o.invoice_reference,rand(s.invoice.totalCents),s.lockedLineRefs.length,rand(s.lockedLandedCents),o.created_by,o.issue_date];
          const payments=rs.map(r=>[r.bank_key,o.reference,r.credit_date,rand(r.amount_cents),r.evidence,r.verified_by,r.receipt_date,'Confirmed']);
          const receiptRows=rs.map(r=>[r.reference,o.reference,o.invoice_reference,s.invoice.customerCode,r.credit_date,r.receipt_date,rand(r.amount_cents),rand(r.cumulative_cents),rand(r.outstanding_cents),r.bank_key,r.evidence,r.verified_by]);
          event(o,a,'order-exported');
          return ok({summaryCsv:csv([orderSummaryHeaders,summary]),orderInputsCsv:csv([orderRegisterHeaders,register]),paymentInputsCsv:csv([paymentLogHeaders,...payments]),receiptCsv:csv([receiptRegisterHeaders,...receiptRows])});
        });
      }
      return ok({error:'NOT_FOUND'},404);
    }catch(e){if(e instanceof Rejected)return ok({error:e.code},e.status);if(e instanceof ZodError)return ok({error:'INVALID_ORDER_REQUEST'},400);throw e;}
  }
  return {handle};
}
