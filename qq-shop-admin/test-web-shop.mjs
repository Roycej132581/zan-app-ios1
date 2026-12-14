import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {issueInvite,verifyInvite,webRoute} from './src/web-shop.mjs';
const now=1766000000000, env={SHOP_WEB_INVITE_KEY:'a'.repeat(64),SHOP_WEB_CHECKOUT_ENABLED:'true',SHOP_PAYMENT_ENABLED:'true',SHOP_PAYMENT_VERIFIED:'true',SHOP_QQ_DELIVERY_ENABLED:'true',SHOP_ADMIN_TOKEN:'b'.repeat(64)};
const origin='https://shop.example',token=issueInvite(env,now),id='12345678-1234-1234-1234-123456789abc';
const calls=[],stub={async fetch(r){if(typeof r==='string')return Response.json({ok:true,items:[{id:'qq-level-month',name:'月卡',cents:500,available:true,card:'secret'}]});calls.push({path:new URL(r.url).pathname,data:await r.json()});return Response.json({ok:true,items:[]})}};
function req(path,data={},auth=token,site=origin){return new Request(origin+path,{method:'POST',headers:{Origin:site,Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(data)})}
function route(r,e=env,opts={}){return webRoute(r,e,{stub,now,html:'test',...opts})}
test('signed invite validity and distinct identities',()=>{assert.notEqual(token,issueInvite(env,now));assert.ok(verifyInvite(token,env,now).canBuy);assert.equal(verifyInvite(token,env,now+16*60000).canBuy,false);assert.equal(verifyInvite(token,env,now+31*86400000),null);assert.equal(verifyInvite(token.slice(0,-1)+(token.endsWith('0')?'1':'0'),env,now),null);assert.throws(()=>issueInvite({...env,SHOP_WEB_CHECKOUT_ENABLED:'false'},now))});
test('public catalog strips private fields',async()=>{const r=await route(new Request(origin+'/shop/api/catalog'));const d=await r.json();assert.equal(d.items[0].card,undefined);assert.equal(r.headers.get('Cache-Control'),'no-store')});
test('unauthenticated invite generation denied',async()=>{assert.equal((await route(req('/api/web-invite'))).status,401);assert.equal((await route(req('/api/web-invite'),env,{adminAuthorized:true})).status,200)});
test('cross-origin and forged token refused before forwarding',async()=>{const n=calls.length;assert.equal((await route(req('/shop/api/status',{},token,'https://evil.example'))).status,403);assert.equal((await route(req('/shop/api/status',{},'bad'))).status,401);assert.equal(calls.length,n)});
test('buyer identity is derived from invite and never client input',async()=>{await route(req('/shop/api/claim',{id,openid:'victim',card:'injected'}));assert.deepEqual(calls.at(-1),{path:'/buyer-claim',data:{openid:verifyInvite(token,env,now).openid,id}})});
test('disabled checkout does not block existing order recovery',async()=>{const e={...env,SHOP_WEB_CHECKOUT_ENABLED:'false'};assert.equal((await route(req('/shop/api/checkout',{sku:'qq-level-month',cents:500}),e)).status,403);assert.equal((await route(req('/shop/api/status'),e)).status,200)});
test('invalid price or claim identifier rejected',async()=>{assert.equal((await route(req('/shop/api/checkout',{sku:'qq-level-month',cents:0}))).status,400);assert.equal((await route(req('/shop/api/claim',{id:'bad'}))).status,400)});
test('storefront script parses',()=>{const html=readFileSync(new URL('./src/storefront.html',import.meta.url),'utf8');new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);assert.match(html,/rel='noopener noreferrer'/)});

