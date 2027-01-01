// Formal quotation policy: the existing V7 domain functions are authoritative.
// Private Head Office review fields must never cross a customer-safe boundary.
import { z } from 'zod';
import { approvedProduct, quoteAmounts, quoteExpiry, RULES, OperationsRuleError } from './operations-rules.js';
import { availableProduct, canonicalSalesCode, type CatalogueItem } from './proposal.js';

const cents=z.number().int().min(0).max(100_000_000);
const text=(n:number)=>z.string().trim().min(1).max(n);
const code=z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/);
export const quoteStates=['Requested','Issued','Accepted','Declined','Cancelled','Expired'] as const;
export const quoteRequestSchema=z.object({proposalId:z.uuid(),waiverCents:cents}).strict();
const productReviewSchema=z.object({
  salesCode:code,supplierCode:z.string().trim().regex(/^[A-Za-z0-9]{2,12}$/),supplierSku:text(160),
  productClass:z.enum(['New laptop','Refurbished laptop','Desktop/other system','Hardware/accessory']),
  delivery:z.enum(['Standard','Included']),costCents:cents.positive(),stock:z.number().int().positive().max(1_000_000),
  feedDate:z.iso.date(),reviewDate:z.iso.date(),markupOverrideBp:z.number().int().min(0).max(10000).nullable(),
  stockEvidence:text(300)
}).strict();
export const quoteReviewSchema=z.object({
  id:z.uuid(),version:z.number().int().positive(),catalogueVersion:z.number().int().positive(),
  lines:z.array(productReviewSchema).min(1).max(30),
  ownerWaiverCents:cents,secondAssociateId:z.uuid().nullable(),secondAllocationCents:cents,
  secondWaiverCents:cents,companyReductionCents:cents,
  deliveryMode:z.enum(['Collection','Courier']),deliveryChargeCents:cents,
  labour:z.array(z.object({description:text(200),amountCents:cents.positive(),technicianId:z.uuid().nullable(),sla:z.boolean(),needsEquipment:z.boolean()}).strict()).max(30).optional(),
  approvalEvidence:text(500)
}).strict();
export type QuoteReview=z.infer<typeof quoteReviewSchema>;
export const quoteDecisionSchema=z.object({id:z.uuid(),version:z.number().int().positive(),decision:z.enum(['Accepted','Declined']),
  channel:z.enum(['Email','Telephone','Signed document','In person']),contact:text(160),evidence:text(500),decisionDate:z.iso.date()
}).strict();
export const quoteSummaryHeaders=['Quote reference','Proposal reference','Customer code','Customer version','Status','Issued date','Valid until','Product total after reductions (R)','Delivery (R)','Final quote (R)','Customer response date','Response channel','Next step'] as const;
export const quotePrivateHeaders=['Quote reference','Proposal reference','Customer code','Customer version','Original associate ID','Requested by ID','Approved by ID','Status','Issued date','Valid until','Catalogue version','Standard retail (R)','Landed cost (R)','Reserve (R)','Commission pool (R)','Owner allocation (R)','Owner waiver (R)','Second associate ID','Second allocation (R)','Second waiver (R)','Company reduction (R)','Product total after reductions (R)','Delivery (R)','Final quote (R)','Company retained product profit (R)','Approval evidence','Response date','Response channel','Response contact','Response evidence','Recorded by ID','Recorded at','Version'] as const;
export const quoteLockedLineHeaders=['Quote reference','Quote line reference','Product sales code','Customer-facing description','Quantity','Standard unit retail (R)','Standard line retail (R)','Unit supplier cost (R)','Unit landed cost (R)','Line landed cost (R)','Unit commission (R)','Line commission (R)','Reserve per unit (R)','Supplier code','Supplier SKU','Internal SKU','Confirmed stock','Feed date','Review date','Stock evidence','Product class','Supplier delivery treatment','Markup basis points'] as const;

