import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createPersistentAuth } from './persistent-auth.mjs';
import { createDevAuthServer } from './dev-auth-http.mjs';
const origin='http://localhost:5173',clientId='synthetic.apps.googleusercontent.com';
const adminIdentity={email:'admin.fixture@gmail.com',subject:'admin-fixture',emailVerified:true},qaIdentity={email:'qa.fixture@gmail.com',subject:'qa-fixture',emailVerified:true};
async function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'ddd-http-')),service=createPersistentAuth({path:join(dir,'db.sqlite'),verifyIdentity:async token=>({admin:adminIdentity,qa:qaIdentity}[token])});
  const root=service.bootstrap({email:adminIdentity.email,name:'Fixture Admin'}),server=createDevAuthServer({service,clientId,origin});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();rmSync(dir,{recursive:true,force:true});});
  function call(path,{method='GET',payload,cookies='',from=origin,host='localhost:5173'}={}){
    return new Promise((resolve,reject)=>{
      const data=payload===undefined?undefined:JSON.stringify(payload);
      const req=request({hostname:'127.0.0.1',port,path,method,headers:{Host:host,Origin:from,Cookie:cookies,...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{})}},res=>{
        const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>resolve({status:res.statusCode,body:res.headers['content-type']?.startsWith('application/json')?JSON.parse(Buffer.concat(chunks)):Buffer.concat(chunks).toString('utf8'),cookies:res.headers['set-cookie']??[],headers:res.headers}));
      });req.on('error',reject);req.end(data);
    });
  }
  async function login(credential,invitation){
    const c=await call('/api/auth/challenge',{method:'POST',payload:{}}),binding=c.cookies[0].split(';')[0];
    assert.equal(c.status,200);assert.match(c.cookies[0],/HttpOnly; SameSite=Strict/);
    return call('/api/auth/login',{method:'POST',cookies:binding,payload:{credential,nonce:c.body.nonce,invitation}});
  }
  return {call,login,root};
}
test('protected HTTP routes reject anonymous requests, cross-origin writes and DNS-rebinding host',async t=>{
  const {call}=await setup(t);
  assert.equal((await call('/api/auth/session')).status,401);
  assert.equal((await call('/api/admin/users')).status,401);
  assert.equal((await call('/api/auth/challenge',{method:'POST',payload:{},from:'https://untrusted.example.test'})).status,403);
  assert.equal((await call('/api/auth/config',{host:'bad.example.test'})).status,403);
});
test('real HTTP login creates opaque HttpOnly cookie, never returns token in body; logout revokes',async t=>{
  const {call,login,root}=await setup(t),r=await login('admin',root.invitation.token);
  assert.equal(r.status,200);assert.equal(r.body.actor.role,'head-office');assert(!('token' in r.body));assert.equal(r.headers['cache-control'],'no-store');
  assert.match(r.cookies[0],/HttpOnly; SameSite=Strict/);
  const session=r.cookies[0].split(';')[0];
  assert.equal((await call('/api/auth/session',{cookies:session})).body.actor.role,'head-office');
  assert.equal((await call('/api/auth/logout',{method:'POST',payload:{},cookies:session})).status,200);
  assert.equal((await call('/api/auth/session',{cookies:session})).status,401);
});
test('head office registers, invites, associate redeems; admin routes denied to associate; suspension invalidates cookie',async t=>{
  const {call,login,root}=await setup(t),a=await login('admin',root.invitation.token),admin=a.cookies[0].split(';')[0];
  const r=await call('/api/admin/register',{method:'POST',cookies:admin,payload:{name:'QA',email:qaIdentity.email,role:'associate',territories:['QA']}});
  assert.equal(r.status,201);const id=r.body.user.id;
  const inv=await call('/api/admin/invite',{method:'POST',cookies:admin,payload:{userId:id}});
  const wrong=await login('admin',inv.body.invitation.token);assert.equal(wrong.status,403);
  const qa=await login('qa',inv.body.invitation.token);assert.equal(qa.status,200);const assoc=qa.cookies[0].split(';')[0];
  assert.equal((await call('/api/admin/users',{cookies:assoc})).status,403);
  assert.equal((await call('/api/admin/register',{method:'POST',cookies:assoc,payload:{name:'Escalation',email:'x.fixture@gmail.com',role:'head-office'}})).status,403);
  assert.equal((await call('/api/admin/status',{method:'POST',cookies:admin,payload:{userId:id,status:'suspended'}})).status,200);
  assert.equal((await call('/api/auth/session',{cookies:assoc})).status,401);
});
test('challenge cannot be redeemed without browser-binding cookie',async t=>{
  const {call,root}=await setup(t),c=await call('/api/auth/challenge',{method:'POST',payload:{}}),r=await call('/api/auth/login',{method:'POST',payload:{credential:'admin',nonce:c.body.nonce,invitation:root.invitation.token}});
  assert.equal(r.status,400);assert.equal(r.body.error,'INVALID_CHALLENGE');
});

test('loopback UI serves only explicit no-store assets with restrictive policy; no database or source exposure',async t=>{
  const {call}=await setup(t);
  for (const [path,kind] of [['/','text/html'],['/auth-ui.js','text/javascript'],['/auth-ui.css','text/css']]){
    const r=await call(path);
    assert.equal(r.status,200);
    assert.match(r.headers['content-type'],new RegExp('^'+kind));
    assert.equal(r.headers['cache-control'],'no-store');
    assert.match(r.headers['content-security-policy'],/frame-ancestors 'none'/);
    assert.match(r.headers['content-security-policy'],/script-src 'self' https:\/\/accounts.google.com\/gsi\/client/);
    assert.equal(r.headers['cross-origin-opener-policy'],'same-origin-allow-popups');
  }
  assert.equal((await call('/persistent-auth.mjs')).status,404);
  assert.equal((await call('/db.sqlite')).status,404);
  assert.equal((await call('/?invite=secret')).status,400);
  const html=(await call('/')).body;
  assert.match(html,/<script type="module" src="\/auth-ui.js"><\/script>/);
  assert.doesNotMatch(html,/https:\/\/accounts.google.com\/gsi\/client/);
  assert.match(html,/id="admin" hidden/);
  assert.match(html,/id="workspace" hidden/);
});

test("Codespace proxy requires the exact external context for rewritten origin", async t => {
  const host = "demo-5173.app.github.dev", origin = "https://" + host;
  const server = createDevAuthServer({origin, privateCodespace:true,
    env:{CODESPACES:"true", CODESPACE_NAME:"demo", GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:"app.github.dev"},
    clientId:"demo.apps.googleusercontent.com", service:{prepareLogin:()=>({nonce:"fixture"})}});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const status = overrides => new Promise((resolve,reject)=>{
    const headers = {host:"localhost:5173",origin:"https://localhost:5173",referer:origin+"/",
      "x-forwarded-host":host,"x-forwarded-proto":"https","sec-fetch-site":"same-origin","content-type":"application/json",...overrides};
    const req = request({host:"127.0.0.1",port:server.address().port,path:"/api/auth/challenge",method:"POST",headers},res=>{res.resume(); resolve(res.statusCode)});
    req.on("error",reject); req.end("{}");
  });
  assert.equal(await status({}),200);
  for (const change of [{referer:""},{referer:"https://other.invalid/"},{"sec-fetch-site":"cross-site"},{"x-forwarded-host":"other.invalid"},{"x-forwarded-proto":"http"},{origin:"null"}])
    assert.equal(await status(change),403);
});
