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
  let now=Date.now(),failDelivery=false,senderEnabled=true;
  const mail:{to:string;text:string;subject:string}[]=[];
  const latestToken=()=>mail.at(-1)!.text.match(/#token=([A-Za-z0-9_-]{43})$/)![1];
  const identify=async(token:string)=>identities[token as keyof typeof identities];
  async function start(){
    service=createPersistentAuth({path,verifyIdentity:identify,clock:()=>now});
    operations=createCustomerApi({auth:service,path,clock:()=>now,...(senderEnabled?{sendConfirmation:async(message:{to:string;text:string;subject:string})=>{if(failDelivery)throw Error('fixture provider failure');mail.push(message);}}:{})});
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
  let admin=await login('admin',root.invitation.token);
  let one=await associate(admin.cookie,'one'),two=await associate(admin.cookie,'two');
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
  const route=prefix+'/amend',review=prefix+'/confirm/review',decide=prefix+'/confirm/decision';
  const lookup=async(cookie=admin.cookie,code=c.code)=>(await call(prefix+'/search',{query:code},cookie)).body.customers[0];
  await t.test('shared amendments stage validated changes and confirm only through the original email',async()=>{
    const change={id:c.id,version:1,changes:{name:'Fixture Customer Revised',email:'updated@example.test',deliveryAddress:'Updated fixture site'}};
    assert.equal((await call(route,change)).status,401);
    assert.equal((await call(route,change,'ddd_dev_session='+'z'.repeat(43))).status,401);
    assert.equal((await call(route,change,two.cookie,{Origin:'https://untrusted.example'})).status,403);
    assert.equal((await call(route,{...change,id:'nonexistent-fixture'},two.cookie)).status,404);
    assert.equal((await call(route,{...change,version:0},two.cookie)).status,400);
    for(const changes of [
      {ownerId:two.actor.id},{id:'another-id'},{code:'DDD-C-CHANGED'},{tenantId:'other'},
      {commission:100},{confirmationStatus:'confirmed'},{email:'not-an-email'},
      {name:' '},{email:'',phone:''},{province:'Invalid province'},{notes:'private'},{status:'Inactive'},{followUpDate:'2027-01-05'}
    ])assert.equal((await call(route,{...change,changes},two.cookie)).status,400);
    assert.equal((await call(route,{...change,actorId:one.actor.id},two.cookie)).status,400);
    const db=new DatabaseSync(path);
    try{
      db.exec("CREATE TRIGGER fixture_fail_request BEFORE INSERT ON ops_customer_audit WHEN NEW.action='customer-amendment-requested' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
      assert.equal((await call(route,change,two.cookie)).status,500);
      assert.equal(db.prepare('SELECT * FROM ops_customer_amendments').all().length,0);
      assert.equal(mail.length,0);
      db.exec('DROP TRIGGER fixture_fail_request');
      const amended=await call(route,change,two.cookie);
      assert.equal(amended.status,202);
      assert.equal(amended.body.confirmationStatus,'pending');
      assert.equal(amended.body.customer.amendment.deliveryStatus,'sent');
      assert.equal(amended.body.customer.email,sample.email);
      assert.equal(amended.body.customer.version,1);
      assert.equal('ownerId' in amended.body.customer,false);
      assert.equal(mail.length,1);
      assert.equal(mail[0].to,sample.email);
      const token=latestToken();
      assert(!JSON.stringify(amended.body).includes(token));
      assert.equal((await call(route,change,one.cookie)).body.error,'AMENDMENT_PENDING');
      assert.equal((await call(route+'/pending',{},two.cookie)).status,403);
      const queue=await call(route+'/pending',{},admin.cookie);
      assert.equal(queue.status,200);assert.equal(queue.body.customers[0].code,c.code);
      assert.equal(queue.body.customers[0].amendment.confirmationStatus,'pending');
      assert(!JSON.stringify(queue.body).includes(sample.email));
      assert.equal((await call(route+'/retry',{id:amended.body.amendmentId},two.cookie)).status,403);
      assert.equal((await call(route+'/cancel',{id:amended.body.amendmentId},two.cookie)).status,403);
      assert.equal((await call(review,{token:'z'.repeat(43)})).status,404);
      assert.equal((await call(review,{token},'',{Origin:'https://untrusted.example'})).status,403);
      const expectedPreview=await call(review,{token});
      assert.equal(expectedPreview.status,200);
      assert.equal(expectedPreview.body.customerCode,c.code);
      assert.deepEqual(expectedPreview.body.changes.map((v:any)=>v.field),['name','email','deliveryAddress']);
      assert(!JSON.stringify(expectedPreview.body).includes(sample.notes));
      assert.equal((await call(review,{token})).status,200); // read does not redeem
      const stored=db.prepare('SELECT * FROM ops_customer_amendments').get() as any;
      assert.equal(stored.id,amended.body.amendmentId);
      assert.equal(stored.actor_id,two.actor.id);
      assert.equal(stored.version,2);
      assert.equal(stored.confirmation_status,'pending');
      assert.equal(JSON.parse(stored.before_json).email,sample.email);
      assert.equal(JSON.parse(stored.after_json).email,change.changes.email);
      assert.equal(stored.token_digest.length,64);
      assert(!JSON.stringify(stored).includes(token));
      db.exec("CREATE TRIGGER fixture_fail_decision BEFORE INSERT ON ops_customer_audit WHEN NEW.action='customer-amendment-approved' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
      assert.equal((await call(decide,{token,decision:'approve'})).status,500);
      assert.equal((await lookup()).email,sample.email);
      assert.equal((await call(review,{token})).status,200);
      db.exec('DROP TRIGGER fixture_fail_decision');
      const results=await Promise.all([call(decide,{token,decision:'approve'}),call(decide,{token,decision:'approve'})]);
      assert.deepEqual(results.map(r=>r.status).sort(),[200,404]);
      assert.equal((await call(review,{token})).status,404);
      const updated=await lookup();
      for(const key of ['id','code','createdAt'] as const)assert.equal(updated[key],c[key]);
      assert.equal(updated.ownerId,one.actor.id);
      assert.equal(updated.name,change.changes.name);
      assert.equal(updated.email,change.changes.email);
      assert.equal(updated.deliveryAddress,change.changes.deliveryAddress);
      assert.equal(updated.notes,sample.notes);
      assert.equal(updated.phone,sample.phone);
      assert.equal(updated.version,2);
      assert.equal(updated.amendment.confirmationStatus,'approved');
      assert.equal((await call(route+'/pending',{},admin.cookie)).body.customers.length,0);
      assert.equal((await call(prefix+'/search',{query:sample.email},one.cookie)).body.customers.length,0);
      assert.equal((await call(prefix+'/search',{query:change.changes.email},one.cookie)).body.customers[0].id,c.id);
      assert.equal((await call(route,change,one.cookie)).body.error,'STALE_CUSTOMER_VERSION');
      const noop=await call(route,{id:c.id,version:2,changes:{name:updated.name}},two.cookie);
      assert.equal(noop.status,200);assert.equal('amendmentId' in noop.body,false);
      const log=await call(prefix+'/audit',{},admin.cookie);
      assert.deepEqual(log.body.entries.map((e:any)=>e.action),['customer-created','customer-amendment-requested','customer-confirmation-sent','customer-amendment-approved']);
      const external=log.body.entries.at(-1);
      assert.equal(external.actorKind,'customer-email');assert.equal(external.actorId,null);assert.equal(external.requestActorId,two.actor.id);
      assert(!JSON.stringify(log.body).includes(token));
      assert.equal((await call(prefix+'/audit',{},two.cookie)).status,403);
    }finally{db.close();}
  });
  await t.test('failed delivery, replacement, expiry, rejection and cancellation preserve established data',async()=>{
    failDelivery=true;
    const request={id:c.id,version:2,changes:{phone:'0111111111'}};
    let r=await call(route,request,two.cookie);
    assert.equal(r.status,202);assert.equal(r.body.customer.amendment.deliveryStatus,'failed');
    assert.equal((await lookup()).phone,sample.phone);
    const id=r.body.amendmentId;
    failDelivery=false;
    r=await call(route+'/retry',{id},admin.cookie);assert.equal(r.body.customer.amendment.deliveryStatus,'sent');
    const old=latestToken();assert.equal(mail.at(-1)!.to,'updated@example.test');
    assert.equal((await call(route+'/retry',{id},admin.cookie)).status,200);
    const replacement=latestToken();assert.notEqual(old,replacement);
    assert.equal((await call(review,{token:old})).status,404);
    now+=48*60*60*1000+1;
    assert.equal((await call(review,{token:replacement})).status,404);
    admin=await login('admin');one=await login('one');two=await login('two');
    assert.equal((await lookup()).amendment.deliveryStatus,'expired');
    assert.equal((await call(route+'/retry',{id},admin.cookie)).status,200);
    const current=latestToken();
    assert.equal((await call(decide,{token:current,decision:'reject'})).body.confirmationStatus,'rejected');
    assert.equal((await lookup()).phone,sample.phone);assert.equal((await lookup()).version,2);
    assert.equal((await call(decide,{token:current,decision:'approve'})).status,404);
    const pending=await call(route,request,one.cookie);assert.equal(pending.status,202);
    const cancelledToken=latestToken();
    assert.equal((await call(route+'/cancel',{id:pending.body.amendmentId},admin.cookie)).body.customer.amendment.confirmationStatus,'cancelled');
    assert.equal((await call(review,{token:cancelledToken})).status,404);
    assert.equal((await lookup()).version,2);
  });
  await t.test('no existing email and disabled sender remain actionable only through Head Office',async()=>{
    const phone=(await call(prefix,{...sample,email:'',name:'Fixture phone only'},one.cookie)).body.customer;
    const before=mail.length;
    const pending=await call(route,{id:phone.id,version:1,changes:{email:'new@example.test'}},two.cookie);
    assert.equal(pending.status,202);assert.equal(pending.body.customer.amendment.deliveryStatus,'manual-review');
    assert.equal((await call(route+'/retry',{id:pending.body.amendmentId},admin.cookie)).body.error,'MANUAL_REVIEW_REQUIRED');
    assert.equal(mail.length,before);
    assert.equal((await lookup(admin.cookie,phone.code)).email,'');
    assert.equal((await call(route+'/cancel',{id:pending.body.amendmentId},admin.cookie)).status,200);
    await stop();senderEnabled=false;await start();
    const queued=await call(route,{id:c.id,version:2,changes:{phone:'0112222222'}},one.cookie);
    assert.equal(queued.status,202);assert.equal(queued.body.customer.amendment.deliveryStatus,'queued');
    assert.equal(mail.length,before);
    assert.equal((await call(route+'/retry',{id:queued.body.amendmentId},admin.cookie)).status,503);
    await stop();senderEnabled=true;await start();
    assert.equal((await lookup()).amendment.deliveryStatus,'queued');
    assert.equal((await call(route+'/retry',{id:queued.body.amendmentId},admin.cookie)).status,200);
    assert.equal((await call(route+'/cancel',{id:queued.body.amendmentId},admin.cookie)).status,200);
    assert.equal((await lookup()).email,'updated@example.test');
  });
  await t.test('legacy pending amendments are held for review and cannot be mailed or overwritten',async()=>{
    const legacy=(await call(prefix,{...sample,name:'Fixture legacy'},one.cookie)).body.customer;
    const id='1d2e3f4a-55aa-4efa-8a52-0123456789ab';
    const db=new DatabaseSync(path);
    try{
      const tenant=(db.prepare('SELECT tenant_id FROM ops_customers WHERE id=?').get(legacy.id) as any).tenant_id;
      const snapshot=JSON.stringify({...sample,name:'Fixture legacy'});
      db.prepare('INSERT INTO ops_customer_amendments(id,tenant_id,customer_id,actor_id,at,version,before_json,after_json) VALUES(?,?,?,?,?,?,?,?)').run(id,tenant,legacy.id,one.actor.id,new Date(now).toISOString(),1,snapshot,snapshot);
    }finally{db.close();}
    const before=mail.length;
    assert.equal((await lookup(admin.cookie,legacy.code)).amendment.deliveryStatus,'legacy-review');
    assert.equal((await call(route,{id:legacy.id,version:1,changes:{phone:'0110000000'}},one.cookie)).body.error,'AMENDMENT_PENDING');
    assert.equal((await call(route+'/retry',{id},admin.cookie)).status,409);
    assert.equal((await call(route+'/cancel',{id},admin.cookie)).status,409);
    assert.equal(mail.length,before);
    assert.equal((await lookup(admin.cookie,legacy.code)).version,1);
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

