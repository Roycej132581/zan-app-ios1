// The bot keeps the QQ group and reply message locally. The Worker only sees an opaque handle.
export const validGroupRef=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const replyWindow=270000;
export function initGroupPickup(db){
 db.exec('CREATE TABLE IF NOT EXISTS web_group_pickup(ref TEXT PRIMARY KEY,order_id TEXT NOT NULL UNIQUE,created INTEGER NOT NULL)');
}
export function linkGroupPickup(db,ref,orderId,now=Date.now()){
 if(!validGroupRef(ref)||typeof orderId!=='string'||! /^[a-f0-9-]{36}$/.test(orderId))return;
 db.exec('DELETE FROM web_group_pickup WHERE created<?',now-replyWindow);
 db.exec('INSERT OR IGNORE INTO web_group_pickup(ref,order_id,created) VALUES(?,?,?)',ref,orderId,now);
}
export function paidGroupPickup(db,refs,now=Date.now()){
 if(!Array.isArray(refs)||refs.length>25||refs.some(x=>!validGroupRef(x)))throw Error('INVALID_INPUT');
 const ready=[];
 for(const ref of new Set(refs)){
  const row=db.exec("SELECT r.ref FROM web_group_pickup r JOIN shop_orders o ON o.id=r.order_id JOIN gateway_payments p ON p.order_id=o.id WHERE r.ref=? AND r.created>=? AND o.method='alipay' AND o.status IN ('paid','delivered') AND p.state='paid'",ref,now-replyWindow).toArray()[0];
  if(row)ready.push(ref);
 }
 return ready;
}
