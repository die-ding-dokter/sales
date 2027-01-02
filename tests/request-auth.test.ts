import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticateRequest } from '../api/src/request-auth.js';
import { TENANT_ID, DomainError } from '../shared/model.js';
const token='s'.repeat(43);
const user={id:'123e4567-e89b-42d3-a456-426614174000',name:'Fixture',role:'associate',status:'active'};
const microsoftActor={oid:user.id,tid:TENANT_ID,name:'Microsoft fixture',roles:['SalesRep'] as const};
const status=(n:number)=>(error:unknown)=>error instanceof DomainError&&error.status===n;

test('Google mode uses the approved persistent session, never the Microsoft verifier',async()=>{
  const actor=await authenticateRequest({sessionToken:token},'google-session',{
    lookupSession:t=>{assert.equal(t,token);return user;},
    verifyMicrosoft:async()=>{throw Error('Unexpected fallback');}
  });
  assert.equal(actor.oid,user.id);assert.deepEqual(actor.roles,['SalesRep']);
});
test('Google mode rejects raw bearer, ambiguous credentials, unknown and suspended profiles',async()=>{
  let calls=0;
  const deps={lookupSession:()=>{calls++;return user;}};
  for(const credentials of [{authorization:'Bearer '+token},{authorization:'Bearer x',sessionToken:token},{sessionToken:'bad'},{}])
    await assert.rejects(authenticateRequest(credentials,'google-session',deps),status(401));
  assert.equal(calls,0);
  for(const profile of [null,{...user,status:'suspended'},{...user,status:'revoked'}])
    await assert.rejects(authenticateRequest({sessionToken:token},'google-session',{lookupSession:()=>profile}),status(403));
});
test('Google registry denial and outage fail closed; no alternative provider',async()=>{
  let fallback=0;
  for(const [error,expected] of [[{code:'UNAUTHENTICATED'},401],[{code:'FORBIDDEN'},403],[new Error('fixture unavailable'),503]] as const){
    await assert.rejects(authenticateRequest({sessionToken:token},'google-session',{
      lookupSession:()=>{throw error;},
      verifyMicrosoft:async()=>{fallback++;throw Error('unexpected fallback');}
    }),status(expected));
  }
  assert.equal(fallback,0);
});
test('Microsoft mode explicitly verifies a bearer, not the Google cookie',async()=>{
  const actor=await authenticateRequest({authorization:'Bearer fixture.jwt'},'microsoft',{
    verifyMicrosoft:async t=>{assert.equal(t,'fixture.jwt');return {...microsoftActor,roles:['SalesRep']};},
    lookupSession:()=>{throw Error('Unexpected Google fallback');}
  });
  assert.equal(actor.name,'Microsoft fixture');
  for(const credentials of [{sessionToken:token},{authorization:'Bearer x',sessionToken:token},{authorization:'Bearer x y'},{authorization:'Bearer '},{}])
    await assert.rejects(authenticateRequest(credentials,'microsoft',{verifyMicrosoft:async()=>{throw Error('not called');}}),status(401));
  await assert.rejects(authenticateRequest({authorization:'Bearer invalid'},'microsoft',{
    verifyMicrosoft:async()=>{throw Error('invalid signature');},lookupSession:()=>user
  }),status(401));
});
test('unknown modes and missing configuration cannot authenticate',async()=>{
  await assert.rejects(authenticateRequest({sessionToken:token},'google-session',{}),status(503));
  await assert.rejects(authenticateRequest({authorization:'Bearer x'},'microsoft',{}),status(503));
  await assert.rejects(authenticateRequest({sessionToken:token},'automatic',{lookupSession:()=>user}),status(503));
});
