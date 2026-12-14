import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createCipheriv,generateKeyPairSync} from 'node:crypto';
import {createPaymentClient,signFields,verifyFields} from './src/payment-mengbai-v2.mjs';
import {claim,delivered} from './src/requests.mjs';
import {setup,getCard,markSent} from './src/orders.mjs';
import {initRequests,status} from './src/requests.mjs';
import {initPayment,paymentService,paymentEnabled,gatewayOrder,paymentPaused,setPaymentPaused,paymentConfiguration,listGatewayPayments} from './src/payments.mjs';
const catalog={variants:[{id:'monthly',name:'月卡',cents:500},{id:'yearly',name:'年卡',cents:4500}]};
const input={openid:'buyer-A',sku:'monthly',cents:500};
function fixture({enabled=true,createFailure=false,proofFailure=false,lookupStatus='1',lookupMismatch=false,lookupFailure=false,now=Date.now,stockSku='monthly'}={}){
 const raw=new DatabaseSync(':memory:');
 const db={exec(q,...v){const stmt=raw.prepare(q);if(/^SELECT/i.test(q)){const rows=stmt.all(...v);return {toArray:()=>rows};}stmt.run(...v);return {toArray:()=>[]};}};
 const transaction=fn=>{raw.exec('BEGIN IMMEDIATE');try{const x=fn();raw.exec('COMMIT');return x;}catch(e){raw.exec('ROLLBACK');throw e;}};
 const key=randomBytes(32);
 db.exec('CREATE TABLE cards(id TEXT PRIMARY KEY,sku TEXT,cipher TEXT,created INTEGER,order_id TEXT UNIQUE)');
 for(let i=0;i<2;i++){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([c.update('MOCK-CARD-'+i),c.final()]);db.exec('INSERT INTO cards VALUES(?,?,?,?,NULL)','card-'+i,stockSku,Buffer.concat([iv,c.getAuthTag(),body]).toString('base64'),i);}
 setup(db);initRequests(db);initPayment(db);
 let calls=0,verifications=0,accepting=true;
 const client={async createOrder(x){calls++;if(createFailure)throw Error('NETWORK');const tradeNo='trade-'+calls;return {...x,tradeNo,payUrl:'https://pay.336sc.cn/cashier/'+tradeNo};},async lookupOrder(expected){if(lookupFailure)throw Error('PAYMENT_NETWORK_TIMEOUT');return {id:expected.id,cents:lookupMismatch?1:expected.cents,tradeNo:expected.tradeNo||'recovered-trade',status:lookupStatus};},async verifyPaidNotification(query,expected){verifications++;const p=new URLSearchParams(query);if(proofFailure||p.get('mockVerified')!=='yes')throw Error('INVALID_NOTIFICATION_SIGNATURE');return {...expected,provider:'mengbai-rsa-v2'};}};
 const svc=paymentService({db,transaction,catalog,key,client,enabled,accepting:()=>accepting,now});
 return {raw,db,transaction,key,svc,pause:()=>{accepting=false},calls:()=>calls,verifications:()=>verifications,close:()=>raw.close()};
}
const query=x=>new URLSearchParams({out_trade_no:x.id,mockVerified:'yes'});
test('default gates disabled; no inventory mutation or external calls',async()=>{
 const f=fixture({enabled:false});try{assert.equal(paymentEnabled({}),false);assert.equal(paymentEnabled({SHOP_PAYMENT_ENABLED:'true'}),false);await assert.rejects(()=>f.svc.checkout(input),/PAYMENT_DISABLED/);assert.equal(f.calls(),0);assert.equal(f.db.exec('SELECT * FROM shop_orders').toArray().length,0);}finally{f.close();}
});
test('checkout reserves once, duplicate checkout reuses link and preserves buyer isolation',async()=>{
 const f=fixture();try{const [a,b]=await Promise.all([f.svc.checkout(input),f.svc.checkout(input)]);const c=await f.svc.checkout(input);assert.equal(a.id,b.id);assert.equal(c.payUrl,'https://pay.336sc.cn/cashier/trade-1');assert.equal(f.calls(),1);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);assert.equal(status(f.db,'buyer-B',f.key).length,0);assert.throws(()=>getCard(f.db,{id:c.id},f.key),/NOT_PAID/);const other=await f.svc.checkout({...input,openid:'buyer-B'});assert.notEqual(other.id,c.id);assert.notEqual(other.payUrl,c.payUrl);await assert.rejects(()=>f.svc.checkout({...input,openid:'buyer-C'}),/NO_STOCK/);assert.equal(f.calls(),2);}finally{f.close();}
});
test('price mismatch never reserves or calls the provider',async()=>{
 const f=fixture();try{await assert.rejects(()=>f.svc.checkout({...input,cents:1}),/PRICE_CHANGED/);assert.equal(f.calls(),0);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,0);}finally{f.close();}
});
test('failed create quarantines the reservation, no second provider call',async()=>{
 const f=fixture({createFailure:true});try{const a=await f.svc.checkout(input),b=await f.svc.checkout(input);assert.equal(a.state,'review');assert.equal(b.id,a.id);assert.equal(f.calls(),1);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);assert.throws(()=>getCard(f.db,{id:a.id},f.key),/NOT_PAID/);}finally{f.close();}
});
test('verified notification is atomic and idempotent, card remains same after replay',async()=>{
 const f=fixture();try{const a=await f.svc.checkout(input);await assert.rejects(()=>f.svc.notify(new URLSearchParams({out_trade_no:a.id})),/INVALID_NOTIFICATION_SIGNATURE/);assert.equal(status(f.db,input.openid,f.key)[0].order_status,'pending');assert.equal((await f.svc.notify(query(a))).status,'paid');assert.equal((await f.svc.notify(query(a))).status,'paid');assert.equal(gatewayOrder(f.db,a.id).state,'paid');assert.equal(getCard(f.db,{id:a.id},f.key).card,'MOCK-CARD-0');f.transaction(()=>markSent(f.db,{id:a.id,checked:true}));assert.equal((await f.svc.notify(query(a))).status,'delivered');assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);}finally{f.close();}
});
test('unknown order and duplicate callback parameters never reach provider verification',async()=>{
 const f=fixture();try{const a=await f.svc.checkout(input);await assert.rejects(()=>f.svc.notify(query({id:'unknown'})),/ORDER_NOT_FOUND/);const q=query(a);q.append('out_trade_no',a.id);await assert.rejects(()=>f.svc.notify(q),/INVALID_NOTIFICATION/);assert.equal(f.verifications(),0);}finally{f.close();}
});

