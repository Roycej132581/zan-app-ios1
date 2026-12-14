import {monitorReporter} from './bot-monitor.mjs';
import {run} from './bot-session.mjs';
import {customerReply} from './bot-requests.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
export function safeFailure(error){
 const code=error?.message;
 return typeof code==='string'&&/^(?:(?:TOKEN|DISCOVERY)_(?:TIMEOUT|DNS|REFUSED|RESET|UNREACHABLE|NETWORK|INVALID_RESPONSE|REJECTED|HTTP_[1-5][0-9]{2})|INVALID_GATEWAY|SOCKET_ERROR|SOCKET_CLOSE_[0-9]{1,4}|READY_TIMEOUT|HEARTBEAT_TIMEOUT|INVALID_HELLO|GATEWAY_RECONNECT_[79]|PROTOCOL_ERROR)$/.test(code)?code:'UNCLASSIFIED';
}
export async function supervise({signal,session=run,sleep=wait,log=console.log,config,maxCycles=Infinity}){
 let failures=0,cycles=0;
 while(!signal?.aborted&&cycles<maxCycles){cycles++;let success=false;try{
 const r=await session({...config,signal,durationMs:3300000,log});
 if(signal?.aborted)break;success=!!r.ready;if(success){failures=0;log('Gateway session completed; renewing official token');}
 }catch(error){if(signal?.aborted)break;log('Gateway session interrupted: '+safeFailure(error)+'; reconnect scheduled');}
 if(signal?.aborted||cycles>=maxCycles)break;
 if(!success)failures=Math.min(failures+1,6);
 const delay=success?1000:Math.min(60000,1000*2**failures);
 try{await sleep(delay,undefined,{signal});}catch{if(signal?.aborted)break;throw Error('RETRY_INTERRUPTED')}
 }return {cycles};
}
export function configuration(env){
 const secret=env.SHOP_QQ_BOT_SECRET?.trim(),availabilityToken=env.SHOP_BOT_AVAILABILITY_TOKEN?.trim(),requestToken=env.SHOP_BOT_REQUEST_TOKEN?.trim(),supportToken=env.SHOP_BOT_SUPPORT_TOKEN?.trim();
 if(!secret||![availabilityToken,requestToken,supportToken].every(t=>/^[a-f0-9]{64}$/.test(t||'')))throw Error('MISSING_RUNTIME_CONFIGURATION');
 // Never enable real fulfillment in this phase. No payment or card key needed by runtime.
 return {secret,...monitorReporter({token:env.SHOP_BOT_MONITOR_TOKEN,mode:'production'}),reply:(message,openid)=>customerReply(message,openid,{availabilityToken,requestToken,supportToken,deliveryEnabled:false})};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const stop=new AbortController();for(const s of ['SIGINT','SIGTERM'])process.once(s,()=>stop.abort());try{await supervise({signal:stop.signal,config:configuration(process.env)});}catch{console.error('Runtime configuration or supervision failed');process.exitCode=1;}}
