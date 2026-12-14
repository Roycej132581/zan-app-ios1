import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {createCipheriv,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {setup,createOrder,confirmOrder,cancelOrder,inventoryCounts} from './src/orders.mjs';
import {issuePickup,redeemPickup,pickupRoute,pickupPayload} from './src/pickup.mjs';

const html=readFileSync(new URL('./src/shop-pickup.html',import.meta.url),'utf8');
const key=Buffer.alloc(32,19),catalog={variants:[{id:'sample',name:'样品',cents:100}]};
const base='https://shop.example', now=Date.parse('2026-12-14T16:02:00Z');
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer'};
const out=(body,status=200)=>Response.json(body,{headers,status});
function fixture(t){
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 const sql={exec(q,...v){const prepared=db.prepare(q);if(q.startsWith('SELECT')){const rows=prepared.all(...v);return {toArray:()=>rows};}prepared.run(...v);}};
 setup(sql);
 sql.exec('CREATE TABLE cards(id TEXT PRIMARY KEY,sku TEXT,cipher TEXT,created INTEGER,order_id TEXT UNIQUE)');
 for(let i=1;i<=3;i++){
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
  const enc=Buffer.concat([cipher.update('DEMO-CARD-'+i),cipher.final()]);
  sql.exec('INSERT INTO cards VALUES(?,?,?,?,NULL)',String(i),'sample',Buffer.concat([iv,cipher.getAuthTag(),enc]).toString('base64'),i);
 }
 const order=(method='alipay')=>createOrder(sql,catalog,{sku:'sample',method,buyer:'test'});
 const paid=(o,method='alipay')=>confirmOrder(sql,{id:o.id,cents:100,method,receipt:'sample-'+o.id,checked:true});
 return {sql,order,paid};
}
test('only paid Alipay orders get a private code and repeat retrieval returns the same inventory card',t=>{
 const {sql,order,paid}=fixture(t);
 const o=order(), other=order(), wx=order('wechat');
 assert.throws(()=>issuePickup(sql,o.id,key,now),/PICKUP_UNAVAILABLE/);
 paid(o);paid(wx,'wechat');cancelOrder(sql,{id:other.id,checked:true});
 assert.throws(()=>issuePickup(sql,wx.id,key,now),/PICKUP_UNAVAILABLE/);
 assert.throws(()=>issuePickup(sql,other.id,key,now),/PICKUP_UNAVAILABLE/);
 const {code,expires}=issuePickup(sql,o.id,key,now);
 assert.throws(()=>redeemPickup(sql,o.id,key,now),/PICKUP_UNAVAILABLE/);
 assert.throws(()=>redeemPickup(sql,code.replace(o.id,other.id),key,now),/PICKUP_UNAVAILABLE/);
 assert.throws(()=>redeemPickup(sql,code.slice(0,-1)+(code.endsWith('A')?'B':'A'),key,now),/PICKUP_UNAVAILABLE/);
 assert.throws(()=>redeemPickup(sql,code,Buffer.alloc(32,20),now),/PICKUP_UNAVAILABLE/);
 assert.throws(()=>redeemPickup(sql,code,key,expires),/PICKUP_UNAVAILABLE/);
 const before=inventoryCounts(sql,catalog)[0];
 assert.deepEqual(redeemPickup(sql,code,key,now),{card:'DEMO-CARD-1'});
 assert.deepEqual(redeemPickup(sql,code,key,now+1000),{card:'DEMO-CARD-1'});
 const after=inventoryCounts(sql,catalog)[0];
 assert.equal(after.stock,before.stock);
 assert.equal(after.delivered,before.delivered+1);
});
test('mobile page submits private code via POST, clears it from URL, and clears the card when leaving',async t=>{
 const {sql,order,paid}=fixture(t), o=order();
 paid(o);
 const {code}=issuePickup(sql,o.id,key,now);
 let forwarded=0;
 const env={INVENTORY:{idFromName:x=>x,get:()=>({async fetch(req){
  assert.equal(new URL(req.url).pathname,'/pickup-redeem');
  forwarded++;
  const {code}=await pickupPayload(req);
  try{return out({ok:true,...redeemPickup(sql,code,key,now)});}
  catch{return out({error:'PICKUP_UNAVAILABLE'},404);}
 }})}};
 const route=req=>pickupRoute(req,env,{html,headers,out});
 const page=await route(new Request(base+'/shop/pickup'));
 assert.equal(page.status,200);
 assert.equal(page.headers.get('Cache-Control'),'no-store');
 assert.match(await page.text(),/订单提卡/);
 assert.equal((await route(new Request(base+'/shop/api/pickup?code='+code))).status,404);
 for(const req of [
  new Request(base+'/shop/api/pickup',{method:'POST',headers:{Origin:'https://elsewhere.example','Content-Type':'application/json'},body:JSON.stringify({code})}),
  new Request(base+'/shop/api/pickup',{method:'POST',headers:{'Content-Type':'application/json'},body:'x'.repeat(513)}),
 ])assert.equal((await route(req)).status,400);
 assert.equal(forwarded,0);
 const elements={};
 const callbacks={};
 const el=id=>elements[id]??=( {value:'',textContent:'',addEventListener:(e,fn)=>{callbacks[id+'-'+e]=fn;}} );
 const lifecycle={};
 const location={pathname:'/shop/pickup',hash:'#'+code};
 let clipboard='';
 vm.runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1],{
  document:{getElementById:el},location,
  history:{replaceState:(_a,_b,path)=>{assert.equal(path,'/shop/pickup');location.hash='';}},
  window:{addEventListener:(name,fn)=>{lifecycle[name]=fn;}},
  navigator:{clipboard:{async writeText(value){clipboard=value;}}},AbortSignal,
  fetch:(path,init)=>{assert.equal(path,'/shop/api/pickup');assert.equal(init.credentials,'omit');return route(new Request(base+path,init));}
 });
 assert.equal(location.hash,'');
 assert.equal(el('code').value,code);
 await callbacks['form-submit']({preventDefault(){}});
 assert.equal(el('card').value,'DEMO-CARD-1');
 await el('copy').onclick();
 assert.equal(clipboard,'DEMO-CARD-1');
 lifecycle.pagehide();
 assert.equal(el('code').value,'');
 assert.equal(el('card').value,'');
 assert.equal(el('cardPanel').hidden,true);
 assert.equal(forwarded,1);
});