test('admin controls default paused, cannot resume without verified configuration, never expose secrets',()=>{
 const f=fixture();try{assert.equal(paymentPaused(f.db),true);assert.equal(paymentConfiguration({},f.db).accepting,false);assert.throws(()=>setPaymentPaused(f.db,{}, {paused:false,checked:true}),/PAYMENT_NOT_VERIFIED/);assert.equal(setPaymentPaused(f.db,{}, {paused:true,checked:true}).paused,true);assert.ok(!JSON.stringify(paymentConfiguration({SHOP_PAYMENT_PRIVATE_KEY:'private-secret'},f.db)).includes('private-secret'));}finally{f.close();}
});
test('pause new checkout without blocking settlement of existing orders',async()=>{
 const f=fixture();try{const a=await f.svc.checkout(input);f.pause();await assert.rejects(()=>f.svc.checkout({...input,openid:'buyer-B'}),/PAYMENT_PAUSED/);assert.equal((await f.svc.notify(query(a))).status,'paid');assert.equal(f.calls(),1);}finally{f.close();}
});
test('reconcile ambiguous failed order via verified query, repeat does not allocate new card',async()=>{
 const f=fixture({createFailure:true});try{const a=await f.svc.checkout(input);assert.equal(a.state,'review');assert.equal((await f.svc.reconcile(a.id)).orderStatus,'paid');assert.equal((await f.svc.reconcile(a.id)).orderStatus,'paid');assert.equal(gatewayOrder(f.db,a.id).trade_no,'recovered-trade');assert.equal(f.calls(),1);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);assert.ok(listGatewayPayments(f.db).every(x=>!('pay_url'in x)&&!('cipher'in x)));}finally{f.close();}
});
test('unpaid or mismatched lookup never releases inventory or marks paid',async()=>{
 for(const opts of [{lookupStatus:'0'},{lookupMismatch:true}]){
 const f=fixture({createFailure:true,...opts});try{const a=await f.svc.checkout(input);if(opts.lookupMismatch)await assert.rejects(()=>f.svc.reconcile(a.id),/ORDER_MISMATCH/);else assert.equal((await f.svc.reconcile(a.id)).orderStatus,'pending');assert.throws(()=>getCard(f.db,{id:a.id},f.key),/NOT_PAID/);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);}finally{f.close();}
 }
});

test('signed simulated provider: checkout, rejected tampering, paid callback and buyer-only idempotent card delivery',async()=>{
 const f=fixture();
 try{
  const keys=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  const merchant=keys(),platform=keys(),pid='test-only',now=()=>1797236363000,timestamp='1797236363';
  const signed=fields=>{const d={...fields,sign_type:'RSA'};return {...d,sign:signFields(d,platform.privateKey)}};
  let merchantOrder,queries=0;
  const tradeNo='mock-trade';
  const client=createPaymentClient({pid,merchantPrivateKey:merchant.privateKey,platformPublicKey:platform.publicKey,callbackUrl:'https://example.invalid/notify',enabled:true,now,fetcher:async(url,opts)=>{
   const p=Object.fromEntries(new URLSearchParams(opts.body));
   assert.equal(p.pid,pid);assert.ok(verifyFields(p,merchant.publicKey));
   if(url.endsWith('/api/pay/create')){assert.equal(p.money,'5.00');assert.equal(p.type,'alipay');merchantOrder=p.out_trade_no;return Response.json(signed({code:0,trade_no:tradeNo,pay_type:'alipay',timestamp,pay_info:{jump:'https://pay.336sc.cn/cashier/'+tradeNo}}));}
   assert.ok(url.endsWith('/api/pay/query'));queries++;
   assert.equal(p.out_trade_no,merchantOrder);
   return Response.json(signed({code:0,pid,type:'alipay',out_trade_no:merchantOrder,trade_no:tradeNo,money:'5.00',status:'1',timestamp}));
  }});
  const service=paymentService({db:f.db,transaction:f.transaction,catalog,key:f.key,client,enabled:true,now});
  const order=await service.checkout(input);
  assert.equal(order.state,'pending');assert.equal(order.id,merchantOrder);
  assert.throws(()=>claim(f.db,{id:order.requestId,openid:input.openid},f.key),/NOT_PAID/);
  const callback=signed({pid,type:'alipay',out_trade_no:merchantOrder,trade_no:tradeNo,money:'5.00',trade_status:'TRADE_SUCCESS',timestamp});
  await assert.rejects(()=>service.notify(new URLSearchParams({...callback,money:'0.01'})),/INVALID_NOTIFICATION_SIGNATURE/);
  assert.equal(queries,0);
  await service.notify(new URLSearchParams(callback));
  assert.equal(queries,1);
  assert.throws(()=>claim(f.db,{id:order.requestId,openid:'buyer-B'},f.key),/ORDER_NOT_FOUND/);
  assert.equal(claim(f.db,{id:order.requestId,openid:input.openid},f.key).card,'MOCK-CARD-0');
  delivered(f.db,{id:order.requestId,openid:input.openid},f.key);
  await service.notify(new URLSearchParams(callback));
  assert.equal(claim(f.db,{id:order.requestId,openid:input.openid},f.key).card,'MOCK-CARD-0');
  assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 }finally{f.close()}
});

