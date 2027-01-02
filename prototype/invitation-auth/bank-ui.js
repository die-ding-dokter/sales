// One Capitec member only. Decode in memory without writing archive paths.
export async function dailyZip(bytes){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
 const u=i=>v.getUint16(i,true),w=i=>v.getUint32(i,true);
 const check=x=>{if(!x)throw Error('Invalid or unsupported daily statement ZIP');};
 const end=bytes.length-22;
 check(end>=76&&end<=510000&&w(end)===0x06054b50&&!u(end+20)&&!w(end+4)&&u(end+8)===1&&u(end+10)===1);
 const c=w(end+16);
 check(c>=30&&c+46<=end&&c+w(end+12)===end&&w(c)===0x02014b50&&!w(c+42)&&!u(c+34)&&w(0)===0x04034b50);
 const flags=u(c+8),method=u(c+10),length=w(c+24),size=w(c+20),crc=w(c+16);
 check(!(flags&~0x808)&&flags===u(6)&&method===u(8)&&[0,8].includes(method)&&length>0&&length<=500000);
 const n=u(c+28),start=30+n+u(28),stop=start+size;
 check(c+46+n+u(c+30)+u(c+32)===end&&n===u(26)&&stop<=c);
 const decode=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
 const name=decode(bytes.subarray(30,30+n));
 check(name===decode(bytes.subarray(c+46,c+46+n))&&/^account_transaction_history_\d{4}_\d{2}_\d{2}\.csv$/i.test(name));
 if(flags&8){
   const descriptor=c-12;
   check((descriptor===stop||(descriptor===stop+4&&w(stop)===0x08074b50))&&w(descriptor)===crc&&w(descriptor+4)===size&&w(descriptor+8)===length);
 }else check(stop===c&&w(14)===crc&&w(18)===size&&w(22)===length);
 let stream=new Blob([bytes.subarray(start,stop)]).stream();
 if(method===8)stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));
 const out=new Uint8Array(length);let pos=0,sum=-1;
 for await(const chunk of stream){
   check(pos+chunk.length<=length);out.set(chunk,pos);pos+=chunk.length;
   for(const b of chunk){sum^=b;for(let j=0;j<8;j++)sum=(sum>>>1)^((sum&1)?0xedb88320:0);}
 }
 check(pos===length&&((~sum)>>>0)===crc);
 const csv=decode(out);
 check(csv.split(/\r?\n/,1)[0]==='Nr,Account,Posting Date,Transaction Date,Description,Original Description,Parent Category,Category,Money In,Money Out,Fee,Balance');
 return csv;
}
// Private Head Office screen, no browser storage or automatic payment posting.
const $=id=>document.getElementById(id);
const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
const money=n=>new Intl.NumberFormat('en-ZA',{style:'currency',currency:'ZAR'}).format(n/100);
const currentMonth=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit'}).format(new Date());
export function createBankUI({api,onSessionError}){
 let epoch=0,enabled=false,busy=false,next=null,urls=[],displayMonth='';
 const call=(route,payload)=>api('/api/operations/bank/'+route,payload),msg=t=>{$('bank-message').textContent=t;};
 function clearExports(){urls.forEach(u=>URL.revokeObjectURL(u));urls=[];$('bank-exports').replaceChildren();}
 function reset(active){epoch++;enabled=active;busy=false;next=null;displayMonth='';$('bank-panel').hidden=!active;$('bank-import').reset();$('bank-month').value=currentMonth();$('bank-list').replaceChildren();$('bank-batches').replaceChildren();$('bank-report').replaceChildren();clearExports();msg('');$('bank-more').hidden=true;showBalance();buttons(false);}
 function buttons(disabled){for(const b of $('bank-panel').querySelectorAll('button'))b.disabled=disabled;}
 function showBalance(){$('bank-balances').hidden=$('bank-kind').value!=='Monthly';$('bank-opening').required=$('bank-closing').required=!$('bank-balances').hidden;}
 $('bank-kind').onchange=showBalance;
 $('bank-month').onchange=()=>{if(!busy){next=null;displayMonth='';$('bank-list').replaceChildren();$('bank-batches').replaceChildren();$('bank-report').replaceChildren();clearExports();$('bank-more').hidden=true;msg('Refresh the selected month to see its transactions.');}};
 function fail(e){if(e.status===401){onSessionError(e);return;}msg(({BANK_REFERENCE_CONFLICT:'An existing bank reference has different values; review the statement and do not re-import until resolved.',BANK_RECEIPT_CONFLICT:'This bank row conflicts with a recorded receipt. Head Office review required.',INVALID_STATEMENT_OR_DUPLICATE_ROW:'The CSV has invalid dates, headers, amounts or repeated bank IDs. Nothing was imported.',PAYMENT_EXCEPTION_REVIEW:'Credit predates acceptance or exceeds the current outstanding amount. Hold for investigation.',STALE_BANK_ITEM:'The bank item changed; refresh the list.',ALREADY_REVIEWED:'This item has already been reviewed. No changes made.'})[e.code]??'Request rejected ('+(e.code??'error')+'). No clearance should be assumed.');}
 async function run(fn){if(!enabled||busy)return;const e=epoch;busy=true;buttons(true);msg('');try{await fn(e);}catch(err){if(epoch===e)fail(err);}finally{if(epoch===e){busy=false;buttons(false);}}}
 function report(r){const box=$('bank-report');box.replaceChildren(el('h3','Monthly reconciliation — '+r.month),el('p',r.status+' · Balance difference '+money(r.balanceDifferenceCents)));
 if(!r.closedPeriod)box.append(el('p','The statement month has not ended. Final review remains pending.'));
 for(const [name,rows] of [['Missing from daily imports',r.missing],['Extra daily rows',r.extra],['Conflicting rows',r.conflicts],['Pending / held',r.unreviewed],['Receipts missing or mismatched',r.badReceipts]]){box.append(el('p',name+': '+rows.length+(rows.length?' — '+rows.join(', '):'')));}}
 function card(x){
 const box=el('article');box.className='bank-item';box.append(el('strong',x.date+' · '+money(x.amountCents)+' · '+x.state),el('p','Bank ID: '+x.bankReference),el('p','Payment reference: '+(x.paymentReference||'Not supplied')));
 if(x.suggestedInvoice)box.append(el('p','Exact reference suggestion: '+x.suggestedInvoice+' · Outstanding '+money(x.suggestedOutstandingCents)));
 if(x.priorReceipt)box.append(el('p','Existing receipt: '+x.priorReceipt.reference+' · '+(x.priorReceipt.consistent?'Date and amount agree':'Conflict — investigate')));
 if(!['Pending','Held'].includes(x.state)){box.append(el('p',[x.orderReference,x.receiptReference,x.evidence].filter(Boolean).join(' · ')));return box;}
 const f=el('form'),label=el('label','Review decision'),decision=el('select');for(const v of x.amountCents>0?['Match','Non-sale credit','Hold']:['Hold','Operating debit']){const opt=el('option',v);opt.value=v;decision.append(opt);}label.append(decision);
 const orderLabel=el('label','Order / invoice reference'),order=el('input');order.maxLength=80;order.value=x.priorReceipt?.orderReference??x.suggestedOrder??'';orderLabel.append(order);
 const notesLabel=el('label','Retained review evidence / reason'),notes=el('input');notes.minLength=3;notes.maxLength=250;notes.required=true;notesLabel.append(notes);
 const change=()=>{orderLabel.hidden=decision.value!=='Match';order.required=!orderLabel.hidden;};decision.onchange=change;change();
 const b=el('button','Confirm review');b.type='submit';f.append(label,orderLabel,notesLabel,b);box.append(f);
 f.onsubmit=ev=>{ev.preventDefault();if(!confirm('Confirm this Head Office review against the actual bank statement? Matching a credit will issue a receipt.'))return;run(async e=>{const p={action:decision.value,id:x.id,version:x.version,evidence:notes.value,confirmed:true,...(decision.value==='Match'?{orderReference:order.value}:{})};await call('review',p);if(e===epoch)await load(e,false);});};return box;
 }
 async function load(e,append){
 const month=$('bank-month').value;if(!month)throw Error('Select month');if(!append){next=null;displayMonth=month;clearExports();$('bank-report').replaceChildren();}
 const r=await call('list',{month,...(append&&next?{after:next}:{})});if(e!==epoch)return;
 if(!append)$('bank-list').replaceChildren();for(const x of r.items)$('bank-list').append(card(x));next=r.nextAfter;$('bank-more').hidden=!next;
 msg(r.transactionCount+' daily transactions · '+r.pendingCount+' pending or held. Statement import alone never clears a payment.');
 $('bank-batches').replaceChildren();for(const b of r.batches){const line=el('p',b.kind+' · '+b.at.slice(0,10)+' · '+b.rowCount+' rows · '+money(b.netCents)+' · '+b.source);if(b.kind==='Monthly'){const button=el('button','Compare monthly statement');button.type='button';button.className='secondary';button.onclick=()=>run(async token=>{const q=await call('monthly',{id:b.id});if(token===epoch)report(q.report);});line.append(document.createTextNode(' '),button);}$('bank-batches').append(line);}
 }
 $('bank-refresh').onclick=()=>run(e=>load(e,false));$('bank-more').onclick=()=>run(e=>load(e,$('bank-month').value===displayMonth));
 $('bank-import').onsubmit=ev=>{ev.preventDefault();if(!confirm('Stage a private statement file for review? No payment will be cleared by the import.'))return;run(async e=>{
 const file=$('bank-file').files[0];if(!file||file.size>(/\.zip$/i.test(file.name)?510000:500000)||! /\.(csv|zip)$/i.test(file.name))throw Error('Select a CSV or daily Capitec ZIP');
 const zipped=/\.zip$/i.test(file.name);if(zipped&&$('bank-kind').value!=='Daily')throw Error('Daily ZIP only');
 const kind=$('bank-kind').value,p={kind,month:$('bank-month').value,source:$('bank-source').value,csv:zipped?await dailyZip(new Uint8Array(await file.arrayBuffer())):await file.text()};if(e!==epoch)return;
 if(kind==='Monthly'){p.openingCents=Math.round(Number($('bank-opening').value)*100);p.closingCents=Math.round(Number($('bank-closing').value)*100);}
 const r=await call('import',p);if(e!==epoch)return;$('bank-file').value='';
 if(r.nativePreview){const n=r.nativePreview;clearExports();const box=$('bank-report');box.replaceChildren(el('h3','Original Capitec CSV recognised'),el('p',n.headers.length+' recognised columns · '+n.rowCount+' transaction rows'),el('p',n.rowCount?'Header format recognised. Transaction identifier, date and fee conventions are not verified; no rows staged.':'Header only; this file contains no transactions.'),el('p','No payments, receipts or bank ledger entries were created.'));msg('Native CSV inspection only — import mapping pending verification.');return;}
 await load(e,false);if(e===epoch){if(r.report)report(r.report);msg(r.replayed?'Identical statement already imported.':kind==='Daily'?r.inserted+' new transaction(s) staged; no payment cleared.':'Monthly statement staged for comparison.');}
 });};
 $('bank-export').onclick=()=>run(async e=>{const r=await call('export',{month:$('bank-month').value});if(e!==epoch)return;clearExports();for(const [name,value] of [['V7_Bank_Transactions.csv',r.transactionsCsv],['V7_Bank_Imports.csv',r.batchesCsv],['V7_Bank_Monthly.csv',r.monthlyCsv]]){const url=URL.createObjectURL(new Blob([value],{type:'text/csv;charset=utf-8'}));urls.push(url);const a=el('a','Download '+name);a.href=url;a.download=name;const p=el('p');p.append(a);$('bank-exports').append(p);}});
 return {reset};
}
