// Development adapter only; not wired to the public portal. Never expose ID tokens.
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { timingSafeEqual } from 'node:crypto';

const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
function nonempty(s, max = 512) { return typeof s === 'string' && s.length > 0 && s.length <= max; }
function sameNonce(actual, expected) {
  if (!nonempty(actual) || !nonempty(expected)) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// getKey is an injection point for signed synthetic test tokens ONLY. Production
// callers must use the default Google key source. expectedNonce must be generated
// by and bound to a server-side, single-use login attempt (not client-trusted).
// This verifies a Google ID token for login; it does not create a session or
// manage CSRF, nonce storage/consumption, rate limits, or the invitation database.
export function createGoogleIdentityVerifier({ clientId, getKey = googleKeys } = {}) {
  if (!nonempty(clientId) || !clientId.endsWith('.apps.googleusercontent.com')) throw Error('GOOGLE_CLIENT_ID_REQUIRED');
  return async function verifyGoogleIdentity(token, expectedNonce) {
    if (!nonempty(token, 20000) || !nonempty(expectedNonce)) throw Error('INVALID_IDENTITY');
    try {
      const { payload } = await jwtVerify(token, getKey, {
        issuer: ISSUERS,
        audience: clientId,
        algorithms: ['RS256'],
        requiredClaims: ['iss', 'aud', 'sub', 'iat', 'exp', 'email', 'email_verified', 'nonce'],
        clockTolerance: 5,
        maxTokenAge: '10 minutes'
      });
      if (!nonempty(payload.sub, 255) || !nonempty(payload.email, 254) || payload.email_verified !== true || !sameNonce(payload.nonce, expectedNonce)) throw Error('INVALID_IDENTITY');
      if ((Array.isArray(payload.aud) && payload.aud.length !== 1 && payload.azp !== clientId) || (payload.azp !== undefined && payload.azp !== clientId)) throw Error('INVALID_IDENTITY');
      return { subject: payload.sub, email: payload.email, emailVerified: true };
    } catch {
      // Never return tokens, token payloads, or detailed verification errors.
      throw Error('INVALID_IDENTITY');
    }
  };
}
