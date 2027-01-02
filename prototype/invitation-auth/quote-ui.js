import {createOrderUI} from './order-ui.js';
const $=id=>document.getElementById(id);
const show=(id,visible=true)=>{$(id).hidden=!visible;};
const text=(id,value='')=>{$(id).textContent=value;};
const el=(tag,value,cls)=>{const n=document.createElement(tag);if(value!==undefined)n.textContent=value;if(cls)n.className=cls;return n;};
const rand=cents=>new Intl.NumberFormat('en-ZA',{style:'currency',currency:'ZAR'}).format(cents/100);
const dateNow=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const errorMessages={
  STALE_QUOTE:'The quotation changed. Reopen the proposal and review its current state.',
  STALE_CATALOGUE:'Head Office catalogue changed. Reopen the proposal and recheck its products.',
  QUOTE_PREVIEW_CHANGED:'The review changed after preview. Recalculate before approval.',
  PRODUCT_SELECTION_CHANGED:'Product specifications changed. Prepare a fresh proposal.',
  QUOTE_NOT_ACTIONABLE:'This quotation is no longer available for a decision. Check its status.',
  ASSESSMENT_ALREADY_ACCEPTED:'Another quotation for this needs assessment was already accepted.',
  STALE_CUSTOMER_VERSION:'Confirmed customer details changed. Reopen the customer and prepare a new proposal.',
  CUSTOMER_REVIEW_REQUIRED:'Customer confirmation requires Head Office review.',
  INVALID_QUOTE_REQUEST:'Check all required fields and amounts.',
  FORBIDDEN:'This action is restricted to the authorised account.',
  DELIVERY_NOT_CONFIGURED:'The development email sender is not configured. Use the printable quote and record actual customer evidence.',
  NO_RECORDED_EMAIL:'No confirmed customer email. Record a verified offline response.',
  DELIVERY_IN_PROGRESS:'Delivery is still in progress. Reopen the quote later.',
  INVALID_DECISION_DATE:'Decision date must fall between issue and today, within quotation validity.',
  QUOTE_REVIEW_BLOCKED:'Review blocked. Check the private pricing, stock, classification, dates, commission and delivery evidence.'
};
function money(value){return Math.round(Number(value)*100);}
function field(parent,label,type,value='',options=[],attrs={}){
  const box=el('div'),lab=el('label',label),input=el(type==='select'?'select':'input');
  if(type==='select')input.replaceChildren(...options.map(x=>new Option(x,x)));
  else input.type=type;
  Object.assign(input,attrs);input.value=value;lab.append(input);box.append(lab);parent.append(box);return input;
}
export function renderDocument(target,d){
  target.replaceChildren(el('p','Quotation reference: '+d.reference),el('p','Customer: '+d.customerName+' ('+d.customerCode+')'),
    el('p','Issued: '+d.issuedDate+' · Valid through '+d.validUntil));
  const table=el('table'),head=el('thead'),header=el('tr');for(const v of ['Product / specifications','Qty','Unit retail','Line retail'])header.append(el('th',v));head.append(header);table.append(head);const body=el('tbody');
  for(const l of d.lines){const row=el('tr');for(const v of [[l.description,l.salesCode,l.specification,l.ramGB===null?'':l.ramGB+' GB RAM',l.storage,l.screenSize,l.condition].filter(Boolean).join(' · '),String(l.quantity),rand(l.retailCents),rand(l.lineCents)])row.append(el('td',v));body.append(row);}
  for(const item of d.labour??[]){const row=el('tr');for(const v of ['Labour · '+item.description,'1',rand(item.amountCents),rand(item.amountCents)])row.append(el('td',v));body.append(row);}
  table.append(body);target.append(table,el('p','Standard products: '+rand(d.standardCents)),el('p','Approved reduction: '+rand(d.discountCents)),el('p','Products after reductions: '+rand(d.productTotalCents)),el('p','Delivery: '+(d.deliveryMode==='Collection'?'Collection':d.freeDelivery?'Free courier delivery':rand(d.deliveryChargeCents))),el('p','VAT: '+rand(d.vatCents)),el('h3','Amount payable: '+rand(d.totalCents)),el('p','Quotation valid through the stated date. Supplier availability must be reconfirmed before purchasing. Acceptance does not constitute payment or reserve stock. Contact Die Ding Dokter to arrange payment and fulfilment.'));
}
export function createQuoteUI({call,onSessionError}){
  let epoch=0,proposal=null,admin=false,quote=null,context=null,reviewInputs=[],preview=null,busy=false,urls=[];
  const orderUI=createOrderUI({call,onSessionError});
  const revoke=()=>{urls.forEach(url=>URL.revokeObjectURL(url));urls=[];$('quote-export-links').replaceChildren();};
  const message=e=>{text('quote-message',errorMessages[e.code]??'Request not completed. Refresh the saved proposal before retrying.');if(e.status===401)onSessionError(e);};
  const lock=on=>{busy=on;for(const b of $('quote-workflow').querySelectorAll('button,input,select,textarea'))b.disabled=on;};
  const labourRows=[];
  const clear=()=>{labourRows.length=0;$('revision-choice')?.remove();$('ticket-list')?.remove();orderUI.reset();revoke();preview=null;context=null;reviewInputs=[];$('quote-review-lines').replaceChildren();$('formal-quote-content').replaceChildren();$('quote-calculation').replaceChildren();$('quote-request-form').reset();$('quote-decision-form').reset();$('quote-review-form').reset();for(const id of ['quote-status','quote-message','quote-delivery-status','quote-personal-commission'])text(id);for(const id of ['quote-request-form','quote-review-form','quote-review-result','formal-quote-document','quote-controls','quote-decision-form','quote-export-button','quote-send','quote-cancel'])show(id,false);};
  function reset(){epoch++;proposal=null;quote=null;clear();show('quote-workflow',false);lock(false);}
  async function open(p,isAdmin){reset();proposal=p;admin=isAdmin;show('quote-workflow');const e=epoch;lock(true);text('quote-status','Checking formal quotation status…');try{const r=await call('quotes/for-proposal',{id:p.id});if(e!==epoch)return;render(r);}catch(err){if(e===epoch)message(err);}finally{if(e===epoch)lock(false);}}
  function render(r){
    clear();quote=r.quote;context=r.reviewContext;
    if(!quote){
      if(r.eligible?.length){
        const box=el('fieldset');box.id='revision-choice';box.append(el('legend','Replace an issued or accepted quotation'));
        const src=field(box,'Existing quotation','select','',r.eligible.map(x=>x.reference+" · "+x.status));src.selectedIndex=0;
        const reason=field(box,'Reason for revision','text');
        const btn=el('button','Withdraw selected quote and request revision');btn.type='button';
        btn.onclick=()=>run(async e=>{const original=r.eligible[src.selectedIndex];if(!reason.value.trim()){text('quote-message','Enter a revision reason.');return;}
          const accepted=original.status==='Accepted';
          if(accepted&&!window.confirm('Cancel the accepted quotation and request a new one? Linked payments, supplier orders or tickets require Head Office approval. Confirm only after reviewing those commitments.'))return;
          await call('quotes/revise',{...(accepted?{cancelAccepted:true}:{}),id:original.id,version:original.version,proposalId:proposal.id,reason:reason.value});if(e===epoch)await refresh(e);});
        box.append(btn);$('quote-request-form').append(box);
      }

      text('quote-status','No formal quote requested yet.');show('quote-request-form');show('quote-waiver-field',r.canRequestWaiver);text('quote-request-button','Request formal quotation');return;
    }
    text('quote-status',quote.reference+' · '+quote.status+' — '+quote.nextStep);
    if(quote.response)text('quote-status',quote.reference+' · '+quote.status+' on '+quote.response.date+' ('+quote.response.channel+') — '+quote.nextStep);
    show('quote-controls');show('quote-export-button',admin);show('quote-cancel',admin&&['Requested','Issued','Expired'].includes(quote.status));show('quote-send',admin&&quote.status==='Issued');
    text('quote-delivery-status','Decision link: '+quote.deliveryStatus+(quote.status==='Issued'?' · no automatic payment release':''));
    if(quote.status==='Requested'){
      if(quote.canRequestWaiver){show('quote-request-form');show('quote-waiver-field');$('quote-waiver').value=String((quote.myRequestedWaiverCents??0)/100);text('quote-request-button','Update own waiver request');}
      if(admin&&context){
        show('quote-review-form');
        const add=el('button','Add labour');add.type='button';$('quote-review-lines').append(add);
        add.onclick=()=>{
          const wrap=el('fieldset');wrap.append(el('legend','Labour item'));
          const description=field(wrap,'Work description','text','',[],{required:true,maxLength:200});
          const amount=field(wrap,'Charge (R)','number','',[],{required:true,min:0.01,step:0.01});
          const technician=field(wrap,'Assigned technician','select');technician.append(new Option('Unassigned',''),...(r.technicians??[]).map(x=>new Option(x.name,x.id)));
          const rate=field(wrap,'Agreement','select','Standard',['Standard','SLA']);
          const equipment=field(wrap,'Equipment needed','select','Yes',['Yes','No']);
          const read=()=>({description:description.value,amountCents:money(amount.value),technicianId:technician.value||null,sla:rate.value==='SLA',needsEquipment:equipment.value==='Yes'});
          labourRows.push(read);const remove=el('button','Remove labour');remove.type='button';remove.onclick=()=>{labourRows.splice(labourRows.indexOf(read),1);wrap.remove();$('quote-review-form').oninput();};wrap.append(remove);add.before(wrap);$('quote-review-form').oninput();
        };

        $('quote-owner-waiver').value=String((quote.myRequestedWaiverCents??0)/100);
        $('quote-second').replaceChildren(new Option('No split',''),...context.associates.map(a=>new Option(a.name,a.id)));
        for(const l of proposal.lines){
          const p=context.products.find(x=>x.salesCode.toUpperCase()===l.salesCode.toUpperCase());
          const wrap=el('fieldset'),legend=el('legend',l.salesCode+' — '+l.description+' × '+l.quantity);wrap.append(legend);
          wrap.append(el('p',p?'Current approved retail: '+rand(p.retailCents)+' (proposal '+rand(l.retailCents)+')':'Product missing from current catalogue. Refresh approved catalogue.'));
          const grid=el('div',undefined,'sales-fields');wrap.append(grid);
          const classDefault=p?.category==='Laptop'?(p.condition==='New'?'New laptop':'Refurbished laptop'):p?.category==='Desktop'?'Desktop/other system':'Hardware/accessory';
          const feed=p?new Date(Date.parse(p.validUntil+'T00:00:00Z')-7*86400000).toISOString().slice(0,10):'';
          const inputs={
            salesCode:l.salesCode,
            supplierCode:field(grid,'Supplier code','text','',[],{required:true,maxLength:12}),supplierSku:field(grid,'Supplier SKU','text','',[],{required:true,maxLength:160}),
            productClass:field(grid,'Reviewed product class','select',classDefault,['New laptop','Refurbished laptop','Desktop/other system','Hardware/accessory']),
            delivery:field(grid,'Supplier delivery treatment','select','Standard',['Standard','Included']),
            cost:field(grid,'Approved supplier cost incl. VAT (R)','number','',[],{min:0.01,step:.01,required:true}),
            stock:field(grid,'Confirmed stock quantity','number','',[],{min:l.quantity,step:1,required:true}),
            feedDate:field(grid,'Supplier feed date','date',feed,[],{required:true}),
            reviewDate:field(grid,'HO verified price date','date',p?.lastUpdated??'',[],{required:true}),
            markup:field(grid,'Approved markup override % (optional)','number','',[],{min:0,max:100,step:.01}),
            stockEvidence:field(grid,'Fresh stock confirmation reference','text','',[],{required:true,maxLength:300})
          };
          reviewInputs.push(inputs);$('quote-review-lines').append(wrap);
        }
      }
    }
    if(quote.document){
      renderDocument($('formal-quote-content'),quote.document);show('formal-quote-document');
      text('quote-personal-commission','Your approved commission: '+rand(quote.myPayoutCents??0));
    }
    if(quote.status==='Accepted'&&quote.document?.labour?.length){
      const box=el('section');box.id='ticket-list';$('quote-controls').append(box);
      const id=quote.id;
      const load=async()=>{
        const result=await call('quotes/tickets',{id});if(!box.isConnected)return;
        box.replaceChildren(el('h4','Service tickets'));
        for(const t of result.tickets){
          const group=el('fieldset');box.append(group);group.append(el('legend',t.description),el('p',t.authorised?'Work authorised':'On hold · '+[!t.technicianId?'Unassigned':'',!t.paymentCleared?'Awaiting payment':'',!t.equipmentReady?'Awaiting equipment':''].filter(Boolean).join(' · ')));
          if(admin){const tech=field(group,'Technician','select');tech.append(new Option('Unassigned',''),...r.technicians.map(u=>new Option(u.name,u.id)));tech.value=t.technicianId||'';
            const proof=field(group,'Equipment confirmation (leave blank to hold equipment-dependent work)','text',t.equipment||'');
            const save=el('button','Save assignment');save.type='button';save.onclick=()=>run(async()=>{await call('quotes/assign-ticket',{id:t.id,version:t.version,technicianId:tech.value||null,equipment:proof.value.trim()||null});await load();});group.append(save);}
        }
        const refresh=el('button','Refresh work status');refresh.type='button';refresh.onclick=()=>run(load);box.append(refresh);
      };load().catch(()=>{box.textContent='Ticket status unavailable. Hold work until verified.';});
    }
    show('quote-decision-form',quote.status==='Issued');$('quote-response-date').value=dateNow();
    if(quote.status==='Accepted')void orderUI.open(quote,admin);
  }
  async function refresh(e){const r=await call('quotes/for-proposal',{id:proposal.id});if(e===epoch)render(r);}
  async function run(fn){if(busy||!proposal)return;const e=epoch;lock(true);text('quote-message');try{await fn(e);}catch(err){if(e===epoch)message(err);}finally{if(e===epoch)lock(false);}}
  $('quote-request-form').onsubmit=ev=>{ev.preventDefault();run(async e=>{await call('quotes/request',{proposalId:proposal.id,waiverCents:$('quote-waiver-field').hidden?0:money($('quote-waiver').value)});if(e===epoch){await refresh(e);if(e===epoch)text('quote-message','Quotation request saved.');}});};
  function review(){
    return {id:quote.id,version:quote.version,catalogueVersion:context.catalogueVersion,
      lines:reviewInputs.map(i=>({salesCode:i.salesCode,supplierCode:i.supplierCode.value,supplierSku:i.supplierSku.value,productClass:i.productClass.value,delivery:i.delivery.value,costCents:money(i.cost.value),stock:Number(i.stock.value),feedDate:i.feedDate.value,reviewDate:i.reviewDate.value,markupOverrideBp:i.markup.value===''?null:Math.round(Number(i.markup.value)*100),stockEvidence:i.stockEvidence.value})),
      ownerWaiverCents:money($('quote-owner-waiver').value),secondAssociateId:$('quote-second').value||null,secondAllocationCents:money($('quote-split').value),secondWaiverCents:money($('quote-second-waiver').value),companyReductionCents:money($('quote-company-reduction').value),deliveryMode:$('quote-delivery-mode').value,deliveryChargeCents:money($('quote-delivery-charge').value),labour:labourRows.map(read=>read()),approvalEvidence:$('quote-approval-evidence').value};
  }
  $('quote-review-form').oninput=()=>{preview=null;show('quote-review-result',false);};
  $('quote-review-form').onsubmit=ev=>{ev.preventDefault();run(async e=>{const payload=review(),r=await call('quotes/preview',payload);if(e!==epoch)return;preview={payload,digest:r.previewDigest};const q=r.snapshot.quote;
    $('quote-calculation').replaceChildren(el('h4','Review before issue'),el('p','Proposal estimate '+rand(r.proposalEstimateCents)+' → standard retail '+rand(q.standardCents)),el('p','Landed cost '+rand(q.landedCents)+' (reserve '+rand(q.reserveCents)+')'),el('p','Commission pool '+rand(q.commissionPoolCents)+' · owner allocation '+rand(q.ownerAllocationCents)+' · second allocation '+rand(q.secondAllocationCents)),el('p','Final payouts '+rand(q.payouts.reduce((s,x)=>s+x.payoutCents,0))+' · retained product profit '+rand(q.retainedCents)),el('h3','Final quote '+rand(q.totalCents)),el('p','Issued today · valid through '+q.validUntil));show('quote-review-result');});};
  $('quote-approve').onclick=()=>{if(!preview||!confirm('Issue this exact quotation and lock its prices and allocation?'))return;run(async e=>{await call('quotes/approve',{review:preview.payload,previewDigest:preview.digest});if(e===epoch){await refresh(e);if(e===epoch)text('quote-message','Formal quotation issued and locked.');}});};
  $('quote-decision-form').onsubmit=ev=>{ev.preventDefault();if(!confirm('Record this actual customer decision?'))return;run(async e=>{await call('quotes/decision',{id:quote.id,version:quote.version,decision:$('quote-decision').value,channel:$('quote-channel').value,contact:$('quote-contact').value,evidence:$('quote-response-evidence').value,decisionDate:$('quote-response-date').value});if(e===epoch){await refresh(e);if(e===epoch)text('quote-message','Customer decision recorded.');}});};
  $('quote-cancel').onclick=()=>{if(!confirm('Cancel this quotation?'))return;run(async e=>{await call('quotes/cancel',{id:quote.id,version:quote.version});if(e===epoch)await refresh(e);});};
  $('quote-send').onclick=()=>{if(!confirm('Send a private decision link to the current recorded customer email?'))return;run(async e=>{await call('quotes/send',{id:quote.id,version:quote.version});if(e===epoch)await refresh(e);});};
  $('quote-export-button').onclick=()=>run(async e=>{const r=await call('quotes/export',{id:quote.id});if(e!==epoch)return;revoke();for(const [name,contents] of [['Formal_Quotations.csv',r.summaryCsv],['V7_Formal_Quotes.csv',r.registerCsv],['V7_Locked_Quote_Lines.csv',r.linesCsv]]){const url=URL.createObjectURL(new Blob([contents],{type:'text/csv;charset=utf-8'}));urls.push(url);const a=el('a','Download '+name);a.href=url;a.download=name;const p=el('p');p.append(a);$('quote-export-links').append(p);}});
  $('quote-print').onclick=()=>{document.body.classList.add('print-formal-quote');try{window.print();}finally{document.body.classList.remove('print-formal-quote');}};
  return {reset,open};
}
