// Mengbai OpenAPI V2 adapter. No runtime wiring; live requests disabled by default.
// Based on https://pay.336sc.cn/docs/openapi (read-only review).
import {sign,verify,createPrivateKey,createPublicKey,constants} from 'node:crypto';
const origin='https://pay.336sc.cn';
const fail=code=>{throw new Error(code)};
const scalar=v=>typeof v==='string'||typeof v==='number'||typeof v==='boolean';
const own=(o,k)=>Object.hasOwn(o,k);
function cleanValue(v){
 if(typeof v==='number'&&!Number.isFinite(v))fail('INVALID_FIELD');
 const s=String(v);
 // Reject ambiguous canonical encodings; do not sign/accept fields containing delimiters.
 if(/[&\r\n]/.test(s))fail('AMBIGUOUS_FIELD');
 return s;
}
export function canonical(data){
 if(!data||typeof data!=='object'||Array.isArray(data))fail('INVALID_FIELDS');
 return Object.keys(data).filter(k=>k!=='sign'&&k!=='sign_type'&&scalar(data[k])&&String(data[k]).trim()!=='')
 .sort().map(k=>{if(!/^[A-Za-z0-9_]+$/.test(k))fail('INVALID_FIELD');return k+'='+cleanValue(data[k])}).join('&');
}
function rsaKey(key,kind){
 const k=kind==='private'?createPrivateKey(key):createPublicKey(key);
 if(k.asymmetricKeyType!=='rsa'||(k.asymmetricKeyDetails?.modulusLength||0)<2048)fail('INVALID_RSA_KEY');
 return k;
}
export function signFields(fields,key){
 return sign('sha256',Buffer.from(canonical(fields),'utf8'),{key:rsaKey(key,'private'),padding:constants.RSA_PKCS1_PADDING}).toString('base64');
}
export function verifyFields(fields,key){
 try{
  if(fields.sign_type!=='RSA'||typeof fields.sign!=='string'||!/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(fields.sign)||!fields.sign)return false;
  return verify('sha256',Buffer.from(canonical(fields),'utf8'),{key:rsaKey(key,'public'),padding:constants.RSA_PKCS1_PADDING},Buffer.from(fields.sign,'base64'));
 }catch{return false}
}
// Use standard Web Crypto in the worker runtime; Node's synchronous helpers remain
// available for local interoperability checks. Do not weaken or bypass verification.
const rsaAlgorithm={name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'};
function keyBytes(pem,kind){
 const label=kind==='private'?'PRIVATE KEY':'PUBLIC KEY';
 const match=typeof pem==='string'&&pem.trim().match(new RegExp('^-----BEGIN '+label+'-----\\s+([A-Za-z0-9+/=\\s]+)-----END '+label+'-----
 if(typeof v!=='string'&&typeof v!=='number')fail('INVALID_MONEY');
 const m=/^(0|[1-9][0-9]{0,7})(?:\.([0-9]{1,2}))?$/.exec(String(v));
 if(!m)fail('INVALID_MONEY');
 const cents=Number(m[1])*100+Number((m[2]||'').padEnd(2,'0'));
 if(!Number.isSafeInteger(cents)||cents<=0)fail('INVALID_MONEY');
 return cents;
}
function amount(cents){if(!Number.isSafeInteger(cents)||cents<1||cents>9999999999)fail('INVALID_AMOUNT');return Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0')}
function orderId(v){if(typeof v!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(v))fail('INVALID_ORDER_ID');return v}
function textField(v,max){if(typeof v!=='string'||!v.trim()||v.length>max)fail('INVALID_FIELD');return cleanValue(v)}
function notifyUrl(v){let u;try{u=new URL(v)}catch{fail('INVALID_NOTIFY_URL')}if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)fail('INVALID_NOTIFY_URL');return u.href}
function fresh(fields,now){const s=String(fields.timestamp??'');return /^[0-9]{10}$/.test(s)&&Math.abs(Number(s)-Math.floor(now()/1000))<=300}
export function parseNotification(query){
 const p=query instanceof URLSearchParams?query:new URLSearchParams(query);
 const out=Object.create(null);
 for(const [k,v] of p){if(own(out,k)||!/^[A-Za-z0-9_]+$/.test(k))fail('INVALID_NOTIFICATION');out[k]=v}
 return out;
}
function matchOrder(fields,expected,pid){
 if(!expected||fields.pid!==pid||fields.type!=='alipay'||fields.out_trade_no!==orderId(expected.id)||fields.trade_no!==orderId(expected.tradeNo)||centsFromMoney(fields.money)!==expected.cents)fail('ORDER_MISMATCH');
}
export function createPaymentClient({pid,merchantPrivateKey,platformPublicKey,callbackUrl,enabled=false,fetcher=fetch,now=Date.now}={}){
 const merchant=textField(pid,128);if(!/^[A-Za-z0-9_-]+$/.test(merchant))fail('INVALID_PID');
 const callback=notifyUrl(callbackUrl);
 // Validate local key material at configuration time; never return or log keys.
 try{rsaKey(merchantPrivateKey,'private')}catch{fail('MERCHANT_KEY_INVALID')}
 try{rsaKey(platformPublicKey,'public')}catch{fail('PLATFORM_KEY_INVALID')}
 async function call(path,fields){
  if(!enabled)fail('PAYMENT_DISABLED');
  const payload={...fields,pid:merchant,timestamp:String(Math.floor(now()/1000)),sign_type:'RSA'};
  try{payload.sign=await signFieldsWeb(payload,merchantPrivateKey)}catch{fail('PAYMENT_SIGN_FAILED')}
  // Form encoding is a provisional transport choice; verify with provider before enabling.
  let r;try{r=await fetcher(origin+path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(payload).toString(),redirect:'error',signal:AbortSignal.timeout(10000)})}catch{fail('PAYMENT_NETWORK_FAILED')}
  if(!r.ok)fail('PAYMENT_HTTP_ERROR');
  let d;try{d=await r.json()}catch{fail('PAYMENT_RESPONSE_FORMAT')}
  if(!await verifyFieldsWeb(d,platformPublicKey)||!fresh(d,now))fail('INVALID_RESPONSE_SIGNATURE');
  if(d.code!==0&&d.code!=='0')fail('PAYMENT_REJECTED');
  return d;
 }
 async function merchantCheck(){
  const d=await call('/api/merchant/info',{});
  if(d.pid!==merchant)fail('MERCHANT_MISMATCH');
  return {signed:true,merchantMatched:true};
 }
 async function createOrder({id,cents,name}){
  const d=await call('/api/pay/create',{type:'alipay',out_trade_no:orderId(id),name:textField(name,256),money:amount(cents),notify_url:callback,method:'jump',device:'mobile'});
  if(d.pay_type!=='alipay')fail('INVALID_PAYMENT_TYPE');
  if(d.out_trade_no!==undefined&&d.out_trade_no!==id)fail('ORDER_MISMATCH');
  const tradeNo=orderId(d.trade_no);
  // pay_info is explicitly excluded from the RSA signature; restrict links to the provider's HTTPS cashier.
  let url;try{url=new URL(d.pay_info?.jump)}catch{fail('INVALID_CASHIER_URL')}
  if(url.origin!==origin||url.username||url.password||url.hash||url.pathname!=='/cashier/'+encodeURIComponent(tradeNo)||url.search)fail('INVALID_CASHIER_URL');
  return {id,tradeNo,cents,payUrl:url.href};
 }
 async function lookupOrder(expected){
  const d=await call('/api/pay/query',{out_trade_no:orderId(expected.id),...(expected.tradeNo?{trade_no:orderId(expected.tradeNo)}:{})});
  const tradeNo=orderId(d.trade_no);
  matchOrder(d,{...expected,tradeNo:expected.tradeNo||tradeNo},merchant);
  if(!['0','1'].includes(String(d.status)))fail('INVALID_PAYMENT_STATUS');
  return {id:expected.id,tradeNo,cents:expected.cents,status:String(d.status)};
 }
 async function queryPaid(expected){
  if(!expected.tradeNo)fail('INVALID_ORDER_ID');
  return (await lookupOrder(expected)).status==='1';
 }
 async function verifyPaidNotification(query,expected){
  if(!enabled)fail('PAYMENT_DISABLED');
  const d=parseNotification(query);
  if(!await verifyFieldsWeb(d,platformPublicKey)||!fresh(d,now))fail('INVALID_NOTIFICATION_SIGNATURE');
  if(d.trade_status!=='TRADE_SUCCESS')fail('NOT_PAID');
  matchOrder(d,expected,merchant);
  if(!await queryPaid(expected))fail('PAYMENT_NOT_CONFIRMED');
  // This is proof only. Caller MUST atomically apply proof once using unique order/trade IDs.
  return {id:expected.id,tradeNo:expected.tradeNo,cents:expected.cents,provider:'mengbai-rsa-v2'};
 }
 return Object.freeze({createOrder,queryPaid,verifyPaidNotification,lookupOrder,merchantCheck});
}
));
 if(match)return Buffer.from(match[1].replace(/\s/g,''),'base64');
 return rsaKey(pem,kind).export({type:kind==='private'?'pkcs8':'spki',format:'der'});
}
async function webKey(pem,kind){
 const key=await globalThis.crypto.subtle.importKey(kind==='private'?'pkcs8':'spki',keyBytes(pem,kind),rsaAlgorithm,false,[kind==='private'?'sign':'verify']);
 if(key.algorithm.modulusLength<2048)fail('INVALID_RSA_KEY');
 return key;
}
export async function signFieldsWeb(fields,pem){
 const key=await webKey(pem,'private');
 const sig=await globalThis.crypto.subtle.sign(rsaAlgorithm,key,new TextEncoder().encode(canonical(fields)));
 return Buffer.from(sig).toString('base64');
}
export async function verifyFieldsWeb(fields,pem){
 try{
  if(fields.sign_type!=='RSA'||typeof fields.sign!=='string'||!fields.sign||!/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(fields.sign))return false;
  const key=await webKey(pem,'public');
  return await globalThis.crypto.subtle.verify(rsaAlgorithm,key,Buffer.from(fields.sign,'base64'),new TextEncoder().encode(canonical(fields)));
 }catch{return false}
}
export function centsFromMoney(v){
 if(typeof v!=='string'&&typeof v!=='number')fail('INVALID_MONEY');
 const m=/^(0|[1-9][0-9]{0,7})(?:\.([0-9]{1,2}))?$/.exec(String(v));
 if(!m)fail('INVALID_MONEY');
 const cents=Number(m[1])*100+Number((m[2]||'').padEnd(2,'0'));
 if(!Number.isSafeInteger(cents)||cents<=0)fail('INVALID_MONEY');
 return cents;
}
function amount(cents){if(!Number.isSafeInteger(cents)||cents<1||cents>9999999999)fail('INVALID_AMOUNT');return Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0')}
function orderId(v){if(typeof v!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(v))fail('INVALID_ORDER_ID');return v}
function textField(v,max){if(typeof v!=='string'||!v.trim()||v.length>max)fail('INVALID_FIELD');return cleanValue(v)}
function notifyUrl(v){let u;try{u=new URL(v)}catch{fail('INVALID_NOTIFY_URL')}if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)fail('INVALID_NOTIFY_URL');return u.href}
function fresh(fields,now){const s=String(fields.timestamp??'');return /^[0-9]{10}$/.test(s)&&Math.abs(Number(s)-Math.floor(now()/1000))<=300}
export function parseNotification(query){
 const p=query instanceof URLSearchParams?query:new URLSearchParams(query);
 const out=Object.create(null);
 for(const [k,v] of p){if(own(out,k)||!/^[A-Za-z0-9_]+$/.test(k))fail('INVALID_NOTIFICATION');out[k]=v}
 return out;
}
function matchOrder(fields,expected,pid){
 if(!expected||fields.pid!==pid||fields.type!=='alipay'||fields.out_trade_no!==orderId(expected.id)||fields.trade_no!==orderId(expected.tradeNo)||centsFromMoney(fields.money)!==expected.cents)fail('ORDER_MISMATCH');
}
export function createPaymentClient({pid,merchantPrivateKey,platformPublicKey,callbackUrl,enabled=false,fetcher=fetch,now=Date.now}={}){
 const merchant=textField(pid,128);if(!/^[A-Za-z0-9_-]+$/.test(merchant))fail('INVALID_PID');
 const callback=notifyUrl(callbackUrl);
 // Validate local key material at configuration time; never return or log keys.
 try{rsaKey(merchantPrivateKey,'private')}catch{fail('MERCHANT_KEY_INVALID')}
 try{rsaKey(platformPublicKey,'public')}catch{fail('PLATFORM_KEY_INVALID')}
 async function call(path,fields){
  if(!enabled)fail('PAYMENT_DISABLED');
  const payload={...fields,pid:merchant,timestamp:String(Math.floor(now()/1000)),sign_type:'RSA'};
  try{payload.sign=signFields(payload,merchantPrivateKey)}catch{fail('PAYMENT_SIGN_FAILED')}
  // Form encoding is a provisional transport choice; verify with provider before enabling.
  let r;try{r=await fetcher(origin+path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(payload).toString(),redirect:'error',signal:AbortSignal.timeout(10000)})}catch{fail('PAYMENT_NETWORK_FAILED')}
  if(!r.ok)fail('PAYMENT_HTTP_ERROR');
  let d;try{d=await r.json()}catch{fail('PAYMENT_RESPONSE_FORMAT')}
  if(!verifyFields(d,platformPublicKey)||!fresh(d,now))fail('INVALID_RESPONSE_SIGNATURE');
  if(d.code!==0&&d.code!=='0')fail('PAYMENT_REJECTED');
  return d;
 }
 async function merchantCheck(){
  const d=await call('/api/merchant/info',{});
  if(d.pid!==merchant)fail('MERCHANT_MISMATCH');
  return {signed:true,merchantMatched:true};
 }
 async function createOrder({id,cents,name}){
  const d=await call('/api/pay/create',{type:'alipay',out_trade_no:orderId(id),name:textField(name,256),money:amount(cents),notify_url:callback,method:'jump',device:'mobile'});
  if(d.pay_type!=='alipay')fail('INVALID_PAYMENT_TYPE');
  if(d.out_trade_no!==undefined&&d.out_trade_no!==id)fail('ORDER_MISMATCH');
  const tradeNo=orderId(d.trade_no);
  // pay_info is explicitly excluded from the RSA signature; restrict links to the provider's HTTPS cashier.
  let url;try{url=new URL(d.pay_info?.jump)}catch{fail('INVALID_CASHIER_URL')}
  if(url.origin!==origin||url.username||url.password||url.hash||url.pathname!=='/cashier/'+encodeURIComponent(tradeNo)||url.search)fail('INVALID_CASHIER_URL');
  return {id,tradeNo,cents,payUrl:url.href};
 }
 async function lookupOrder(expected){
  const d=await call('/api/pay/query',{out_trade_no:orderId(expected.id),...(expected.tradeNo?{trade_no:orderId(expected.tradeNo)}:{})});
  const tradeNo=orderId(d.trade_no);
  matchOrder(d,{...expected,tradeNo:expected.tradeNo||tradeNo},merchant);
  if(!['0','1'].includes(String(d.status)))fail('INVALID_PAYMENT_STATUS');
  return {id:expected.id,tradeNo,cents:expected.cents,status:String(d.status)};
 }
 async function queryPaid(expected){
  if(!expected.tradeNo)fail('INVALID_ORDER_ID');
  return (await lookupOrder(expected)).status==='1';
 }
 async function verifyPaidNotification(query,expected){
  if(!enabled)fail('PAYMENT_DISABLED');
  const d=parseNotification(query);
  if(!verifyFields(d,platformPublicKey)||!fresh(d,now))fail('INVALID_NOTIFICATION_SIGNATURE');
  if(d.trade_status!=='TRADE_SUCCESS')fail('NOT_PAID');
  matchOrder(d,expected,merchant);
  if(!await queryPaid(expected))fail('PAYMENT_NOT_CONFIRMED');
  // This is proof only. Caller MUST atomically apply proof once using unique order/trade IDs.
  return {id:expected.id,tradeNo:expected.tradeNo,cents:expected.cents,provider:'mengbai-rsa-v2'};
 }
 return Object.freeze({createOrder,queryPaid,verifyPaidNotification,lookupOrder,merchantCheck});
}
