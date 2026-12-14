import {createHash,timingSafeEqual} from 'node:crypto';
import {centsFromMoney,parseNotification} from './payment-mengbai-v2.mjs';

const origin='https://pay.336sc.cn';
const fail=code=>{throw Error(code)};
const orderId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)?v:fail('INVALID_ORDER_ID');
const validPid=v=>typeof v==='string'&&/^[0-9]{1,32}$/.test(v);
const validKey=v=>typeof v==='string'&&/^[\x21-\x7e]{16,256}$/.test(v);
function callback(value){
 let u;try{u=new URL(value)}catch{fail('INVALID_NOTIFY_URL')}
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/pay/mengbai/notify')fail('INVALID_NOTIFY_URL');
 return u.href;
}
export function wechatV1Configured(e){
 if(!validPid(e.SHOP_WECHAT_V1_PID)||!validKey(e.SHOP_WECHAT_V1_KEY))return false;
 try{callback(e.SHOP_WECHAT_V1_CALLBACK_URL);return true}catch{return false}
}
export const wechatV1Enabled=e=>e.SHOP_WECHAT_V1_ENABLED==='true'&&wechatV1Configured(e);

// Legacy protocol required by this provider. Never use MD5 for application identities or passwords.
export function signV1(fields,key){
 const canonical=Object.keys(fields).filter(k=>k!=='sign'&&k!=='sign_type'&&fields[k]!=null&&String(fields[k]).trim()!=='').sort().map(k=>k+'='+fields[k]).join('&');
 return createHash('md5').update(canonical+key,'utf8').digest('hex');
}
export function createWechatV1Client({pid,key,callbackUrl,fetcher=fetch}={}){
 if(!validPid(pid)||!validKey(key))fail('NOT_CONFIGURED');
 const notifyUrl=callback(callbackUrl);
 async function post(path,fields){
  let r;try{r=await fetcher(origin+path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Cache-Control':'no-store'},body:new URLSearchParams(fields).toString(),redirect:'error',signal:AbortSignal.timeout(15000)})}catch(e){fail(['AbortError','TimeoutError'].includes(e?.name)?'PAYMENT_NETWORK_TIMEOUT':'PAYMENT_NETWORK_FAILED')}
  if(!r.ok)fail('PAYMENT_HTTP_ERROR');
  let d;try{d=await r.json()}catch{fail('PAYMENT_RESPONSE_FORMAT')}
  if(!d||Array.isArray(d)||typeof d!=='object')fail('PAYMENT_RESPONSE_FORMAT');
  if(d.code!==1&&d.code!=='1')fail('PAYMENT_REJECTED');
  return d;
 }
 async function createOrder({id,cents,name}){
  if(!Number.isSafeInteger(cents)||cents<1||cents>9999999999||typeof name!=='string'||!name.trim()||name.length>256)fail('INVALID_FIELD');
  const fields={pid,type:'wxpay',out_trade_no:orderId(id),name,money:Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0'),notify_url:notifyUrl};
  const d=await post('/mapi.php',{...fields,sign_type:'MD5',sign:signV1(fields,key)});
  if(d.out_trade_no!==id)fail('ORDER_MISMATCH');
  const tradeNo=orderId(d.trade_no);
  let u;try{u=new URL(d.payurl)}catch{fail('INVALID_CASHIER_URL')}
  if(u.origin!==origin||u.username||u.password||u.search||u.hash||u.pathname!=='/cashier/'+tradeNo)fail('INVALID_CASHIER_URL');
  return {id,tradeNo,cents,payUrl:u.href};
 }
 async function lookupOrder(expected){
  const id=orderId(expected.id);
  // The documentation allows POST: the merchant secret must never be put in a URL.
  const d=await post('/api.php?act=order',{pid,key,out_trade_no:id});
  const tradeNo=orderId(d.trade_no);
  if(d.type!=='wxpay'||d.out_trade_no!==id||(d.pid!=null&&String(d.pid)!==pid)||(expected.tradeNo&&tradeNo!==expected.tradeNo)||centsFromMoney(d.money)!==expected.cents)fail('ORDER_MISMATCH');
  const status=String(d.status);
  if(status!=='0'&&status!=='1')fail('INVALID_PAYMENT_STATUS');
  return {id,tradeNo,cents:expected.cents,status};
 }
 async function verifyPaidNotification(query,expected){
  const d=parseNotification(query);
  if(d.sign_type!=='MD5'||typeof d.sign!=='string'||! /^[0-9a-f]{32}$/.test(d.sign)||!timingSafeEqual(Buffer.from(d.sign,'hex'),Buffer.from(signV1(d,key),'hex')))fail('INVALID_NOTIFICATION_SIGNATURE');
  if(d.trade_status!=='TRADE_SUCCESS')fail('NOT_PAID');
  if(d.pid!==pid||d.type!=='wxpay'||d.out_trade_no!==orderId(expected.id)||d.trade_no!==orderId(expected.tradeNo)||centsFromMoney(d.money)!==expected.cents)fail('ORDER_MISMATCH');
  // A callback is only a signal. Require a matching, merchant-authenticated HTTPS order query.
  const proof=await lookupOrder(expected);
  if(proof.status!=='1')fail('PAYMENT_NOT_CONFIRMED');
  return {...proof,provider:'mengbai-md5-v1'};
 }
 return Object.freeze({createOrder,lookupOrder,verifyPaidNotification});
}
