import {DurableObject} from 'cloudflare:workers';
import {createCipheriv,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import catalog from './catalog.json';
import html from './admin.html';
import storefront from './storefront.html';
import pickupHtml from './shop-pickup.html';
import startHtml from './shop-start.html';
import {initGroupPickup,linkGroupPickup,paidGroupPickup} from './group-pickup.mjs';
import {webRoute} from './web-shop.mjs';
import {initReceipt,receiptClaim,receiptConfigured} from './receipt-claim.mjs';
import {setup,listOrders,createOrder,confirmOrder,cancelOrder,getCard,markSent,inventoryCounts} from './orders.mjs';
import {initRequests,status,submit,listRequests,archiveRequests,beginBuyerCancellation,saveBuyerContact,adminBuyerContact,review,claim,delivered} from './requests.mjs';
import {setupSupport,myTickets,openTicket,listTickets,answerTicket} from './support.mjs';
import {initMonitor,record,overview} from './monitor.mjs';
import {initPayment,gatewayOrder,paymentEnabled,settlementEnabled,paymentConfiguration,setPaymentPaused,listGatewayPayments,clientFor,paymentService,liveTestStatus,setLiveTest,liveDeliveryEvidence} from './payments.mjs';
import {pilotStatus,pilotCreate,pilotQuery,pilotNotify,pilotScheduledCheck,pilotReleaseEvidence,releaseBlocker} from './payment-pilot.mjs';
import {probeStatus,probeList,probeOwns,probeCreate,probeQuery,probeNotify,catalogReleaseEvidence} from './payment-probe.mjs';
import {callbackParams,reconcileBatch,serialQueue,reconcileOwned,markExpiredPaymentRequests} from './payment-recovery.mjs';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"};
const out=(d,status=200)=>Response.json(d,{status,headers});
function validAuth(req,env){const a=Buffer.from(req.headers.get('Authorization')||''),b=Buffer.from('Bearer '+(env.SHOP_ADMIN_TOKEN||''));return a.length===b.length&&timingSafeEqual(a,b)}
function seal(v,key){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([c.update(v,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),body]).toString('base64')}
export class Inventory extends DurableObject {
 constructor(ctx,env){super(ctx,env);this.ctx=ctx;this.env=env;this.pilotQueue=serialQueue();this.sql=ctx.storage.sql;this.sql.exec('CREATE TABLE IF NOT EXISTS cards(id TEXT PRIMARY KEY,sku TEXT NOT NULL,cipher TEXT NOT NULL,digest TEXT NOT NULL UNIQUE,created INTEGER NOT NULL,order_id TEXT UNIQUE)');setup(this.sql);initRequests(this.sql);setupSupport(this.sql);initMonitor(this.sql);initPayment(this.sql);initReceipt(this.sql);}
 stock(){return inventoryCounts(this.sql,catalog);}
 async fetch(req){const p=new URL(req.url).pathname;if(p==='/availability'&&req.method==='GET')return out({ok:true,items:this.stock().map(({id,name,cents,stock})=>({id,name,cents,available:stock>0}))});if(p==='/stock'&&req.method==='GET')return out({ok:true,items:this.stock()});if(p==='/orders'&&req.method==='GET')return out({ok:true,orders:listOrders(this.sql).map(o=>({...o,buyer_qq:adminBuyerContact(this.sql,{orderId:o.id},Buffer.from(this.env.SHOP_CARD_KEY||'','hex'))}))});
 if(p==='/overview'&&req.method==='GET')return out({ok:true,...overview(this.sql),deliveryEnabled:paymentConfiguration(this.env,this.sql).deliveryEnabled,paymentEnabled:paymentConfiguration(this.env,this.sql).accepting});
 if(['/payment-pilot','/payment-pilot-create','/payment-pilot-query','/payment-pilot-notify'].includes(p)){
 try{
 if(p==='/payment-pilot'&&req.method==='GET')return out({ok:true,pilot:await pilotStatus(this.ctx.storage)});
 // Serialize pilot operations without resetting the Durable Object on a rejected notification.
 if(p==='/payment-pilot-create'&&(paymentEnabled(this.env)||settlementEnabled(this.env)))return out({error:'PILOT_DISABLED'},503);
 const client=clientFor(this.env,{diagnostic:true,pilot:true});
 if(p==='/payment-pilot-notify'&&req.method==='GET'){
  const query=new URL(req.url).search;if(query.length>8192)return out({error:'TOO_LARGE'},413);
  await this.pilotQueue(()=>pilotNotify(this.ctx.storage,client,query,req.headers.get('X-Callback-Method')||'GET'));
  return new Response('success',{headers:{...headers,'Content-Type':'text/plain'}});
 }
 if(req.method!=='POST'||p==='/payment-pilot')return out({error:'INVALID_INPUT'},400);
 const raw=await req.text();if(raw.length>256)return out({error:'INVALID_INPUT'},400);
 const d=JSON.parse(raw);
 const pilot=await this.pilotQueue(()=>p==='/payment-pilot-create'?pilotCreate(this.ctx.storage,client,d):p==='/payment-pilot-query'?pilotQuery(this.ctx.storage,client,d):Promise.reject(Error('INVALID_INPUT')));
 return out({ok:true,pilot});
 }catch(e){return out({error:typeof e.message==='string'&&/^[A-Z_]{1,50}$/.test(e.message)?e.message:'PILOT_FAILED'},400);}
 }
 if(['/payment-probe','/payment-probe-create','/payment-probe-query'].includes(p)){
 try{
 if(p==='/payment-probe'&&req.method==='GET')return out({ok:true,probe:await probeStatus(this.ctx.storage),probes:await probeList(this.ctx.storage,catalog)});
 if(req.method!=='POST'||p==='/payment-probe')return out({error:'INVALID_INPUT'},400);
 const raw=await req.text();if(raw.length>256)return out({error:'INVALID_INPUT'},400);
 const input=JSON.parse(raw),client=clientFor(this.env);
 const probe=await this.pilotQueue(()=>p==='/payment-probe-create'?probeCreate(this.ctx.storage,client,input,{paused:paymentConfiguration(this.env,this.sql).paused,pilotVerified:async()=>pilotReleaseEvidence(await pilotStatus(this.ctx.storage)).settlementEvidence,catalog}):probeQuery(this.ctx.storage,client,input,catalog));
 return out({ok:true,probe});
 }catch(e){return out({error:typeof e.message==='string'&&/^[A-Z_]{1,60}$/.test(e.message)?e.message:'PROBE_FAILED'},400);}
 }
 if(p==='/payment-reconcile-batch'&&req.method==='POST'){
 if(!settlementEnabled(this.env)){
 const pilot=await pilotStatus(this.ctx.storage);
 if(pilot?.state!=='paid'||pilot.scheduledCheck?.verified||pilot.scheduledCheck?.attempts>=3)return out({ok:true,checked:0,disabled:true});
 return out({ok:true,...await this.pilotQueue(()=>pilotScheduledCheck(this.ctx.storage,clientFor(this.env,{diagnostic:true,pilot:true})))});
 }
 const key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
 const service=paymentService({db:this.sql,transaction:fn=>this.ctx.storage.transactionSync(fn),catalog,key,client:clientFor(this.env),enabled:true});
 this.ctx.storage.transactionSync(()=>markExpiredPaymentRequests(this.sql));
 return out({ok:true,...await reconcileBatch(this.sql,service)});
 }
 if(p==='/payment-diagnostic'&&req.method==='POST'){
 try{
 const raw=await req.text();if(raw.length>128||JSON.parse(raw).checked!==true)return out({error:'INVALID_INPUT'},400);
 const input=JSON.parse(raw),client=clientFor(this.env,{diagnostic:true});
 const merchant=await client.merchantCheck();
 if(input.compareQuery!==true)return out({ok:true,...merchant});
 const pilot=await pilotStatus(this.ctx.storage);
 if(pilot?.state!=='paid'||!pilot.queryVerified||!pilot.tradeNo)return out({ok:true,...merchant,queryComparison:{available:false}});
 const inspect=async expected=>{try{const x=await client.lookupOrder(expected,{inspectReceipt:true});return {verified:true,paid:x.status==='1',receiptFields:x.receiptFields||[]};}catch(e){const code=typeof e.message==='string'&&/^(PAYMENT_[A-Z_]{1,60}|INVALID_[A-Z_]{1,60}|ORDER_MISMATCH)$/.test(e.message)?e.message:'QUERY_FAILED';return {verified:false,error:code};}};
 const expected={id:pilot.id,cents:pilot.cents};
 return out({ok:true,...merchant,queryComparison:{available:true,both:await inspect({...expected,tradeNo:pilot.tradeNo}),merchantOnly:await inspect(expected)}});

 }catch(e){const allowed=['NOT_CONFIGURED','PAYMENT_HTTP_ERROR','INVALID_RESPONSE_SIGNATURE','PAYMENT_REJECTED','MERCHANT_MISMATCH','MERCHANT_KEY_INVALID','PLATFORM_KEY_INVALID','PAYMENT_SIGN_FAILED','PAYMENT_CANONICAL_FAILED','PAYMENT_RSA_IMPORT_FAILED','PAYMENT_RSA_OPERATION_FAILED','PAYMENT_SIGNATURE_ENCODING_FAILED','PAYMENT_NETWORK_FAILED','PAYMENT_NETWORK_TIMEOUT','PAYMENT_HTTP_REDIRECT','PAYMENT_HTTP_FORBIDDEN','PAYMENT_HTTP_RATE_LIMIT','PAYMENT_RESPONSE_FORMAT'];return out({error:allowed.includes(e.message)?e.message:'PAYMENT_DIAGNOSTIC_FAILED'},400);}
 }
 if(p==='/payment-config'&&req.method==='GET'){
 const config=paymentConfiguration(this.env,this.sql),catalogEvidence=await catalogReleaseEvidence(this.ctx.storage,catalog);
 return out({ok:true,...config,accepting:config.accepting&&catalogEvidence.ready,catalogEvidence,liveDeliveryEvidence:liveDeliveryEvidence(this.sql),releaseEvidence:pilotReleaseEvidence(await pilotStatus(this.ctx.storage))});
 }
 if(p==='/payment-live-test'&&req.method==='GET')return out({ok:true,test:liveTestStatus(this.sql)});
 if(p==='/payment-live-test'&&req.method==='POST'){
 try{const raw=await req.text();if(raw.length>512)return out({error:'INVALID_INPUT'},400);const d=JSON.parse(raw),cfg=paymentConfiguration(this.env,this.sql);
 if(d.action==='arm'&&(!cfg.paused||!paymentEnabled(this.env)||!cfg.deliveryEnabled||!(await catalogReleaseEvidence(this.ctx.storage,catalog)).ready||!pilotReleaseEvidence(await pilotStatus(this.ctx.storage)).settlementEvidence||overview(this.sql).runtime.find(x=>x.mode==='production')?.state!=='heartbeat'))return out({error:'TEST_NOT_READY'},409);
 return out({ok:true,test:this.ctx.storage.transactionSync(()=>setLiveTest(this.sql,catalog,d))});}catch(e){return out({error:['INVALID_INPUT','INVALID_STATUS','TEST_ALREADY_CONFIGURED','PRICE_CHANGED'].includes(e.message)?e.message:'TEST_FAILED'},400);}
 }
 if(p==='/payment-orders'&&req.method==='GET')return out({ok:true,items:this.ctx.storage.transactionSync(()=>{markExpiredPaymentRequests(this.sql);return listGatewayPayments(this.sql).map(x=>({...x,buyer_qq:adminBuyerContact(this.sql,{orderId:x.order_id},Buffer.from(this.env.SHOP_CARD_KEY||'','hex'))}));})});
 if(p==='/payment-control'&&req.method==='POST'){
 try{const raw=await req.text();if(raw.length>256)return out({error:'INVALID_INPUT'},400);const d=JSON.parse(raw);if(d.paused===false){
 const evidence=pilotReleaseEvidence(await pilotStatus(this.ctx.storage));
 const config=paymentConfiguration(this.env,this.sql);
 const bot=overview(this.sql).runtime.find(x=>x.mode==='production');
 const test=liveTestStatus(this.sql);if(test?.active||test?.order_id&&test.orderStatus==='pending')return out({error:'LIVE_TEST_IN_PROGRESS'},409);
 const error=releaseBlocker(evidence,config,bot,d)||(!(await catalogReleaseEvidence(this.ctx.storage,catalog)).ready?'CATALOG_VERIFICATION_REQUIRED':null);
 if(error)return out({error},409);
 if(!liveDeliveryEvidence(this.sql).ready)return out({error:'LIVE_DELIVERY_REQUIRED'},409);
 if(d.acceptManualClosure!==true)return out({error:'MANUAL_CLOSURE_ACK_REQUIRED'},409);
 }return out({ok:true,...this.ctx.storage.transactionSync(()=>setPaymentPaused(this.sql,this.env,d))});}catch{return out({error:'PAYMENT_CONTROL_REJECTED'},400);}
 }
 if((['/buyer-checkout','/web-checkout'].includes(p)&&req.method==='POST')||(p==='/payment-notify'&&req.method==='GET')||(['/payment-reconcile','/payment-cancel-request','/payment-finalize-unpaid'].includes(p)&&req.method==='POST')){
 if(['/buyer-checkout','/web-checkout'].includes(p)?!paymentEnabled(this.env):!settlementEnabled(this.env))return out({error:'PAYMENT_DISABLED'},503);
 try{
 const key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
 const service=paymentService({db:this.sql,transaction:fn=>this.ctx.storage.transactionSync(fn),catalog,key,client:clientFor(this.env),enabled:true,accepting:()=>paymentConfiguration(this.env,this.sql).accepting,allowLiveTest:p==='/buyer-checkout'});
 if(p==='/payment-notify'){const query=new URL(req.url).search;if(query.length>8192)return out({error:'TOO_LARGE'},413);if(await probeOwns(this.ctx.storage,catalog,new URLSearchParams(query).get('out_trade_no'))){await this.pilotQueue(()=>probeNotify(this.ctx.storage,clientFor(this.env),query,catalog));}else await service.notify(query);return new Response('success',{headers:{...headers,'Content-Type':'text/plain'}});}
 const raw=await req.text();if(raw.length>4096)return out({error:'TOO_LARGE'},413);
 const data=JSON.parse(raw);if(['/buyer-checkout','/web-checkout'].includes(p)&&!(await catalogReleaseEvidence(this.ctx.storage,catalog)).ready)return out({error:'PAYMENT_PAUSED'},400);
 if(p==='/web-checkout'&&(this.env.SHOP_WEB_CHECKOUT_ENABLED!=='true'||!paymentConfiguration(this.env,this.sql).accepting||!/^web_[a-f0-9]{64}$/.test(data.openid||'')))return out({error:'PAYMENT_PAUSED'},400);const result=p==='/payment-finalize-unpaid'?await service.finalizeUnpaid(data):p==='/payment-cancel-request'?await service.requestCancellation(data):p==='/payment-reconcile'?await service.reconcile(data.id):await service.checkout(data);
 if(p==='/web-checkout'&&this.env.SHOP_GROUP_PAID_REPLY_ENABLED==='true'&&data.groupRef){try{this.ctx.storage.transactionSync(()=>linkGroupPickup(this.sql,data.groupRef,result.id));}catch{/* Notify failure never changes checkout outcome. */}}
 return out({ok:true,...result});
 }catch(e){return out({error:['PRICE_CHANGED','NO_STOCK','EXISTING_REQUEST','INVALID_BUYER','REQUEST_LIMIT','PAYMENT_PAUSED','ORDER_NOT_FOUND','ORDER_MISMATCH','INVALID_INPUT','INVALID_STATUS','CLOSURE_MISMATCH','INVITE_USED'].includes(e.message)?e.message:'PAYMENT_FAILED'},400);}
 }
 if(p==='/group-pickup-status'&&req.method==='POST'){
  if(this.env.SHOP_GROUP_PAID_REPLY_ENABLED!=='true')return out({error:'DISABLED'},503);
  try{const raw=await req.text();if(raw.length>1200)return out({error:'INVALID_INPUT'},400);return out({ok:true,refs:paidGroupPickup(this.sql,JSON.parse(raw).refs)});}
  catch{return out({error:'INVALID_INPUT'},400);}
 }
 if(p==='/runtime-report'&&req.method==='POST'){try{const raw=await req.text();if(raw.length>256)return out({error:'INVALID_INPUT'},400);const d=JSON.parse(raw);record(this.sql,d);return out({ok:true});}catch{return out({error:'INVALID_INPUT'},400);}}
 if(p==='/tickets'&&req.method==='GET')return out({ok:true,items:listTickets(this.sql)});
 if(['/ticket-open','/ticket-mine','/ticket-answer'].includes(p)&&req.method==='POST'){
 try{const raw=await req.text();if(raw.length>4096)return out({error:'TOO_LARGE'},413);const data=JSON.parse(raw);const key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);const result=this.ctx.storage.transactionSync(()=>p==='/ticket-open'?{item:openTicket(this.sql,data,key)}:p==='/ticket-mine'?{items:myTickets(this.sql,data.openid,key)}:answerTicket(this.sql,data));return out({ok:true,...result});}catch(e){return out({error:['INVALID_BUYER','INVALID_TOPIC','TICKET_LIMIT','INVALID_INPUT','INVALID_STATUS'].includes(e.message)?e.message:'TICKET_FAILED'},400);}}
 if(p==='/requests'&&req.method==='GET')return out({ok:true,items:this.ctx.storage.transactionSync(()=>{markExpiredPaymentRequests(this.sql);return listRequests(this.sql).map(x=>({...x,buyer_qq:adminBuyerContact(this.sql,{requestId:x.id},Buffer.from(this.env.SHOP_CARD_KEY||'','hex'))}));})});
 if(p==='/request-archive'&&req.method==='POST'){
 try{const raw=await req.text();if(raw.length>512)return out({error:'INVALID_INPUT'},400);const d=JSON.parse(raw);return out({ok:true,...this.ctx.storage.transactionSync(()=>archiveRequests(this.sql,d))});}catch(e){return out({error:['INVALID_INPUT','INVALID_STATUS'].includes(e.message)?e.message:'ARCHIVE_FAILED'},400);}
 }
 if(p==='/buyer-receipt-claim'&&req.method==='POST'){
  if(!receiptConfigured(this.env)||!settlementEnabled(this.env)||this.env.SHOP_WEB_CLAIM_ENABLED!=='true'||this.env.SHOP_QQ_DELIVERY_ENABLED!=='true')return out({error:'RECEIPT_UNAVAILABLE'},503);
  try{const raw=await req.text();if(raw.length>1024)return out({error:'TOO_LARGE'},413);const d=JSON.parse(raw),key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
   const result=await receiptClaim({db:this.sql,transaction:fn=>this.ctx.storage.transactionSync(fn),key,client:clientFor(this.env),openid:d.openid,receipt:d.receipt});return out({ok:true,...result});
  }catch(e){return out({error:['INVALID_INPUT','RECEIPT_NOT_READY','RECEIPT_RATE_LIMIT','RECEIPT_FIELD_UNAVAILABLE','RECEIPT_MISMATCH'].includes(e.message)?e.message:'RECEIPT_NOT_READY'},400);}
 }
 if(['/buyer-claim','/buyer-delivered'].includes(p)&&req.method==='POST'){
 if((this.env.SHOP_QQ_DELIVERY_ENABLED!=='true'||this.env.SHOP_PAYMENT_VERIFIED!=='true'))return out({error:'DELIVERY_DISABLED'},503);
 try{const raw=await req.text();if(raw.length>4096)return out({error:'TOO_LARGE'},413);const data=JSON.parse(raw);const key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);const result=this.ctx.storage.transactionSync(()=>p==='/buyer-claim'?claim(this.sql,data,key):delivered(this.sql,data,key));return out({ok:true,...result});}catch(e){return out({error:['INVALID_INPUT','INVALID_BUYER','ORDER_NOT_FOUND','NOT_PAID'].includes(e.message)?e.message:'DELIVERY_FAILED'},400);}
 }
 if(p==='/buyer-contact'&&req.method==='POST'){
 try{const raw=await req.text();if(raw.length>1024)return out({error:'INVALID_INPUT'},400);
 const d=JSON.parse(raw),key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
 return out({ok:true,...this.ctx.storage.transactionSync(()=>saveBuyerContact(this.sql,d,key))});
 }catch(e){return out({error:['INVALID_INPUT','INVALID_BUYER'].includes(e.message)?e.message:'CONTACT_FAILED'},400);}
 }
 if(p==='/buyer-cancel'&&req.method==='POST'){
 try{
 const raw=await req.text();if(raw.length>1024)return out({error:'INVALID_INPUT'},400);
 const d=JSON.parse(raw),key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
 const result=this.ctx.storage.transactionSync(()=>beginBuyerCancellation(this.sql,d,key));
 if(result.state==='cancel_requested'&&result.newRequest&&settlementEnabled(this.env)&&gatewayOrder(this.sql,result.orderId)){
 const service=paymentService({db:this.sql,transaction:fn=>this.ctx.storage.transactionSync(fn),catalog,key,client:clientFor(this.env),enabled:true});
 this.ctx.waitUntil(service.reconcile(result.orderId).catch(()=>{}));
 }
 return out({ok:true,requestId:result.requestId,state:result.state});
 }catch(e){return out({error:['INVALID_INPUT','INVALID_BUYER','INVALID_STATUS','ORDER_NOT_FOUND'].includes(e.message)?e.message:'CANCEL_FAILED'},400);}
 }
 if(['/buyer-status','/buyer-request','/request-review'].includes(p)&&req.method==='POST'){
 try{const raw=await req.text();if(raw.length>4096)return out({error:'TOO_LARGE'},413);const d=JSON.parse(raw);const key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
 const result=this.ctx.storage.transactionSync(()=>p==='/buyer-status'?{items:(markExpiredPaymentRequests(this.sql),status(this.sql,d.openid,key))}:p==='/buyer-request'?{item:submit(this.sql,catalog,d,key)}:review(this.sql,catalog,d));
 if(p==='/buyer-status'&&settlementEnabled(this.env)&&result.items.some(x=>x.order_status==='pending'&&x.order_id)){
  const service=paymentService({db:this.sql,transaction:fn=>this.ctx.storage.transactionSync(fn),catalog,key,client:clientFor(this.env),enabled:true});
  this.ctx.waitUntil(reconcileOwned(this.sql,service,result.items).catch(()=>{}));
 }
 return out({ok:true,...result});}catch(e){return out({error:['INVALID_INPUT','INVALID_BUYER','NO_STOCK','REQUEST_LIMIT','INVALID_STATUS'].includes(e.message)?e.message:'REQUEST_FAILED'},400);}
 }
 if(['/order-create','/order-confirm','/order-cancel','/order-card','/order-sent'].includes(p)&&req.method==='POST'){
 try{const raw=await req.text();if(raw.length>4096)return out({error:'TOO_LARGE'},413);const data=JSON.parse(raw);
 const key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
 const result=this.ctx.storage.transactionSync(()=>{if(['/order-confirm','/order-cancel'].includes(p)&&gatewayOrder(this.sql,data.id))throw Error('GATEWAY_ORDER_LOCKED');switch(p){case '/order-create':return createOrder(this.sql,catalog,data);case '/order-confirm':return confirmOrder(this.sql,data);case '/order-cancel':return cancelOrder(this.sql,data);case '/order-card':return getCard(this.sql,data,key);case '/order-sent':return markSent(this.sql,data);}});
 return out({ok:true,...result});
 }catch(e){const known=['INVALID_INPUT','NO_STOCK','ORDER_NOT_FOUND','CHECK_PAYMENT','RECEIPT_MISMATCH','INVALID_STATUS','DUPLICATE_RECEIPT','NOT_PAID','GATEWAY_ORDER_LOCKED'];return out({error:known.includes(e.message)?e.message:'ORDER_FAILED'},400);}
 }
 if(p!=='/import'||req.method!=='POST')return out({error:'NOT_FOUND'},404);
 const key=Buffer.from(this.env.SHOP_CARD_KEY||'','hex');if(key.length!==32)return out({error:'NOT_CONFIGURED'},503);
 try{const declared=Number(req.headers.get('Content-Length')||0);if(declared>1_100_000)return out({error:'TOO_LARGE'},413);const raw=await req.text();if(raw.length>1_100_000)return out({error:'TOO_LARGE'},413);const {sku,cards}=JSON.parse(raw);if(!catalog.variants.some(v=>v.id===sku)||!Array.isArray(cards)||!cards.length||cards.length>500||cards.some(v=>typeof v!=='string'||!v.trim()||v.length>2048||/[\r\n]/.test(v)))return out({error:'INVALID_INPUT'},400);
 const rows=cards.map(v=>{v=v.trim();return [randomUUID(),sku,seal(v,key),createHmac('sha256',key).update(v).digest('hex'),Date.now()]});
 let added=0;this.ctx.storage.transactionSync(()=>{for(const row of rows){this.sql.exec('INSERT OR IGNORE INTO cards(id,sku,cipher,digest,created) VALUES(?,?,?,?,?)',...row);added+=Number(this.sql.exec('SELECT changes() AS n').one().n);}});
 return out({ok:true,added,duplicates:rows.length-added,items:this.stock()});
 }catch{return out({error:'IMPORT_FAILED'},400);}
 }
}
export default {async scheduled(event,env,ctx){
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));
 ctx.waitUntil(stub.fetch('https://internal/payment-reconcile-batch',{method:'POST'}).then(r=>{if(!r.ok)throw Error('RECONCILE_BATCH_FAILED')}));
 },async fetch(req,env){const p=new URL(req.url).pathname;
 if(p==='/shop'||p==='/shop/start'||p==='/shop/pickup'||p.startsWith('/shop/api/')||p==='/api/web-invite'){
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));
 return webRoute(req,env,{stub,html:storefront,startHtml,pickupHtml,headers,adminAuthorized:validAuth(req,env)});
 }
 if(p==='/'&&req.method==='GET')return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});if(p==='/health'&&req.method==='GET')return out({ok:true,configured:typeof env.SHOP_ADMIN_TOKEN==='string'&&env.SHOP_ADMIN_TOKEN.length>=32&&/^[a-f0-9]{64}$/.test(env.SHOP_CARD_KEY||''),mode:'manual-orders',appid:'1906469503'});
 if(['/pay/mengbai/pilot-notify','/pay/mengbai/notify'].includes(p)&&['GET','POST'].includes(req.method)){
 try{
 const raw=await callbackParams(req);
 const params=new URLSearchParams(raw),ids=params.getAll('out_trade_no');
 const pilot=p.endsWith('/pilot-notify')||(ids.length===1&&/^pilot-[a-f0-9-]{36}$/.test(ids[0]));
 if(!pilot&&!settlementEnabled(env))return out({error:'PAYMENT_DISABLED'},503);
 if(ids.length!==1||!ids[0]||params.getAll('sign').length!==1||!params.get('sign'))return out({error:'INVALID_NOTIFICATION'},400);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));
 return await stub.fetch(new Request('https://internal/'+(pilot?'payment-pilot-notify':'payment-notify')+'?'+params.toString(),{headers:{'X-Callback-Method':req.method}}));
 }catch{return out({error:'CALLBACK_REQUEST_FAILED'},400)}
 }
 if(p==='/bot/checkout'&&req.method==='POST'){
 if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32)return out({error:'NOT_CONFIGURED'},503);
 const expected=Buffer.from('Bearer '+createHmac('sha256',env.SHOP_ADMIN_TOKEN).update('niuniu-shop-bot-requests-v1').digest('hex'));const actual=Buffer.from(req.headers.get('Authorization')||'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return out({error:'UNAUTHORIZED'},401);
 if(!paymentEnabled(env))return out({error:'PAYMENT_DISABLED'},503);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));return stub.fetch(new Request('https://internal/buyer-checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:req.body}));
 }
 if(p==='/bot/runtime-report'&&req.method==='POST'){if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32)return out({error:'NOT_CONFIGURED'},503);const expected=Buffer.from('Bearer '+createHmac('sha256',env.SHOP_ADMIN_TOKEN).update('niuniu-shop-runtime-report-v1').digest('hex'));const actual=Buffer.from(req.headers.get('Authorization')||'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return out({error:'UNAUTHORIZED'},401);const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));return stub.fetch(new Request('https://internal/runtime-report',{method:'POST',body:req.body}));}
 if(p==='/bot/availability'&&req.method==='GET'){
 if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32)return out({error:'NOT_CONFIGURED'},503);
 const expected=Buffer.from('Bearer '+createHmac('sha256',env.SHOP_ADMIN_TOKEN).update('niuniu-shop-bot-availability-v1').digest('hex'));const actual=Buffer.from(req.headers.get('Authorization')||'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return out({error:'UNAUTHORIZED'},401);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));return stub.fetch('https://internal/availability');}
 if(['/bot/support','/bot/support-status'].includes(p)&&req.method==='POST'){
 if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32)return out({error:'NOT_CONFIGURED'},503);const expected=Buffer.from('Bearer '+createHmac('sha256',env.SHOP_ADMIN_TOKEN).update('niuniu-shop-support-v1').digest('hex'));const actual=Buffer.from(req.headers.get('Authorization')||'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return out({error:'UNAUTHORIZED'},401);const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));return stub.fetch(new Request('https://internal'+(p==='/bot/support'?'/ticket-open':'/ticket-mine'),{method:'POST',headers:{'Content-Type':'application/json'},body:req.body}));}
 if(['/bot/claim','/bot/delivered'].includes(p)&&req.method==='POST'){
 if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32)return out({error:'NOT_CONFIGURED'},503);
 const expected=Buffer.from('Bearer '+createHmac('sha256',env.SHOP_ADMIN_TOKEN).update('niuniu-shop-bot-delivery-v1').digest('hex'));const actual=Buffer.from(req.headers.get('Authorization')||'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return out({error:'UNAUTHORIZED'},401);
 if(env.SHOP_QQ_DELIVERY_ENABLED!=='true'||env.SHOP_PAYMENT_VERIFIED!=='true')return out({error:'DELIVERY_DISABLED'},503);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));return stub.fetch(new Request('https://internal'+(p==='/bot/claim'?'/buyer-claim':'/buyer-delivered'),{method:'POST',headers:{'Content-Type':'application/json'},body:req.body}));}
 if(p==='/bot/group-pickup-status'&&req.method==='POST'){
 if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32)return out({error:'NOT_CONFIGURED'},503);
 const expected=Buffer.from('Bearer '+createHmac('sha256',env.SHOP_ADMIN_TOKEN).update('niuniu-shop-bot-requests-v1').digest('hex')),actual=Buffer.from(req.headers.get('Authorization')||'');
 if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return out({error:'UNAUTHORIZED'},401);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));
 return stub.fetch(new Request('https://internal/group-pickup-status',{method:'POST',body:req.body}));
 }
 if(['/bot/request','/bot/status','/bot/cancel','/bot/contact'].includes(p)&&req.method==='POST'){
 if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32)return out({error:'NOT_CONFIGURED'},503);
 const expected=Buffer.from('Bearer '+createHmac('sha256',env.SHOP_ADMIN_TOKEN).update('niuniu-shop-bot-requests-v1').digest('hex'));const actual=Buffer.from(req.headers.get('Authorization')||'');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return out({error:'UNAUTHORIZED'},401);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));return stub.fetch(new Request('https://internal'+(p==='/bot/request'?'/buyer-request':p==='/bot/cancel'?'/buyer-cancel':p==='/bot/contact'?'/buyer-contact':'/buyer-status'),{method:'POST',headers:{'Content-Type':'application/json'},body:req.body}));}
 if(!['/api/payment-probe','/api/payment-probe-create','/api/payment-probe-query','/api/payment-pilot','/api/payment-pilot-create','/api/payment-pilot-query','/api/payment-diagnostic','/api/payment-config','/api/payment-orders','/api/payment-control','/api/payment-live-test','/api/payment-reconcile','/api/payment-cancel-request','/api/payment-finalize-unpaid','/api/overview','/api/tickets','/api/ticket-answer','/api/requests','/api/request-archive','/api/request-review','/api/stock','/api/import','/api/orders','/api/order-create','/api/order-confirm','/api/order-cancel','/api/order-card','/api/order-sent'].includes(p))return out({error:'NOT_FOUND'},404);
 if(typeof env.SHOP_ADMIN_TOKEN!=='string'||env.SHOP_ADMIN_TOKEN.length<32||! /^[a-f0-9]{64}$/.test(env.SHOP_CARD_KEY||''))return out({error:'NOT_CONFIGURED'},503);
 if(!validAuth(req,env))return out({error:'UNAUTHORIZED'},401);
 const stub=env.INVENTORY.get(env.INVENTORY.idFromName('shop-1906469503'));return stub.fetch(new Request('https://internal'+p.slice(4),{method:req.method,headers:{'Content-Type':'application/json'},body:req.method==='POST'?req.body:undefined}));}};
