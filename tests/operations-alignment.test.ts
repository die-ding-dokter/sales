import test from 'node:test';
import assert from 'node:assert/strict';
import {priceProduct, approvedProduct, customerCatalogue, quoteAmounts, associateQuoteView, quoteExpiry, paymentGate, purchaseBatch, validateTicket, labourBilling, legacyCostAccess, type ProductInput, type PaymentEvidence, type PurchaseLine, type Ticket} from '../shared/operations-rules.js';

const today='2026-12-28';
const p:ProductInput={internalSku:'SUP-FIXTURE',supplierCode:'SUP',supplierSku:'FIXTURE',salesCode:'DDD-P-TEST',description:'Fictional laptop',productClass:'New laptop',delivery:'Standard',costCents:1000000,stock:2,feedDate:'2026-12-26',reviewDate:today,approved:true,verifiedCostCents:1000000,approvedRetailCents:1165000};
test('V7 markup, reserve, cap, rounding, commission and delivery-inclusive pricing',()=>{
  assert.deepEqual(priceProduct(p),{reserveCents:15000,landedCents:1015000,retailCents:1165000,profitCents:150000,commissionBp:2000,commissionCents:30000,markupBp:1500});
  const accessory=priceProduct({...p,productClass:'Hardware/accessory',costCents:40000,delivery:'Included'});
  assert.equal(accessory.reserveCents,15000);assert.equal(accessory.retailCents,68800);assert.equal(accessory.commissionCents,2070);
  const standardAccessory=priceProduct({...p,productClass:'Hardware/accessory',costCents:40000,delivery:'Standard'});
  assert.equal(standardAccessory.reserveCents,15000);assert.equal(standardAccessory.landedCents,55000);
  assert.equal(standardAccessory.retailCents,68800);assert.equal(standardAccessory.profitCents,13800);
  assert.equal(standardAccessory.commissionCents,2070);
  const includedRefurb=priceProduct({...p,productClass:'Refurbished laptop',delivery:'Included'});
  assert.equal(includedRefurb.reserveCents,15000);assert.equal(includedRefurb.landedCents,1015000);

  const fractional=priceProduct({...p,costCents:1000099});assert.ok(fractional.profitCents<=150000);
  const desktop=priceProduct({...p,productClass:'Desktop/other system',description:'Fictional complete desktop'});
  assert.equal(desktop.markupBp,1500);assert.equal(desktop.commissionBp,2000);assert.equal(desktop.commissionCents,30000);
  assert.equal(approvedProduct({...p,productClass:'Desktop/other system',description:'Fictional complete desktop'},today).commissionCents,30000);
});
test('export only fresh approved, in-stock and uniquely coded catalogue entries without private costs',()=>{
  assert.deepEqual(customerCatalogue([p],today),[{salesCode:p.salesCode,description:p.description,retailCents:1165000,availability:'Available',validUntil:'2027-01-04'}]);
  for(const bad of [{...p,stock:0},{...p,approved:false},{...p,feedDate:'2026-12-01'},{...p,description:'Acer notebook'},{...p,verifiedCostCents:1},{...p,salesCode:p.internalSku}]) assert.throws(()=>approvedProduct(bad,today));
  assert.deepEqual(customerCatalogue([p,{...p,internalSku:'SUP-OTHER',supplierSku:'OTHER'}],today),[]);
  assert.deepEqual(customerCatalogue([p,{...p,salesCode:'OTHER'}],today),[]);
});
test('commission waiver, split, company reduction, privacy and free-delivery threshold',()=>{
  const amounts=quoteAmounts(550000,400000,[{associateCode:'A',commissionCents:15000,waiverCents:10000},{associateCode:'B',commissionCents:15000,waiverCents:0}],5000);
  assert.deepEqual(amounts,{finalCents:535000,payouts:[{associateCode:'A',payoutCents:5000},{associateCode:'B',payoutCents:15000}],retainedCents:115000,taxCents:0,freeDelivery:true});
  const q={reference:'Q',customerCode:'C',ownerCode:'A',...amounts};
  assert.deepEqual(associateQuoteView(q,'A'),{reference:'Q',customerCode:'C',finalCents:535000,payoutCents:5000});
  assert.throws(()=>associateQuoteView(q,'C'));
  assert.equal(quoteAmounts(500000,400000,[{associateCode:'A',commissionCents:0,waiverCents:0}]).freeDelivery,false);
  assert.throws(()=>quoteAmounts(500000,400000,[{associateCode:'A',commissionCents:100,waiverCents:101}]));
  assert.equal(quoteExpiry(today),'2027-01-04');
  assert.equal(legacyCostAccess(['SalesRep']),false);assert.equal(legacyCostAccess(['Admin']),true);
});
const order={reference:'ORDER',invoiceReference:'INV',approvedCents:50000,acceptedDate:today,approvedBy:'HEAD',lockedLineCount:1,lockedLandedCents:40000};
const payment:PaymentEvidence={reference:'BANK-1',orderReference:'ORDER',creditDate:today,verifiedDate:today,amountCents:50000,verifiedBy:'HEAD',evidenceReference:'FIXTURE-EVIDENCE',confirmed:true};
const line:PurchaseLine={orderReference:'ORDER',quoteLineReference:'Q1-L1',supplierCode:'SUP',supplierSku:'SKU',internalSku:'SUP-SKU',quantity:2,unitSupplierCostCents:18000,lineLandedCents:40000,batchReference:'BATCH',releaseApproved:true,stockConfirmed:true};
test('PO releases only after unique fully reconciled payment, accepted-line match and supplier approval',()=>{
  assert.equal(paymentGate(order,[]).cleared,false);
  assert.equal(paymentGate(order,[{...payment,confirmed:false}]).cleared,false);
  assert.equal(paymentGate(order,[payment,{...payment,reference:'bank-1'}]).cleared,false);
  assert.equal(paymentGate(order,[{...payment,amountCents:49999}]).cleared,false);
  assert.equal(paymentGate(order,[payment]).cleared,true);
  assert.throws(()=>purchaseBatch(order,[],[line],['SUP'],'BATCH'));
  assert.throws(()=>purchaseBatch(order,[payment],[{...line,releaseApproved:false}],['SUP'],'BATCH'));
  assert.throws(()=>purchaseBatch(order,[payment],[{...line,stockConfirmed:false}],['SUP'],'BATCH'));
  assert.throws(()=>purchaseBatch(order,[payment],[{...line,lineLandedCents:40001}],['SUP'],'BATCH'));
  assert.deepEqual(purchaseBatch(order,[payment],[line],['SUP'],'BATCH'),{supplierCode:'SUP',batchReference:'BATCH',goodsSubtotalCents:36000,lines:[{supplierSku:'SKU',quantity:2,unitCostCents:18000}]});
});
test('service intake, closure evidence and confirmed 60/40 SLA payout',()=>{
  const ticket:Ticket={reference:'T',customerCode:'C',associateCode:'A',openedDate:today,category:'Laptop',issue:'Fixture',priority:'Normal',status:'Open',followUpDate:today};
  assert.equal(validateTicket(ticket,['C']),true);
  assert.throws(()=>validateTicket(ticket,[]));
  assert.throws(()=>validateTicket({...ticket,status:'Closed',technician:'TECH',resolution:'Repaired',closedDate:today},['C']));
  assert.equal(validateTicket({...ticket,status:'Closed',technician:'TECH',resolution:'Repaired',technicalReportReference:'REPORT',closedDate:today},['C']),true);
  assert.deepEqual(labourBilling(15000,200,'Standard','Ad-Hoc',false),{chargeCents:30000,technicianCents:30000,retainedCents:0});
  assert.deepEqual(labourBilling(20000,200,'Standard','SLA Retainer',false),{chargeCents:40000,technicianCents:24000,retainedCents:16000});
});
