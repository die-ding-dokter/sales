import { DomainError, roles, type Actor, type Role } from './model.js';

export type Provider = 'google' | 'microsoft';
// Construct only after server-side signature and claim verification.
export type VerifiedIdentity = { provider: Provider; issuer: string; subject: string };
export type InternalUser = {
  id: string; tenantId: string; name: string; roles: Role[];
  status: 'active' | 'disabled' | 'pending';
  territories: string[];
  identities: VerifiedIdentity[];
};

// Load registry from trusted storage, never a client request.
// Linking requires explicit approval, not matching email addresses.
export function resolveInternalActor(identity: VerifiedIdentity, users: readonly InternalUser[], tenantId: string): Actor {
  if (!identity.subject || !identity.issuer || !tenantId) throw new DomainError(401, 'Verified identity required.');
  const matches = users.filter(u => u.tenantId === tenantId && u.identities.some(i =>
    i.provider === identity.provider && i.issuer === identity.issuer && i.subject === identity.subject));
  if (matches.length !== 1 || matches[0].status !== 'active') throw new DomainError(403, 'Head office approval is required.');
  const user = matches[0];
  const assigned = roles.filter(r => user.roles.includes(r));
  if (!user.id || !assigned.length) throw new DomainError(403, 'An approved internal identity and role are required.');
  return { oid: user.id, tid: user.tenantId, name: user.name, roles: assigned };
}
