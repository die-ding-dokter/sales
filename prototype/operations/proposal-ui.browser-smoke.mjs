// Synthetic browser acceptance. No live Google login, real catalogue or email.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createPersistentAuth } from '../invitation-auth/persistent-auth.mjs';
import { createDevAuthServer } from '../invitation-auth/dev-auth-http.mjs';
import { createCustomerApi } from './customer-api.ts';
import { catalogueHeaders } from '../../shared/proposal.ts';
const origin='http://localhost:5173',prefix='/api/operations/';
const identities={admin:{email:'admin.fixture@gmail.com',subject:'fixture-admin',emailVerified:true},associate:{email:'associate.fixture@gmail.com',subject:'fixture-associate',emailVerified:true}};
test('browser: publish, assess, choose, save, print and reopen proposal',{timeout:60000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ddd-proposal-ui-')),path=join(dir,'fixture.sqlite');
  const clock=()=>Date.parse('2026-12-29T10:00:00Z');
  const service=createPersistentAuth({path,clock,verifyIdentity:async token=>identities[token]});
  const root=service.bootstrap({email:identities.admin.email,name:'Fixture Head Office'});
  const operations=createCustomerApi({auth:service,path,clock});
  const server=createDevAuthServer({service,operations,clientId:'fixture.apps.googleusercontent.com',origin});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(5173,'127.0.0.1',resolve);});
  const browser=await chromium.launch({headless:true,...(process.env.DDD_TEST_CHROMIUM?{executablePath:process.env.DDD_TEST_CHROMIUM,args:['--no-sandbox','--disable-dev-shm-usage']}:{})});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));operations.close();service.close();rmSync(dir,{recursive:true,force:true});});
  async function context(){const ctx=await browser.newContext();await ctx.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());return ctx;}
  async function api(ctx,path,data){const r=await ctx.request.post(origin+path,{data,headers:{Origin:origin}});assert.ok(r.ok(),path+' '+r.status());return r.json();}
  async function login(ctx,credential,invitation){const {nonce}=await api(ctx,'/api/auth/challenge',{});return api(ctx,'/api/auth/login',{credential,nonce,invitation});}
  const admin=await context(),associate=await context();await login(admin,'admin',root.invitation.token);
  const {user}=await api(admin,'/api/admin/register',{name:'Fixture Associate',email:identities.associate.email,role:'associate',territories:['QA']});
  const {invitation}=await api(admin,'/api/admin/invite',{userId:user.id});await login(associate,'associate',invitation.token);
  const {customer}=await api(associate,prefix+'customers',{name:'Fixture Customer',email:'customer@example.test',phone:'0123456789',kind:'Individual'});
  const ap=await admin.newPage();await ap.goto(origin);await ap.locator('#catalogue-publisher').waitFor();
  const csv=[catalogueHeaders.join(','),'LAP-1,HP fixture laptop,Laptop,HP,Refurbished,i5,16,256 GB,14 inch,6000,Confirm stock,31 Dec 2026,27 Dec 2026,Fixture note','MOUSE-1,Fixture mouse,Accessories,Logitech,New,,,,,400,Available,31 Dec 2026,27 Dec 2026,'].join('\n');
  await ap.locator('#catalogue-file').setInputFiles({name:'catalogue.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await ap.getByRole('button',{name:'Publish catalogue',exact:true}).click();await ap.getByText('Approved catalogue published.',{exact:true}).waitFor();
  const p=await associate.newPage();const errors=[];p.on('pageerror',error=>errors.push(error.message));await p.goto(origin);await p.locator('#customers').waitFor();
  assert.equal(await p.locator('#catalogue-publisher').isVisible(),false);
  async function lookup(){await p.locator('#customer-query').fill(customer.code);await p.getByRole('button',{name:'Search',exact:true}).click();await p.locator('.customer-result').click();}
  await lookup();
  await p.locator('#needs-requirement').fill('Fixture office computing');await p.locator('#needs-category').selectOption('Laptop');await p.locator('#needs-brand').fill('HP');await p.locator('#needs-condition').selectOption('Refurbished');await p.locator('#needs-ram').fill('16');await p.locator('#needs-budget').fill('7000');
  await p.getByRole('button',{name:'Save needs & find products'}).click();await p.getByText('HP fixture laptop',{exact:true}).waitFor();assert.equal(await p.locator('.sales-product').count(),1);
  await p.getByRole('button',{name:'Add to proposal'}).click();await p.locator('#product-mode').selectOption('browse');await p.locator('#product-category').selectOption('Accessories');await p.getByRole('button',{name:'Search catalogue'}).click();await p.getByText('Fixture mouse',{exact:true}).waitFor();
  await p.getByRole('button',{name:'Add to proposal'}).click();await p.getByRole('button',{name:'Generate proposal draft'}).click();await p.locator('#proposal-preview').waitFor();
  const content=await p.locator('#proposal-content').textContent();assert.match(content,/Fixture Customer/);assert.match(content,/6[\s,\u00A0]400/);assert.match(content,/not a final quotation/);assert(!content.includes('Fixture note'));
  await p.emulateMedia({media:'print'});assert.equal(await p.locator('#customers').isVisible(),false);assert.equal(await p.locator('#proposal-preview').isVisible(),true);assert.equal(await p.locator('#proposal-print').isVisible(),false);
  await p.emulateMedia({media:'screen'});
  if(process.env.DDD_PROPOSAL_SCREENSHOT)await p.locator('#proposal-preview').screenshot({path:process.env.DDD_PROPOSAL_SCREENSHOT});
  await p.reload();await p.locator('#customers').waitFor();await lookup();
  await p.getByRole('button',{name:'Refresh history'}).click();await p.locator('#sales-history-results button').last().click();await p.locator('#proposal-preview').waitFor();assert.equal(await p.locator('#proposal-content').textContent(),content);
  await p.getByRole('button',{name:'Clear selection'}).click();assert.equal(await p.locator('#sales-workspace').isVisible(),false);assert.equal(await p.locator('#proposal-content').textContent(),'');
  await ap.locator('#customer-query').fill(customer.code);await ap.getByRole('button',{name:'Search',exact:true}).click();await ap.locator('.customer-result').click();
  await ap.getByRole('button',{name:'Refresh history'}).click();await ap.locator('#sales-history-results button').last().click();
  await ap.getByRole('button',{name:'Export Sheets rows'}).click();
  const link=ap.getByRole('link',{name:'Download V7_Proposal_Drafts.csv'});
  await link.waitFor();assert.match(await link.getAttribute('href'),/^blob:/);
  const [file]=await Promise.all([ap.waitForEvent('download'),link.click()]);assert.equal(file.suggestedFilename(),'V7_Proposal_Drafts.csv');
  assert.deepEqual(errors,[]);
});
