// Single isolated one-cent real-payment test. No access to inventory or production orders.
import {randomUUID} from 'node:crypto';
import {parseNotification} from './payment-mengbai-v2.mjs';
const fail=code=>{throw Error(code)};
const slot='payment-pilot-v1';
const cents=1;
function view(x){return x?{id:x.id,cents,state:x.state,tradeNo:x.tradeNo||null,callbackVerified:!!x.callbackVerified,queryVerified:!!x.queryVerified,callbackLast:x.callbackLast||null,scheduledCheck:x.scheduledCheck||null,created:x.created,...(x.state==='pending'&&x.payUrl?{payUrl:x.payUrl}:{}),...(x.error?{error:x.error}:{})}:null}
export async function pilotStatus(storage){return view(await storage.get(slot))}
const safeError=e=>typeof e?.message==='string'&&/^[A-Z_]{1,50}$/.test(e.message)?e.message:'PILOT_FAILED';
function checkResult(x,order){
 if(x.id!==order.id||x.cents!==cents||typeof x.tradeNo!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(x.tradeNo)||(order.tradeNo&&order.tradeNo!==x.tradeNo))fail('ORDER_MISMATCH');
}
export async function pilotCreate(storage,client,input,now=Date.now){
 if(input?.checked!==true||input?.cents!==cents)fail('INVALID_INPUT');
 const existing=await storage.get(slot);if(existing)return view(existing);
 const order={id:'pilot-'+randomUUID(),cents,state:'creating',created:now()};
 await storage.put(slot,order);
 try{
  const x=await client.createOrder({id:order.id,cents,name:'牛牛支付接口测试'});
  checkResult(x,order);
  const u=new URL(x.payUrl);
  if(u.origin!=='https://pay.336sc.cn'||u.username||u.password||u.search||u.hash||u.pathname!=='/cashier/'+x.tradeNo)fail('INVALID_CASHIER_URL');
  Object.assign(order,{state:'pending',tradeNo:x.tradeNo,payUrl:u.href});
 }catch(e){Object.assign(order,{state:'review',error:safeError(e)})}
 await storage.put(slot,order);return view(order);
}
export async function pilotQuery(storage,client,input){
 const order=await storage.get(slot);
 if(!order||input?.id!==order.id)fail('ORDER_NOT_FOUND');
 const x=await client.lookupOrder({id:order.id,cents,tradeNo:order.tradeNo||undefined});
 checkResult(x,order);
 if(!['0','1'].includes(String(x.status)))fail('INVALID_PAYMENT_STATUS');
 if(order.state==='paid'&&String(x.status)!=='1')fail('ORDER_MISMATCH');
 order.tradeNo=x.tradeNo;order.queryVerified=true;
 if(String(x.status)==='1')order.state='paid';
 delete order.error;await storage.put(slot,order);return view(order);
}
export async function pilotNotify(storage,client,query,method='GET'){
 const d=parseNotification(query),order=await storage.get(slot);
 if(!order||order.id!==d.out_trade_no||!order.tradeNo||!['pending','paid','review'].includes(order.state))fail('ORDER_NOT_FOUND');
 const meta={method:method==='POST'?'POST':'GET',at:Date.now()};
 try{
 const proof=await client.verifyPaidNotification(query,{id:order.id,tradeNo:order.tradeNo,cents});
 checkResult(proof,order);if(proof.provider!=='mengbai-rsa-v2')fail('INVALID_PROOF');
 Object.assign(order,{state:'paid',callbackVerified:true,queryVerified:true,callbackLast:{...meta,result:'VERIFIED'}});delete order.error;
 }catch(e){order.callbackLast={...meta,result:safeError(e)};await storage.put(slot,order);throw e}
 await storage.put(slot,order);return view(order);
}

 // One-time scheduled verification of the existing paid pilot. No new order, inventory or delivery.
export async function pilotScheduledCheck(storage,client,now=Date.now){
 const order=await storage.get(slot);
 if(!order||order.state!=='paid'||!order.queryVerified)return {checked:false};
 const prev=order.scheduledCheck;
 if(prev?.verified||Number(prev?.attempts)>=3||(prev?.at&&now()-prev.at<60000))return {checked:false};
 const mark={at:now(),attempts:(prev?.attempts||0)+1,verified:false};
 order.scheduledCheck=mark;await storage.put(slot,order);
 try{
  const p=await pilotQuery(storage,client,{id:order.id});
  if(p.state!=='paid'||!p.queryVerified)fail('PILOT_NOT_PAID');
  mark.verified=true;
 }catch(e){mark.error=safeError(e)}
 const current=await storage.get(slot);current.scheduledCheck=mark;await storage.put(slot,current);
 return {checked:true,verified:mark.verified};
}

 // Distinguish evidence of merchant settlement from a successful platform push.
export function pilotReleaseEvidence(p){
 const paid=p?.state==='paid'&&p.cents===1&&p.queryVerified===true;
 const scheduled=paid&&p.scheduledCheck?.verified===true;
 return {paid:!!paid,scheduled:!!scheduled,callback:!!(paid&&p.callbackVerified===true),settlementEvidence:!!(paid&&scheduled)};
}

 // Explicit release acknowledgement is required if provider push remains unverified.
 export function releaseBlocker(evidence,config,bot,input){
  if(!evidence?.settlementEvidence)return 'PILOT_EVIDENCE_REQUIRED';
  if(!config?.deliveryEnabled)return 'DELIVERY_NOT_ENABLED';
  if(bot?.state!=='heartbeat')return 'BOT_NOT_ONLINE';
  if(!evidence.callback&&input?.acceptPollingFallback!==true)return 'CALLBACK_OR_FALLBACK_ACK_REQUIRED';
  return null;
 }
