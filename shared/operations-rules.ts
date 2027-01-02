// 2026-12-28: V7 development workbook parity, integer cents throughout.
// This module is a domain boundary, not a production storage or identity adapter.
export const RULES = Object.freeze({
  reserveCents: 15000, laptopMarkupBp: 1500, accessoryMarkupBp: 2500,
  maxProfitCents: 150000, laptopCommissionBp: 2000, accessoryCommissionBp: 1500,
  freeDeliveryAboveCents: 500000, quoteValidityDays: 7, reviewFreshnessDays: 7, taxBp: 0, slaTechnicianShareBp: 6000, adHocTechnicianShareBp: 10000
});
export class OperationsRuleError extends Error {}
const demand = (ok: unknown, reason: string): void => { if (!ok) throw new OperationsRuleError(reason); };
const cents = (n: number): number => { demand(Number.isSafeInteger(n) && n>=0 && n<=100_000_000_000,'Invalid monetary amount'); return n; };
const percent = (n: number, bp: number): number => Math.round(cents(n)*bp/10000);
const present = (s: string): boolean => typeof s==='string' && !!s.trim();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (s: string): number => {
  demand(DATE.test(s),'Invalid date');
  const ms=Date.parse(s+'T00:00:00Z');
  demand(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===s,'Invalid date');
  return ms/86400000;
};
export type ProductClass = 'New laptop'|'Refurbished laptop'|'Desktop/other system'|'Hardware/accessory';
export type ProductInput = {
  internalSku:string; supplierCode:string; supplierSku:string; salesCode:string; description:string;
  productClass:ProductClass; delivery:'Standard'|'Included'; costCents:number; stock:number;
  feedDate:string; reviewDate:string; approved:boolean; verifiedCostCents:number; approvedRetailCents:number;
  markupOverrideBp?:number
};
export function priceProduct(p: ProductInput) {
  demand(['New laptop','Refurbished laptop','Desktop/other system','Hardware/accessory'].includes(p.productClass),'Product class requires review');
  demand(p.delivery==='Standard'||p.delivery==='Included','Delivery treatment requires review');
  demand(cents(p.costCents)>0,'Positive supplier cost required');
  const completeSystem = p.productClass==='New laptop'||p.productClass==='Refurbished laptop'||p.productClass==='Desktop/other system';
  const bp=p.markupOverrideBp??(p.productClass==='Hardware/accessory'?RULES.accessoryMarkupBp:RULES.laptopMarkupBp);
  demand(Number.isInteger(bp)&&bp>=0&&bp<=10000,'Invalid markup');
  // Confirmed 28 Dec: pooled courier reserve applies even if supplier freight is included.
  const reserveCents=RULES.reserveCents;
  const landedCents=cents(p.costCents+reserveCents);
  // Use exact integer basis-point numerator before rounding the retail price.
  const cappedNumerator=Math.min(landedCents*bp,RULES.maxProfitCents*10000);
  const retailCents=Math.min(Math.ceil((landedCents*10000+cappedNumerator)/1000000)*100,
    Math.floor((landedCents+RULES.maxProfitCents)/100)*100);
  const profitCents=retailCents-landedCents;
  // Confirmed 28 Dec: complete desktops, laptops and refurbished systems share the 20% rate.
  const commissionBp=completeSystem?RULES.laptopCommissionBp:p.productClass==='Hardware/accessory'?RULES.accessoryCommissionBp:null;
  const commissionCents=commissionBp===null?null:percent(Math.max(0,profitCents),commissionBp);
  return {reserveCents,landedCents,retailCents,profitCents,commissionBp,commissionCents,markupBp:bp};
}
export function approvedProduct(p:ProductInput, today:string) {
  const priced=priceProduct(p);
  demand(present(p.supplierCode)&&present(p.supplierSku)&&present(p.internalSku)&&p.internalSku===p.supplierCode+'-'+p.supplierSku,'Invalid supplier SKU');
  demand(present(p.salesCode)&&p.salesCode!==p.internalSku&&p.salesCode!==p.supplierSku,'Opaque sales code required');
  demand(present(p.description),'Description required');
  demand(!(['New laptop','Refurbished laptop'].includes(p.productClass)&&/\bacer\b/i.test(p.description)),'Excluded brand');
  demand(Number.isSafeInteger(p.stock)&&p.stock>0,'No confirmed stock');
  demand(priced.commissionCents!==null,'Commission rule pending');
  demand(p.approved && p.verifiedCostCents===p.costCents && p.approvedRetailCents===priced.retailCents,'Head Office price approval required');
  const now=day(today), feed=day(p.feedDate), verified=day(p.reviewDate);
  demand(feed<=verified&&verified<=now&&now-feed<=RULES.reviewFreshnessDays&&now-verified<=RULES.reviewFreshnessDays,'Supplier review expired');
  return {...priced, validUntil:new Date((verified+RULES.reviewFreshnessDays)*86400000).toISOString().slice(0,10)};
}
export function customerCatalogue(products: readonly ProductInput[],today:string) {
  const count = (key:'internalSku'|'salesCode',v:string)=>products.filter(p=>p[key]===v).length;
  return products.flatMap(p=>{
    if(count('internalSku',p.internalSku)!==1||count('salesCode',p.salesCode)!==1)return [];
    try {
      const price=approvedProduct(p,today);
      // Never return supplier code, cost, margin, reserve or private notes.
      return [{salesCode:p.salesCode,description:p.description,retailCents:price.retailCents,availability:'Available' as const,validUntil:price.validUntil}];
    } catch { return []; }
  });
}
export function quoteAmounts(standardCents:number,landedCents:number,allocations:readonly {associateCode:string;commissionCents:number;waiverCents:number}[],companyReductionCents=0) {
  [standardCents,landedCents,companyReductionCents].forEach(cents);
  demand(allocations.length>0&&allocations.length<=2&&new Set(allocations.map(a=>a.associateCode)).size===allocations.length,'Invalid commission allocation');
  const payouts = allocations.map(a=>{
    demand(present(a.associateCode),'Associate code required');
    demand(cents(a.waiverCents)<=cents(a.commissionCents),'Waiver exceeds commission');
    return {associateCode:a.associateCode,payoutCents:a.commissionCents-a.waiverCents};
  });
  const finalCents=standardCents-companyReductionCents-allocations.reduce((s,a)=>s+a.waiverCents,0);
  const retainedCents=finalCents-landedCents-payouts.reduce((s,a)=>s+a.payoutCents,0);
  demand(finalCents>0&&retainedCents>=0,'Quote would create a company loss');
  return {finalCents,payouts,retainedCents,taxCents:0,freeDelivery:finalCents>RULES.freeDeliveryAboveCents};
}
export function associateQuoteView(quote:{reference:string;customerCode:string;ownerCode:string;finalCents:number;payouts:readonly {associateCode:string;payoutCents:number}[]},associateCode:string) {
  demand(quote.ownerCode===associateCode || quote.payouts.some(p=>p.associateCode===associateCode),'Access denied');
  return {reference:quote.reference,customerCode:quote.customerCode,finalCents:quote.finalCents,
    payoutCents:quote.payouts.find(p=>p.associateCode===associateCode)?.payoutCents??0};
}
export function quoteExpiry(approvedDate:string):string {
  return new Date((day(approvedDate)+RULES.quoteValidityDays)*86400000).toISOString().slice(0,10);
}
export type PaymentEvidence = {reference:string;orderReference:string;creditDate:string;verifiedDate:string;amountCents:number;verifiedBy:string;evidenceReference:string;confirmed:boolean};
export function paymentGate(order:{reference:string;invoiceReference:string;approvedCents:number;acceptedDate:string;approvedBy:string;lockedLineCount:number;lockedLandedCents:number},payments:readonly PaymentEvidence[]) {
  demand(present(order.reference)&&present(order.invoiceReference)&&present(order.approvedBy)&&cents(order.approvedCents)>0&&Number.isSafeInteger(order.lockedLineCount)&&order.lockedLineCount>0,'Incomplete approved order');
  day(order.acceptedDate); cents(order.lockedLandedCents);
  const refs=payments.map(p=>p.reference.trim().toLowerCase());
  const verified=payments.filter((p,i)=>present(p.reference)&&refs.filter(r=>r===refs[i]).length===1&&p.orderReference===order.reference&&p.confirmed&&present(p.verifiedBy)&&present(p.evidenceReference)&&day(p.verifiedDate)>=day(p.creditDate)&&cents(p.amountCents)>0);
  const clearedCents=verified.reduce((s,p)=>cents(s+p.amountCents),0);
  return {clearedCents,outstandingCents:Math.max(0,order.approvedCents-clearedCents),cleared:clearedCents>=order.approvedCents};
}
export type PurchaseLine = {orderReference:string;quoteLineReference:string;supplierCode:string;supplierSku:string;internalSku:string;quantity:number;unitSupplierCostCents:number;lineLandedCents:number;batchReference:string;releaseApproved:boolean;stockConfirmed:boolean};
export function purchaseBatch(order:Parameters<typeof paymentGate>[0],payments:readonly PaymentEvidence[],lines:readonly PurchaseLine[],activeSupplierCodes:readonly string[],batchReference:string) {
  demand(paymentGate(order,payments).cleared,'Full verified payment required');
  demand(lines.length===order.lockedLineCount&&new Set(lines.map(l=>l.quoteLineReference)).size===lines.length,'Accepted line count mismatch');
  demand(lines.every(l=>l.orderReference===order.reference&&present(l.quoteLineReference)&&present(l.supplierCode)&&present(l.supplierSku)&&l.internalSku===l.supplierCode+'-'+l.supplierSku&&activeSupplierCodes.includes(l.supplierCode)&&Number.isSafeInteger(l.quantity)&&l.quantity>0&&cents(l.unitSupplierCostCents)>0&&cents(l.lineLandedCents)>=l.quantity*l.unitSupplierCostCents),'Invalid supplier line');
  demand(lines.reduce((s,l)=>s+l.lineLandedCents,0)===order.lockedLandedCents,'Locked landed cost mismatch');
  const batch=lines.filter(l=>l.batchReference===batchReference);
  demand(present(batchReference)&&batch.length>0&&new Set(batch.map(l=>l.supplierCode)).size===1&&batch.every(l=>l.releaseApproved&&l.stockConfirmed),'PO release, supplier or stock confirmation outstanding');
  return {supplierCode:batch[0].supplierCode,batchReference,goodsSubtotalCents:batch.reduce((s,l)=>cents(s+l.quantity*l.unitSupplierCostCents),0),
    lines:batch.map(l=>({supplierSku:l.supplierSku,quantity:l.quantity,unitCostCents:l.unitSupplierCostCents}))};
}
export type Ticket = {reference:string;customerCode:string;associateCode:string;openedDate:string;category:string;issue:string;priority:string;status:'Open'|'Diagnosing'|'Quoted'|'In Progress'|'Testing'|'Closed'|'Cancelled';technician?:string;followUpDate?:string;resolution?:string;technicalReportReference?:string;closedDate?:string};
export function validateTicket(t:Ticket,registeredCustomerCodes:readonly string[]) {
  demand(present(t.reference)&&registeredCustomerCodes.includes(t.customerCode)&&present(t.associateCode)&&present(t.category)&&present(t.issue)&&present(t.priority),'Incomplete ticket intake');
  const start=day(t.openedDate);
  demand(['Open','Diagnosing','Quoted','In Progress','Testing','Closed','Cancelled'].includes(t.status),'Invalid ticket status');
  if(t.status!=='Open'&&t.status!=='Cancelled') demand(present(t.technician??''),'Technician assignment required');
  if(t.status==='Closed'||t.status==='Cancelled') {
    demand(present(t.resolution??'')&&day(t.closedDate??'')>=start,'Completion/cancellation evidence required');
    if(t.status==='Closed') demand(present(t.technicalReportReference??''),'Technical report required');
  } else demand(day(t.followUpDate??'')>=start,'Follow-up date required');
  return true;
}
export function labourBilling(baseRateCents:number,hoursHundredths:number,timing:'Standard'|'After-hours SLA'|'Sunday / public holiday',tier:'Ad-Hoc'|'SLA Retainer',diagnostic:boolean) {
  cents(baseRateCents); demand(baseRateCents>0&&Number.isSafeInteger(hoursHundredths)&&hoursHundredths>=0&&(diagnostic||hoursHundredths>0),'Invalid labour rate or hours');
  demand(tier==='Ad-Hoc'||tier==='SLA Retainer','Invalid billing tier');
  demand(['Standard','After-hours SLA','Sunday / public holiday'].includes(timing),'Invalid service timing');
  demand(timing!=='After-hours SLA'||tier==='SLA Retainer'||diagnostic,'After-hours SLA requires retainer');
  const multiplier=diagnostic||timing==='Standard'?100:timing==='After-hours SLA'?150:200;
  const chargeCents=cents(Math.round(baseRateCents*(diagnostic?100:hoursHundredths)*multiplier/10000));
  // Confirmed by Willem on 28 Dec 2026; matches Config_&_Rates B24:B25. No per-request override.
  const technicianCents=percent(chargeCents,tier==='Ad-Hoc'?RULES.adHocTechnicianShareBp:RULES.slaTechnicianShareBp);
  return {chargeCents,technicianCents,retainedCents:chargeCents-technicianCents};
}
// Legacy opportunity records contain raw supplier cost and cost-bearing quote
// snapshots. Hold non-Head-Office users out until migrated to safe projections.
export const legacyCostAccess = (roles:readonly string[]): boolean => roles.includes('Admin');
