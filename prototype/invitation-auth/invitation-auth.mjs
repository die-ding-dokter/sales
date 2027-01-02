// Development-only reference implementation. Do not wire this memory store to a live endpoint.
import { randomBytes, randomUUID, createHash } from 'node:crypto';

const TTL = 48 * 60 * 60 * 1000;
const ROLES = new Set(['head-office', 'associate']);
const hash = token => createHash('sha256').update(token).digest('hex');
const normEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const fail = code => { throw new Error(code); };
const safe = ({ id, email, role, status, name, territories }) => ({ id, email, role, status, name, territories: [...territories] });

// No clients or HTTP handlers should ever construct an identity here. A trusted
// server adapter must verify Google's actual signature, audience, issuer, expiry,
// nonce and email_verified before returning this shape.
function verifiedIdentity(value) {
  if (!value || value.emailVerified !== true || typeof value.subject !== 'string' || !value.subject || !normEmail(value.email)) fail('INVALID_IDENTITY');
  return { subject: value.subject, email: normEmail(value.email) };
}

// The synchronous check-and-write operations below are atomic only within one
// Node process. Persistent implementation MUST provide equivalent transactions
// and unique constraints. Never use this memory implementation in production.
export function createInvitationPilot({ clock = Date.now, verifyIdentity } = {}) {
  if (typeof verifyIdentity !== 'function') fail('IDENTITY_VERIFIER_REQUIRED');
  const users = new Map();
  const byEmail = new Map();
  const bySubject = new Map();
  const invitations = new Map();
  const audit = [];
  const log = (actorId, action, targetId) => audit.push({ actorId, action, targetId, at: clock() });
  const activeAdmin = actorId => {
    const actor = users.get(actorId);
    if (actor?.status !== 'active' || actor.role !== 'head-office') fail('FORBIDDEN');
    return actor;
  };
  function add({ email, name, role, territories = [] }) {
    email = normEmail(email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !ROLES.has(role) || typeof name !== 'string' || !name.trim() || !Array.isArray(territories) || territories.some(t => typeof t !== 'string')) fail('INVALID_USER');
    if (byEmail.has(email)) fail('DUPLICATE_EMAIL');
    const user = { id: randomUUID(), email, name: name.trim(), role, territories: [...territories], status: 'pending', subject: null };
    users.set(user.id, user); byEmail.set(email, user.id); return user;
  }
  function issue(actorId, user) {
    if (!['pending', 'invited'].includes(user.status)) fail('NOT_INVITABLE');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = clock() + TTL;
    invitations.set(user.id, { digest: hash(token), expiresAt });
    user.status = 'invited'; log(actorId, 'invite-issued', user.id);
    return { token, expiresAt }; // deliver once; never persist or log this value
  }
  async function getIdentity(credential, nonce) {
    if (typeof credential !== 'string' || !credential || typeof nonce !== 'string' || !nonce) fail('INVALID_IDENTITY');
    return verifiedIdentity(await verifyIdentity(credential, nonce));
  }
  async function authenticate(credential, nonce) {
    const identity = await getIdentity(credential, nonce);
    const user = users.get(bySubject.get(identity.subject));
    if (!user || user.status !== 'active' || user.email !== identity.email) fail('FORBIDDEN');
    return user;
  }
  return Object.freeze({
    // Invoke bootstrap ONLY via restricted deployment procedure, never HTTP.
    bootstrap({ email, name }) {
      if (users.size) fail('BOOTSTRAP_ALREADY_DONE');
      const user = add({ email, name, role: 'head-office' });
      log('bootstrap', 'user-registered', user.id);
      return { user: safe(user), invitation: issue('bootstrap', user) };
    },
    async register(credential, nonce, details) {
      const actor = activeAdmin((await authenticate(credential, nonce)).id);
      const user = add(details); log(actor.id, 'user-registered', user.id); return safe(user);
    },
    async invite(credential, nonce, userId) {
      const actor = activeAdmin((await authenticate(credential, nonce)).id);
      const user = users.get(userId); if (!user) fail('NOT_FOUND');
      return issue(actor.id, user);
    },
    async redeem(credential, nonce, rawToken) {
      if (typeof rawToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(rawToken)) fail('INVALID_INVITATION');
      const identity = await getIdentity(credential, nonce);
      const user = users.get(byEmail.get(identity.email));
      const invite = user && invitations.get(user.id);
      // No await between final status checks, binding and token consumption.
      if (!user || user.status !== 'invited' || !invite || invite.expiresAt <= clock() || invite.digest !== hash(rawToken)) fail('INVALID_INVITATION');
      if (bySubject.has(identity.subject)) fail('IDENTITY_ALREADY_BOUND');
      user.subject = identity.subject; user.status = 'active';
      bySubject.set(identity.subject, user.id); invitations.delete(user.id);
      log(user.id, 'invitation-redeemed', user.id); return safe(user);
    },
    async session(credential, nonce) {
      return safe(await authenticate(credential, nonce));
    },
    async setStatus(credential, nonce, userId, status) {
      const actor = activeAdmin((await authenticate(credential, nonce)).id);
      const user = users.get(userId); if (!user) fail('NOT_FOUND');
      if (!['suspended', 'revoked'].includes(status) || user.status === 'revoked') fail('INVALID_STATUS');
      if (user.role === 'head-office' && user.status === 'active' && [...users.values()].filter(u => u.role === 'head-office' && u.status === 'active').length <= 1) fail('LAST_ADMIN');
      user.status = status; invitations.delete(user.id); log(actor.id, `user-${status}`, user.id);
      return safe(user);
    },
    async ownRecord(credential, nonce, record) {
      const actor = await authenticate(credential, nonce);
      if (actor.role !== 'head-office' && record.ownerId !== actor.id) fail('NOT_FOUND');
      // Explicit associate projection: never return a spread or raw storage row.
      if (actor.role === 'associate') return { id: record.id, ownerId: record.ownerId, customerName: record.customerName, status: record.status };
      return structuredClone(record);
    },
    async audit(credential, nonce) {
      activeAdmin((await authenticate(credential, nonce)).id); return structuredClone(audit);
    }
  });
}
