// Approved-account receiving client. All authorisation and stock checks are server-side.
export function createReceivingUI({api,onSessionError}){
 const $=id=>document.getElementById(id),panel=$('receiving-panel'),adminBox=$('receiving-admin'),list=$('receiving-assignments'),msg=$('receiving-message'),query=$('receiving-query'),refresh=$('receiving-refresh');
 let enabled=false,admin=false,epoch=0,busy=false;let requestCache=new Map();
 const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 const add=(parent,tag,text)=>{const n=el(tag,text);parent.append(n);return n;};
 const field=(form,label,type='text',required=true)=>{const l=add(form,'label',label),n=el(type==='textarea'?'textarea':'input');if(type!=='textarea')n.type=type;n.required=required;l.append(n);return n;};
 const select=(form,label,options)=>{const l=add(form,'label',label),s=el('select');s.required=true;l.append(s);for(const [value,title] of options){const o=el('option',title);o.value=value;s.append(o);}return s;};
 const box=(parent,heading)=>{const section=add(parent,'section');section.className='panel';add(section,'h3',heading);return section;};
 const confirmation=(form,label)=>field(form,label,'checkbox');
 const serials=n=>n.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
 const message=s=>{msg.textContent=s;};
 function controls(){for(const n of panel.querySelectorAll('button,input,select,textarea'))n.disabled=busy;}
 const call=(route,payload)=>api('/api/operations/receiving/'+route,payload);
 function error(e){if(e.status===401){onSessionError(e);return;}message('Receiving request not completed: '+(e.code||'SERVICE_UNAVAILABLE')+'. Check the details and refresh if necessary.');}
 async function run(work){if(!enabled||busy)return;const mine=epoch;busy=true;controls();try{await work(mine);}catch(e){if(mine===epoch)error(e);}finally{if(mine===epoch){busy=false;controls();}}}
 function submit(form,label,route,payload){
   const b=add(form,'button',label);b.type='submit';
   form.addEventListener('submit',event=>{event.preventDefault();run(async mine=>{
     message('Saving receiving record…');const p=payload(),key=route+JSON.stringify(p);
     if(!requestCache.has(key))requestCache.set(key,crypto.randomUUID());
     const r=await call(route,{...p,requestId:requestCache.get(key)});
     if(mine!==epoch)return;requestCache.delete(key);
     await load(mine);
     if(mine===epoch)message(r.receipt?.status==='Held'?'Receipt recorded and held for Head Office review. No custody posted.':route==='record'?'Receipt confirmed and custody recorded.':'Receiving record saved.');
   });});
 }
 function makeAdmin(data){
   adminBox.replaceChildren();adminBox.hidden=!admin;if(!admin)return;
   const lbox=box(adminBox,'Approved receiving locations'),lf=add(lbox,'form');
   const code=field(lf,'Location code'),name=field(lf,'Location name'),receiver=select(lf,'Authorised receiver',data.receivers.map(r=>[r.id,r.name+' · '+r.role]));
   code.pattern='[A-Z0-9][A-Z0-9-]{1,39}';code.maxLength=40;name.maxLength=160;
   const check=confirmation(lf,'I confirm this is an authorised receiving location');
   submit(lf,'Create receiving location','location',()=>({code:code.value,name:name.value,receiverId:receiver.value,confirmed:check.checked}));
   if(data.locations.length)add(lbox,'p',data.locations.map(x=>x.code+' — '+x.name).join(' • '));
   const abox=box(adminBox,'Assign dispatched purchase order line');
   if(!data.sources.length||!data.locations.length)add(abox,'p','No matching unassigned dispatched lines or approved locations.');
   else {
     const af=add(abox,'form'),source=select(af,'Dispatched line',data.sources.map(x=>[x.lineReference,x.poReference+' · '+x.salesCode+' · '+x.description+' · available '+x.unassignedQuantity]));
     const location=select(af,'Receiving location',data.locations.map(x=>[x.id,x.code+' — '+x.name]));
     const qty=field(af,'Assigned quantity','number');qty.min='1';qty.step='1';qty.value='1';
     function limit(){qty.max=String(data.sources.find(x=>x.lineReference===source.value)?.unassignedQuantity??1);}source.addEventListener('change',limit);limit();
     const evidence=field(af,'Assignment evidence'),confirm=confirmation(af,'I confirm the supplier delivery destination and quantity');
     submit(af,'Assign receiving','assign',()=>({lineReference:source.value,locationId:location.value,quantity:Number(qty.value),evidence:evidence.value,confirmed:confirm.checked}));
   }
   const ex=add(adminBox,'button','Export private receiving registers');ex.type='button';
   ex.addEventListener('click',()=>run(async mine=>{const r=await call('export',{});if(mine!==epoch)return;for(const [key,file] of [['locationsCsv','V7_Stock_Locations.csv'],['assignmentsCsv','V7_Receiving_Assignments.csv'],['receiptsCsv','V7_Goods_Receipts.csv'],['custodyCsv','V7_Stock_Custody.csv']]){const url=URL.createObjectURL(new Blob([r[key]],{type:'text/csv;charset=utf-8'}));const a=el('a');a.href=url;a.download=file;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}message('Private receiving register exports prepared.');}));
 }
 function makeAssignment(a){
   const card=box(list,a.reference+' · '+a.salesCode+' — '+a.description);
   add(card,'p',a.locationCode+' — '+a.locationName+' | '+a.status+' | Assigned '+a.quantity+' · confirmed '+a.confirmedQuantity+' · outstanding '+a.outstandingQuantity);
   if(admin)add(card,'p','Authorised purchase order: '+a.poReference);
   if(a.serialRequired)add(card,'p','Serial numbers required for every accepted unit.');
   for(const r of a.receipts){
     const record=box(card,r.reference+' · '+r.status);
     add(record,'p',r.receivedDate+' · '+r.method+' · '+r.courier+' '+r.waybill+' · reported '+r.receivedQuantity+' · confirmed '+r.confirmedQuantity);
     if(r.serials.length)add(record,'p','Reported serials: '+r.serials.join(', '));
     if(r.holdReason)add(record,'p','Initial exception: '+r.holdReason);
     if(admin&&r.status==='Held'){
       const f=add(record,'form');const decision=select(f,'Resolution decision',[['Confirm matched units','Confirm matched units'],['Reject / return review','Reject / return review']]);
       const qty=field(f,'Accepted quantity','number');qty.min='0';qty.max=String(Math.min(r.receivedQuantity,a.outstandingQuantity));qty.step='1';qty.value=String(Math.min(r.receivedQuantity,a.outstandingQuantity));
       const s=field(f,'Confirmed serials (one per line)','textarea',false);const evidence=field(f,'Resolution evidence');const confirm=confirmation(f,'I confirm the verified units and exception decision');
       decision.addEventListener('change',()=>{if(decision.value==='Reject / return review'){qty.value='0';s.value='';}});
       submit(f,'Resolve receiving exception','resolve',()=>({id:r.id,decision:decision.value,acceptedQuantity:Number(qty.value),serials:serials(s),evidence:evidence.value,confirmed:confirm.checked}));
     }
   }
   if(a.outstandingQuantity>0&&a.status!=='Held for Head Office'){
     const f=add(card,'form'),date=field(f,'Received date','date');date.min=a.dispatchedDate;
     const note=field(f,'Delivery note reference'),method=select(f,'Delivery method',[['Courier','Courier'],['Hand delivery','Hand delivery'],['Collection','Collection']]);
     const courier=field(f,'Courier provider'),waybill=field(f,'Waybill / handover reference');
     method.addEventListener('change',()=>{courier.required=method.value==='Courier';if(!courier.required)courier.value='';});
     const qty=field(f,'Reported quantity','number');qty.min='0';qty.max='1000';qty.step='1';qty.value=String(a.outstandingQuantity);
     const condition=select(f,'Reported condition',['Matched','Shortage','Damaged','Incorrect item','Excess','Serial discrepancy','Other discrepancy'].map(x=>[x,x]));
     const s=field(f,'Reported serials (one per line)','textarea',false),evidence=field(f,'Receipt evidence reference'),confirm=confirmation(f,'I confirm that this is my actual physical receipt report');
     submit(f,'Record goods received','record',()=>({id:a.id,receivedDate:date.value,deliveryNote:note.value,method:method.value,courier:courier.value,waybill:waybill.value,receivedQuantity:Number(qty.value),condition:condition.value,serials:serials(s),evidence:evidence.value,confirmed:confirm.checked}));
   }
 }
 async function load(mine){const data=await call('queue',{query:query.value});if(mine!==epoch)return;makeAdmin(data);list.replaceChildren();
   if(!data.assignments.length)add(list,'p','No receiving assignments found.');for(const a of data.assignments)makeAssignment(a);
   if(data.more)add(list,'p','Showing the first 100 results. Narrow the search for older assignments.');
 }
 refresh.addEventListener('click',()=>run(async mine=>{await load(mine);if(mine===epoch)message('Receiving queue refreshed.');}));
 function reset(visible,isAdmin){epoch++;enabled=visible;admin=isAdmin;busy=false;requestCache=new Map();panel.hidden=!enabled;adminBox.hidden=true;adminBox.replaceChildren();list.replaceChildren();query.value='';message('');controls();}
 return {reset};
}