const publicEnv={...env,SHOP_WEB_PUBLIC_ENABLED:'true',SHOP_TURNSTILE_SITE_KEY:'mock_site_key',SHOP_TURNSTILE_SECRET:'mock-secret'};
test('public start is disabled by default and requires genuine server-side verification',async()=>{
 assert.equal((await route(req('/shop/api/start',{challenge:'mock'}))).status,503);
 const good=async(url,opts)=>{assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');assert.equal(JSON.parse(opts.body).secret,'mock-secret');return Response.json({success:true,hostname:'shop.example',action:'shop_start'})};
 const a=await route(req('/shop/api/start',{challenge:'mock'}),publicEnv,{fetcher:good});
 assert.equal(a.status,200);const v=await a.json();assert.ok(verifyInvite(v.token,publicEnv,now).canBuy);
 const b=await (await route(req('/shop/api/start',{challenge:'mock'}),publicEnv,{fetcher:good})).json();
 assert.equal(verifyInvite(v.token,publicEnv,now).openid,verifyInvite(b.token,publicEnv,now).openid);
 for(const response of [{success:false},{success:true,hostname:'evil.example',action:'shop_start'},{success:true,hostname:'shop.example',action:'wrong'}]){
 const denied=await route(req('/shop/api/start',{challenge:'mock'}),publicEnv,{fetcher:async()=>Response.json(response)});assert.equal(denied.status,400);}
 assert.equal((await route(req('/shop/api/start',{challenge:'mock'},token,'https://evil.example'),publicEnv,{fetcher:good})).status,403);
});
test('public start page exposes only site key and keeps challenge CSP separate',async()=>{
 const r=await route(new Request(origin+'/shop/start'),publicEnv,{startHtml:'site=TURNSTILE_SITE_KEY',headers:{'Content-Security-Policy':"default-src 'none'"}});
 assert.equal(await r.text(),'site=mock_site_key');assert.match(r.headers.get('Content-Security-Policy'),/challenges.cloudflare.com/);
 const shop=await route(new Request(origin+'/shop'),publicEnv,{headers:{'Content-Security-Policy':"default-src 'none'"}});
 assert.equal(shop.headers.get('Content-Security-Policy'),"default-src 'none'");
});
test('pickup page has private input and copy controls',()=>{
 const html=readFileSync(new URL('./src/storefront.html',import.meta.url),'utf8');assert.match(html,/id="pickup" type="password"/);assert.match(html,/id="lookup"/);assert.match(html,/id="copyId"/);
 const start=readFileSync(new URL('./src/shop-start.html',import.meta.url),'utf8');new vm.Script(start.match(/<script>([\s\S]*?)<\/script>/)[1]);
});

test('receipt route requires the private buyer session and validates bill number',async()=>{
 const receipt='2026121422000000000000000001',n=calls.length;
 assert.equal((await route(req('/shop/api/receipt-claim',{receipt},'bad'))).status,401);
 assert.equal((await route(req('/shop/api/receipt-claim',{receipt:'not-a-receipt'}))).status,400);
 assert.equal(calls.length,n);
 await route(req('/shop/api/receipt-claim',{receipt,openid:'victim'}));
 assert.deepEqual(calls.at(-1),{path:'/buyer-receipt-claim',data:{openid:verifyInvite(token,env,now).openid,receipt}});
});

test('standalone group-linked pickup uses receipt and original browser session, and clears card on page exit',async()=>{
 const html=readFileSync(new URL('./src/shop-pickup.html',import.meta.url),'utf8');
 const page=await route(new Request(origin+'/shop/pickup'),env,{pickupHtml:html});
 assert.equal(page.status,200);
 assert.equal(page.headers.get('Cache-Control'),'no-store');
 assert.match(page.headers.get('X-Robots-Tag'),/noindex/);
 const elements={},events={};
 const history=[];
 const elem=id=>elements[id]??={value:'',hidden:true,focus(){},select(){}};
 const bill='20261214123456789012';
 let copied='';
 const fetcher=async(path,opt)=>{
  history.push([path,opt]);
  if(path.endsWith('/catalog'))return Response.json({ok:true,receiptEnabled:true});
  if(path.endsWith('/receipt-claim'))return Response.json({ok:true,requestId:id,card:'DEMO-CARD'});
  return Response.json({ok:true,requestId:id,status:'delivered'});
 };
 vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],{
  document:{getElementById:elem},window:{addEventListener:(type,fn)=>{events[type]=fn;}},
  navigator:{clipboard:{async writeText(x){copied=x;}}},AbortSignal,fetch:fetcher
 });
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(elem('claim').disabled,false);
 elem('receipt').value=bill;
 await elem('receiptForm').onsubmit({preventDefault(){}});
 assert.equal(elem('secret').value,'DEMO-CARD');
 assert.deepEqual(JSON.parse(history[1][1].body),{receipt:bill});
 assert.equal(history[1][1].credentials,'same-origin');
 assert.equal(history[1][1].headers.Authorization,undefined);
 assert.equal(history[2][0],'/shop/api/delivered');
 await elem('copyCard').onclick();
 assert.equal(copied,'DEMO-CARD');
 events.pagehide();
 assert.equal(elem('secret').value,'');
 assert.equal(elem('cardPanel').hidden,true);
});

test('pickup page recovers directly using the private ID when gateway receipts are unavailable',async()=>{
 const html=readFileSync(new URL('./src/shop-pickup.html',import.meta.url),'utf8');
 const elements={},history=[];
 const elem=k=>elements[k]??={value:'',hidden:true,focus(){},select(){}};
 let orderStatus='pending';
 const fetcher=async(path,options)=>{
  history.push([path,options]);
  if(path.endsWith('/catalog'))return Response.json({ok:true,receiptEnabled:false});
  if(path.endsWith('/status'))return Response.json({ok:true,items:[{id,order_status:orderStatus}]});
  if(path.endsWith('/claim'))return Response.json({ok:true,requestId:id,card:'DEMO-CARD'});
  return Response.json({ok:true});
 };
 vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],{
  document:{getElementById:elem},window:{addEventListener(){}},AbortSignal,fetch:fetcher
 });
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(elem('recovery').open,true);
 assert.equal(elem('claim').disabled,true);
 await elem('claimById').onclick();
 assert.equal(history.length,1);
 elem('pickup').value=token;
 await elem('claimById').onclick();
 assert.equal(history.length,2);
 assert.equal(elem('cardPanel').hidden,true);
 orderStatus='paid';
 await elem('claimById').onclick();
 assert.equal(elem('secret').value,'DEMO-CARD');
 assert.equal(elem('pickup').value,'');
 assert.deepEqual(history.slice(2).map(([path,o])=>[path,o.headers.Authorization,JSON.parse(o.body)]),[
  ['/shop/api/status','Bearer '+token,{}],
  ['/shop/api/claim','Bearer '+token,{id}],
  ['/shop/api/delivered','Bearer '+token,{id}]
 ]);
});
