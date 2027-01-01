import {evaluateSupplierLines} from './supplier-lines.js';
// Private, isolated development workflow. Acceptance never equals payment.
// One immutable order/invoice per accepted quote; one receipt per unique bank credit.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {ZodError,z} from 'zod';
import {allocationState,allocationPlanSchema,allocationInputSchema,allocationPlanHeaders,allocationLedgerHeaders,supplierDraftHeaders,AllocationRuleError,type AllocationLine,type PaymentAllocation} from '../../shared/payment-allocation.js';
import {createBankWorkflow} from './bank-api.js';
import {csvCell,hasRole,type Actor} from '../../shared/model.js';
import {businessDate} from '../../shared/proposal.js';
import {paymentGate,type PaymentEvidence} from '../../shared/operations-rules.js';
import {type CalculatedQuote} from '../../shared/formal-quote.js';
import {orderIdSchema,orderIssueSchema,receiptInputSchema,orderSummaryHeaders,orderRegisterHeaders,paymentLogHeaders,receiptRegisterHeaders,purchaseReleaseSchema,purchaseReleaseHeaders,supplierPurchaseHeaders,purchaseDocumentSchema,purchaseDispatchSchema,purchaseDispatchHeaders} from '../../shared/order.js';
const prefix='/api/operations/orders/';
type QuoteRow={id:string;tenant_id:string;reference:string;customer_id:string;owner_id:string;approved_by:string|null;status:string;version:number;snapshot_json:string|null;response_json:string|null};
type Lock={customerCode:string;customerName:string;customerVersion:number;quote:CalculatedQuote};
type Response={decision:string;date:string;channel:string;contact:string;evidence:string};
type Customer={code:string;version:number;details_json:string};
type OrderRow={id:string;tenant_id:string;quote_id:string;customer_id:string;owner_id:string;reference:string;invoice_reference:string;issue_date:string;accepted_date:string;created_by:string;version:number;snapshot_json:string};
type ReceiptRow={id:string;tenant_id:string;order_id:string;reference:string;bank_reference:string;bank_key:string;credit_date:string;receipt_date:string;amount_cents:number;cumulative_cents:number;outstanding_cents:number;evidence:string;verified_by:string;created_at:string};
type SafeInvoice={labour?:Array<{description:string;amountCents:number}>;labourCents?:number;customerCode:string;customerName:string;customerVersion:number;billingAddress:string;quoteReference:string;lines:Array<{lineReference:string;salesCode:string;description:string;specification:string;condition:string;quantity:number;retailCents:number;lineCents:number}>;standardCents:number;discountCents:number;productTotalCents:number;deliveryMode:string;deliveryChargeCents:number;vatCents:0;totalCents:number};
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
    CREATE TABLE IF NOT EXISTS ops_invoice_plans(order_id TEXT PRIMARY KEY REFERENCES ops_orders(id),tenant_id TEXT NOT NULL,lines_json TEXT NOT NULL,approved_by TEXT NOT NULL REFERENCES users(id),evidence TEXT NOT NULL,approved_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ops_transfer_approvals(
      tenant_id TEXT NOT NULL, receipt TEXT NOT NULL REFERENCES ops_receipts(reference),
      invoice TEXT NOT NULL REFERENCES ops_orders(invoice_reference), amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      consent TEXT NOT NULL, actor TEXT NOT NULL REFERENCES users(id), recorded_at TEXT NOT NULL,
      PRIMARY KEY(tenant_id,receipt));
    CREATE TABLE IF NOT EXISTS ops_transfer_posts(
      tenant_id TEXT NOT NULL, receipt TEXT NOT NULL, target_id TEXT NOT NULL REFERENCES ops_orders(id),
      posted_by TEXT NOT NULL REFERENCES users(id), posted_at TEXT NOT NULL,
      PRIMARY KEY(tenant_id,receipt), FOREIGN KEY(tenant_id,receipt) REFERENCES ops_transfer_approvals(tenant_id,receipt));
    CREATE TABLE IF NOT EXISTS ops_cancel_refunds(
      tenant_id TEXT NOT NULL, receipt_id TEXT NOT NULL REFERENCES ops_receipts(id),
      bank_key TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
      evidence TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), recorded_at TEXT NOT NULL,
      PRIMARY KEY(tenant_id,bank_key));
    CREATE TABLE IF NOT EXISTS ops_receipt_allocations(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES ops_orders(id),request_id TEXT NOT NULL,reference TEXT NOT NULL UNIQUE,receipt_reference TEXT NOT NULL REFERENCES ops_receipts(reference),line_reference TEXT NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>0),actor_id TEXT NOT NULL REFERENCES users(id),evidence TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(tenant_id,request_id));
    CREATE TABLE IF NOT EXISTS ops_supplier_drafts(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,reference TEXT NOT NULL UNIQUE,request_id TEXT NOT NULL,supplier_code TEXT NOT NULL,supplier_evidence TEXT NOT NULL,created_by TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,UNIQUE(tenant_id,request_id));
    CREATE TABLE IF NOT EXISTS ops_supplier_draft_lines(draft_id TEXT NOT NULL REFERENCES ops_supplier_drafts(id),tenant_id TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES ops_orders(id),order_reference TEXT NOT NULL,invoice_reference TEXT NOT NULL,line_reference TEXT NOT NULL,supplier_sku TEXT NOT NULL,quantity INTEGER NOT NULL,unit_cost_cents INTEGER NOT NULL,PRIMARY KEY(tenant_id,line_reference));
    CREATE TABLE IF NOT EXISTS ops_supplier_draft_reviews(draft_id TEXT PRIMARY KEY REFERENCES ops_supplier_drafts(id),tenant_id TEXT NOT NULL,confirmed_by TEXT NOT NULL REFERENCES users(id),confirmed_at TEXT NOT NULL,evidence TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ops_supplier_po_releases(draft_id TEXT PRIMARY KEY REFERENCES ops_supplier_drafts(id),tenant_id TEXT NOT NULL,request_id TEXT NOT NULL,reference TEXT NOT NULL UNIQUE,goods_cents INTEGER NOT NULL CHECK(goods_cents>0),freight_cents INTEGER NOT NULL CHECK(freight_cents>=0),approved_by TEXT NOT NULL REFERENCES users(id),approved_at TEXT NOT NULL,issue_date TEXT NOT NULL,active_supplier_evidence TEXT NOT NULL,release_evidence TEXT NOT NULL,freight_funding_evidence TEXT NOT NULL,UNIQUE(tenant_id,request_id));
    CREATE TABLE IF NOT EXISTS ops_supplier_po_documents(draft_id TEXT PRIMARY KEY REFERENCES ops_supplier_po_releases(draft_id),tenant_id TEXT NOT NULL,request_id TEXT NOT NULL,request_json TEXT NOT NULL,document_json TEXT NOT NULL,digest TEXT NOT NULL,prepared_by TEXT NOT NULL REFERENCES users(id),prepared_at TEXT NOT NULL,recipient_evidence TEXT NOT NULL,UNIQUE(tenant_id,request_id));
    CREATE TABLE IF NOT EXISTS ops_supplier_po_dispatches(draft_id TEXT PRIMARY KEY REFERENCES ops_supplier_po_documents(draft_id),tenant_id TEXT NOT NULL,request_id TEXT NOT NULL,request_json TEXT NOT NULL,dispatch_date TEXT NOT NULL,channel TEXT NOT NULL,evidence TEXT NOT NULL,recorded_by TEXT NOT NULL REFERENCES users(id),recorded_at TEXT NOT NULL,UNIQUE(tenant_id,request_id));
    CREATE TABLE IF NOT EXISTS ops_order_events(sequence INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES ops_orders(id),
      actor_id TEXT NOT NULL REFERENCES users(id),action TEXT NOT NULL,receipt_id TEXT REFERENCES ops_receipts(id),at TEXT NOT NULL);
  `);
  const today=()=>businessDate(clock()),now=()=>new Date(clock()).toISOString();
  const quote=(id:string,tenant:string)=>{const q=db.prepare('SELECT * FROM ops_quotes WHERE id=? AND tenant_id=?').get(id,tenant) as QuoteRow|undefined;must(q,'NOT_FOUND',404);return q;};
  const order=(id:string,tenant:string)=>{const o=db.prepare('SELECT * FROM ops_orders WHERE id=? AND tenant_id=?').get(id,tenant) as OrderRow|undefined;must(o,'NOT_FOUND',404);must(quote(o.quote_id,tenant).status==='Accepted','ORDER_CANCELLED');return o;};
  const byQuote=(id:string,tenant:string)=>db.prepare('SELECT * FROM ops_orders WHERE quote_id=? AND tenant_id=?').get(id,tenant) as OrderRow|undefined;
  const receipts=(o:OrderRow)=>db.prepare('SELECT * FROM ops_receipts WHERE tenant_id=? AND order_id=? ORDER BY rowid').all(o.tenant_id,o.id) as ReceiptRow[];
  const event=(o:OrderRow,a:Actor,action:string,receiptId:string|null=null)=>db.prepare('INSERT INTO ops_order_events(tenant_id,order_id,actor_id,action,receipt_id,at) VALUES(?,?,?,?,?,?)').run(o.tenant_id,o.id,a.oid,action,receiptId,now());
  function transferred(o:OrderRow){
    return db.prepare(`SELECT r.*,a.amount_cents AS applied FROM ops_transfer_posts p
      JOIN ops_transfer_approvals a ON a.tenant_id=p.tenant_id AND a.receipt=p.receipt
      JOIN ops_receipts r ON r.reference=p.receipt AND r.tenant_id=p.tenant_id
      WHERE p.tenant_id=? AND p.target_id=?`).all(o.tenant_id,o.id) as (ReceiptRow & {applied:number})[];
  }
  function funding(o:OrderRow){
    return [...receipts(o).map(r=>({reference:r.reference,amountCents:r.amount_cents,reconciled:reconciled(o,r)})),
      ...transferred(o).map(r=>{
        const source=db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND id=?').get(o.tenant_id,r.order_id) as OrderRow;
        return {reference:r.reference,amountCents:r.applied,reconciled:reconciled(source,r)};
      })];
  }
  function amounts(o:OrderRow,rs:ReceiptRow[]){
    const s=parse(o);
    const p:PaymentEvidence[]=rs.map(r=>({reference:r.bank_key,orderReference:o.reference,creditDate:r.credit_date,verifiedDate:r.receipt_date,amountCents:r.amount_cents,verifiedBy:r.verified_by,evidenceReference:r.evidence,confirmed:true}));
    const bankTotal=paymentGate({reference:o.reference,invoiceReference:o.invoice_reference,approvedCents:s.invoice.totalCents,acceptedDate:o.accepted_date,approvedBy:o.created_by,lockedLineCount:s.lockedLineRefs.length,lockedLandedCents:s.lockedLandedCents},p);
    const transferredCents=transferred(o).reduce((sum,r)=>sum+r.applied,0);
    const clearedCents=bankTotal.clearedCents+transferredCents;
    return {transferredCents,clearedCents,outstandingCents:Math.max(0,s.invoice.totalCents-clearedCents),cleared:clearedCents===s.invoice.totalCents};
  }
  function safeReceipt(o:OrderRow,r:ReceiptRow){return {reference:r.reference,orderReference:o.reference,invoiceReference:o.invoice_reference,customerCode:parse(o).invoice.customerCode,customerName:parse(o).invoice.customerName,creditDate:r.credit_date,receiptDate:r.receipt_date,amountCents:r.amount_cents,cumulativeCents:r.cumulative_cents,outstandingCents:r.outstanding_cents};}
  type Candidate=AllocationLine & {standardCents:number;minimumCents:number};
  type Plan={lines_json:string;approved_by:string;evidence:string;approved_at:string};
  type Entry={id:string;reference:string;receipt_reference:string;line_reference:string;amount_cents:number;actor_id:string;evidence:string;created_at:string;order_id:string};
  function candidates(o:OrderRow):Candidate[]{
    const s=parse(o),q=quote(o.quote_id,o.tenant_id);
    must(q.snapshot_json&&q.status==='Accepted','QUOTE_SNAPSHOT_INVALID');
    const k=(JSON.parse(q.snapshot_json) as Lock).quote;
    must(k.totalCents===s.invoice.totalCents&&k.lines.length===s.invoice.lines.length,'QUOTE_SNAPSHOT_INVALID');
    const result:Candidate[]=s.invoice.lines.map(l=>{
      const source=k.lines.find(x=>q.reference+'-L'+x.lineNumber===l.lineReference);
      must(source&&source.quantity===l.quantity&&source.lineCents===l.lineCents&&source.salesCode===l.salesCode&&['New laptop','Refurbished laptop','Desktop/other system','Hardware/accessory'].includes(source.privateReview.productClass),'QUOTE_SNAPSHOT_INVALID');
      const minimumCents=source.quantity*source.privateReview.landedCents;
      must(Number.isSafeInteger(minimumCents)&&minimumCents>0&&minimumCents<=l.lineCents,'QUOTE_SNAPSHOT_INVALID');
      return {lineReference:l.lineReference,component:'Hardware',description:l.description,standardCents:l.lineCents,minimumCents,netCents:l.lineCents};
    });
    for(const [i,l] of (k.labour??[]).entries())result.push({lineReference:q.reference+'-S'+(i+1),component:'Labour',description:l.description,standardCents:l.amountCents,minimumCents:l.amountCents,netCents:l.amountCents});
    if(s.invoice.deliveryChargeCents>0)result.push({lineReference:o.invoice_reference+'-D',component:'Delivery',description:'Delivery',standardCents:s.invoice.deliveryChargeCents,minimumCents:s.invoice.deliveryChargeCents,netCents:s.invoice.deliveryChargeCents});
    return result;
  }
  const plan=(o:OrderRow)=>db.prepare('SELECT * FROM ops_invoice_plans WHERE tenant_id=? AND order_id=?').get(o.tenant_id,o.id) as Plan|undefined;
  const entries=(o:OrderRow)=>db.prepare('SELECT * FROM ops_receipt_allocations WHERE tenant_id=? AND order_id=? ORDER BY rowid').all(o.tenant_id,o.id) as Entry[];
  const asAllocation=(r:Entry):PaymentAllocation=>({reference:r.reference,receiptReference:r.receipt_reference,lineReference:r.line_reference,amountCents:r.amount_cents});
  function reconciled(o:OrderRow,r:ReceiptRow){
    const item=db.prepare('SELECT state,receipt_reference,order_reference,amount_cents,credit_date FROM ops_bank_items WHERE tenant_id=? AND bank_key=?').get(o.tenant_id,r.bank_key);
    return !item||(item.state==='Matched'&&item.receipt_reference===r.reference&&item.order_reference===o.reference&&item.amount_cents===r.amount_cents&&item.credit_date===r.credit_date);
  }
  function allocationView(o:OrderRow){
    const approved=plan(o),cs=candidates(o),ledger=entries(o);
    const verified=funding(o);
    const state=approved?allocationState(parse(o).invoice.totalCents,JSON.parse(approved.lines_json),verified,ledger.map(asAllocation)):null;
    const bankReviewRequired=verified.some(r=>!r.reconciled);
    return {candidates:cs,approved:!!approved,planApproval:approved?{actor:approved.approved_by,evidence:approved.evidence,at:approved.approved_at}:null,
      lines:state?.lines??[],receipts:verified.map(r=>({...r,unallocatedCents:state?.receipts.find(x=>x.reference===r.reference)?.unallocatedCents??r.amountCents})),
      ledger:ledger.map(r=>({...asAllocation(r),actor:r.actor_id,evidence:r.evidence,at:r.created_at})),bankReviewRequired,
      eligibleHardwareLineReferences:bankReviewRequired?[]:state?.eligibleHardwareLineReferences??[],releasedHardwareLineReferences:releasedLines(o),purchaseReleased:cs.filter(c=>c.component==='Hardware').length>0&&cs.filter(c=>c.component==='Hardware').every(c=>releasedLines(o).includes(c.lineReference))};
  }
  function approvePlan(a:Actor,p:z.infer<typeof allocationPlanSchema>){
    const o=order(p.id,a.tid);must(o.version===p.version,'STALE_ORDER');must(!plan(o),'ALLOCATION_PLAN_LOCKED');
    const cs=candidates(o);must(p.lines.length===cs.length&&new Set(p.lines.map(l=>l.lineReference)).size===cs.length,'ALLOCATION_LINE_MISMATCH');
    const lines=cs.map(c=>{const x=p.lines.find(l=>l.lineReference===c.lineReference);must(x&&x.netCents>=c.minimumCents&&x.netCents<=c.standardCents,'ALLOCATION_NET_REVIEW_REQUIRED');
      return {lineReference:c.lineReference,component:c.component,description:c.description,netCents:x.netCents};});
    allocationState(parse(o).invoice.totalCents,lines,[],[]);
    db.prepare('INSERT INTO ops_invoice_plans VALUES(?,?,?,?,?,?)').run(o.id,o.tenant_id,JSON.stringify(lines),a.oid,p.evidence,now());
    db.prepare('UPDATE ops_orders SET version=version+1 WHERE id=? AND tenant_id=?').run(o.id,o.tenant_id);event(o,a,'invoice-allocation-plan-approved');
    return ok({order:view(order(o.id,o.tenant_id),a)},201);
  }
  function allocate(a:Actor,p:z.infer<typeof allocationInputSchema>){
    const o=order(p.id,a.tid),prior=db.prepare('SELECT * FROM ops_receipt_allocations WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId) as Entry|undefined;
    if(prior){must(prior.order_id===o.id&&prior.receipt_reference===p.receiptReference&&prior.line_reference===p.lineReference&&prior.amount_cents===p.amountCents&&prior.evidence===p.evidence&&prior.actor_id===a.oid,'ALLOCATION_REQUEST_CONFLICT');return ok({order:view(o,a),allocationReference:prior.reference});}
    must(o.version===p.version,'STALE_ORDER');
    const approved=plan(o);must(approved,'ALLOCATION_PLAN_REQUIRED');
    const rs=funding(o),r=rs.find(x=>x.reference===p.receiptReference);
    must(r,'INVALID_ALLOCATION_TARGET');must(r.reconciled,'BANK_REVIEW_REQUIRED');
    const id=randomUUID(),reference=ref('ALLOC',id),next={reference,receiptReference:p.receiptReference,lineReference:p.lineReference,amountCents:p.amountCents};
    allocationState(parse(o).invoice.totalCents,JSON.parse(approved.lines_json),rs.map(x=>({reference:x.reference,amountCents:x.amountCents})),[...entries(o).map(asAllocation),next]);
    db.prepare('INSERT INTO ops_receipt_allocations VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,a.tid,o.id,p.requestId,reference,p.receiptReference,p.lineReference,p.amountCents,a.oid,p.evidence,now());
    db.prepare('UPDATE ops_orders SET version=version+1 WHERE id=? AND tenant_id=?').run(o.id,o.tenant_id);event(o,a,'receipt-allocated-to-invoice-line',r.id);
    return ok({order:view(order(o.id,o.tenant_id),a),allocationReference:reference},201);
  }
  const draftSchema=z.object({requestId:z.uuid(),supplierCode:z.string().min(1).max(40),lineReferences:z.array(z.string().min(3).max(100)).min(1).max(100),supplierEvidence:z.string().trim().min(3).max(500)}).strict();
  const confirmSchema=z.object({id:z.uuid(),evidence:z.string().trim().min(3).max(500),lines:z.array(z.object({lineReference:z.string().min(3).max(100),quantity:z.number().int().positive(),unitCostCents:z.number().int().positive()}).strict()).min(1).max(100)}).strict();
  type Draft={id:string;reference:string;supplier_code:string;supplier_evidence:string;created_by:string;created_at:string};
  type Release={draft_id:string;tenant_id:string;request_id:string;reference:string;goods_cents:number;freight_cents:number;approved_by:string;approved_at:string;issue_date:string;active_supplier_evidence:string;release_evidence:string;freight_funding_evidence:string};
  const releasedLines=(o:OrderRow)=>(db.prepare('SELECT l.line_reference FROM ops_supplier_draft_lines l JOIN ops_supplier_po_releases r ON l.draft_id=r.draft_id AND l.tenant_id=r.tenant_id WHERE l.tenant_id=? AND l.order_id=? ORDER BY l.line_reference').all(o.tenant_id,o.id) as {line_reference:string}[]).map(l=>l.line_reference);
  const releaseRow=(tenant:string,id:string)=>db.prepare('SELECT * FROM ops_supplier_po_releases WHERE tenant_id=? AND draft_id=?').get(tenant,id) as Release|undefined;
  type DocumentRow={draft_id:string;tenant_id:string;request_id:string;request_json:string;document_json:string;digest:string;prepared_by:string;prepared_at:string;recipient_evidence:string};
  type DispatchRow={draft_id:string;tenant_id:string;request_id:string;request_json:string;dispatch_date:string;channel:string;evidence:string;recorded_by:string;recorded_at:string};
  type SupplierDocument={buyerName:string;buyerEmail:string;reference:string;authorisedDate:string;preparedDate:string;supplierName:string;supplierEmail:string;supplierQuoteReference:string;deliveryInstructions:string;agreedTerms:string;lines:Array<{supplierSku:string;quantity:number;unitCostCents:number;lineCents:number}>;goodsCents:number;freightCents:number;totalCents:number};
  const documentRow=(tenant:string,id:string)=>db.prepare('SELECT * FROM ops_supplier_po_documents WHERE tenant_id=? AND draft_id=?').get(tenant,id) as DocumentRow|undefined;
  const dispatchRow=(tenant:string,id:string)=>db.prepare('SELECT * FROM ops_supplier_po_dispatches WHERE tenant_id=? AND draft_id=?').get(tenant,id) as DispatchRow|undefined;
  const digest=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
  const readDocument=(row:DocumentRow)=>{must(digest(row.document_json)===row.digest,'PO_DOCUMENT_INTEGRITY');return JSON.parse(row.document_json) as SupplierDocument;};
  const dispatchedCount=(o:OrderRow)=>(db.prepare('SELECT COUNT(*) AS n FROM ops_supplier_draft_lines l JOIN ops_supplier_po_dispatches x ON l.draft_id=x.draft_id AND l.tenant_id=x.tenant_id WHERE l.tenant_id=? AND l.order_id=?').get(o.tenant_id,o.id) as {n:number}).n;
  type DraftLine={order_id:string;order_reference:string;invoice_reference:string;line_reference:string;supplier_sku:string;quantity:number;unit_cost_cents:number};
  const draftLines=(tenant:string,id:string)=>db.prepare('SELECT * FROM ops_supplier_draft_lines WHERE tenant_id=? AND draft_id=? ORDER BY line_reference').all(tenant,id) as DraftLine[];
  db.exec(`CREATE TABLE IF NOT EXISTS ops_supplier_checks(
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, draft TEXT NOT NULL REFERENCES ops_supplier_drafts(id),
    version INTEGER NOT NULL, body TEXT NOT NULL, actor TEXT NOT NULL, recorded TEXT NOT NULL,
    UNIQUE(draft,version))`);
  const history=(tenant:string,id:string)=>db.prepare('SELECT * FROM ops_supplier_checks WHERE tenant=? AND draft=? ORDER BY version').all(tenant,id)
    .map(x=>({...JSON.parse(String(x.body)),id:x.id,actor:x.actor,recorded:x.recorded}));
  const requiredText=z.string().trim().min(1).max(250);
  const checkSchema=z.object({id:z.uuid(),version:z.number().int().nonnegative(),
    action:z.discriminatedUnion('kind',[
      z.object({kind:z.literal('submitted'),evidence:requiredText}).strict(),
      z.object({kind:z.literal('review'),document:z.enum(['Quote','Invoice']),reference:requiredText,quoteEvidence:requiredText,availability:requiredText,
        freight:z.number().int().nonnegative().max(100000000),rows:z.array(z.object({line:requiredText,qty:z.number().int().nonnegative(),cents:z.number().int().positive(),
          quote:z.boolean(),sku:z.boolean(),price:z.boolean(),stock:z.boolean(),approved:z.boolean()}).strict()).min(1)}).strict(),
      z.object({kind:z.literal('paid'),batch:z.uuid(),proof:requiredText,amount:z.number().int().positive()}).strict()
    ])}).strict();
  function recordCheck(a:Actor,p:z.infer<typeof checkSchema>){
    const d=getDraft(a.tid,p.id),lines=draftLines(a.tid,p.id),past=history(a.tid,p.id),x=p.action;
    must(!releaseRow(a.tid,p.id)&&!db.prepare('SELECT 1 FROM ops_supplier_draft_reviews WHERE draft_id=?').get(p.id),'ALREADY_REVIEWED');
    must(p.version===past.length&&((x.kind==='submitted')===(past.length===0)),'REFRESH_REQUIRED');
    const eligible=new Set<string>(),used:Record<string,number>=Object.create(null);
    for(const l of lines)if(allocationView(order(l.order_id,a.tid)).eligibleHardwareLineReferences.includes(l.line_reference))eligible.add(l.line_reference);
    const last=past.at(-1);
    const payable=last?.kind==='review'&&last.total>0;
    must((x.kind==='paid')===!!payable,'PAYMENT_STATE');
    let body:unknown=x;
    if(x.kind==='submitted')must(eligible.size===lines.length,'PAYMENT_REVIEW_REQUIRED');
    if(x.kind==='review'){
      for(const row of past)for(const i of row.items??[])used[i.line]=(used[i.line]??0)+i.units;
      const result=evaluateSupplierLines(lines,x.rows,used,eligible);
      must(result&&x.rows.length===lines.filter(l=>l.quantity>(used[l.line_reference]??0)).length,'CHECK_SUPPLIER_LINES');
      must(result.goods>0||!x.freight,'NO_GOODS');
      must(Number.isSafeInteger(result.goods+x.freight),'INVALID_TOTAL');
      body={...x,...result,total:result.goods+x.freight};
    }
    if(x.kind==='paid'){
      must(last.id===x.batch&&last.total===x.amount&&last.items.every((i:any)=>!i.units||eligible.has(i.line)),'PAYMENT_REVIEW_REQUIRED');
      must(!db.prepare("SELECT 1 FROM ops_supplier_checks WHERE tenant=? AND json_extract(body,'$.kind')='paid' AND lower(json_extract(body,'$.proof'))=lower(?)").get(a.tid,x.proof),'DUPLICATE_PROOF');
    }
    db.prepare('INSERT INTO ops_supplier_checks VALUES(?,?,?,?,?,?,?)').run(randomUUID(),a.tid,p.id,p.version,JSON.stringify(body),a.oid,now());
    for(const l of lines)event(order(l.order_id,a.tid),a,'supplier-'+x.kind);
    return ok({saved:true});
  }
  function draftView(tenant:string,d:Draft){
    const lines=draftLines(tenant,d.id),review=db.prepare('SELECT confirmed_by,confirmed_at,evidence FROM ops_supplier_draft_reviews WHERE tenant_id=? AND draft_id=?').get(tenant,d.id);
    const release=releaseRow(tenant,d.id),document=documentRow(tenant,d.id),dispatch=dispatchRow(tenant,d.id);
    const cancellationHold=!!db.prepare("SELECT 1 FROM ops_supplier_draft_lines l JOIN ops_orders o ON o.id=l.order_id JOIN ops_quotes q ON q.id=o.quote_id WHERE l.tenant_id=? AND l.draft_id=? AND q.status='Cancelled'").get(tenant,d.id);
    const held=cancellationHold||lines.some(l=>!allocationView(order(l.order_id,tenant)).eligibleHardwareLineReferences.includes(l.line_reference));
    return {cancellationHold,checks:history(tenant,d.id),id:d.id,reference:d.reference,supplierCode:d.supplier_code,supplierEvidence:d.supplier_evidence,createdBy:d.created_by,createdAt:d.created_at,lines:lines.map(l=>({orderReference:l.order_reference,invoiceReference:l.invoice_reference,lineReference:l.line_reference,supplierSku:l.supplier_sku,quantity:l.quantity,unitCostCents:l.unit_cost_cents})),goodsSubtotalCents:lines.reduce((n,l)=>n+l.quantity*l.unit_cost_cents,0),status:cancellationHold?'Cancellation review required':release?(held?(dispatch?'Dispatched — payment review required':'Authorised — payment review required'):dispatch?'Dispatched (manual evidence)':document?'PO document prepared — not dispatched':'Purchase order authorised — not dispatched'):held?'Payment review required':review?'Supplier confirmed — release held':'Draft — awaiting supplier confirmation',supplierConfirmation:review??null,release:release??null,document:document?{digest:document.digest,supplierEmail:readDocument(document).supplierEmail,preparedAt:document.prepared_at}:null,dispatch:dispatch?{date:dispatch.dispatch_date,channel:dispatch.channel,recordedAt:dispatch.recorded_at}:null,paymentReviewRequired:held,purchaseReleased:!!release};
  }
  function getDraft(tenant:string,id:string){
    must(!db.prepare("SELECT 1 FROM ops_supplier_draft_lines l JOIN ops_orders o ON o.id=l.order_id JOIN ops_quotes q ON q.id=o.quote_id WHERE l.tenant_id=? AND l.draft_id=? AND q.status='Cancelled'").get(tenant,id),'CANCELLED_ORDER_IN_DRAFT');
    const d=db.prepare('SELECT * FROM ops_supplier_drafts WHERE tenant_id=? AND id=?').get(tenant,id) as Draft|undefined;must(d,'NOT_FOUND',404);return d;}
  function createSupplierDraft(a:Actor,p:z.infer<typeof draftSchema>){
    const prior=db.prepare('SELECT * FROM ops_supplier_drafts WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId) as Draft|undefined;
    if(prior){must(prior.supplier_code===p.supplierCode&&prior.supplier_evidence===p.supplierEvidence&&prior.created_by===a.oid&&JSON.stringify(draftLines(a.tid,prior.id).map(l=>l.line_reference).sort())===JSON.stringify([...p.lineReferences].sort()),'DRAFT_REQUEST_CONFLICT');return ok({draft:draftView(a.tid,prior)});}
    const unique=new Set(p.lineReferences);must(unique.size===p.lineReferences.length,'DUPLICATE_PURCHASE_LINE');
    const group=supplierPreview(a.tid).find(g=>g.supplierCode===p.supplierCode);
    must(group,'SUPPLIER_REVIEW_REQUIRED');const selected=group.lines.filter(l=>unique.has(l.lineReference));must(selected.length===unique.size,'PURCHASE_LINE_NOT_ELIGIBLE');
    const id=randomUUID(),reference=ref('PO-DRAFT',id);
    db.prepare('INSERT INTO ops_supplier_drafts VALUES(?,?,?,?,?,?,?,?)').run(id,a.tid,reference,p.requestId,p.supplierCode,p.supplierEvidence,a.oid,now());
    for(const l of selected){const o=db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND reference=?').get(a.tid,l.orderReference) as OrderRow;
      db.prepare('INSERT INTO ops_supplier_draft_lines VALUES(?,?,?,?,?,?,?,?,?)').run(id,a.tid,o.id,l.orderReference,l.invoiceReference,l.lineReference,l.supplierSku,l.quantity,l.lockedUnitCostCents);event(o,a,'supplier-draft-line-reserved');}
    return ok({draft:draftView(a.tid,getDraft(a.tid,id))},201);
  }
  function confirmSupplierDraft(a:Actor,p:z.infer<typeof confirmSchema>){
    must(!history(a.tid,p.id).length,'ITEM_REVIEW_ACTIVE');
    const d=getDraft(a.tid,p.id),lines=draftLines(a.tid,d.id);
    must(!db.prepare('SELECT 1 FROM ops_supplier_draft_reviews WHERE tenant_id=? AND draft_id=?').get(a.tid,d.id),'SUPPLIER_CONFIRMATION_LOCKED');
    must(lines.length===p.lines.length&&new Set(p.lines.map(l=>l.lineReference)).size===lines.length,'SUPPLIER_LINE_MISMATCH');
    for(const l of lines){const actual=p.lines.find(x=>x.lineReference===l.line_reference);must(actual&&actual.quantity===l.quantity&&actual.unitCostCents===l.unit_cost_cents,'SUPPLIER_VARIANCE_REVIEW_REQUIRED');
      must(allocationView(order(l.order_id,a.tid)).eligibleHardwareLineReferences.includes(l.line_reference),'PAYMENT_REVIEW_REQUIRED');}
    db.prepare('INSERT INTO ops_supplier_draft_reviews VALUES(?,?,?,?,?)').run(d.id,a.tid,a.oid,now(),p.evidence);
    for(const l of lines)event(order(l.order_id,a.tid),a,'supplier-draft-stock-and-price-confirmed');
    return ok({draft:draftView(a.tid,d)});
  }
  function releaseSupplierDraft(a:Actor,p:z.infer<typeof purchaseReleaseSchema>){
    const d=getDraft(a.tid,p.id),lines=draftLines(a.tid,d.id),prior=releaseRow(a.tid,d.id);
    if(prior){
      must(prior.request_id===p.requestId&&prior.approved_by===a.oid&&prior.goods_cents===p.expectedGoodsSubtotalCents&&prior.freight_cents===p.supplierFreightCents&&prior.active_supplier_evidence===p.activeSupplierEvidence&&prior.release_evidence===p.releaseEvidence&&prior.freight_funding_evidence===p.freightFundingEvidence,'PO_ALREADY_AUTHORISED');
      return ok({draft:draftView(a.tid,d)});
    }
    must(!db.prepare('SELECT 1 FROM ops_supplier_po_releases WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId),'PO_RELEASE_REQUEST_CONFLICT');
    must(lines.length>0&&db.prepare('SELECT 1 FROM ops_supplier_draft_reviews WHERE tenant_id=? AND draft_id=?').get(a.tid,d.id),'SUPPLIER_CONFIRMATION_REQUIRED');
    let goods=0;
    for(const l of lines){
      const o=order(l.order_id,a.tid),q=quote(o.quote_id,a.tid),locked=(JSON.parse(q.snapshot_json!) as Lock).quote.lines.find(x=>q.reference+'-L'+x.lineNumber===l.line_reference);
      must(locked&&l.order_reference===o.reference&&l.invoice_reference===o.invoice_reference&&locked.privateReview.supplierCode===d.supplier_code&&locked.privateReview.supplierSku===l.supplier_sku&&locked.quantity===l.quantity&&locked.privateReview.costCents===l.unit_cost_cents,'PO_LOCKED_LINE_MISMATCH');
      must(allocationView(o).eligibleHardwareLineReferences.includes(l.line_reference),'PAYMENT_REVIEW_REQUIRED');
      goods+=l.quantity*l.unit_cost_cents;
    }
    must(Number.isSafeInteger(goods)&&goods>0&&goods===p.expectedGoodsSubtotalCents&&Number.isSafeInteger(goods+p.supplierFreightCents),'PO_AMOUNT_REVIEW_REQUIRED');
    const reference=ref('PO',randomUUID());
    db.prepare('INSERT INTO ops_supplier_po_releases VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(d.id,a.tid,p.requestId,reference,goods,p.supplierFreightCents,a.oid,now(),today(),p.activeSupplierEvidence,p.releaseEvidence,p.freightFundingEvidence);
    for(const l of lines)event(order(l.order_id,a.tid),a,'supplier-po-authorised');
    return ok({draft:draftView(a.tid,d)},201);
  }
  // Revalidate payment and every locked supplier line before document access or new dispatch.
  function documentGate(a:Actor,id:string){
    const d=getDraft(a.tid,id),r=releaseRow(a.tid,id),lines=draftLines(a.tid,id);
    must(r,'PO_AUTHORISATION_REQUIRED');must(lines.length>0,'PO_LOCKED_LINE_MISMATCH');
    must(db.prepare('SELECT 1 FROM ops_supplier_draft_reviews WHERE tenant_id=? AND draft_id=?').get(a.tid,id),'SUPPLIER_CONFIRMATION_REQUIRED');
    let goods=0;
    for(const l of lines){
      const o=order(l.order_id,a.tid),q=quote(o.quote_id,a.tid),locked=(JSON.parse(q.snapshot_json!) as Lock).quote.lines.find(x=>q.reference+'-L'+x.lineNumber===l.line_reference);
      must(locked&&l.order_reference===o.reference&&l.invoice_reference===o.invoice_reference&&locked.privateReview.supplierCode===d.supplier_code&&locked.privateReview.supplierSku===l.supplier_sku&&locked.quantity===l.quantity&&locked.privateReview.costCents===l.unit_cost_cents,'PO_LOCKED_LINE_MISMATCH');
      must(allocationView(o).eligibleHardwareLineReferences.includes(l.line_reference),'PAYMENT_REVIEW_REQUIRED');
      goods+=l.quantity*l.unit_cost_cents;
    }
    must(Number.isSafeInteger(goods)&&goods===r.goods_cents&&Number.isSafeInteger(goods+r.freight_cents),'PO_AMOUNT_REVIEW_REQUIRED');
    return {d,r,lines};
  }
  function prepareSupplierDocument(a:Actor,p:z.infer<typeof purchaseDocumentSchema>){
    const {d,r,lines}=documentGate(a,p.id),prior=documentRow(a.tid,d.id);
    if(prior){must(prior.request_json===JSON.stringify(p)&&prior.prepared_by===a.oid,'PO_DOCUMENT_LOCKED');return ok({draft:draftView(a.tid,d),document:readDocument(prior),digest:prior.digest});}
    must(!db.prepare('SELECT 1 FROM ops_supplier_po_documents WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId),'PO_DOCUMENT_REQUEST_CONFLICT');
    const document:SupplierDocument={buyerName:'Die Ding Dokter (Pty) Ltd',buyerEmail:p.buyerEmail,reference:r.reference,authorisedDate:r.issue_date,preparedDate:today(),supplierName:p.supplierName,supplierEmail:p.supplierEmail,supplierQuoteReference:p.supplierQuoteReference,deliveryInstructions:p.deliveryInstructions,agreedTerms:p.agreedTerms,lines:lines.map(l=>({supplierSku:l.supplier_sku,quantity:l.quantity,unitCostCents:l.unit_cost_cents,lineCents:l.quantity*l.unit_cost_cents})),goodsCents:r.goods_cents,freightCents:r.freight_cents,totalCents:r.goods_cents+r.freight_cents};
    const json=JSON.stringify(document),hash=digest(json);
    db.prepare('INSERT INTO ops_supplier_po_documents VALUES(?,?,?,?,?,?,?,?,?)').run(d.id,a.tid,p.requestId,JSON.stringify(p),json,hash,a.oid,now(),p.recipientEvidence);
    for(const l of lines)event(order(l.order_id,a.tid),a,'supplier-po-document-prepared');
    return ok({draft:draftView(a.tid,d),document,digest:hash},201);
  }
  function getSupplierDocument(a:Actor,id:string){
    const {d,lines}=documentGate(a,id),row=documentRow(a.tid,id);must(row,'PO_DOCUMENT_REQUIRED');
    for(const l of lines)event(order(l.order_id,a.tid),a,'supplier-po-document-viewed');
    return ok({document:readDocument(row),digest:row.digest,draft:draftView(a.tid,d)});
  }
  function recordSupplierDispatch(a:Actor,p:z.infer<typeof purchaseDispatchSchema>){
    const d=getDraft(a.tid,p.id),prior=dispatchRow(a.tid,d.id);
    if(prior){must(prior.request_json===JSON.stringify(p)&&prior.recorded_by===a.oid,'PO_DISPATCH_ALREADY_RECORDED');return ok({draft:draftView(a.tid,d)});}
    const {lines}=documentGate(a,d.id),row=documentRow(a.tid,d.id);must(row,'PO_DOCUMENT_REQUIRED');
    const doc=readDocument(row);
    must(p.documentDigest===row.digest&&p.recipientEmail===doc.supplierEmail,'PO_DOCUMENT_RECIPIENT_MISMATCH');
    must(p.dispatchDate>=doc.preparedDate&&p.dispatchDate<=today(),'PO_DISPATCH_DATE_INVALID');
    must(!db.prepare('SELECT 1 FROM ops_supplier_po_dispatches WHERE tenant_id=? AND request_id=?').get(a.tid,p.requestId),'PO_DISPATCH_REQUEST_CONFLICT');
    db.prepare('INSERT INTO ops_supplier_po_dispatches VALUES(?,?,?,?,?,?,?,?,?)').run(d.id,a.tid,p.requestId,JSON.stringify(p),p.dispatchDate,p.channel,p.evidence,a.oid,now());
    for(const l of lines)event(order(l.order_id,a.tid),a,'supplier-po-manual-dispatch-recorded');
    return ok({draft:draftView(a.tid,d)},201);
  }
  function exportSupplierDispatch(a:Actor,id:string){
    const d=getDraft(a.tid,id),r=releaseRow(a.tid,id),row=documentRow(a.tid,id),sent=dispatchRow(a.tid,id);
    must(r&&row,'PO_DOCUMENT_REQUIRED');const doc=readDocument(row),v=draftView(a.tid,d);
    const dispatchCsv=csv([purchaseDispatchHeaders,[r.reference,d.supplier_code,doc.supplierName,doc.supplierEmail,row.digest,row.prepared_by,row.prepared_at,row.recipient_evidence,v.status,sent?.dispatch_date??'',sent?.channel??'',sent?.evidence??'',sent?.recorded_by??'',sent?.recorded_at??'']]);
    return ok({dispatchCsv});
  }
  function exportSupplierPO(a:Actor,id:string){
    const {d,r,lines}=documentGate(a,id);
    const base=[r.reference,r.issue_date,d.supplier_code];
    const supplierCsv=csv([supplierPurchaseHeaders,...lines.map(l=>[...base,'Goods',l.supplier_sku,l.quantity,rand(l.unit_cost_cents),rand(l.quantity*l.unit_cost_cents)]),[...base,'Freight','','','',rand(r.freight_cents)],[...base,'Total','','','',rand(r.goods_cents+r.freight_cents)]]);
    const releaseCsv=csv([purchaseReleaseHeaders,[r.reference,d.reference,d.supplier_code,rand(r.goods_cents),rand(r.freight_cents),rand(r.goods_cents+r.freight_cents),r.approved_by,r.approved_at,r.active_supplier_evidence,r.release_evidence,r.freight_funding_evidence,dispatchRow(a.tid,id)?'Dispatched (manual evidence)':'Not dispatched']]);
    for(const l of lines)event(order(l.order_id,a.tid),a,'supplier-po-exported');
    return ok({supplierCsv,releaseCsv});
  }
  // A private consolidation review. Reservations exclude already drafted quote lines.
  function refundTrace(r:ReceiptRow){
    const refunds=db.prepare(`SELECT f.bank_key,f.amount_cents,f.evidence,f.actor_id,f.recorded_at,b.credit_date AS bankDate,b.state AS bankState,
      CASE WHEN b.id IS NULL THEN 'Await bank import' WHEN b.amount_cents<>-f.amount_cents THEN 'Bank conflict'
      ELSE 'Debit agrees - review required' END AS bankCheck
      FROM ops_cancel_refunds f LEFT JOIN ops_bank_items b ON b.tenant_id=f.tenant_id AND b.bank_key=f.bank_key
      WHERE f.tenant_id=? AND f.receipt_id=? ORDER BY f.rowid`).all(r.tenant_id,r.id);
    const posted=db.prepare('SELECT a.amount_cents,p.posted_at FROM ops_transfer_posts p JOIN ops_transfer_approvals a ON a.receipt=p.receipt AND a.tenant_id=p.tenant_id WHERE p.tenant_id=? AND p.receipt=?').get(r.tenant_id,r.reference);
    return {reference:r.reference,amountCents:r.amount_cents,bankReference:r.bank_reference,refunds,posted,
      remainingCents:r.amount_cents-Number(posted?.amount_cents??0)-refunds.reduce((total,x)=>total+Number(x.amount_cents),0)};
  }
  function cancellationReview(tenant:string){
    const rows=db.prepare(`SELECT o.*,q.reference AS original,n.reference AS replacement,n.id AS nextId,n.status AS nextStatus
      FROM ops_orders o JOIN ops_quotes q ON q.id=o.quote_id AND q.tenant_id=o.tenant_id
      JOIN ops_quote_revisions v ON v.previous=q.id
      JOIN ops_quotes n ON n.id=v.replacement AND n.tenant_id=o.tenant_id
      WHERE o.tenant_id=? AND q.status='Cancelled' ORDER BY o.rowid DESC`).all(tenant) as (OrderRow & {original:string;replacement:string;nextId:string;nextStatus:string})[];
    return rows.map(o=>({order:o.reference,invoice:o.invoice_reference,original:o.original,replacement:o.replacement,
      receipts:receipts(o).map(r=>{
        const trace=refundTrace(r),holds:string[]=[];
        const target=byQuote(o.nextId,tenant);
        if(o.nextStatus!=='Accepted'||!target||target.customer_id!==o.customer_id)holds.push('Accepted replacement invoice required');
        if(!db.prepare('SELECT 1 FROM ops_bank_items WHERE tenant_id=? AND bank_key=?').get(tenant,r.bank_key)||!reconciled(o,r))holds.push('Original bank match required');
        if(entries(o).some(e=>e.receipt_reference===r.reference))holds.push('Original allocation review');
        if(db.prepare('SELECT 1 FROM ops_supplier_draft_lines WHERE tenant_id=? AND order_id=?').get(tenant,o.id))holds.push('Supplier commitments');
        if(db.prepare('SELECT 1 FROM ops_labour_tickets WHERE quote_id=?').get(o.quote_id))holds.push('Labour review');
        if(trace.refunds.length)holds.push('Refund review');
        if(!trace.remainingCents)holds.push('No remaining balance');
        if(target&&o.nextStatus==='Accepted'&&amounts(target,receipts(target)).outstandingCents<=0)holds.push('Replacement already paid');
        const approval=db.prepare('SELECT invoice,amount_cents,consent,actor,recorded_at FROM ops_transfer_approvals WHERE tenant_id=? AND receipt=?').get(tenant,r.reference);
        const limit=target&&o.nextStatus==='Accepted'?Math.min(trace.remainingCents,amounts(target,receipts(target)).outstandingCents):0;
        if(approval&&!trace.posted&&Number(approval.amount_cents)>limit)holds.push('Recheck approved amount');
        return {...trace,holds,approval,limit,invoice:target?.invoice_reference};
      })}));
  }
  function supplierPreview(tenant:string){
    const groups=new Map<string,Array<{orderReference:string;invoiceReference:string;lineReference:string;supplierSku:string;quantity:number;lockedUnitCostCents:number}>>();
    const orders=db.prepare('SELECT o.* FROM ops_orders o JOIN ops_invoice_plans p ON p.order_id=o.id AND p.tenant_id=o.tenant_id WHERE o.tenant_id=? AND o.quote_id IN (SELECT id FROM ops_quotes WHERE status=\'Accepted\') ORDER BY o.reference').all(tenant) as OrderRow[];
    for(const o of orders){
      const eligible=allocationView(o).eligibleHardwareLineReferences;
      if(!eligible.length)continue;
      const q=quote(o.quote_id,tenant),k=(JSON.parse(q.snapshot_json!) as Lock).quote;
      for(const l of k.lines){const lineReference=q.reference+'-L'+l.lineNumber;if(!eligible.includes(lineReference)||db.prepare('SELECT 1 FROM ops_supplier_draft_lines WHERE tenant_id=? AND line_reference=?').get(tenant,lineReference))continue;
        const r=l.privateReview;must(r.supplierCode&&r.supplierSku&&r.internalSku===r.supplierCode+'-'+r.supplierSku,'SUPPLIER_REVIEW_REQUIRED');
        const group=groups.get(r.supplierCode)??[];group.push({orderReference:o.reference,invoiceReference:o.invoice_reference,lineReference,supplierSku:r.supplierSku,quantity:l.quantity,lockedUnitCostCents:r.costCents});groups.set(r.supplierCode,group);
      }
    }
    return [...groups].sort(([a],[b])=>a.localeCompare(b)).map(([supplierCode,lines])=>({supplierCode,lines,goodsSubtotalCents:lines.reduce((sum,l)=>sum+l.quantity*l.lockedUnitCostCents,0),status:'Review only — supplier, stock and cost confirmation required',purchaseReleased:false}));
  }
  function view(o:OrderRow,a:Actor){
    const s=parse(o),rs=receipts(o),p=amounts(o,rs),released=releasedLines(o).length,dispatched=dispatchedCount(o);
    return {id:o.id,reference:o.reference,invoiceReference:o.invoice_reference,invoiceDate:o.issue_date,acceptedDate:o.accepted_date,version:o.version,invoice:s.invoice,
      transferredCents:p.transferredCents,verifiedCents:p.clearedCents,outstandingCents:p.outstandingCents,paymentStatus:p.cleared?'Cleared':p.clearedCents?'Partially paid':'Unpaid',
      nextStep:released?'Head Office authorised '+released+' of '+s.invoice.lines.length+' hardware line(s); '+dispatched+' with manual dispatch recorded':p.cleared?'Await separate Head Office reconciliation and purchasing review':'Await verified bank credit',
      purchaseReleased:released>0&&released===s.invoice.lines.length,releasedHardwareLineCount:released,dispatchedHardwareLineCount:dispatched,receipts:rs.map(r=>safeReceipt(o,r)),
      ...(hasRole(a,'Admin')?{ownerId:o.owner_id,createdBy:o.created_by,quoteApprovedBy:s.quoteApprovedBy,lockedLandedCents:s.lockedLandedCents,lockedLineRefs:s.lockedLineRefs,allocation:allocationView(o),privateReceipts:rs.map(r=>({reference:r.reference,bankReference:r.bank_reference,evidence:r.evidence,verifiedBy:r.verified_by}))}:{})};
  }
  function issuedSnapshot(q:QuoteRow):Snapshot{
    must(q.status==='Accepted'&&q.snapshot_json&&q.response_json&&q.approved_by,'ACCEPTED_QUOTE_REQUIRED');
    const s=JSON.parse(q.snapshot_json) as Lock,d=JSON.parse(q.response_json) as Response;
    must(d.decision==='Accepted'&&d.date&&d.evidence&&d.contact&&d.date>=s.quote.issuedDate&&d.date<=s.quote.validUntil&&d.date<=today(),'ACCEPTANCE_EVIDENCE_REQUIRED');
    const c=db.prepare('SELECT code,version,details_json FROM ops_customers WHERE id=? AND tenant_id=?').get(q.customer_id,q.tenant_id) as Customer|undefined;
    must(c&&c.code===s.customerCode&&c.version===s.customerVersion,'CUSTOMER_REVIEW_REQUIRED');
    must(!db.prepare("SELECT 1 FROM ops_customer_amendments WHERE tenant_id=? AND customer_id=? AND confirmation_status='pending'").get(q.tenant_id,q.customer_id),'CUSTOMER_REVIEW_REQUIRED');
    const k=s.quote;
    must(Number.isSafeInteger(k.totalCents)&&k.totalCents>0&&k.vatCents===0&&k.totalCents===k.productTotalCents+k.deliveryChargeCents+(k.labourCents??0)&&k.lines.length>0,'QUOTE_SNAPSHOT_INVALID');
    const lines=k.lines.map(l=>({lineReference:q.reference+'-L'+l.lineNumber,salesCode:l.salesCode,description:l.description,specification:l.specification,condition:l.condition,quantity:l.quantity,retailCents:l.retailCents,lineCents:l.lineCents}));
    must(new Set(lines.map(l=>l.lineReference)).size===lines.length&&lines.every(l=>Number.isSafeInteger(l.quantity)&&l.quantity>0&&l.lineCents===l.quantity*l.retailCents)&&lines.reduce((n,l)=>n+l.lineCents,0)===k.standardCents&&k.standardCents-k.discountCents===k.productTotalCents,'QUOTE_SNAPSHOT_INVALID');
    return {invoice:{labour:(k.labour??[]).map(({description,amountCents})=>({description,amountCents})),labourCents:k.labourCents??0,customerCode:s.customerCode,customerName:s.customerName,customerVersion:s.customerVersion,billingAddress:String(JSON.parse(c.details_json).billingAddress??''),quoteReference:q.reference,lines,standardCents:k.standardCents,discountCents:k.discountCents,productTotalCents:k.productTotalCents,deliveryMode:k.deliveryMode,deliveryChargeCents:k.deliveryChargeCents,vatCents:0,totalCents:k.totalCents},lockedLandedCents:k.landedCents,quoteApprovedBy:q.approved_by,lockedLineRefs:lines.map(l=>l.lineReference)};
  }
  function verifyCredit(a:Actor,p:z.infer<typeof receiptInputSchema>){
    const tenant=a.tid;
    const o=order(p.id,tenant),k=bankKey(p.bankReference);
    must(!db.prepare('SELECT 1 FROM ops_cancel_refunds WHERE tenant_id=? AND bank_key=?').get(tenant,k),'REFUND_BANK_CONFLICT');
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
  const bank=createBankWorkflow(db,clock,write,tenant=>(db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND quote_id IN (SELECT id FROM ops_quotes WHERE status=\'Accepted\')').all(tenant) as OrderRow[]).map(o=>({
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
        return write(()=>{const q=quote(p.quoteId,tenant);const existing=byQuote(q.id,tenant);if(existing)must(q.status==='Accepted','ORDER_CANCELLED');if(existing)return ok({order:view(existing,a)});
          must(q.version===p.quoteVersion,'STALE_QUOTE');const snapshot=issuedSnapshot(q),d=JSON.parse(q.response_json!) as Response,id=randomUUID();
          db.prepare('INSERT INTO ops_orders VALUES(?,?,?,?,?,?,?,?,?,?,1,?)').run(id,tenant,q.id,q.customer_id,q.owner_id,ref('O',id),ref('INV',id),today(),d.date,a.oid,JSON.stringify(snapshot));
          const o=order(id,tenant);event(o,a,'order-invoice-issued');return ok({order:view(o,a)},201);
        });
      }
      if(path===prefix+'verify-credit'){
        must(admin,'FORBIDDEN',403);const p=receiptInputSchema.parse(payload);
        return write(()=>{must(!bank.hasStaged(tenant,bankKey(p.bankReference)),'BANK_REVIEW_REQUIRED');return verifyCredit(a,p);});
      }
      if(path===prefix+'approve-allocation-plan'){must(admin,'FORBIDDEN',403);const p=allocationPlanSchema.parse(payload);return write(()=>approvePlan(a,p));}
      if(path===prefix+'allocate'){must(admin,'FORBIDDEN',403);const p=allocationInputSchema.parse(payload);return write(()=>allocate(a,p));}
      if(path===prefix+'supplier-draft'){must(admin,'FORBIDDEN',403);const p=draftSchema.parse(payload);return write(()=>createSupplierDraft(a,p));}
      if(path===prefix+'supplier-check'){must(admin,'FORBIDDEN',403);const p=checkSchema.parse(payload);return write(()=>recordCheck(a,p));}
      if(path===prefix+'supplier-confirm'){must(admin,'FORBIDDEN',403);const p=confirmSchema.parse(payload);return write(()=>confirmSupplierDraft(a,p));}
      if(path===prefix+'supplier-release'){must(admin,'FORBIDDEN',403);const p=purchaseReleaseSchema.parse(payload);return write(()=>releaseSupplierDraft(a,p));}
      if(path===prefix+'supplier-document-prepare'){must(admin,'FORBIDDEN',403);const p=purchaseDocumentSchema.parse(payload);return write(()=>prepareSupplierDocument(a,p));}
      if(path===prefix+'supplier-document-get'){must(admin,'FORBIDDEN',403);const {id}=orderIdSchema.parse(payload);return write(()=>getSupplierDocument(a,id));}
      if(path===prefix+'supplier-dispatch-record'){must(admin,'FORBIDDEN',403);const p=purchaseDispatchSchema.parse(payload);return write(()=>recordSupplierDispatch(a,p));}
      if(path===prefix+'supplier-dispatch-export'){must(admin,'FORBIDDEN',403);const {id}=orderIdSchema.parse(payload);return write(()=>exportSupplierDispatch(a,id));}
      if(path===prefix+'supplier-release-export'){must(admin,'FORBIDDEN',403);const {id}=orderIdSchema.parse(payload);return write(()=>exportSupplierPO(a,id));}
      if(path===prefix+'supplier-draft-export'){must(admin,'FORBIDDEN',403);const {id}=orderIdSchema.parse(payload);return write(()=>{const d=draftView(tenant,getDraft(tenant,id)),r=d.supplierConfirmation;return ok({draftCsv:csv([supplierDraftHeaders,...d.lines.map(l=>[d.reference,d.supplierCode,l.orderReference,l.invoiceReference,l.lineReference,l.supplierSku,l.quantity,rand(l.unitCostCents),rand(l.quantity*l.unitCostCents),d.status,d.supplierEvidence,d.createdBy,d.createdAt,r?.evidence??'',r?.confirmed_by??'',r?.confirmed_at??''])])});});}
      if(path===prefix+'post-transfer'){
        must(admin,'FORBIDDEN',403);
        const p=z.object({receipt:z.string().min(1),invoice:z.string().min(1),amountCents:z.number().int().positive(),confirmed:z.literal(true)}).strict().parse(payload);
        return write(()=>{
          const x=cancellationReview(tenant).flatMap(c=>c.receipts).find(r=>r.reference===p.receipt);
          must(x&&!x.posted&&!x.holds.length&&x.invoice===p.invoice&&x.approval?.invoice===p.invoice&&x.approval.amount_cents===p.amountCents&&x.approval.consent&&p.amountCents<=x.limit,'TRANSFER_HELD');
          const target=db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND invoice_reference=?').get(tenant,p.invoice) as OrderRow;
          const source=db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND id=(SELECT order_id FROM ops_receipts WHERE reference=?)').get(tenant,p.receipt) as OrderRow;
          db.prepare('INSERT INTO ops_transfer_posts VALUES(?,?,?,?,?)').run(tenant,p.receipt,target.id,a.oid,now());
          db.prepare('UPDATE ops_orders SET version=version+1 WHERE tenant_id=? AND id IN (?,?)').run(tenant,target.id,source.id);
          event(source,a,'transfer-out:'+p.receipt);
          event(target,a,'transfer-in:'+p.receipt);
          return ok({posted:true,amountCents:p.amountCents},201);
        });
      }
      if(path===prefix+'authorise-transfer'){
        must(admin,'FORBIDDEN',403);
        const p=z.object({receipt:z.string().min(1),invoice:z.string().min(1),amountCents:z.number().int().positive(),
          consent:z.string().trim().min(3).max(400),confirmed:z.literal(true)}).strict().parse(payload);
        return write(()=>{
          const x=cancellationReview(tenant).flatMap(c=>c.receipts).find(r=>r.reference===p.receipt);
          must(x&&x.invoice===p.invoice&&!x.holds.length&&!x.approval,'TRANSFER_HELD');
          const prior=db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM ops_transfer_approvals a WHERE tenant_id=? AND invoice=? AND NOT EXISTS(SELECT 1 FROM ops_transfer_posts p WHERE p.tenant_id=a.tenant_id AND p.receipt=a.receipt)').get(tenant,p.invoice);
          const target=db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND invoice_reference=?').get(tenant,p.invoice) as OrderRow;
          must(p.amountCents<=x.limit&&p.amountCents+Number(prior?.total)<=amounts(target,receipts(target)).outstandingCents,'TRANSFER_HELD');
          db.prepare('INSERT INTO ops_transfer_approvals VALUES(?,?,?,?,?,?,?)').run(tenant,p.receipt,p.invoice,p.amountCents,p.consent,a.oid,now());
          event(target,a,'transfer-authorised-not-posted');
          return ok({authorised:true,posted:false},201);
        });
      }
      if(path===prefix+'record-refund'){
        must(admin,'FORBIDDEN',403);
        const p=z.object({receipt:z.string().min(1).max(120),transaction:z.string().trim().min(3).max(160),
          amountCents:z.number().int().positive(),evidence:z.string().trim().min(3).max(400)}).strict().parse(payload);
        return write(()=>{
          const r=db.prepare('SELECT * FROM ops_receipts WHERE tenant_id=? AND reference=?').get(tenant,p.receipt) as ReceiptRow|undefined;
          must(r,'NOT_FOUND',404);
          const o=db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND id=?').get(tenant,r.order_id) as OrderRow;
          must(quote(o.quote_id,tenant).status==='Cancelled','CANCELLED_ORDER_REQUIRED');
          const key=bankKey(p.transaction);
          must(!db.prepare('SELECT 1 FROM ops_cancel_refunds WHERE tenant_id=? AND bank_key=?').get(tenant,key),'DUPLICATE_REFUND');
          const debit=db.prepare('SELECT amount_cents FROM ops_bank_items WHERE tenant_id=? AND bank_key=?').get(tenant,key);
          must((!debit||debit.amount_cents===-p.amountCents)&&!db.prepare('SELECT 1 FROM ops_receipts WHERE tenant_id=? AND bank_key=?').get(tenant,key),'REFUND_BANK_CONFLICT');
          must(p.amountCents<=refundTrace(r).remainingCents,'REFUND_EXCEEDS_RECEIPT');
          db.prepare('INSERT INTO ops_cancel_refunds VALUES(?,?,?,?,?,?,?)').run(tenant,r.id,key,p.amountCents,p.evidence,a.oid,now());
          event(o,a,'external-refund-recorded',r.id);
          return ok({receipt:refundTrace(r)},201);
        });
      }
      if(path===prefix+'supplier-preview'){must(admin,'FORBIDDEN',403);must(payload&&typeof payload==='object'&&!Array.isArray(payload)&&Object.keys(payload).length===0,'INVALID_ORDER_REQUEST',400);return ok({cancellations:cancellationReview(tenant),groups:supplierPreview(tenant),drafts:(db.prepare('SELECT * FROM ops_supplier_drafts WHERE tenant_id=? ORDER BY rowid DESC').all(tenant) as Draft[]).map(d=>draftView(tenant,d))});}
      if(path===prefix+'export'){
        must(admin,'FORBIDDEN',403);const {id}=orderIdSchema.parse(payload);
        return write(()=>{const o=order(id,tenant),s=parse(o),rs=receipts(o),v=view(o,a);
          const summary=[o.reference,s.invoice.quoteReference,o.invoice_reference,s.invoice.customerCode,s.invoice.customerName,o.accepted_date,o.issue_date,rand(s.invoice.totalCents),rand(v.verifiedCents),rand(v.outstandingCents),v.paymentStatus,rs.length,v.nextStep];
          const register=[o.reference,s.invoice.quoteReference,s.invoice.customerCode,o.owner_id,o.accepted_date,o.invoice_reference,rand(s.invoice.totalCents),s.lockedLineRefs.length,rand(s.lockedLandedCents),o.created_by,o.issue_date];
          const payments=rs.map(r=>[r.bank_key,o.reference,r.credit_date,rand(r.amount_cents),r.evidence,r.verified_by,r.receipt_date,'Confirmed']);
          const receiptRows=rs.map(r=>[r.reference,o.reference,o.invoice_reference,s.invoice.customerCode,r.credit_date,r.receipt_date,rand(r.amount_cents),rand(r.cumulative_cents),rand(r.outstanding_cents),r.bank_key,r.evidence,r.verified_by]);
          const av=allocationView(o);
          const lineRows=av.lines.map(l=>[o.reference,o.invoice_reference,l.lineReference,l.component,rand(av.candidates.find(c=>c.lineReference===l.lineReference)!.standardCents),rand(l.netCents),rand(l.allocatedCents),rand(l.outstandingCents),l.covered?'Covered':'Outstanding',av.eligibleHardwareLineReferences.includes(l.lineReference)?'Eligible for review':'Hold',av.planApproval!.actor,av.planApproval!.evidence,av.planApproval!.at]);
          const allocationRows=av.ledger.map(l=>[l.reference,o.reference,o.invoice_reference,l.receiptReference,l.lineReference,rand(l.amountCents),l.actor,l.at,l.evidence]);
          event(o,a,'order-exported');
          return ok({summaryCsv:csv([orderSummaryHeaders,summary]),orderInputsCsv:csv([orderRegisterHeaders,register]),paymentInputsCsv:csv([paymentLogHeaders,...payments]),receiptCsv:csv([receiptRegisterHeaders,...receiptRows]),allocationPlanCsv:csv([allocationPlanHeaders,...lineRows]),allocationLedgerCsv:csv([allocationLedgerHeaders,...allocationRows])});
        });
      }
      return ok({error:'NOT_FOUND'},404);
    }catch(e){if(e instanceof Rejected)return ok({error:e.code},e.status);if(e instanceof AllocationRuleError)return ok({error:e.message},409);if(e instanceof ZodError)return ok({error:'INVALID_ORDER_REQUEST'},400);throw e;}
  }
  function paymentCleared(tenant:string,quoteId:string){
    const order=db.prepare('SELECT * FROM ops_orders WHERE tenant_id=? AND quote_id=?').get(tenant,quoteId) as OrderRow|undefined;
    if(!order)return false;
    const rs=receipts(order);
    return amounts(order,rs).cleared && funding(order).every(r=>r.reconciled);
  }
  return {handle,paymentCleared};
}

