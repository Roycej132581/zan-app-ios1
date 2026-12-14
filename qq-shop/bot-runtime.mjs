import {monitorReporter} from './bot-monitor.mjs';
import {run} from './bot-session.mjs';
import {groupMenuReply} from './bot-group.mjs';
import {customerReply} from './bot-requests.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {lookup} from 'node:dns/promises';
export function safeFailure(error){
 const code=error?.message;
 return typeof code==='string'&&/^(?:(?:TOKEN|DISCOVERY)_(?:TIMEOUT|DNS|REFUSED|RESET|UNREACHABLE|NETWORK|INVALID_RESPONSE|REJECTED|HTTP_[1-5][0-9]{2})|INVALID_GATEWAY|SOCKET_ERROR|SOCKET_CLOSE_[0-9]{1,4}|READY_TIMEOUT|HEARTBEAT_TIMEOUT|INVALID_HELLO|GATEWAY_RECONNECT_[79]|PROTOCOL_ERROR)$/.test(code)?code:'UNCLASSIFIED';
}
// One bounded, credential-free diagnostic per process. No response bodies, IPs or secrets logged.
export async function networkCheck({resolve=lookup,fetcher=fetch,log=console.log}={}){
 const targets=[
 ['QQ_API','https://api.bot.qq.com/app/getAppAccessToken'],
 ['QQ_AUTH','https://bots.qq.com/app/getAppAccessToken'],
 ['SHOP_ADMIN','https://niuniu-qq-shop-admin.roycej132.workers.dev/health']
 ];
 await Promise.all(targets.map(async ([name,url])=>{
 let timer;
 try{
 await Promise.race([resolve(new URL(url).hostname),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('TIMEOUT')),5000)})]);
 log('Network diagnostic '+name+' DNS_OK');
 }catch(e){log('Network diagnostic '+name+' DNS_'+(e?.message==='TIMEOUT'?'TIMEOUT':'FAILED'));}
 finally{clearTimeout(timer)}
 try{
 const r=await fetcher(url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(15000)});
 log('Network diagnostic '+name+' HTTPS_HTTP_'+r.status);
 try{await r.body?.cancel()}catch{}
 }catch(e){
 const c=e?.cause?.code;
 const result=e?.name==='TimeoutError'||c==='UND_ERR_CONNECT_TIMEOUT'?'TIMEOUT':c==='ENOTFOUND'||c==='EAI_AGAIN'?'DNS':c==='ECONNREFUSED'?'REFUSED':c==='ECONNRESET'?'RESET':c==='ENETUNREACH'||c==='EHOSTUNREACH'?'UNREACHABLE':typeof c==='string'&&/^(ERR_TLS_|CERT_|UNABLE_TO_VERIFY_|SELF_SIGNED_)/.test(c)?'TLS':'NETWORK';
 log('Network diagnostic '+name+' HTTPS_'+result);
 }
 }));
}
export async function supervise({signal,session=run,sleep=wait,log=console.log,config,maxCycles=Infinity,diagnose=networkCheck}){
 let failures=0,cycles=0,checked=false;
 while(!signal?.aborted&&cycles<maxCycles){cycles++;let success=false;try{
 const r=await session({...config,signal,durationMs:3300000,log});
 if(signal?.aborted)break;success=!!r.ready;if(success){failures=0;log('Gateway session completed; renewing official token');}
 }catch(error){if(signal?.aborted)break;const code=safeFailure(error);log('Gateway session interrupted: '+code+'; reconnect scheduled');if(!checked&&/^(TOKEN|DISCOVERY)_(TIMEOUT|DNS|REFUSED|RESET|UNREACHABLE|NETWORK)$/.test(code)){checked=true;try{await diagnose({log})}catch{log('Network diagnostic unavailable')}}}
 if(signal?.aborted||cycles>=maxCycles)break;
 if(!success)failures=Math.min(failures+1,6);
 const delay=success?1000:Math.min(60000,1000*2**failures);
 try{await sleep(delay,undefined,{signal});}catch{if(signal?.aborted)break;throw Error('RETRY_INTERRUPTED')}
 }return {cycles};
}
export function configuration(env){
 const secret=env.SHOP_QQ_BOT_SECRET?.trim(),availabilityToken=env.SHOP_BOT_AVAILABILITY_TOKEN?.trim(),requestToken=env.SHOP_BOT_REQUEST_TOKEN?.trim(),supportToken=env.SHOP_BOT_SUPPORT_TOKEN?.trim();
 if(!secret||![availabilityToken,requestToken,supportToken].every(t=>/^[a-f0-9]{64}$/.test(t||'')))throw Error('MISSING_RUNTIME_CONFIGURATION');
 // Separate scoped delivery token; no merchant or inventory encryption keys in bot runtime.
 const deliveryToken=env.SHOP_BOT_DELIVERY_TOKEN?.trim();
 const deliveryEnabled=env.SHOP_QQ_DELIVERY_ENABLED==='true'&&env.SHOP_PAYMENT_VERIFIED==='true'&&/^[a-f0-9]{64}$/.test(deliveryToken||'');
 return {secret,...monitorReporter({token:env.SHOP_BOT_MONITOR_TOKEN,mode:'production'}),groupPickupToken:env.SHOP_GROUP_WEB_ENABLED==='true'&&env.SHOP_GROUP_PAID_REPLY_ENABLED==='true'?requestToken:undefined,groupReply:(message,context)=>groupMenuReply(message,{...context,token:availabilityToken,webEnabled:env.SHOP_GROUP_WEB_ENABLED==='true'}),reply:(message,openid)=>customerReply(message,openid,{availabilityToken,requestToken,supportToken,paymentEnabled:env.SHOP_PAYMENT_ENABLED==='true'&&env.SHOP_PAYMENT_VERIFIED==='true',deliveryEnabled,deliveryToken})};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const stop=new AbortController();for(const s of ['SIGINT','SIGTERM'])process.once(s,()=>stop.abort());try{await supervise({signal:stop.signal,config:configuration(process.env)});}catch{console.error('Runtime configuration or supervision failed');process.exitCode=1;}}
