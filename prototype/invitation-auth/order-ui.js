// Order/invoice and verified-receipt UI. Server remains the authority.
const $=id=>document.getElementById(id);
const show=(id,on=true)=>{$(id).hidden=!on;};
const set=(id,t='')=>{$(id).textContent=t;};
const el=(tag,t)=>{const n=document.createElement(tag);if(t!==undefined)n.textContent=t;return n;};
const money=c=>new Intl.NumberFormat('en-ZA',{style:'currency',currency:'ZAR'}).format(c/100);
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
export function createOrderUI({call,onSessionError}){
  let epoch=0,quote=null,order=null,admin=false,busy=false,urls=[];
  const links=()=>{urls.forEach(u=>URL.revokeObjectURL(u));urls=[];$('order-exports').replaceChildren();};
  function reset(){epoch++;quote=null;order=null;busy=false;links();$('order-credit-form').reset();$('order-receipts').replaceChildren();$('order-document-content').replaceChildren();for(const id of ['order-status','order-message','order-document-title'])set(id);for(const id of ['order-stage','order-issue','order-invoice','order-credit-form','order-export','order-document'])show(id,false);}
  function fail(e){set('order-message',({CUSTOMER_REVIEW_REQUIRED:'Customer details changed or require confirmation. Head Office must review before invoicing.',STALE_QUOTE:'Quotation changed; reopen the saved proposal.',STALE_ORDER:'Order updated. Refresh before verifying another credit.',DUPLICATE_BANK_CREDIT:'That bank credit is already recorded. Investigate the duplicate.',OVERPAYMENT_REVIEW_REQUIRED:'Overpayment or already paid. Hold for Head Office reconciliation.',INVALID_CREDIT_DATE:'Credit date must be between acceptance and today.',INVALID_ORDER_REQUEST:'Check date, amount, transaction reference and evidence.',FORBIDDEN:'Head Office permission required.'})[e.code]??'Request failed. Refresh before retrying.');if(e.status===401)onSessionError(e);}
  function invoice(){
    const o=order,d=o.invoice;
    set('order-document-title','Invoice');
    const box=$('order-document-content');box.replaceChildren(el('p','Invoice: '+o.invoiceReference),el('p','Order: '+o.reference),el('p','Accepted quotation: '+d.quoteReference),el('p','Issued: '+o.invoiceDate),el('p','Customer: '+d.customerName+' ('+d.customerCode+')'));
    if(d.billingAddress)box.append(el('p','Billing address: '+d.billingAddress));
    const table=el('table'),head=el('thead'),row=el('tr');for(const h of ['Product / specification','Qty','Unit retail','Line retail'])row.append(el('th',h));head.append(row);table.append(head);
    const body=el('tbody');for(const l of d.lines){const r=el('tr');for(const v of [[l.description,l.specification,l.condition,l.salesCode].filter(Boolean).join(' · '),l.quantity,money(l.retailCents),money(l.lineCents)])r.append(el('td',String(v)));body.append(r);}table.append(body);
    box.append(table,el('p','Standard product total: '+money(d.standardCents)),el('p','Approved reductions: '+money(d.discountCents)),el('p','Product total after reductions: '+money(d.productTotalCents)),el('p','Delivery ('+d.deliveryMode+'): '+money(d.deliveryChargeCents)),el('p','VAT not charged: '+money(d.vatCents)),el('h3','Invoice total: '+money(d.totalCents)),el('p','Full cleared payment required before purchasing. Use the invoice reference for payment; obtain approved settlement details from Head Office. This invoice is not proof of payment.'));
    show('order-document');
  }
  function receipt(r){set('order-document-title','Receipt — verified bank credit');$('order-document-content').replaceChildren(el('p','Receipt: '+r.reference),el('p','Invoice: '+r.invoiceReference),el('p','Order: '+r.orderReference),el('p','Customer: '+r.customerName+' ('+r.customerCode+')'),el('p','Credit date: '+r.creditDate+' · Receipt date: '+r.receiptDate),el('h3','Received: '+money(r.amountCents)),el('p','Total verified at issue: '+money(r.cumulativeCents)),el('p','Outstanding at issue: '+money(r.outstandingCents)),el('p','Acknowledges this verified credit only; no supplier purchase or stock reservation is confirmed.'));show('order-document');}
  function render(o){order=o;links();show('order-document',false);$('order-document-content').replaceChildren();$('order-receipts').replaceChildren();$('order-credit-form').reset();
    show('order-issue',admin&&!o);show('order-invoice',!!o);show('order-export',admin&&!!o);show('order-credit-form',admin&&!!o&&o.outstandingCents>0);
    if(!o){set('order-status','Accepted quote — awaiting Head Office invoice.');return;}
    set('order-status',o.reference+' · '+o.invoiceReference+' · '+o.paymentStatus+' — verified '+money(o.verifiedCents)+' / outstanding '+money(o.outstandingCents)+' · '+o.nextStep);
    $('order-credit-date').value=today();$('order-credit-amount').max=String(o.outstandingCents/100);
    for(const r of o.receipts){const b=el('button','View receipt '+r.reference+' · '+money(r.amountCents));b.type='button';b.className='secondary';b.onclick=()=>{if(!busy)receipt(r);};$('order-receipts').append(b);}
  }
  async function run(fn){if(busy||!quote)return;const e=epoch;busy=true;set('order-message');for(const b of $('order-stage').querySelectorAll('button,input'))b.disabled=true;
    try{await fn(e);}catch(err){if(e===epoch)fail(err);}finally{if(e===epoch){busy=false;for(const b of $('order-stage').querySelectorAll('button,input'))b.disabled=false;}}}
  async function open(q,isAdmin){reset();quote=q;admin=isAdmin;show('order-stage');await run(async e=>{const r=await call('orders/for-quote',{id:q.id});if(e===epoch)render(r.order);});}
  $('order-refresh').onclick=()=>run(async e=>{const r=await call('orders/for-quote',{id:quote.id});if(e===epoch)render(r.order);});
  $('order-issue').onclick=()=>{if(!admin||!confirm('Issue the locked invoice from the accepted quote?'))return;run(async e=>{const r=await call('orders/issue',{quoteId:quote.id,quoteVersion:quote.version});if(e===epoch){render(r.order);invoice();}});};
  $('order-invoice').onclick=()=>{if(order)invoice();};
  $('order-credit-form').onsubmit=ev=>{ev.preventDefault();if(!admin||!order||!confirm('Confirm independent verification of this actual Capitec credit and create an immutable receipt?'))return;run(async e=>{const r=await call('orders/verify-credit',{id:order.id,version:order.version,bankReference:$('order-bank-reference').value,creditDate:$('order-credit-date').value,amountCents:Math.round(Number($('order-credit-amount').value)*100),evidence:$('order-credit-evidence').value,confirmed:$('order-credit-confirm').checked});if(e===epoch){render(r.order);receipt(r.receipt);}});};
  $('order-export').onclick=()=>run(async e=>{const r=await call('orders/export',{id:order.id});if(e!==epoch)return;links();for(const [name,contents] of [['Formal_Orders.csv',r.summaryCsv],['V7_Order_Register_inputs_A-K.csv',r.orderInputsCsv],['V7_Payment_Log_inputs_A-H.csv',r.paymentInputsCsv],['V7_Receipt_Register.csv',r.receiptCsv]]){const url=URL.createObjectURL(new Blob([contents],{type:'text/csv;charset=utf-8'}));urls.push(url);const a=el('a','Download '+name);a.href=url;a.download=name;const p=el('p');p.append(a);$('order-exports').append(p);}});
  $('order-print').onclick=()=>{document.body.classList.add('print-order');try{window.print();}finally{document.body.classList.remove('print-order');}};
  return {reset,open};
}
