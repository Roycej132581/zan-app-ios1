import {randomUUID,createDecipheriv} from 'node:crypto';
const methods=new Set(['wechat','alipay','qqwallet']);
const error=(code)=>{throw Error(code)};
const text=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v.trim():error('INVALID_INPUT');
const one=(sql,q,...v)=>sql.exec(q,...v).toArray()[0];
export function setup(sql){
 sql.exec('CREATE TABLE IF NOT EXISTS checkout_slots(order_id TEXT PRIMARY KEY, sku TEXT NOT NULL, expires INTEGER NOT NULL)');
 sql.exec('CREATE TABLE IF NOT EXISTS paid_queue(seq INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT UNIQUE NOT NULL,sku TEXT NOT NULL)');
 sql.exec('CREATE INDEX IF NOT EXISTS slots_expiry ON checkout_slots(sku,expires)');
 sql.exec("CREATE TABLE IF NOT EXISTS shop_orders(id TEXT PRIMARY KEY,sku TEXT NOT NULL,buyer TEXT NOT NULL,cents INTEGER NOT NULL,method TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,receipt TEXT,confirmed INTEGER,delivered INTEGER,UNIQUE(method,receipt))");}
export function listOrders(sql){return sql.exec("SELECT id,sku,buyer,cents,method,status,created,confirmed,delivered FROM shop_orders ORDER BY created DESC LIMIT 100").toArray();}
function capacity(db,sku,at){
 const free=one(db,'SELECT COUNT(*) n FROM cards WHERE sku=? AND order_id IS NULL',sku).n;
 const held=one(db,'SELECT COUNT(*) n FROM checkout_slots WHERE sku=? AND expires>?',sku,at).n;
 return free-held;
}
// Run inside the same inventory transaction as settlement, restock or expiry.
export function fillWaiting(db,at=Date.now(),sku=null){
 const rows=db.exec("SELECT order_id AS id,sku FROM paid_queue"+(sku?' WHERE sku=?':'')+" ORDER BY seq",...(sku?[sku]:[])).toArray();
 const room=new Map();
 for(const o of rows){
  if(!room.has(o.sku))room.set(o.sku,capacity(db,o.sku,at));
  if(room.get(o.sku)<=0)continue;
  assign(db,o);
  db.exec("UPDATE shop_orders SET status='paid' WHERE id=? AND status='paid_waiting'",o.id);
  db.exec('DELETE FROM paid_queue WHERE order_id=?',o.id);
  room.set(o.sku,room.get(o.sku)-1);
 }
}
function assign(db,o){
 db.exec('UPDATE cards SET order_id=? WHERE id=(SELECT id FROM cards WHERE sku=? AND order_id IS NULL ORDER BY created,id LIMIT 1) AND order_id IS NULL',o.id,o.sku);
 if(!one(db,'SELECT id FROM cards WHERE sku=? AND order_id=?',o.sku,o.id))error('NO_STOCK');
}
export function createOrder(sql,catalog,data,slot=null){
 const sku=catalog.variants.find(v=>v.id===data.sku);if(!sku||!methods.has(data.method))error('INVALID_INPUT');
 const buyer=text(data.buyer,100);
 const at=slot?.start??Date.now();
 fillWaiting(sql,at,sku.id);
 if(capacity(sql,sku.id,at)<1)error('NO_STOCK');
 const id=randomUUID();sql.exec("INSERT INTO shop_orders(id,sku,buyer,cents,method,status,created) VALUES(?,?,?,?,?,'pending',?)",id,sku.id,buyer,sku.cents,data.method,at);
 if(slot)sql.exec('INSERT INTO checkout_slots(order_id,sku,expires) VALUES(?,?,?)',id,sku.id,slot.expires);
 else assign(sql,{id,sku:sku.id});
 return{id,status:'pending'};
}
function find(sql,id){const o=one(sql,'SELECT * FROM shop_orders WHERE id=?',text(id,64));if(!o)error('ORDER_NOT_FOUND');return o;}
export function confirmOrder(sql,data,at=Date.now()){const o=find(sql,data.id);const receipt=text(data.receipt,200);if(data.checked!==true||data.cents!==o.cents||data.method!==o.method)error('CHECK_PAYMENT');if(['paid','paid_waiting','delivered'].includes(o.status)){if(receipt!==o.receipt)error('RECEIPT_MISMATCH');return{id:o.id,status:o.status};}if(o.status!=='pending')error('INVALID_STATUS');if(one(sql,'SELECT id FROM shop_orders WHERE method=? AND receipt=?',o.method,receipt))error('DUPLICATE_RECEIPT');
 const slot=one(sql,'SELECT expires FROM checkout_slots WHERE order_id=?',o.id);
 if(slot){
  sql.exec('DELETE FROM checkout_slots WHERE order_id=?',o.id);
  if(slot.expires>at){
   assign(sql,o);
  }else{
   sql.exec("UPDATE shop_orders SET status='paid_waiting',receipt=?,confirmed=? WHERE id=?",receipt,at,o.id);
   sql.exec('INSERT INTO paid_queue(order_id,sku) VALUES(?,?)',o.id,o.sku);
   fillWaiting(sql,at,o.sku);
   return {id:o.id,status:find(sql,o.id).status};
  }
 }else if(!one(sql,'SELECT id FROM cards WHERE order_id=? AND sku=?',o.id,o.sku))error('NO_STOCK');
 sql.exec("UPDATE shop_orders SET status='paid',receipt=?,confirmed=? WHERE id=?",receipt,at,o.id);
 return{id:o.id,status:'paid'};}
