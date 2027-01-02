import {test} from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {createDevAuthServer} from './dev-auth-http.mjs';

test('Private Codespaces challenge requires matching external HTTPS context for rewritten origins', async t=>{
  const host='pilot-5173.app.github.dev';
  const origin='https://'+host;
  const server=createDevAuthServer({
    service:{prepareLogin:()=>({nonce:'test'})}, clientId:'test.apps.googleusercontent.com',
    privateCodespace:true,origin,env:{CODESPACES:'true',CODESPACE_NAME:'pilot',GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:'app.github.dev'}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const headers={host:'localhost:5173','x-forwarded-host':host,'x-forwarded-proto':'https',
    origin:'http://localhost:5173',referer:origin+'/','sec-fetch-site':'same-origin','content-type':'application/json'};
  async function check(change,status){
    const actual=await new Promise((resolve,reject)=>{
      request({hostname:'127.0.0.1',port:server.address().port,path:'/api/auth/challenge',
        method:'POST',headers:{...headers,...change}},res=>{
          res.resume();
          resolve(res.statusCode);
        }).on('error',reject).end('{}');
    });
    assert.equal(actual,status,JSON.stringify(change));
  }
  await check({},200);
  await check({origin:'https://localhost:5173'},200);
  await check({origin},200);
  for(const change of [{origin:'null'},{origin:'http://localhost:5174'},{referer:''},
    {'x-forwarded-host':'other.app.github.dev'},{'x-forwarded-proto':'http'},
    {'sec-fetch-site':'cross-site'},{'sec-fetch-site':''},{host:'other.invalid'}]){
    await check(change,403);
  }
});
