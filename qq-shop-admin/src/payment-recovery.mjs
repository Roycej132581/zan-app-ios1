// Accept only bounded GET or form POST callbacks. Do not merge ambiguous sources.
export async function callbackParams(req){
 const url=new URL(req.url);
 if(req.method==='GET'){if(url.search.length>8192)throw Error('TOO_LARGE');return url.search.slice(1)}
 if(req.method!=='POST'||url.search)throw Error('INVALID_NOTIFICATION');
 if((req.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase()!=='application/x-www-form-urlencoded')throw Error('INVALID_CONTENT_TYPE');
 const reader=req.body?.getReader();if(!reader)throw Error('INVALID_NOTIFICATION');
 let n=0;const parts=[];
 while(true){const r=await reader.read();if(r.done)break;n+=r.value.length;if(n>8192){await reader.cancel();throw Error('TOO_LARGE')}parts.push(r.value)}
 return Buffer.concat(parts).toString('utf8');
}
export async function reconcileBatch(db,service,now=Date.now){
 const t=now();
 // Oldest checked first, including ambiguous creates. No cancellation or order creation.
 const rows=db.exec("SELECT g.order_id FROM gateway_payments g LEFT JOIN payment_reconcile_checks c ON c.order_id=g.order_id WHERE g.state IN ('creating','review','pending') AND g.created<=? AND COALESCE(c.checked,0)<=? ORDER BY COALESCE(c.checked,0),g.created LIMIT 3",t-30000,t-60000).toArray();
 let paid=0,failed=0;
 for(const row of rows){
  db.exec('INSERT INTO payment_reconcile_checks(order_id,checked) VALUES(?,?) ON CONFLICT(order_id) DO UPDATE SET checked=excluded.checked',row.order_id,t);
  try{const result=await service.reconcile(row.order_id);if(result.state==='paid')paid++}catch{failed++}
 }
 return {checked:rows.length,paid,failed};
}

 // Keep business errors out of Durable Object initialization gates. A failed callback must not reset the object.
export function serialQueue(limit=8){
 let tail=Promise.resolve(),pending=0;
 return fn=>{
  if(pending>=limit)return Promise.reject(Error('PILOT_BUSY'));
  pending++;
  const result=tail.then(fn);
  tail=result.then(()=>{pending--},()=>{pending--});
  return result;
 };
}

 // The caller supplies only rows returned by authenticated buyer status, never a chat-supplied order ID.
export async function reconcileOwned(db,service,items,now=Date.now){
 const t=now();
 for(const item of items){
  if(item.order_status!=='pending'||!item.order_id)continue;
  const row=db.exec("SELECT g.order_id FROM gateway_payments g LEFT JOIN payment_reconcile_checks c ON c.order_id=g.order_id WHERE g.order_id=? AND g.state IN ('creating','review','pending') AND g.created<=? AND COALESCE(c.checked,0)<=?",item.order_id,t-30000,t-60000).toArray()[0];
  if(!row)continue;
  db.exec('INSERT INTO payment_reconcile_checks(order_id,checked) VALUES(?,?) ON CONFLICT(order_id) DO UPDATE SET checked=excluded.checked',row.order_id,t);
  try{await service.reconcile(row.order_id)}catch{}
  return true;
 }
 return false;
}

 // Local checkout expiry is not a provider closure. Preserve settlement and inventory until verified closure.
 export const PAYMENT_WINDOW_MS=4*60*1000;
 export function markExpiredPaymentRequests(db,now=Date.now()){
  db.exec("INSERT OR IGNORE INTO payment_cancel_requests(order_id,requested) SELECT g.order_id,? FROM gateway_payments g JOIN shop_orders o ON o.id=g.order_id WHERE g.state IN ('creating','review','pending') AND o.status='pending' AND g.created<=?",now,now-PAYMENT_WINDOW_MS);
 }
