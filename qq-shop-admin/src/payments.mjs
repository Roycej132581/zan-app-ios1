// Payment orchestration, only callable after both deployment and merchant configuration gates.
import {createHmac} from 'node:crypto';
import {createPaymentClient,parseNotification} from './payment-mengbai-v2.mjs';
import {submit,review} from './requests.mjs';
import {confirmOrder} from './orders.mjs';
const one=(db,q,...v)=>db.exec(q,...v).toArray()[0];
const fail=code=>{throw Error(code)};
export function initPayment(db){
 db.exec("CREATE TABLE IF NOT EXISTS gateway_payments(order_id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,trade_no TEXT UNIQUE,cents INTEGER NOT NULL,state TEXT NOT NULL,pay_url TEXT,created INTEGER NOT NULL,paid_at INTEGER)");
}
export function gatewayOrder(db,id){return one(db,'SELECT * FROM gateway_payments WHERE order_id=?',id)}
const active=(db,buyer)=>one(db,"SELECT r.id,r.sku,r.method,r.order_id,o.status FROM qq_requests r LEFT JOIN shop_orders o ON o.id=r.order_id WHERE r.buyer_key=? AND (r.state='requested' OR (r.state='accepted' AND o.status='pending')) ORDER BY r.created DESC LIMIT 1",buyer);
function buyerKey(openid,key){
 if(typeof openid!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(openid))fail('INVALID_BUYER');
 return createHmac('sha256',key).update('buyer:'+openid).digest('hex');
}
function reserve(db,catalog,{openid,sku,cents},key,now){
 const buyer=buyerKey(openid,key),product=catalog.variants.find(v=>v.id===sku);
 if(!product||!Number.isSafeInteger(cents)||cents!==product.cents)fail('PRICE_CHANGED');
 const existing=active(db,buyer);
 if(existing){
  if(existing.sku!==sku||existing.method!=='alipay'||!existing.order_id)fail('EXISTING_REQUEST');
  const p=gatewayOrder(db,existing.order_id);
  if(!p||p.cents!==cents)fail('EXISTING_REQUEST');
  return {p,product,newOrder:false};
 }
 const r=submit(db,catalog,{openid,sku,method:'alipay'},key);
 const o=review(db,catalog,{id:r.id,action:'accept',checked:true});
 db.exec("INSERT INTO gateway_payments(order_id,request_id,cents,state,created) VALUES(?,?,?,'creating',?)",o.order_id,r.id,cents,now());
 return {p:gatewayOrder(db,o.order_id),product,newOrder:true};
}
function checkoutView(p){return {id:p.order_id,requestId:p.request_id,cents:p.cents,state:p.state,...(p.state==='pending'&&p.pay_url?{payUrl:p.pay_url}:{})}}
export function paymentEnabled(env){return env.SHOP_PAYMENT_ENABLED==='true'&&env.SHOP_PAYMENT_VERIFIED==='true'&&typeof env.SHOP_PAYMENT_PID==='string'&&!!env.SHOP_PAYMENT_PRIVATE_KEY&&!!env.SHOP_PAYMENT_PLATFORM_KEY;}
export function clientFor(env){
 if(!paymentEnabled(env))fail('PAYMENT_DISABLED');
 return createPaymentClient({pid:env.SHOP_PAYMENT_PID,merchantPrivateKey:env.SHOP_PAYMENT_PRIVATE_KEY,platformPublicKey:env.SHOP_PAYMENT_PLATFORM_KEY,callbackUrl:'https://niuniu-qq-shop-admin.roycej132.workers.dev/pay/mengbai/notify',enabled:true});
}
export function paymentService({db,transaction,catalog,key,client,enabled=false,now=Date.now}){
 function gate(){if(!enabled)fail('PAYMENT_DISABLED');}
 async function checkout(data){
  gate();
  const {p,product,newOrder}=transaction(()=>reserve(db,catalog,data,key,now));
  if(!newOrder)return checkoutView(p);
  // Only the transaction winner can initiate the external order. Ambiguous failures never release inventory
  // or trigger a second creation. Operator must reconcile with the gateway before retry/cancel.
  try{
   const x=await client.createOrder({id:p.order_id,cents:p.cents,name:product.name});
   if(x.id!==p.order_id||x.cents!==p.cents||typeof x.tradeNo!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(x.tradeNo))fail('ORDER_MISMATCH');
   const u=new URL(x.payUrl);
   if(u.origin!=='https://pay.336sc.cn'||u.username||u.password||u.search||u.hash||u.pathname!=='/cashier/'+encodeURIComponent(x.tradeNo))fail('INVALID_CASHIER_URL');
   return transaction(()=>{
    const current=gatewayOrder(db,p.order_id);
    if(current.state!=='creating')fail('INVALID_STATUS');
    db.exec("UPDATE gateway_payments SET trade_no=?,pay_url=?,state='pending' WHERE order_id=?",x.tradeNo,u.href,p.order_id);
    return checkoutView(gatewayOrder(db,p.order_id));
   });
  }catch{
   transaction(()=>db.exec("UPDATE gateway_payments SET state='review' WHERE order_id=? AND state='creating'",p.order_id));
   return checkoutView(gatewayOrder(db,p.order_id));
  }
 }
 async function notify(query){
  gate();
  const d=parseNotification(query);
  if(typeof d.out_trade_no!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(d.out_trade_no))fail('INVALID_ORDER_ID');
  const p=gatewayOrder(db,d.out_trade_no);
  if(!p?.trade_no||!['pending','paid'].includes(p.state))fail('ORDER_NOT_FOUND');
  const proof=await client.verifyPaidNotification(query,{id:p.order_id,tradeNo:p.trade_no,cents:p.cents});
  return transaction(()=>{
   const current=gatewayOrder(db,p.order_id);
   if(!current||!['pending','paid'].includes(current.state)||proof.provider!=='mengbai-rsa-v2'||proof.id!==current.order_id||proof.tradeNo!==current.trade_no||proof.cents!==current.cents)fail('ORDER_MISMATCH');
   const result=confirmOrder(db,{id:current.order_id,method:'alipay',cents:current.cents,receipt:'mengbai:'+current.trade_no,checked:true});
   db.exec("UPDATE gateway_payments SET state='paid',paid_at=COALESCE(paid_at,?) WHERE order_id=?",now(),current.order_id);
   return result;
  });
 }
 return {checkout,notify};
}
