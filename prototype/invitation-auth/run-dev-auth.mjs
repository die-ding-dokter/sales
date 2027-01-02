import {devOrigin} from '../invitation-auth/dev-origin.mjs';
// Development operator entry point. Explicitly loopback-only; no sheet connector.
// Set environment variables privately. Do not commit DB files or credentials.
import { isAbsolute, dirname } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { createPersistentAuth } from './persistent-auth.mjs';
import { createGoogleIdentityVerifier } from './google-identity.mjs';
import { createDevAuthServer } from './dev-auth-http.mjs';

const clientId=process.env.DDD_DEV_GOOGLE_CLIENT_ID;
const path=process.env.DDD_DEV_AUTH_DB;
if(process.env.DDD_DEV_AUTH_ENABLED!=='yes'||!clientId||!path||!isAbsolute(path)||!existsSync(dirname(path))||!statSync(dirname(path)).isDirectory())throw Error('Isolated development configuration required. Set DDD_DEV_AUTH_ENABLED=yes, DDD_DEV_GOOGLE_CLIENT_ID and an absolute private DDD_DEV_AUTH_DB path.');
const network=devOrigin();
process.umask(0o077);
const service=createPersistentAuth({path,verifyIdentity:createGoogleIdentityVerifier({clientId})});
if(process.argv[2]==='bootstrap'){
  try{
    const r=service.bootstrap({email:process.env.DDD_DEV_BOOTSTRAP_EMAIL,name:process.env.DDD_DEV_BOOTSTRAP_NAME});
    // Restricted local operator terminal only. Do not redirect into logs.
    process.stdout.write('One-time bootstrap invitation (private): '+r.invitation.token+'\n');
    process.stdout.write('Expires: '+new Date(r.invitation.expiresAt).toISOString()+'\n');
  }finally{service.close();}
}else{
  const server=createDevAuthServer({service,clientId,...network});
  server.listen(5173,'127.0.0.1',()=>process.stdout.write('Development API listening at '+network.origin+' (no production data).\n'));
  const stop=()=>server.close(()=>{service.close();process.exit(0);});
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
