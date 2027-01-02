// Order/invoice and verified-receipt UI. Server remains the authority.
const $=id=>document.getElementById(id);
const show=(id,on=true)=>{$(id).hidden=!on;};
const set=(id,t='')=>{$(id).textContent=t;};
const el=(tag,t)=>{const n=document.createElement(tag);if(t!==undefined)n.textContent=t;return n;};
const money=c=>new Intl.NumberFormat('en-ZA',{style:'currency',currency:'ZAR'}).format(c/100);
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
export function createOrderUI({call,onSessionError}){
  let epoch=0,quote=null,order=null,admin=false,busy=false,urls=[],retry=null,poPrint=null;
  const links=()=>{urls.forEach(u=>URL.revokeObjectURL(u));urls=[];$('order-exports').replaceChildren();};
  function reset(){epoch++;quote=null;order=null;busy=false;retry=null;poPrint=null;links();$('allocation-lines').replaceChildren();$('allocation-supplier-results').replaceChildren();show('order-allocation',false);$('order-credit-form').reset();$('order-receipts').replaceChildren();$('order-document-content').replaceChildren();for(const id of ['order-status','order-message','order-document-title'])set(id);for(const id of ['order-stage','order-issue','order-invoice','order-credit-form','order-export','order-document'])show(id,false);}
  function fail(e){set('order-message',({TRANSFER_HELD:'Transfer held. Review the receipt, invoice and existing approvals.',REFUND_BANK_CONFLICT:'Transaction is a credit or the debit amount differs. Check the bank statement.',DUPLICATE_REFUND:'Outgoing transaction already recorded.',REFUND_EXCEEDS_RECEIPT:'Refund exceeds remaining receipt balance.',CUSTOMER_REVIEW_REQUIRED:'Customer details changed or require confirmation. Head Office must review before invoicing.',STALE_QUOTE:'Quotation changed; reopen the saved proposal.',STALE_ORDER:'Order updated. Refresh before verifying another credit.',DUPLICATE_BANK_CREDIT:'That bank credit is already recorded. Investigate the duplicate.',OVERPAYMENT_REVIEW_REQUIRED:'Overpayment or already paid. Hold for Head Office reconciliation.',INVALID_CREDIT_DATE:'Credit date must be between acceptance and today.',INVALID_ORDER_REQUEST:'Check date, amount, transaction reference and evidence.',ALLOCATION_NET_REVIEW_REQUIRED:'Allocate the discount without reducing a line below its locked minimum.',ALLOCATION_TOTAL_MISMATCH:'The approved line amounts must equal the invoice total.',ALLOCATION_PLAN_LOCKED:'The plan is already locked. Refresh.',LINE_OVERALLOCATION:'The allocation exceeds the line balance.',RECEIPT_OVERALLOCATION:'The allocation exceeds the unused receipt amount.',BANK_REVIEW_REQUIRED:'Complete the bank reconciliation review first.',SUPPLIER_VARIANCE_REVIEW_REQUIRED:'Supplier quantity or price differs from the locked order. Keep this draft on hold and refer the variance to Head Office.',SUPPLIER_REVIEW_REQUIRED:'No eligible unreserved lines for this supplier. Refresh the supplier review.',PURCHASE_LINE_NOT_ELIGIBLE:'A selected line is no longer eligible or is already reserved. Refresh the supplier review.',PAYMENT_REVIEW_REQUIRED:'The linked bank reconciliation requires review; purchasing remains held.',DRAFT_REQUEST_CONFLICT:'Draft request already used with different details. Refresh before retrying.',SUPPLIER_CONFIRMATION_REQUIRED:'Record supplier confirmation before authorising.',PO_ALREADY_AUTHORISED:'This draft already has a purchase order. Reopen it rather than releasing again.',PO_AMOUNT_REVIEW_REQUIRED:'The locked goods subtotal changed. Refresh and review.',PO_AUTHORISATION_REQUIRED:'Authorise the purchase order first.',PO_DOCUMENT_REQUIRED:'Prepare the authorised supplier document first.',PO_DOCUMENT_LOCKED:'The supplier document is locked. Do not edit or reissue it; refer corrections to Head Office.',PO_DOCUMENT_RECIPIENT_MISMATCH:'Recipient or document fingerprint does not match the locked supplier document.',PO_DISPATCH_ALREADY_RECORDED:'Dispatch is already recorded. Do not send again.',PO_DISPATCH_DATE_INVALID:'Dispatch date must be from document preparation through today.',PO_DOCUMENT_INTEGRITY:'Document integrity check failed. Hold purchasing for review.',FORBIDDEN:'Head Office permission required.' })[e.code]??'Request failed. Refresh before retrying.');if(e.status===401)onSessionError(e);}
  function invoice(){
    poPrint=null;const o=order,d=o.invoice;
    set('order-document-title','Invoice');
    const box=$('order-document-content');box.replaceChildren(el('p','Invoice: '+o.invoiceReference),el('p','Order: '+o.reference),el('p','Accepted quotation: '+d.quoteReference),el('p','Issued: '+o.invoiceDate),el('p','Customer: '+d.customerName+' ('+d.customerCode+')'));
    if(d.billingAddress)box.append(el('p','Billing address: '+d.billingAddress));
    const table=el('table'),head=el('thead'),row=el('tr');for(const h of ['Product / specification','Qty','Unit retail','Line retail'])row.append(el('th',h));head.append(row);table.append(head);
    const body=el('tbody');for(const l of d.lines){const r=el('tr');for(const v of [[l.description,l.specification,l.condition,l.salesCode].filter(Boolean).join(' · '),l.quantity,money(l.retailCents),money(l.lineCents)])r.append(el('td',String(v)));body.append(r);}table.append(body);
    box.append(table,el('p','Standard product total: '+money(d.standardCents)),el('p','Approved reductions: '+money(d.discountCents)),el('p','Product total after reductions: '+money(d.productTotalCents)),el('p','Delivery ('+d.deliveryMode+'): '+money(d.deliveryChargeCents)),el('p','VAT not charged: '+money(d.vatCents)),el('h3','Invoice total: '+money(d.totalCents)),el('p','Hardware requires verified allocated payment and separate supplier approval before purchasing; the remaining invoice balance is still payable. Use the invoice reference for payment; obtain approved settlement details from Head Office. This invoice is not proof of payment.'));
    show('order-document');
  }
  function receipt(r){poPrint=null;set('order-document-title','Receipt — verified bank credit');$('order-document-content').replaceChildren(el('p','Receipt: '+r.reference),el('p','Invoice: '+r.invoiceReference),el('p','Order: '+r.orderReference),el('p','Customer: '+r.customerName+' ('+r.customerCode+')'),el('p','Credit date: '+r.creditDate+' · Receipt date: '+r.receiptDate),el('h3','Received: '+money(r.amountCents)),el('p','Total verified at issue: '+money(r.cumulativeCents)),el('p','Outstanding at issue: '+money(r.outstandingCents)),el('p','Acknowledges this verified credit only; no supplier purchase or stock reservation is confirmed.'));show('order-document');}
  function renderAllocation(o){
    const a=admin&&o?.allocation;show('order-allocation',!!a);
    $('allocation-lines').replaceChildren();$('allocation-plan-lines').replaceChildren();$('allocation-supplier-results').replaceChildren();
    $('allocation-plan-form').reset();$('allocation-credit-form').reset();
    if(!a)return;
    show('allocation-plan-form',!a.approved);
    set('allocation-status',!a.approved?'Invoice total '+money(o.invoice.totalCents)+' — allocation plan not yet approved.':a.bankReviewRequired?'Bank reconciliation review required; purchasing held.':a.eligibleHardwareLineReferences.length+' hardware line(s) eligible for purchasing review. '+(a.releasedHardwareLineReferences.length?a.releasedHardwareLineReferences.length+' authorised; '+o.dispatchedHardwareLineCount+' with manual dispatch recorded.':'No supplier order released.'));
    if(!a.approved){
      for(const c of a.candidates){const wrapper=el('div'),label=el('label',c.description+' · '+money(c.standardCents)+' (minimum '+money(c.minimumCents)+')'),input=el('input');input.type='number';input.step='0.01';input.min=String(c.minimumCents/100);input.max=String(c.standardCents/100);input.value=String(c.standardCents/100);input.required=true;input.dataset.lineReference=c.lineReference;label.append(input);wrapper.append(label);$('allocation-plan-lines').append(wrapper);}
    }else {
      const table=el('table'),head=el('thead'),tr=el('tr');for(const h of ['Invoice line','Net','Allocated','Outstanding','Review'])tr.append(el('th',h));head.append(tr);table.append(head);
      const body=el('tbody');for(const l of a.lines){const row=el('tr');for(const v of [l.description,money(l.netCents),money(l.allocatedCents),money(l.outstandingCents),a.releasedHardwareLineReferences.includes(l.lineReference)?(a.bankReviewRequired?'Authorised · review required':'Authorised'):(a.eligibleHardwareLineReferences.includes(l.lineReference)?'Eligible':'Hold')])row.append(el('td',v));body.append(row);}table.append(body);$('allocation-lines').append(table);
    }
    const rs=a.receipts.filter(r=>r.reconciled&&r.unallocatedCents>0),ls=a.lines.filter(l=>l.outstandingCents>0);
    const options=(id,items,f)=>{$(id).replaceChildren();for(const i of items){const o=el('option',f(i));o.value=i.reference??i.lineReference;$(id).append(o);}};
    options('allocation-receipt',rs,r=>r.reference+' · '+money(r.unallocatedCents)+' available');
    options('allocation-line',ls,l=>l.description+' · '+money(l.outstandingCents)+' outstanding');
    show('allocation-credit-form',a.approved&&!!rs.length&&!!ls.length);
  }
  function render(o){order=o;poPrint=null;links();show('order-document',false);$('order-document-content').replaceChildren();$('order-receipts').replaceChildren();$('order-credit-form').reset();
    show('order-issue',admin&&!o);show('order-invoice',!!o);show('order-export',admin&&!!o);show('order-credit-form',admin&&!!o&&o.outstandingCents>0);
    renderAllocation(o);
    if(!o){set('order-status','Accepted quote — awaiting Head Office invoice.');return;}
    set('order-status',o.reference+' · '+o.invoiceReference+' · '+o.paymentStatus+' — verified '+money(o.verifiedCents)+(o.transferredCents?' (includes transferred credit '+money(o.transferredCents)+')':'')+' / outstanding '+money(o.outstandingCents)+' · '+o.nextStep);
    $('order-credit-date').value=today();$('order-credit-amount').max=String(o.outstandingCents/100);
    for(const r of o.receipts){const b=el('button','View receipt '+r.reference+' · '+money(r.amountCents));b.type='button';b.className='secondary';b.onclick=()=>{if(!busy)receipt(r);};$('order-receipts').append(b);}
  }
  async function run(fn){if(busy||!quote)return;const e=epoch;busy=true;set('order-message');for(const b of $('order-stage').querySelectorAll('button,input,select'))b.disabled=true;
    try{await fn(e);}catch(err){if(e===epoch)fail(err);}finally{if(e===epoch){busy=false;for(const b of $('order-stage').querySelectorAll('button,input,select'))b.disabled=false;}}}
  async function open(q,isAdmin){reset();quote=q;admin=isAdmin;show('order-stage');await run(async e=>{const r=await call('orders/for-quote',{id:q.id});if(e===epoch)render(r.order);});}
  $('order-refresh').onclick=()=>run(async e=>{const r=await call('orders/for-quote',{id:quote.id});if(e===epoch)render(r.order);});
  $('order-issue').onclick=()=>{if(!admin||!confirm('Issue the locked invoice from the accepted quote?'))return;run(async e=>{const r=await call('orders/issue',{quoteId:quote.id,quoteVersion:quote.version});if(e===epoch){render(r.order);invoice();}});};
  $('order-invoice').onclick=()=>{if(order)invoice();};
  $('order-credit-form').onsubmit=ev=>{ev.preventDefault();if(!admin||!order||!confirm('Confirm independent verification of this actual Capitec credit and create an immutable receipt?'))return;run(async e=>{const r=await call('orders/verify-credit',{id:order.id,version:order.version,bankReference:$('order-bank-reference').value,creditDate:$('order-credit-date').value,amountCents:Math.round(Number($('order-credit-amount').value)*100),evidence:$('order-credit-evidence').value,confirmed:$('order-credit-confirm').checked});if(e===epoch){render(r.order);receipt(r.receipt);}});};
  $('allocation-plan-form').onsubmit=ev=>{ev.preventDefault();if(!admin||!order||!confirm('Lock these invoice-line allocations permanently?'))return;run(async e=>{const lines=[...$('allocation-plan-lines').querySelectorAll('input')].map(i=>({lineReference:i.dataset.lineReference,netCents:Math.round(Number(i.value)*100)}));const r=await call('orders/approve-allocation-plan',{id:order.id,version:order.version,lines,evidence:$('allocation-plan-evidence').value});if(e===epoch)render(r.order);});};
  $('allocation-credit-form').onsubmit=ev=>{ev.preventDefault();if(!admin||!order||!confirm('Allocate this verified receipt amount to the selected invoice line?'))return;run(async e=>{const payload={id:order.id,version:order.version,receiptReference:$('allocation-receipt').value,lineReference:$('allocation-line').value,amountCents:Math.round(Number($('allocation-amount').value)*100),evidence:$('allocation-evidence').value};const key=JSON.stringify(payload);if(retry?.key!==key)retry={key,id:crypto.randomUUID()};const r=await call('orders/allocate',{...payload,requestId:retry.id});if(e===epoch){retry=null;render(r.order);}});};
  function supplierDocument(id,result){
    const d=result.document;poPrint=id;set('order-document-title','Purchase order — '+d.buyerName);
    const box=$('order-document-content');
    box.replaceChildren(el('h3',d.reference),el('p','Authorised: '+d.authorisedDate+' · Prepared: '+d.preparedDate),el('p','Purchasing contact: '+d.buyerEmail),el('p','Supplier: '+d.supplierName),el('p','Supplier contact: '+d.supplierEmail),el('p','Supplier quotation: '+d.supplierQuoteReference),el('p','Delivery / collection: '+d.deliveryInstructions),el('p','Agreed supplier terms: '+d.agreedTerms));
    const table=el('table'),head=el('thead'),hr=el('tr');for(const h of ['Supplier SKU','Quantity','Unit cost incl. VAT (R)','Line amount (R)'])hr.append(el('th',h));head.append(hr);table.append(head);
    const body=el('tbody');for(const l of d.lines){const tr=el('tr');for(const v of [l.supplierSku,String(l.quantity),money(l.unitCostCents),money(l.lineCents)])tr.append(el('td',v));body.append(tr);}table.append(body);
    box.append(table,el('p','Goods subtotal: '+money(d.goodsCents)),el('p','Confirmed freight: '+money(d.freightCents)),el('h3','Supplier total: '+money(d.totalCents)),el('p','Please quote the purchase order reference on your confirmation and invoice. Do not substitute quantities or prices without written authorisation. This purchase order is not proof of payment.'));
    show('order-document');
  }
  async function showSuppliers(e){
    const r=await call('orders/supplier-preview',{});if(e!==epoch)return;if(poPrint){poPrint=null;show('order-document',false);$('order-document-content').replaceChildren();}const out=$('allocation-supplier-results');out.replaceChildren(el('p','Private review only. Head Office must verify active supplier and actual quantities and prices, then authorise separately. No PO is automatically sent or paid.'));
    const input=(label,type='text')=>{const wrapper=el('label',label),field=el('input');field.type=type;field.required=true;wrapper.append(field);return {wrapper,field};};
    for(const c of r.cancellations||[]){
      out.append(el('h4','Cancelled order '+c.order+' · '+c.invoice),el('p',c.original+' → '+c.replacement+' · Historical receipts only. Verify settlement separately.'));
      for(const x of c.receipts){
        out.append(el('p',x.reference+' · '+x.bankReference+' · '+money(x.amountCents)+' · Remaining on original receipt '+money(x.remainingCents)));
        if(!x.posted)out.append(el('p',x.holds.length?'Credit transfer held · '+x.holds.join(' · '):'Head Office review required. No credit transferred.'));
        if(x.posted)out.append(el('p','Applied '+money(x.posted.amount_cents)+' to '+x.invoice+' · '+x.posted.posted_at));
        else if(x.approval)out.append(el('p','Recorded approval only · '+money(x.approval.amount_cents)+' · '+x.approval.invoice+' · '+x.approval.recorded_at+' · No funds applied'));
        if(x.approval&&!x.posted&&!x.holds.length){
          const post=el('button','Apply authorised credit');post.type='button';
          post.onclick=()=>run(async id=>{
            if(!confirm('Apply '+money(x.approval.amount_cents)+' from '+x.reference+' to '+x.invoice+'? Check consent '+x.approval.consent+'. Reversal is unavailable.'))return;
            await call('orders/post-transfer',{receipt:x.reference,invoice:x.invoice,amountCents:x.approval.amount_cents,confirmed:true});
            if(id===epoch)await showSuppliers(id);
          });
          out.append(post);
        }
        if(!x.holds.length&&!x.approval&&x.invoice){
          const value=input('Amount for '+x.invoice+' (R)','number'),consent=input('Customer consent evidence reference for this transfer');
          Object.assign(value.field,{min:'0.01',max:String(x.limit/100),step:'0.01'});
          const approve=el('button','Record Head Office authorisation');approve.type='button';
          approve.onclick=()=>run(async id=>{
            if(!value.field.reportValidity()||!consent.field.reportValidity())return;
            const amountCents=Math.round(Number(value.field.value)*100);
            if(!confirm('Confirm customer consent and authorise '+money(amountCents)+' from '+x.reference+' to '+x.invoice+'? No funds will be applied.'))return;
            await call('orders/authorise-transfer',{receipt:x.reference,invoice:x.invoice,amountCents,consent:consent.field.value,confirmed:true});
            if(id===epoch)await showSuppliers(id);
          });
          out.append(value.wrapper,consent.wrapper,approve);
        }
        for(const entry of x.refunds)out.append(el('p',entry.bank_key+' · '+money(entry.amount_cents)+' · '+entry.recorded_at+' · '+entry.evidence+' · '+entry.bankCheck+' · '+(entry.bankState||'')));
        if(!x.remainingCents)continue;
        const amount=input('Refund already paid (R)','number'),tx=input('Outgoing transaction ID'),proof=input('Refund evidence reference');
        Object.assign(amount.field,{min:'0.01',max:String(x.remainingCents/100),step:'0.01'});
        const save=el('button','Record external refund');save.type='button';
        save.onclick=()=>run(async id=>{
          if(![amount,tx,proof].every(v=>v.field.reportValidity())||!confirm('Confirm the refund has already been paid. This records evidence only.'))return;
          await call('orders/record-refund',{receipt:x.reference,amountCents:Math.round(Number(amount.field.value)*100),transaction:tx.field.value,evidence:proof.field.value});
          if(id===epoch)await showSuppliers(id);
        });
        out.append(amount.wrapper,tx.wrapper,proof.wrapper,save);
      }
    }
    if(!r.groups.length)out.append(el('p','No unreserved eligible hardware lines.'));
    for(const g of r.groups){const panel=el('section');panel.className='panel';panel.append(el('h4',g.supplierCode+' · '+money(g.goodsSubtotalCents)));
      const checks=[];for(const l of g.lines){const label=el('label'),check=el('input');check.type='checkbox';check.checked=true;check.className='inline-check';label.append(check,document.createTextNode(l.supplierSku+' × '+l.quantity+' · '+l.orderReference));panel.append(label);checks.push([check,l]);}
      const evidence=input('Active supplier registry evidence');evidence.field.minLength=3;evidence.field.maxLength=500;const button=el('button','Save selected lines as supplier draft');button.type='button';let pending=null;
      button.onclick=()=>{const lineReferences=checks.filter(([c])=>c.checked).map(([,l])=>l.lineReference);if(!lineReferences.length||!evidence.field.reportValidity()||!confirm('Reserve selected paid lines in one private supplier draft?'))return;const payload={supplierCode:g.supplierCode,lineReferences,supplierEvidence:evidence.field.value};const key=JSON.stringify(payload);if(pending?.key!==key)pending={key,id:crypto.randomUUID()};run(async e=>{await call('orders/supplier-draft',{...payload,requestId:pending.id});if(e===epoch)await showSuppliers(e);});};
      panel.append(evidence.wrapper,button);out.append(panel);}
    for(const d of r.drafts){const panel=el('section');panel.className='panel';panel.append(el('h4',d.reference+' · '+d.supplierCode),el('p',d.status+' · '+money(d.goodsSubtotalCents)));
      const past=d.checks||[],last=past.at(-1);
      const saveCheck=action=>run(async epochId=>{
        await call('orders/supplier-check',{id:d.id,version:past.length,action});
        if(epochId===epoch)await showSuppliers(epochId);
      });
      const act=(title,fn)=>{const button=el('button',title);button.type='button';button.onclick=fn;panel.append(button);};
      const amount=f=>Math.round(Number(f.field.value)*100);
      if(d.cancellationHold){
        for(const line of d.lines)panel.append(el('p',line.orderReference+' · '+line.invoiceReference+' · '+line.lineReference));
        if(d.dispatch)panel.append(el('p','Dispatch already recorded on '+d.dispatch.date));
        panel.append(el('p','Batch held. Check supplier commitments and all affected orders before further action.'));
        out.append(panel);
        continue;
      }
      if(!d.supplierConfirmation&&!d.release&&!past.length&&!d.paymentReviewRequired){
        const sent=input('Submission evidence (email or cart reference)');
        panel.append(el('h4','Item-level payment review'),sent.wrapper);
        act('Record PO submitted',()=>{if(sent.field.reportValidity())saveCheck({kind:'submitted',evidence:sent.field.value});});
        panel.append(el('h4','Legacy full-order confirmation only'));
      }
      if(past.length){
        const used=new Map();
        for(const entry of past){
          for(const row of entry.items||[])used.set(row.line,(used.get(row.line)||0)+row.units);
          if(entry.kind==='paid')panel.append(el('p','Paid · '+money(entry.amount)+' · '+entry.proof));
          if(entry.kind==='review')panel.append(el('p',entry.document+' '+entry.reference+' · '+money(entry.total)));
        }
        if(last.kind==='review'&&last.total){
          panel.append(el('h4',d.paymentReviewRequired?'Payment held for review':'Payment required · '+money(last.total)),
            el('p',d.supplierCode+' · '+last.document+' reference: '+last.reference+' · Freight '+money(last.freight)));
          for(const row of last.items)panel.append(el('p',row.line+' · '+row.status+' · Approved '+row.units+' · Outstanding '+row.backorder));
          if(!d.paymentReviewRequired){
            act('Copy payment reference',async()=>{try{await navigator.clipboard.writeText(last.reference);}catch{set('order-message','Select the displayed reference to copy it.');}});
            const proof=input('Unique bank payment reference'),paid=input('Amount actually paid (R)','number');
            paid.field.step='.01';paid.field.min='.01';panel.append(proof.wrapper,paid.wrapper);
            act('Record completed bank payment',()=>{if(proof.field.reportValidity()&&paid.field.reportValidity()&&confirm('Record payment already made? No funds will be sent.'))saveCheck({kind:'paid',batch:last.id,amount:amount(paid),proof:proof.field.value});});
          }
        }else{
          const open=d.lines.filter(l=>l.quantity>(used.get(l.lineReference)||0));
          if(!open.length)panel.append(el('p','All units paid'));
          else{
            const type=el('select');for(const t of ['Quote','Invoice'])type.append(new Option(t,t));
            type.setAttribute('aria-label','Reference type');
            const ref=input('Supplier payment reference'),quote=input('Quotation evidence'),stock=input('Availability evidence'),charge=input('Freight for this payment (R)');
            charge.field.type='number';charge.field.step='.01';charge.field.min='0';
            panel.append(type,ref.wrapper,quote.wrapper,stock.wrapper,charge.wrapper);
            const inputs=[ref,quote,stock,charge];
            const rows=open.map(l=>{
              const left=l.quantity-(used.get(l.lineReference)||0);
              panel.append(el('h4',l.supplierSku+' · '+l.lineReference+' · '+(past.length>1?'Back order':'Ordered')+' × '+left+' · Catalogue '+money(l.unitCostCents)));
              const qty=input('Available units','number'),cost=input('Quoted unit price (R)','number');
              qty.field.min='0';qty.field.max=String(left);cost.field.min='.01';cost.field.step='.01';inputs.push(qty,cost);
              panel.append(qty.wrapper,cost.wrapper);
              const checks=['Quotation received','SKU matches','Price matches','Stock checked','Approve available units'].map(t=>{const f=input(t,'checkbox');f.field.required=false;panel.append(f.wrapper);return f.field;});
              return ()=>{const [quote,sku,price,stock,approved]=checks.map(f=>f.checked);return {line:l.lineReference,qty:Number(qty.field.value),cents:amount(cost),quote,sku,price,stock,approved};};
            });
            act('Save checks and notify Head Office',()=>{
              if(!inputs.every(f=>f.field.reportValidity()))return;
              const data=rows.map(f=>f()),freight=amount(charge),total=data.reduce((n,x)=>n+(x.approved?x.qty*x.cents:0),freight);
              if(confirm('Save approved items for '+money(total)+' including freight? No payment will be sent.'))saveCheck({kind:'review',document:type.value,reference:ref.field.value,quoteEvidence:quote.field.value,availability:stock.field.value,freight,rows:data});
            });
          }
        }
        out.append(panel);continue;
      }
      const fields=[];for(const l of d.lines){panel.append(el('p',l.supplierSku+' × '+l.quantity+' at '+money(l.unitCostCents)+' · '+l.orderReference));if(!d.supplierConfirmation){const qty=input('Confirmed quantity','number'),cost=input('Confirmed unit cost (R)','number');qty.field.min='1';qty.field.step='1';cost.field.min='.01';cost.field.step='.01';fields.push({l,qty:qty.field,cost:cost.field});panel.append(qty.wrapper,cost.wrapper);}}
      if(!d.supplierConfirmation){const evidence=input('Supplier quote / stock confirmation evidence');evidence.field.minLength=3;evidence.field.maxLength=500;const button=el('button','Record supplier confirmation');button.type='button';button.onclick=()=>{if(!evidence.field.reportValidity()||fields.some(f=>!f.qty.reportValidity()||!f.cost.reportValidity())||!confirm('Confirm these supplier quantities and prices against retained evidence? Any difference requires review.'))return;run(async e=>{await call('orders/supplier-confirm',{id:d.id,evidence:evidence.field.value,lines:fields.map(f=>({lineReference:f.l.lineReference,quantity:Number(f.qty.value),unitCostCents:Math.round(Number(f.cost.value)*100)}))});if(e===epoch)await showSuppliers(e);});};panel.append(evidence.wrapper,button);}
      if(d.supplierConfirmation&&!d.release&&!d.paymentReviewRequired){
        const supplier=input('Current active supplier evidence'),evidence=input('Final stock, price and purchase authorisation evidence'),freight=input('Confirmed supplier freight (R)','number'),funding=input('Freight funding evidence (required if charged)');
        for(const f of [supplier,evidence]){f.field.minLength=3;f.field.maxLength=500;}
        freight.field.min='0';freight.field.step='.01';funding.field.required=false;funding.field.maxLength=500;
        const btn=el('button','Authorise purchase order');btn.type='button';let pending=null;
        btn.onclick=()=>{const p={id:d.id,expectedGoodsSubtotalCents:d.goodsSubtotalCents,supplierFreightCents:Math.round(Number(freight.field.value)*100),activeSupplierEvidence:supplier.field.value,releaseEvidence:evidence.field.value,freightFundingEvidence:funding.field.value,confirmed:true};
          if(![supplier,evidence,freight,funding].every(f=>f.field.reportValidity())||p.supplierFreightCents>0&&p.freightFundingEvidence.trim().length<3){set('order-message','Confirm freight funding evidence for a positive supplier charge.');return;}
          if(!confirm('Head Office authorisation: reconfirm current supplier, stock, costs, allocated payment and freight funding. Authorise '+money(d.goodsSubtotalCents+p.supplierFreightCents)+'? This records a PO only; no dispatch or payment.'))return;
          const key=JSON.stringify(p);if(pending?.key!==key)pending={key,id:crypto.randomUUID()};
          run(async e=>{await call('orders/supplier-release',{...p,requestId:pending.id});const r=await call('orders/for-quote',{id:quote.id});if(e===epoch){render(r.order);await showSuppliers(e);}});
        };
        panel.append(el('p','Separate final approval — verify current stock and price again; enter supplier freight (0 if none).'),supplier.wrapper,evidence.wrapper,freight.wrapper,funding.wrapper,btn);
      }
      if(d.release){
        panel.append(el('p',d.release.reference+' · Goods '+money(d.release.goods_cents)+' · Freight '+money(d.release.freight_cents)+' · Total '+money(d.release.goods_cents+d.release.freight_cents)+(d.dispatch?' · Dispatched (manual evidence)':' · Not dispatched')));
        if(!d.paymentReviewRequired){
          if(!d.document){
            const supplierName=input('Verified supplier name'),supplierEmail=input('Verified supplier email','email'),buyerEmail=input('Verified Head Office purchasing email','email'),delivery=input('Head Office delivery / collection instructions'),supplierQuote=input('Verified supplier quotation reference'),terms=input('Agreed supplier terms'),recipientEvidence=input('Retained recipient verification evidence');
            const inputs=[supplierName,supplierEmail,buyerEmail,delivery,supplierQuote,terms,recipientEvidence];for(const i of inputs)i.field.maxLength=500;supplierName.field.maxLength=160;supplierEmail.field.maxLength=254;buyerEmail.field.maxLength=254;supplierQuote.field.maxLength=160;
            const prepare=el('button','Prepare printable supplier PO');prepare.type='button';let pending=null;
            prepare.onclick=()=>{if(!inputs.every(i=>i.field.reportValidity())||!confirm('Lock the verified supplier identity, Head Office delivery details and agreed terms into the authorised purchase order? No email or order transmission occurs.'))return;const pl={id:d.id,supplierName:supplierName.field.value,supplierEmail:supplierEmail.field.value,buyerEmail:buyerEmail.field.value,deliveryInstructions:delivery.field.value,supplierQuoteReference:supplierQuote.field.value,agreedTerms:terms.field.value,recipientEvidence:recipientEvidence.field.value,confirmed:true};const key=JSON.stringify(pl);if(pending?.key!==key)pending={key,id:crypto.randomUUID()};run(async e=>{const result=await call('orders/supplier-document-prepare',{...pl,requestId:pending.id});if(e===epoch){await showSuppliers(e);if(e===epoch)supplierDocument(d.id,result);}});};
            panel.append(el('p','Prepare the locked, supplier-safe PO. Enter verified business details only, never customer, commission or banking data.'),...inputs.map(i=>i.wrapper),prepare);
          }else{
            const view=el('button','View printable supplier PO');view.type='button';view.onclick=()=>run(async e=>{const result=await call('orders/supplier-document-get',{id:d.id});if(e===epoch)supplierDocument(d.id,result);});panel.append(view);
            if(!d.dispatch){
              const recipient=input('Confirm actual dispatch recipient','email'),date=input('Actual dispatch date','date'),evidence=input('Retained dispatch evidence');date.field.value=today();evidence.field.maxLength=500;
              const channelLabel=el('label','Actual dispatch channel'),channel=el('select');for(const name of ['Email','Supplier portal','Hand delivery']){const option=el('option',name);option.value=name;channel.append(option);}channelLabel.append(channel);
              const record=el('button','Record manual dispatch');record.type='button';let pending=null;
              record.onclick=()=>{if(![recipient,date,evidence].every(i=>i.field.reportValidity())||!confirm('Confirm that this exact locked PO has ALREADY been transmitted manually to the verified supplier and that you have retained evidence. This records dispatch only; it does not send mail or pay a supplier.'))return;const pl={id:d.id,documentDigest:d.document.digest,recipientEmail:recipient.field.value,dispatchDate:date.field.value,channel:channel.value,evidence:evidence.field.value,confirmed:true};const key=JSON.stringify(pl);if(pending?.key!==key)pending={key,id:crypto.randomUUID()};run(async e=>{await call('orders/supplier-dispatch-record',{...pl,requestId:pending.id});const result=await call('orders/for-quote',{id:quote.id});if(e===epoch){render(result.order);await showSuppliers(e);}});};
              panel.append(el('p','Manual dispatch only. Reopen the current document before transmission, then retain the sent evidence. Verified recipient: '+d.document.supplierEmail),recipient.wrapper,date.wrapper,channelLabel,evidence.wrapper,record);
            }else panel.append(el('p','Dispatch recorded: '+d.dispatch.date+' · '+d.dispatch.channel+' · Do not transmit a duplicate.'));
          }
          const b=el('button','Export authorised purchase order');b.type='button';b.onclick=()=>run(async e=>{const r=await call('orders/supplier-release-export',{id:d.id});if(e!==epoch)return;for(const [name,contents] of [[d.release.reference+'_Supplier_Schedule.csv',r.supplierCsv],['V7_Supplier_PO_Releases.csv',r.releaseCsv]]){const url=URL.createObjectURL(new Blob([contents],{type:'text/csv;charset=utf-8'}));urls.push(url);const a=el('a','Download '+name);a.href=url;a.download=name;const p=el('p');p.append(a);panel.append(p);}});panel.append(b);
        }
      }
      if(d.document){const exportRecord=el('button','Export private PO dispatch record');exportRecord.type='button';exportRecord.onclick=()=>run(async e=>{const result=await call('orders/supplier-dispatch-export',{id:d.id});if(e!==epoch)return;const url=URL.createObjectURL(new Blob([result.dispatchCsv],{type:'text/csv;charset=utf-8'}));urls.push(url);const link=el('a','Download V7_Supplier_PO_Dispatch.csv');link.href=url;link.download='V7_Supplier_PO_Dispatch.csv';const paragraph=el('p');paragraph.append(link);panel.append(paragraph);});panel.append(exportRecord);}
      const exportButton=el('button','Export private draft CSV');exportButton.type='button';exportButton.className='secondary';exportButton.onclick=()=>run(async e=>{const r=await call('orders/supplier-draft-export',{id:d.id});if(e!==epoch)return;const url=URL.createObjectURL(new Blob([r.draftCsv],{type:'text/csv;charset=utf-8'}));urls.push(url);const a=el('a','Download V7_Supplier_PO_Drafts.csv');a.href=url;a.download='V7_Supplier_PO_Drafts.csv';const p=el('p');p.append(a);panel.append(p);});panel.append(exportButton);out.append(panel);}
  }
  $('allocation-suppliers').onclick=()=>run(showSuppliers);
  $('order-export').onclick=()=>run(async e=>{const r=await call('orders/export',{id:order.id});if(e!==epoch)return;links();for(const [name,contents] of [['Formal_Orders.csv',r.summaryCsv],['V7_Order_Register_inputs_A-K.csv',r.orderInputsCsv],['V7_Payment_Log_inputs_A-H.csv',r.paymentInputsCsv],['V7_Receipt_Register.csv',r.receiptCsv],['V7_Invoice_Line_Allocation.csv',r.allocationPlanCsv],['V7_Payment_Allocations.csv',r.allocationLedgerCsv]]){const url=URL.createObjectURL(new Blob([contents],{type:'text/csv;charset=utf-8'}));urls.push(url);const a=el('a','Download '+name);a.href=url;a.download=name;const p=el('p');p.append(a);$('order-exports').append(p);}});
  const printCurrent=()=>{document.body.classList.add('print-order');try{window.print();}finally{document.body.classList.remove('print-order');}};
  $('order-print').onclick=()=>{if(poPrint){const id=poPrint;show('order-document',false);$('order-document-content').replaceChildren();run(async e=>{const result=await call('orders/supplier-document-get',{id});if(e===epoch){supplierDocument(id,result);printCurrent();}});}else printCurrent();};
  return {reset,open};
}


