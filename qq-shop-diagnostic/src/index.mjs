import {timingSafeEqual} from 'node:crypto';
const base='https://api.bot.qq.com';
const json=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store'}});
function equal(a,b){const x=Buffer.from(a||''),y=Buffer.from(b||'');return y.length>0&&x.length===y.length&&timingSafeEqual(x,y)}
function allowed(raw){try{const u=new URL(raw);return u.protocol==='wss:'&&/(^|\.)qq\.com$/.test(u.hostname)&&!u.username&&!u.password&&!u.port?u:null}catch{return null}}
async function probe(url,auth){
 let ws,timer,finished=false,ready=false,ack=false,stage='socket_connect',seq=null;
 return new Promise(resolve=>{
 const end=(s)=>{if(finished)return;finished=true;clearTimeout(timer);try{ws?.close(1000)}catch{}resolve({ready,ack,stage:s})};
 timer=setTimeout(()=>end(stage+'_timeout'),24000);
 try{ws=new WebSocket(url.href);ws.addEventListener('open',()=>{stage='socket_open'});ws.addEventListener('error',()=>end(stage+'_error'));ws.addEventListener('close',e=>end(stage+'_close_'+Number(e.code||0)));ws.addEventListener('message',e=>{try{const p=JSON.parse(e.data);if(Number.isInteger(p.s))seq=p.s;if(p.op===10){stage='hello';ws.send(JSON.stringify({op:2,d:{token:auth,intents:1<<25,shard:[0,1]}}))}else if(p.op===0&&p.t==='READY'){ready=true;stage='ready';ws.send(JSON.stringify({op:1,d:seq}))}else if(p.op===11&&ready){ack=true;end('heartbeat_ack')}else if(p.op===7||p.op===9)end('gateway_rejected_'+p.op)}catch{end('protocol_error')}})}catch{end('socket_constructor_error')}
 });
}
export default {async fetch(req,env){const p=new URL(req.url).pathname;if(p==='/health'&&req.method==='GET')return json({ok:true,mode:'bounded-diagnostic'});if(p!=='/probe'||req.method!=='POST')return json({error:'NOT_FOUND'},404);if(!env.DIAGNOSTIC_TOKEN||!equal(req.headers.get('Authorization'),'Bearer '+env.DIAGNOSTIC_TOKEN))return json({error:'UNAUTHORIZED'},401);
 try{const raw=await req.text();if(raw.length>4096)return json({error:'INVALID_INPUT'},400);const d=JSON.parse(raw);const url=allowed(d.gateway);if(!url)return json({error:'INVALID_GATEWAY'},400);
 const r=await fetch(base+'/app/getAppAccessToken',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appId:'1906469503',clientSecret:env.SHOP_QQ_BOT_SECRET}),redirect:'error',signal:AbortSignal.timeout(12000)});const t=await r.json();if(!r.ok||typeof t.access_token!=='string')return json({ok:false,stage:'token_http_'+r.status});const result=await probe(url,'QQBot '+t.access_token);return json({ok:result.ready&&result.ack,token:true,...result});}catch{return json({ok:false,stage:'token_or_transport_failure'})}
}};
