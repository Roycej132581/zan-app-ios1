import {supportReply} from './bot-support.mjs';
import {deliveryReply} from './bot-delivery.mjs';
import {inventoryReply} from './bot-inventory.mjs';
const skus={'月卡':'qq-level-month','季卡':'qq-level-quarter','半年卡':'qq-level-half-year','半年':'qq-level-half-year','年卡':'qq-level-year'};
const methods={'微信':'wechat','支付宝':'alipay','QQ钱包':'qqwallet'};
const names={'qq-level-month':'月卡','qq-level-quarter':'季卡','qq-level-half-year':'半年卡','qq-level-year':'年卡'};
const states={requested:'待管理员审核',accepted:'已受理',rejected:'已拒绝',expired:'已过期',pending:'待付款（请勿提前付款）',paid:'已核实到账',delivered:'已发货',cancelled:'已取消'};
const format=x=>[names[x.sku]+' ¥'+(x.cents/100).toFixed(2),states[x.order_status||x.state]||'处理中','申请编号：'+x.id].join('｜');
export async function customerReply(message,openid,{availabilityToken,requestToken,deliveryToken,deliveryEnabled=false,supportToken,fetcher=fetch}={}){
 const t=String(message||'').trim();
 const support=await supportReply(t,openid,{supportToken,fetcher});if(support!==null)return support;
 const claim=await deliveryReply(t,openid,{deliveryToken,fetcher,enabled:deliveryEnabled});if(claim!==null)return claim;
 const m=/^购买\s*(月卡|季卡|半年卡|半年|年卡)\s*(微信|支付宝|QQ钱包)$/i.exec(t);
 const isStatus=/^(我的订单|订单|订单查询|我的申请)$/.test(t);
 if(!m&&!isStatus){if(/^购买$/.test(t))return '请选择套餐及付款方式。\n例如：购买 月卡 微信\n月卡5元／季卡12元／半年卡22元／年卡45元。\n支持微信、支付宝、QQ钱包。当前仅登记申请，请勿付款。\n发送“我的订单”查看自己的申请。';return inventoryReply(t,{token:availabilityToken,fetcher});}
 if(!requestToken||typeof openid!=='string')return '申请服务暂未连接，请勿提前付款。';
 try{const method=m?Object.keys(methods).find(k=>k.toLowerCase()===m[2].toLowerCase()):null;const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/'+(m?'request':'status'),{method:'POST',headers:{Authorization:'Bearer '+requestToken,'Content-Type':'application/json'},body:JSON.stringify(m?{openid,sku:skus[m[1]],method:methods[method]}:{openid}),redirect:'error',signal:AbortSignal.timeout(5000)});const d=await r.json();if(!r.ok||!d.ok){if(d.error==='NO_STOCK')return '该套餐暂时缺货，未创建申请，请勿付款。';throw Error('REQUEST_FAILED');}
 if(m)return '购买申请记录：\n'+format(d.item)+'\n这不是付款凭证，请勿提前付款。发送“我的订单”查看。';
 return (d.items.length?d.items.map(format).join('\n'):'暂无申请或订单。')+'\n请勿提前付款。';
 }catch{return '申请服务暂时不可用，请稍后再查询，不要提前付款。';}
}