const check=(ok:unknown,message:string)=>{if(!ok)throw new OperationsRuleError(message);};
type Selection={salesCode:string;quantity:number};
function expectedClass(p:CatalogueItem){
  if(p.category==='Laptop')return p.condition==='New'?'New laptop':p.condition==='Refurbished'?'Refurbished laptop':null;
  if(p.category==='Desktop')return p.condition==='New'||p.condition==='Refurbished'?'Desktop/other system':null;
  if(p.category==='Accessories'||p.category==='Monitor')return 'Hardware/accessory';
  return null;
}
export function calculateFormalQuote({selection,items,review,today,ownerId,ownerIsAssociate,requestedWaiverCents}:{
  selection:readonly Selection[];items:readonly CatalogueItem[];review:QuoteReview;today:string;ownerId:string;ownerIsAssociate:boolean;requestedWaiverCents:number
}){
  check(selection.length===review.lines.length,'Every proposed product requires review');
  const seen=new Set<string>(),supplierKeys=new Set<string>();
  const lines=selection.map((s,i)=>{
    const key=canonicalSalesCode(s.salesCode);
    check(!seen.has(key),'Duplicate product selection');seen.add(key);
    const matching=items.filter(p=>canonicalSalesCode(p.salesCode)===key),reviews=review.lines.filter(p=>canonicalSalesCode(p.salesCode)===key);
    check(matching.length===1&&reviews.length===1&&availableProduct(matching[0],today),'Current uniquely approved product required');
    const p=matching[0],r=reviews[0],internalSku=r.supplierCode+'-'+r.supplierSku;
    check(!supplierKeys.has(internalSku.toUpperCase()),'Duplicate underlying supplier SKU');supplierKeys.add(internalSku.toUpperCase());
    check(key!==internalSku.toUpperCase()&&key!==r.supplierSku.toUpperCase()&&!key.startsWith(r.supplierCode.toUpperCase()+'-'),'Sales code must be opaque');
    check(expectedClass(p)===r.productClass,'Product classification or commission rule requires review');
    check(r.stock>=s.quantity,'Insufficient confirmed stock');
    const price=approvedProduct({internalSku,supplierCode:r.supplierCode,supplierSku:r.supplierSku,salesCode:p.salesCode,description:p.description,
      productClass:r.productClass,delivery:r.delivery,costCents:r.costCents,stock:r.stock,feedDate:r.feedDate,reviewDate:r.reviewDate,
      approved:true,verifiedCostCents:r.costCents,approvedRetailCents:p.retailCents,...(r.markupOverrideBp===null?{}:{markupOverrideBp:r.markupOverrideBp})},today);
    const feedExpiry=new Date(Date.parse(r.feedDate+'T00:00:00Z')+RULES.reviewFreshnessDays*86400000).toISOString().slice(0,10);
    check(r.reviewDate===p.lastUpdated&&p.validUntil===feedExpiry,'Review and catalogue dates differ; refresh approved catalogue');
    check(price.retailCents>=price.landedCents&&price.commissionCents!==null,'Invalid product margin');
    const {notes,availability,lastUpdated,validUntil,...safe}=p;
    return {lineNumber:i+1,...safe,quantity:s.quantity,lineCents:price.retailCents*s.quantity,
      privateReview:{...r,internalSku,landedCents:price.landedCents,reserveCents:price.reserveCents,commissionCents:price.commissionCents!,markupBp:price.markupBp}};
  });
  const standardCents=lines.reduce((sum,l)=>sum+l.lineCents,0);
  const landedCents=lines.reduce((sum,l)=>sum+l.privateReview.landedCents*l.quantity,0);
  const reserveCents=lines.reduce((sum,l)=>sum+l.privateReview.reserveCents*l.quantity,0);
  const commissionPoolCents=lines.reduce((sum,l)=>sum+l.privateReview.commissionCents*l.quantity,0);
  check(review.secondAssociateId!==ownerId,'Cannot split with the original owner');
  check(review.secondAssociateId!==null||(review.secondAllocationCents===0&&review.secondWaiverCents===0),'Second associate required');
  check(review.secondAssociateId===null||review.secondAllocationCents>0,'Second allocation must be positive');
  check(review.secondAllocationCents<=commissionPoolCents,'Commission allocation exceeds computed pool');
  const ownerAllocationCents=ownerIsAssociate?commissionPoolCents-review.secondAllocationCents:0;
  check(review.ownerWaiverCents<=requestedWaiverCents,'Owner waiver exceeds documented request');
  const allocations=[{associateCode:ownerId,commissionCents:ownerAllocationCents,waiverCents:review.ownerWaiverCents},
    ...(review.secondAssociateId?[{associateCode:review.secondAssociateId,commissionCents:review.secondAllocationCents,waiverCents:review.secondWaiverCents}]:[])];
  const amounts=quoteAmounts(standardCents,landedCents,allocations,review.companyReductionCents);
  check(review.deliveryMode==='Courier'&&!amounts.freeDelivery||review.deliveryChargeCents===0,'Collection or free-delivery quote cannot have a courier charge');
  const labour=review.labour??[];
  const labourCents=labour.reduce((sum,l)=>sum+l.amountCents,0);
  const totalCents=amounts.finalCents+review.deliveryChargeCents+labourCents;
  check(Number.isSafeInteger(totalCents)&&totalCents>0,'Invalid quote total');
  return {labour,labourCents,lines,standardCents,landedCents,reserveCents,commissionPoolCents,ownerAllocationCents,ownerWaiverCents:review.ownerWaiverCents,
    secondAssociateId:review.secondAssociateId,secondAllocationCents:review.secondAllocationCents,secondWaiverCents:review.secondWaiverCents,companyReductionCents:review.companyReductionCents,
    payouts:amounts.payouts,retainedCents:amounts.retainedCents,productTotalCents:amounts.finalCents,discountCents:standardCents-amounts.finalCents,deliveryChargeCents:review.deliveryChargeCents,
    deliveryMode:review.deliveryMode,freeDelivery:review.deliveryMode==='Courier'&&amounts.freeDelivery,totalCents,vatCents:0,issuedDate:today,validUntil:quoteExpiry(today),approvalEvidence:review.approvalEvidence};
}
export type CalculatedQuote=ReturnType<typeof calculateFormalQuote>;
