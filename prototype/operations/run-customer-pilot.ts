import {devOrigin} from '../invitation-auth/dev-origin.mjs';
// Explicitly loopback-only isolated development launcher. Not a production
// service. Do not use real customer data, a production DB, or a public port.
import { isAbsolute, dirname, relative, resolve, sep } from 'node:path';
import { realpathSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPersistentAuth } from '../invitation-auth/persistent-auth.mjs';
import { createGoogleIdentityVerifier } from '../invitation-auth/google-identity.mjs';
import { createDevAuthServer } from '../invitation-auth/dev-auth-http.mjs';
import { createCustomerApi } from './customer-api.js';

const clientId=process.env.DDD_DEV_GOOGLE_CLIENT_ID;
const path=process.env.DDD_DEV_AUTH_DB;
if(process.env.DDD_DEV_AUTH_ENABLED!=='yes'||process.env.DDD_DEV_CUSTOMER_PILOT!=='yes'||
   !clientId?.endsWith('.apps.googleusercontent.com')||!path||!isAbsolute(path))
  throw Error('Explicit isolated development configuration required.');
const repo=realpathSync(fileURLToPath(new URL('../../',import.meta.url)));
const parent=realpathSync(dirname(path));
const destination=existsSync(path)?realpathSync(path):resolve(parent,path.split(sep).pop()!);
const rel=relative(repo,destination);
if(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel))
  throw Error('Development database must be outside the repository.');
if(!statSync(parent).isDirectory())throw Error('Private directory required.');
if(existsSync(path)&&!statSync(path).isFile())throw Error('Private database file required.');
const network=devOrigin();
process.umask(0o077);
const service=createPersistentAuth({path,verifyIdentity:createGoogleIdentityVerifier({clientId})});
// Deliberately no real email transport in this loopback-only launcher.
// Requests persist as queued/manual-review; the browser smoke injects a fixture sender.
const operations=createCustomerApi({auth:service,path});
const server=createDevAuthServer({service,clientId,...network,operations});
server.listen(5173,'127.0.0.1',()=>console.log('Customer development pilot: '+network.origin+' (synthetic test data only).'));
const stop=()=>server.close(()=>{operations.close();service.close();});
process.once('SIGINT',stop);process.once('SIGTERM',stop);
