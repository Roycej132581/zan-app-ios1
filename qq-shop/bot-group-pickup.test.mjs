import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groupPickupTracker} from './bot-group-pickup.mjs';
const link='购买 https://niuniu-qq-shop-admin.roycej132.workers.dev/shop/start?sku=qq-level-month\n付款后提卡';
test('group only gets a single public URL reply after verified paid signal, anchored to original message',async()=>{
 let paid=false,now=1000;
 const ref='a'.repeat(32), sent=[];
 const tracker=groupPickupTracker({token:'fixture',now:()=>now,random:()=>ref,fetcher:async(url,req)=>{
  assert.match(url,/\/bot\/group-pickup-status$/);assert.equal(req.headers.Authorization,'Bearer fixture');
  assert.deepEqual(JSON.parse(req.body),{refs:[ref]});
  return Response.json({ok:true,refs:paid?[ref,'b'.repeat(32)]:[]});
 }});
 const offer=tracker.prepare(link,'test-group','real-msg',now);
 assert.match(offer.content,new RegExp('&from='+ref));
 assert.equal(tracker.prepare('不存在任何购买链接','other','msg',now).accepted,undefined);
 offer.accepted();
 const send=(...args)=>sent.push(args);
 await tracker.poll(send);assert.equal(sent.length,0);
 paid=true;
 await tracker.poll(send);await tracker.poll(send);
 assert.equal(sent.length,1);
 assert.deepEqual(sent[0].slice(0,2),['test-group','real-msg']);
 assert.match(sent[0][2],/\/shop\/pickup/);
 assert.doesNotMatch(sent[0][2],new RegExp(ref));
 tracker.close();
 assert.equal(tracker.prepare(link,'other','msg',now).accepted,undefined);
});
test('expired passive reply does not send a group notification',async()=>{
 let now=1000;
 const tracker=groupPickupTracker({token:'fixture',now:()=>now,random:()=>'a'.repeat(32),fetcher:()=>{throw Error('must not check after expiry');}});
 tracker.prepare(link,'group','msg',now).accepted();
 now+=270000;
 await tracker.poll(()=>assert.fail('must not send after expiry'));
});
