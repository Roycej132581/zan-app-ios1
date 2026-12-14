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

import {probeList,probeOwns,probeNotify} from './src/payment-probe.mjs';
test('all catalog prices are isolated, catalog-derived, and callbacks route to the matching amount',async()=>{
 const s=store(),catalog={variants:[{id:'qq-level-month',name:'月卡',cents:500},{id:'qq-level-quarter',name:'季卡',cents:1200},{id:'qq-level-half-year',name:'半年卡',cents:2200},{id:'qq-level-year',name:'年卡',cents:4500}]},cfg={...opts,catalog};
 let n=0;const client={createOrder:async x=>({...x,tradeNo:'trade-'+(++n),payUrl:'https://pay.336sc.cn/cashier/trade-'+n}),lookupOrder:async x=>({...x,status:'0'}),verifyPaidNotification:async(q,x)=>({...x,provider:'mengbai-rsa-v2'})};
 await assert.rejects(()=>probeCreate(s,client,{checked:true,sku:'qq-level-year',cents:500},cfg),/PRICE_CHANGED/);
 const all=[];for(const p of catalog.variants){const a=await probeCreate(s,client,{checked:true,sku:p.id,cents:p.cents},cfg);assert.equal(a.cents,p.cents);assert.equal(a.sku,p.id);assert.equal(a.linkVerified,true);assert.equal((await probeQuery(s,client,{id:a.id},catalog)).queryVerified,true);all.push(a);}
 assert.equal(n,4);assert.equal(new Set(all.map(x=>x.id)).size,4);assert.equal((await probeList(s,catalog)).length,4);
 assert.equal((await probeCreate(s,client,{checked:true,sku:'qq-level-year',cents:4500},cfg)).id,all[3].id);assert.equal(n,4);
 assert.equal(await probeOwns(s,{variants:[]},all[3].id),true);assert.equal((await probeNotify(s,client,new URLSearchParams({out_trade_no:all[3].id}),catalog)).state,'paid');
 assert.equal((await probeList(s,catalog))[0].probe.state,'pending');
});

import {catalogReleaseEvidence} from './src/payment-probe.mjs';
test('release blocks untested products, modified amounts, and failed signed query evidence',async()=>{
 const s=store(),p={id:'qq-level-month',name:'月卡',cents:500},catalog={variants:[p]},cfg={...opts,catalog};
 const client={createOrder:async x=>({...x,tradeNo:'m',payUrl:'https://pay.336sc.cn/cashier/m'}),lookupOrder:async x=>({...x,status:'0'})};
 assert.equal((await catalogReleaseEvidence(s,catalog)).ready,false);
 const a=await probeCreate(s,client,{checked:true,cents:500},cfg);
 assert.equal((await catalogReleaseEvidence(s,catalog)).ready,false);
 await probeQuery(s,client,{id:a.id},catalog);
 assert.deepEqual(await catalogReleaseEvidence(s,catalog),{total:1,verified:1,ready:true});
 assert.equal((await catalogReleaseEvidence(s,{variants:[{...p,cents:600}]})).ready,false);
 assert.equal((await catalogReleaseEvidence(s,{variants:[p,{id:'new',name:'新商品',cents:700}]})).ready,false);
 await probeQuery(s,{lookupOrder:async x=>({...x,cents:1,status:'0'})},{id:a.id},catalog);
 assert.equal((await catalogReleaseEvidence(s,catalog)).ready,false);
});
