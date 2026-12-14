import test from 'node:test';import assert from 'node:assert/strict';import {probeCreate,probeQuery,probeStatus} from './src/payment-probe.mjs';
const store=()=>{const m=new Map();return {get:async k=>structuredClone(m.get(k)),put:async(k,v)=>m.set(k,structuredClone(v))}};
const opts={paused:true,pilotVerified:async()=>true};
test('isolated probe uses production amount and name, stores one attempt, never exposes link',async()=>{
 const s=store();let n=0;const client={createOrder:async x=>{n++;assert.equal(x.name,'月卡');assert.equal(x.cents,500);return {...x,tradeNo:'test',payUrl:'https://pay.336sc.cn/cashier/test'}},lookupOrder:async x=>({...x,status:'0'})};
 await assert.rejects(()=>probeCreate(s,client,{checked:true,cents:500},{...opts,paused:false}),/PROBE_NOT_ALLOWED/);
 const a=await probeCreate(s,client,{checked:true,cents:500},opts);assert.equal(a.linkVerified,true);assert.equal(a.payUrl,undefined);assert.equal((await probeCreate(s,client,{checked:true,cents:500},opts)).id,a.id);assert.equal(n,1);
 assert.equal((await probeQuery(s,client,{id:a.id})).queryVerified,true);assert.equal((await probeStatus(s)).state,'pending');
});
test('ambiguous creation is not retried',async()=>{const s=store();let n=0;const client={createOrder:async()=>{n++;throw Error('PAYMENT_NETWORK_TIMEOUT')}};const a=await probeCreate(s,client,{checked:true,cents:500},opts);assert.equal(a.state,'review');assert.equal(a.error,'PAYMENT_NETWORK_TIMEOUT');await probeCreate(s,client,{checked:true,cents:500},opts);assert.equal(n,1)});
