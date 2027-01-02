import {test} from 'node:test';
import assert from 'node:assert/strict';
import {devOrigin} from '../prototype/invitation-auth/dev-origin.mjs';
test('private pilot selects exact Codespace origin and rejects incomplete configuration',()=>{
 const env={CODESPACES:'true',CODESPACE_NAME:'fixture',GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:'app.github.dev',DDD_DEV_PRIVATE_HTTPS:'yes',DDD_DEV_HTTPS_ORIGIN:'https://fixture-5173.app.github.dev'};
 assert.deepEqual(devOrigin({}),{origin:'http://localhost:5173',privateCodespace:false});
 assert.deepEqual(devOrigin(env),{origin:env.DDD_DEV_HTTPS_ORIGIN,privateCodespace:true});
 for(const key of Object.keys(env))assert.throws(()=>devOrigin({...env,[key]:''}));
 assert.throws(()=>devOrigin({...env,DDD_DEV_HTTPS_ORIGIN:'https://other-5173.app.github.dev'}));
});