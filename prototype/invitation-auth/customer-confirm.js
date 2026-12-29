// Capability-only customer review. The fragment is removed from the address
// bar immediately and all requests use a body, never a URL or browser storage.
const $=id=>document.getElementById(id);
let token=/^#token=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1]??'';
history.replaceState(null,'',location.pathname);
const status=text=>{$('confirmation-message').textContent=text;};
const labels={name:'Customer / company',email:'Email address',phone:'Telephone',kind:'Account classification',customerType:'Customer type',contactPerson:'Contact person',province:'Province',deliveryAddress:'Delivery / site address',billingAddress:'Billing address'};
let busy=false;
async function request(action,body){
  const response=await fetch('/api/operations/customers/confirm/'+action,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'
  });
  if(!response.ok)throw Error('Confirmation unavailable');
  return response.json();
}
function clearReview(){
  token='';$('confirmation-review').hidden=true;
  $('confirmation-code').textContent='';$('confirmation-changes').replaceChildren();
}
async function review(){
  if(!token){status('This confirmation link is missing, invalid, expired or already used. Contact Head Office.');return;}
  try{
    const data=await request('review',{token});
    $('confirmation-code').textContent=data.customerCode;
    for(const change of data.changes){
      const row=document.createElement('tr');
      for(const value of [labels[change.field]??'Customer detail',change.before||'—',change.after||'—']){
        const td=document.createElement('td');td.textContent=value;row.append(td);
      }
      $('confirmation-changes').append(row);
    }
    $('confirmation-review').hidden=false;status('Please check the proposed details.');
  }catch{clearReview();status('This confirmation link is unavailable, expired or already used. Contact Head Office.');}
}
async function decide(decision){
  if(busy||!token)return;
  if(!confirm(decision==='approve'?'Approve these changes to your customer record?':'Reject these changes and retain your current details?'))return;
  busy=true;$('approve').disabled=true;$('reject').disabled=true;
  try{
    const result=await request('decision',{token,decision});
    clearReview();status(result.confirmationStatus==='approved'?'Thank you. Your changes were approved and saved.':'Your changes were rejected. Your existing details remain unchanged.');
  }catch{
    clearReview();status('The decision could not be confirmed. Contact Head Office before attempting another change.');
  }
}
$('approve').addEventListener('click',()=>decide('approve'));
$('reject').addEventListener('click',()=>decide('reject'));
window.addEventListener('hashchange',()=>{if(location.hash)location.reload();});
window.addEventListener('pageshow',event=>{if(event.persisted){clearReview();status('Reopen your original confirmation link to review its current status.');}});
review();
