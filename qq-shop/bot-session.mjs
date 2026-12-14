import {groupPickupTracker} from './bot-group-pickup.mjs';
import {shopReply} from './bot-menu.mjs';
const api='https://api.bot.qq.com';
// Documented QQ Open Platform authentication service; API permissions remain unchanged.
const tokenUrl='https://bots.qq.com/app/getAppAccessToken';
async function stageFetch(fetcher,stage,url,opts){
 let response;
 try{response=await fetcher(url,opts);}catch(e){
 const cause=e?.cause?.code||e?.code;
 const reason=e?.name==='TimeoutError'||e?.name==='AbortError'?'TIMEOUT':cause==='ENOTFOUND'||cause==='EAI_AGAIN'?'DNS':cause==='ECONNREFUSED'?'REFUSED':cause==='ECONNRESET'?'RESET':cause==='ENETUNREACH'||cause==='EHOSTUNREACH'?'UNREACHABLE':cause==='UND_ERR_CONNECT_TIMEOUT'?'TIMEOUT':'NETWORK';
 throw Error(stage+'_'+reason);
 }
 if(!response.ok)throw Error(stage+'_HTTP_'+response.status);
 try{return await response.json()}catch{throw Error(stage+'_INVALID_RESPONSE')}
}
export async function run({secret,fetcher=fetch,Socket=WebSocket,durationMs=180000,log=console.log,reply=shopReply,groupReply=async()=>null,groupPickupToken,signal,onHeartbeat=()=>{},onOffline=()=>{}}){
 if(!secret)throw Error('MISSING_SECRET');
 if(!Number.isSafeInteger(durationMs)||durationMs<1000||durationMs>3600000)throw Error('INVALID_DURATION');
 const t=await stageFetch(fetcher,'TOKEN',tokenUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appId:'1906469503',clientSecret:secret}),redirect:'error',signal:AbortSignal.timeout(12000)});
 if(typeof t.access_token!=='string'||!t.access_token)throw Error('TOKEN_REJECTED');
 log('QQ token accepted');
 const auth='QQBot '+t.access_token;
 const d=await stageFetch(fetcher,'DISCOVERY',api+'/gateway/bot',{headers:{Authorization:auth},redirect:'error',signal:AbortSignal.timeout(12000)});
 if(typeof d.url!=='string'||Number(d.shards||1)!==1)throw Error('DISCOVERY_REJECTED');
 log('QQ gateway discovered');
 const u=new URL(d.url);if(u.protocol!=='wss:'||!/(^|\.)qq\.com$/.test(u.hostname)||u.username||u.password)throw Error('INVALID_GATEWAY');
 let ws,heartbeat,seq=null,ready=false,ack=false,closed=false,sent=0,failed=0,deadline,handshake,replyChain=Promise.resolve(),lastBeat=0;
 const seen=new Map(), pickup=groupPickupTracker({token:groupPickupToken,fetcher});
 let pickupTimer;
 const sendGroupPickup=(group,id,content)=>fetcher(api+'/v2/groups/'+encodeURIComponent(group)+'/messages',{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify({msg_type:0,content,msg_id:id,msg_seq:2}),redirect:'error',signal:AbortSignal.timeout(5000)});

 await new Promise((resolve,reject)=>{
 function finish(err){if(closed)return;closed=true;pickup.close();clearInterval(pickupTimer);clearInterval(heartbeat);clearTimeout(deadline);clearTimeout(handshake);signal?.removeEventListener('abort',stop);try{ws?.close(1000)}catch{};replyChain.then(async()=>{try{await onOffline()}catch{};err?reject(Error(err)):resolve()});}
 function beat(){if(closed)return;if(lastBeat&&Date.now()-lastBeat>0&&!ack){finish('HEARTBEAT_TIMEOUT');return;}ack=false;lastBeat=Date.now();ws.send(JSON.stringify({op:1,d:seq}));}
 function stop(){finish(null)}
 if(signal?.aborted){finish(null);return;}signal?.addEventListener('abort',stop,{once:true});
 ws=new Socket(d.url);handshake=setTimeout(()=>finish('READY_TIMEOUT'),Math.min(30000,durationMs));deadline=setTimeout(()=>finish(ready?null:'READY_TIMEOUT'),durationMs);
 ws.addEventListener('error',()=>finish('SOCKET_ERROR'));
 ws.addEventListener('close',e=>{if(!closed)finish('SOCKET_CLOSE_'+e.code)});
 ws.addEventListener('message',e=>{try{
 if(closed)return;const p=JSON.parse(e.data);if(Number.isInteger(p.s))seq=p.s;
 if(p.op===10){const ms=Number(p.d?.heartbeat_interval);if(!Number.isFinite(ms)||ms<1000||ms>120000||heartbeat)return finish('INVALID_HELLO');ws.send(JSON.stringify({op:2,d:{token:auth,intents:1<<25,shard:[0,1]}}));heartbeat=setInterval(beat,ms);}
 else if(p.op===0&&p.t==='READY'){ready=true;clearTimeout(handshake);log('Shopping bot READY');if(groupPickupToken&&!pickupTimer)pickupTimer=setInterval(()=>{void pickup.poll(sendGroupPickup)},12000);if(!lastBeat)beat();}
 else if(p.op===11){ack=true;if(ready)Promise.resolve().then(onHeartbeat).catch(()=>{});}
 else if(p.op===7||p.op===9)finish('GATEWAY_RECONNECT_'+p.op);
 else if(p.op===0&&['GROUP_AT_MESSAGE_CREATE','GROUP_MESSAGE_CREATE'].includes(p.t)&&ready){
 const group=p.d?.group_openid,id=p.d?.id,content=p.d?.content;
 if(typeof group!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(group)||typeof id!=='string'||!id||id.length>512||typeof content!=='string'||content.length>2048)return;
 log('Group message event received: '+p.t);
 const now=Date.now();for(const [k,expiry] of seen)if(expiry<=now)seen.delete(k);
 const key='group:'+group+':'+id;if(seen.has(key)||seen.size>=4096)return;
 seen.set(key,now+600000);
 replyChain=replyChain.then(async()=>{try{
  const answer=await groupReply(content,{mentioned:p.t==='GROUP_AT_MESSAGE_CREATE'});
  if(answer===null){log('Group message ignored: unmatched command');return;}
  if(typeof answer!=='string'||!answer)throw Error('INVALID_GROUP_REPLY');
  const offer=pickup.prepare(answer,group,id,now);
  const r=await fetcher(api+'/v2/groups/'+encodeURIComponent(group)+'/messages',{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify({msg_type:0,content:offer.content,msg_id:id,msg_seq:1}),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(r.ok){offer.accepted?.();sent++;log('Passive group menu reply accepted');Promise.resolve().then(onHeartbeat).catch(()=>{});}else{failed++;let code='UNKNOWN';try{const d=await r.json();if(Number.isSafeInteger(d.code))code=String(d.code)}catch{}log('Passive group reply HTTP '+r.status+' QQ_CODE_'+code);}
 }catch{failed++;log('Passive group reply transport failed');}});
 }
 else if(p.op===0&&p.t==='C2C_MESSAGE_CREATE'&&ready){
 const u=p.d?.author?.user_openid,id=p.d?.id;if(typeof u!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(u)||typeof id!=='string'||!id||id.length>512 )return;
 const now=Date.now();for(const [k,expiry] of seen)if(expiry<=now)seen.delete(k);if(seen.has(id)||seen.size>=4096)return;seen.set(id,now+600000);replyChain=replyChain.then(async()=>{try{const result=await reply(p.d.content,u);const content=typeof result==='string'?result:result?.content;if(typeof content!=='string'||!content)throw Error('INVALID_REPLY');const r=await fetcher(api+'/v2/users/'+encodeURIComponent(u)+'/messages',{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify({msg_type:0,content,msg_id:id,msg_seq:1}),redirect:'error',signal:AbortSignal.timeout(10000)});if(r.ok){sent++;log('Passive shopping menu reply accepted');Promise.resolve().then(onHeartbeat).catch(()=>{});if(typeof result?.afterSent==='function'){try{await result.afterSent();log('Delivery acknowledgement accepted')}catch{log('Delivery acknowledgement failed; buyer can retry same card')}}}else{failed++;log('Passive reply HTTP '+r.status);}}catch{failed++;log('Passive reply transport failed');}});
 }
 }catch{finish('PROTOCOL_ERROR')}});
 });return {ready,sent,failed};
}
