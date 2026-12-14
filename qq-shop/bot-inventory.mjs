import {shopReply} from './bot-menu.mjs';
const url='https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/availability';
export async function readAvailability({token,fetcher=fetch}={}){
 if(!token)throw Error('NO_AVAILABILITY_TOKEN');
 const r=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(5000)}),d=await r.json();
 if(!r.ok||!d.ok||!Array.isArray(d.items)||d.items.length>100||d.items.some(x=>!x||typeof x.id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(x.id)||typeof x.name!=='string'||!x.name.trim()||x.name.length>80||/[\r\n]/.test(x.name)||!Number.isSafeInteger(x.cents)||x.cents<=0||typeof x.available!=='boolean')||new Set(d.items.map(x=>x.id)).size!==d.items.length)throw Error('BAD_AVAILABILITY');
 return d.items.map(({id,name,cents,available})=>({id,name,cents,available}));
}
export function renderInventory(items,{paymentEnabled=false}={}){
 return ['QQ等级加速 · 商品菜单',...items.map((x,i)=>(i+1)+'. '+x.name+'：¥'+(x.cents/100).toFixed(2)+' · '+(x.available?'有库存':'暂时缺货')),items.length?'回复商品编号选择，例如：1。':'暂无商品。','回复“购买”刷新列表。','可选：发送“登记QQ”登记售后联系方式。',(paymentEnabled?'仅支持支付宝，以系统返回的付款链接为准。未付款可发送“取消支付”。':'暂未开放自助付款，请勿提前付款。')].join('\n');
}
export async function inventoryReply(message,{token,fetcher=fetch,onItems=()=>{}}={}){
 const text=String(message||'').trim();
 if(!/^(商品|套餐|价格|库存|菜单|月卡|季卡|半年卡|年卡)$/.test(text)||!token)return shopReply(text);
 try{const items=await readAvailability({token,fetcher});onItems(items);return renderInventory(items);}
 catch{return shopReply(text)+'\n实时库存暂时无法查询。';}
}
