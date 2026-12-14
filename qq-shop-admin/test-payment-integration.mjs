import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createCipheriv} from 'node:crypto';
import {setup,getCard,markSent} from './src/orders.mjs';
import {initRequests,status} from './src/requests.mjs';
import {initPayment,paymentService,paymentEnabled,gatewayOrder} from './src/payments.mjs';
const catalog={variants:[{id:'monthly',name:'月卡',cents:500},{id:'yearly',name:'年卡',cents:4500}]};
const input={openid:'buyer-A',sku:'monthly',cents:500};
function fixture({enabled=true,createFailure=false,proofFailure=false}={}){
 const raw=new DatabaseSync(':memory:');
 const db={exec(q,...v){const stmt=raw.prepare(q);if(/^SELECT/i.test(q)){const rows=stmt.all(...v);return {toArray:()=>rows};}stmt.run(...v);return {toArray:()=>[]};}};
 const transaction=fn=>{raw.exec('BEGIN IMMEDIATE');try{const x=fn();raw.exec('COMMIT');return x;}catch(e){raw.exec('ROLLBACK');throw e;}};
 const key=randomBytes(32);
 db.exec('CREATE TABLE cards(id TEXT PRIMARY KEY,sku TEXT,cipher TEXT,created INTEGER,order_id TEXT UNIQUE)');
 for(let i=0;i<2;i++){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([c.update('MOCK-CARD-'+i),c.final()]);db.exec('INSERT INTO cards VALUES(?,?,?,?,NULL)','card-'+i,'monthly',Buffer.concat([iv,c.getAuthTag(),body]).toString('base64'),i);}
 setup(db);initRequests(db);initPayment(db);
 let calls=0,verifications=0;
 const client={async createOrder(x){calls++;if(createFailure)throw Error('NETWORK');const tradeNo='trade-'+calls;return {...x,tradeNo,payUrl:'https://pay.336sc.cn/cashier/'+tradeNo};},async verifyPaidNotification(query,expected){verifications++;const p=new URLSearchParams(query);if(proofFailure||p.get('mockVerified')!=='yes')throw Error('INVALID_NOTIFICATION_SIGNATURE');return {...expected,provider:'mengbai-rsa-v2'};}};
 const svc=paymentService({db,transaction,catalog,key,client,enabled});
 return {raw,db,transaction,key,svc,calls:()=>calls,verifications:()=>verifications,close:()=>raw.close()};
}
const query=x=>new URLSearchParams({out_trade_no:x.id,mockVerified:'yes'});
test('default gates disabled; no inventory mutation or external calls',async()=>{
 const f=fixture({enabled:false});try{assert.equal(paymentEnabled({}),false);assert.equal(paymentEnabled({SHOP_PAYMENT_ENABLED:'true'}),false);await assert.rejects(()=>f.svc.checkout(input),/PAYMENT_DISABLED/);assert.equal(f.calls(),0);assert.equal(f.db.exec('SELECT * FROM shop_orders').toArray().length,0);}finally{f.close();}
});
test('checkout reserves once, duplicate checkout reuses link and preserves buyer isolation',async()=>{
 const f=fixture();try{const [a,b]=await Promise.all([f.svc.checkout(input),f.svc.checkout(input)]);const c=await f.svc.checkout(input);assert.equal(a.id,b.id);assert.equal(c.payUrl,'https://pay.336sc.cn/cashier/trade-1');assert.equal(f.calls(),1);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);assert.equal(status(f.db,'buyer-B',f.key).length,0);assert.throws(()=>getCard(f.db,{id:c.id},f.key),/NOT_PAID/);const other=await f.svc.checkout({...input,openid:'buyer-B'});assert.notEqual(other.id,c.id);assert.notEqual(other.payUrl,c.payUrl);await assert.rejects(()=>f.svc.checkout({...input,openid:'buyer-C'}),/NO_STOCK/);assert.equal(f.calls(),2);}finally{f.close();}
});
test('price mismatch never reserves or calls the provider',async()=>{
 const f=fixture();try{await assert.rejects(()=>f.svc.checkout({...input,cents:1}),/PRICE_CHANGED/);assert.equal(f.calls(),0);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,0);}finally{f.close();}
});
test('failed create quarantines the reservation, no second provider call',async()=>{
 const f=fixture({createFailure:true});try{const a=await f.svc.checkout(input),b=await f.svc.checkout(input);assert.equal(a.state,'review');assert.equal(b.id,a.id);assert.equal(f.calls(),1);assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);assert.throws(()=>getCard(f.db,{id:a.id},f.key),/NOT_PAID/);}finally{f.close();}
});
test('verified notification is atomic and idempotent, card remains same after replay',async()=>{
 const f=fixture();try{const a=await f.svc.checkout(input);await assert.rejects(()=>f.svc.notify(new URLSearchParams({out_trade_no:a.id})),/INVALID_NOTIFICATION_SIGNATURE/);assert.equal(status(f.db,input.openid,f.key)[0].order_status,'pending');assert.equal((await f.svc.notify(query(a))).status,'paid');assert.equal((await f.svc.notify(query(a))).status,'paid');assert.equal(gatewayOrder(f.db,a.id).state,'paid');assert.equal(getCard(f.db,{id:a.id},f.key).card,'MOCK-CARD-0');f.transaction(()=>markSent(f.db,{id:a.id,checked:true}));assert.equal((await f.svc.notify(query(a))).status,'delivered');assert.equal(f.db.exec('SELECT * FROM cards WHERE order_id IS NOT NULL').toArray().length,1);}finally{f.close();}
});
test('unknown order and duplicate callback parameters never reach provider verification',async()=>{
 const f=fixture();try{const a=await f.svc.checkout(input);await assert.rejects(()=>f.svc.notify(query({id:'unknown'})),/ORDER_NOT_FOUND/);const q=query(a);q.append('out_trade_no',a.id);await assert.rejects(()=>f.svc.notify(q),/INVALID_NOTIFICATION/);assert.equal(f.verifications(),0);}finally{f.close();}
});
