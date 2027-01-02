import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSupplierLines as check} from '../prototype/operations/supplier-lines.ts';
test('supplier partial quantities, balance, evidence, price and payment holds',()=>{
 const lines=[{line_reference:'a',quantity:10,unit_cost_cents:12500},{line_reference:'b',quantity:2,unit_cost_cents:12500}];
 const r={line:'a',qty:6,cents:12500,quote:true,sku:true,stock:true,price:true,approved:true};
 const e=new Set(['a']);
 const first=check(lines,[r,{...r,line:'b',qty:0,approved:false}],{},e)!;
 assert.equal(first.goods,75000);
 assert.deepEqual(first.items.map(x=>x.backorder),[4,2]);
 assert.equal(check(lines,[r],{a:6},e),null);
 assert.equal(check(lines,[{...r,qty:4}],{a:6},e)?.goods,50000);
 assert.equal(check(lines,[r,r],{},e),null);
 assert.equal(check(lines,[r],{},new Set()),null);
 for(const change of [{qty:0},{qty:11},{sku:false},{price:false},{quote:false},{stock:false},{cents:12501}])
   assert.equal(check(lines,[{...r,...change}],{},e),null);
});
