// Development-only SQLite invitation and session service; no live sheet access.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash } from 'node:crypto';

const HOUR=3600000, INVITE_TTL=48*HOUR, CHALLENGE_TTL=10*60000, SESSION_TTL=2*HOUR, IDLE_TTL=30*60000;
const hash=s=>createHash('sha256').update(s).digest('hex');
const secret=()=>randomBytes(32).toString('base64url');
const randomToken=s=>typeof s==='string' && /^[A-Za-z0-9_-]{43}$/.test(s);
const emailOf=s=>typeof s==='string'?s.trim().toLowerCase():'';
const roles=new Set(['head-office','associate']);
export class AuthError extends Error { constructor(code){super(code);this.code=code;} }
const fail=code=>{throw new AuthError(code);};
const safe=u=>({id:u.id,email:u.email,name:u.name,role:u.role,status:u.status,territories:JSON.parse(u.territories)});
const checkedIdentity=v=>{
  if(!v||v.emailVerified!==true||typeof v.subject!=='string'||!v.subject||v.subject.length>255||!emailOf(v.email).endsWith('@gmail.com'))fail('INVALID_IDENTITY');
  return {subject:v.subject,email:emailOf(v.email)};
};

export function createPersistentAuth({path,verifyIdentity,clock=Date.now}={}){
  if(typeof path!=='string'||!path||typeof verifyIdentity!=='function')fail('CONFIGURATION_REQUIRED');
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('head-office','associate')),status TEXT NOT NULL CHECK(status IN ('pending','invited','active','suspended','revoked')),
      subject TEXT UNIQUE,territories TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invitations(user_id TEXT PRIMARY KEY REFERENCES users(id),digest TEXT NOT NULL UNIQUE,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS challenges(digest TEXT PRIMARY KEY,browser_digest TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL,last_seen INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT NOT NULL,at INTEGER NOT NULL,detail TEXT NOT NULL);
  `);
  const sql=(q,...p)=>db.prepare(q).run(...p);
  const one=(q,...p)=>db.prepare(q).get(...p);
  const all=(q,...p)=>db.prepare(q).all(...p);
  const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const val=fn();db.exec('COMMIT');return val;}catch(e){db.exec('ROLLBACK');throw e;}};
  const log=(actor,action,target,detail={})=>sql('INSERT INTO audit VALUES(?,?,?,?,?,?)',randomUUID(),actor,action,target,clock(),JSON.stringify(detail));
  const getUser=id=>one('SELECT * FROM users WHERE id=?',id);
  function add(details){
    if(!details||typeof details!=='object')fail('INVALID_USER');
    const email=emailOf(details.email), name=typeof details.name==='string'?details.name.trim():'', role=details.role, territories=details.territories??[];
    if(!/^[^@\s]+@gmail\.com$/.test(email)||email.length>254||!name||name.length>160||!roles.has(role)||!Array.isArray(territories)||territories.length>20||territories.some(t=>typeof t!=='string'||t.length>100))fail('INVALID_USER');
    if(one('SELECT id FROM users WHERE email=?',email))fail('DUPLICATE_EMAIL');
    const id=randomUUID();
    sql('INSERT INTO users VALUES(?,?,?,?,?,?,?)',id,email,name,role,'pending',null,JSON.stringify(territories));
    return getUser(id);
  }
  function issue(actor,u){
    if(!u||!['pending','invited'].includes(u.status))fail('NOT_INVITABLE');
    const token=secret(), expiresAt=clock()+INVITE_TTL;
    sql('INSERT INTO invitations VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET digest=excluded.digest,expires=excluded.expires',u.id,hash(token),expiresAt);
    sql('UPDATE users SET status=? WHERE id=?','invited',u.id);
    log(actor,'invite-issued',u.id,{expiresAt});
    return {token,expiresAt}; // one-time admin delivery only; never log
  }
  function current(sessionToken,admin=false){
    if(!randomToken(sessionToken))fail('UNAUTHENTICATED');
    const s=one('SELECT s.user_id,s.expires,s.last_seen,u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=?',hash(sessionToken));
    const now=clock();
    if(!s||s.expires<=now||s.last_seen+IDLE_TTL<=now||s.status!=='active')fail('UNAUTHENTICATED');
    if(admin&&s.role!=='head-office')fail('FORBIDDEN');
    sql('UPDATE sessions SET last_seen=? WHERE digest=?',now,hash(sessionToken));
    return s;
  }
  function startSession(u){
    const token=secret(), now=clock(), expiresAt=now+SESSION_TTL;
    sql('INSERT INTO sessions VALUES(?,?,?,?)',hash(token),u.id,expiresAt,now);
    log(u.id,'session-started',u.id);
    return {token,expiresAt,actor:safe(u)};
  }
  function consumeChallenge(nonce,binding){
    if(!randomToken(nonce)||!randomToken(binding))fail('INVALID_CHALLENGE');
    // Commit consumption before checking against the remote identity provider.
    tx(()=>{
      const row=one('SELECT * FROM challenges WHERE digest=?',hash(nonce));
      if(!row||row.expires<=clock()||row.browser_digest!==hash(binding))fail('INVALID_CHALLENGE');
      sql('DELETE FROM challenges WHERE digest=?',hash(nonce));
    });
  }
  return Object.freeze({
    // Only call from a restricted operator command, never from a public route.
    bootstrap(details){return tx(()=>{
      if(one('SELECT COUNT(*) AS n FROM users').n!==0)fail('BOOTSTRAP_ALREADY_DONE');
      const user=add({...details,role:'head-office',territories:[]});
      log('bootstrap','user-registered',user.id,{role:user.role});
      const invitation=issue('bootstrap',user); return {user:safe(getUser(user.id)),invitation};
    });},
    prepareLogin(binding){return tx(()=>{
      if(!randomToken(binding))fail('INVALID_CHALLENGE');
      const now=clock(), nonce=secret();
      sql('DELETE FROM challenges WHERE expires<=? OR browser_digest=?',now,hash(binding));
      sql('DELETE FROM sessions WHERE expires<=? OR last_seen<=?',now,now-IDLE_TTL);
      sql('INSERT INTO challenges VALUES(?,?,?)',hash(nonce),hash(binding),now+CHALLENGE_TTL);
      return {nonce,expiresAt:now+CHALLENGE_TTL};
    });},
    async login({credential,nonce,binding,invitation,previousSession}={}){
      consumeChallenge(nonce,binding);
      if(typeof credential!=='string'||!credential||credential.length>20000)fail('INVALID_IDENTITY');
      let identity;try{identity=checkedIdentity(await verifyIdentity(credential,nonce));}catch{fail('INVALID_IDENTITY');}
      return tx(()=>{
        let u;
        if(invitation!==undefined&&invitation!==null&&invitation!==''){
          if(!randomToken(invitation))fail('INVALID_INVITATION');
          u=one('SELECT * FROM users WHERE email=?',identity.email);
          const i=u&&one('SELECT * FROM invitations WHERE user_id=?',u.id);
          if(!u||u.status!=='invited'||!i||i.expires<=clock()||i.digest!==hash(invitation)||one('SELECT id FROM users WHERE subject=?',identity.subject))fail('INVALID_INVITATION');
          sql("UPDATE users SET status='active',subject=? WHERE id=?",identity.subject,u.id);
          sql('DELETE FROM invitations WHERE user_id=?',u.id);
          log(u.id,'invitation-redeemed',u.id,{status:'active'});
          u=getUser(u.id);
        }else{
          u=one('SELECT * FROM users WHERE subject=?',identity.subject);
          if(!u||u.status!=='active'||u.email!==identity.email)fail('UNAUTHENTICATED');
        }
        if(randomToken(previousSession))sql('DELETE FROM sessions WHERE digest=?',hash(previousSession));
        return startSession(u);
      });
    },
    session(token){return tx(()=>safe(current(token)));},
    logout(token){return tx(()=>{
      if(!randomToken(token))return;
      const s=one('SELECT user_id FROM sessions WHERE digest=?',hash(token));
      if(s){sql('DELETE FROM sessions WHERE digest=?',hash(token));log(s.user_id,'session-ended',s.user_id);}
    });},
    register(token,details){return tx(()=>{const actor=current(token,true),u=add(details);log(actor.id,'user-registered',u.id,{role:u.role});return safe(u);});},
    invite(token,userId){return tx(()=>{const actor=current(token,true);return issue(actor.id,getUser(userId));});},
    users(token){return tx(()=>{current(token,true);return all('SELECT * FROM users ORDER BY name').map(safe);});},
    setStatus(token,id,status){return tx(()=>{
      const actor=current(token,true),u=getUser(id);
      if(!u)fail('NOT_FOUND');
      if(!['suspended','revoked'].includes(status)||u.status==='revoked')fail('INVALID_STATUS');
      if(u.role==='head-office'&&u.status==='active'&&one("SELECT COUNT(*) AS n FROM users WHERE role='head-office' AND status='active'").n<=1)fail('LAST_ADMIN');
      sql('UPDATE users SET status=? WHERE id=?',status,id);sql('DELETE FROM invitations WHERE user_id=?',id);sql('DELETE FROM sessions WHERE user_id=?',id);
      log(actor.id,'user-status-changed',id,{before:u.status,after:status});return safe(getUser(id));
    });},
    audit(token){return tx(()=>{current(token,true);return all('SELECT actor_id,action,target_id,at,detail FROM audit ORDER BY at,id').map(r=>({...r,detail:JSON.parse(r.detail)}));});},
    close(){db.close();}
  });
}
