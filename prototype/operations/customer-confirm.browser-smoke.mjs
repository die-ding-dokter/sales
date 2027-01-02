// Isolated synthetic browser test: no Google or email network calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createPersistentAuth } from '../invitation-auth/persistent-auth.mjs';
import { createDevAuthServer } from '../invitation-auth/dev-auth-http.mjs';
import { createCustomerApi } from './customer-api.ts';

const origin='http://localhost:5173', prefix='/api/operations/customers';
const identities={
  admin:{email:'admin.fixture@gmail.com',subject:'fixture-admin',emailVerified:true},
  associate:{email:'associate.fixture@gmail.com',subject:'fixture-associate',emailVerified:true}
};
test('browser: shared amendment form, original-address email, customer approval and retained attribution',{timeout:60000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ddd-confirm-ui-')),path=join(dir,'fixture.sqlite'),outbox=[];
  const service=createPersistentAuth({path,verifyIdentity:async token=>identities[token]});
  const root=service.bootstrap({email:identities.admin.email,name:'Fixture Head Office'});
  const operations=createCustomerApi({auth:service,path,sendConfirmation:async message=>{outbox.push(message)}});
  const server=createDevAuthServer({service,operations,clientId:'fixture.apps.googleusercontent.com',origin});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(5173,'127.0.0.1',resolve);});
  const browser=await chromium.launch({headless:true,...(process.env.DDD_TEST_CHROMIUM?{executablePath:process.env.DDD_TEST_CHROMIUM,args:['--no-sandbox','--disable-dev-shm-usage']}:{})});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));operations.close();service.close();rmSync(dir,{recursive:true,force:true});});
  async function context(){
    const ctx=await browser.newContext();
    await ctx.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
    return ctx;
  }
  async function api(ctx,path,data){
    const res=await ctx.request.post(origin+path,{data,headers:{Origin:origin}});
    assert.ok(res.ok(),path+' rejected: '+res.status());return res.json();
  }
  async function login(ctx,credential,invitation){
    const {nonce}=await api(ctx,'/api/auth/challenge',{});
    return api(ctx,'/api/auth/login',{credential,nonce,invitation});
  }
  const admin=await context(), associate=await context(), customer=await context();
  const rootActor=(await login(admin,'admin',root.invitation.token)).actor;
  const {user}=await api(admin,'/api/admin/register',{name:'Fixture Associate',email:identities.associate.email,role:'associate',territories:['QA']});
  const {invitation}=await api(admin,'/api/admin/invite',{userId:user.id});
  await login(associate,'associate',invitation.token);
  const {customer:created}=await api(admin,prefix,{name:'Fixture Customer',email:'customer@example.test',phone:'0123456789',kind:'Individual',customerType:'Private',notes:'Internal fixture note'});
  const p=await associate.newPage();
  await p.goto(origin);await p.locator('#customers').waitFor();
  assert.match(await p.locator('#customer-scope').textContent(),/all authorised/);
  await p.locator('#customer-query').fill(created.code);
  await p.getByRole('button',{name:'Search',exact:true}).click();
  await p.locator('.customer-result').click();
  await p.getByRole('button',{name:'Amend details'}).click();
  assert.equal(await p.locator('#customer-internal-fields').isVisible(),false);
  assert.equal(await p.locator('#customer-form-code').textContent(),created.code);
  assert.equal(await p.locator('#customer-email').inputValue(),'customer@example.test');
  await p.locator('#customer-email').fill('revised@example.test');
  await p.locator('#customer-delivery').fill('Fixture new address');
  if(process.env.DDD_FORM_SCREENSHOT)await p.screenshot({path:process.env.DDD_FORM_SCREENSHOT,fullPage:true});
  await p.getByRole('button',{name:'Request customer confirmation'}).click();
  await p.getByText('Amendment recorded.',{exact:false}).waitFor();
  assert.match(await p.locator('#selected-confirmation').textContent(),/email sent/);
  assert.match(await p.locator('#selected-contact').textContent(),/customer@example.test/);
  assert.equal(await p.locator('#customer-edit').isVisible(),false);
  assert.equal(await p.locator('#customer-resend').isVisible(),false);
  assert.equal(outbox.length,1);assert.equal(outbox[0].to,'customer@example.test');
  const ap=await admin.newPage();await ap.goto(origin);await ap.locator('#customer-pending-panel').waitFor();
  await ap.getByRole('button',{name:'Refresh pending requests'}).click();
  await ap.locator('#customer-pending-results button').waitFor();
  assert.match(await ap.locator('#customer-pending-results').textContent(),new RegExp(created.code));
  await ap.locator('#customer-pending-results button').click();
  await ap.locator('#customer-results .customer-result').click();
  assert.equal(await ap.locator('#customer-resend').isVisible(),true);
  assert.equal(await ap.locator('#customer-cancel-amendment').isVisible(),true);
  const link=outbox[0].text.match(/http:\/\/localhost:5173\/confirm#token=[A-Za-z0-9_-]{43}$/)[0];
  const cp=await customer.newPage();
  await cp.goto(link);
  await cp.getByRole('button',{name:'Approve changes'}).waitFor();
  assert(!cp.url().includes('#token='));
  assert.equal(await cp.evaluate(()=>localStorage.length+sessionStorage.length),0);
  assert.match(await cp.locator('#confirmation-changes').textContent(),/revised@example.test/);
  assert(!((await cp.locator('body').textContent()).includes('Internal fixture note')));
  if(process.env.DDD_CONFIRM_SCREENSHOT)await cp.screenshot({path:process.env.DDD_CONFIRM_SCREENSHOT,fullPage:true});
  cp.once('dialog',dialog=>dialog.accept());
  await cp.getByRole('button',{name:'Approve changes'}).click();
  await cp.getByText('Thank you. Your changes were approved and saved.',{exact:true}).waitFor();
  await cp.goto(link);
  await cp.getByText('This confirmation link is unavailable, expired or already used.',{exact:false}).waitFor();
  await p.getByRole('button',{name:'Search',exact:true}).click();
  await p.locator('.customer-result').click();
  assert.match(await p.locator('#selected-confirmation').textContent(),/approved/);
  assert.match(await p.locator('#selected-contact').textContent(),/revised@example.test/);
  await ap.getByRole('button',{name:'Refresh pending requests'}).click();
  await ap.getByText('No pending requests.',{exact:true}).waitFor();
  const {customers}=await api(admin,prefix+'/search',{query:created.code});
  assert.equal(customers[0].id,created.id);
  assert.equal(customers[0].ownerId,rootActor.id);
  assert.equal(customers[0].version,2);
  assert.equal(customers[0].notes,'Internal fixture note');
  await p.getByRole('button',{name:'Sign out'}).click();
  await p.getByText('Signed out.',{exact:true}).waitFor();
  assert.equal(await p.locator('#customer-selected').isVisible(),false);
});