import {reconcileOwned} from './src/payment-recovery.mjs';
test('buyer status recovery checks only owned pending orders, throttles repeat, and never allocates additional cards',async()=>{
 const f=fixture();try{
 const a=await f.svc.checkout(input),b=await f.svc.checkout({...input,openid:'buyer-B'});
 const later=()=>Date.now()+120000;
 assert.equal(await reconcileOwned(f.db,f.svc,status(f.db,'buyer-C',f.key),later),false);
 assert.equal(await reconcileOwned(f.db,f.svc,status(f.db,'buyer-A',f.key),later),true);
 assert.equal(gatewayOrder(f.db,a.id).state,'paid');
 assert.equal(gatewayOrder(f.db,b.id).state,'pending');
 assert.equal(await reconcileOwned(f.db,f.svc,status(f.db,'buyer-A',f.key),later),false);
 assert.equal(f.calls(),2);
 }finally{f.close()}
});

test('online cancellation request retains stock and prevents a new payment link; a late paid result is still settled',async()=>{
 const f=fixture({lookupStatus:'0'});try{
 const a=await f.svc.checkout(input);
 const result=await f.svc.requestCancellation({id:a.id,checked:true});
 assert.equal(result.closed,false);assert.equal(result.inventoryReleased,false);
 assert.equal((await f.svc.checkout(input)).payUrl,undefined);
 assert.equal(f.calls(),1);
 assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 assert.ok(listGatewayPayments(f.db)[0].cancel_requested);
 await f.svc.notify(query(a));
 assert.equal(gatewayOrder(f.db,a.id).state,'paid');
 await assert.rejects(()=>f.svc.requestCancellation({id:a.id,checked:true}),/INVALID_STATUS/);
 }finally{f.close()}
});

import {archiveRequests,listRequests,submit,review} from './src/requests.mjs';
import {cancelOrder} from './src/orders.mjs';
test('archive only closed request display records, preserve pending online orders and stock',async()=>{
 const f=fixture();try{
 const a=await f.svc.checkout(input);
 const r=submit(f.db,catalog,{openid:'buyer-B',sku:'monthly',method:'alipay'},f.key);
 review(f.db,catalog,{id:r.id,action:'reject',checked:true});
 assert.throws(()=>archiveRequests(f.db,{id:a.requestId,checked:true}),/INVALID_STATUS/);
 assert.equal(archiveRequests(f.db,{allClosed:true,checked:true}).archived,1);
 assert.equal(listRequests(f.db).length,1);
 assert.equal(status(f.db,'buyer-B',f.key)[0].state,'rejected');
 assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 const manual=submit(f.db,catalog,{openid:'buyer-C',sku:'monthly',method:'alipay'},f.key);
 const o=review(f.db,catalog,{id:manual.id,action:'accept',checked:true});
 cancelOrder(f.db,{id:o.order_id,checked:true});
 assert.equal(archiveRequests(f.db,{id:manual.id,checked:true}).archived,1);
 assert.equal(listRequests(f.db).length,1);
 }finally{f.close()}
});

import {beginBuyerCancellation} from './src/requests.mjs';
test('buyer cancellation is owner scoped, repeat safe, and preserves pending payment stock',async()=>{
 const f=fixture({lookupStatus:'0'});try{
 const a=await f.svc.checkout(input);
 assert.throws(()=>beginBuyerCancellation(f.db,{openid:'buyer-B',id:a.requestId},f.key),/ORDER_NOT_FOUND/);
 assert.equal(beginBuyerCancellation(f.db,{openid:input.openid},f.key).state,'cancel_requested');
 assert.equal(beginBuyerCancellation(f.db,{openid:input.openid,id:a.requestId},f.key).newRequest,false);
 assert.ok(status(f.db,input.openid,f.key)[0].cancel_requested);
 assert.equal((await f.svc.checkout(input)).payUrl,undefined);
 assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 await f.svc.notify(query(a));
 assert.throws(()=>beginBuyerCancellation(f.db,{openid:input.openid,id:a.requestId},f.key),/INVALID_STATUS/);
 const r=submit(f.db,catalog,{openid:'buyer-B',sku:'monthly',method:'alipay'},f.key);
 assert.equal(beginBuyerCancellation(f.db,{openid:'buyer-B'},f.key).state,'cancelled');
 assert.equal(status(f.db,'buyer-B',f.key)[0].state,'cancelled');
 assert.equal(archiveRequests(f.db,{id:r.id,checked:true}).archived,1);
 }finally{f.close()}
});

