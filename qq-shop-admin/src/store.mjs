import {PAYMENT_WINDOW_MS} from './payment-recovery.mjs';
import {createHmac} from 'node:crypto';
export const origin='https://qq.qqniu.cn';
const actions=new Set(['checkout','status','cancel','claim','delivered']);
const errors=new Set(['NO_STOCK','PRICE_CHANGED','PAYMENT_PAUSED','PAYMENT_DISABLED','NOT_PAID','INVALID_STATUS','EXISTING_REQUEST','DELIVERY_DISABLED','ORDER_NOT_FOUND']);
export async function store(req,env,page,headers,alias=false){
 const url=new URL(req.url);
 const reply=(data,status=200)=>Response.json(data,{headers,status});
 const fail=(error='INVALID_INPUT',status=400)=>reply({error},status);
 const allowed=alias?'https://niuniu-qq-shop-admin.roycej132.workers.dev':origin;
 if(alias)url.pathname=url.pathname.slice(5);
 if(url.origin!==allowed||env.SHOP_WEB_ENABLED!=='true'||url.search)return fail('CLOSED',404);
 if(req.method==='GET'&&url.pathname==='/')return new Response(page,{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
 try{
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));
 if(req.method==='GET'&&/^\/photo\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname))return stub.fetch(new Request('https://internal'+url.pathname));
 if(req.method==='GET'&&url.pathname==='/items'){
  const r=await stub.fetch(new Request('https://internal/availability'));
  const d=await r.json();
  if(!r.ok||!d.ok)throw Error();
  return reply({items:d.items.map(({id,name,cents,available,description,hasImage})=>({id,name,cents,available,description,hasImage}))});
 }
 const action=url.pathname.slice(1);
 if(!actions.has(action)||req.method!=='POST'||req.headers.get('Origin')!==allowed||req.headers.get('Content-Type')!=='application/json')return fail('DENIED',403);
 const len=Number(req.headers.get('Content-Length'));
 if(!Number.isInteger(len)||len<1||len>1024)return fail();
 const d=await req.json();
 if(typeof d.code!=='string'||!/^[a-f0-9]{48}$/.test(d.code))return fail();
 if(!/^[a-f0-9]{64}$/.test(env.SHOP_CARD_KEY||''))throw Error();
 const data={openid:'web_'+createHmac('sha256',Buffer.from(env.SHOP_CARD_KEY,'hex')).update('store-v1:'+d.code).digest('hex')};
 if(action==='checkout'){
  if(env.SHOP_WEB_CHECKOUT!=='true'||env.SHOP_QQ_DELIVERY_ENABLED!=='true'||env.SHOP_PAYMENT_VERIFIED!=='true')return fail('PAYMENT_PAUSED',503);
  if(typeof d.sku!=='string'||!Number.isSafeInteger(d.cents))return fail();
  const ip=req.headers.get('CF-Connecting-IP');
  if(!ip||!env.SHOP_WEB_LIMIT)return fail('PAYMENT_PAUSED',503);
  if(!(await env.SHOP_WEB_LIMIT.limit({key:ip})).success)return fail('LIMIT',429);
  data.sku=d.sku;data.cents=d.cents;
 }else if(action!=='status'){
  if(typeof d.id!=='string'||!/^[-a-f0-9]{36}$/.test(d.id))return fail();
  data.id=d.id;
 }
 const r=await stub.fetch(new Request('https://internal/buyer-'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}));
 const x=await r.json();
 if(!r.ok||!x.ok)return fail(errors.has(x.error)?x.error:'RECHECK');
 if(action==='status')return reply({serverNow:Date.now(),windowMs:PAYMENT_WINDOW_MS,items:x.items.map(({id,sku,cents,created,order_status,cancel_requested})=>({id,sku,cents,created,state:order_status,cancelling:!!cancel_requested}))});
 if(action==='checkout'){
  if(x.state!=='pending'||x.cents!==data.cents||!/^https:\/\/pay\.336sc\.cn\/cashier\/[A-Za-z0-9_-]{1,64}$/.test(x.payUrl))return fail('RECHECK');
  return reply({id:x.requestId,payUrl:x.payUrl});
 }
 if(x.requestId!==data.id)throw Error();
 if(action==='claim')return reply({card:x.card});
 return reply({state:x.state||x.status});
 }catch{return fail('RECHECK',503)}
}
