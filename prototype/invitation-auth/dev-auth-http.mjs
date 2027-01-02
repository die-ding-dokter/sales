// Loopback-bound development HTTP adapter; optional private Codespaces HTTPS. NOT for production or public hosting.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AuthError } from './persistent-auth.mjs';

const frontend = new Map([
  ['/', ['text/html', 'auth-ui.html']],
  ['/auth-ui.js', ['text/javascript', 'auth-ui.js']],
  ['/auth-ui.css', ['text/css', 'auth-ui.css']],
  ['/sales-ui.js', ['text/javascript', 'sales-ui.js']],
  ['/quote-ui.js', ['text/javascript','quote-ui.js']],
  ['/order-ui.js', ['text/javascript','order-ui.js']],
  ['/receiving-ui.js', ['text/javascript','receiving-ui.js']],
  ['/bank-ui.js', ['text/javascript','bank-ui.js']],
  ['/quote-response', ['text/html','quote-response.html']],
  ['/quote-response.js', ['text/javascript','quote-response.js']],
  ['/confirm', ['text/html','customer-confirm.html']],
  ['/customer-confirm.js', ['text/javascript','customer-confirm.js']]
]);
function serveFrontend(res,path){
  const [type,file]=frontend.get(path);
  const bytes=readFileSync(new URL(file,import.meta.url));
  const customerConfirmation=path==='/confirm'||path==='/customer-confirm.js'||path==='/quote-response'||path==='/quote-response.js';
  res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Content-Length':bytes.length,'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':customerConfirmation?'no-referrer':'no-referrer-when-downgrade','Cross-Origin-Opener-Policy':'same-origin-allow-popups',
    'Content-Security-Policy':customerConfirmation?"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'":"default-src 'none'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' https://accounts.google.com/gsi/style; img-src 'self' data:; connect-src 'self' https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"});
  res.end(bytes);
}
const opaque=()=>randomBytes(32).toString('base64url');
const validToken=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const allowedAddresses=new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
const errorCodes=new Map([['UNAUTHENTICATED',401],['INVALID_IDENTITY',401],['INVALID_CHALLENGE',400],['INVALID_INVITATION',403],['FORBIDDEN',403],['NOT_FOUND',404],['LAST_ADMIN',409],['DUPLICATE_EMAIL',409],['NOT_INVITABLE',409],['INVALID_USER',400],['INVALID_STATUS',400]]);
const cookie=(key,value,age)=>key+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age;
function readCookies(req,names){
  const map=new Map(),seen=new Set();
  for(const part of (req.headers.cookie??'').split(';')){
    const at=part.indexOf('=');if(at<0)continue;
    const key=part.slice(0,at).trim(),value=part.slice(at+1).trim();
    if(names.includes(key)){if(seen.has(key))throw new AuthError('UNAUTHENTICATED');seen.add(key);if(validToken(value))map.set(key,value);}
  }
  return map;
}
function respond(res,status,data,headers={}){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",...headers});
  res.end(JSON.stringify(data));
}
async function body(req,maxBytes=32768){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw new AuthError('JSON_REQUIRED');
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw new AuthError('BODY_TOO_LARGE');chunks.push(chunk);}
  let b;try{b=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new AuthError('INVALID_JSON');}
  if(!b||Array.isArray(b)||typeof b!=='object')throw new AuthError('INVALID_JSON');
  return b;
}
const publicMessages={
  UNAUTHENTICATED:'Sign in with an activated, approved account.',
  INVALID_IDENTITY:'Google identity could not be verified.',
  INVALID_CHALLENGE:'Restart the sign-in attempt.',
  INVALID_INVITATION:'Invitation invalid, expired, used or not issued to this account.',
  FORBIDDEN:'Action not permitted.'
};
export function createDevAuthServer({service,clientId,origin='http://localhost:5173',privateCodespace=false,env=process.env,operations}={}){
  if(!service||typeof clientId!=='string'||!clientId.endsWith('.apps.googleusercontent.com'))throw Error('Development configuration required');
  const url=new URL(origin);
  if(url.origin!==origin)throw Error('Exact development origin required');
  if(privateCodespace===true){
    if(env.CODESPACES!=='true'||!/^[-a-z0-9]+$/.test(env.CODESPACE_NAME??'')||env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN!=='app.github.dev'||origin!==`https://${env.CODESPACE_NAME}-5173.app.github.dev`)throw Error('Exact private Codespaces HTTPS origin required');
  }else if(privateCodespace!==false||url.protocol!=='http:'||!['localhost','127.0.0.1'].includes(url.hostname))throw Error('Loopback development origin required');
  const COOKIE=privateCodespace?'__Host-ddd_dev_session':'ddd_dev_session',BINDING=privateCodespace?'__Host-ddd_dev_binding':'ddd_dev_binding';
  const makeCookie=(key,value,age)=>cookie(key,value,age)+(privateCodespace?'; Secure':'');
  return createServer(async(req,res)=>{
    try{
      const host=req.headers.host, forwardedHost=req.headers['x-forwarded-host'], forwardedProto=req.headers['x-forwarded-proto'];
      // No wildcard or arbitrary external hosts. Trust proxy metadata only on a local connection.
      const matchingHost=host===url.host||privateCodespace&&['localhost:5173','127.0.0.1:5173'].includes(host)&&forwardedHost===url.host&&forwardedProto==='https';
      const matchingForwarded=!privateCodespace||((forwardedHost===undefined||forwardedHost===url.host)&&(forwardedProto===undefined||forwardedProto==='https'));
      if(!allowedAddresses.has(req.socket.remoteAddress)||!matchingHost||!matchingForwarded){respond(res,403,{error:'FORBIDDEN'});return;}
      const fetchSite=req.headers['sec-fetch-site'];
      // Private Codespaces rewrites Origin while preserving the external referrer.
      const proxyOrigin = privateCodespace && host==="localhost:5173" && forwardedHost===url.host && forwardedProto==="https" &&
        ["https://localhost:5173","http://localhost:5173"].includes(req.headers.origin) && fetchSite==="same-origin" && req.headers.referer===origin+"/";
      const validOrigin = req.headers.origin===origin || proxyOrigin;
      if(req.method==='POST'&&(!validOrigin||(fetchSite!==undefined&&fetchSite!=='same-origin'))){respond(res,403,{error:'FORBIDDEN'});return;}
      const requestUrl=new URL(req.url,origin);
      if(requestUrl.origin!==origin||requestUrl.search||requestUrl.hash){respond(res,400,{error:'INVALID_REQUEST'});return;}
      const path=requestUrl.pathname;
      if(path.startsWith('/api/')&&((req.headers.origin!==undefined&&!validOrigin)||fetchSite==='cross-site'||fetchSite==='same-site')){respond(res,403,{error:'FORBIDDEN'});return;}
      const cookies=readCookies(req,[COOKIE,BINDING]),session=cookies.get(COOKIE);
      if(req.method==='GET'&&frontend.has(path)){
        if(!operations&&(path==='/confirm'||path==='/customer-confirm.js'||path==='/quote-response'||path==='/quote-response.js')){respond(res,404,{error:'NOT_FOUND'});return;}
        serveFrontend(res,path);return;
      }
      if(req.method==='GET'&&path==='/api/auth/config'){respond(res,200,{clientId,development:true});return;}
      if(req.method==='GET'&&path==='/api/auth/session'){respond(res,200,{actor:service.session(session),...(operations?{features:{customers:true}}:{})});return;}
      if(req.method==='GET'&&path==='/api/admin/users'){respond(res,200,{users:service.users(session)});return;}
      if(req.method==='GET'&&path==='/api/admin/audit'){respond(res,200,{audit:service.audit(session)});return;}
      if(req.method!=='POST'){respond(res,404,{error:'NOT_FOUND'});return;}
      const publishing=path==='/api/operations/catalogue/publish';
      const importing=path==='/api/operations/bank/import';
      if(publishing||importing){
        if(!operations){respond(res,404,{error:'NOT_FOUND'});return;}
        if(!session)throw new AuthError('UNAUTHENTICATED');
        if(service.session(session).role!=='head-office')throw new AuthError('FORBIDDEN');
      }
      const b=await body(req,publishing?1_600_000:importing?1_200_000:32768);
      // Opt-in customer pilot: only after existing host, origin, fetch-site,
      // cookie and bounded JSON checks. The business handler revalidates session.
      if(path.startsWith('/api/operations/')){
        if(!operations){respond(res,404,{error:'NOT_FOUND'});return;}
        const result=await operations.handle({method:req.method,pathname:path,session,payload:b});
        respond(res,result.status,result.body);return;
      }
      if(path==='/api/auth/challenge'){
        const binding=cookies.get(BINDING)??opaque(),challenge=service.prepareLogin(binding);
        respond(res,200,challenge,{'Set-Cookie':makeCookie(BINDING,binding,600)});return;
      }
      if(path==='/api/auth/login'){
        const result=await service.login({credential:b.credential,nonce:b.nonce,binding:cookies.get(BINDING),invitation:b.invitation,previousSession:session});
        respond(res,200,{actor:result.actor,expiresAt:result.expiresAt},{'Set-Cookie':[makeCookie(COOKIE,result.token,7200),makeCookie(BINDING,'',0)]});return;
      }
      if(path==='/api/auth/logout'){
        service.logout(session);respond(res,200,{ok:true},{'Set-Cookie':[makeCookie(COOKIE,'',0),makeCookie(BINDING,'',0)]});return;
      }
      if(path==='/api/admin/register'){respond(res,201,{user:service.register(session,{name:b.name,email:b.email,role:b.role,territories:b.territories})});return;}
      if(path==='/api/admin/invite'){respond(res,200,{invitation:service.invite(session,b.userId)});return;}
      if(path==='/api/admin/status'){respond(res,200,{user:service.setStatus(session,b.userId,b.status)});return;}
      respond(res,404,{error:'NOT_FOUND'});
    }catch(e){
      if(e instanceof AuthError){const status=errorCodes.get(e.code)??(e.code==='BODY_TOO_LARGE'?413:e.code==='JSON_REQUIRED'?415:400);respond(res,status,{error:e.code,message:publicMessages[e.code]??'Request not accepted.'});}
      else respond(res,500,{error:'DEVELOPMENT_SERVER_ERROR'});
    }
  });
}
