import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webRoute} from './src/web-shop.mjs';
const html=readFileSync(new URL('./src/shop-pickup.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const now=1797263014000;
const token='a'.repeat(64)+'.'+now+'.'+'b'.repeat(64);
const id='12345678-1234-1234-1234-123456789012';
const origin='https://store.example.invalid';

test('dedicated pickup route has no checkout, referrer, caching, or external assets',async()=>{
 const r=await webRoute(new Request(origin+'/shop/pickup'),{},{pickupHtml:html});
 assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');
 assert.equal(r.headers.get('Referrer-Policy'),'no-referrer');
 assert.match(r.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
 assert.match(await r.text(),/type="password"/);
 assert.doesNotMatch(html,/src=["']https?:|<script[^>]+src=|<\s*iframe/i);
 assert.doesNotMatch(script,/api\('checkout'|localStorage|location\.(?:hash|search)/);
});

function launch({orders=[],saved,claimResponse={requestId:id,card:'MOCK-CARD-123'},clipboardError=false}={}){
 class Element {
  textContent=''; children=[]; value=''; selected=false; hidden=false;
  append(...x){this.children.push(...x)}
  replaceChildren(...x){this.children=x}
  get childElementCount(){return this.children.length}
  focus(){}
  select(){this.selected=true}
 }
 const elements=new Map(),get=k=>{if(!elements.has(k))elements.set(k,new Element());return elements.get(k)};
 get('cardPanel').hidden=true;
 const events={},clipboard=[],calls=[];
 runInNewContext(script,{
  document:{getElementById:get,createElement:()=>new Element()},
  navigator:{clipboard:{async writeText(t){if(clipboardError)throw Error('disabled');clipboard.push(t)}}},
  sessionStorage:{getItem:()=>saved,setItem:(_,t)=>{saved=t},removeItem:()=>{saved=null}},
  addEventListener:(ev,fn)=>{events[ev]=fn},
  fetch:async(path,init)=>{
   assert.ok(['/shop/api/status','/shop/api/claim','/shop/api/delivered'].includes(path));
   assert.equal(init.headers.Authorization,'Bearer '+token);
   assert.equal(init.method,'POST');assert.equal(init.cache,'no-store');
   const data=JSON.parse(init.body);calls.push({path,data});
   const answer=path.endsWith('/status')?{items:orders}:path.endsWith('/claim')?claimResponse:{status:'delivered'};
   return {ok:true,json:async()=>({ok:true,...answer})};
  }
 });
 return {get,events,clipboard,calls,saved:()=>saved,lookup:()=>get('lookupForm').onsubmit({preventDefault(){}})};
}
const item=(state,method='wechat')=>({id,method,order_status:state,sku:'qq-level-month',cents:500});
test('paid WeChat order -> claim, copy, clear, while unpaid does not expose a claim button',async()=>{
 const app=launch({orders:[item('pending'),item('paid')]});
 const {get}=app;
 get('pickup').value='bad';await app.lookup();assert.equal(app.calls.length,0);
 get('pickup').value=token;await app.lookup();assert.equal(app.calls.length,1);assert.equal(app.saved(),token);
 const [pending,paid]=get('orders').children;
 assert.equal(pending.children.length,1);assert.match(pending.children[0].textContent,/待付款/);
 assert.match(paid.children[0].textContent,/微信.*已到账/);
 await paid.children[1].onclick();assert.equal(get('cardPanel').hidden,false);assert.equal(get('secret').value,'MOCK-CARD-123');
 assert.deepEqual(app.calls.map(x=>x.path),['/shop/api/status','/shop/api/claim','/shop/api/delivered']);
 await get('copyCard').onclick();assert.deepEqual(app.clipboard,['MOCK-CARD-123']);
 get('clear').onclick();assert.equal(app.saved(),null);assert.equal(get('secret').value,'');assert.equal(get('cardPanel').hidden,true);
 assert.equal(get('orders').childElementCount,0);
});
test('editing the recovery ID hides the previous card and refuses mismatched card responses',async()=>{
 const app=launch({orders:[item('delivered','alipay')],saved:token,claimResponse:{requestId:'other',card:'should-not-display'}});
 assert.equal(app.get('pickup').value,token);
 assert.equal(app.calls.length,0);
 await app.lookup();
 await app.get('orders').children[0].children[1].onclick();
 assert.equal(app.get('cardPanel').hidden,true);
 assert.equal(app.calls.length,2);
 app.get('pickup').oninput();assert.equal(app.get('orders').childElementCount,0);
});
test('clipboard denied leaves the card selectable and browser navigation clears it',async()=>{
 const app=launch({orders:[item('paid')],saved:token,clipboardError:true});await app.lookup();
 await app.get('orders').children[0].children[1].onclick();await app.get('copyCard').onclick();
 assert.equal(app.get('secret').selected,true);assert.match(app.get('message').textContent,/手动复制/);
 app.events.pagehide();assert.equal(app.get('cardPanel').hidden,true);assert.equal(app.get('secret').value,'');
});
