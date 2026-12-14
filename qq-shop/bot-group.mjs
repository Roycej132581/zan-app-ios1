import {readAvailability} from './bot-inventory.mjs';
// Group responses contain public product information only.
export async function groupMenuReply(message,{token,fetcher=fetch,mentioned=false,webEnabled=false}={}){
 const t=String(message||'').trim().replace(/^<@!?[A-Za-z0-9_-]+>\s*/,'').trim();
 const web='https://niuniu-qq-shop-admin.roycej132.workers.dev/shop',pickup=web+'/pickup';
 if(webEnabled&&/^(提卡|领卡|领取卡密|提取卡密|订单查询|我的订单)(?:\s.*)?$/.test(t))return '已付款请打开提卡网页：'+pickup+'\n在网页粘贴支付宝交易订单号，订单号和卡密都不要发群里。';
 const selection=webEnabled?/^(?:购买\s*)?([1-9][0-9]{0,2})$/.exec(t):null;
 if(selection){try{const items=await readAvailability({token,fetcher}),x=items[Number(selection[1])-1];if(!x||!/^qq-level-[a-z-]{1,32}$/.test(x.id))return '商品编号无效，请发送“购买”查看菜单。';if(!x.available)return '该商品暂时缺货。';return x.name+'：¥'+(x.cents/100).toFixed(2)+'\n打开网页确认商品并付款：'+web+'/start?sku='+encodeURIComponent(x.id)+'\n付款后到 '+pickup+' 提卡。在付款浏览器里打开并粘贴支付宝交易订单号。';}catch{return '暂时无法查询商品，请稍后重试。'}}
 if(/^(购买|商品|套餐|价格|库存|菜单)$/.test(t)){
  try{const items=await readAvailability({token,fetcher});return ['QQ等级加速 · 商品菜单',...items.map((x,i)=>(i+1)+'. '+x.name+'：¥'+(x.cents/100).toFixed(2)+' · '+(x.available?'有库存':'暂时缺货')),webEnabled?'回复“购买 1”等商品编号，或打开 '+web+'/start 自助购买。付款后打开 '+pickup+'，在网页粘贴支付宝交易订单号。':'请私聊机器人发送“购买”，选择商品并付款。卡密仅在私聊领取。'].join('\n');}
  catch{return '商品暂时无法查询，请私聊机器人发送“购买”重试。';}
 }
 if(mentioned)return webEnabled?'发送“购买”查看商品，领取卡密请打开 '+pickup+'，不要在群聊发送提取ID。':'为了保护订单和卡密，请私聊机器人发送相应指令。';
 return null;
}