import {markExpiredPaymentRequests,PAYMENT_WINDOW_MS} from './src/payment-recovery.mjs';
test('four minute timeout prevents resending payment link, preserves inventory, and still accepts late verified settlement',async()=>{
 let t=Date.now();
 const f=fixture({lookupStatus:'0',now:()=>t});try{
  const a=await f.svc.checkout(input);assert.ok(a.payUrl);
  t+=PAYMENT_WINDOW_MS-1;
  markExpiredPaymentRequests(f.db,t);
  assert.equal((await f.svc.checkout(input)).payUrl,a.payUrl);
  assert.equal(listGatewayPayments(f.db)[0].cancel_requested,null);
  t++;
  markExpiredPaymentRequests(f.db,t);
  markExpiredPaymentRequests(f.db,t+1000);
  assert.equal(listGatewayPayments(f.db)[0].cancel_requested,t);
  assert.equal((await f.svc.checkout(input)).payUrl,undefined);
  assert.equal(f.calls(),1);
  assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
  await f.svc.notify(query(a));
  assert.equal(gatewayOrder(f.db,a.id).state,'paid');
  assert.equal(status(f.db,input.openid,f.key)[0].order_status,'paid');
 }finally{f.close()}
});
test('checkout enforces four minute local expiry even before scheduled worker runs',async()=>{
 let t=Date.now();const f=fixture({now:()=>t});try{
  const a=await f.svc.checkout(input);
  t+=PAYMENT_WINDOW_MS;
  assert.equal((await f.svc.checkout(input)).payUrl,undefined);
  assert.equal(listGatewayPayments(f.db)[0].cancel_requested,t);
  assert.equal(f.calls(),1);
 }finally{f.close()}
});

test('gateway diagnostics retain only safe error classifications and never create a second order',async()=>{
 const f=fixture({createFailure:true,lookupFailure:true});try{
 const a=await f.svc.checkout(input);
 await assert.rejects(()=>f.svc.reconcile(a.id),/PAYMENT_NETWORK_TIMEOUT/);
 const row=listGatewayPayments(f.db)[0];
 assert.equal(row.create_error,'PAYMENT_FAILED');
 assert.equal(row.query_error,'PAYMENT_NETWORK_TIMEOUT');
 assert.equal(row.state,'review');
 assert.equal(f.calls(),1);
 assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 }finally{f.close()}
});

test('administrator-confirmed nonexistent order can be closed and stock reused, with payment query overriding cancellation',async()=>{
 let t=Date.now();const f=fixture({createFailure:true,lookupFailure:true,now:()=>t});try{
 const a=await f.svc.checkout(input);
 await assert.rejects(()=>f.svc.finalizeUnpaid({id:a.id,checked:true,reason:'provider_not_created'}),/INVALID_STATUS/);
 t+=PAYMENT_WINDOW_MS;
 await assert.rejects(()=>f.svc.finalizeUnpaid({id:a.id,checked:false,reason:'provider_not_created'}),/INVALID_INPUT/);
 assert.equal((await f.svc.finalizeUnpaid({id:a.id,checked:true,reason:'provider_not_created'})).state,'cancelled');
 assert.equal(status(f.db,input.openid,f.key)[0].order_status,'cancelled');
 assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,0);
 assert.equal((await f.svc.finalizeUnpaid({id:a.id,checked:true,reason:'provider_not_created'})).state,'cancelled');
 const b=await f.svc.checkout(input);assert.notEqual(b.id,a.id);
 }finally{f.close()}
 const p=fixture({now:()=>t});try{
 const a=await p.svc.checkout(input);t+=PAYMENT_WINDOW_MS;
 await assert.rejects(()=>p.svc.finalizeUnpaid({id:a.id,checked:true,reason:'provider_not_created'}),/CLOSURE_MISMATCH/);
 assert.equal((await p.svc.finalizeUnpaid({id:a.id,checked:true,reason:'provider_closed'})).state,'paid');
 assert.equal(p.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 }finally{p.close()}
});

import {saveBuyerContact,adminBuyerContact} from './src/requests.mjs';
test('voluntary QQ contact encrypted and admin-only; withdrawal removes display',async()=>{
 const f=fixture();try{
 const a=await f.svc.checkout(input),b=await f.svc.checkout({...input,openid:'buyer-B'});
 assert.throws(()=>saveBuyerContact(f.db,{openid:input.openid,qq:'123456789'},f.key),/INVALID_INPUT/);
 assert.equal(saveBuyerContact(f.db,{openid:input.openid,qq:'123456789',consented:true},f.key).saved,true);
 assert.equal(adminBuyerContact(f.db,{orderId:a.id},f.key),'123456789');
 assert.equal(adminBuyerContact(f.db,{requestId:b.requestId},f.key),null);
 assert.ok(!JSON.stringify(status(f.db,input.openid,f.key)).includes('123456789'));
 assert.ok(!JSON.stringify(f.db.exec('SELECT cipher FROM qq_buyer_contact').toArray()).includes('123456789'));
 assert.equal(saveBuyerContact(f.db,{openid:input.openid,remove:true},f.key).saved,false);
 assert.equal(adminBuyerContact(f.db,{orderId:a.id},f.key),null);
 }finally{f.close()}
});

