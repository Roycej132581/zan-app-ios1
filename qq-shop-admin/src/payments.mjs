// Payment orchestration, only callable after both deployment and merchant configuration gates.
import {createHmac} from 'node:crypto';
import {createPaymentClient,parseNotification} from './payment-mengbai-v2.mjs';
import {createWechatV1Client,wechatV1Configured} from './payment-mengbai-v1.mjs';
import {submit,review} from './requests.mjs';
import {confirmOrder,cancelOrder} from './orders.mjs';
import {PAYMENT_WINDOW_MS} from './payment-recovery.mjs';
const one=(db,q,...v)=>db.exec(q,...v).toArray()[0];
const fail=code=>{throw Error(code)};
export function initPayment(db){
 db.exec("CREATE TABLE IF NOT EXISTS gateway_payments(order_id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,trade_no TEXT UNIQUE,cents INTEGER NOT NULL,state TEXT NOT NULL,pay_url TEXT,created INTEGER NOT NULL,paid_at INTEGER)");
 db.exec('CREATE TABLE IF NOT EXISTS payment_cancel_requests(order_id TEXT PRIMARY KEY,requested INTEGER NOT NULL)');
 db.exec('CREATE TABLE IF NOT EXISTS payment_manual_closures(order_id TEXT PRIMARY KEY,reason TEXT NOT NULL,closed INTEGER NOT NULL)');
 db.exec('CREATE TABLE IF NOT EXISTS payment_failures(order_id TEXT NOT NULL,stage TEXT NOT NULL,code TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(order_id,stage))');
 db.exec('CREATE TABLE IF NOT EXISTS payment_reconcile_checks(order_id TEXT PRIMARY KEY,checked INTEGER NOT NULL)');
 db.exec("CREATE TABLE IF NOT EXISTS payment_controls(id INTEGER PRIMARY KEY CHECK(id=1),paused INTEGER NOT NULL)");
 db.exec("INSERT OR IGNORE INTO payment_controls(id,paused) VALUES(1,1)");
 db.exec('CREATE TABLE IF NOT EXISTS payment_live_test(id INTEGER PRIMARY KEY CHECK(id=1),buyer_key TEXT NOT NULL,request_id TEXT NOT NULL,sku TEXT NOT NULL,cents INTEGER NOT NULL,expires INTEGER NOT NULL,order_id TEXT)');
}
export function paymentPaused(db){return one(db,'SELECT paused FROM payment_controls WHERE id=1')?.paused!==0}
export function paymentConfiguration(env,db){
 const configured=typeof env.SHOP_PAYMENT_PID==='string'&&!!env.SHOP_PAYMENT_PRIVATE_KEY&&!!env.SHOP_PAYMENT_PLATFORM_KEY;
 return {provider:'梦白聚合支付',protocol:'RSA V2',configured,verified:env.SHOP_PAYMENT_VERIFIED==='true',deploymentEnabled:env.SHOP_PAYMENT_ENABLED==='true',paused:paymentPaused(db),accepting:paymentEnabled(env)&&!paymentPaused(db),deliveryEnabled:env.SHOP_QQ_DELIVERY_ENABLED==='true'&&env.SHOP_PAYMENT_VERIFIED==='true'};
}
export function setPaymentPaused(db,env,data){
 if(typeof data.paused!=='boolean'||data.checked!==true)fail('INVALID_INPUT');
 if(!data.paused&&!paymentEnabled(env))fail('PAYMENT_NOT_VERIFIED');
 if(!data.paused)clientFor(env); // Validate actual RSA configuration before allowing new orders.
 db.exec('UPDATE payment_controls SET paused=? WHERE id=1',data.paused?1:0);
 return paymentConfiguration(env,db);
}
const safePaymentError=e=>{
 const code=e?.message;
 return typeof code==='string'&&/^(PAYMENT_(?:NETWORK_TIMEOUT|NETWORK_FAILED|HTTP_REDIRECT|HTTP_FORBIDDEN|HTTP_RATE_LIMIT|HTTP_ERROR|RESPONSE_FORMAT|REJECTED(?:_ORDER_NOT_FOUND|_PARAMETER|_CHANNEL|_AMOUNT)?|CANONICAL_FAILED|RSA_IMPORT_FAILED|RSA_OPERATION_FAILED|SIGNATURE_ENCODING_FAILED|SIGN_FAILED)|INVALID_(?:RESPONSE_SIGNATURE|PAYMENT_TYPE|CASHIER_URL|ORDER_ID|MONEY|PAYMENT_STATUS|FIELD)|ORDER_MISMATCH|MERCHANT_MISMATCH|INVALID_STATUS)$/.test(code)?code:'PAYMENT_FAILED';
};
function recordFailure(db,id,stage,e,now){
 db.exec('INSERT INTO payment_failures(order_id,stage,code,updated) VALUES(?,?,?,?) ON CONFLICT(order_id,stage) DO UPDATE SET code=excluded.code,updated=excluded.updated',id,stage,safePaymentError(e),now());
}
export function listGatewayPayments(db){
 return db.exec("SELECT g.order_id,g.request_id,g.trade_no,g.cents,g.state,g.created,g.paid_at,o.sku,o.status AS order_status,c.requested AS cancel_requested,cf.code AS create_error,qf.code AS query_error,m.reason AS closure_reason FROM gateway_payments g JOIN shop_orders o ON o.id=g.order_id LEFT JOIN payment_cancel_requests c ON c.order_id=g.order_id LEFT JOIN payment_failures cf ON cf.order_id=g.order_id AND cf.stage='create' LEFT JOIN payment_failures qf ON qf.order_id=g.order_id AND qf.stage='query' LEFT JOIN payment_manual_closures m ON m.order_id=g.order_id ORDER BY g.created DESC LIMIT 100").toArray();
}
export function gatewayOrder(db,id){return one(db,'SELECT * FROM gateway_payments WHERE order_id=?',id)}
const active=(db,buyer)=>one(db,"SELECT r.id,r.sku,r.method,r.order_id,o.status FROM qq_requests r LEFT JOIN shop_orders o ON o.id=r.order_id WHERE r.buyer_key=? AND (r.state='requested' OR (r.state='accepted' AND o.status='pending')) ORDER BY r.created DESC LIMIT 1",buyer);
function buyerKey(openid,key){
 if(typeof openid!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(openid))fail('INVALID_BUYER');
 return createHmac('sha256',key).update('buyer:'+openid).digest('hex');
}
export function liveTestStatus(db,now=Date.now()){
 const r=one(db,'SELECT request_id,sku,cents,expires,order_id FROM payment_live_test WHERE id=1');
 if(!r)return null;
 const o=r.order_id?one(db,'SELECT status FROM shop_orders WHERE id=?',r.order_id):null;
 return {...r,active:!r.order_id&&r.expires>now,orderStatus:o?.status||null};
}
// Release evidence comes from the actual authorized order, not the existence of a test slot.
export function liveDeliveryEvidence(db){
 const row=one(db,"SELECT t.cents AS expected,g.cents AS gateway_cents,g.state,g.trade_no,g.paid_at,o.cents AS order_cents,o.status,(SELECT COUNT(*) FROM cards c WHERE c.order_id=o.id AND c.sku=o.sku) AS assigned FROM payment_live_test t JOIN gateway_payments g ON g.order_id=t.order_id JOIN shop_orders o ON o.id=t.order_id WHERE t.id=1 AND o.sku=t.sku");
 const paid=!!(row&&row.state==='paid'&&row.trade_no&&row.paid_at&&row.expected===row.gateway_cents&&row.expected===row.order_cents);
 const delivered=!!(paid&&row.status==='delivered'&&row.assigned===1);
 return {paid,delivered,ready:delivered};
}
export function setLiveTest(db,catalog,data,now=Date.now()){
 if(data?.checked!==true||!paymentPaused(db))fail('INVALID_STATUS');
 const prior=one(db,'SELECT * FROM payment_live_test WHERE id=1');
 if(data.action==='disarm'){
  if(prior&&!prior.order_id)db.exec('DELETE FROM payment_live_test WHERE id=1');
  return liveTestStatus(db,now);
 }
 if(data.action!=='arm'||typeof data.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(data.requestId))fail('INVALID_INPUT');
 if(prior&&(prior.order_id||prior.expires>now))fail('TEST_ALREADY_CONFIGURED');
 const r=one(db,"SELECT r.buyer_key,r.id FROM qq_requests r JOIN shop_orders o ON o.id=r.order_id WHERE r.id=? AND o.status='cancelled'",data.requestId);
 if(!r||active(db,r.buyer_key))fail('INVALID_STATUS');
 const p=catalog.variants.find(x=>x.id==='qq-level-month'&&x.cents===500);if(!p)fail('PRICE_CHANGED');
 db.exec('DELETE FROM payment_live_test WHERE id=1');
 db.exec('INSERT INTO payment_live_test(id,buyer_key,request_id,sku,cents,expires) VALUES(1,?,?,?,?,?)',r.buyer_key,r.id,p.id,p.cents,now+10*60000);
 return liveTestStatus(db,now);
}
function testPermit(db,data,key,now){
 const r=one(db,'SELECT * FROM payment_live_test WHERE id=1');
 if(!r||!paymentPaused(db)||r.expires<=now||typeof data?.openid!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(data.openid)||r.sku!==data.sku||r.cents!==data.cents||r.buyer_key!==buyerKey(data.openid,key))return null;
 if(r.order_id&&!['creating','review','pending'].includes(gatewayOrder(db,r.order_id)?.state))return null;
 return r;
}
function reserve(db,catalog,{openid,sku,cents,method},key,now){
 const buyer=buyerKey(openid,key),product=catalog.variants.find(v=>v.id===sku);
 if(!product||!Number.isSafeInteger(cents)||cents!==product.cents)fail('PRICE_CHANGED');
 const existing=active(db,buyer);
 if(existing){
  if(existing.sku!==sku||existing.method!==method||!existing.order_id)fail('EXISTING_REQUEST');
  const p=gatewayOrder(db,existing.order_id);
  if(!p||p.cents!==cents)fail('EXISTING_REQUEST');
  return {p,product,newOrder:false};
 }
 if(/^web_[a-f0-9]{64}$/.test(openid)){
 if(one(db,'SELECT id FROM qq_requests WHERE buyer_key=? LIMIT 1',buyer))fail('INVITE_USED');
 // Limit public web reservations, including orders awaiting confirmed provider closure.
 const count=one(db,"SELECT COUNT(*) AS n FROM shop_orders WHERE status='pending'").n;
 if(count>=5)fail('REQUEST_LIMIT');
 }
 const r=submit(db,catalog,{openid,sku,method},key,{allowWechat:method==='wechat'});
 const o=review(db,catalog,{id:r.id,action:'accept',checked:true});
 db.exec("INSERT INTO gateway_payments(order_id,request_id,cents,state,created) VALUES(?,?,?,'creating',?)",o.order_id,r.id,cents,now());
 return {p:gatewayOrder(db,o.order_id),product,newOrder:true};
}
function checkoutView(p){return {id:p.order_id,requestId:p.request_id,cents:p.cents,state:p.state,...(p.state==='pending'&&p.pay_url?{payUrl:p.pay_url}:{})}}
export function settlementEnabled(env){return env.SHOP_PAYMENT_VERIFIED==='true'&&typeof env.SHOP_PAYMENT_PID==='string'&&!!env.SHOP_PAYMENT_PRIVATE_KEY&&!!env.SHOP_PAYMENT_PLATFORM_KEY;}
export function paymentEnabled(env){return env.SHOP_PAYMENT_ENABLED==='true'&&settlementEnabled(env);}
export function clientFor(env,{diagnostic=false,pilot=false}={}){
 if(!diagnostic&&!settlementEnabled(env))fail('PAYMENT_DISABLED');
 if(diagnostic&&(!env.SHOP_PAYMENT_PID||!env.SHOP_PAYMENT_PRIVATE_KEY||!env.SHOP_PAYMENT_PLATFORM_KEY))fail('NOT_CONFIGURED');
 return createPaymentClient({pid:env.SHOP_PAYMENT_PID,merchantPrivateKey:env.SHOP_PAYMENT_PRIVATE_KEY,platformPublicKey:env.SHOP_PAYMENT_PLATFORM_KEY,callbackUrl:'https://niuniu-qq-shop-admin.roycej132.workers.dev/pay/mengbai/'+(pilot?'pilot-notify':'notify'),upstreamTradeField:env.SHOP_ALIPAY_RECEIPT_FIELD,enabled:true});
}
export function wechatClientFor(env){
 if(!wechatV1Configured(env))return null;
 return createWechatV1Client({pid:env.SHOP_WECHAT_V1_PID,key:env.SHOP_WECHAT_V1_KEY,callbackUrl:env.SHOP_WECHAT_V1_CALLBACK_URL});
}
export function paymentService({db,transaction,catalog,key,client,wechatClient=null,allowWechat=false,enabled=false,accepting=()=>true,allowLiveTest=false,now=Date.now}){
 function gate(){if(!enabled)fail('PAYMENT_DISABLED');}
 const methodFor=id=>one(db,'SELECT method FROM shop_orders WHERE id=?',id)?.method;
 function channel(method){
  if(method==='alipay')return {api:client,provider:'mengbai-rsa-v2'};
  if(method==='wechat'&&wechatClient)return {api:wechatClient,provider:'mengbai-md5-v1'};
  return fail('PAYMENT_DISABLED');
 }
 function currentCheckout(p){
  if(['creating','review','pending'].includes(p.state)&&now()-p.created>=PAYMENT_WINDOW_MS)db.exec('INSERT OR IGNORE INTO payment_cancel_requests(order_id,requested) VALUES(?,?)',p.order_id,now());
  if(one(db,'SELECT order_id FROM payment_cancel_requests WHERE order_id=?',p.order_id))return {...checkoutView({...p,pay_url:null}),state:'review'};
  return checkoutView(p);
 }
 async function checkout(data){
  gate();
  const method=data?.method===undefined?'alipay':data.method;
  if(method!=='alipay'&&method!=='wechat')fail('INVALID_INPUT');
  if(method==='wechat'&&(!allowWechat||!wechatClient))fail('PAYMENT_DISABLED');
  data={...data,method};
  const {p,product,newOrder}=transaction(()=>{
   if(accepting())return reserve(db,catalog,data,key,now);
   const permit=allowLiveTest?testPermit(db,data,key,now()):null;
   if(!permit)fail('PAYMENT_PAUSED');
   if(permit.order_id){
    const p=gatewayOrder(db,permit.order_id),product=catalog.variants.find(v=>v.id===data.sku&&v.cents===data.cents);
    if(!p||!product||!['creating','review','pending'].includes(p.state))fail('PAYMENT_PAUSED');
    return {p,product,newOrder:false};
   }
   const result=reserve(db,catalog,data,key,now);
   if(!result.newOrder)fail('EXISTING_REQUEST');
   db.exec('UPDATE payment_live_test SET order_id=? WHERE id=1 AND order_id IS NULL',result.p.order_id);
   return result;
  });
  if(!newOrder)return transaction(()=>currentCheckout(p));
  // Only the transaction winner can initiate the external order. Ambiguous failures never release inventory
  // or trigger a second creation. Operator must reconcile with the gateway before retry/cancel.
  try{
   const x=await channel(method).api.createOrder({id:p.order_id,cents:p.cents,name:product.name});
   if(x.id!==p.order_id||x.cents!==p.cents||typeof x.tradeNo!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(x.tradeNo))fail('ORDER_MISMATCH');
   const u=new URL(x.payUrl);
   if(u.origin!=='https://pay.336sc.cn'||u.username||u.password||u.search||u.hash||u.pathname!=='/cashier/'+encodeURIComponent(x.tradeNo))fail('INVALID_CASHIER_URL');
   return transaction(()=>{
    const current=gatewayOrder(db,p.order_id);
    if(current.state==='paid'&&current.trade_no===x.tradeNo)return checkoutView(current);
    if(current.state!=='creating')fail('INVALID_STATUS');
    db.exec("UPDATE gateway_payments SET trade_no=?,pay_url=?,state='pending' WHERE order_id=?",x.tradeNo,u.href,p.order_id);
    const latest=gatewayOrder(db,p.order_id);
    return currentCheckout(latest);
   });
  }catch(e){
   transaction(()=>{db.exec("UPDATE gateway_payments SET state='review' WHERE order_id=? AND state='creating'",p.order_id);recordFailure(db,p.order_id,'create',e,now);});
   return transaction(()=>currentCheckout(gatewayOrder(db,p.order_id)));
  }
 }
 async function notify(query){
  gate();
  const d=parseNotification(query);
  if(typeof d.out_trade_no!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(d.out_trade_no))fail('INVALID_ORDER_ID');
  const p=gatewayOrder(db,d.out_trade_no);
  if(!p||!['creating','review','pending','paid'].includes(p.state))fail('ORDER_NOT_FOUND');
  const tradeNo=p.trade_no||d.trade_no;
  if(typeof tradeNo!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(tradeNo))fail('INVALID_ORDER_ID');
  const method=methodFor(p.order_id),{api,provider}=channel(method);
  const proof=await api.verifyPaidNotification(query,{id:p.order_id,tradeNo,cents:p.cents});
  return transaction(()=>{
   const current=gatewayOrder(db,p.order_id);
   if(!current||!['creating','review','pending','paid'].includes(current.state)||proof.provider!==provider||proof.id!==current.order_id||proof.tradeNo!==tradeNo||(current.trade_no&&current.trade_no!==tradeNo)||proof.cents!==current.cents)fail('ORDER_MISMATCH');
   const result=confirmOrder(db,{id:current.order_id,method,cents:current.cents,receipt:'mengbai:'+tradeNo,checked:true});
   db.exec("UPDATE gateway_payments SET trade_no=?,state='paid',paid_at=COALESCE(paid_at,?) WHERE order_id=?",tradeNo,now(),current.order_id);
   return result;
  });
 }
 async function reconcile(id){
  gate();
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))fail('INVALID_ORDER_ID');
  const before=gatewayOrder(db,id);
  if(!before||!['creating','review','pending','paid'].includes(before.state))fail('ORDER_NOT_FOUND');
  // Only a signed gateway query may recover a missing platform trade ID or confirm funds.
  const method=methodFor(id);
  let result;try{result=await channel(method).api.lookupOrder({id,cents:before.cents,tradeNo:before.trade_no||undefined});}catch(e){transaction(()=>recordFailure(db,id,'query',e,now));throw Error(safePaymentError(e));}
  if(result.id!==id||result.cents!==before.cents||typeof result.tradeNo!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(result.tradeNo)||!['0','1'].includes(String(result.status)))fail('ORDER_MISMATCH');
  return transaction(()=>{
   const current=gatewayOrder(db,id);
   if(!current||current.cents!==result.cents||(current.trade_no&&current.trade_no!==result.tradeNo))fail('ORDER_MISMATCH');
   db.exec("DELETE FROM payment_failures WHERE order_id=? AND stage='query'",id);
   if(String(result.status)==='1'){
    const o=confirmOrder(db,{id,method,cents:current.cents,receipt:'mengbai:'+result.tradeNo,checked:true});
    db.exec("UPDATE gateway_payments SET trade_no=?,state='paid',paid_at=COALESCE(paid_at,?) WHERE order_id=?",result.tradeNo,now(),id);
    return {id,state:'paid',orderStatus:o.status};
   }
   // Unpaid does not mean closed; never release reservation or regenerate a payment link.
   if(current.state==='paid')fail('ORDER_MISMATCH');
   if(current.state!=='creating')db.exec("UPDATE gateway_payments SET trade_no=COALESCE(trade_no,?) WHERE order_id=?",result.tradeNo,id);
   return {id,state:current.state,orderStatus:'pending'};
  });
 }
 async function requestCancellation(data){
  gate();
  if(data?.checked!==true||typeof data.id!=='string'||!/^[a-f0-9-]{36}$/.test(data.id))fail('INVALID_INPUT');
  transaction(()=>{
   const p=gatewayOrder(db,data.id);
   if(!p||!['creating','review','pending'].includes(p.state))fail('INVALID_STATUS');
   db.exec('INSERT OR IGNORE INTO payment_cancel_requests(order_id,requested) VALUES(?,?)',data.id,now());
  });
  // Until the provider documents and verifies closure, retain the original order and card.
  try{await reconcile(data.id)}catch{}
  const p=gatewayOrder(db,data.id);
  return {id:data.id,state:p.state,cancelRequested:true,closed:false,inventoryReleased:false};
 }
 async function finalizeUnpaid(data){
  gate();
  if(data?.checked!==true||!['provider_closed','provider_not_created'].includes(data.reason)||typeof data.id!=='string'||!/^[a-f0-9-]{36}$/.test(data.id))fail('INVALID_INPUT');
  const before=gatewayOrder(db,data.id);
  if(!before)fail('ORDER_NOT_FOUND');
  if(before.state==='cancelled')return {id:data.id,state:'cancelled',inventoryReleased:true};
  if(!['review','pending'].includes(before.state)||now()-before.created<PAYMENT_WINDOW_MS)fail('INVALID_STATUS');
  if(data.reason==='provider_not_created'&&(before.trade_no||before.pay_url))fail('CLOSURE_MISMATCH');
  // The administrator explicitly attests that the merchant dashboard confirms closure or absence.
  // A failed query alone is not evidence of closure. A verified paid result overrides that attestation.
  try{const r=await reconcile(data.id);if(r.state==='paid')return {id:data.id,state:'paid',inventoryReleased:false};}catch(e){
   if(['ORDER_MISMATCH','INVALID_STATUS'].includes(e.message))throw e;
  }
  return transaction(()=>{
   const p=gatewayOrder(db,data.id),o=one(db,'SELECT status FROM shop_orders WHERE id=?',data.id);
   if(p?.state==='paid'||['paid','delivered'].includes(o?.status))return {id:data.id,state:'paid',inventoryReleased:false};
   if(!p||!['review','pending'].includes(p.state)||o?.status!=='pending')fail('INVALID_STATUS');
   if(data.reason==='provider_not_created'&&(p.trade_no||p.pay_url))fail('CLOSURE_MISMATCH');
   cancelOrder(db,{id:data.id,checked:true});
   db.exec("UPDATE gateway_payments SET state='cancelled',pay_url=NULL WHERE order_id=?",data.id);
   db.exec('INSERT INTO payment_manual_closures(order_id,reason,closed) VALUES(?,?,?)',data.id,data.reason,now());
   return {id:data.id,state:'cancelled',inventoryReleased:true};
  });
 }
 return {checkout,notify,reconcile,requestCancellation,finalizeUnpaid};
}
