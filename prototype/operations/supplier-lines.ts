type Line={line_reference:string,quantity:number,unit_cost_cents:number};
type Review={line:string,qty:number,cents:number,quote:boolean,sku:boolean,price:boolean,stock:boolean,approved:boolean};
export function evaluateSupplierLines(lines:Line[],reviews:Review[],used:Record<string,number>,eligible:Set<string>){
  if(!reviews.length||new Set(reviews.map(x=>x.line)).size!==reviews.length)return null;
  let goods=0;
  const items=[];
  for(const r of reviews){
    const l=lines.find(x=>x.line_reference===r.line);
    if(!l)return null;
    const remaining=l.quantity-(used[r.line]??0);
    if(!Number.isSafeInteger(r.qty)||r.qty<0||r.qty>remaining||!remaining)return null;
    const match=r.cents===l.unit_cost_cents;
    if(r.approved&&(!r.quote||!r.sku||!r.price||!match||!r.stock||!r.qty||!eligible.has(r.line)))return null;
    const units=r.approved?r.qty:0;
    goods+=units*l.unit_cost_cents;
    if(!Number.isSafeInteger(goods))return null;
    items.push({...r,units,backorder:remaining-units,status:!match?'Price discrepancy':units?'Ready for payment':r.stock&&!r.qty?'On back order':'Awaiting confirmation'});
  }
  return {items,goods};
}
