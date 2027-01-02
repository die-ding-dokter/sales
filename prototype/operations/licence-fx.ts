// Development only. Run startLicenceClock in one persistent server process.
// Each database belongs to one business. No client-facing credentials.
import type {DatabaseSync} from 'node:sqlite';

export function licenceDay(ms:number){
  // 05:00 Africa/Johannesburg = 03:00 UTC.
  return new Date(ms-3*3600000).toISOString().slice(0,10);
}
type Feed = ()=>Promise<{base:string,timestamp:number,rates:{ZAR:number}}>;
export function openExchangeFeed(appId:string):Feed {
  if(!appId.trim())throw Error('FX_CONFIGURATION');
  return async()=>{
    const url=new URL('https://openexchangerates.org/api/latest.json');
    url.searchParams.set('app_id',appId);
    url.searchParams.set('symbols','ZAR');
    const response=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!response.ok)throw Error('FX_UNAVAILABLE');
    return await response.json();
  };
}
export function licenceRates(db:DatabaseSync,source:string,feed:Feed,now=Date.now){
  if(!source.trim())throw Error('FX_SOURCE');
  db.exec(`CREATE TABLE IF NOT EXISTS ops_licence_fx(
    day TEXT PRIMARY KEY, source TEXT NOT NULL, published INTEGER NOT NULL,
    captured INTEGER NOT NULL, raw REAL NOT NULL, applied INTEGER NOT NULL CHECK(applied>0));
    CREATE TRIGGER IF NOT EXISTS fx_locked BEFORE UPDATE ON ops_licence_fx
      BEGIN SELECT RAISE(ABORT,'FX_LOCKED'); END;
    CREATE TRIGGER IF NOT EXISTS fx_retained BEFORE DELETE ON ops_licence_fx
      BEGIN SELECT RAISE(ABORT,'FX_LOCKED'); END;`);
  const lookup=(day:string)=>db.prepare('SELECT * FROM ops_licence_fx WHERE day=?').get(day);
  return {
    async refresh(){
      const day=licenceDay(now());
      const prior=lookup(day);
      if(prior)return prior;
      const data=await feed();
      const captured=now(),published=data.timestamp*1000,raw=data.rates?.ZAR;
      if(licenceDay(captured)!==day||data.base!=='USD'||!Number.isSafeInteger(data.timestamp)||
        published>captured||captured-published>7200000||!Number.isFinite(raw)||raw<=0||
        !Number.isSafeInteger(Math.ceil(raw)))throw Error('FX_INVALID_OR_STALE');
      db.prepare('INSERT INTO ops_licence_fx VALUES(?,?,?,?,?,?) ON CONFLICT(day) DO NOTHING')
        .run(day,source,published,captured,raw,Math.ceil(raw));
      return lookup(day)!;
    },
    licenceCost(usdCents:number){
      const rate=lookup(licenceDay(now()));
      if(!rate)throw Error('FX_PENDING');
      const zarCents=usdCents*Number(rate.applied);
      if(!Number.isSafeInteger(usdCents)||usdCents<0||!Number.isSafeInteger(zarCents))throw Error('FX_AMOUNT');
      return {usdCents,zarCents,rate};
    }
  };
}
export function startLicenceClock(service:ReturnType<typeof licenceRates>,alert:()=>void){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
  async function run(){
    let delay=60000;
    try{
      const row=await service.refresh();
      delay=Math.max(1000,Date.parse(row.day+'T03:00:00Z')+86400000-Date.now());
    }catch{alert();}
    if(!stopped)timer=setTimeout(run,delay);
  }
  void run();
  return ()=>{stopped=true;clearTimeout(timer);};
}