test('verified callback can recover a missing gateway trade ID without duplicate checkout or card release',async()=>{
 const f=fixture({createFailure:true});try{
 const a=await f.svc.checkout(input);
 assert.equal(a.state,'review');
 const q=new URLSearchParams({out_trade_no:a.id,trade_no:'recovered-trade',mockVerified:'yes'});
 await assert.rejects(()=>f.svc.notify(new URLSearchParams({out_trade_no:a.id,trade_no:'fake'})),/INVALID_NOTIFICATION_SIGNATURE/);
 assert.equal(gatewayOrder(f.db,a.id).trade_no,null);
 await f.svc.notify(q);
 assert.equal(gatewayOrder(f.db,a.id).state,'paid');
 assert.equal(gatewayOrder(f.db,a.id).trade_no,'recovered-trade');
 assert.equal((await f.svc.notify(q)).status,'paid');
 assert.equal(f.calls(),1);
 assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 }finally{f.close()}
});

test('all four real catalog prices: signed simulated checkout, amount mismatch rejection, correct card and replay isolation',async()=>{
 const f=fixture();
 try{
  const {readFileSync}=await import('node:fs');
  const actual=JSON.parse(readFileSync(new URL('./src/catalog.json',import.meta.url),'utf8'));
  const keys=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  const merchant=keys(),platform=keys(),pid='test-catalog',now=()=>1797236363000,timestamp='1797236363';
  const signed=fields=>{const d={...fields,sign_type:'RSA'};return {...d,sign:signFields(d,platform.privateKey)}};
  const byOrder=new Map();let next=0,incorrect=false;
  const client=createPaymentClient({pid,merchantPrivateKey:merchant.privateKey,platformPublicKey:platform.publicKey,callbackUrl:'https://example.invalid/notify',enabled:true,now,fetcher:async(url,opts)=>{
   const p=Object.fromEntries(new URLSearchParams(opts.body));assert.ok(verifyFields(p,merchant.publicKey));assert.equal(p.pid,pid);
   if(url.endsWith('/api/pay/create')){
    const v=actual.variants.find(x=>x.name===p.name);assert.ok(v);assert.equal(p.money,(v.cents/100).toFixed(2));assert.equal(p.type,'alipay');
    const tradeNo='catalog-trade-'+(++next);byOrder.set(p.out_trade_no,{tradeNo,money:p.money});
    return Response.json(signed({code:0,trade_no:tradeNo,pay_type:'alipay',timestamp,pay_info:{jump:'https://pay.336sc.cn/cashier/'+tradeNo}}));
   }
   assert.ok(url.endsWith('/api/pay/query'));const v=byOrder.get(p.out_trade_no);assert.ok(v);assert.equal(p.trade_no,v.tradeNo);
   return Response.json(signed({code:0,pid,type:'alipay',out_trade_no:p.out_trade_no,trade_no:v.tradeNo,money:incorrect?'0.01':v.money,status:'1',timestamp}));
  }});
  for(const [i,v] of actual.variants.entries()){
   const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',f.key,iv),body=Buffer.concat([c.update('MOCK-CATALOG-'+i),c.final()]);
   f.db.exec('INSERT INTO cards VALUES(?,?,?,?,NULL)','catalog-card-'+i,v.id,Buffer.concat([iv,c.getAuthTag(),body]).toString('base64'),i);
  }
  const service=paymentService({db:f.db,transaction:f.transaction,catalog:actual,key:f.key,client,enabled:true,now});
  const orders=[];
  for(const [i,v] of actual.variants.entries()){
   const openid='catalog-buyer-'+i,data={openid,sku:v.id,cents:v.cents};
   await assert.rejects(()=>service.checkout({...data,cents:v.cents+1}),/PRICE_CHANGED/);
   const order=await service.checkout(data),duplicate=await service.checkout(data);assert.equal(order.id,duplicate.id);
   assert.equal(order.cents,v.cents);assert.equal(order.state,'pending');
   assert.throws(()=>claim(f.db,{id:order.requestId,openid},f.key),/NOT_PAID/);
   const proof=signed({pid,type:'alipay',out_trade_no:order.id,trade_no:byOrder.get(order.id).tradeNo,money:(v.cents/100).toFixed(2),trade_status:'TRADE_SUCCESS',timestamp});
   incorrect=true;await assert.rejects(()=>service.notify(new URLSearchParams(proof)),/ORDER_MISMATCH/);incorrect=false;
   assert.throws(()=>claim(f.db,{id:order.requestId,openid},f.key),/NOT_PAID/);
   await service.notify(new URLSearchParams(proof));
   assert.throws(()=>claim(f.db,{id:order.requestId,openid:'other-buyer'},f.key),/ORDER_NOT_FOUND/);
   const card=claim(f.db,{id:order.requestId,openid},f.key).card;assert.equal(card,'MOCK-CATALOG-'+i);
   delivered(f.db,{id:order.requestId,openid},f.key);
   await service.notify(new URLSearchParams(proof));
   assert.equal(claim(f.db,{id:order.requestId,openid},f.key).card,card);
   assert.equal(status(f.db,openid,f.key)[0].order_status,'delivered');
   orders.push(order);
  }
  assert.equal(next,4);assert.equal(new Set(orders.map(x=>x.id)).size,4);
  assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,4);
 }finally{f.close()}
});

