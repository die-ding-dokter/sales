// Synthetic browser integration only. No real Google calls, accounts or customer data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createPersistentAuth } from './persistent-auth.mjs';
import { createDevAuthServer } from './dev-auth-http.mjs';
const origin='http://localhost:5173';
const identities={
  admin:{email:'admin.fixture@gmail.com',subject:'admin-fixture',emailVerified:true},
  qa:{email:'qa.fixture@gmail.com',subject:'qa-fixture',emailVerified:true},
  wrong:{email:'wrong.fixture@gmail.com',subject:'wrong-fixture',emailVerified:true}
};
const mockGIS=`window.google={accounts:{id:{
 initialize(config){this.config=config},
 renderButton(element){const b=document.createElement('button');b.textContent='Synthetic Google sign-in';b.onclick=()=>this.config.callback({credential:window.fixtureIdentity+':'+this.config.nonce});element.append(b)}
}}};`;
test('browser: invitation lifecycle, mismatch and reuse denial, server roles, suspension, logout',{timeout:60000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ddd-ui-'));
  const service=createPersistentAuth({path:join(dir,'fixture.sqlite'),verifyIdentity:async(credential,nonce)=>{
    const [key,n]=credential.split(':');if(n!==nonce)throw Error('nonce mismatch');return identities[key];
  }});
  const root=service.bootstrap({email:identities.admin.email,name:'Fixture Admin'});
  const server=createDevAuthServer({origin,service,clientId:'synthetic.apps.googleusercontent.com'});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(5173,'127.0.0.1',resolve);});
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));service.close();rmSync(dir,{recursive:true,force:true});});
  const browser=await chromium.launch({headless:true,...(process.env.DDD_TEST_CHROMIUM?{executablePath:process.env.DDD_TEST_CHROMIUM}:{})});
  t.after(async()=>browser.close());
  async function pageFor(key){
    const context=await browser.newContext();
    await context.addInitScript(key=>{window.fixtureIdentity=key;},key);
    await context.route('https://accounts.google.com/gsi/client',route=>route.fulfill({contentType:'text/javascript',body:mockGIS}));
    await context.route('https://**/*',route=>route.request().url()==='https://accounts.google.com/gsi/client'?route.fallback():route.abort());
    const page=await context.newPage();return {context,page};
  }
  async function login(page,link){
    await page.goto(link);await page.locator('#begin-login').waitFor();
    assert(!page.url().includes('#invite='));
    await page.locator('#begin-login').click();
    await page.getByRole('button',{name:'Synthetic Google sign-in'}).click();
  }
  const admin=await pageFor('admin');
  await login(admin.page,origin+'/#invite='+root.invitation.token);
  await admin.page.getByRole('heading',{name:'Head Office',exact:true}).waitFor();
  assert.equal(await admin.page.evaluate(()=>!!window.google),false,'GIS unloaded after login');
  if(process.env.DDD_TEST_SCREENSHOT)await admin.page.screenshot({path:process.env.DDD_TEST_SCREENSHOT,fullPage:true});
  await admin.page.locator('#name').fill('Fixture Associate');
  await admin.page.locator('#email').fill(identities.qa.email);
  await admin.page.locator('#new-territories').fill('QA North, QA South');
  await admin.page.getByRole('button',{name:'Register associate'}).click();
  await admin.page.getByRole('row').filter({hasText:'Fixture Associate'}).getByRole('button',{name:'Create invitation'}).click();
  await admin.page.locator('#invite-panel').waitFor();
  const link=await admin.page.locator('#invite-link').inputValue();
  assert.match(link,/^http:\/\/localhost:5173\/#invite=[A-Za-z0-9_-]{43}$/);
  const wrong=await pageFor('wrong');await login(wrong.page,link);
  await wrong.page.getByText('Invitation rejected.',{exact:false}).waitFor();
  const qa=await pageFor('qa');await login(qa.page,link);
  await qa.page.getByRole('heading',{name:'Associate workspace'}).waitFor();
  assert.equal(await qa.page.locator('#admin').isVisible(),false);
  assert.equal(await qa.page.locator('#territories').textContent(),'QA North, QA South');
  assert.equal((await qa.page.request.get(origin+'/api/admin/users')).status(),403);
  assert.equal(await qa.page.evaluate(()=>localStorage.length+sessionStorage.length),0);
  const reuse=await pageFor('qa');await login(reuse.page,link);
  await reuse.page.getByText('Invitation rejected.',{exact:false}).waitFor();
  await qa.page.reload();await qa.page.getByRole('heading',{name:'Associate workspace'}).waitFor();
  await qa.page.getByRole('button',{name:'Sign out'}).click();
  await qa.page.getByText('Signed out.',{exact:true}).waitFor();
  assert.equal((await qa.page.request.get(origin+'/api/auth/session')).status(),401);
  await login(qa.page,origin+'/');await qa.page.getByRole('heading',{name:'Associate workspace'}).waitFor();
  await admin.page.getByRole('button',{name:'Refresh',exact:true}).click();
  const row=admin.page.getByRole('row').filter({hasText:'Fixture Associate'});
  await row.getByText('active',{exact:true}).waitFor();
  admin.page.once('dialog',dialog=>dialog.accept());
  await row.getByRole('button',{name:'Suspend'}).click();
  await row.getByText('suspended',{exact:true}).waitFor();
  assert.equal((await qa.page.request.get(origin+'/api/auth/session')).status(),401);
  await qa.page.reload();await qa.page.getByRole('heading',{name:'Sign in'}).waitFor();
  assert.equal(await qa.page.locator('#workspace').isVisible(),false);
  await admin.page.getByRole('button',{name:'View audit'}).click();
  await admin.page.getByText('user-status-changed',{exact:false}).waitFor();
  await admin.page.getByRole('button',{name:'Sign out'}).click();
  await admin.page.getByText('Signed out.',{exact:true}).waitFor();
  assert.equal((await admin.page.request.get(origin+'/api/admin/users')).status(),401);
});
