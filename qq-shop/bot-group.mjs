import {readAvailability} from './bot-inventory.mjs';
// Group responses contain public product information only.
export async function groupMenuReply(message,{token,fetcher=fetch,mentioned=false}={}){
 const entry=process.env.SHOP_WEB_URL==='https://qq.qqniu.cn'?'自助购买及提卡：https://qq.qqniu.cn':'商城暂未开放，请勿付款。';
 const t=String(message||'').trim().replace(/^<@!?[A-Za-z0-9_-]+>\s*/,'').trim();
 if(/^(购买|商品|套餐|价格|库存|菜单)$/.test(t)){
  try{const items=await readAvailability({token,fetcher});return ['QQ等级加速 · 商品菜单',...items.map((x,i)=>(i+1)+'. '+x.name+'：¥'+(x.cents/100).toFixed(2)+' · '+(x.available?'有库存':'暂时缺货')),entry,'请勿在群内发送取件码、卡密或订单信息。'].join('\n');}
  catch{return '商品暂时无法查询，请稍后重新发送“购买”。';}
 }
 if(mentioned)return entry+' 请勿在群里发送私人信息。';
 return null;
}
