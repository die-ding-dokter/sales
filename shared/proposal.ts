// V7 safe catalogue and customer-needs/proposal boundary. All currency is integer
// cents. The Head Office values-only export is authoritative for *estimates*;
// final quotation must recheck the private V7 pricing and supplier stock.
import { z } from 'zod';
import { RULES } from './operations-rules.js';

export const catalogueCategories=['Laptop','Desktop','Monitor','Accessories','Software','Service','Other'] as const;
export const catalogueConditions=['New','Refurbished','Used','Not applicable'] as const;
export const availabilityValues=['Available','Confirm stock','Unavailable'] as const;
export const catalogueHeaders=['Product code (SKU)','Product description','Category','Brand','Condition','CPU / specification','RAM (GB)','Storage','Screen size','Approved retail (R)','Availability','Valid until','Last updated','Notes'] as const;
const bounded=(n:number)=>z.string().trim().max(n);
const money=z.number().int().min(1).max(100_000_000);
const code=z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/);
const date=z.iso.date();
export const catalogueItemSchema=z.object({
  salesCode:code,description:bounded(500).min(1),category:z.enum(catalogueCategories),brand:bounded(100).min(1),
  condition:z.enum(catalogueConditions),specification:bounded(500),ramGB:z.number().int().min(0).max(4096).nullable(),
  storage:bounded(160),screenSize:bounded(80),retailCents:money,availability:z.enum(availabilityValues),
  validUntil:date,lastUpdated:date,notes:bounded(500)
}).strict().refine(p=>p.validUntil>=p.lastUpdated&&p.validUntil<=addDays(p.lastUpdated,RULES.reviewFreshnessDays),'Invalid catalogue date interval');
export type CatalogueItem=z.infer<typeof catalogueItemSchema>;
export const criteriaSchema=z.object({
  category:z.enum(catalogueCategories).nullable(),brand:bounded(100),condition:z.enum(catalogueConditions).nullable(),
  minRamGB:z.number().int().min(0).max(4096).nullable(),maxUnitBudgetCents:money.nullable()
}).strict();
export const assessmentSchema=z.object({
  requirement:bounded(1200).min(3),criteria:criteriaSchema,followUpDate:z.union([date,z.literal('')])
}).strict();
export type Assessment=z.infer<typeof assessmentSchema>;
export const proposalLinesSchema=z.array(z.object({salesCode:code,quantity:z.number().int().min(1).max(100)}).strict()).min(1).max(30);
export const cataloguePublishSchema=z.object({csv:z.string().min(1).max(800_000),expectedVersion:z.number().int().nonnegative()}).strict();
export const catalogueSearchSchema=z.object({assessmentId:z.uuid(),mode:z.enum(['suggested','browse']),category:z.enum(catalogueCategories).nullable(),query:bounded(160)}).strict();
export const needsCreateSchema=z.object({requestId:z.uuid(),customerId:z.uuid(),customerVersion:z.number().int().positive(),assessment:assessmentSchema}).strict();
export const proposalCreateSchema=z.object({requestId:z.uuid(),assessmentId:z.uuid(),catalogueVersion:z.number().int().positive(),lines:proposalLinesSchema}).strict();

