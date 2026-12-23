// Loopback-only development HTTP adapter; NOT for production or public hosting.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AuthError } from './persistent-auth.mjs';

const COOKIE='ddd_dev_session', BINDING='ddd_dev_binding';
const frontend = new Map([
  ['/', ['text/html', 'auth-ui.html']],
  ['/auth-ui.js', ['text/javascript', 'auth-ui.js']],
  ['/auth-ui.css', ['text/css', 'auth-ui.css']]
]);
function serveFrontend(res,path){
  const [type,file]=frontend.get(path);
  const bytes=readFileSync(new URL(file,import.meta.url));
  res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Content-Length':bytes.length,'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer-when-downgrade','Cross-Origin-Opener-Policy':'same-origin-allow-popups',
    'Content-Security-Policy':"default-src 'none'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' https://accounts.google.com/gsi/style; img-src 'self' data:; connect-src 'self' https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"});
  res.end(bytes);
}
const opaque=()=>randomBytes(32).toString('base64url');
const validToken=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const allowedAddresses=new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
const errorCodes=new Map([['UNAUTHENTICATED',401],['INVALID_IDENTITY',401],['INVALID_CHALLENGE',400],['INVALID_INVITATION',403],['FORBIDDEN',403],['NOT_FOUND',404],['LAST_ADMIN',409],['DUPLICATE_EMAIL',409],['NOT_INVITABLE',409],['INVALID_USER',400],['INVALID_STATUS',400]]);
const cookie=(key,value,age)=>key+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age;
function readCookies(req){
  const map=new Map();
  for(const part of (req.headers.cookie??'').split(';')){
    const at=part.indexOf('=');if(at<0)continue;
    const key=part.slice(0,at).trim(),value=part.slice(at+1).trim();
    if([COOKIE,BINDING].includes(key)){if(map.has(key))throw new AuthError('UNAUTHENTICATED');if(validToken(value))map.set(key,value);}
  }
  return map;
}
function respond(res,status,data,headers={}){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",...headers});
  res.end(JSON.stringify(data));
}
async function body(req){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))throw new AuthError('JSON_REQUIRED');
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>32768)throw new AuthError('BODY_TOO_LARGE');chunks.push(chunk);}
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
export function createDevAuthServer({service,clientId,origin='http://localhost:5173'}={}){
  if(!service||typeof clientId!=='string'||!clientId.endsWith('.apps.googleusercontent.com'))throw Error('Development configuration required');
  const url=new URL(origin);
  if(url.protocol!=='http:'||!['localhost','127.0.0.1'].includes(url.hostname)||url.origin!==origin)throw Error('Loopback development origin required');
  return createServer(async(req,res)=>{
    try{
      if(!allowedAddresses.has(req.socket.remoteAddress)||req.headers.host!==url.host){respond(res,403,{error:'FORBIDDEN'});return;}
      if(req.method==='POST'&&(req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')){respond(res,403,{error:'FORBIDDEN'});return;}
      const requestUrl=new URL(req.url,origin);
      if(requestUrl.origin!==origin||requestUrl.search||requestUrl.hash){respond(res,400,{error:'INVALID_REQUEST'});return;}
      const path=requestUrl.pathname, cookies=readCookies(req),session=cookies.get(COOKIE);
      if(req.method==='GET'&&frontend.has(path)){serveFrontend(res,path);return;}
      if(req.method==='GET'&&path==='/api/auth/config'){respond(res,200,{clientId,development:true});return;}
      if(req.method==='GET'&&path==='/api/auth/session'){respond(res,200,{actor:service.session(session)});return;}
      if(req.method==='GET'&&path==='/api/admin/users'){respond(res,200,{users:service.users(session)});return;}
      if(req.method==='GET'&&path==='/api/admin/audit'){respond(res,200,{audit:service.audit(session)});return;}
      if(req.method!=='POST'){respond(res,404,{error:'NOT_FOUND'});return;}
      const b=await body(req);
      if(path==='/api/auth/challenge'){
        const binding=cookies.get(BINDING)??opaque(),challenge=service.prepareLogin(binding);
        respond(res,200,challenge,{'Set-Cookie':cookie(BINDING,binding,600)});return;
      }
      if(path==='/api/auth/login'){
        const result=await service.login({credential:b.credential,nonce:b.nonce,binding:cookies.get(BINDING),invitation:b.invitation,previousSession:session});
        respond(res,200,{actor:result.actor,expiresAt:result.expiresAt},{'Set-Cookie':[cookie(COOKIE,result.token,7200),cookie(BINDING,'',0)]});return;
      }
      if(path==='/api/auth/logout'){
        service.logout(session);respond(res,200,{ok:true},{'Set-Cookie':[cookie(COOKIE,'',0),cookie(BINDING,'',0)]});return;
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
