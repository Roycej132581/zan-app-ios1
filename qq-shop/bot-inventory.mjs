import {shopReply} from './bot-menu.mjs';
export async function inventoryReply(message,{token,fetcher=fetch}={}){
 const text=String(message||'').trim();
 if(!/^(商品|套餐|价格|库存|月卡|季卡|半年卡|年卡)$/.test(text)||!token)return shopReply(text);
 try{const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/availability',{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(5000)});const d=await r.json();
 if(!r.ok||!d.ok||!Array.isArray(d.items)||d.items.length!==4||d.items.some(x=>typeof x.name!=='string'||!Number.isSafeInteger(x.cents)||typeof x.available!=='boolean'))throw Error('BAD_AVAILABILITY');
 return ['QQ等级加速',...d.items.map(x=>x.name+'：¥'+(x.cents/100).toFixed(2)+' · '+(x.available?'有库存':'暂时缺货')),'暂未开放自助付款，请勿提前付款。'].join('\n');
 }catch{return shopReply(text)+'\n实时库存暂时无法查询。';}
}
