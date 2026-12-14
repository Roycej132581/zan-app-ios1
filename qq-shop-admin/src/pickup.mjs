import {createHmac, timingSafeEqual} from 'node:crypto';
import {getCard, markSent} from './orders.mjs';

const span=7*86400;
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sign=(data,key)=>createHmac('sha256',key).update('niuniu-private-pickup-v1:'+data).digest('base64url');
const unavailable=()=>{throw Error('PICKUP_UNAVAILABLE');};
function eligible(sql,id){
 const row=sql.exec('SELECT method,status FROM shop_orders WHERE id=?',id).toArray()[0];
 if(row?.method!=='alipay'||!['paid','delivered'].includes(row.status))unavailable();
}
export function issuePickup(sql,id,key,now=Date.now()){
 if(typeof id!=='string'||!idPattern.test(id))unavailable();
 eligible(sql,id);
 const expires=Math.floor(now/1000)+span;
 const payload=id+'.'+expires;
 return {code:payload+'.'+sign(payload,key),expires:expires*1000};
}
export function redeemPickup(sql,code,key,now=Date.now()){
 if(typeof code!=='string'||code.length>100)unavailable();
 const [id,expires,sig,...left]=code.split('.');
 const seconds=Math.floor(now/1000);
 if(left.length||!idPattern.test(id)||!/^\d{10}$/.test(expires||'')||! /^[A-Za-z0-9_-]{43}$/.test(sig||'')||+expires<=seconds||+expires>seconds+span)unavailable();
 if(!timingSafeEqual(Buffer.from(sig),Buffer.from(sign(id+'.'+expires,key))))unavailable();
 eligible(sql,id);
 const {card}=getCard(sql,{id},key);
 markSent(sql,{id,checked:true});
 return {card};
}
export async function pickupPayload(req){
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type')||''))throw Error('INVALID_INPUT');
 const reader=req.body?.getReader();
 if(!reader)throw Error('INVALID_INPUT');
 try{
  let length=0;
  const chunks=[];
  for(;;){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>512){await reader.cancel();throw Error('INVALID_INPUT');}chunks.push(value);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 } finally {reader.releaseLock();}
}
export async function pickupRoute(req,env,{html,headers,out}){
 const url=new URL(req.url);
 if(url.pathname==='/shop/pickup'&&req.method==='GET')return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','X-Robots-Tag':'noindex, nofollow'}});
 if(url.pathname!=='/shop/api/pickup'||req.method!=='POST')return out({error:'NOT_FOUND'},404);
 const origin=req.headers.get('Origin');
 if(origin&&origin!==url.origin)return out({error:'INVALID_INPUT'},400);
 let data;
 try{data=await pickupPayload(req);}catch{return out({error:'INVALID_INPUT'},400);}
 if(typeof data?.code!=='string'||data.code.length>100)return out({error:'INVALID_INPUT'},400);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));
 return stub.fetch(new Request('https://internal/pickup-redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:data.code})}));
}
