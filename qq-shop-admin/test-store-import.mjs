import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
registerHooks({
 resolve(s,c,next){if(s==='cloudflare:workers')return {shortCircuit:true,url:'data:text/javascript,export class DurableObject {}'};return next(s,c)},
 load(url,c,next){if(/\.(html|json)$/.test(url)){
 const t=readFileSync(new URL(url),'utf8');
 return {shortCircuit:true,format:'module',source:'export default '+(url.endsWith('html')?JSON.stringify(t):t)}
 }return next(url,c)}
});
test('original inventory import, duplicate detection, store visibility and domain isolation',async()=>{
 const {default:worker,Inventory}=await import('./src/index.mjs');
 const raw=new DatabaseSync(':memory:');
 try{
 const sql={exec(q,...v){const s=raw.prepare(q);const rows=s.all(...v);return {one:()=>rows[0],toArray:()=>rows}}};
 const slots=new Map();const storage={sql,get:async k=>slots.get(k),transactionSync(fn){raw.exec('BEGIN');try{const x=fn();raw.exec('COMMIT');return x}catch(e){raw.exec('ROLLBACK');throw e}}};
 const env={SHOP_WEB_ENABLED:'true',SHOP_CARD_KEY:randomBytes(32).toString('hex')};
 const inventory=new Inventory({storage},env);
 env.INVENTORY={idFromName:n=>n,get:n=>{assert.equal(n,'shop-1906469503');return inventory}};
 const get=p=>worker.fetch(new Request('https://qq.qqniu.cn'+p),env);
 const list=async()=>(await (await get('/items')).json()).items;
 const start=await list();assert.equal(start.length,4);assert.ok(start.every(x=>!x.available));
 const r=await inventory.fetch(new Request('https://internal/import',{method:'POST',body:JSON.stringify({sku:start[0].id,cards:['DEMO-ONLY','DEMO-ONLY']})}));
 const result=await r.json();assert.equal(result.added,1);assert.equal(result.duplicates,1);
 const now=await list();assert.equal(now[0].available,true);assert.ok(now.slice(1).every(x=>!x.available));assert.ok(!JSON.stringify(now).includes('DEMO-ONLY'));
 assert.equal((await get('/api/orders')).status,403);
 env.SHOP_ADMIN_TOKEN='test-'.repeat(10);
 const adminApi=(data,auth=true)=>worker.fetch(new Request('https://niuniu-qq-shop-admin.roycej132.workers.dev/api/products',{method:'POST',headers:auth?{Authorization:'Bearer '+env.SHOP_ADMIN_TOKEN}:{},body:JSON.stringify(data),duplex:'half'}),env);
 const item={id:start[0].id,name:start[0].name,cents:start[0].cents,description:'示例简介',revision:0,image:'/9j/2Q=='};
 assert.equal((await adminApi(item,false)).status,401);
 assert.equal((await adminApi({...item,image:'bad'})).status,400);
 assert.equal((await (await adminApi(item)).json()).pending,false);
 assert.equal((await get('/photo/'+item.id)).headers.get('content-type'),'image/jpeg');
 assert.equal((await list())[0].description,item.description);
 assert.equal((await adminApi(item)).status,400);
 const draft={...item,revision:1,cents:999};assert.equal((await (await adminApi(draft)).json()).pending,true);
 assert.equal((await list())[0].cents,500);
 slots.set('production-checkout-probe-v2:'+item.id+':999:'+encodeURIComponent(item.name),{id:'probe',sku:item.id,cents:999,linkVerified:true,queryVerified:true,state:'pending'});
 assert.equal((await (await adminApi({...draft,revision:2})).json()).pending,false);
 assert.equal((await list())[0].cents,999);
 const created=await (await adminApi({...item,id:'',name:'新商品'})).json();
 assert.ok(created.id);assert.ok(created.pending);assert.equal((await list()).length,4);
 const html=await (await get('/')).text();assert.ok(html.includes('牛哞哞商城'));new vm.Script(html.split('<script>')[1].split('</script>')[0]);
 const admin=await worker.fetch(new Request('https://niuniu-qq-shop-admin.roycej132.workers.dev/'),env);
 const old=await admin.text();assert.ok(old.includes('低库存'));new vm.Script(old.split('<script>')[1].split('</script>')[0]);
 }finally{raw.close()}
});
