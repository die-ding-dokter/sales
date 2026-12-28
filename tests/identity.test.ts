import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInternalActor, type InternalUser, type VerifiedIdentity } from '../shared/identity.js';
const google: VerifiedIdentity = { provider: 'google', issuer: 'https://accounts.google.com', subject: 'fixture-google' };
const microsoft: VerifiedIdentity = { provider: 'microsoft', issuer: 'fixture-tenant', subject: 'fixture-ms' };
const user: InternalUser = { id: 'internal-1', tenantId: 'tenant-1', name: 'Fixture', roles: ['SalesRep'], status: 'active', territories: ['QA'], identities: [google, microsoft] };
test('both explicitly linked providers resolve to the same internal actor', () => {
  assert.deepEqual(resolveInternalActor(google, [user], user.tenantId), resolveInternalActor(microsoft, [user], user.tenantId));
  assert.equal(resolveInternalActor(google, [user], user.tenantId).oid, user.id);
});
test('unknown, mismatched and cross-tenant identities are denied', () => {
  for (const identity of [{ ...google, subject: 'unknown' }, { ...google, issuer: 'wrong' }, { ...google, provider: 'microsoft' as const }]) {
    assert.throws(() => resolveInternalActor(identity, [user], user.tenantId));
  }
  assert.throws(() => resolveInternalActor(google, [user], 'other-tenant'));
});
test('pending, disabled, ambiguous and roleless users are denied', () => {
  for (const status of ['pending', 'disabled'] as const) assert.throws(() => resolveInternalActor(google, [{ ...user, status }], user.tenantId));
  assert.throws(() => resolveInternalActor(google, [user, { ...user, id: 'duplicate' }], user.tenantId));
  assert.throws(() => resolveInternalActor(google, [{ ...user, roles: [] }], user.tenantId));
});
