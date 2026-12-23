import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { createGoogleIdentityVerifier } from './google-identity.mjs';
import { createInvitationPilot } from './invitation-auth.mjs';

const clientId = 'fictional-development.apps.googleusercontent.com';
const nonce = 'fixture-random-nonce';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const badKey = (await generateKeyPair('RS256')).privateKey;
const publicJwk = { ...await exportJWK(publicKey), kid:'fixture-key', alg:'RS256', use:'sig' };
const verify = createGoogleIdentityVerifier({clientId, getKey:createLocalJWKSet({keys:[publicJwk]})});
const now = () => Math.floor(Date.now()/1000);
async function signed(overrides={}, key=privateKey) {
  return new SignJWT({iss:'https://accounts.google.com',aud:clientId,sub:'fictional-google-sub',email:'qa@example.test',email_verified:true,nonce,iat:now(),exp:now()+300,...overrides}).setProtectedHeader({alg:'RS256',kid:'fixture-key'}).sign(key);
}
test('valid signed token returns only the verified identity fields', async()=>{
  assert.deepEqual(await verify(await signed(),nonce),{subject:'fictional-google-sub',email:'qa@example.test',emailVerified:true});
});
test('rejects forged signature and wrong issuer or audience',async()=>{
  for (const token of [await signed({},badKey),await signed({iss:'https://invalid.example.test'}),await signed({aud:'different-client.apps.googleusercontent.com'}),await signed({azp:'different-client.apps.googleusercontent.com'})]) await assert.rejects(verify(token,nonce),/INVALID_IDENTITY/);
});
test('rejects missing/unverified email, invalid subject, bad nonce and stale tokens',async()=>{
  for (const changes of [{email:undefined},{email_verified:false},{email_verified:'true'},{sub:''},{nonce:'wrong'},{nonce:undefined},{exp:now()-60},{iat:now()-1200},{iat:now()+300}]) await assert.rejects(verify(await signed(changes),nonce),/INVALID_IDENTITY/);
  await assert.rejects(verify(await signed(),'different-nonce'),/INVALID_IDENTITY/);
});
test('cryptographically verified identity still requires a valid invitation and approved email',async()=>{
  const app = createInvitationPilot({verifyIdentity:verify});
  const admin = app.bootstrap({email:'admin@example.test',name:'Head Office Fixture'});
  const adminToken=await signed({sub:'admin-sub',email:'admin@example.test'});
  await assert.rejects(app.redeem(await signed(),nonce,admin.invitation.token),/INVALID_INVITATION/);
  await app.redeem(adminToken,nonce,admin.invitation.token);
  const qa=await app.register(adminToken,nonce,{email:'qa@example.test',name:'Synthetic QA',role:'associate',territories:[]});
  await assert.rejects(app.session(await signed(),nonce),/FORBIDDEN/);
  const {token}=await app.invite(adminToken,nonce,qa.id);
  const activated=await app.redeem(await signed(),nonce,token);
  assert.equal(activated.id,qa.id);
  await assert.rejects(app.redeem(await signed(),nonce,token),/INVALID_INVITATION/);
});
