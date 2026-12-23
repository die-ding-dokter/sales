// Development browser client. Authorization always comes from the server.
const $ = id => document.getElementById(id);
const show = (id, visible=true) => { $(id).hidden = !visible; };
let actor=null, invitation='', generation=0, profileEpoch=0, busy=false, gisPromise;
let pendingInviteUserId=null;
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
function clearInvite(){
  pendingInviteUserId=null;$('invite-link').value='';message('invite-description');show('invite-panel',false);
}
function clearPrivate(){
  profileEpoch++;actor=null;clearInvite();$('users').replaceChildren();$('audit').replaceChildren();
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
function showActor(value){
  generation++;profileEpoch++;actor=value;busy=false;$('google-button').replaceChildren();
  $('invitation').value='';show('login',false);show('loading',false);show('logout');show('workspace');
  const admin=value.role==='head-office';
  message('workspace-heading',admin?'Head Office':'Associate');
  message('whoami',value.name+' · '+value.email);message('role',admin?'Administrator':'Associate');
  message('territories',value.territories.join(', ')||'None assigned');
  show('admin',admin);show('associate',!admin);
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
async function checkSession(){
  const epoch=profileEpoch;
  try{
    const {actor:current}=await api('/api/auth/session');
    if(epoch!==profileEpoch)return;
    if(!actor)showActor(current);
    else if(current.id!==actor.id||current.role!==actor.role){clearPrivate();showActor(current);}
  }catch(e) {
    if(epoch!==profileEpoch)return;
    if(e.status===401)signedOut(actor?describe(e):'');
    else{clearPrivate();show('loading');message('loading','Development service unavailable. Reload to try again.');}
  }
}
window.addEventListener('focus',()=>{if(actor)checkSession();});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
checkSession();
