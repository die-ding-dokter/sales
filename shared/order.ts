// Development-only order and receipting boundary. Monetary amounts are cents.
import {z} from 'zod';
export const orderIdSchema=z.object({id:z.uuid()}).strict();
export const orderIssueSchema=z.object({quoteId:z.uuid(),quoteVersion:z.number().int().positive()}).strict();
export const receiptInputSchema=z.object({
  id:z.uuid(),version:z.number().int().positive(),
  bankReference:z.string().trim().min(3).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9 ./_:-]*$/),
  creditDate:z.iso.date(),amountCents:z.number().int().positive().max(100_000_000_000),
  evidence:z.string().trim().min(3).max(500),confirmed:z.literal(true)
}).strict();
export const orderSummaryHeaders=['Order reference','Quote reference','Invoice reference','Customer code','Customer name','Accepted date','Invoice date','Invoice amount (R)','Verified payment (R)','Outstanding amount (R)','Payment status','Receipt count','Next step'] as const;
// Exactly the existing V7_Order_Register inputs A:K; L:N remain native formulas.
export const orderRegisterHeaders=['Order reference','Approved quote reference','Customer code','Associate code','Acceptance date','Invoice reference','Approved amount (R)','Accepted line count','Locked landed cost (R)','Head Office approval by','Approval lock date'] as const;
// Exactly the existing V7_Payment_Log inputs A:H; I remains its native eligibility formula.
export const paymentLogHeaders=['Unique Capitec transaction ref','Order reference','Bank credit date','Cleared amount (R)','Reconciliation evidence ref','Verified by (Head Office)','Verification date','Reconciliation decision'] as const;
export const receiptRegisterHeaders=['Receipt reference','Order reference','Invoice reference','Customer code','Credit date','Receipt date','Received amount (R)','Cumulative payment (R)','Outstanding after receipt (R)','Unique Capitec transaction ref','Reconciliation evidence ref','Verified by (Head Office)'] as const;

// A separate Head Office authorization, never a payment or supplier dispatch.
export const purchaseReleaseSchema=z.object({
  id:z.uuid(),requestId:z.uuid(),expectedGoodsSubtotalCents:z.number().int().positive().max(100_000_000_000),
  supplierFreightCents:z.number().int().nonnegative().max(100_000_000_000),
  activeSupplierEvidence:z.string().trim().min(3).max(500),
  releaseEvidence:z.string().trim().min(3).max(500),
  freightFundingEvidence:z.string().trim().max(500),
  confirmed:z.literal(true)
}).strict().refine(p=>p.supplierFreightCents===0||p.freightFundingEvidence.length>=3,{message:'Positive freight requires funding evidence'});
export const purchaseReleaseHeaders=['Purchase order reference','Supplier draft reference','Supplier code','Goods subtotal (R)','Confirmed supplier freight (R)','Supplier total (R)','Authorised by (Head Office)','Authorised at','Current supplier evidence','Final release evidence','Freight funding evidence','Dispatch status'] as const;
export const supplierPurchaseHeaders=['Purchase order reference','Issue date','Supplier code','Row type','Supplier SKU','Quantity','Unit cost incl. VAT (R)','Amount (R)'] as const;

// Development purchase document and separately recorded MANUAL dispatch. No sender.
const poText=(max:number)=>z.string().trim().min(3).max(max).refine(v=>!/[\x00-\x1F\x7F]/.test(v),'Use plain single-line text');
export const purchaseDocumentSchema=z.object({
  id:z.uuid(),requestId:z.uuid(),supplierName:poText(160),supplierEmail:z.email().max(254),
  buyerEmail:z.email().max(254),deliveryInstructions:poText(500),supplierQuoteReference:poText(160),
  agreedTerms:poText(500),recipientEvidence:poText(500),confirmed:z.literal(true)
}).strict();
export const purchaseDispatchSchema=z.object({
  id:z.uuid(),requestId:z.uuid(),documentDigest:z.string().regex(/^[a-f0-9]{64}$/),
  recipientEmail:z.email().max(254),dispatchDate:z.iso.date(),
  channel:z.enum(['Email','Supplier portal','Hand delivery']),evidence:poText(500),confirmed:z.literal(true)
}).strict();
export const purchaseDispatchHeaders=['Purchase order reference','Supplier code','Supplier name','Verified recipient email','Document SHA-256','Document prepared by','Document prepared at','Recipient verification evidence','Dispatch status','Dispatch date','Dispatch channel','Dispatch evidence','Dispatch recorded by','Dispatch recorded at'] as const;
