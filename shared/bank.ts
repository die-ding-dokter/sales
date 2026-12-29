// Normalized, private Capitec statement exchange. Amounts are signed integer cents.
import {z} from 'zod';
export const nativeBankHeaders=['Nr','Account','Posting Date','Transaction Date','Description','Original Description','Parent Category','Category','Money In','Money Out','Fee','Balance'] as const;
export const bankInputHeaders=['Bank transaction reference','Transaction date','Payment reference','Amount (R)'] as const;
export const bankRegisterHeaders=['Bank transaction reference','Transaction date','Payment reference','Amount (R)','Daily import reference','Review state','Suggested invoice','Matched order reference','Receipt reference','Review evidence','Reviewed by','Reviewed at'] as const;
export const bankBatchHeaders=['Import reference','Kind','Statement month','Source evidence','Imported at','Imported by','Row count','Net movement (R)','Opening balance (R)','Closing balance (R)'] as const;
export const bankMonthlyHeaders=['Monthly import reference','Statement month','Missing daily rows','Extra daily rows','Conflicting rows','Unreviewed transactions','Receipts absent or mismatched','Balance difference (R)','Status'] as const;
export const bankKey=(s:string)=>s.normalize('NFKC').replace(/\s+/g,' ').trim().toUpperCase();
const bankRef=z.string().trim().min(3).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9 ./_:-]*$/);
export const monthSchema=z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const cents=z.number().int().min(-100_000_000_000).max(100_000_000_000);
export const importSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('Daily'),month:monthSchema,source:z.string().trim().min(3).max(500),csv:z.string().min(1).max(500000)}).strict(),
 z.object({kind:z.literal('Monthly'),month:monthSchema,source:z.string().trim().min(3).max(500),csv:z.string().min(1).max(500000),openingCents:cents,closingCents:cents}).strict()
]);
export const bankListSchema=z.object({month:monthSchema,after:z.number().int().nonnegative().optional()}).strict();
export const monthlySchema=z.object({id:z.uuid()}).strict();
export const bankReviewSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('Match'),id:z.uuid(),version:z.number().int().positive(),orderReference:z.string().trim().min(5).max(80),evidence:z.string().trim().min(3).max(250),confirmed:z.literal(true)}).strict(),
 z.object({action:z.enum(['Non-sale credit','Operating debit','Hold']),id:z.uuid(),version:z.number().int().positive(),evidence:z.string().trim().min(3).max(250),confirmed:z.literal(true)}).strict()
]);
export type BankInput={bankReference:string;bankKey:string;date:string;paymentReference:string;amountCents:number};
function scanCsv(input:string,maxColumns:number):string[][]{
 if(input.length>500000)throw Error('INVALID_STATEMENT');
 const rows:string[][]=[];let row:string[]=[],field='',quoted=false,closed=false;
 const push=()=>{row.push(field);field='';closed=false;if(row.length>maxColumns)throw Error('INVALID_STATEMENT');};
 const line=()=>{push();if(row.some(x=>x.trim()))rows.push(row);row=[];if(rows.length>998)throw Error('INVALID_STATEMENT');};
 const s=input.replace(/^\uFEFF/,'');
 for(let i=0;i<s.length;i++){const c=s[i];
 if(quoted){if(c==='"'){if(s[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;}
 if(c===','){push();continue;}if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;line();continue;}
 if(c==='"'&&!field&&!closed){quoted=true;continue;}if(closed||c==='"')throw Error('INVALID_STATEMENT');field+=c;
 }
 if(quoted)throw Error('INVALID_STATEMENT');if(field||row.length||closed)line();
 return rows;
}
// Recognise the observed bank's exact raw layout without presuming transaction ID,
// balance, date, money sign or fee semantics from a header-only source sample.
export function inspectNativeBankCsv(input:string){
 const header=input.replace(/^\uFEFF/,'').split(/\r?\n/,1)[0];
 // Fast rejection lets the previously validated normalized exchange continue.
 if(!header.includes('Posting Date')||!header.includes('Money In'))return null;
 const rows=scanCsv(input,nativeBankHeaders.length);
 if(!rows.length||rows[0].length!==nativeBankHeaders.length||!nativeBankHeaders.every((h,i)=>rows[0][i].trim()===h))return null;
 const data=rows.slice(1);
 if(data.some(r=>r.length!==nativeBankHeaders.length||r.some(v=>v.length>1000||v.includes('\0'))))throw Error('INVALID_NATIVE_STATEMENT');
 const ids=data.map(r=>r[0].trim()),accounts=data.map(r=>r[1].trim());
 return {headers:[...nativeBankHeaders],rowCount:data.length,distinctRowNumbers:new Set(ids.filter(Boolean)).size,blankRowNumbers:ids.filter(v=>!v).length,distinctAccounts:new Set(accounts.filter(Boolean)).size,blankAccounts:accounts.filter(v=>!v).length,identityConfirmed:false};
}
export function parseBankCsv(input:string):BankInput[]{
 const rows=scanCsv(input,4);
 if(!rows.length||rows[0].length!==4||!bankInputHeaders.every((h,i)=>rows[0][i].trim()===h))throw Error('INVALID_STATEMENT');
 const keys=new Set<string>();return rows.slice(1).map(r=>{
 if(r.length!==4)throw Error('INVALID_STATEMENT');
 const [ref,date,desc,amount]=r.map(s=>s.trim());
 const bankReference=bankRef.parse(ref),key=bankKey(bankReference);if(keys.has(key))throw Error('DUPLICATE_STATEMENT_ROW');keys.add(key);
 if(!z.iso.date().safeParse(date).success||desc.length>500||/[\u0000-\u001f\u007f]/.test(desc)||!/^[-+]?\d{1,9}(?:\.\d{1,2})?$/.test(amount))throw Error('INVALID_STATEMENT');
 const sign=amount.startsWith('-')?-1:1,[whole,frac='']=amount.replace(/^[-+]/,'').split('.');
 const amountCents=sign*(Number(whole)*100+Number(frac.padEnd(2,'0')));
 if(!cents.safeParse(amountCents).success||!amountCents)throw Error('INVALID_STATEMENT');
 return {bankReference,bankKey:key,date,paymentReference:desc,amountCents};
 });
}
