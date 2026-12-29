import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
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
  let now=Date.now();
  const identify=async(token:string)=>identities[token as keyof typeof identities];
  async function start(){
    service=createPersistentAuth({path,verifyIdentity:identify,clock:()=>now});
    operations=createCustomerApi({auth:service,path,clock:()=>now});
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
  await t.test('shared amendments retain attribution, validate changes and atomically record pending confirmation',async()=>{
    const route=prefix+'/amend';
    const change={id:c.id,version:1,changes:{name:'Fixture Customer Revised',email:'updated@example.test',notes:'Updated fixture notes'}};
    assert.equal((await call(route,change)).status,401);
    assert.equal((await call(route,change,'ddd_dev_session='+'z'.repeat(43))).status,401);
    assert.equal((await call(route,change,two.cookie,{Origin:'https://untrusted.example'})).status,403);
    assert.equal((await call(route,{...change,id:'nonexistent-fixture'},two.cookie)).status,404);
    assert.equal((await call(route,{...change,version:0},two.cookie)).status,400);
    for(const changes of [
      {ownerId:two.actor.id},{id:'another-id'},{code:'DDD-C-CHANGED'},{tenantId:'other'},
      {commission:100},{confirmationStatus:'confirmed'},{email:'not-an-email'},
      {name:' '},{email:'',phone:''},{province:'Invalid province'}
    ]) assert.equal((await call(route,{...change,changes},two.cookie)).status,400);
    assert.equal((await call(route,{...change,actorId:one.actor.id},two.cookie)).status,400);
    const amended=await call(route,change,two.cookie);
    assert.equal(amended.status,200);
    assert.equal(amended.body.confirmationStatus,'pending');
    assert.match(amended.body.amendmentId,/^[0-9a-f-]{36}$/);
    const updated=amended.body.customer;
    assert.equal(updated.id,c.id);
    assert.equal(updated.code,c.code);
    assert.equal(updated.createdAt,c.createdAt);
    assert.equal(updated.version,2);
    assert.equal(updated.name,change.changes.name);
    assert.equal(updated.email,change.changes.email);
    assert.equal(updated.notes,change.changes.notes);
    assert.equal(updated.phone,c.phone);
    assert.equal(updated.deliveryAddress,c.deliveryAddress);
    assert.equal('ownerId' in updated,false);
    const byNewEmail=await call(prefix+'/search',{query:change.changes.email},one.cookie);
    assert.equal(byNewEmail.body.customers[0].id,c.id);
    assert.equal((await call(prefix+'/search',{query:sample.email},one.cookie)).body.customers.length,0);
    const headOffice=await call(prefix+'/search',{query:c.code},admin.cookie);
    assert.equal(headOffice.body.customers[0].ownerId,one.actor.id);
    const stale=await call(route,change,one.cookie);
    assert.equal(stale.status,409);
    assert.equal(stale.body.error,'STALE_CUSTOMER_VERSION');
    const noop=await call(route,{id:c.id,version:2,changes:{notes:change.changes.notes}},two.cookie);
    assert.equal(noop.status,200);
    assert.equal(noop.body.customer.version,2);
    assert.equal('amendmentId' in noop.body,false);
    assert.equal((await call(prefix+'/audit',{},two.cookie)).status,403);
    const log=await call(prefix+'/audit',{},admin.cookie);
    assert.equal(log.body.entries.length,2);
    assert.equal(log.body.entries[1].action,'customer-amended');
    assert.equal(log.body.entries[1].actorId,two.actor.id);
    assert.equal(log.body.entries[1].customerId,c.id);
    const db=new DatabaseSync(path);
    try{
      const stored=db.prepare('SELECT * FROM ops_customer_amendments').all() as any[];
      assert.equal(stored.length,1);
      assert.equal(stored[0].id,amended.body.amendmentId);
      assert.equal(stored[0].customer_id,c.id);
      assert.equal(stored[0].actor_id,two.actor.id);
      assert.equal(stored[0].version,2);
      assert.equal(stored[0].confirmation_status,'pending');
      assert.equal(stored[0].at,log.body.entries[1].at);
      assert.equal(JSON.parse(stored[0].before_json).email,sample.email);
      assert.equal(JSON.parse(stored[0].after_json).email,change.changes.email);
      assert.equal(JSON.parse(stored[0].before_json).notes,sample.notes);
      assert.equal(JSON.parse(stored[0].after_json).notes,change.changes.notes);
      // A failed audit insert must roll back both the amendment and record update.
      db.exec("CREATE TRIGGER fixture_fail_audit BEFORE INSERT ON ops_customer_audit WHEN NEW.action='customer-amended' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
      const failed=await call(route,{id:c.id,version:2,changes:{name:'Must roll back'}},two.cookie);
      assert.equal(failed.status,500);
      const unchanged=await call(prefix+'/search',{query:c.code},admin.cookie);
      assert.equal(unchanged.body.customers[0].version,2);
      assert.equal(unchanged.body.customers[0].name,updated.name);
      assert.equal(db.prepare('SELECT * FROM ops_customer_amendments').all().length,1);
      assert.equal((await call(prefix+'/audit',{},admin.cookie)).body.entries.length,2);
      db.exec('DROP TRIGGER fixture_fail_audit');
    }finally{db.close();}
  });
  // Both the real session and customer record survive a process restart.
  await stop();await start();
  const restarted=await call(prefix+'/search',{query:c.code},one.cookie);
  assert.equal(restarted.status,200);
  assert.equal(restarted.body.customers[0].id,c.id);
  assert.equal(restarted.body.customers[0].version,2);
  assert.equal(restarted.body.customers[0].email,'updated@example.test');
  assert.equal((await call('/api/admin/status',{userId:one.actor.id,status:'suspended'},admin.cookie)).status,200);
  assert.equal((await call(prefix+'/search',{query:c.code},one.cookie)).status,401);
  assert.equal((await call(prefix,sample,one.cookie)).status,401);
  assert.equal((await call(prefix+'/amend',{id:c.id,version:2,changes:{name:'Denied'}},one.cookie)).status,401);
  assert.equal((await call(prefix+'/search',{query:c.code},admin.cookie)).body.customers[0].id,c.id);
  assert.equal((await call('/api/auth/logout',{},two.cookie)).status,200);
  assert.equal((await call(prefix+'/search',{query:c.code},two.cookie)).status,401);
  assert.equal((await call(prefix+'/amend',{id:c.id,version:2,changes:{name:'Denied'}},two.cookie)).status,401);
  now+=2*60*60*1000+1;
  assert.equal((await call(prefix+'/amend',{id:c.id,version:2,changes:{name:'Expired'}},admin.cookie)).status,401);
});

