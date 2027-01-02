import { createReceivingUI } from './receiving-ui.js';
import { createBankUI } from './bank-ui.js';
import { createSalesUI } from './sales-ui.js';
// Development browser client. Authorization always comes from the server.
const $ = id => document.getElementById(id);
const show = (id, visible=true) => { $(id).hidden = !visible; };
let actor=null, invitation='', generation=0, profileEpoch=0, busy=false, gisPromise;
let pendingInviteUserId=null, customerEnabled=false, customerBusy=false, selectedCustomer=null, editingCustomer=false;
const initialHash=location.hash;
if(initialHash) {
  const match=/^#invite=([A-Za-z0-9_-]{43})$/.exec(initialHash);
  if(match) invitation=match[1];
  history.replaceState(null,'',location.pathname);
}
const message=(id,value='')=>{$(id).textContent=value;};
const descriptions={
  INVALID_INVITATION:'Invitation rejected. Check that the invitation is current and belongs to this Google account.',
  INVALID_IDENTITY:'Google identity could not be verified. Restart sign-in.',
  INVALID_CHALLENGE:'Your sign-in attempt expired or was replaced. Restart sign-in.',
  UNAUTHENTICATED:'Your account is not active or your session has ended. Sign in with an approved account.',
  FORBIDDEN:'You are not permitted to perform this action.',
  DUPLICATE_EMAIL:'This email is already registered.',
  INVALID_USER:'Check the name, Gmail address, role and territories.',
  LAST_ADMIN:'The last active Head Office administrator cannot be disabled.',
  NOT_INVITABLE:'This account cannot be invited in its current state.',
  INVALID_STATUS:'This account status cannot be changed in this way.'
};
function describe(e){return descriptions[e?.code]??'The development service could not complete the request. Please try again.';}
async function api(path,data){
  const options={credentials:'same-origin',cache:'no-store',redirect:'error'};
  if(data!==undefined) Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const response=await fetch(path,options);
  const result=await response.json();
  if(!response.ok){const e=new Error('Request rejected');e.code=result.error;e.status=response.status;throw e;}
  return result;
}
const salesUI=createSalesUI({api,onSessionError:e=>{if(e.status===401)signedOut('Your session has ended. Sign in again.');}});
const bankUI=createBankUI({api,onSessionError:()=>signedOut('Your session has ended. Sign in again.')});
const receivingUI=createReceivingUI({api,onSessionError:()=>signedOut('Your session has ended. Sign in again.')});
function clearInvite(){
  pendingInviteUserId=null;$('invite-link').value='';message('invite-description');show('invite-panel',false);
}
function clearPrivate(){
  profileEpoch++;actor=null;customerEnabled=false;salesUI.resetAccount(false);bankUI.reset(false);receivingUI.reset(false,false);resetCustomers();clearInvite();$('users').replaceChildren();$('audit').replaceChildren();
  $('register').reset();message('whoami');message('territories');message('workspace-heading');message('role');message('workspace-message');
  show('workspace',false);show('admin',false);show('associate',false);show('logout',false);
}
function resetSignIn(){
  generation++;busy=false;$('google-button').replaceChildren();$('invitation').value='';
  show('invitation-entry',!invitation);show('begin-login');$('begin-login').disabled=false;show('retry',false);
  message('login-message',invitation?'Invitation received. Continue with the matching Google account.':'');
}
function signedOut(reason=''){
  clearPrivate();show('loading',false);show('login');resetSignIn();
  if(reason)message('login-message',reason);
}
function showActor(value,features){
  generation++;profileEpoch++;actor=value;busy=false;$('google-button').replaceChildren();
  $('invitation').value='';show('login',false);show('loading',false);show('logout');show('workspace');
  const admin=value.role==='head-office';
  message('workspace-heading',admin?'Head Office':'Associate');
  message('whoami',value.name+' · '+value.email);message('role',admin?'Administrator':'Associate');
  message('territories',value.territories.join(', ')||'None assigned');
  show('admin',admin);show('associate',!admin);
  customerEnabled=features?.customers===true;
  resetCustomers();salesUI.resetAccount(customerEnabled&&admin);bankUI.reset(customerEnabled&&admin);receivingUI.reset(customerEnabled,admin);show('customers',customerEnabled);show('customer-pending-panel',customerEnabled&&admin);
  message('customer-scope',admin?'Head Office: search across all authorised customer records.':'Search all authorised customer records. Original sales attribution is protected.');
  message('associate-status',customerEnabled?'Start with the customer register below.':'Authentication is active. Sales and service-ticket data are not connected in this development build.');
  message('workspace-message',invitation?'An invitation was opened while signed in. Sign out before activating another account.':'');
  if(admin)refreshUsers();
}
function googleLibrary(){
  if(window.google?.accounts?.id)return Promise.resolve(window.google.accounts.id);
  if(!gisPromise)gisPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='https://accounts.google.com/gsi/client';script.async=true;
    script.onload=()=>window.google?.accounts?.id?resolve(window.google.accounts.id):reject(new Error('GIS unavailable'));
    script.onerror=()=>{script.remove();reject(new Error('GIS unavailable'));};
    document.head.append(script);
  }).catch(e=>{gisPromise=null;throw e;});
  return gisPromise;
}
$('begin-login').addEventListener('click',async()=>{
  if(busy||actor)return;
  const input=$('invitation').value.trim();
  if(input&&!/^[A-Za-z0-9_-]{43}$/.test(input)){message('login-message','Check the invitation code.');return;}
  if(input)invitation=input;
  $('invitation').value='';show('invitation-entry',false);show('begin-login',false);show('retry');$('retry').disabled=true;
  const attempt=++generation;busy=true;message('login-message','Preparing Google sign-in…');
  try{
    const config=await api('/api/auth/config');
    if(config.development!==true)throw new Error('Development config required');
    const {nonce}=await api('/api/auth/challenge',{});
    const gis=await googleLibrary();
    if(attempt!==generation)return;
    gis.initialize({client_id:config.clientId,nonce,auto_select:false,callback:async response=>{
      if(attempt!==generation||busy||actor)return;
      busy=true;$('retry').disabled=true;$('google-button').replaceChildren();message('login-message','Verifying identity…');
      try {
        const result=await api('/api/auth/login',{credential:response.credential,nonce,invitation:invitation||undefined});
        if(attempt!==generation)return;
        invitation='';location.replace(location.pathname);
      }catch(e){if(attempt===generation){message('login-message',describe(e));$('retry').disabled=false;}}
      finally{if(attempt===generation)busy=false;}
    }});
    gis.renderButton($('google-button'),{theme:'outline',size:'large',text:'signin_with'});
    message('login-message',invitation?'Choose the Google account matching your invitation.':'Choose your activated Google account.');
  }catch(e){if(attempt===generation)message('login-message',describe(e));}
  finally{if(attempt===generation){busy=false;$('retry').disabled=false;}}
});
$('retry').addEventListener('click',()=>{
  if(busy)return;
  // Explicitly discard the old attempt and code. Reopen the private link or enter code again.
  invitation='';resetSignIn();
});
$('logout').addEventListener('click',async()=>{
  $('logout').disabled=true;
  try{await api('/api/auth/logout',{});signedOut('Signed out.');}
  catch(e){if(e.status===401)signedOut(describe(e));else message('workspace-message','Sign-out not confirmed. Keep this tab open and retry.');}
  finally{$('logout').disabled=false;}
});
function adminError(e,epoch){
  if(epoch!==profileEpoch)return;
  if(e.status===401){signedOut(describe(e));return;}
  if(e.status===403){clearPrivate();show('loading');message('loading','Access changed. Reload to check your session.');return;}
  message('workspace-message',describe(e));
}
function cell(row,value){const td=document.createElement('td');td.textContent=value;row.append(td);return td;}
function action(parent,label,callback){
  const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=label;
  b.addEventListener('click',async()=>{b.disabled=true;try{await callback();}finally{b.disabled=false;}});
  parent.append(b);
}
async function refreshUsers(){
  const epoch=profileEpoch;
  try{
    const {users}=await api('/api/admin/users');
    if(epoch!==profileEpoch||actor?.role!=='head-office')return;
    const tbody=$('users');tbody.replaceChildren();
    for(const u of users){
      const tr=document.createElement('tr');
      cell(tr,u.name+' · '+u.email);cell(tr,u.role==='head-office'?'Head Office':'Associate');cell(tr,u.status);
      const actionsCell=cell(tr,'');const actions=document.createElement('div');actions.className='actions';actionsCell.append(actions);
      if(['pending','invited'].includes(u.status))action(actions,u.status==='invited'?'Replace invitation':'Create invitation',()=>issueInvite(u));
      if(u.status!=='revoked'&&u.id!==actor.id) {
        if(u.status!=='suspended')action(actions,'Suspend',()=>changeStatus(u,'suspended'));
        action(actions,'Revoke',()=>changeStatus(u,'revoked'));
      }
      tbody.append(tr);
    }
  }catch(e){adminError(e,epoch);}
}
async function issueInvite(u){
  if(u.status==='invited'&&!confirm('Replace the existing invitation for '+u.email+'? The previous link will stop working.'))return;
  const epoch=profileEpoch;clearInvite();
  try{
    const {invitation:issued}=await api('/api/admin/invite',{userId:u.id});
    if(epoch!==profileEpoch)return;
    pendingInviteUserId=u.id;
    $('invite-link').value=location.origin+'/#invite='+issued.token;
    message('invite-description','For '+u.email+'. Expires '+new Date(issued.expiresAt).toLocaleString()+'.');
    show('invite-panel');message('workspace-message','Invitation created. Copy and share privately.');await refreshUsers();
  }catch(e){adminError(e,epoch);}
}
async function changeStatus(u,status){
  if(!confirm((status==='revoked'?'Revoke':'Suspend')+' access for '+u.email+'? Active sessions and invitations will be invalidated. This build has no reinstatement interface.'))return;
  const epoch=profileEpoch;
  try{
    await api('/api/admin/status',{userId:u.id,status});
    if(epoch!==profileEpoch)return;
    if(pendingInviteUserId===u.id)clearInvite();
    message('workspace-message','Account '+status+'.');await refreshUsers();
  }catch(e){adminError(e,epoch);}
}
$('register').addEventListener('submit',async event=>{
  event.preventDefault();const epoch=profileEpoch,button=$('register').querySelector('button[type=submit]');button.disabled=true;
  try{
    await api('/api/admin/register',{name:$('name').value,email:$('email').value,role:'associate',territories:$('new-territories').value.split(',').map(t=>t.trim()).filter(Boolean)});
    if(epoch!==profileEpoch)return;
    $('register').reset();message('workspace-message','Associate registered. Create an invitation from Approved users.');await refreshUsers();
  }catch(e){adminError(e,epoch);}finally{button.disabled=false;}
});
$('copy-invite').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText($('invite-link').value);message('workspace-message','Private link copied. Clear your clipboard after delivery.');}
  catch{message('workspace-message','Clipboard unavailable. Select and copy the private link manually.');}
});
$('clear-invite').addEventListener('click',clearInvite);
$('refresh-users').addEventListener('click',refreshUsers);
$('refresh-audit').addEventListener('click',async()=>{
  const epoch=profileEpoch;
  try{
    const {audit}=await api('/api/admin/audit');
    if(epoch!==profileEpoch)return;
    const box=$('audit');box.replaceChildren();
    for(const item of audit.slice().reverse()){
      const line=document.createElement('p');line.textContent=new Date(item.at).toLocaleString()+' · '+item.action+' · '+item.target_id;box.append(line);
    }
  }catch(e){adminError(e,epoch);}
});
// Customer UI keeps data in memory and trusts only the existing authenticated API.
// Epoch checks discard responses received after sign-out or account changes.
function customerLock(locked){
  customerBusy=locked;
  for(const el of $('customers').querySelectorAll('button,input,select'))el.disabled=locked;
}
function clearCustomerSelection(){
  selectedCustomer=null;editingCustomer=false;salesUI.select(null);
  for(const id of ['selected-name','selected-code','selected-contact','selected-confirmation','customer-form-code'])message(id);
  show('selected-confirmation',false);show('customer-selected',false);show('customer-resend',false);show('customer-cancel-amendment',false);
}
function resetCustomerForm(){
  editingCustomer=false;$('customer-create').reset();
  message('customer-form-heading','New customer');message('customer-form-help','Register only if the customer does not already exist in your results.');
  message('customer-submit','Register customer');message('customer-form-code');show('customer-form-code',false);show('customer-internal-fields');
}
const confirmationStatusText={
  'queued':'Pending confirmation — email delivery is not yet configured or queued.',
  'sending':'Pending confirmation — delivery in progress.',
  'sent':'Pending confirmation — confirmation email sent to the existing address.',
  'failed':'Pending confirmation — email delivery failed; Head Office can retry.',
  'expired':'Pending confirmation — link expired; Head Office can issue a replacement.',
  'manual-review':'Pending confirmation — no existing email; Head Office must review.',
  'legacy-review':'Earlier pilot change requires Head Office review before another amendment.'
};
function displayConfirmation(customer){
  const amendment=customer.amendment;
  const pending=amendment?.confirmationStatus==='pending';
  const delivery=amendment?.deliveryStatus;
  message('selected-confirmation',pending?(confirmationStatusText[delivery]??'Pending confirmation'):
    amendment?'Last amendment: '+amendment.confirmationStatus+'.':'');
  show('selected-confirmation',!!amendment);
  show('customer-edit',!pending);
  const admin=actor?.role==='head-office';
  show('customer-resend',admin&&pending&&['queued','sending','sent','failed','expired'].includes(delivery));
  show('customer-cancel-amendment',admin&&pending&&delivery!=='legacy-review');
}

