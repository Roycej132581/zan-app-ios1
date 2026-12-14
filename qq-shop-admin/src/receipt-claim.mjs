import {createHmac,timingSafeEqual} from 'node:crypto';
import {status,claim} from './requests.mjs';
import {gatewayOrder} from './payments.mjs';
const fail=code=>{throw Error(code)};
export const receiptConfigured=e=>['api_trade_no','channel_trade_no','alipay_trade_no'].includes(e.SHOP_ALIPAY_RECEIPT_FIELD)&&e.SHOP_ALIPAY_RECEIPT_VERIFIED==='true';
export const validReceipt=v=>typeof v==='string'&&/^[0-9]{16,64}$/.test(v);
export function initReceipt(db){db.exec('CREATE TABLE IF NOT EXISTS web_receipt_checks(buyer_key TEXT PRIMARY KEY,checked INTEGER NOT NULL)')}
export async function receiptClaim({db,transaction,key,client,openid,receipt,now=Date.now}){
 if(typeof openid!=='string'||!/^web_[a-f0-9]{64}$/.test(openid)||!validReceipt(receipt))fail('INVALID_INPUT');
 const row=transaction(()=>{
  const rows=status(db,openid,key);
  if(rows.length!==1||rows[0].method!=='alipay'||!rows[0].order_id||!['paid','delivered'].includes(rows[0].order_status))fail('RECEIPT_NOT_READY');
  const item=rows[0],p=gatewayOrder(db,item.order_id);
  if(!p||p.state!=='paid'||p.request_id!==item.id||p.cents!==item.cents||!p.trade_no)fail('RECEIPT_NOT_READY');
  const k=createHmac('sha256',key).update('web-receipt:'+openid).digest('hex'),t=now();
  const prior=db.exec('SELECT checked FROM web_receipt_checks WHERE buyer_key=?',k).toArray()[0];
  if(prior&&t-prior.checked<10000)fail('RECEIPT_RATE_LIMIT');
  db.exec('INSERT INTO web_receipt_checks(buyer_key,checked) VALUES(?,?) ON CONFLICT(buyer_key) DO UPDATE SET checked=excluded.checked',k,t);
  return {item,p};
 });
 const proof=await client.lookupOrder({id:row.p.order_id,cents:row.p.cents,tradeNo:row.p.trade_no});
 if(proof.id!==row.p.order_id||proof.tradeNo!==row.p.trade_no||proof.cents!==row.p.cents||proof.status!=='1')fail('RECEIPT_NOT_READY');
 if(!validReceipt(proof.alipayTradeNo))fail('RECEIPT_FIELD_UNAVAILABLE');
 const a=Buffer.from(receipt),b=Buffer.from(proof.alipayTradeNo);
 if(a.length!==b.length||!timingSafeEqual(a,b))fail('RECEIPT_MISMATCH');
 return transaction(()=>claim(db,{openid,id:row.item.id},key));
}
