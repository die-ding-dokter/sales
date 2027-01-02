import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actorFromSession } from '../shared/session-actor.js';
import { TENANT_ID } from '../shared/model.js';
const token = 'a'.repeat(43);
const user = { id: '123e4567-e89b-42d3-a456-426614174000', name: 'Fixture', role: 'associate', status: 'active' };
test('trusted active sessions map to permanent sales identities', async () => {
  assert.deepEqual(await actorFromSession(token, t => { assert.equal(t, token); return user; }), { oid: user.id, tid: TENANT_ID, name: user.name, roles: ['SalesRep'] });
  assert.deepEqual((await actorFromSession(token, () => ({ ...user, role: 'head-office' }))).roles, ['Admin']);
});
test('invalid tokens never reach the registry', async () => {
  let called = false;
  await assert.rejects(actorFromSession('invalid', () => { called = true; return user; }));
  assert.equal(called, false);
});
test('inactive, malformed and unknown accounts fail closed', async () => {
  for (const profile of [null, { ...user, status: 'suspended' }, { ...user, status: 'pending' }, { ...user, role: 'Admin' }, { ...user, id: 'invalid' }]) {
    await assert.rejects(actorFromSession(token, () => profile));
  }
  await assert.rejects(actorFromSession(token, () => { throw new Error('registry unavailable'); }));
});
test('extra profile fields cannot override trusted role or tenant mapping', async () => {
  const actor = await actorFromSession(token, () => ({ ...user, roles: ['Admin'], tid: 'foreign', oid: 'other' }));
  assert.equal(actor.oid, user.id);
  assert.equal(actor.tid, TENANT_ID);
  assert.deepEqual(actor.roles, ['SalesRep']);
});