export class ProposalRuleError extends Error {}
const fail=(message:string):never=>{throw new ProposalRuleError(message);};
const fold=(s:string)=>s.normalize('NFKC').toLocaleLowerCase('en-ZA');
export const canonicalSalesCode=(s:string)=>s.toUpperCase();
function addDays(value:string,days:number){return new Date(Date.parse(value+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);}
export function businessDate(now:number){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  return ['year','month','day'].map(type=>parts.find(p=>p.type===type)!.value).join('-');
}
export function availableProduct(p:CatalogueItem,today:string){
  return p.availability!=='Unavailable'&&p.lastUpdated<=today&&p.validUntil>=today&&p.lastUpdated>=addDays(today,-RULES.reviewFreshnessDays)
    && !(p.category==='Laptop'&&(/\bacer\b/i.test(p.brand)||/\bacer\b/i.test(p.description)));
}
export function matchesCriteria(p:CatalogueItem,c:Assessment['criteria']){
  return (!c.category||p.category===c.category)&&(!c.brand||fold(p.brand)===fold(c.brand))
    &&(!c.condition||p.condition===c.condition)&&(c.minRamGB===null||c.minRamGB===0||(p.ramGB!==null&&p.ramGB>=c.minRamGB))
    &&(c.maxUnitBudgetCents===null||p.retailCents<=c.maxUnitBudgetCents);
}
export function searchCatalogue(items:readonly CatalogueItem[],today:string,assessment:Assessment,mode:'suggested'|'browse',category:CatalogueItem['category']|null,query:string){
  const q=fold(query.trim());
  return items.filter(p=>availableProduct(p,today)&&(mode==='suggested'?matchesCriteria(p,assessment.criteria):(!category||p.category===category))
    &&(!q||[p.salesCode,p.description,p.brand,p.specification,p.storage,p.screenSize].some(v=>fold(v).includes(q))))
    .sort((a,b)=>a.retailCents-b.retailCents||a.salesCode.localeCompare(b.salesCode))
    .map(p=>({...p,matchesAssessment:matchesCriteria(p,assessment.criteria)}));
}
export function calculateProposal(items:readonly CatalogueItem[],requested:z.infer<typeof proposalLinesSchema>,today:string,assessment:Assessment){
  const seen=new Set<string>();
  const lines=requested.map(({salesCode,quantity})=>{
    const key=canonicalSalesCode(salesCode);
    if(seen.has(key))fail('Duplicate product line; combine quantities.');
    seen.add(key);
    const matches=items.filter(p=>canonicalSalesCode(p.salesCode)===key);
    if(matches.length!==1||!availableProduct(matches[0],today))fail('A selected product is unavailable or expired. Search again.');
    const p=matches[0];
    return {...p,quantity,lineCents:p.retailCents*quantity,matchesAssessment:matchesCriteria(p,assessment.criteria)};
  });
  const totalCents=lines.reduce((sum,line)=>sum+line.lineCents,0);
  if(!Number.isSafeInteger(totalCents)||totalCents<=0)fail('Invalid proposal total.');
  return {lines,totalCents,validUntil:lines.map(l=>l.validUntil).sort()[0],freeDeliveryEstimate:totalCents>RULES.freeDeliveryAboveCents};
}

// RFC-style CSV scanner: quotes, escaped quotes, CRLF, quoted newlines and BOM.
// Bounded input, exact safe header, no raw supplier export. No formulas executed.
function readCsv(csv:string):string[][]{
  const rows:string[][]=[];let row:string[]=[],field='',quoted=false,closed=false;
  csv=csv.replace(/^\uFEFF/,'');
  function finishField(){row.push(field);field='';closed=false;if(row.length>catalogueHeaders.length)fail('CSV contains unexpected columns.');}
  function finishRow(){finishField();rows.push(row);row=[];if(rows.length>1005)fail('Too many catalogue rows.');}
  for(let i=0;i<csv.length;i++){
    const c=csv[i];
    if(quoted){if(c==='"'){if(csv[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true}}else field+=c;continue;}
    if(c===','){finishField();continue;}
    if(c==='\n'||c==='\r'){if(c==='\r'&&csv[i+1]==='\n')i++;finishRow();continue;}
    if(c==='"'&&!field&&!closed){quoted=true;continue;}
    if(closed||c==='"')fail('Invalid quoted CSV field.');
    field+=c;
  }
  if(quoted)fail('Unclosed quoted CSV field.');
  if(field||row.length||closed)finishRow();
  return rows;
}
const monthNames=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function parseDate(raw:string){
  const s=raw.trim();
  if(/^\d{4}-\d{2}-\d{2}$/.test(s))return date.parse(s);
  const m=/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(s);
  const month=m?monthNames.findIndex(x=>fold(x)===fold(m[2]))+1:0;
  if(!m||!month)throw new ProposalRuleError('Catalogue dates must be ISO or dd mmm yyyy.');
  return date.parse(m[3]+'-'+String(month).padStart(2,'0')+'-'+m[1].padStart(2,'0'));
}
function parseRand(raw:string){
  const s=raw.trim().replace(/^R\s*/i,'');
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))fail('Invalid approved retail value.');
  const [whole,fraction='']=s.replace(/,/g,'').split('.');
  return money.parse(Number(whole)*100+Number(fraction.padEnd(2,'0')));
}
function parseRam(raw:string){
  const s=raw.trim();
  if(!s)return null;
  if(!/^\d+(?:\.0+)?$/.test(s))fail('RAM must be a whole number of GB.');
  return Number(s);
}
export function parseCatalogueCsv(csv:string):CatalogueItem[]{
  if(csv.length>800_000)fail('Catalogue file is too large.');
  const rows=readCsv(csv),header=rows.findIndex((r,i)=>i<4&&r.length===catalogueHeaders.length&&r.every((v,j)=>v.trim()===catalogueHeaders[j]));
  if(header<0)fail('Use the V7_Catalog_Export CSV with the exact 14 safe headers.');
  if(header>0&&rows[0][0].trim()!=='Catalogue publishing | SAFE FIELDS ONLY'&&rows[0][0].trim()!=='Approved product catalogue')
    fail('Unrecognised catalogue export.');
  const items:CatalogueItem[]=[],seen=new Set<string>();
  for(const raw of rows.slice(header+1)){
    if(raw.every(v=>!v.trim()))continue;
    const row=Array.from({length:14},(_,i)=>(raw[i]??'').trim());
    if(!row[0])fail('A populated catalogue row has no sales code.');
    const item=catalogueItemSchema.parse({
      salesCode:row[0],description:row[1],category:row[2],brand:row[3],condition:row[4],specification:row[5],
      ramGB:parseRam(row[6]),storage:row[7],screenSize:row[8],retailCents:parseRand(row[9]),availability:row[10],
      validUntil:parseDate(row[11]),lastUpdated:parseDate(row[12]),notes:row[13]
    });
    const key=canonicalSalesCode(item.salesCode);
    if(seen.has(key))fail('Duplicate sales code in the catalogue; publication rejected.');
    seen.add(key);items.push(item);
  }
  if(items.length===0)fail('No approved catalogue rows; existing snapshot was not replaced.');
  if(items.length>997)fail('Catalogue exceeds the fallback workbook capacity of 997 products.');
  return items;
}
