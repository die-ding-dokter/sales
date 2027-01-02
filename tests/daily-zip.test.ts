import {test} from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateRawSync} from 'node:zlib';
import {dailyZip} from '../prototype/invitation-auth/bank-ui.js';
import {nativeBankHeaders,inspectNativeBankCsv} from '../shared/bank.js';

function fixture(csv:string,method=8){
 const name=Buffer.from('account_transaction_history_2026_01_01.csv');
 const plain=Buffer.from(csv),data=method?deflateRawSync(plain):plain;
 const local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);central.writeUInt32LE(0x02014b50);end.writeUInt32LE(0x06054b50);
 local.writeUInt16LE(0x808,6);local.writeUInt16LE(method,8);local.writeUInt16LE(name.length,26);
 central.writeUInt16LE(0x808,8);central.writeUInt16LE(method,10);central.writeUInt16LE(name.length,28);
 central.writeUInt32LE(crc32(plain),16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(plain.length,24);
 const body=Buffer.concat([local,name,data,central.subarray(16,28)]);
 end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(46+name.length,12);end.writeUInt32LE(body.length,16);
 return Buffer.concat([body,central,name,end]);
}
test('daily ZIP preserves native preview and rejects invalid input',async()=>{
 const csv=nativeBankHeaders.join(',')+'\r\n';
 for(const method of [0,8]){
   const zip=fixture(csv,method);
   const result=await dailyZip(zip);
   assert.equal(result,csv);
   assert.equal(inspectNativeBankCsv(result)?.rowCount,0);
   for(const offset of [0,6,30,78,zip.length-12,zip.length-14]){
     const changed=Buffer.from(zip);changed[offset]^=1;
     await assert.rejects(dailyZip(changed));
   }
 }
 await assert.rejects(dailyZip(fixture('unknown,columns')));
 await assert.rejects(dailyZip(fixture(csv+'a'.repeat(500001))));
});
