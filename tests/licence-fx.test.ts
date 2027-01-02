import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {licenceRates,licenceDay} from '../prototype/operations/licence-fx.ts';

test('05:00 SAST licence rollover, replay, restart and cost snapshots',async()=>{
  const db=new DatabaseSync(':memory:');
  let time=Date.parse('2027-01-01T02:59:59Z'),calls=0,raw=18.01;
  const create=()=>licenceRates(db,'fixture',async()=>{calls++;return {base:'USD',timestamp:time/1000,rates:{ZAR:raw}};},()=>time);
  const s=create();
  assert.equal(licenceDay(time),'2026-12-31');
  await s.refresh();
  const old=s.licenceCost(10025);
  assert.equal(old.zarCents,190475);
  raw=18;
  await create().refresh();
  assert.equal(calls,1);
  time+=1000;
  assert.equal(licenceDay(time),'2027-01-01');
  assert.throws(()=>s.licenceCost(100),/PENDING/);
  await Promise.all([s.refresh(),s.refresh()]);
  assert.equal(s.licenceCost(10025).zarCents,180450);
  assert.equal(old.rate.applied,19);
  assert.equal(db.prepare('SELECT count(*) n FROM ops_licence_fx').get()?.n,2);
  assert.throws(()=>db.exec('DELETE FROM ops_licence_fx'),/LOCKED/);
  db.close();
});
test('reject unavailable, stale, future, reversed or invalid feeds',async()=>{
  const db=new DatabaseSync(':memory:');
  const now=()=>Date.parse('2027-01-04T03:00:00Z');
  for(const [base,offset,ZAR] of [['USD',-7201,18],['USD',60,18],['ZAR',0,18],['USD',0,0],['USD',0,NaN]] as const){
    const s=licenceRates(db,'fixture',async()=>({base,timestamp:now()/1000+offset,rates:{ZAR}}),now);
    await assert.rejects(s.refresh(),/STALE/);
    assert.throws(()=>s.licenceCost(100),/PENDING/);
  }
  const s=licenceRates(db,'fixture',async()=>{throw Error('offline')},now);
  await assert.rejects(s.refresh(),/offline/);
  assert.throws(()=>s.licenceCost(100),/PENDING/);
  db.close();
});