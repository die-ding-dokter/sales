import {renderDocument} from './quote-ui.js';
const $=id=>document.getElementById(id);
let token=/^#token=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1]??'',busy=false;
history.replaceState(null,'',location.pathname);
const status=value=>{$('response-message').textContent=value;};
const clear=()=>{token='';$('response-review').hidden=true;$('response-document').replaceChildren();$('response-form').reset();};
async function request(action,body){
  const response=await fetch('/api/operations/quotes/respond/'+action,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'
  });
  if(!response.ok)throw Error('Quotation unavailable');
  return response.json();
}
async function review(){
  if(!token){status('This quotation link is invalid, expired or already used. Contact Head Office.');return;}
  try{const r=await request('review',{token});renderDocument($('response-document'),r.document);$('response-review').hidden=false;status('Review the quotation carefully before responding.');}
  catch{clear();status('This quotation link is unavailable, expired or already used. Contact Head Office.');}
}
$('response-form').onsubmit=async ev=>{
  ev.preventDefault();if(busy||!token)return;
  const decision=ev.submitter?.value,contact=$('response-contact').value.trim();
  if(!['Accepted','Declined'].includes(decision)||!contact)return;
  if(!confirm(decision==='Accepted'?'Accept this exact quotation? Acceptance does not confirm payment or stock.':'Decline this quotation?'))return;
  busy=true;for(const button of $('response-form').querySelectorAll('button'))button.disabled=true;
  try{const r=await request('decision',{token,decision,contact});clear();status(r.status==='Accepted'?'Thank you. Your acceptance has been recorded. Await payment instructions from Die Ding Dokter.':'Your decision to decline has been recorded.');}
  catch{clear();status('Your response could not be confirmed. Contact Head Office before retrying.');}
};
window.addEventListener('hashchange',()=>{if(location.hash)location.reload();});
window.addEventListener('pageshow',event=>{if(event.persisted){clear();status('Reopen the original link to check current quotation status.');}});
review();
