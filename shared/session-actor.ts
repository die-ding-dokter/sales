import { DomainError, TENANT_ID, type Actor } from './model.js';
import { z } from 'zod';

const sessionUser = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(160),
  role: z.enum(['head-office', 'associate']),
  status: z.literal('active')
});

// Server-only boundary: lookup must validate the opaque session against
// persistent storage on every request. Never pass a browser-supplied profile.
export async function actorFromSession(token: string, lookup: (token: string) => unknown | Promise<unknown>): Promise<Actor> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new DomainError(401, 'Sign in required.');
  const result = sessionUser.safeParse(await lookup(token));
  if (!result.success) throw new DomainError(403, 'An active approved account is required.');
  const user = result.data;
  return { oid: user.id, tid: TENANT_ID, name: user.name, roles: [user.role === 'head-office' ? 'Admin' : 'SalesRep'] };
}
