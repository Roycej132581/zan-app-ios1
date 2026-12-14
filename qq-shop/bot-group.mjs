import {readAvailability} from './bot-inventory.mjs';
// Group responses contain public product information only.
export async function groupMenuReply(message,{token,fetcher=fetch,mentioned=false}={}){
 const t=String(message||'').trim().replace(/^<@!?[A-Za-z0-9_-]+>\s*/,'').trim();
 if(/^(购买|商品|套餐|价格|库存|菜单)$/.test(t)){
  try{const items=await readAvailability({token,fetcher});return ['QQ等级加速 · 商品菜单',...items.map((x,i)=>(i+1)+'. '+x.name+'：¥'+(x.cents/100).toFixed(2)+' · '+(x.available?'有库存':'暂时缺货')),'请私聊机器人发送“购买”，选择商品并付款。卡密仅在私聊领取。'].join('\n');}
  catch{return '商品暂时无法查询，请私聊机器人发送“购买”重试。';}
 }
 if(mentioned&&/^(购买|领取卡密|我的订单|订单查询|取消支付|取消订单|登记QQ|删除QQ登记|支付宝)/i.test(t))return '为了保护订单和卡密，请私聊机器人发送相应指令。';
 return null;
}
