import test from 'node:test';
import assert from 'node:assert/strict';
import {callbackParams,reconcileBatch,serialQueue} from './src/payment-recovery.mjs';
test('callback accepts GET and form POST, preserves duplicates for signature parser, rejects ambiguous inputs',async()=>{
 assert.equal(await callbackParams(new Request('https://example.invalid/c?sign=a%2Bb')),'sign=a%2Bb');
 assert.equal(await callbackParams(new Request('https://example.invalid/c',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'pid=a&pid=b'})),'pid=a&pid=b');
 await assert.rejects(()=>callbackParams(new Request('https://example.invalid/c?pid=a',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'pid=b'})),/INVALID_NOTIFICATION/);
 await assert.rejects(()=>callbackParams(new Request('https://example.invalid/c',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})),/INVALID_CONTENT_TYPE/);
 await assert.rejects(()=>callbackParams(new Request('https://example.invalid/c',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'x'.repeat(8193)})),/TOO_LARGE/);
});
test('bounded recovery only checks existing orders and isolates provider errors',async()=>{
 const calls=[],db={exec:(q,...args)=>{if(q.startsWith('SELECT')){assert.match(q,/LIMIT 3/);return {toArray:()=>[{order_id:'a'},{order_id:'b'},{order_id:'c'}]}}calls.push(args)}};
 const service={reconcile:async id=>{if(id==='b')throw Error('NETWORK');return {state:id==='a'?'paid':'pending'}}};
 assert.deepEqual(await reconcileBatch(db,service,()=>100000),{checked:3,paid:1,failed:1});
 assert.deepEqual(calls,[['a',100000],['b',100000],['c',100000]]);
});

test('pilot queue preserves order and remains usable after callback rejection',async()=>{
 const q=serialQueue(2),seen=[];
 let release;
 const first=q(async()=>{seen.push('first');await new Promise(r=>release=r);throw Error('INVALID_NOTIFICATION')});
 const second=q(async()=>{seen.push('second');return 2});
 await assert.rejects(()=>q(()=>3),/PILOT_BUSY/);
 release();
 await assert.rejects(()=>first,/INVALID_NOTIFICATION/);
 assert.equal(await second,2);assert.equal(await q(()=>3),3);
 assert.deepEqual(seen,['first','second']);
});
