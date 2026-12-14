import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
export const methods=Object.freeze({wechat:'微信支付',alipay:'支付宝',qqwallet:'QQ钱包'});
export function loadPaymentImages(privateDir){
 const data=JSON.parse(readFileSync(join(privateDir,'payments.json'),'utf8'));
 if(data.appid!=='1906469503'||data.mode!=='manual_review')throw Error('INVALID_PAYMENT_CONFIG');
 const result=new Map();
 for(const [id,label] of Object.entries(methods)){
  const entry=data.images?.[id];
  if(!entry||entry.file!==id+'.jpeg'||typeof entry.sha256!=='string'||!/^[a-f0-9]{64}$/.test(entry.sha256))throw Error('INVALID_IMAGE_CONFIG');
  const bytes=readFileSync(join(privateDir,entry.file));
  if(bytes.length<4||bytes.length>2_000_000||bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217||createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw Error('INVALID_IMAGE');
  result.set(id,{label,bytes});
 }
 return result;
}
// Only call with an order loaded by the trusted backend for its verified QQ buyer.
// The image is private until the operator enables the shop; sending is handled by the QQ transport adapter.
export function paymentInstructions(order,images,{enabled=false}={}){
 if(!enabled)throw Error('PAYMENTS_DISABLED');
 if(!order||!['pending','review'].includes(order.status)||!Number.isSafeInteger(order.cents)||order.cents<=0||typeof order.id!=='string'||!/^[a-f0-9-]{36}$/.test(order.id))throw Error('INVALID_ORDER');
 const image=images.get(order.method);if(!image)throw Error('PAYMENT_NOT_CONFIGURED');
 return {orderId:order.id,method:order.method,mime:'image/jpeg',image:Buffer.from(image.bytes),text:'订单号：'+order.id+'\n应付金额：¥'+(order.cents/100).toFixed(2)+'\n支付方式：'+image.label+'\n请确认收款方及金额后支付。付款后提交订单号供人工核对，实际到账后分配卡密。不要发送密码或验证码。'};
}
