import {readAvailability} from './bot-inventory.mjs';
// Group responses contain public product information only.
export async function groupMenuReply(message,{token,fetcher=fetch,mentioned=false}={}){
 const entry=process.env.SHOP_WEB_URL==='https://qq.qqniu.cn'?[
  'https://qq.qqniu.cn/',
  '📢 请复制上方网址到手机浏览器打开。',
  '🍎 iPhone 请使用 Safari 浏览器。',
  '✅ 自助购买 · 自动发卡 · 订单查询'
 ].join('\n'):'商城暂未开放，请勿付款。';
 const t=String(message||'').trim().replace(/^<@!?[A-Za-z0-9_-]+>\s*/,'').trim();
 if(/^(购买|商品|套餐|价格|库存|菜单)$/.test(t)){
  try{const items=await readAvailability({token,fetcher});return ['🐮 牛哞哞自助商城','',...items.map((x,i)=>(i+1)+'. '+x.name+'：¥'+(x.cents/100).toFixed(2)+' · '+(x.available?'有库存':'暂时缺货')),'',entry,'','请勿在群内发送取件码、卡密或订单信息。'].join('\n');}
  catch{return '商品暂时无法查询，请稍后重新发送“购买”。';}
 }
 if(mentioned)return '🐮 牛哞哞自助商城\n'+entry+'\n请勿在群里发送取件码、卡密或订单信息。';
 return null;
}
