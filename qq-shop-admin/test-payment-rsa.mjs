import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {canonical,signFields,verifyFields,signFieldsWeb,verifyFieldsWeb,centsFromMoney,parseNotification,createPaymentClient} from './src/payment-mengbai-v2.mjs';
const keys=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const merchant=keys(),platform=keys();
const now=()=>1797236363000,timestamp='1797236363';
const pid='M_TEST_ONLY',expected={id:'test-order',tradeNo:'test-trade',cents:500};
const signed=(fields,key=platform.privateKey)=>{const d={...fields,sign_type:'RSA'};return {...d,sign:signFields(d,key)}};
const paid={pid,type:'alipay',out_trade_no:expected.id,trade_no:expected.tradeNo,money:'5.00',timestamp};
const config={pid,merchantPrivateKey:merchant.privateKey,platformPublicKey:platform.publicKey,callbackUrl:'https://example.invalid/payment/notify',now};
const response=d=>({ok:true,json:async()=>d});
function mock({status='1',change={},payUrl='https://pay.336sc.cn/cashier/test-trade',wrongKey=false}={}){
 let calls=0;
 const fetcher=async(url,options)=>{
  calls++;
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'manual');
  const req=Object.fromEntries(new URLSearchParams(options.body));
  assert.equal(req.pid,pid);
  assert.ok(verifyFields(req,merchant.publicKey));
  if(url.endsWith('/api/pay/create')){
   assert.equal(req.money,'5.00');assert.equal(req.type,'alipay');
   return response(signed({code:0,trade_no:expected.tradeNo,pay_type:'alipay',timestamp,pay_info:{jump:payUrl}},wrongKey?merchant.privateKey:platform.privateKey));
  }
  assert.ok(url.endsWith('/api/pay/query'));
  assert.equal(req.out_trade_no,expected.id);assert.equal(req.trade_no,expected.tradeNo);
  return response(signed({code:0,...paid,status,...change}));
 };
 return {fetcher,calls:()=>calls};
}
const order={id:expected.id,cents:500,name:'测试套餐'};
const callback=(extra={},key=platform.privateKey)=>new URLSearchParams(signed({...paid,trade_status:'TRADE_SUCCESS',...extra},key));
test('canonical excludes unsigned objects and signature fields',()=>{
 assert.equal(canonical({z:'2',a:'1',sign:'x',sign_type:'RSA',empty:' ',pay_info:{}}),'a=1&z=2');
 assert.throws(()=>canonical({name:'x&money=1'}),/AMBIGUOUS_FIELD/);
});
test('RSA signature fails after amount tamper or wrong key',()=>{
 const d=signed(paid);assert.ok(verifyFields(d,platform.publicKey));assert.ok(!verifyFields({...d,money:'0.01'},platform.publicKey));assert.ok(!verifyFields(d,merchant.publicKey));
});
test('money parsing rejects fractional cents and invalid amounts',()=>{
 assert.equal(centsFromMoney('5.00'),500);assert.equal(centsFromMoney('0.01'),1);
 for(const v of ['5.001','0','-1','1e3',' 5','Infinity'])assert.throws(()=>centsFromMoney(v));
});
test('disabled by default; no network calls',async()=>{
 const m=mock(),client=createPaymentClient({...config,fetcher:m.fetcher});
 await assert.rejects(()=>client.createOrder(order),/PAYMENT_DISABLED/);assert.equal(m.calls(),0);
});
test('create order and verify signed query with mock provider',async()=>{
 const m=mock(),client=createPaymentClient({...config,enabled:true,fetcher:m.fetcher});
 assert.deepEqual(await client.createOrder(order),{...expected,payUrl:'https://pay.336sc.cn/cashier/test-trade'});
 assert.equal(await client.queryPaid(expected),true);
 assert.deepEqual(await client.verifyPaidNotification(callback(),expected),{...expected,provider:'mengbai-rsa-v2'});
 assert.equal(m.calls(),3);
});
test('reject unsigned cashier redirect to another domain',async()=>{
 const m=mock({payUrl:'https://evil.invalid/cashier/test'}),client=createPaymentClient({...config,enabled:true,fetcher:m.fetcher});
 await assert.rejects(()=>client.createOrder(order),/INVALID_CASHIER_URL/);
});
test('reject platform responses signed with wrong key',async()=>{
 const m=mock({wrongKey:true}),client=createPaymentClient({...config,enabled:true,fetcher:m.fetcher});
 await assert.rejects(()=>client.createOrder(order),/INVALID_RESPONSE_SIGNATURE/);
});
test('reject callbacks with duplicate keys, stale timestamps, wrong merchant, wrong amount or invalid signature',async()=>{
 const m=mock(),client=createPaymentClient({...config,enabled:true,fetcher:m.fetcher});
 const duplicate=callback();duplicate.append('money','5.00');
 assert.throws(()=>parseNotification(duplicate),/INVALID_NOTIFICATION/);
 await assert.rejects(()=>client.verifyPaidNotification(callback({timestamp:'1000000000'}),expected),/INVALID_NOTIFICATION_SIGNATURE/);
 await assert.rejects(()=>client.verifyPaidNotification(callback({pid:'other'}),expected),/ORDER_MISMATCH/);
 await assert.rejects(()=>client.verifyPaidNotification(callback({money:'0.01'}),expected),/ORDER_MISMATCH/);
 await assert.rejects(()=>client.verifyPaidNotification(callback({},merchant.privateKey),expected),/INVALID_NOTIFICATION_SIGNATURE/);
 assert.equal(m.calls(),0);
});
test('callback alone is not proof; query must independently confirm same paid order',async()=>{
 for(const opts of [{status:'0'},{change:{money:'4.99'}},{change:{trade_no:'another'}}]){
  const m=mock(opts),client=createPaymentClient({...config,enabled:true,fetcher:m.fetcher});
  await assert.rejects(()=>client.verifyPaidNotification(callback(),expected),/PAYMENT_NOT_CONFIRMED|ORDER_MISMATCH/);
 }
});

