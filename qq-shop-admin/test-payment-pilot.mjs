import test from 'node:test';
import assert from 'node:assert/strict';
import {pilotStatus,pilotCreate,pilotQuery,pilotNotify,pilotScheduledCheck,pilotReleaseEvidence,releaseBlocker} from './src/payment-pilot.mjs';
const store=()=>{const m=new Map();return {get:async k=>m.get(k),put:async(k,v)=>m.set(k,structuredClone(v))}};
test('isolated single-cent pilot only creates once, requires explicit acknowledgement, verifies query and callback',async()=>{
 const s=store();let creates=0;
 const client={createOrder:async x=>{creates++;assert.equal(x.cents,1);return {...x,tradeNo:'pilot-trade',payUrl:'https://pay.336sc.cn/cashier/pilot-trade'}},lookupOrder:async x=>({...x,status:'1'}),verifyPaidNotification:async(q,x)=>{if(!new URLSearchParams(q).has('mock'))throw Error('INVALID_SIGNATURE');return {...x,provider:'mengbai-rsa-v2'}}};
 assert.equal(await pilotStatus(s),null);
 await assert.rejects(()=>pilotCreate(s,client,{checked:true,cents:2}),/INVALID_INPUT/);
 const p=await pilotCreate(s,client,{checked:true,cents:1});
 assert.equal(p.state,'pending');assert.equal((await pilotCreate(s,client,{checked:true,cents:1})).id,p.id);assert.equal(creates,1);
 await assert.rejects(()=>pilotNotify(s,client,new URLSearchParams({out_trade_no:'real-order'})),/ORDER_NOT_FOUND/);
 await assert.rejects(()=>pilotNotify(s,client,new URLSearchParams({out_trade_no:p.id})),/INVALID_SIGNATURE/);
 assert.equal((await pilotQuery(s,client,{id:p.id})).state,'paid');
 const paid=await pilotNotify(s,client,new URLSearchParams({out_trade_no:p.id,mock:'yes'}));
 assert.equal(paid.callbackVerified,true);assert.equal(paid.queryVerified,true);assert.equal(creates,1);
});
test('ambiguous provider failure never creates a second test order',async()=>{
 const s=store();let n=0;const client={createOrder:async()=>{n++;throw Error('PAYMENT_NETWORK_FAILED')}};
 const p=await pilotCreate(s,client,{checked:true,cents:1});assert.equal(p.state,'review');
 assert.equal((await pilotCreate(s,client,{checked:true,cents:1})).id,p.id);assert.equal(n,1);
});

test('scheduled verification checks only existing paid pilot and never creates another order',async()=>{
 const s=store();let creates=0,queries=0;
 const client={createOrder:async x=>{creates++;return {...x,tradeNo:'pilot-trade',payUrl:'https://pay.336sc.cn/cashier/pilot-trade'}},lookupOrder:async x=>{queries++;return {...x,status:'1'}}};
 assert.deepEqual(await pilotScheduledCheck(s,client),{checked:false});
 const p=await pilotCreate(s,client,{checked:true,cents:1});
 assert.deepEqual(await pilotScheduledCheck(s,client),{checked:false});
 await pilotQuery(s,client,{id:p.id});
 assert.deepEqual(await pilotScheduledCheck(s,client),{checked:true,verified:true});
 assert.equal((await pilotStatus(s)).scheduledCheck.verified,true);
 assert.deepEqual(await pilotScheduledCheck(s,client),{checked:false});
 assert.equal(creates,1);assert.equal(queries,2);
});

test('release evidence requires paid and scheduled proof and never mislabels polling as a verified callback',()=>{
 assert.equal(pilotReleaseEvidence(null).settlementEvidence,false);
 const p={state:'paid',cents:1,queryVerified:true,callbackVerified:false};
 assert.equal(pilotReleaseEvidence(p).settlementEvidence,false);
 assert.deepEqual(pilotReleaseEvidence({...p,scheduledCheck:{verified:true}}),{paid:true,scheduled:true,callback:false,settlementEvidence:true});
 assert.equal(pilotReleaseEvidence({...p,cents:2,scheduledCheck:{verified:true}}).settlementEvidence,false);
});

test('production release requires paid pilot, delivery, fresh bot and explicit acceptance of polling fallback',()=>{
 const e={settlementEvidence:true,callback:false},c={deliveryEnabled:true},b={state:'heartbeat'};
 assert.equal(releaseBlocker(e,c,b,{}),'CALLBACK_OR_FALLBACK_ACK_REQUIRED');
 assert.equal(releaseBlocker(e,c,b,{acceptPollingFallback:true}),null);
 assert.equal(releaseBlocker({...e,callback:true},c,b,{}),null);
 assert.equal(releaseBlocker(e,{deliveryEnabled:false},b,{acceptPollingFallback:true}),'DELIVERY_NOT_ENABLED');
 assert.equal(releaseBlocker(e,c,{state:'stale'},{acceptPollingFallback:true}),'BOT_NOT_ONLINE');
 assert.equal(releaseBlocker({settlementEvidence:false},c,b,{acceptPollingFallback:true}),'PILOT_EVIDENCE_REQUIRED');
});
