export async function supportReply(message,openid,{supportToken,fetcher=fetch}={}){
 const t=String(message||'').trim();if(/^(客服|帮助|使用说明)$/.test(t))return '牛牛客服中心\n商品：查看套餐及库存\n我的订单：查询购买申请\n联系客服 订单／卡密／使用／其他：提交工单\n客服回复：查询处理结果\n请勿发送账号密码、验证码或完整付款凭证。';
 const m=/^联系客服\s+(订单|卡密|使用|其他)$/.exec(t),status=/^(客服回复|我的工单)$/.test(t);if(!m&&!status)return null;
 if(!supportToken||typeof openid!=='string')return '客服服务尚未连接。';
 try{const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/'+(m?'support':'support-status'),{method:'POST',headers:{Authorization:'Bearer '+supportToken,'Content-Type':'application/json'},body:JSON.stringify(m?{openid,topic:m[1]}:{openid}),redirect:'error',signal:AbortSignal.timeout(5000)});const d=await r.json();if(!r.ok||!d.ok)throw Error('SUPPORT_FAILED');
 const fmt=x=>x.topic+'｜'+(x.state==='answered'?'已回复：'+x.answer:'待回复')+'\n工单编号：'+x.id;
 return m?'客服工单：\n'+fmt(d.item)+'\n发送“客服回复”查看。':d.items.length?d.items.map(fmt).join('\n\n'):'暂无客服工单。';
 }catch{return '客服暂时无法连接，请稍后再查询。';}
}
