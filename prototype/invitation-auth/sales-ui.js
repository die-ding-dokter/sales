// Development only. All persistence, product eligibility, prices and attribution
// are enforced by the server; browser state is cleared on selection/account change.
import { createQuoteUI } from './quote-ui.js';
const $=id=>document.getElementById(id);
const show=(id,on=true)=>{$(id).hidden=!on;};
const msg=(id,value='')=>{$(id).textContent=value;};
const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
const categories=['Laptop','Desktop','Monitor','Accessories','Software','Service','Other'];
const conditions=['New','Refurbished','Used','Not applicable'];
const rand=cents=>new Intl.NumberFormat('en-ZA',{style:'currency',currency:'ZAR'}).format(cents/100);
const errorText={
  STALE_CUSTOMER_VERSION:'Confirmed customer details changed. Re-select the customer and save a new needs assessment.',
  CUSTOMER_REVIEW_REQUIRED:'Head Office must resolve the earlier customer amendment first.',
  STALE_CATALOGUE:'The catalogue changed. Search again before generating a proposal.',
  PRODUCT_SELECTION_CHANGED:'A selected product has expired or is no longer available. Search again.',
  INVALID_CATALOGUE:'CSV rejected. Check the exact safe export headers, unique sales codes, prices, categories and dates. The previous catalogue was retained.',
  INVALID_SALES_REQUEST:'Check the required fields, prices and quantities.',
  REQUEST_REUSED:'This request was already used for a different record. Refresh saved history.',
  FORBIDDEN:'You do not have permission for this action.'
};
export function createSalesUI({api,onSessionError}){
  let epoch=0,accountEpoch=0,isAdmin=false,exportURLs=[],customer=null,needs=null,version=0,cart=new Map(),busy=false,publishBusy=false,publishVersion=null,proposal=null,needsRequest=null,proposalRequest=null;
  const call=(name,data)=>api('/api/operations/'+name,data);
  const quoteUI=createQuoteUI({call,onSessionError});
  const report=(id,e)=>{msg(id,errorText[e.code]??'Request was not completed. Refresh saved history or try again.');if(e.status===401)onSessionError(e);};
  function options(id,values,first){$(id).replaceChildren(new Option(first,''),...values.map(x=>new Option(x,x)));}
  options('needs-category',categories,'Any category');options('needs-condition',conditions,'Any condition');options('product-category',categories,'All categories');
  function lock(on){busy=on;for(const n of $('sales-workspace').querySelectorAll('button,input,select,textarea'))n.disabled=on;if(!on)$('proposal-create').disabled=cart.size===0;}
  function clearExports(){for(const url of exportURLs)URL.revokeObjectURL(url);exportURLs=[];$('proposal-export-links').replaceChildren();}
  function clearPreview(){quoteUI.reset();proposal=null;clearExports();show('proposal-preview',false);show('proposal-export',false);$('proposal-content').replaceChildren();}
  function resetSelection(){
    needs=null;version=0;cart.clear();needsRequest=null;proposalRequest=null;clearPreview();
    $('needs-form').reset();$('product-search').reset();$('product-results').replaceChildren();$('sales-history-results').replaceChildren();$('proposal-lines').replaceChildren();
    for(const id of ['sales-message','sales-customer','assessment-summary','product-message','proposal-total'])msg(id);
    show('sales-products',false);lock(false);show('sales-workspace',false);
  }
  function select(c){epoch++;customer=c;resetSelection();if(c){show('sales-workspace');msg('sales-customer',c.code+' · '+c.name);}}
  function resetAccount(admin){accountEpoch++;isAdmin=admin;select(null);publishVersion=null;publishBusy=false;$('catalogue-publish').reset();$('catalogue-file').disabled=false;$('catalogue-publish').querySelector('button').disabled=false;$('catalogue-refresh').disabled=false;msg('catalogue-status');msg('catalogue-publish-message');show('catalogue-publisher',admin);}
  async function checkCatalogue(){
    const e=accountEpoch;const result=await call('catalogue/status',{});
    if(e!==accountEpoch)return null;
    publishVersion=result.version;msg('catalogue-status',result.version?'Snapshot '+result.version+' · '+result.current+' current products of '+result.count+' published':'No catalogue published yet.');return result;
  }
  $('catalogue-refresh').onclick=async()=>{if(publishBusy)return;const e=accountEpoch;try{await checkCatalogue();}catch(err){if(e===accountEpoch)report('catalogue-publish-message',err);}};
  $('catalogue-publish').onsubmit=async ev=>{
    ev.preventDefault();if(publishBusy)return;
    const file=$('catalogue-file').files[0];if(!file||file.size>800000){msg('catalogue-publish-message','Choose a CSV under 800 KB.');return;}
    publishBusy=true;$('catalogue-file').disabled=true;$('catalogue-publish').querySelector('button').disabled=true;$('catalogue-refresh').disabled=true;const e=accountEpoch;
    try{
      if(publishVersion===null)await checkCatalogue();if(e!==accountEpoch)return;
      const csv=await file.text();if(e!==accountEpoch)return;
      const result=await call('catalogue/publish',{csv,expectedVersion:publishVersion});
      if(e!==accountEpoch)return;
      publishVersion=result.version;msg('catalogue-status','Snapshot '+result.version+' · '+result.current+' current products of '+result.count+' published');msg('catalogue-publish-message','Approved catalogue published.');$('catalogue-publish').reset();
    }catch(err){if(e===accountEpoch){report('catalogue-publish-message',err);if(err.code==='STALE_CATALOGUE')publishVersion=null;}}
    finally{if(e===accountEpoch){publishBusy=false;$('catalogue-file').disabled=false;$('catalogue-publish').querySelector('button').disabled=false;$('catalogue-refresh').disabled=false;}}
  };
  function active(n){
    needs=n;version=0;cart.clear();proposalRequest=null;clearPreview();$('product-results').replaceChildren();$('product-search').reset();
    show('sales-products');msg('assessment-summary',n.reference+' · '+n.assessment.requirement);renderCart();
  }
  $('needs-form').oninput=()=>{needsRequest=null;};
  $('needs-form').onsubmit=async ev=>{
    ev.preventDefault();if(!customer||busy)return;const e=epoch;lock(true);msg('sales-message');
    const value=id=>$(id).value.trim();
    const assessment={requirement:value('needs-requirement'),criteria:{category:value('needs-category')||null,brand:value('needs-brand'),condition:value('needs-condition')||null,minRamGB:value('needs-ram')?Number(value('needs-ram')):null,maxUnitBudgetCents:value('needs-budget')?Math.round(Number(value('needs-budget'))*100):null},followUpDate:value('needs-followup')};
    needsRequest??=crypto.randomUUID();
    try{const r=await call('needs/create',{requestId:needsRequest,customerId:customer.id,customerVersion:customer.version,assessment});if(e!==epoch)return;active(r.needs);msg('sales-message','Needs assessment saved.');await search(e);}
    catch(err){if(e===epoch)report('sales-message',err);}
    finally{if(e===epoch)lock(false);}
  };
  async function search(e){
    if(!needs)return;const mode=$('product-mode').value,category=$('product-category').value||null,query=$('product-query').value;
    const r=await call('catalogue/search',{assessmentId:needs.id,mode,category,query});if(e!==epoch)return;
    const changed=version!==0&&version!==r.catalogueVersion;if(changed){cart.clear();proposalRequest=null;renderCart();}
    version=r.catalogueVersion;
    msg('product-message',(changed?'Catalogue changed; previous selections cleared. ':'')+(!version?'Head Office has not published a catalogue yet.':r.items.length? r.items.length+' current products'+(r.more?' (first 100; refine your search)':'')+'. Stock confirmation required.':'No matching current approved products. Try broader criteria or request Head Office assistance.'));
    const list=$('product-results');list.replaceChildren();
    for(const p of r.items){
      const box=node('div',undefined,'sales-product');box.append(node('strong',p.description),node('small',[p.salesCode,p.brand,p.condition,p.specification,p.ramGB===null?'':p.ramGB+' GB RAM',p.storage,p.screenSize].filter(Boolean).join(' · ')),node('span',rand(p.retailCents)+' · '+p.availability+' · valid through '+p.validUntil));
      if(!p.matchesAssessment)box.append(node('small','Outside saved criteria — alternative or add-on.'));
      const b=node('button','Add to proposal','secondary');b.type='button';b.onclick=()=>{if(busy)return;const old=cart.get(p.salesCode);if(old){if(old.quantity<100)old.quantity++;}else if(cart.size<30)cart.set(p.salesCode,{p,quantity:1});proposalRequest=null;renderCart();};box.append(b);list.append(box);
    }
  }
  $('product-search').onsubmit=async ev=>{ev.preventDefault();if(busy||!needs)return;const e=epoch;lock(true);try{await search(e);}catch(err){if(e===epoch)report('product-message',err);}finally{if(e===epoch)lock(false);}};
  function renderCart(){
    const list=$('proposal-lines');list.replaceChildren();let total=0;
    for(const [code,line] of cart){
      const row=node('div',undefined,'sales-line'),q=node('input');q.type='number';q.min='1';q.max='100';q.step='1';q.value=String(line.quantity);q.setAttribute('aria-label','Quantity for '+line.p.description);
      const subtotal=node('span',rand(line.p.retailCents*line.quantity));
      q.onchange=()=>{if(!Number.isInteger(Number(q.value))||Number(q.value)<1||Number(q.value)>100){q.value=String(line.quantity);return;}line.quantity=Number(q.value);proposalRequest=null;renderCart();};
      const remove=node('button','Remove','secondary');remove.type='button';remove.onclick=()=>{cart.delete(code);proposalRequest=null;renderCart();};
      row.append(node('strong',line.p.description),q,subtotal,remove);list.append(row);total+=line.p.retailCents*line.quantity;
    }
    msg('proposal-total',cart.size?'Estimated product total: '+rand(total):'Select at least one product.');
    $('proposal-create').disabled=busy||!cart.size;
  }
  function display(p){
    proposal=p;clearExports();const content=$('proposal-content');content.replaceChildren();
    content.append(node('p','Reference: '+p.reference),node('p','Customer: '+p.customerName+' ('+p.customerCode+')'),node('p','Requirements: '+p.requirement),node('p','Prepared: '+p.createdAt.slice(0,10)+' · Estimate valid through '+p.validUntil));
    const table=node('table'),head=node('thead'),tr=node('tr');for(const s of ['Product / specifications','Qty','Unit estimate','Line estimate'])tr.append(node('th',s));head.append(tr);table.append(head);const body=node('tbody');
    for(const l of p.lines){const row=node('tr');row.append(node('td',[l.description,l.salesCode,l.specification,l.ramGB===null?'':l.ramGB+' GB RAM',l.storage,l.screenSize,l.condition].filter(Boolean).join(' · ')),node('td',String(l.quantity)),node('td',rand(l.retailCents)),node('td',rand(l.lineCents)));body.append(row);}
    table.append(body);content.append(table,node('h3','Total estimate: '+rand(p.totalCents)),node('p',p.freeDeliveryEstimate?'Free delivery estimate (product total above R5,000).':'Delivery to be confirmed in final quotation.'),node('p','This is a proposal, not a final quotation or invoice. Subject to Head Office pricing approval, supplier availability and final delivery confirmation. No stock is reserved.'));
    show('proposal-preview');show('proposal-export',isAdmin);quoteUI.open(p,isAdmin);
  }
  $('proposal-create').onclick=async()=>{
    if(busy||!needs||!cart.size||!version)return;const e=epoch;lock(true);proposalRequest??=crypto.randomUUID();
    try{const r=await call('proposals/create',{requestId:proposalRequest,assessmentId:needs.id,catalogueVersion:version,lines:[...cart].map(([salesCode,x])=>({salesCode,quantity:x.quantity}))});if(e!==epoch)return;display(r.proposal);msg('sales-message','Proposal draft saved. Preview and print when ready.');}
    catch(err){if(e===epoch){report('sales-message',err);if(['STALE_CATALOGUE','PRODUCT_SELECTION_CHANGED'].includes(err.code)){cart.clear();proposalRequest=null;version=0;renderCart();}}}
    finally{if(e===epoch)lock(false);}
  };
  $('proposal-print').onclick=()=>{if(proposal)window.print();};
  $('proposal-export-button').onclick=async()=>{
    if(!isAdmin||!proposal||busy)return;const e=epoch;lock(true);clearExports();
    try{
      const r=await call('sales/export',{id:proposal.id});if(e!==epoch)return;
      for(const [filename,csv] of [['V7_Needs_Assessments.csv',r.needsCsv],['V7_Proposal_Drafts.csv',r.draftCsv]]){
        const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));exportURLs.push(url);
        const link=node('a','Download '+filename);link.href=url;link.download=filename;const wrap=node('p');wrap.append(link);$('proposal-export-links').append(wrap);
      }
    }catch(err){if(e===epoch)report('sales-message',err);}finally{if(e===epoch)lock(false);}
  };
  $('sales-history').onclick=async()=>{
    if(!customer||busy)return;const e=epoch;lock(true);
    try{const [n,p]=await Promise.all([call('needs/list',{id:customer.id}),call('proposals/list',{id:customer.id})]);if(e!==epoch)return;
      const list=$('sales-history-results');list.replaceChildren();
      for(const item of n.needs){const b=node('button',item.reference+' · '+item.assessment.requirement,'secondary');b.type='button';b.onclick=async()=>{if(busy||e!==epoch)return;active(item);lock(true);try{await search(e);}catch(err){if(e===epoch)report('product-message',err);}finally{if(e===epoch)lock(false);}};list.append(b);}
      for(const item of p.proposals){const b=node('button',item.reference+' · '+rand(item.totalCents)+' · Draft','secondary');b.type='button';b.onclick=()=>{if(e===epoch&&!busy)display(item);};list.append(b);}
      if(!n.needs.length&&!p.proposals.length)list.append(node('p','No saved assessments or drafts.'));
      if(n.more||p.more)list.append(node('p','Showing the latest 50 of each record type.'));
    }catch(err){if(e===epoch)report('sales-message',err);}finally{if(e===epoch)lock(false);}
  };
  return {select,resetAccount};
}