import {setLiveTest,liveTestStatus} from './src/payments.mjs';
test('paused public checkout permits only designated buyer and one exact real test order',async()=>{
 const f=fixture({lookupStatus:'0'});try{
  const catalog={variants:[{id:'qq-level-month',name:'月卡',cents:500}]};
  f.db.exec("UPDATE cards SET sku='qq-level-month'");
  let t=Date.now();
  const client={createOrder:async x=>({...x,tradeNo:'test-'+x.id,payUrl:'https://pay.336sc.cn/cashier/test-'+x.id}),lookupOrder:async x=>({...x,status:'0'})};
  const make=accepting=>paymentService({db:f.db,transaction:f.transaction,catalog,key:f.key,client,enabled:true,accepting:()=>accepting,allowLiveTest:true,now:()=>t});
  const data={openid:'my-test-buyer',sku:'qq-level-month',cents:500};
  const old=await make(true).checkout(data);t+=PAYMENT_WINDOW_MS;
  await make(false).finalizeUnpaid({id:old.id,checked:true,reason:'provider_closed'});
  assert.equal(setLiveTest(f.db,catalog,{action:'arm',requestId:old.requestId,checked:true},t).active,true);
  const service=make(false);
  await assert.rejects(()=>service.checkout({}),/PAYMENT_PAUSED/);
  await assert.rejects(()=>service.checkout({...data,openid:'other-buyer'}),/PAYMENT_PAUSED/);
  await assert.rejects(()=>service.checkout({...data,cents:1200}),/PAYMENT_PAUSED/);
  const a=await service.checkout(data);assert.equal((await service.checkout(data)).id,a.id);
  assert.equal(liveTestStatus(f.db,t).order_id,a.id);
  assert.equal(f.db.exec("SELECT * FROM shop_orders WHERE status='pending'").toArray().length,1);
  assert.throws(()=>setLiveTest(f.db,catalog,{action:'arm',requestId:old.requestId,checked:true},t),/TEST_ALREADY_CONFIGURED/);
  t+=10*60000;await assert.rejects(()=>service.checkout(data),/PAYMENT_PAUSED/);
 }finally{f.close()}
});

import {liveDeliveryEvidence} from './src/payments.mjs';
test('real delivery release evidence requires paid matching order and exactly one assigned card',async()=>{
 const f=fixture();try{
  assert.equal(liveDeliveryEvidence(f.db).ready,false);
  const a=await f.svc.checkout(input);
  f.db.exec('INSERT INTO payment_live_test(id,buyer_key,request_id,sku,cents,expires,order_id) VALUES(1,?,?,?,?,?,?)','test',a.requestId,input.sku,input.cents,Date.now()+600000,a.id);
  assert.equal(liveDeliveryEvidence(f.db).ready,false);
  await f.svc.notify(query(a));
  assert.deepEqual(liveDeliveryEvidence(f.db),{paid:true,delivered:false,ready:false});
  delivered(f.db,{id:a.requestId,openid:input.openid},f.key);
  assert.deepEqual(liveDeliveryEvidence(f.db),{paid:true,delivered:true,ready:true});
  f.db.exec('UPDATE payment_live_test SET cents=1 WHERE id=1');
  assert.equal(liveDeliveryEvidence(f.db).ready,false);
 }finally{f.close()}
});

import {inventoryCounts} from './src/orders.mjs';
test('inventory card counts decrease at reservation and never double-deduct on payment or delivery',async()=>{
 const f=fixture();try{
 const read=()=>inventoryCounts(f.db,catalog).find(x=>x.id==='monthly');
 assert.deepEqual([read().total,read().stock,read().reserved,read().paid,read().delivered,read().anomaly],[2,2,0,0,0,0]);
 const a=await f.svc.checkout(input);
 assert.deepEqual([read().total,read().stock,read().reserved,read().paid,read().delivered],[2,1,1,0,0]);
 await f.svc.notify(query(a));
 assert.deepEqual([read().stock,read().reserved,read().paid,read().delivered],[1,0,1,0]);
 delivered(f.db,{id:a.requestId,openid:input.openid},f.key);
 await f.svc.notify(query(a));delivered(f.db,{id:a.requestId,openid:input.openid},f.key);
 assert.deepEqual([read().total,read().stock,read().reserved,read().paid,read().delivered,read().anomaly],[2,1,0,0,1,0]);
 }finally{f.close()}
});

