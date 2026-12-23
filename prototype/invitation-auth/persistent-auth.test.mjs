import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { createPersistentAuth } from './persistent-auth.mjs';
import { createGoogleIdentityVerifier } from './google-identity.mjs';

const bind=()=>randomBytes(32).toString('base64url');
const fake={
  admin:{subject:'admin-sub',email:'admin.fixture@gmail.com',emailVerified:true},
  qa1:{subject:'associate-1-sub',email:'qa1.fixture@gmail.com',emailVerified:true},
  qa2:{subject:'associate-2-sub',email:'qa2.fixture@gmail.com',emailVerified:true},
  other:{subject:'other-sub',email:'unknown.fixture@gmail.com',emailVerified:true},
  impostor:{subject:'other-sub',email:'qa1.fixture@gmail.com',emailVerified:true}
};
async function fixture(t,verify=async c=>fake[c]){
  const dir=mkdtempSync(join(tmpdir(),'ddd-db-')),path=join(dir,'auth.db');
  let now=Date.now();const clock=()=>now;
  const stores=[];
  const open=()=>{const s=createPersistentAuth({path,verifyIdentity:verify,clock});stores.push(s);return s;};
  t.after(()=>{for(const s of stores)try{s.close()}catch{} rmSync(dir,{recursive:true,force:true});});
  const service=open(),root=service.bootstrap({email:fake.admin.email,name:'Head Office Fixture'});
  return {service,root,open,path,advance:ms=>{now+=ms;},clock};
}
async function login(s,credential,invitation,previousSession){
  const binding=bind(),{nonce}=s.prepareLogin(binding);
  return s.login({credential,nonce,binding,invitation,previousSession});
}
async function setup(t){
  const f=await fixture(t),admin=await login(f.service,'admin',f.root.invitation.token);
  const qa1=f.service.register(admin.token,{name:'QA1',email:fake.qa1.email,role:'associate',territories:['Test A']});
  const qa2=f.service.register(admin.token,{name:'QA2',email:fake.qa2.email,role:'associate'});
  return {...f,admin,qa1,qa2};
}
test('bootstrap and active sessions persist across backend restart',async t=>{
  const {service,root,open}=await fixture(t);const admin=await login(service,'admin',root.invitation.token);
  service.close();const next=open();
  assert.equal(next.session(admin.token).role,'head-office');
  assert.throws(()=>next.bootstrap({email:'other.fixture@gmail.com',name:'Not allowed'}),/BOOTSTRAP_ALREADY_DONE/);
  await assert.rejects(login(next,'admin',root.invitation.token),/INVALID_INVITATION/);
});
test('browser-bound challenge is single use and expires',async t=>{
  const {service,root,advance}=await fixture(t);const binding=bind(),{nonce}=service.prepareLogin(binding);
  await assert.rejects(service.login({credential:'admin',nonce,binding:bind(),invitation:root.invitation.token}),/INVALID_CHALLENGE/);
  const result=await service.login({credential:'admin',nonce,binding,invitation:root.invitation.token});
  assert.equal(result.actor.role,'head-office');
  await assert.rejects(service.login({credential:'admin',nonce,binding}),/INVALID_CHALLENGE/);
  const next=service.prepareLogin(binding);advance(600001);
  await assert.rejects(service.login({credential:'admin',nonce:next.nonce,binding}),/INVALID_CHALLENGE/);
});
test('verified identity needs invitation or an existing active subject, wrong email rejected',async t=>{
  const {service,admin,qa1}=await setup(t);const i=service.invite(admin.token,qa1.id);
  await assert.rejects(login(service,'qa2',i.token),/INVALID_INVITATION/);
  await assert.rejects(login(service,'qa1'),/UNAUTHENTICATED/);
  const assoc=await login(service,'qa1',i.token);
  assert.equal(assoc.actor.role,'associate');
  await assert.rejects(login(service,'impostor'),/UNAUTHENTICATED/);
  await assert.rejects(login(service,'other'),/UNAUTHENTICATED/);
});
test('resend revokes prior token and 48-hour expiry enforced',async t=>{
  const {service,admin,qa1,advance}=await setup(t);const old=service.invite(admin.token,qa1.id),next=service.invite(admin.token,qa1.id);
  await assert.rejects(login(service,'qa1',old.token),/INVALID_INVITATION/);
  advance(48*3600000+1);
  await assert.rejects(login(service,'qa1',next.token),/INVALID_INVITATION/);
});
test('two independent database connections cannot consume one invitation twice',async t=>{
  const {service,admin,qa1,open}=await setup(t);const i=service.invite(admin.token,qa1.id);
  const second=open();
  const results=await Promise.allSettled([login(service,'qa1',i.token),login(second,'qa1',i.token)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.message==='INVALID_INVITATION').length,1);
});
test('associate cannot register, invite, view users or audit, or change account status',async t=>{
  const {service,admin,qa1,qa2}=await setup(t);const i=service.invite(admin.token,qa1.id),a=await login(service,'qa1',i.token);
  for(const f of [()=>service.register(a.token,{name:'X',email:'x.fixture@gmail.com',role:'head-office'}),()=>service.invite(a.token,qa2.id),()=>service.users(a.token),()=>service.audit(a.token),()=>service.setStatus(a.token,admin.actor.id,'revoked')])assert.throws(f,/FORBIDDEN/);
});
test('last active admin protected; revocation immediately deletes existing sessions and invites',async t=>{
  const {service,admin,qa1,qa2,open}=await setup(t);const i1=service.invite(admin.token,qa1.id),i2=service.invite(admin.token,qa2.id);
  const a=await login(service,'qa1',i1.token),second=open();
  assert.throws(()=>service.setStatus(admin.token,admin.actor.id,'revoked'),/LAST_ADMIN/);
  service.setStatus(admin.token,qa1.id,'suspended');
  assert.throws(()=>second.session(a.token),/UNAUTHENTICATED/);
  await assert.rejects(login(second,'qa1'),/UNAUTHENTICATED/);
  service.setStatus(admin.token,qa2.id,'revoked');
  await assert.rejects(login(second,'qa2',i2.token),/INVALID_INVITATION/);
});
test('logout, rotation and idle timeout invalidate sessions server-side',async t=>{
  const {service,admin,advance}=await setup(t);
  const next=await login(service,'admin',undefined,admin.token);
  assert.throws(()=>service.session(admin.token),/UNAUTHENTICATED/);
  assert.equal(service.session(next.token).id,next.actor.id);
  service.logout(next.token);assert.throws(()=>service.session(next.token),/UNAUTHENTICATED/);
  const newer=await login(service,'admin');advance(30*60000+1);
  assert.throws(()=>service.session(newer.token),/UNAUTHENTICATED/);
});
test('raw invitation, nonce and session token are not persisted or logged',async t=>{
  const {service,root,path}=await fixture(t);const binding=bind(),{nonce}=service.prepareLogin(binding);
  const a=await service.login({credential:'admin',nonce,binding,invitation:root.invitation.token});
  const audit=JSON.stringify(service.audit(a.token));
  for(const value of [root.invitation.token,nonce,binding,a.token])assert(!audit.includes(value));
  service.close();const bytes=readFileSync(path);
  for(const value of [root.invitation.token,nonce,binding,a.token])assert(!bytes.includes(Buffer.from(value)));
});
test('real JOSE verification integrated with persistent invitation service using signed fixture keys',async t=>{
  const {publicKey,privateKey}=await generateKeyPair('RS256');
  const j={...await exportJWK(publicKey),kid:'fixture',alg:'RS256',use:'sig'};
  const clientId='synthetic.apps.googleusercontent.com';
  const verify=createGoogleIdentityVerifier({clientId,getKey:createLocalJWKSet({keys:[j]})});
  const {service,root}=await fixture(t,verify);
  const binding=bind(),{nonce}=service.prepareLogin(binding),now=Math.floor(Date.now()/1000);
  const credential=await new SignJWT({iss:'https://accounts.google.com',aud:clientId,sub:fake.admin.subject,email:fake.admin.email,email_verified:true,nonce,iat:now,exp:now+300}).setProtectedHeader({alg:'RS256',kid:'fixture'}).sign(privateKey);
  const result=await service.login({credential,nonce,binding,invitation:root.invitation.token});
  assert.equal(service.session(result.token).role,'head-office');
});
