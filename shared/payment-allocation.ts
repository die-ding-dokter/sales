// Invoice-line allocations are distinct from receipts and purchase release.
import {z} from 'zod';
const ref=z.string().trim().min(3).max(100);
const positive=z.number().int().positive().max(100_000_000_000);
const amount=z.number().int().nonnegative().max(100_000_000_000);
export const allocationPlanSchema=z.object({id:z.uuid(),version:z.number().int().positive(),lines:z.array(z.object({lineReference:ref,netCents:positive}).strict()).min(1).max(100),evidence:z.string().trim().min(3).max(500)}).strict();
export const allocationInputSchema=z.object({id:z.uuid(),version:z.number().int().positive(),requestId:z.uuid(),receiptReference:ref,lineReference:ref,amountCents:positive,evidence:z.string().trim().min(3).max(500)}).strict();
export type AllocationLine={lineReference:string;component:'Hardware'|'Labour'|'Delivery';netCents:number;description:string};
export type VerifiedReceipt={reference:string;amountCents:number};
export type PaymentAllocation={reference:string;receiptReference:string;lineReference:string;amountCents:number};
export class AllocationRuleError extends Error {}
const demand=(ok:unknown,code:string)=>{if(!ok)throw new AllocationRuleError(code);};
export function allocationState(invoiceTotalCents:number,lines:readonly AllocationLine[],receipts:readonly VerifiedReceipt[],allocations:readonly PaymentAllocation[]){
 demand(positive.safeParse(invoiceTotalCents).success,'INVALID_INVOICE_TOTAL');
 demand(lines.length>0&&new Set(lines.map(l=>l.lineReference)).size===lines.length&&lines.every(l=>ref.safeParse(l.lineReference).success&&positive.safeParse(l.netCents).success&&['Hardware','Labour','Delivery'].includes(l.component)),'INVALID_ALLOCATION_PLAN');
 demand(lines.reduce((n,l)=>n+l.netCents,0)===invoiceTotalCents,'ALLOCATION_TOTAL_MISMATCH');
 demand(new Set(receipts.map(r=>r.reference)).size===receipts.length&&receipts.every(r=>ref.safeParse(r.reference).success&&positive.safeParse(r.amountCents).success),'INVALID_VERIFIED_RECEIPTS');
 demand(receipts.reduce((n,r)=>n+r.amountCents,0)<=invoiceTotalCents,'OVERPAYMENT_REVIEW_REQUIRED');
 demand(new Set(allocations.map(a=>a.reference)).size===allocations.length,'DUPLICATE_ALLOCATION');
 const byLine=new Map(lines.map(l=>[l.lineReference,l])),byReceipt=new Map(receipts.map(r=>[r.reference,r]));
 const allocatedByLine=new Map<string,number>(),allocatedByReceipt=new Map<string,number>();
 for(const a of allocations){demand(ref.safeParse(a.reference).success&&positive.safeParse(a.amountCents).success&&byLine.has(a.lineReference)&&byReceipt.has(a.receiptReference),'INVALID_ALLOCATION_TARGET');
  allocatedByLine.set(a.lineReference,(allocatedByLine.get(a.lineReference)??0)+a.amountCents);
  allocatedByReceipt.set(a.receiptReference,(allocatedByReceipt.get(a.receiptReference)??0)+a.amountCents);}
 for(const l of lines)demand((allocatedByLine.get(l.lineReference)??0)<=l.netCents,'LINE_OVERALLOCATION');
 for(const r of receipts)demand((allocatedByReceipt.get(r.reference)??0)<=r.amountCents,'RECEIPT_OVERALLOCATION');
 // Conservative delivery gate: unpaid delivery keeps hardware on review hold.
 const deliveryCovered=lines.filter(l=>l.component==='Delivery').every(l=>(allocatedByLine.get(l.lineReference)??0)===l.netCents);
 const lineStatus=lines.map(l=>{const allocatedCents=allocatedByLine.get(l.lineReference)??0,covered=allocatedCents===l.netCents;
  return {...l,allocatedCents,outstandingCents:l.netCents-allocatedCents,covered,purchaseReviewEligible:l.component==='Hardware'&&covered&&deliveryCovered};});
 const receiptStatus=receipts.map(r=>({...r,allocatedCents:allocatedByReceipt.get(r.reference)??0,unallocatedCents:r.amountCents-(allocatedByReceipt.get(r.reference)??0)}));
 return {lines:lineStatus,receipts:receiptStatus,deliveryCovered,allocatedCents:lineStatus.reduce((n,l)=>n+l.allocatedCents,0),
  unallocatedCents:receiptStatus.reduce((n,r)=>n+r.unallocatedCents,0),eligibleHardwareLineReferences:lineStatus.filter(l=>l.purchaseReviewEligible).map(l=>l.lineReference),purchaseReleased:false};
}
export const allocationPlanHeaders=['Order reference','Invoice reference','Line reference','Component','Locked standard (R)','Approved net amount (R)','Allocated (R)','Outstanding (R)','Payment covered','Purchasing review','Plan approved by','Plan evidence','Plan approved at'] as const;
export const allocationLedgerHeaders=['Allocation reference','Order reference','Invoice reference','Receipt reference','Line reference','Allocated amount (R)','Allocated by','Allocated at','Allocation evidence'] as const;

export const supplierDraftHeaders=['Draft reference','Supplier code','Order reference','Invoice reference','Line reference','Original supplier SKU','Quantity','Locked unit cost (R)','Goods line cost (R)','Draft status','Supplier active evidence','Created by','Created at','Supplier confirmation evidence','Confirmed by','Confirmed at'] as const;
