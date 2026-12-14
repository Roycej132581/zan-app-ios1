import {lookup} from 'node:dns/promises';
const checks = [
 ['QQ_AUTH','https://bots.qq.com/app/getAppAccessToken'],
 ['QQ_API','https://api.bot.qq.com/gateway/bot'],
 ['SHOP_ADMIN','https://niuniu-qq-shop-admin.roycej132.workers.dev/health']
];
async function check([name,url]){
 let timer;
 try{
 await Promise.race([lookup(new URL(url).hostname),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('DNS_TIMEOUT')),5000)})]);
 console.log(name+' DNS_OK');
 }catch{console.log(name+' DNS_FAILED');}
 finally{clearTimeout(timer)}
 try{
 const r=await fetch(url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(15000)});
 console.log(name+' HTTPS_HTTP_'+r.status);
 await r.body?.cancel();
 return true;
 }catch(e){const c=e?.cause?.code;console.log(name+' HTTPS_'+(e?.name==='TimeoutError'||c==='UND_ERR_CONNECT_TIMEOUT'?'TIMEOUT':c==='ENOTFOUND'||c==='EAI_AGAIN'?'DNS_FAILED':c==='ECONNREFUSED'?'REFUSED':c==='ECONNRESET'?'RESET':'NETWORK_FAILED'));return false;}
}
console.log('NIUNIU network probe: no credentials, no messages, one pass only');
const results=await Promise.all(checks.map(check));
console.log('PROBE_COMPLETE '+(results.every(Boolean)?'HTTPS_REACHABLE':'NETWORK_INCOMPLETE'));
console.log('An HTTP response confirms reachability, not authentication or WebSocket readiness.');
