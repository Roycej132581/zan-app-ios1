import {randomUUID,createDecipheriv} from 'node:crypto';
const methods=new Set(['wechat','alipay','qqwallet']);
const error=(code)=>{throw Error(code)};
const text=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v.trim():error('INVALID_INPUT');
const one=(sql,q,...v)=>sql.exec(q,...v).toArray()[0];
export function setup(sql){sql.exec("CREATE TABLE IF NOT EXISTS shop_orders(id TEXT PRIMARY KEY,sku TEXT NOT NULL,buyer TEXT NOT NULL,cents INTEGER NOT NULL,method TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,receipt TEXT,confirmed INTEGER,delivered INTEGER,UNIQUE(method,receipt))");}
export function listOrders(sql){return sql.exec("SELECT id,sku,buyer,cents,method,status,created,confirmed,delivered FROM shop_orders ORDER BY created DESC LIMIT 100").toArray();}
export function createOrder(sql,catalog,data){
 const sku=catalog.variants.find(v=>v.id===data.sku);if(!sku||!methods.has(data.method))error('INVALID_INPUT');
 const buyer=text(data.buyer,100);
 const card=one(sql,'SELECT id FROM cards WHERE sku=? AND order_id IS NULL ORDER BY created,id LIMIT 1',sku.id);if(!card)error('NO_STOCK');
 const id=randomUUID();sql.exec("INSERT INTO shop_orders(id,sku,buyer,cents,method,status,created) VALUES(?,?,?,?,?,'pending',?)",id,sku.id,buyer,sku.cents,data.method,Date.now());sql.exec('UPDATE cards SET order_id=? WHERE id=? AND order_id IS NULL',id,card.id);return{id,status:'pending'};
}
function find(sql,id){const o=one(sql,'SELECT * FROM shop_orders WHERE id=?',text(id,64));if(!o)error('ORDER_NOT_FOUND');return o;}
export function confirmOrder(sql,data){const o=find(sql,data.id);const receipt=text(data.receipt,200);if(data.checked!==true||data.cents!==o.cents||data.method!==o.method)error('CHECK_PAYMENT');if(['paid','delivered'].includes(o.status)){if(receipt!==o.receipt)error('RECEIPT_MISMATCH');return{id:o.id,status:o.status};}if(o.status!=='pending')error('INVALID_STATUS');if(one(sql,'SELECT id FROM shop_orders WHERE method=? AND receipt=?',o.method,receipt))error('DUPLICATE_RECEIPT');if(!one(sql,'SELECT id FROM cards WHERE order_id=? AND sku=?',o.id,o.sku))error('NO_STOCK');sql.exec("UPDATE shop_orders SET status='paid',receipt=?,confirmed=? WHERE id=?",receipt,Date.now(),o.id);return{id:o.id,status:'paid'};}
export function cancelOrder(sql,data){const o=find(sql,data.id);if(data.checked!==true||o.status!=='pending')error('INVALID_STATUS');sql.exec('UPDATE cards SET order_id=NULL WHERE order_id=?',o.id);sql.exec("UPDATE shop_orders SET status='cancelled' WHERE id=?",o.id);return{id:o.id,status:'cancelled'};}
export function getCard(sql,data,key){const o=find(sql,data.id);if(!['paid','delivered'].includes(o.status))error('NOT_PAID');const row=one(sql,'SELECT cipher FROM cards WHERE order_id=? AND sku=?',o.id,o.sku);if(!row)error('NO_STOCK');const b=Buffer.from(row.cipher,'base64');const d=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return{id:o.id,card:Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8')};}
export function markSent(sql,data){const o=find(sql,data.id);if(data.checked!==true||!['paid','delivered'].includes(o.status))error('INVALID_STATUS');sql.exec("UPDATE shop_orders SET status='delivered',delivered=COALESCE(delivered,?) WHERE id=?",Date.now(),o.id);return{id:o.id,status:'delivered'};}

 // Count the actual card rows, not orders. A reserved card is removed from sellable stock once.
 export function inventoryCounts(sql,catalog){
  const rows=sql.exec("SELECT c.sku,COUNT(*) AS total,SUM(CASE WHEN c.order_id IS NULL THEN 1 ELSE 0 END) AS available,SUM(CASE WHEN o.status='pending' THEN 1 ELSE 0 END) AS reserved,SUM(CASE WHEN o.status='paid' THEN 1 ELSE 0 END) AS paid,SUM(CASE WHEN o.status='delivered' THEN 1 ELSE 0 END) AS delivered FROM cards c LEFT JOIN shop_orders o ON c.order_id=o.id AND c.sku=o.sku GROUP BY c.sku").toArray();
  const counts=new Map(rows.map(r=>[r.sku,r]));
  return catalog.variants.map(v=>{
   const r=counts.get(v.id)||{},total=r.total||0,stock=r.available||0,reserved=r.reserved||0,paid=r.paid||0,delivered=r.delivered||0;
   return {...v,stock,total,reserved,paid,delivered,anomaly:total-stock-reserved-paid-delivered};
  });
 }
