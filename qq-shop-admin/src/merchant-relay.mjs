// Bounded read-only merchant diagnostic. No order creation or private key export.
import {randomUUID} from 'node:crypto';
import {signFieldsWeb,verifyFieldsWeb} from './payment-mengbai-v2.mjs';
const bad=code=>{throw Error(code)};
export async function relayStart(storage,env,now=Date.now){
 if(!env.SHOP_PAYMENT_PID||!env.SHOP_PAYMENT_PRIVATE_KEY||!env.SHOP_PAYMENT_PLATFORM_KEY)bad('NOT_CONFIGURED');
 const t=now(),old=await storage.get('merchant-relay-v1');
 if(old&&t-old.created<60000)bad('RELAY_RATE_LIMIT');
 const fields={pid:env.SHOP_PAYMENT_PID,timestamp:String(Math.floor(t/1000)),sign_type:'RSA'};
 fields.sign=await signFieldsWeb(fields,env.SHOP_PAYMENT_PRIVATE_KEY);
 const id=randomUUID();
 await storage.put('merchant-relay-v1',{id,created:t,used:false});
 return {id,form:new URLSearchParams(fields).toString()};
}
export async function relayFinish(storage,env,input,now=Date.now){
 const t=now();
 if(typeof input.id!=='string'||!Number.isInteger(input.status)||input.status<100||input.status>599||typeof input.body!=='string'||input.body.length>16384)bad('INVALID_INPUT');
 const old=await storage.get('merchant-relay-v1');
 if(!old||old.id!==input.id||old.used||t-old.created>60000||t<old.created)bad('RELAY_EXPIRED');
 await storage.put('merchant-relay-v1',{...old,used:true});
 if(input.status!==200) return {verified:false,result:'PROVIDER_HTTP_'+input.status};
 let d;try{d=JSON.parse(input.body)}catch{return {verified:false,result:'PROVIDER_NOT_JSON'}}
 if(!d||typeof d!=='object'||Array.isArray(d))return {verified:false,result:'PROVIDER_NOT_JSON'};
 if(!await verifyFieldsWeb(d,env.SHOP_PAYMENT_PLATFORM_KEY))return {verified:false,result:'PROVIDER_SIGNATURE_INVALID'};
 if(!/^\d{10}$/.test(String(d.timestamp??''))||Math.abs(Number(d.timestamp)-Math.floor(t/1000))>300)return {verified:false,result:'PROVIDER_TIMESTAMP_INVALID'};
 if(d.code!==0&&d.code!=='0')return {verified:false,result:'PROVIDER_REJECTED'};
 if(String(d.pid)!==String(env.SHOP_PAYMENT_PID))return {verified:false,result:'PROVIDER_MERCHANT_MISMATCH'};
 return {verified:true,result:'MERCHANT_RSA_VERIFIED'};
}
