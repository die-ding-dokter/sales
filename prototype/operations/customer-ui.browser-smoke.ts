// Browser smoke test with real persisted sessions and synthetic customers.
// Run: DDD_TEST_CHROMIUM=/path/to/chromium node --import tsx --test prototype/operations/customer-ui.browser-smoke.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { createPersistentAuth } from '../invitation-auth/persistent-auth.mjs';
import { createDevAuthServer } from '../invitation-auth/dev-auth-http.mjs';
import { createCustomerApi } from './customer-api.js';

test('customer browser: search-first registration, selection, shared access, session loss and sign-out',{timeout:60000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ddd-customer-ui-')),path=join(dir,'fixture.sqlite');
  const identities={
    admin:{email:'admin.fixture@gmail.com',subject:'fixture-admin',emailVerified:true},
    one:{email:'one.fixture@gmail.com',subject:'fixture-one',emailVerified:true},
    two:{email:'two.fixture@gmail.com',subject:'fixture-two',emailVerified:true}
  };
  const service=createPersistentAuth({path,verifyIdentity:async key=>identities[key as keyof typeof identities]});
  const operations=createCustomerApi({auth:service,path});
  const origin='http://localhost:5173';
  const server=createDevAuthServer({origin,service,clientId:'fixture.apps.googleusercontent.com',operations});
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(5173,'127.0.0.1',resolve);});
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));operations.close();service.close();rmSync(dir,{recursive:true,force:true});});
  const browser=await chromium.launch({headless:true,...(process.env.DDD_TEST_CHROMIUM?{executablePath:process.env.DDD_TEST_CHROMIUM}:{})});
  t.after(()=>browser.close());
  async function activate(key:string,invitation:string){
    const binding=randomBytes(32).toString('base64url'),{nonce}=service.prepareLogin(binding);
    return service.login({credential:key,nonce,binding,invitation});
  }
  const root=service.bootstrap({email:identities.admin.email,name:'Fixture Head Office'});
  const admin=await activate('admin',root.invitation.token);
  async function addAssociate(key:'one'|'two'){
    const user=service.register(admin.token,{name:key,email:identities[key].email,role:'associate',territories:['Fixture']});
    return activate(key,service.invite(admin.token,user.id).token);
  }
  const one=await addAssociate('one'),two=await addAssociate('two');
  async function open(token?:string){
    const context=await browser.newContext();
    if(token)await context.addCookies([{name:'ddd_dev_session',value:token,url:origin,httpOnly:true,sameSite:'Strict'}]);
    const page=await context.newPage();await page.goto(origin);
    await page.locator(token?'#customers':'#login').waitFor();
    return {context,page};
  }
  async function search(page:any,q:string){
    await page.locator('#customer-query').fill(q);
    await page.locator('#customer-search button').click();
    await page.waitForFunction(()=>document.getElementById('customer-search-message')?.textContent!=='Searching…');
  }
  const anonymous=await open();
  assert.equal(await anonymous.page.locator('#customers').isVisible(),false);
  const first=await open(one.token),second=await open(two.token),head=await open(admin.token);
  assert.equal(await first.page.locator('#admin').isVisible(),false);
  assert.equal(await first.page.locator('#customer-new').isVisible(),false);
  await search(first.page,'Fixture Customer');
  await first.page.getByText('No matching customer in your accessible records.').waitFor();
  await first.page.locator('#customer-new').click();
  await first.page.locator('#customer-name').fill('Fixture Customer <script>');
  await first.page.locator('#customer-create button[type=submit]').click();
  await first.page.getByText('Enter a name and at least one contact method.').waitFor();
  await first.page.locator('#customer-email').fill('fixture@example.test');
  await first.page.locator('#customer-create button[type=submit]').click();
  await first.page.locator('#customer-selected').waitFor();
  const code=await first.page.locator('#selected-code').innerText();
  assert.match(code,/^DDD-C-[0-9A-F]{16}$/);
  assert.equal(await first.page.locator('#selected-name').innerText(),'Fixture Customer <script>');
  assert.equal(await first.page.locator('#customer-selected script').count(),0);
  await search(second.page,code);
  await second.page.locator('.customer-result').click();
  assert.equal(await second.page.locator('#selected-code').innerText(),code);
  await search(head.page,code);
  await head.page.locator('.customer-result').click();
  assert.equal(await head.page.locator('#selected-code').innerText(),code);
  await first.page.reload();await first.page.locator('#customers').waitFor();
  await search(first.page,code);await first.page.locator('.customer-result').click();
  assert.equal(await first.page.locator('#selected-code').innerText(),code);
  if(process.env.DDD_TEST_SCREENSHOT)await first.page.screenshot({path:process.env.DDD_TEST_SCREENSHOT,fullPage:true});
  service.setStatus(admin.token,one.actor.id,'suspended');
  await search(first.page,code);
  await first.page.locator('#login').waitFor();
  assert.equal(await first.page.locator('#customers').isVisible(),false);
  assert.equal(await first.page.locator('#selected-code').textContent(),'');
  assert.equal(await first.page.locator('#customer-query').inputValue(),'');
  await head.page.locator('#logout').click();await head.page.locator('#login').waitFor();
  assert.equal(await head.page.locator('#customer-results').textContent(),'');
  assert.equal(await head.page.locator('#selected-name').textContent(),'');
});