function resetCustomers(){
  $('customer-search').reset();resetCustomerForm();$('customer-results').replaceChildren();$('customer-pending-results').replaceChildren();message('customer-pending-message');show('customer-pending-panel',false);
  for(const id of ['customer-search-message','customer-create-message','customer-scope'])message(id);
  clearCustomerSelection();show('customer-create-panel',false);show('customer-new',false);show('customers',false);
  customerLock(false);
}
function selectCustomer(customer){
  resetCustomerForm();show('customer-create-panel',false);message('customer-create-message');
  selectedCustomer=customer;salesUI.select(customer);
  message('selected-name',customer.name);message('selected-code',customer.code);
  message('selected-contact',[customer.customerType??customer.kind,customer.contactPerson,customer.email,customer.phone,customer.province,customer.deliveryAddress,customer.billingAddress,customer.status,customer.followUpDate,customer.notes].filter(Boolean).join('\n'));
  displayConfirmation(customer);show('customer-selected');
}
function renderCustomerResults(customers){
  const box=$('customer-results');box.replaceChildren();
  for(const customer of customers){
    const button=document.createElement('button');button.type='button';button.className='secondary customer-result';
    const name=document.createElement('strong');name.textContent=customer.name;
    const code=document.createElement('small');code.textContent=customer.code;
    const contact=document.createElement('small');contact.textContent=[customer.email,customer.phone].filter(Boolean).join(' · ');
    button.append(name,code,contact);button.addEventListener('click',()=>{if(actor&&customerEnabled&&!customerBusy)selectCustomer(customer);});
    box.append(button);
  }
}
function customerError(error,epoch,target){
  if(epoch!==profileEpoch)return;
  if(error.status===401||error.status===403){adminError(error,epoch);return;}
  message(target,error.code==='INVALID_CUSTOMER_REQUEST'?'Check the customer information and try again.':
    error.code==='STALE_CUSTOMER_VERSION'?'This record changed. Search again before submitting a change.':
    error.code==='AMENDMENT_PENDING'?'An amendment is already awaiting confirmation. Search again for its current status.':
    error.code==='DELIVERY_NOT_CONFIGURED'?'Email delivery is not configured on this development service. The request remains pending.':
    error.code==='AMENDMENT_NOT_ACTIONABLE'?'The request has changed or requires Head Office review. Search again.':
    target==='customer-create-message'?'The request could not be confirmed. Search again before retrying.':'Request unavailable. Please try again.');
}
$('customer-search').addEventListener('submit',event=>{
  event.preventDefault();
  searchCustomers($('customer-query').value.trim(),0);
});
async function searchCustomers(query,offset){
  if(!actor||!customerEnabled||customerBusy)return;
  if(query.length===1){message('customer-search-message','Enter at least two characters.');return;}
  const epoch=profileEpoch;
  customerLock(true);clearCustomerSelection();show('customer-new',false);show('customer-create-panel',false);
  $('customer-create').reset();$('customer-results').replaceChildren();message('customer-create-message');message('customer-search-message','Searching…');
  try{
    const {customers,more}=await api('/api/operations/customers/search',{query,offset});
    if(epoch!==profileEpoch)return;
    renderCustomerResults(customers);
    for(const [label,start] of [['Previous',offset-50],['Next',offset+50]]){
      if(start<0||(start>offset&&!more))continue;
      const button=document.createElement('button');
      button.type='button';button.textContent=label;
      button.onclick=()=>{ $('customer-query').value=query; searchCustomers(query,start); };
      $('customer-results').append(button);
    }
    message('customer-search-message',customers.length?'Customers '+(offset+1)+'–'+(offset+customers.length)+'. Select a record.':'No matching customer in your accessible records.');
    show('customer-new',!more);
  }catch(error){customerError(error,epoch,'customer-search-message');}
  finally{if(epoch===profileEpoch)customerLock(false);}
}
$('customer-new').addEventListener('click',()=>{
  if(!actor||!customerEnabled||customerBusy)return;
  clearCustomerSelection();resetCustomerForm();message('customer-create-message');show('customer-create-panel');$('customer-name').focus();
});
$('customer-cancel').addEventListener('click',()=>{
  if(editingCustomer&&selectedCustomer){selectCustomer(selectedCustomer);return;}
  resetCustomerForm();message('customer-create-message');show('customer-create-panel',false);
});
$('customer-clear').addEventListener('click',clearCustomerSelection);
const editableFields={name:'customer-name',customerType:'customer-kind',contactPerson:'customer-contact',email:'customer-email',phone:'customer-phone',province:'customer-province',deliveryAddress:'customer-delivery',billingAddress:'customer-billing'};
$('customer-pending-refresh').addEventListener('click',async()=>{
  if(actor?.role!=='head-office'||!customerEnabled||customerBusy)return;
  const epoch=profileEpoch;
  customerLock(true);$('customer-pending-results').replaceChildren();message('customer-pending-message','Loading pending requests…');
  try{
    const {customers,more}=await api('/api/operations/customers/amend/pending',{});
    if(epoch!==profileEpoch)return;
    for(const c of customers){
      const b=document.createElement('button');b.type='button';b.className='secondary customer-result';
      const name=document.createElement('strong');name.textContent=c.name+' · '+c.code;
      const detail=document.createElement('small');detail.textContent=confirmationStatusText[c.amendment.deliveryStatus]??'Pending confirmation';
      b.append(name,detail);
      b.addEventListener('click',()=>{if(!customerBusy&&actor?.role==='head-office'){$('customer-query').value=c.code;$('customer-search').requestSubmit();}});
      $('customer-pending-results').append(b);
    }
    message('customer-pending-message',more?'Showing the first 50; use customer search for others.':customers.length?customers.length+' pending request(s). Select one to review.':'No pending requests.');
  }catch(error){customerError(error,epoch,'customer-pending-message');}
  finally{if(epoch===profileEpoch)customerLock(false);}
});
$('customer-edit').addEventListener('click',()=>{
  if(!selectedCustomer||customerBusy||selectedCustomer.amendment?.confirmationStatus==='pending')return;
  const c=selectedCustomer;
  resetCustomerForm();editingCustomer=true;
  for(const [field,id] of Object.entries(editableFields))$(id).value=c[field]??'';
  message('customer-form-heading','Propose customer amendment');
  message('customer-form-code',c.code);show('customer-form-code');
  message('customer-form-help','Current details remain effective until the customer approves. Confirmation is sent to their existing email address; Head Office reviews records without email.');
  message('customer-submit','Request customer confirmation');show('customer-internal-fields',false);
  show('customer-selected',false);show('customer-create-panel');$('customer-name').focus();
});
async function updateAmendment(action){
  const c=selectedCustomer;
  if(!c?.amendment||actor?.role!=='head-office'||customerBusy)return;
  if(!confirm(action==='retry'?'Issue or replace the private confirmation link? Any old link will become invalid.':'Cancel this pending request and retain current details?'))return;
  const epoch=profileEpoch;
  customerLock(true);
  try{
    const {customer}=await api('/api/operations/customers/amend/'+action,{id:c.amendment.id});
    if(epoch!==profileEpoch)return;
    renderCustomerResults([customer]);selectCustomer(customer);
    $('customer-pending-results').replaceChildren();message('customer-pending-message','Refresh pending requests for current status.');
    message('customer-search-message',action==='cancel'?'Pending request cancelled.':'Delivery status refreshed.');
  }catch(error){customerError(error,epoch,'customer-search-message');}
  finally{if(epoch===profileEpoch)customerLock(false);}
}
$('customer-resend').addEventListener('click',()=>updateAmendment('retry'));
$('customer-cancel-amendment').addEventListener('click',()=>updateAmendment('cancel'));

