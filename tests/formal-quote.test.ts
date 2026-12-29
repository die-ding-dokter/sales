import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createPersistentAuth} from '../prototype/invitation-auth/persistent-auth.mjs';
import {createCustomerApi} from '../prototype/operations/customer-api.js';
import {catalogueHeaders} from '../shared/proposal.js';
import {quoteSummaryHeaders,quotePrivateHeaders,quoteLockedLineHeaders} from '../shared/formal-quote.js';
const csv=[catalogueHeaders.join(','),'LAP-1,HP fixture laptop,Laptop,HP,Refurbished,i5,16,256 GB,14 inch,5923,Confirm stock,2027-01-03,2026-12-28,Private fixture note','MOUSE-1,Fixture mouse,Accessories,Logitech,New,,,,,438,Available,2027-01-03,2026-12-28,'].join('\n');
test('formal quote: private V7 calculations, authorised immutable issue, response, export, replay and restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ddd-quote-')),path=join(dir,'pilot.sqlite');
  let now=Date.parse('2026-12-29T10:00:00Z');
  const identities=Object.fromEntries(['admin','one','two'].map(n=>[n,{email:n+'.fixture@gmail.com',subject:'fixture-'+n,emailVerified:true}]));
  const auth=createPersistentAuth({path,clock:()=>now,verifyIdentity:async (token:string)=>identities[token]});
  async function login(credential:string,invitation?:string){const binding='a'.repeat(43),challenge=auth.prepareLogin(binding);return auth.login({credential,nonce:challenge.nonce,binding,invitation});}
  const admin=await login('admin',auth.bootstrap({name:'Fixture HO',email:identities.admin.email}).invitation.token);
  async function associate(n:string){const u=auth.register(admin.token,{name:n,email:identities[n].email,role:'associate',territories:['QA']});return login(n,auth.invite(admin.token,u.id).token);}
  const one=await associate('one'),two=await associate('two'),outbox:{to:string;text:string}[]=[];
  let failSender=false;
  const makeOps=()=>createCustomerApi({auth,path,clock:()=>now,sendQuote:async m=>{outbox.push(m);if(failSender)throw Error('fixture delivery failure');}});
  let ops=makeOps();t.after(()=>{ops.close();auth.close();rmSync(dir,{recursive:true,force:true});});
  const call=(route:string,payload:unknown,session?:string)=>ops.handle({pathname:'/api/operations/'+route,method:'POST',session,payload}) as Promise<{status:number;body:any}>;
  const qcall=(route:string,payload:unknown,session=admin.token)=>call('quotes/'+route,payload,session);
  assert.equal((await call('catalogue/publish',{csv,expectedVersion:0},admin.token)).status,200);
  const c=(await call('customers',{name:'Fixture Customer',email:'customer@example.test',phone:'0123456789',kind:'Individual'},one.token)).body.customer;
  async function createProposal(assessmentId?:string){
    if(!assessmentId){
      const n=await call('needs/create',{requestId:randomUUID(),customerId:c.id,customerVersion:c.version,assessment:{requirement:'Fixture office computing',criteria:{category:'Laptop',brand:'HP',condition:'Refurbished',minRamGB:16,maxUnitBudgetCents:800000},followUpDate:'2027-01-02'}},one.token);
      assert.equal(n.status,201);assessmentId=n.body.needs.id;
    }
    const p=await call('proposals/create',{requestId:randomUUID(),assessmentId,catalogueVersion:1,lines:[{salesCode:'LAP-1',quantity:1},{salesCode:'MOUSE-1',quantity:1}]},two.token);
    assert.equal(p.status,201);return {id:p.body.proposal.id,assessmentId};
  }
  const p=await createProposal();
  assert.equal((await call('quotes/request',{proposalId:p.id,waiverCents:0})).status,401);
  assert.equal((await qcall('request',{proposalId:p.id,waiverCents:5000},two.token)).status,403);
  const first=await qcall('request',{proposalId:p.id,waiverCents:0},two.token);assert.equal(first.status,201);
  const q=(await qcall('request',{proposalId:p.id,waiverCents:5000},one.token)).body.quote;
  assert.equal(q.id,first.body.quote.id);assert.equal(q.version,2);
  const base={id:q.id,version:q.version,catalogueVersion:1,lines:[
    {salesCode:'LAP-1',supplierCode:'QA',supplierSku:'PRIVATE-LAP',productClass:'Refurbished laptop',delivery:'Included',costCents:500000,stock:2,feedDate:'2026-12-27',reviewDate:'2026-12-28',markupOverrideBp:null,stockEvidence:'fixture stock'},
    {salesCode:'MOUSE-1',supplierCode:'QB',supplierSku:'PRIVATE-MOUSE',productClass:'Hardware/accessory',delivery:'Standard',costCents:20000,stock:2,feedDate:'2026-12-27',reviewDate:'2026-12-28',markupOverrideBp:null,stockEvidence:'fixture stock'}
  ],ownerWaiverCents:5000,secondAssociateId:two.actor.id,secondAllocationCents:3000,secondWaiverCents:1000,companyReductionCents:2000,deliveryMode:'Courier',deliveryChargeCents:0,approvalEvidence:'fixture verified split, waivers and stock'};
  assert.equal((await qcall('preview',base,one.token)).status,403);
  for(const bad of [{...base,catalogueVersion:2},{...base,version:1},{...base,deliveryChargeCents:1000},{...base,ownerWaiverCents:5001},{...base,companyReductionCents:500000},{...base,lines:[{...base.lines[0],costCents:1},base.lines[1]]},{...base,lines:[{...base.lines[0],stock:0},base.lines[1]]},{...base,lines:[{...base.lines[0],reviewDate:'2026-12-27'},base.lines[1]]}]){
    assert.ok((await qcall('preview',bad)).status>=400);
  }
  const prev=await qcall('preview',base);assert.equal(prev.status,200,JSON.stringify(prev.body));
  const calc=prev.body.snapshot.quote;assert.equal(calc.totalCents,628100);assert.equal(calc.reserveCents,30000);assert.equal(calc.commissionPoolCents,16780);assert.equal(calc.ownerAllocationCents,13780);assert.equal(calc.validUntil,'2027-01-05');
  assert.equal((await qcall('approve',{review:{...base,companyReductionCents:2001},previewDigest:prev.body.previewDigest})).status,409);
  const db=new DatabaseSync(path);
  db.exec("CREATE TRIGGER quote_rollback BEFORE INSERT ON ops_quote_events WHEN NEW.action='quote-issued' BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  assert.equal((await qcall('approve',{review:base,previewDigest:prev.body.previewDigest})).status,500);
  assert.equal((await qcall('for-proposal',{id:p.id})).body.quote.status,'Requested');
  db.exec('DROP TRIGGER quote_rollback');
  const issued=await qcall('approve',{review:base,previewDigest:prev.body.previewDigest});assert.equal(issued.status,201);
  const lock=issued.body.quote.document;
  assert.equal(issued.body.quote.ownerId,one.actor.id);assert.equal(issued.body.quote.requestedBy,two.actor.id);
  const helper=(await qcall('for-proposal',{id:p.id},two.token)).body.quote;
  assert.equal(helper.myPayoutCents,2000);assert.equal(helper.privateSnapshot,undefined);assert.equal(helper.ownerId,undefined);
  assert.doesNotMatch(JSON.stringify(helper),/PRIVATE-LAP|fixture stock|landedCents|commissionPoolCents|approvalEvidence/);
  assert.equal((await qcall('export',{id:q.id},two.token)).status,403);
  assert.equal((await qcall('send',{id:q.id,version:issued.body.quote.version},two.token)).status,403);
  const send1=await qcall('send',{id:q.id,version:issued.body.quote.version});assert.equal(send1.status,200);assert.equal(outbox[0].to,c.email);
  const token1=outbox[0].text.split('#token=')[1];
  const send2=await qcall('send',{id:q.id,version:send1.body.quote.version});assert.equal(send2.status,200);
  const token2=outbox[1].text.split('#token=')[1];
  assert.equal((await call('quotes/respond/review',{token:token1})).status,404);
  const review=await call('quotes/respond/review',{token:token2});assert.deepEqual(review.body.document,lock);assert(!JSON.stringify(review.body).includes('PRIVATE-LAP'));
  assert(!JSON.stringify(db.prepare('SELECT * FROM ops_quotes').all()).includes(token2));
  const alt=await createProposal(p.assessmentId);
  const altRequest=(await qcall('request',{proposalId:alt.id,waiverCents:0},two.token)).body.quote;
  const altBase={...base,id:altRequest.id,version:altRequest.version,ownerWaiverCents:0,secondAssociateId:null,secondAllocationCents:0,secondWaiverCents:0,companyReductionCents:0};
  const ap=await qcall('preview',altBase);assert.equal(ap.status,200);
  const ai=(await qcall('approve',{review:altBase,previewDigest:ap.body.previewDigest})).body.quote;assert.equal(ai.status,'Issued');
  const result=await call('quotes/respond/decision',{token:token2,decision:'Accepted',contact:'Fixture customer'});assert.equal(result.status,200);assert.equal(result.body.status,'Accepted');
  assert.equal((await call('quotes/respond/decision',{token:token2,decision:'Accepted',contact:'Fixture customer'})).status,404);
  const man={id:ai.id,version:ai.version,decision:'Accepted',channel:'Telephone',contact:'Fixture customer',evidence:'fixture record',decisionDate:'2026-12-29'};
  assert.equal((await qcall('decision',man,two.token)).status,409);
  const p2=await createProposal();const q2=(await qcall('request',{proposalId:p2.id,waiverCents:0},two.token)).body.quote;
  const rev2={...altBase,id:q2.id,version:q2.version};
  const p2Preview=await qcall('preview',rev2);
  const qi=(await qcall('approve',{review:rev2,previewDigest:p2Preview.body.previewDigest})).body.quote;
  assert.equal((await qcall('decision',{...man,id:qi.id,version:qi.version,decisionDate:'2026-12-28'},two.token)).status,409);
  const accepted=await qcall('decision',{...man,id:qi.id,version:qi.version},two.token);assert.equal(accepted.status,200);assert.equal(accepted.body.quote.nextStep,'Await invoice and verified payment');
  const ho=(await qcall('for-proposal',{id:p2.id})).body.quote;assert.equal(ho.ownerId,one.actor.id);assert.equal(ho.responseEvidence.recordedBy,two.actor.id);
  const ex=await qcall('export',{id:q.id});assert.equal(ex.status,200);
  for(const [value,headers] of [[ex.body.summaryCsv,quoteSummaryHeaders],[ex.body.registerCsv,quotePrivateHeaders],[ex.body.linesCsv,quoteLockedLineHeaders]] as const)assert.equal(value.split('\r\n')[0],headers.map(h=>'"'+h+'"').join(','));
  assert.doesNotMatch(ex.body.summaryCsv,/PRIVATE-LAP|fixture stock|fixture verified|customer@example/);assert.match(ex.body.linesCsv,/PRIVATE-LAP/);
  const events=(await qcall('audit',{})).body.entries;assert.ok(events.some((e:any)=>e.actorKind==='customer-email'&&e.action==='quote-accepted'));
  assert.equal((await qcall('audit',{},two.token)).status,403);
  const p3=await createProposal();const q3=(await qcall('request',{proposalId:p3.id,waiverCents:0},one.token)).body.quote;
  const rev3={...altBase,id:q3.id,version:q3.version};
  const preview3=await qcall('preview',rev3);const qi3=(await qcall('approve',{review:rev3,previewDigest:preview3.body.previewDigest})).body.quote;
  failSender=true;const failed=await qcall('send',{id:q3.id,version:qi3.version});assert.equal(failed.body.quote.deliveryStatus,'failed');
  assert.equal((await call('quotes/respond/review',{token:outbox.at(-1)!.text.split('#token=')[1]})).status,404);
  failSender=false;const dispatched=await qcall('send',{id:q3.id,version:failed.body.quote.version});assert.equal(dispatched.body.quote.deliveryStatus,'sent');
  const expires=outbox.at(-1)!.text.split('#token=')[1];
  assert.equal((await call('catalogue/publish',{csv,expectedVersion:1},admin.token)).status,200);
  ops.close();ops=makeOps();assert.deepEqual((await qcall('for-proposal',{id:p.id})).body.quote.document,lock);
  now=Date.parse('2027-01-05T22:01:00Z');
  assert.equal((await call('quotes/respond/review',{token:expires})).status,404);
  const freshAdmin=await login('admin');
  const expired=(await qcall('for-proposal',{id:p3.id},freshAdmin.token)).body.quote;
  assert.equal(expired.status,'Expired');
  assert.equal((await qcall('decision',{...man,id:q3.id,version:expired.version,decisionDate:'2027-01-05'},freshAdmin.token)).status,409);
  db.close();
});
