import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPersistentAuth } from '../prototype/invitation-auth/persistent-auth.mjs';
import { createDevAuthServer } from '../prototype/invitation-auth/dev-auth-http.mjs';
import { createCustomerApi } from '../prototype/operations/customer-api.js';

const origin='http://localhost:5173', prefix='/api/operations/customers';
const identities={
  admin:{email:'admin.fixture@gmail.com',subject:'fixture-admin',emailVerified:true},
  one:{email:'assoc1.fixture@gmail.com',subject:'fixture-one',emailVerified:true},
  two:{email:'assoc2.fixture@gmail.com',subject:'fixture-two',emailVerified:true}
};
const sample={name:'Fixture Customer',email:'customer@example.test',phone:'0123456789',kind:'Individual',customerType:'Private',contactPerson:'Fixture Contact',province:'Gauteng',deliveryAddress:'Fixture site',billingAddress:'Fixture billing',status:'Lead',followUpDate:'2027-01-04',notes:'Fixture notes'};
type Reply={status:number; body:any; cookies:string[]; headers:import('node:http').IncomingHttpHeaders};

test('real invitation sessions protect persistent customer HTTP routes and audit',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ddd-customer-pilot-')),path=join(dir,'pilot.sqlite');
  let service:any, operations:any, server:any;
  const identify=async(token:string)=>identities[token as keyof typeof identities];
  async function start(){
    service=createPersistentAuth({path,verifyIdentity:identify});
    operations=createCustomerApi({auth:service,path});
    server=createDevAuthServer({service,clientId:'fixture.apps.googleusercontent.com',origin,operations});
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  }
  async function stop(){
    if(server){await new Promise<void>(resolve=>server.close(resolve));server=undefined;}
    operations?.close();operations=undefined;service?.close();service=undefined;
  }
  t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true});});
  function call(pathname:string,payload:unknown,cookie='',headers:Record<string,string>={}):Promise<Reply>{
    const data=JSON.stringify(payload);
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:server.address().port,path:pathname,method:'POST',
        headers:{Host:'localhost:5173',Origin:origin,Cookie:cookie,'Content-Type':'application/json',
          'Content-Length':Buffer.byteLength(data),...headers}},res=>{
        const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({
          status:res.statusCode!,body:JSON.parse(Buffer.concat(chunks).toString('utf8')),
          cookies:res.headers['set-cookie']??[],headers:res.headers}));
      });req.on('error',reject);req.end(data);
    });
  }
  async function login(credential:string, invitation?:string){
    const ch=await call('/api/auth/challenge',{});
    assert.equal(ch.status,200);
    const r=await call('/api/auth/login',{credential,nonce:ch.body.nonce,invitation},ch.cookies[0].split(';')[0]);
    assert.equal(r.status,200);
    return {cookie:r.cookies[0].split(';')[0],actor:r.body.actor};
  }
  async function associate(admin:string,name:'one'|'two'){
    const r=await call('/api/admin/register',{name,email:identities[name].email,role:'associate',territories:['Test']},admin);
    assert.equal(r.status,201);
    const invite=await call('/api/admin/invite',{userId:r.body.user.id},admin);
    assert.equal(invite.status,200);
    return login(name,invite.body.invitation.token);
  }
  await start();
  const root=service.bootstrap({email:identities.admin.email,name:'Fixture Head Office'});
  const admin=await login('admin',root.invitation.token);
  const one=await associate(admin.cookie,'one'),two=await associate(admin.cookie,'two');
  // Anonymous/forged session, cross-origin and role/owner injection cannot create records.
  assert.equal((await call(prefix,sample)).status,401);
  assert.equal((await call(prefix,sample,'ddd_dev_session='+'z'.repeat(43))).status,401);
  assert.equal((await call(prefix,sample,one.cookie,{Origin:'https://untrusted.example'})).status,403);
  assert.equal((await call(prefix,sample,one.cookie,{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await call(prefix,{...sample,ownerId:two.actor.id},one.cookie)).status,400);
  assert.equal((await call(prefix,{...sample,role:'Admin'},one.cookie)).status,400);
  const created=await call(prefix,sample,one.cookie);
  assert.equal(created.status,201);
  assert.equal(created.headers['cache-control'],'no-store');
  const c=created.body.customer;
  assert.match(c.code,/^DDD-C-[0-9A-F]{16}$/);
  assert.equal(c.version,1);
  for(const field of ['customerType','contactPerson','province','deliveryAddress','billingAddress','status','followUpDate','notes'] as const) assert.equal(c[field],sample[field]);
  assert.equal('ownerId' in c,false);
  assert.equal('tenantId' in c,false);
  const own=await call(prefix+'/search',{query:c.code.toLowerCase()},one.cookie);
  assert.equal(own.status,200);
  assert.equal(own.body.customers[0].id,c.id);
  assert.equal((await call(prefix+'/search',{query:c.code},two.cookie)).body.customers[0].id,c.id);
  const shared=await call(prefix+'/search',{query:'Fixture Customer'},two.cookie);
  assert.equal(shared.body.customers[0].id,c.id);
  assert.equal('ownerId' in shared.body.customers[0],false);
  const ho=await call(prefix+'/search',{query:'Fixture Customer'},admin.cookie);
  assert.equal(ho.body.customers[0].ownerId,one.actor.id);
  assert.equal((await call(prefix+'/audit',{},one.cookie)).status,403);
  const audit=await call(prefix+'/audit',{},admin.cookie);
  assert.equal(audit.status,200);
  assert.equal(audit.body.entries.length,1);
  assert.equal(audit.body.entries[0].actorId,one.actor.id);
  assert.equal(audit.body.entries[0].customerId,c.id);
  assert.equal(audit.body.entries[0].action,'customer-created');
  assert.ok(audit.body.entries[0].at);
  assert.equal(JSON.stringify(audit.body).includes(sample.email),false);
  // Both the real session and customer record survive a process restart.
  await stop();await start();
  const restarted=await call(prefix+'/search',{query:c.code},one.cookie);
  assert.equal(restarted.status,200);
  assert.equal(restarted.body.customers[0].id,c.id);
  assert.equal((await call('/api/admin/status',{userId:one.actor.id,status:'suspended'},admin.cookie)).status,200);
  assert.equal((await call(prefix+'/search',{query:c.code},one.cookie)).status,401);
  assert.equal((await call(prefix,sample,one.cookie)).status,401);
  assert.equal((await call(prefix+'/search',{query:c.code},admin.cookie)).body.customers[0].id,c.id);
  assert.equal((await call('/api/auth/logout',{},two.cookie)).status,200);
  assert.equal((await call(prefix+'/search',{query:c.code},two.cookie)).status,401);
});

