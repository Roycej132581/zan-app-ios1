// Isolated one-shot checkout probe per catalog product and price. No stock or customer orders.
import {randomUUID} from 'node:crypto';
const legacySlot='production-checkout-probe-v1',month={id:'qq-level-month',name:'月卡',cents:500};
const fail=code=>{throw Error(code)};
const errorCode=e=>typeof e?.message==='string'&&/^[A-Z_]{1,60}$/.test(e.message)?e.message:'PROBE_FAILED';
const view=o=>o?{id:o.id,sku:o.sku||month.id,cents:o.cents,state:o.state,linkVerified:!!o.linkVerified,queryVerified:!!o.queryVerified,created:o.created,...(o.error?{error:o.error}:{})}:null;
const products=catalog=>catalog?.variants||[month];
function keyFor(p){return p.id===month.id&&p.cents===month.cents&&p.name===month.name?legacySlot:'production-checkout-probe-v2:'+p.id+':'+p.cents+':'+encodeURIComponent(p.name)}
function productFor(catalog,input){const p=products(catalog).find(x=>x.id===(input?.sku||month.id));if(!p||input.cents!==p.cents)fail('PRICE_CHANGED');return p}
export async function probeStatus(storage){return view(await storage.get(legacySlot))}
export async function probeList(storage,catalog){return Promise.all(products(catalog).map(async p=>({sku:p.id,name:p.name,cents:p.cents,probe:view(await storage.get(keyFor(p)))})))}
async function find(storage,catalog,id){
 // Retain routing for previous catalog prices and removed products using immutable ID index.
 const indexed=await storage.get('production-probe-id:'+id);
 if(indexed){const o=await storage.get(indexed);if(o?.id===id)return {slot:indexed,o};}
 for(const slot of new Set([legacySlot,...products(catalog).map(keyFor)])){const o=await storage.get(slot);if(o?.id===id)return {slot,o};}
 return null;
}
export async function probeOwns(storage,catalog,id){return !!(id&&await find(storage,catalog,id))}
function match(x,o){if(x.id!==o.id||x.cents!==o.cents||typeof x.tradeNo!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(x.tradeNo)||(o.tradeNo&&o.tradeNo!==x.tradeNo))fail('ORDER_MISMATCH')}
export async function probeCreate(storage,client,input,{paused=false,pilotVerified=async()=>false,catalog}={}){
 if(input?.checked!==true)fail('INVALID_INPUT');
 const p=productFor(catalog,input);
 if(!paused||!await pilotVerified())fail('PROBE_NOT_ALLOWED');
 const slot=keyFor(p),old=await storage.get(slot);if(old)return view(old);
 const o={id:randomUUID(),sku:p.id,cents:p.cents,state:'creating',created:Date.now()};
 await storage.put(slot,o);await storage.put('production-probe-id:'+o.id,slot);
 try{
 const x=await client.createOrder({id:o.id,cents:o.cents,name:p.name});match(x,o);
 const u=new URL(x.payUrl);
 if(u.origin!=='https://pay.336sc.cn'||u.username||u.password||u.hash||u.search||u.pathname!=='/cashier/'+x.tradeNo)fail('INVALID_CASHIER_URL');
 Object.assign(o,{tradeNo:x.tradeNo,state:'pending',linkVerified:true});
 }catch(e){Object.assign(o,{state:'review',error:errorCode(e)})}
 await storage.put(slot,o);return view(o);
}
export async function probeQuery(storage,client,input,catalog){
 const found=await find(storage,catalog,input?.id);if(!found)fail('ORDER_NOT_FOUND');
 const {slot,o}=found;
 try{
 const x=await client.lookupOrder({id:o.id,cents:o.cents,tradeNo:o.tradeNo||undefined});match(x,o);
 if(!['0','1'].includes(String(x.status)))fail('INVALID_PAYMENT_STATUS');
 if(o.state==='paid'&&String(x.status)!=='1')fail('ORDER_MISMATCH');
 Object.assign(o,{tradeNo:x.tradeNo,queryVerified:true,state:String(x.status)==='1'?'paid':o.linkVerified?'pending':'review'});delete o.error;
 }catch(e){o.error=errorCode(e)}
 await storage.put(slot,o);return view(o);
}
export async function probeNotify(storage,client,query,catalog){
 const p=new URLSearchParams(query),found=await find(storage,catalog,p.get('out_trade_no'));
 if(!found)fail('ORDER_NOT_FOUND');
 const {slot,o}=found;
 const x=await client.verifyPaidNotification(query,{id:o.id,cents:o.cents,tradeNo:o.tradeNo||p.get('trade_no')});match(x,o);
 if(x.provider!=='mengbai-rsa-v2')fail('INVALID_PROOF');
 Object.assign(o,{tradeNo:x.tradeNo,state:'paid',queryVerified:true});delete o.error;
 await storage.put(slot,o);return view(o);
}

 // Current catalog must match signed, successfully queried probe evidence for every exact SKU and price.
 export async function catalogReleaseEvidence(storage,catalog){
  const rows=await probeList(storage,catalog);
  const verified=rows.filter(r=>r.probe?.sku===r.sku&&r.probe.cents===r.cents&&r.probe.linkVerified===true&&r.probe.queryVerified===true&&!r.probe.error&&['pending','paid'].includes(r.probe.state)).length;
  return {total:rows.length,verified,ready:rows.length>0&&verified===rows.length};
 }
