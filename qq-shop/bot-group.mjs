import {readAvailability} from './bot-inventory.mjs';
// Group responses contain public product information only.
export async function groupMenuReply(message,{token,fetcher=fetch,mentioned=false,webEnabled=false}={}){
 const t=String(message||'').trim().replace(/^<@!?[A-Za-z0-9_-]+>\s*/,'').trim();
 const web='https://niuniu-qq-shop-admin.roycej132.workers.dev/shop';
 const pickup=web+'/pickup';
 if(webEnabled&&/^(领取卡密|提取卡密|订单查询|我的订单)(?:\s.*)?$/.test(t))return '请打开网页填写私人订单提取ID：'+pickup+'\n请勿在群聊发送订单提取ID或卡密。';
 const selection=webEnabled?/^(?:购买\s*)?([1-9][0-9]{0,2})$/.exec(t):null;
 if(selection){try{const items=await readAvailability({token,fetcher}),x=items[Number(selection[1])-1];if(!x||!/^qq-level-[a-z-]{1,32}$/.test(x.id))return '商品编号无效，请发送“购买”查看菜单。';if(!x.available)return '该商品暂时缺货。';return x.name+'：¥'+(x.cents/100).toFixed(2)+'\n打开网页确认商品并付款：'+web+'/start?sku='+encodeURIComponent(x.id)+'\n付款前保存私人订单提取ID，付款后在 '+pickup+' 输入ID领取卡密。';}catch{return '暂时无法查询商品，请稍后重试。'}}
 if(/^(购买|商品|套餐|价格|库存|菜单)$/.test(t)){
  try{const items=await readAvailability({token,fetcher});return ['QQ等级加速 · 商品菜单',...items.map((x,i)=>(i+1)+'. '+x.name+'：¥'+(x.cents/100).toFixed(2)+' · '+(x.available?'有库存':'暂时缺货')),webEnabled?'回复“购买 1”等商品编号，或打开 '+web+'/start 自助购买。付款后在 '+pickup+' 输入私人订单提取ID领取卡密。':'请私聊机器人发送“购买”，选择商品并付款。卡密仅在私聊领取。'].join('\n');}
  catch{return '商品暂时无法查询，请私聊机器人发送“购买”重试。';}
 }
 if(mentioned)return webEnabled?'发送“购买”查看商品，领取卡密请打开 '+pickup+'，不要在群聊发送提取ID。':'为了保护订单和卡密，请私聊机器人发送相应指令。';
 return null;
}
