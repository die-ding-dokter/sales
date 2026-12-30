import test from 'node:test';
import assert from 'node:assert/strict';
import {allocationState,type AllocationLine,type PaymentAllocation} from '../shared/payment-allocation.js';
const lines:AllocationLine[]=[{lineReference:'HW-01',component:'Hardware',description:'Fixture hardware',netCents:800000},{lineReference:'LAB-01',component:'Labour',description:'Fixture labour after concession',netCents:80000}];
const receipts=[{reference:'REC-01',amountCents:800000}];
const a:PaymentAllocation={reference:'ALLOC-01',receiptReference:'REC-01',lineReference:'HW-01',amountCents:800000};
test('mixed invoice: verified but unallocated credit never releases hardware; fully allocated hardware is eligible while labour is due',()=>{
  assert.deepEqual(allocationState(880000,lines,receipts,[]).eligibleHardwareLineReferences,[]);
  const state=allocationState(880000,lines,receipts,[a]);assert.deepEqual(state.eligibleHardwareLineReferences,['HW-01']);assert.equal(state.lines[1].outstandingCents,80000);assert.equal(state.purchaseReleased,false);
});
test('allocation rejects unknown targets, duplicate entries, over-allocation and incorrect invoice totals',()=>{
  for(const allocations of [[{...a,lineReference:'unknown'}],[{...a,receiptReference:'unknown'}],[a,a],[{...a,amountCents:800001}],[a,{...a,reference:'ALLOC-02',lineReference:'LAB-01',amountCents:1}],[{...a,amountCents:0}],[{...a,amountCents:1.5}]])assert.throws(()=>allocationState(880000,lines,receipts,allocations));
  assert.throws(()=>allocationState(880001,lines,receipts,[a]));
});
test('unpaid separate delivery conservatively holds purchasing until allocated; further verified credits retain independent balances',()=>{
  const delivered:AllocationLine[]=[...lines,{lineReference:'DEL-01',component:'Delivery',description:'Delivery',netCents:15000}];
  const rs=[...receipts,{reference:'REC-02',amountCents:15000}];
  assert.deepEqual(allocationState(895000,delivered,rs,[a]).eligibleHardwareLineReferences,[]);
  const next=allocationState(895000,delivered,rs,[a,{reference:'ALLOC-02',receiptReference:'REC-02',lineReference:'DEL-01',amountCents:15000}]);assert.deepEqual(next.eligibleHardwareLineReferences,['HW-01']);assert.equal(next.unallocatedCents,0);
});