export function cancelOrder(sql,data){const o=find(sql,data.id);if(data.checked!==true||o.status!=='pending')error('INVALID_STATUS');sql.exec('UPDATE cards SET order_id=NULL WHERE order_id=?',o.id);sql.exec("UPDATE shop_orders SET status='cancelled' WHERE id=?",o.id);sql.exec('DELETE FROM checkout_slots WHERE order_id=?',o.id);fillWaiting(sql,Date.now(),o.sku);return{id:o.id,status:'cancelled'};}
export function getCard(sql,data,key){const o=find(sql,data.id);if(!['paid','delivered'].includes(o.status))error('NOT_PAID');const row=one(sql,'SELECT cipher FROM cards WHERE order_id=? AND sku=?',o.id,o.sku);if(!row)error('NO_STOCK');const b=Buffer.from(row.cipher,'base64');const d=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return{id:o.id,card:Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8')};}
export function markSent(sql,data){const o=find(sql,data.id);if(data.checked!==true||!['paid','delivered'].includes(o.status))error('INVALID_STATUS');sql.exec("UPDATE shop_orders SET status='delivered',delivered=COALESCE(delivered,?) WHERE id=?",Date.now(),o.id);return{id:o.id,status:'delivered'};}

 // Count the actual card rows, not orders. A reserved card is removed from sellable stock once.
 export function inventoryCounts(sql,catalog,at=Date.now()){
  const slots=new Map(sql.exec('SELECT sku,COUNT(*) n FROM checkout_slots WHERE expires>? GROUP BY sku',at).toArray().map(r=>[r.sku,r.n]));
  const queue=new Map(sql.exec("SELECT sku,COUNT(*) n FROM shop_orders WHERE status='paid_waiting' GROUP BY sku").toArray().map(r=>[r.sku,r.n]));
  const rows=sql.exec("SELECT c.sku,COUNT(*) AS total,SUM(CASE WHEN c.order_id IS NULL THEN 1 ELSE 0 END) AS available,SUM(CASE WHEN o.status='pending' THEN 1 ELSE 0 END) AS reserved,SUM(CASE WHEN o.status='paid' THEN 1 ELSE 0 END) AS paid,SUM(CASE WHEN o.status='delivered' THEN 1 ELSE 0 END) AS delivered FROM cards c LEFT JOIN shop_orders o ON c.order_id=o.id AND c.sku=o.sku GROUP BY c.sku").toArray();
  const counts=new Map(rows.map(r=>[r.sku,r]));
  return catalog.variants.map(v=>{
   const r=counts.get(v.id)||{},total=r.total||0,stock=r.available||0,reserved=r.reserved||0,paid=r.paid||0,delivered=r.delivered||0;
   const held=slots.get(v.id)||0,waiting=queue.get(v.id)||0;
   return {...v,stock:Math.max(0,stock-held-waiting),total,reserved:reserved+held,held,waiting,paid,delivered,anomaly:total-stock-reserved-paid-delivered+Math.max(0,held-stock)};
  });
 }
