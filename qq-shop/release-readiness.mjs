// Read-only runtime inspection; run inside the existing bot container. No tokens printed.
import {readFileSync} from 'node:fs';
const env=process.env;
const valid=n=>/^[a-f0-9]{64}$/.test(env[n]||'');
const source=readFileSync('/app/bot-requests.mjs','utf8');
const revision=source.includes("const methods={'支付宝':'alipay'}")&&source.includes('m.items[Number(value)-1]')?'NUMBERED_ALIPAY_ONLY':'UNKNOWN';
const result={revision,requestToken:valid('SHOP_BOT_REQUEST_TOKEN'),deliveryToken:valid('SHOP_BOT_DELIVERY_TOKEN'),monitorToken:valid('SHOP_BOT_MONITOR_TOKEN'),paymentEnabled:env.SHOP_PAYMENT_ENABLED==='true',deliveryEnabled:env.SHOP_QQ_DELIVERY_ENABLED==='true'};
console.log(JSON.stringify(result));
if(result.requestToken){
 try{
 const r=await fetch('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/status',{method:'POST',headers:{Authorization:'Bearer '+env.SHOP_BOT_REQUEST_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({openid:'niuniu-release-readiness-probe-v1'}),redirect:'error',signal:AbortSignal.timeout(10000)});
 const d=await r.json();console.log('SCOPED_STATUS_HTTP='+r.status+' OK='+Boolean(d.ok));
 }catch{console.log('SCOPED_STATUS_FAILED')}
}
