export async function deliveryReply(message,openid,{deliveryToken,fetcher=fetch,enabled=false}={}){
 const t=String(message||'').trim();if(!/^领取卡密(?:\s|$)/.test(t))return null;
 if(!enabled)return '自动发卡尚未开放，请勿提前付款。';
 const m=/^领取卡密\s+([a-f0-9-]{36})$/.exec(t);if(!m)return '发送“我的订单”查询申请编号，再发送“领取卡密 申请编号”。';
 if(!deliveryToken||typeof openid!=='string')return '发卡服务暂未连接。';
 const data={openid,id:m[1]};
 async function call(path){const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/'+path,{method:'POST',headers:{Authorization:'Bearer '+deliveryToken,'Content-Type':'application/json'},body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(5000)});const d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'FAILED');return d;}
 try{const d=await call('claim');if(d.requestId!==m[1]||typeof d.card!=='string'||!d.card||d.card.length>2048)throw Error('INVALID_DELIVERY');return {content:'你的QQ等级加速卡密：\n'+d.card+'\n请妥善保管，不要转发给他人。',afterSent:async()=>{await call('delivered')}};}catch(e){if(e.message==='NOT_PAID')return '此订单尚未核实到账，不能领取卡密。';if(e.message==='ORDER_NOT_FOUND')return '未找到属于你的订单，请核对申请编号。';return '卡密暂时无法领取，请联系管理员。';}
}
