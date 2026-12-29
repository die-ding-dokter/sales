import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCustomer, lookupCustomers, canSeeCustomer } from '../shared/customer.js';
import type { Actor } from '../shared/model.js';
const rep: Actor = { oid: 'rep-1', tid: 'tenant-1', name: 'Sample', roles: ['SalesRep'] };
const other: Actor = { ...rep, oid: 'rep-2' };
const manager: Actor = { ...other, roles: ['Manager'] };
const foreign: Actor = { ...manager, tid: 'tenant-2' };
const input = { name: 'Fictional Customer', email: 'sample@example.com', phone: '', kind: 'Individual' };
test('customer creation validates contact and assigns ownership', () => {
  const c = createCustomer(input, rep, 'c1');
  assert.equal(c.ownerId, rep.oid);
  assert.equal(c.tenantId, rep.tid);
  assert.equal(c.version, 1);
  assert.throws(() => createCustomer({ ...input, email: '' }, rep, 'c2'));
  assert.throws(() => createCustomer({ ...input, ownerId: other.oid }, rep, 'c2'));
  assert.throws(() => createCustomer(input, { ...rep, roles: ['Finance'] }, 'c2'));
});
test('customer lookup allows shared sales access and tenant isolation', () => {
  const c = createCustomer(input, rep, 'c1');
  assert.equal(canSeeCustomer(other, c), true);
  assert.equal(canSeeCustomer(foreign, c), false);
  assert.equal(canSeeCustomer({...other,roles:['Finance']},c),false);
  assert.equal(lookupCustomers([c], rep, 'FICTIONAL').length, 1);
  assert.equal(lookupCustomers([c], manager, 'sample@example.com').length, 1);
  assert.equal(lookupCustomers([c], other, 'fictional').length, 1);
  assert.equal(lookupCustomers([c], foreign, 'fictional').length, 0);
  assert.equal(lookupCustomers([c], rep, ' ').length, 0);
});