$('customer-create').addEventListener('submit',async event=>{
  event.preventDefault();if(!actor||!customerEnabled||customerBusy)return;
  if(editingCustomer&&selectedCustomer){
    const c=selectedCustomer,changes={};
    for(const [field,id] of Object.entries(editableFields)){
      const value=$(id).value.trim(),original=c[field]??'';
      if(value!==original){
        if(field==='province'&&!value){message('customer-create-message','Choose a province to replace the current value.');return;}
        changes[field]=value;
      }
    }
    if(changes.customerType)changes.kind=changes.customerType==='Private'?'Individual':'Business';
    if(!Object.keys(changes).length){selectCustomer(c);message('customer-search-message','No customer details changed.');return;}
    const epoch=profileEpoch;customerLock(true);message('customer-create-message','Recording proposed changes…');
    try{
      const result=await api('/api/operations/customers/amend',{id:c.id,version:c.version,changes});
      if(epoch!==profileEpoch)return;
      renderCustomerResults([result.customer]);selectCustomer(result.customer);
      message('customer-search-message',result.confirmationStatus==='pending'?'Amendment recorded. Current details remain unchanged pending customer confirmation.':'No customer details changed.');
    }catch(error){
      if(epoch!==profileEpoch)return;
      customerError(error,epoch,'customer-create-message');
      if(error.status!==400&&error.status!==401&&error.status!==403){
        resetCustomerForm();show('customer-create-panel',false);clearCustomerSelection();
        $('customer-results').replaceChildren();$('customer-query').value=c.code;
        message('customer-search-message','Amendment not confirmed. Search again to check the current record and confirmation status before retrying.');
      }
    }finally{if(epoch===profileEpoch)customerLock(false);}
    return;
  }
  const payload={name:$('customer-name').value.trim(),kind:$('customer-kind').value==='Private'?'Individual':'Business',customerType:$('customer-kind').value,contactPerson:$('customer-contact').value.trim(),...($('customer-province').value?{province:$('customer-province').value}:{}),deliveryAddress:$('customer-delivery').value.trim(),billingAddress:$('customer-billing').value.trim(),status:$('customer-status').value,followUpDate:$('customer-follow-up').value,notes:$('customer-notes').value.trim(),email:$('customer-email').value.trim(),phone:$('customer-phone').value.trim()};
  if(!payload.name||(!payload.email&&!payload.phone)){message('customer-create-message','Enter a name and at least one contact method.');return;}
  const epoch=profileEpoch;customerLock(true);message('customer-create-message','Registering customer…');
  try{
    const {customer}=await api('/api/operations/customers',payload);
    if(epoch!==profileEpoch)return;
    $('customer-query').value=customer.code;renderCustomerResults([customer]);show('customer-new',false);
    selectCustomer(customer);message('customer-search-message','Customer registered successfully.');
  }catch(error){
    customerError(error,epoch,'customer-create-message');
    // A failed network response can follow a successful commit. Require a new
    // search before another attempt rather than encouraging duplicate records.
    if(epoch===profileEpoch&&error.status!==400){
      $('customer-create').reset();show('customer-create-panel',false);show('customer-new',false);
      $('customer-query').value=payload.email||payload.phone||payload.name;
      message('customer-search-message','Registration not confirmed. Search again before creating another customer.');
    }
  }finally{if(epoch===profileEpoch)customerLock(false);}
});
async function checkSession(){
  const epoch=profileEpoch;
  try{
    const {actor:current,features}=await api('/api/auth/session');
    if(epoch!==profileEpoch)return;
    if(!actor)showActor(current,features);
    else if(current.id!==actor.id||current.role!==actor.role||customerEnabled!==(features?.customers===true)){clearPrivate();showActor(current,features);}
  }catch(e) {
    if(epoch!==profileEpoch)return;
    if(e.status===401)signedOut(actor?describe(e):'');
    else{clearPrivate();show('loading');message('loading','Development service unavailable. Reload to try again.');}
  }
}
window.addEventListener('focus',()=>{if(actor)checkSession();});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
checkSession();

