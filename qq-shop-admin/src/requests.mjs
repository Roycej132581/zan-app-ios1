import {randomUUID,createHmac,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {createOrder,getCard,markSent} from './orders.mjs';
const one=(db,q,...v)=>db.exec(q,...v).toArray()[0];
const bad=code=>{throw Error(code)};
export function initRequests(db){db.exec("CREATE TABLE IF NOT EXISTS qq_requests(id TEXT PRIMARY KEY,buyer_key TEXT NOT NULL,sku TEXT NOT NULL,cents INTEGER NOT NULL,method TEXT NOT NULL,created INTEGER NOT NULL,state TEXT NOT NULL,order_id TEXT UNIQUE)");db.exec("CREATE INDEX IF NOT EXISTS qq_requests_buyer ON qq_requests(buyer_key,created)");db.exec("CREATE TABLE IF NOT EXISTS qq_buyer_contact(buyer_key TEXT PRIMARY KEY,cipher TEXT NOT NULL,updated INTEGER NOT NULL)");db.exec("CREATE TABLE IF NOT EXISTS qq_request_archive(id TEXT PRIMARY KEY,archived INTEGER NOT NULL)");db.exec("CREATE TABLE IF NOT EXISTS payment_cancel_requests(order_id TEXT PRIMARY KEY,requested INTEGER NOT NULL)");}
const keyFor=(id,key)=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(id)?createHmac('sha256',key).update('buyer:'+id).digest('hex'):bad('INVALID_BUYER');
const fields="CASE WHEN o.buyer LIKE '网页申请 %' THEN 'web' ELSE 'qq' END AS channel,r.id,r.sku,r.cents,r.method,r.created,r.state,r.order_id,o.status AS order_status,c.requested AS cancel_requested";
const join=" FROM qq_requests r LEFT JOIN shop_orders o ON r.order_id=o.id LEFT JOIN payment_cancel_requests c ON c.order_id=r.order_id";
function expire(db){db.exec("UPDATE qq_requests SET state='expired' WHERE state='requested' AND created<?",Date.now()-86400000);}
export function status(db,openid,key){expire(db);return db.exec("SELECT "+fields+join+" WHERE r.buyer_key=? ORDER BY r.created DESC LIMIT 5",keyFor(openid,key)).toArray();}
export function submit(db,catalog,data,key){const k=keyFor(data.openid,key),sku=catalog.variants.find(x=>x.id===data.sku);if(!sku||data.method!=='alipay')bad('INVALID_INPUT');expire(db);
const existing=one(db,"SELECT "+fields+join+" WHERE r.buyer_key=? AND (r.state='requested' OR (r.state='accepted' AND o.status='pending')) ORDER BY r.created DESC LIMIT 1",k);if(existing)return existing;
if(!one(db,'SELECT id FROM cards WHERE sku=? AND order_id IS NULL LIMIT 1',sku.id))bad('NO_STOCK');
if(one(db,"SELECT COUNT(*) AS n FROM qq_requests WHERE state='requested'").n>=100)bad('REQUEST_LIMIT');
const id=randomUUID();db.exec("INSERT INTO qq_requests(id,buyer_key,sku,cents,method,created,state) VALUES(?,?,?,?,?,?,'requested')",id,k,sku.id,sku.cents,data.method,Date.now());return one(db,"SELECT "+fields+join+" WHERE r.id=?",id);}
const terminalRequest="(r.state IN ('rejected','expired','cancelled') OR (r.state='accepted' AND o.status='cancelled'))";
export function listRequests(db){expire(db);return db.exec("SELECT "+fields+join+" WHERE NOT EXISTS (SELECT 1 FROM qq_request_archive a WHERE a.id=r.id) ORDER BY r.created DESC LIMIT 100").toArray();}
export function archiveRequests(db,data){
 if(data?.checked!==true||!(data.allClosed===true||typeof data.id==='string'&&/^[a-f0-9-]{36}$/.test(data.id)))bad('INVALID_INPUT');
 expire(db);
 const rows=db.exec("SELECT r.id"+join+" WHERE "+terminalRequest+" AND NOT EXISTS (SELECT 1 FROM qq_request_archive a WHERE a.id=r.id)"+(data.allClosed===true?"":" AND r.id=?"),...(data.allClosed===true?[]:[data.id])).toArray();
 if(data.allClosed!==true&&!rows.length)bad('INVALID_STATUS');
 for(const row of rows)db.exec("INSERT OR IGNORE INTO qq_request_archive(id,archived) VALUES(?,?)",row.id,Date.now());
 return {archived:rows.length};
}
export function review(db,catalog,data,slot=null){expire(db);if(typeof data.id!=='string'||data.id.length>64||!['accept','reject'].includes(data.action)||data.checked!==true)bad('INVALID_INPUT');const r=one(db,'SELECT * FROM qq_requests WHERE id=?',data.id);if(!r||r.state!=='requested')bad('INVALID_STATUS');if(data.action==='reject'){db.exec("UPDATE qq_requests SET state='rejected' WHERE id=?",r.id);return {id:r.id,state:'rejected'};}const o=createOrder(db,catalog,{sku:r.sku,method:r.method,buyer:'QQ申请 '+r.id},slot);db.exec("UPDATE qq_requests SET state='accepted',order_id=? WHERE id=?",o.id,r.id);return{id:r.id,state:'accepted',order_id:o.id};}

// Only a trusted QQ transport provides openid; never accept identity from chat text.
function ownedPaidOrder(db,data,key){
 if(typeof data.id!=='string'||! /^[a-f0-9-]{36}$/.test(data.id))bad('INVALID_INPUT');
 const r=one(db,"SELECT r.order_id,o.status FROM qq_requests r JOIN shop_orders o ON o.id=r.order_id WHERE r.id=? AND r.buyer_key=? AND r.state='accepted'",data.id,keyFor(data.openid,key));
 if(!r)bad('ORDER_NOT_FOUND');if(!['paid','delivered'].includes(r.status))bad('NOT_PAID');return r.order_id;
}
export function claim(db,data,key){const id=ownedPaidOrder(db,data,key);const d=getCard(db,{id},key);return {requestId:data.id,card:d.card};}
export function delivered(db,data,key){const id=ownedPaidOrder(db,data,key);markSent(db,{id,checked:true});return {requestId:data.id,status:'delivered'};}

// Only the official QQ transport supplies buyer identity; no caller-supplied identity from message text.
export function beginBuyerCancellation(db,data,key,now=Date.now()){
 const buyer=keyFor(data.openid,key);
 if(data.id!==undefined&&(typeof data.id!=='string'||!/^[a-f0-9-]{36}$/.test(data.id)))bad('INVALID_INPUT');
 expire(db);
 const r=one(db,"SELECT "+fields+join+" WHERE r.buyer_key=?"+(data.id?" AND r.id=?":" AND (r.state='requested' OR (r.state='accepted' AND o.status='pending'))")+" ORDER BY r.created DESC LIMIT 1",buyer,...(data.id?[data.id]:[]));
 if(!r)bad('ORDER_NOT_FOUND');
 if(['paid','delivered'].includes(r.order_status))bad('INVALID_STATUS');
 if(r.state==='cancelled'||r.order_status==='cancelled')return {requestId:r.id,state:'cancelled'};
 if(r.state==='requested'){db.exec("UPDATE qq_requests SET state='cancelled' WHERE id=?",r.id);return {requestId:r.id,state:'cancelled'};}
 if(r.state!=='accepted'||r.order_status!=='pending'||!r.order_id)bad('INVALID_STATUS');
 db.exec('INSERT OR IGNORE INTO payment_cancel_requests(order_id,requested) VALUES(?,?)',r.order_id,now);
 return {requestId:r.id,orderId:r.order_id,state:'cancel_requested',newRequest:!r.cancel_requested};
}

 // Voluntary, unverified customer contact, never a credential.
 export function saveBuyerContact(db,data,key){
  const buyer=keyFor(data.openid,key);
  if(data.remove===true){db.exec('DELETE FROM qq_buyer_contact WHERE buyer_key=?',buyer);return {saved:false};}
  if(typeof data.qq!=='string'||!/^[1-9][0-9]{4,11}$/.test(data.qq)||data.consented!==true)bad('INVALID_INPUT');
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from('qq-contact:'+buyer));
  const body=Buffer.concat([cipher.update(data.qq,'utf8'),cipher.final()]);
  db.exec('INSERT INTO qq_buyer_contact(buyer_key,cipher,updated) VALUES(?,?,?) ON CONFLICT(buyer_key) DO UPDATE SET cipher=excluded.cipher,updated=excluded.updated',buyer,Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64'),Date.now());
  return {saved:true};
 }
 export function adminBuyerContact(db,{requestId,orderId},key){
  if(!key||key.length!==32)return null;
  const row=one(db,'SELECT r.buyer_key,c.cipher FROM qq_requests r JOIN qq_buyer_contact c ON c.buyer_key=r.buyer_key WHERE '+(requestId?'r.id=?':'r.order_id=?'),requestId||orderId);
  if(!row)return null;
  try{const b=Buffer.from(row.cipher,'base64'),d=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAAD(Buffer.from('qq-contact:'+row.buyer_key));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');}catch{return null;}
 }