test('web retrieval identity cannot create another order after payment and cannot claim another buyer card',async()=>{
 const f=fixture(),openid='web_'+'a'.repeat(64),other='web_'+'b'.repeat(64);
 try{const a=await f.svc.checkout({...input,openid});assert.equal((await f.svc.checkout({...input,openid})).id,a.id);
 await f.svc.notify(query(a));assert.throws(()=>claim(f.db,{id:a.requestId,openid:other},f.key),/ORDER_NOT_FOUND/);
 assert.equal(claim(f.db,{id:a.requestId,openid},f.key).card,'MOCK-CARD-0');delivered(f.db,{id:a.requestId,openid},f.key);
 assert.equal(claim(f.db,{id:a.requestId,openid},f.key).card,'MOCK-CARD-0');
 await assert.rejects(()=>f.svc.checkout({...input,openid}),/INVITE_USED/);assert.equal(f.calls(),1);
 }finally{f.close()}
});

import {initReceipt,receiptClaim,receiptConfigured} from './src/receipt-claim.mjs';
test('receipt claim requires owned settled order and signed upstream receipt, repeat returns same card',async()=>{
 const f=fixture(),openid='web_'+'a'.repeat(64),other='web_'+'b'.repeat(64),receipt='2026121422000000000000000001';
 try{initReceipt(f.db);let checked=0,t=Date.now();const a=await f.svc.checkout({...input,openid});
 const client={lookupOrder:async expected=>{checked++;return {...expected,status:'1',alipayTradeNo:receipt}}};
 const get=(x={})=>receiptClaim({db:f.db,transaction:f.transaction,key:f.key,client,openid,receipt,now:()=>t,...x});
 await assert.rejects(()=>get(),/RECEIPT_NOT_READY/);assert.equal(checked,0);
 await f.svc.notify(query(a));await assert.rejects(()=>get({openid:other}),/RECEIPT_NOT_READY/);assert.equal(checked,0);
 await assert.rejects(()=>get({receipt:'2026121422000000000000000002'}),/RECEIPT_MISMATCH/);
 await assert.rejects(()=>get(),/RECEIPT_RATE_LIMIT/);t+=10001;
 assert.equal((await get()).card,'MOCK-CARD-0');t+=10001;
 await assert.rejects(()=>get({client:{lookupOrder:async x=>({...x,status:'1'})}}),/RECEIPT_FIELD_UNAVAILABLE/);t+=10001;
 assert.equal((await get()).card,'MOCK-CARD-0');assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
 assert.equal(receiptConfigured({SHOP_ALIPAY_RECEIPT_FIELD:'api_trade_no'}),false);
 assert.equal(receiptConfigured({SHOP_ALIPAY_RECEIPT_FIELD:'api_trade_no',SHOP_ALIPAY_RECEIPT_VERIFIED:'true'}),true);
 }finally{f.close()}
});

import {createWechatV1Client,signV1} from './src/payment-mengbai-v1.mjs';
import {issueInvite,webRoute} from './src/web-shop.mjs';
import {groupMenuReply} from '../qq-shop/bot-group.mjs';

