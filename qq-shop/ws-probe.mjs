const secret=process.env.SHOP_QQ_BOT_SECRET?.trim();if(!secret)throw Error('Missing secret');
const base='https://api.bot.qq.com';
const t=await fetch(base+'/app/getAppAccessToken',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appId:'1906469503',clientSecret:secret}),redirect:'error',signal:AbortSignal.timeout(12000)});
const a=await t.json();if(!t.ok||typeof a.access_token!=='string')throw Error('QQ token request failed: '+t.status);
const auth='QQBot '+a.access_token;console.log('QQ token accepted');
const r=await fetch(base+'/gateway/bot',{headers:{Authorization:auth},redirect:'error',signal:AbortSignal.timeout(12000)});const g=await r.json();if(!r.ok||typeof g.url!=='string')throw Error('Gateway discovery failed HTTP '+r.status+' code '+(Number(g.code)||0));
const u=new URL(g.url);if(u.protocol!=='wss:'||!/(^|\.)qq\.com$/.test(u.hostname)||u.username||u.password)throw Error('Unexpected gateway hostname');
console.log('Gateway discovery accepted; host:',u.hostname);
if(Number(g.shards||1)!==1)throw Error('Multi-shard gateway requires separate configuration');
let seq=null,ready=false,ack=false,interval,finished=false,ws;
await new Promise((resolve,reject)=>{const deadline=setTimeout(()=>finish('Gateway verification timed out'),75000);
function finish(err){if(finished)return;finished=true;clearTimeout(deadline);clearInterval(interval);try{ws?.close(1000);}catch{};err?reject(Error(err)):resolve();}
ws=new WebSocket(g.url);ws.addEventListener('error',()=>finish('WebSocket transport error'));ws.addEventListener('close',e=>{if(!finished)finish('Gateway closed: '+e.code);});
ws.addEventListener('message',e=>{try{const p=JSON.parse(e.data);if(Number.isInteger(p.s))seq=p.s;if(p.op===10){const ms=Number(p.d?.heartbeat_interval);if(!Number.isFinite(ms)||ms<1000||ms>120000)return finish('Invalid heartbeat interval');console.log('HELLO received');ws.send(JSON.stringify({op:2,d:{token:auth,intents:1<<25,shard:[0,1]}}));interval=setInterval(()=>ws.send(JSON.stringify({op:1,d:seq})),ms); }else if(p.op===0&&p.t==='READY'){ready=true;console.log('READY received: official session online');ws.send(JSON.stringify({op:1,d:seq}));}else if(p.op===11){ack=true;console.log('Heartbeat ACK received');}else if(p.op===9||p.op===7){return finish('Gateway requested session rejection/reconnect op '+p.op);}if(ready&&ack)finish();}catch{return finish('Gateway protocol error');}});});
console.log('LIVE GATEWAY TEST PASSED: READY + heartbeat acknowledgement. No user messages stored.');