test('merchant diagnostic uses only read-only API and validates signed PID',async()=>{
 for(const mismatch of [false,true]){
 let calls=0;
 const client=createPaymentClient({...config,enabled:true,fetcher:async(url,opts)=>{
 calls++;assert.ok(url.endsWith('/api/merchant/info'));const req=Object.fromEntries(new URLSearchParams(opts.body));assert.ok(verifyFields(req,merchant.publicKey));
 return response(signed({code:0,pid:mismatch?'different':pid,timestamp}));
 }});
 if(mismatch)await assert.rejects(()=>client.merchantCheck(),/MERCHANT_MISMATCH/);else assert.deepEqual(await client.merchantCheck(),{signed:true,merchantMatched:true});
 assert.equal(calls,1);
 }
});

test('Web Crypto RSA interoperates with Node signatures without accepting tampered payloads',async()=>{
 const fields={...paid,sign_type:'RSA'};
 const signature=await signFieldsWeb(fields,merchant.privateKey);
 assert.ok(verifyFields({...fields,sign:signature},merchant.publicKey));
 assert.ok(await verifyFieldsWeb(signed(fields),platform.publicKey));
 assert.equal(await verifyFieldsWeb({...fields,sign:signature,money:'0.01'},merchant.publicKey),false);
 assert.equal(await verifyFieldsWeb({...fields,sign:signature},platform.publicKey),false);
});

test('diagnostic separates canonical and key import errors and does not leak private input',async()=>{
 await assert.rejects(()=>signFieldsWeb({name:'bad&name'},merchant.privateKey),{message:'PAYMENT_CANONICAL_FAILED'});
 await assert.rejects(()=>signFieldsWeb({pid},'not-a-key'),{message:'PAYMENT_RSA_IMPORT_FAILED'});
});

test('provider redirects are not followed and network failures are classified',async()=>{
 for(const [response,code] of [[{status:302,ok:false},'PAYMENT_HTTP_REDIRECT'],[{status:403,ok:false},'PAYMENT_HTTP_FORBIDDEN'],[{status:429,ok:false},'PAYMENT_HTTP_RATE_LIMIT']]){
 const client=createPaymentClient({...config,enabled:true,fetcher:async(_,options)=>{assert.equal(options.redirect,'manual');return response}});
 await assert.rejects(()=>client.merchantCheck(),{message:code});
 }
 const client=createPaymentClient({...config,enabled:true,fetcher:async()=>{throw Object.assign(new Error('private detail'),{name:'TimeoutError'})}});
 await assert.rejects(()=>client.merchantCheck(),{message:'PAYMENT_NETWORK_TIMEOUT'});
});

test('signed provider rejection classifies missing order without exposing arbitrary message; unsigned errors never count',async()=>{
 const msg='订单不存在';
 const client=createPaymentClient({...config,enabled:true,fetcher:async()=>response(signed({code:-1,msg,timestamp}))});
 await assert.rejects(()=>client.lookupOrder(expected),/PAYMENT_REJECTED_ORDER_NOT_FOUND/);
 const invalid=createPaymentClient({...config,enabled:true,fetcher:async()=>response(signed({code:-1,msg,timestamp},merchant.privateKey))});
 await assert.rejects(()=>invalid.lookupOrder(expected),/INVALID_RESPONSE_SIGNATURE/);
 const unknown=createPaymentClient({...config,enabled:true,fetcher:async()=>response(signed({code:-1,msg:'unclassified confidential string',timestamp}))});
 await assert.rejects(()=>unknown.lookupOrder(expected),{message:'PAYMENT_REJECTED'});
});
test('lookup using merchant reference alone is supported without inventing a gateway trade id',async()=>{
 const client=createPaymentClient({...config,enabled:true,fetcher:async(url,opts)=>{assert.ok(url.endsWith('/api/pay/query'));const p=Object.fromEntries(new URLSearchParams(opts.body));assert.equal(p.out_trade_no,expected.id);assert.equal(p.trade_no,undefined);return response(signed({code:0,...paid,status:'1'}));}});
 assert.deepEqual(await client.lookupOrder({id:expected.id,cents:expected.cents}),{...expected,status:'1'});
});

test('upstream Alipay receipt is opt-in, signed, top-level and paid only',async()=>{
 const receipt='2026121422000000000000000001';
 const m=mock({change:{api_trade_no:receipt}});
 assert.equal((await createPaymentClient({...config,enabled:true,fetcher:m.fetcher}).lookupOrder(expected)).alipayTradeNo,undefined);
 const c=createPaymentClient({...config,enabled:true,upstreamTradeField:'api_trade_no',fetcher:m.fetcher});
 assert.equal((await c.lookupOrder(expected)).alipayTradeNo,receipt);
 for(const opts of [{status:'0',change:{api_trade_no:receipt}},{change:{api_trade_no:{value:receipt}}},{change:{api_trade_no:1234567890123456}}]){
  const x=createPaymentClient({...config,enabled:true,upstreamTradeField:'api_trade_no',fetcher:mock(opts).fetcher});
  assert.equal((await x.lookupOrder(expected)).alipayTradeNo,undefined);
 }
 const tampered=createPaymentClient({...config,enabled:true,upstreamTradeField:'api_trade_no',fetcher:async()=>response({...signed({code:0,...paid,status:'1',api_trade_no:receipt}),api_trade_no:'2026121422000000000000000002'})});
 await assert.rejects(()=>tampered.lookupOrder(expected),/INVALID_RESPONSE_SIGNATURE/);
});
