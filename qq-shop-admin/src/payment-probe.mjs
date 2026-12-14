// Isolated one-shot checkout probe. Never creates shop orders or exposes a payment link.
import {randomUUID} from 'node:crypto';
const slot='production-checkout-probe-v1',cents=500;
const fail=code=>{throw Error(code)};
const errorCode=e=>typeof e?.message==='string'&&/^[A-Z_]{1,60}$/.test(e.message)?e.message:'PROBE_FAILED';
const view=o=>o?{id:o.id,cents,state:o.state,linkVerified:!!o.linkVerified,queryVerified:!!o.queryVerified,created:o.created,...(o.error?{error:o.error}:{})}:null;
export async function probeStatus(storage){return view(await storage.get(slot))}
function match(x,o){if(x.id!==o.id||x.cents!==cents||typeof x.tradeNo!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(x.tradeNo)||(o.tradeNo&&o.tradeNo!==x.tradeNo))fail('ORDER_MISMATCH')}
export async function probeCreate(storage,client,input,{paused=false,pilotVerified=async()=>false}={}){
 if(input?.checked!==true||input.cents!==cents)fail('INVALID_INPUT');
 if(!paused||!await pilotVerified())fail('PROBE_NOT_ALLOWED');
 const old=await storage.get(slot);if(old)return view(old);
 const o={id:randomUUID(),cents,state:'creating',created:Date.now()};
 await storage.put(slot,o);
 try{
 const x=await client.createOrder({id:o.id,cents,name:'月卡'});match(x,o);
 const u=new URL(x.payUrl);
 if(u.origin!=='https://pay.336sc.cn'||u.username||u.password||u.hash||u.search||u.pathname!=='/cashier/'+x.tradeNo)fail('INVALID_CASHIER_URL');
 Object.assign(o,{tradeNo:x.tradeNo,state:'pending',linkVerified:true});
 }catch(e){Object.assign(o,{state:'review',error:errorCode(e)})}
 await storage.put(slot,o);return view(o);
}
export async function probeQuery(storage,client,input){
 const o=await storage.get(slot);if(!o||input?.id!==o.id)fail('ORDER_NOT_FOUND');
 try{
 const x=await client.lookupOrder({id:o.id,cents,tradeNo:o.tradeNo||undefined});match(x,o);
 if(!['0','1'].includes(String(x.status)))fail('INVALID_PAYMENT_STATUS');
 if(o.state==='paid'&&String(x.status)!=='1')fail('ORDER_MISMATCH');
 Object.assign(o,{tradeNo:x.tradeNo,queryVerified:true,state:String(x.status)==='1'?'paid':o.linkVerified?'pending':'review'});delete o.error;
 }catch(e){o.error=errorCode(e)}
 await storage.put(slot,o);return view(o);
}
export async function probeNotify(storage,client,query){
 const o=await storage.get(slot),p=new URLSearchParams(query);
 if(!o||p.get('out_trade_no')!==o.id)fail('ORDER_NOT_FOUND');
 const x=await client.verifyPaidNotification(query,{id:o.id,cents,tradeNo:o.tradeNo||p.get('trade_no')});match(x,o);
 if(x.provider!=='mengbai-rsa-v2')fail('INVALID_PROOF');
 Object.assign(o,{tradeNo:x.tradeNo,state:'paid',queryVerified:true});delete o.error;
 await storage.put(slot,o);return view(o);
}
