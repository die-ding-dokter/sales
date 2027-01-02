import { DomainError, type Actor } from '../../shared/model.js';
import { actorFromSession } from '../../shared/session-actor.js';

type Credentials = {
  // Extracted by the trusted HTTP adapter, not supplied as JSON or query data.
  authorization?: string | null;
  sessionToken?: string | null;
};
type Dependencies = {
  lookupSession?: (token: string) => unknown | Promise<unknown>;
  verifyMicrosoft?: (token: string) => Promise<Actor>;
};

// One explicit configured provider per request. Never fall back after failure.
// Google uses the existing opaque HttpOnly cookie, not a browser-visible bearer.
export async function authenticateRequest(
  credentials: Credentials,
  mode: string,
  dependencies: Dependencies
): Promise<Actor> {
  const {authorization, sessionToken}=credentials;
  if (mode==='google-session') {
    if (!dependencies.lookupSession) throw new DomainError(503,'Session registry is not configured.');
    if (authorization) throw new DomainError(401,'Google session required.');
    try {
      return await actorFromSession(sessionToken ?? '',dependencies.lookupSession);
    } catch(error) {
      if (error instanceof DomainError) throw error;
      if (error && typeof error==='object' && 'code' in error) {
        if (error.code==='UNAUTHENTICATED') throw new DomainError(401,'Sign in required.');
        if (error.code==='FORBIDDEN') throw new DomainError(403,'Access denied.');
      }
      throw new DomainError(503,'Session verification unavailable.');
    }
  }
  if (mode==='microsoft') {
    if (!dependencies.verifyMicrosoft) throw new DomainError(503,'Microsoft authentication is not configured.');
    if (sessionToken || typeof authorization!=='string' || authorization.length>20000 ||
        !/^Bearer [^\s]+$/.test(authorization)) throw new DomainError(401,'Work account sign in required.');
    try {
      return await dependencies.verifyMicrosoft(authorization.slice(7));
    } catch(error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError(401,'Work account verification failed.');
    }
  }
  throw new DomainError(503,'Authentication mode is not configured.');
}
