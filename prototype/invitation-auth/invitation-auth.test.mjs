import test from 'node:test';
import assert from 'node:assert/strict';
import { createInvitationPilot } from './invitation-auth.mjs';

const nonce = 'fixture-nonce';
const principals = new Map([
  ['admin', { subject:'subject-admin', email:'admin@example.test', emailVerified:true }],
  ['qa1', { subject:'subject-qa1', email:'qa1@example.test', emailVerified:true }],
  ['qa2', { subject:'subject-qa2', email:'qa2@example.test', emailVerified:true }],
  ['outsider', { subject:'subject-x', email:'outsider@example.test', emailVerified:true }],
  ['unverified', { subject:'subject-qa1', email:'qa1@example.test', emailVerified:false }],
  ['different-subject', { subject:'subject-impostor', email:'qa1@example.test', emailVerified:true }],
]);
async function setup() {
  let now = 1700000000000;
  const app = createInvitationPilot({ clock:()=>now, verifyIdentity: async (credential, n) => {
    if (n !== nonce || !principals.has(credential)) throw Error('INVALID_IDENTITY');
    return principals.get(credential);
  }});
  const root = app.bootstrap({ email:'admin@example.test', name:'Head Office QA' });
  const admin = await app.redeem('admin', nonce, root.invitation.token);
  const qa1 = await app.register('admin', nonce, { email:'qa1@example.test', name:'QA-001', role:'associate', territories:['Test A'] });
  const qa2 = await app.register('admin', nonce, { email:'qa2@example.test', name:'QA-002', role:'associate', territories:['Test B'] });
  return { app, admin, qa1, qa2, advance: ms=>{now+=ms;} };
}
test('bootstrap once; only active verified administrator registers and invites', async()=>{
  const {app,qa1}=await setup();
  assert.throws(()=>app.bootstrap({email:'other@example.test',name:'Other'}),/BOOTSTRAP_ALREADY_DONE/);
  await assert.rejects(app.session('outsider',nonce),/FORBIDDEN/);
  const {token}=await app.invite('admin',nonce,qa1.id);
  await app.redeem('qa1',nonce,token);
  await assert.rejects(app.register('qa1',nonce,{email:'x@example.test',name:'X',role:'head-office'}),/FORBIDDEN/);
  await assert.rejects(app.invite('qa1',nonce,qa1.id),/FORBIDDEN/);
});
test('wrong email, invalid verified identity, nonce and unknown user refused',async()=>{
  const {app,qa1}=await setup(); const {token}=await app.invite('admin',nonce,qa1.id);
  await assert.rejects(app.redeem('qa2',nonce,token),/INVALID_INVITATION/);
  await assert.rejects(app.redeem('outsider',nonce,token),/INVALID_INVITATION/);
  await assert.rejects(app.redeem('unverified',nonce,token),/INVALID_IDENTITY/);
  await assert.rejects(app.redeem('unknown',nonce,token),/INVALID_IDENTITY/);
  await assert.rejects(app.redeem('qa1','wrong',token),/INVALID_IDENTITY/);
  assert.equal((await app.redeem('qa1',nonce,token)).id,qa1.id);
});
test('expiry and resend invalidate old invitations',async()=>{
  const {app,qa1,advance}=await setup();
  const first=await app.invite('admin',nonce,qa1.id);
  advance(48*60*60*1000);
  await assert.rejects(app.redeem('qa1',nonce,first.token),/INVALID_INVITATION/);
  const second=await app.invite('admin',nonce,qa1.id);
  const third=await app.invite('admin',nonce,qa1.id);
  await assert.rejects(app.redeem('qa1',nonce,second.token),/INVALID_INVITATION/);
  assert.equal((await app.redeem('qa1',nonce,third.token)).status,'active');
});
test('concurrent redemption succeeds exactly once and replay fails',async()=>{
  const {app,qa1}=await setup(); const {token}=await app.invite('admin',nonce,qa1.id);
  const settled=await Promise.allSettled([app.redeem('qa1',nonce,token),app.redeem('qa1',nonce,token)]);
  assert.equal(settled.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(settled.filter(r=>r.status==='rejected').length,1);
  await assert.rejects(app.redeem('qa1',nonce,token),/INVALID_INVITATION/);
});
test('active accounts bind to authenticated Google subject and reject same-email different subject',async()=>{
  const {app,qa1}=await setup(); const {token}=await app.invite('admin',nonce,qa1.id);
  await app.redeem('qa1',nonce,token);
  assert.equal((await app.session('qa1',nonce)).id,qa1.id);
  await assert.rejects(app.session('different-subject',nonce),/FORBIDDEN/);
});
test('associate records are owner-scoped and supplier fields excluded',async()=>{
  const {app,qa1,qa2}=await setup();
  for (const [cred,user] of [['qa1',qa1],['qa2',qa2]]) {const {token}=await app.invite('admin',nonce,user.id); await app.redeem(cred,nonce,token);}
  const sensitive={id:'TEST-1',ownerId:qa1.id,customerName:'Fictional Customer',status:'open',supplierSku:'PRIVATE',supplierCost:99,margin:10,reserveBalance:20};
  assert.deepEqual(await app.ownRecord('qa1',nonce,sensitive),{id:'TEST-1',ownerId:qa1.id,customerName:'Fictional Customer',status:'open'});
  await assert.rejects(app.ownRecord('qa2',nonce,sensitive),/NOT_FOUND/);
  assert.equal((await app.ownRecord('admin',nonce,sensitive)).supplierCost,99);
});
test('revocation and suspension deny future sessions; last administrator protected',async()=>{
  const {app,admin,qa1,qa2}=await setup();
  for (const [cred,user] of [['qa1',qa1],['qa2',qa2]]) {const {token}=await app.invite('admin',nonce,user.id); await app.redeem(cred,nonce,token);}
  await assert.rejects(app.setStatus('admin',nonce,admin.id,'revoked'),/LAST_ADMIN/);
  await app.setStatus('admin',nonce,qa1.id,'suspended');
  await app.setStatus('admin',nonce,qa2.id,'revoked');
  await assert.rejects(app.session('qa1',nonce),/FORBIDDEN/);
  await assert.rejects(app.session('qa2',nonce),/FORBIDDEN/);
});
test('revoking unactivated account invalidates invitation; audit excludes tokens and is admin-only',async()=>{
  const {app,qa1,qa2}=await setup();
  const {token}=await app.invite('admin',nonce,qa1.id);
  const second=await app.invite('admin',nonce,qa2.id); await app.redeem('qa2',nonce,second.token);
  await app.setStatus('admin',nonce,qa1.id,'revoked');
  await assert.rejects(app.redeem('qa1',nonce,token),/INVALID_INVITATION/);
  await assert.rejects(app.audit('qa2',nonce),/FORBIDDEN/);
  const entries=await app.audit('admin',nonce);
  assert(entries.some(e=>e.action==='user-revoked' && e.targetId===qa1.id));
  assert(!JSON.stringify(entries).includes(token));
  assert(!JSON.stringify(entries).includes(second.token));
});
