import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {wechatV1Enabled} from './payment-mengbai-v1.mjs';
const keyOK=e=>typeof e.SHOP_WEB_INVITE_KEY==='string'&&/^[a-f0-9]{64}$/.test(e.SHOP_WEB_INVITE_KEY);
const sign=(p,e)=>createHmac('sha256',Buffer.from(e.SHOP_WEB_INVITE_KEY,'hex')).update('web-invite-v1:'+p).digest('hex');
export const enabled=e=>keyOK(e)&&e.SHOP_WEB_CHECKOUT_ENABLED==='true'&&e.SHOP_PAYMENT_ENABLED==='true'&&e.SHOP_PAYMENT_VERIFIED==='true'&&e.SHOP_QQ_DELIVERY_ENABLED==='true';
export function issueInvite(e,now=Date.now()){if(!enabled(e))throw Error('WEB_DISABLED');const p=randomBytes(32).toString('hex')+'.'+now;return p+'.'+sign(p,e)}
export function verifyInvite(t,e,now=Date.now()){if(!keyOK(e)||typeof t!=='string'||! /^[a-f0-9]{64}\.[0-9]{13}\.[a-f0-9]{64}$/.test(t))return null;const [id,ts,sig]=t.split('.');if(!timingSafeEqual(Buffer.from(sig,'hex'),Buffer.from(sign(id+'.'+ts,e),'hex')))return null;const age=now-Number(ts);if(age<0||age>30*86400000)return null;return {openid:'web_'+id,canBuy:age<=15*60000}}
export const publicEnabled=e=>enabled(e)&&e.SHOP_WEB_PUBLIC_ENABLED==='true'&&typeof e.SHOP_TURNSTILE_SITE_KEY==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(e.SHOP_TURNSTILE_SITE_KEY)&&typeof e.SHOP_TURNSTILE_SECRET==='string'&&e.SHOP_TURNSTILE_SECRET.length>0;
export async function publicInvite(challenge,e,hostname,{fetcher=fetch,now=Date.now()}={}){
 if(!publicEnabled(e))throw Error('WEB_DISABLED');
 if(typeof challenge!=='string'||!challenge||challenge.length>2048)throw Error('INVALID_CHALLENGE');
 const r=await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:e.SHOP_TURNSTILE_SECRET,response:challenge}),redirect:'error',signal:AbortSignal.timeout(8000)});
 const d=await r.json();if(!r.ok||d.success!==true||d.hostname!==hostname||d.action!=='shop_start')throw Error('INVALID_CHALLENGE');
 // Stable buyer ID even if the same challenge is concurrently redeemed at different edges.
 const id=createHmac('sha256',Buffer.from(e.SHOP_WEB_INVITE_KEY,'hex')).update('web-public-v1:'+challenge).digest('hex'),p=id+'.'+now;
 return p+'.'+sign(p,e);
}
const receiptCookie='__Secure-niuniu-receipt';
function readReceiptCookie(req){
 const matches=(req.headers.get('Cookie')||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(receiptCookie+'='));
 return matches.length===1?matches[0].slice(receiptCookie.length+1):'';
}
function receiptCookieValue(token,now){
 const age=now-Number(token.split('.')[1]),seconds=Math.floor((30*86400000-age)/1000);
 return receiptCookie+'='+token+'; Path=/shop/api; Max-Age='+Math.max(0,seconds)+'; Secure; HttpOnly; SameSite=Strict';
}
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
export async function webRoute(req,e,{stub,html,headers={},adminAuthorized=false,now=Date.now(),startHtml='',pickupHtml='',fetcher=fetch}){
 const url=new URL(req.url),p=url.pathname,h={...headers,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
 const wechat=wechatV1Enabled(e)&&new URL(e.SHOP_WECHAT_V1_CALLBACK_URL).origin===url.origin;
 const out=(d,status=200)=>Response.json(d,{status,headers:h});
 if(p==='/shop/start'&&req.method==='GET'){
 if(!publicEnabled(e))return new Response('自助购买暂未开放，请联系商家。',{status:503,headers:{...h,'Content-Type':'text/plain; charset=utf-8'}});
 return new Response(startHtml.replace('TURNSTILE_SITE_KEY',e.SHOP_TURNSTILE_SITE_KEY),{headers:{...h,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline' https://challenges.cloudflare.com; style-src 'unsafe-inline'; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
 }
 if(p==='/shop/pickup'&&req.method==='GET')return new Response(pickupHtml,{headers:{...h,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
 if(p==='/shop'&&req.method==='GET')return new Response(html,{headers:{...h,'Content-Type':'text/html; charset=utf-8'}});
 if(p==='/shop/api/catalog'&&req.method==='GET'){try{const r=await stub.fetch('https://internal/availability'),d=await r.json();if(!r.ok||!d.ok||!Array.isArray(d.items))throw Error();return out({ok:true,items:d.items.map(({id,name,cents,available})=>({id,name,cents,available:available===true})),pilot:enabled(e),wechat:enabled(e)&&wechat,public:publicEnabled(e),receiptEnabled:e.SHOP_ALIPAY_RECEIPT_VERIFIED==='true'&&e.SHOP_WEB_CLAIM_ENABLED==='true'&&['api_trade_no','channel_trade_no','alipay_trade_no'].includes(e.SHOP_ALIPAY_RECEIPT_FIELD)})}catch{return out({error:'CATALOG_UNAVAILABLE'},503)}}
 if(req.method!=='POST')return out({error:'NOT_FOUND'},404);
 if(req.headers.get('Origin')!==url.origin)return out({error:'INVALID_ORIGIN'},403);
 if(p==='/shop/api/start'){
 if(!publicEnabled(e))return out({error:'WEB_DISABLED'},503);
 try{if(!/^application\/json(?:;|$)/i.test(req.headers.get('Content-Type')||''))return out({error:'INVALID_INPUT'},400);
 const raw=await req.text();if(raw.length>4096)return out({error:'INVALID_INPUT'},400);const d=JSON.parse(raw);
 const token=await publicInvite(d.challenge,e,url.hostname,{fetcher,now});return out({ok:true,token});
 }catch{return out({error:'INVALID_CHALLENGE'},400)}
 }
 if(p==='/api/web-invite'){if(!adminAuthorized||typeof e.SHOP_ADMIN_TOKEN!=='string'||e.SHOP_ADMIN_TOKEN.length<32)return out({error:'UNAUTHORIZED'},401);if(!enabled(e))return out({error:'WEB_DISABLED'},503);return out({ok:true,link:url.origin+'/shop#invite='+issueInvite(e,now)})}
 const paths={'/shop/api/checkout':'/web-checkout','/shop/api/status':'/buyer-status','/shop/api/cancel':'/buyer-cancel','/shop/api/receipt-claim':'/buyer-receipt-claim','/shop/api/claim':'/buyer-claim','/shop/api/delivered':'/buyer-delivered'};
 if(!Object.hasOwn(paths,p))return out({error:'NOT_FOUND'},404);
 const auth=req.headers.get('Authorization')||'',receiptRoute=p==='/shop/api/receipt-claim'||p==='/shop/api/delivered';
 const token=auth.startsWith('Bearer ')?auth.slice(7):(!auth&&receiptRoute?readReceiptCookie(req):'');
 const i=verifyInvite(token,e,now);
 if(!i)return out({error:'UNAUTHORIZED'},401);
 if(p.endsWith('/checkout')&&(!i.canBuy||!enabled(e)))return out({error:'WEB_DISABLED_OR_EXPIRED'},403);
 try{
 if(!/^application\/json(?:;|$)/i.test(req.headers.get('Content-Type')||'')||Number(req.headers.get('Content-Length')||0)>1024)return out({error:'INVALID_INPUT'},400);
 const raw=await req.text();if(raw.length>1024)return out({error:'INVALID_INPUT'},400);const d=JSON.parse(raw);
 if(!d||typeof d!=='object'||Array.isArray(d))return out({error:'INVALID_INPUT'},400);
 const data={openid:i.openid};
 if(p.endsWith('/checkout')){if(typeof d.sku!=='string'||!/^qq-level-[a-z-]{1,32}$/.test(d.sku)||!Number.isSafeInteger(d.cents)||d.cents<1)return out({error:'INVALID_INPUT'},400);data.sku=d.sku;data.cents=d.cents;
 if(d.method!==undefined){if(d.method!=='alipay'&&d.method!=='wechat')return out({error:'INVALID_INPUT'},400);
 if(d.method==='wechat'&&!wechat)return out({error:'WECHAT_DISABLED'},403);
 data.method=d.method}}
 else if(p.endsWith('/receipt-claim')){if(typeof d.receipt!=='string'||!/^[0-9]{16,64}$/.test(d.receipt))return out({error:'INVALID_INPUT'},400);data.receipt=d.receipt}
 else if(!p.endsWith('/status')){if(!uuid(d.id))return out({error:'INVALID_INPUT'},400);data.id=d.id}
 const r=await stub.fetch(new Request('https://internal'+paths[p],{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})),v=await r.json();
 if(!r.ok)return out({error:typeof v.error==='string'&&/^[A-Z_]{1,60}$/.test(v.error)?v.error:'REQUEST_FAILED'},r.status);
 if(p.endsWith('/checkout')&&v.payUrl){const u=new URL(v.payUrl);if(u.origin!=='https://pay.336sc.cn'||u.username||u.password||u.hash||u.search||!/^\/cashier\/[A-Za-z0-9_-]{1,64}$/.test(u.pathname))return out({error:'INVALID_CASHIER_URL'},502)}
 // Save only an already authenticated order owner in a protected browser cookie.
 if(p==='/shop/api/checkout'&&v.ok&&uuid(v.requestId)&&['pending','review','creating','paid'].includes(v.state)){
  return Response.json(v,{headers:{...h,'Set-Cookie':receiptCookieValue(token,now)}});
 }
 return out(v);
 }catch{return out({error:'REQUEST_FAILED'},400)}
}