test('mock QQ group → WeChat V1 web checkout → authenticated pickup, stock allocated exactly once',async()=>{
 const sku='qq-level-month',cents=500,origin='https://staging.example.invalid',pid='1001',secret='mock-only-merchant-key';
 const gateway='https://pay.336sc.cn',callbackUrl=origin+'/pay/mengbai/notify',tradeNo='mock-wechat-1';
 const product={id:sku,name:'月卡',cents,available:true};
 const f=fixture({stockSku:sku});
 try{
  const env={SHOP_WEB_INVITE_KEY:'2'.repeat(64),SHOP_WEB_CHECKOUT_ENABLED:'true',SHOP_PAYMENT_ENABLED:'true',SHOP_PAYMENT_VERIFIED:'true',SHOP_QQ_DELIVERY_ENABLED:'true',SHOP_WECHAT_V1_ENABLED:'true',SHOP_WECHAT_V1_PID:pid,SHOP_WECHAT_V1_KEY:secret,SHOP_WECHAT_V1_CALLBACK_URL:callbackUrl};
  const now=Date.now(),token=issueInvite(env,now),other=issueInvite(env,now);
  const menu=await groupMenuReply('购买',{webEnabled:true,token:'mock-bot',fetcher:async()=>Response.json({ok:true,items:[product]})});
  assert.match(menu,/回复“购买 1”/);
  const group=await groupMenuReply('购买 1',{webEnabled:true,token:'mock-bot',fetcher:async()=>Response.json({ok:true,items:[product]})});
  const link=new URL(group.match(/https:\/\/[^\s]+\/start\?sku=[a-z-]+/)[0]);
  assert.equal(link.searchParams.get('sku'),sku);
  let id='',creates=0,queries=0,remotePaid=false,providerUrl=gateway+'/cashier/'+tradeNo;
  const wechatClient=createWechatV1Client({pid,key:secret,callbackUrl,fetcher:async(url,options)=>{
   assert.equal(options.method,'POST');
   assert.equal(options.redirect,'error');
   assert.ok(!url.includes(secret));
   const params=Object.fromEntries(new URLSearchParams(options.body));
   assert.equal(params.pid,pid);
   if(url===gateway+'/mapi.php'){
    creates++;
    assert.equal(params.type,'wxpay');assert.equal(params.money,'5.00');assert.equal(params.notify_url,callbackUrl);assert.equal(params.sign_type,'MD5');assert.equal(params.sign,signV1(params,secret));assert.ok(!('key' in params));
    id=params.out_trade_no;
    return Response.json({code:1,out_trade_no:id,trade_no:tradeNo,payurl:providerUrl});
   }
   assert.equal(url,gateway+'/api.php?act=order');queries++;
   assert.equal(params.key,secret);assert.equal(params.out_trade_no,id);
   return Response.json({code:1,out_trade_no:id,trade_no:tradeNo,type:'wxpay',money:'5.00',status:remotePaid?1:0});
  }});
  const sale=paymentService({db:f.db,transaction:f.transaction,key:f.key,catalog:{variants:[product]},client:{createOrder(){assert.fail('Alipay V2 must not be called by WeChat')}},wechatClient,enabled:true,allowWechat:true,now:()=>now});
  const stub={async fetch(req){
   if(typeof req==='string')return Response.json({ok:true,items:[product]});
   const data=await req.json();
   try{
    const path=new URL(req.url).pathname;
    const result=path==='/web-checkout'?await sale.checkout(data):path==='/buyer-claim'?claim(f.db,data,f.key):path==='/buyer-delivered'?delivered(f.db,data,f.key):assert.fail(path);
    return Response.json({ok:true,...result});
   }catch(e){return Response.json({error:e.message},{status:400})}
  }};
  function route(path,data,auth=token,e=env){
   const req=data===undefined?new Request(origin+path):new Request(origin+path,{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(data)});
   return webRoute(req,e,{stub,now,html:''});
  }
  const checkout={sku:link.searchParams.get('sku'),cents,method:'wechat'};
  assert.equal((await (await route('/shop/api/catalog')).json()).wechat,true);
  assert.equal((await route('/shop/api/checkout',checkout,token,{...env,SHOP_WECHAT_V1_ENABLED:'false'})).status,403);
  assert.equal((await route('/shop/api/checkout',checkout,token,{...env,SHOP_WECHAT_V1_CALLBACK_URL:'https://wrong.example.invalid/pay/mengbai/notify'})).status,403);
  assert.equal(creates,0);
  const [a,b]=await Promise.all([route('/shop/api/checkout',checkout),route('/shop/api/checkout',checkout)].map(async r=>(await r).json()));
  assert.equal(a.id,b.id);assert.equal(creates,1);assert.equal(a.payUrl||b.payUrl,providerUrl);
  const cardReq={id:a.requestId};
  assert.equal((await (await route('/shop/api/claim',cardReq)).json()).error,'NOT_PAID');
  const payload={pid,type:'wxpay',out_trade_no:id,trade_no:tradeNo,money:'5.00',trade_status:'TRADE_SUCCESS',sign_type:'MD5'};
  const signed={...payload,sign:signV1(payload,secret)};
  await assert.rejects(sale.notify(new URLSearchParams({...signed,money:'0.01'})),/INVALID_NOTIFICATION_SIGNATURE/);
  const downgrade={...payload,type:'alipay'};
  await assert.rejects(sale.notify(new URLSearchParams({...downgrade,sign:signV1(downgrade,secret)})),/ORDER_MISMATCH/);
  assert.equal(queries,0);
  await assert.rejects(sale.notify(new URLSearchParams(signed)),/PAYMENT_NOT_CONFIRMED/);
  remotePaid=true;
  await sale.notify(new URLSearchParams(signed));
  await sale.reconcile(id);
  assert.equal((await (await route('/shop/api/claim',cardReq,other)).json()).error,'ORDER_NOT_FOUND');
  const c=await (await route('/shop/api/claim',cardReq)).json();
  assert.equal(c.card,'MOCK-CARD-0');
  assert.equal((await route('/shop/api/delivered',cardReq)).status,200);
  await sale.notify(new URLSearchParams(signed));
  assert.equal((await (await route('/shop/api/claim',cardReq)).json()).card,c.card);
  assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);
  assert.equal(f.db.exec('SELECT method,status FROM shop_orders').toArray()[0].method,'wechat');
 }finally{f.close()}
});

test('WeChat V1 rejects off-site payment URLs and mismatched authenticated order data',async()=>{
 const pid='1001',key='mock-only-merchant-key',expected={id:'mock-order',tradeNo:'paid-trade',cents:500};
 const client=createWechatV1Client({pid,key,callbackUrl:'https://stage.example.invalid/pay/mengbai/notify',fetcher:async url=>url.endsWith('/mapi.php')?
  Response.json({code:1,out_trade_no:expected.id,trade_no:expected.tradeNo,payurl:'https://example.invalid/cashier/'+expected.tradeNo}):
  Response.json({code:1,out_trade_no:expected.id,trade_no:expected.tradeNo,type:'wxpay',money:'4.99',status:1})});
 await assert.rejects(client.createOrder({...expected,name:'test'}),/INVALID_CASHIER_URL/);
 await assert.rejects(client.lookupOrder(expected),/ORDER_MISMATCH/);
});

test('V1 signature sorts fields, uses decoded text and skips empty/signature parameters',()=>{
 const fields={type:'wxpay',sign_type:'MD5',out_trade_no:'mock-01',empty:'  ',money:'5.00',name:'月卡',pid:'1001',sign:'ignored'};
 assert.equal(signV1(fields,'mock-only-merchant-key'),'c1b10f2a9ccc8c5f7e99d44e1b333e6c');
});
