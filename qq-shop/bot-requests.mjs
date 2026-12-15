import {supportReply} from './bot-support.mjs';
import {deliveryReply} from './bot-delivery.mjs';
import {inventoryReply,readAvailability,renderInventory} from './bot-inventory.mjs';
const skus={'月卡':'qq-level-month','季卡':'qq-level-quarter','半年卡':'qq-level-half-year','半年':'qq-level-half-year','年卡':'qq-level-year'};
const methods={'支付宝':'alipay'};
const unavailablePayment=/^(?:微信|QQ钱包|QQ支付|购买\s*.+?\s*(?:微信|QQ钱包|QQ支付))$/i;
const names={'qq-level-month':'月卡','qq-level-quarter':'季卡','qq-level-half-year':'半年卡','qq-level-year':'年卡'};
const states={paid_waiting:'已付款待补货，请勿重复支付',requested:'待管理员审核',accepted:'已受理',rejected:'已拒绝',expired:'已过期',pending:'待付款（请勿提前付款）',paid:'已核实到账',delivered:'已发货',cancelled:'已取消'};
const format=(x,items=[])=>[(items.find(v=>v.id===x.sku)?.name||names[x.sku]||x.sku)+' ¥'+(x.cents/100).toFixed(2),(x.order_status==='pending'&&x.cancel_requested?'取消处理中':states[x.order_status||x.state])||'处理中','申请编号：'+x.id].join('｜');
const menus=new Map(),ttl=15*60*1000,maxMenus=1000;
function menuFor(id){const m=menus.get(id);if(m&&m.until>Date.now())return m;menus.delete(id);return null;}
function remember(id,items){
 if(typeof id!=='string'||!id||id.length>256)return;
 menus.delete(id);
 while(menus.size>=maxMenus)menus.delete(menus.keys().next().value);
 menus.set(id,{items,until:Date.now()+ttl,selected:null});
}
const paymentHint='仅支持支付宝。当前仅登记申请，请勿付款。';
function selection(item,paymentEnabled=false){return '已选择：'+item.name+' · ¥'+(item.cents/100).toFixed(2)+'\n请回复付款方式：支付宝。\n'+ (paymentEnabled?'仅支持支付宝，以实际返回的付款链接为准。':paymentHint);}
function pick(m,value){
 if(!m)return null;
 if(/^[1-9][0-9]{0,2}$/.test(value))return m.items[Number(value)-1]||null;
 const matches=m.items.filter(x=>x.name===value||x.id===skus[value]);return matches.length===1?matches[0]:null;
}
export async function customerReply(message,openid,{availabilityToken,requestToken,deliveryToken,deliveryEnabled=false,paymentEnabled=false,supportToken,fetcher=fetch}={}){
 const t=String(message||'').trim();
 const contact=/^登记QQ(?:\s+([1-9][0-9]{4,11}))?$/i.exec(t),remove=t==='删除QQ登记';
 if(contact||remove){
  if(contact&&!contact[1])return '可自愿登记本人QQ号供商家处理订单及售后，仅管理员可查看，不影响购买、付款及领卡。发送“登记QQ 你的QQ号码”即同意登记；发送“删除QQ登记”可撤回。无需提供密码或验证码。';
  if(!requestToken||typeof openid!=='string')return '登记服务暂不可用。';
  try{
   const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/contact',{method:'POST',headers:{Authorization:'Bearer '+requestToken,'Content-Type':'application/json'},body:JSON.stringify({openid,...(remove?{remove:true}:{qq:contact[1],consented:true})}),redirect:'error',signal:AbortSignal.timeout(5000)});
   const d=await r.json();
   if(!r.ok||!d.ok)return '登记操作暂未成功，请稍后重试。';
   return remove?'已删除QQ登记，订单归属不受影响。':'已登记QQ号，仅用于订单及售后。回复“购买”继续，发送“删除QQ登记”可撤回。';
  }catch{return '登记服务暂不可用。';}
 }
 if(/^登记QQ/i.test(t))return '请发送“登记QQ”查看登记说明，或按提示填写正确的QQ号。';
 const cancel=/^(?:取消支付|取消订单)(?:\s+([a-f0-9-]{36}))?$/.exec(t);
 if(cancel){
  if(!requestToken||typeof openid!=='string')return '取消服务暂不可用，请联系客服。';
  try{
   const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/cancel',{method:'POST',headers:{Authorization:'Bearer '+requestToken,'Content-Type':'application/json'},body:JSON.stringify({openid,...(cancel[1]?{id:cancel[1]}:{})}),redirect:'error',signal:AbortSignal.timeout(10000)});
   const d=await r.json();
   if(!r.ok||!d.ok)return d.error==='ORDER_NOT_FOUND'?'没有找到您本人可取消的订单。':d.error==='INVALID_STATUS'?'已付款或已结束的订单不能直接取消，请联系客服。':'取消暂未成功，请稍后查询。';
   menus.delete(openid);
   return d.state==='cancelled'?'已取消您的购买申请。回复“购买”可重新选购。':'已申请取消支付，订单状态：取消处理中。请不要再使用原付款链接。待支付平台确认后由系统或客服完成关单。回复“我的订单”查询。';
  }catch{return '取消结果暂未确认，请回复“我的订单”查询。';}
 }
 const support=await supportReply(t,openid,{supportToken,fetcher});if(support!==null)return support;
 const claim=await deliveryReply(t,openid,{deliveryToken,fetcher,enabled:deliveryEnabled});if(claim!==null)return claim;
 const inv={token:availabilityToken,fetcher,onItems:items=>remember(openid,items)};
 const refresh=async()=>{try{const items=await readAvailability(inv);remember(openid,items);return renderInventory(items,{paymentEnabled});}catch{return '商品列表暂时无法查询，请稍后回复“购买”。请勿提前付款。';}};
 if(unavailablePayment.test(t))return '该支付方式暂未开放，请回复“支付宝”。';
 const direct=/^购买\s*(.+?)\s*(支付宝)$/i.exec(t);
 const isStatus=/^(我的订单|订单|订单查询|我的申请)$/.test(t);
 const isMenu=/^(商品|套餐|价格|库存|菜单|购买)$/.test(t);
 if(isMenu){if(availabilityToken)return refresh();return '请选择套餐及付款方式。\n例如：购买 月卡 支付宝\n'+paymentHint+'\n发送“购买”查看套餐。';}
 let sku,method,m=menuFor(openid),selected;
 if(direct){
  const value=direct[1].trim();
  method=Object.keys(methods).find(k=>k.toLowerCase()===direct[2].toLowerCase());
  selected=pick(m,value);
  if(!selected&&availabilityToken){
   if(/^\d+$/.test(value))return '商品编号无效或菜单已过期，请重新选择。\n'+await refresh();
   try{const items=await readAvailability(inv);remember(openid,items);m=menuFor(openid);selected=pick(m,value);}catch{return '暂时无法核实商品，请回复“购买”重试。';}
  }
  sku=selected?.id||(!availabilityToken?skus[value]:undefined);
  if(!sku)return '未找到对应商品，请回复“购买”重新选择。';
 }else if(Object.hasOwn(methods,t)){
  if(!m?.selected)return '请先回复“购买”查看列表，再选择商品编号。';
  selected=m.selected;sku=selected.id;method=t;
 }else if(!isStatus){
  const value=t.replace(/^购买\s*/,'').trim();
  const isNumber=/^\d+$/.test(value);
  if(isNumber||m&&pick(m,value)||Object.hasOwn(skus,value)||t.startsWith('购买')){
   if(!m){return '请先查看最新商品菜单，再回复编号。\n'+await refresh();}
   selected=pick(m,value);
   m.selected=null;
   if(!selected)return '未找到该商品编号，请回复“购买”刷新。';
   if(!selected.available)return '该商品暂时缺货，请选择其他商品。';
   m.selected=selected;return selection(selected,paymentEnabled);
  }
  return inventoryReply(t,inv);
 }
 if(!requestToken||typeof openid!=='string')return '申请服务暂未连接，请勿提前付款。';
 if(!isStatus&&selected){
  try{
   const current=(await readAvailability(inv)).find(x=>x.id===selected.id);
   if(!current||current.name!==selected.name||current.cents!==selected.cents){menus.delete(openid);return '商品信息已更新，请重新选择。\n'+await refresh();}
   if(!current.available)return '该商品暂时缺货，未创建申请，请勿付款。';
  }catch{return '暂时无法核实商品，请稍后重新选择。';}
 }
 if(!isStatus&&method==='支付宝'&&paymentEnabled){
  if(!selected)return '请先刷新商品列表，确认价格后再购买。';
  try{
   const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/checkout',{method:'POST',headers:{Authorization:'Bearer '+requestToken,'Content-Type':'application/json'},body:JSON.stringify({openid,sku,cents:selected.cents}),redirect:'error',signal:AbortSignal.timeout(15000)});
   const d=await r.json();
   if(!r.ok||!d.ok){if(d.error==='NO_STOCK')return '该商品暂时缺货。';if(d.error==='PRICE_CHANGED')return '商品价格已变更，请重新选择。';if(d.error==='PAYMENT_PAUSED'||d.error==='PAYMENT_DISABLED')return '在线付款暂时关闭，请勿提前付款。';if(d.error==='EXISTING_REQUEST')return '已有未完成订单，请发送“我的订单”或“取消支付”处理。';return '在线付款暂不可用，请勿付款。';}
   if(d.state!=='pending'||!d.payUrl||d.cents!==selected.cents)return '订单正在核对中，请勿重复付款。请联系客服。';
   const u=new URL(d.payUrl);if(u.origin!=='https://pay.336sc.cn'||u.username||u.password||u.hash||u.search||!/^\/cashier\/[A-Za-z0-9_-]{1,64}$/.test(u.pathname))return '付款链接异常，请联系客服。';
   if(m)m.selected=null;
   return '支付宝付款订单：\n'+selected.name+' · ¥'+(d.cents/100).toFixed(2)+'\n订单编号：'+d.requestId+'\n付款链接：'+u.href+'\n到账后请发送“我的订单”查询。请在下单后1分钟内付款；超时系统申请取消。未付款也可发送“取消支付”。'+(deliveryEnabled?'确认到账后发送“领取卡密 '+d.requestId+'”。':'当前自动发卡尚未开放。');
  }catch{return '付款订单暂时无法确认，请勿重复付款，联系客服核对。';}
 }
 try{
  const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/'+(isStatus?'status':'request'),{method:'POST',headers:{Authorization:'Bearer '+requestToken,'Content-Type':'application/json'},body:JSON.stringify(isStatus?{openid}:{openid,sku,method:methods[method]}),redirect:'error',signal:AbortSignal.timeout(5000)});
  const d=await r.json();if(!r.ok||!d.ok){if(d.error==='NO_STOCK')return '该套餐暂时缺货，未创建申请，请勿付款。';throw Error('REQUEST_FAILED');}
  const items=m?.items||[];
  if(!isStatus){if(m)m.selected=null;return '购买申请记录：\n'+format(d.item,items)+'\n这不是付款凭证，请勿提前付款。发送“我的订单”查看。';}
  return (d.items.length?d.items.map(x=>format(x,items)+(deliveryEnabled&&['paid','delivered'].includes(x.order_status)?'\n领取卡密 '+x.id:'')).join('\n'):'暂无申请或订单。')+'\n请勿提前付款。';
 }catch{return '申请服务暂时不可用，请稍后再查询，不要提前付款。';}
}
