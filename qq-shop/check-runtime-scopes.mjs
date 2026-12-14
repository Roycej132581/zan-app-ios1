// Read-only authorization checks: do not send a synthetic heartbeat or create an order.
const base='https://niuniu-qq-shop-admin.roycej132.workers.dev';
for(const [label,path,env,method,body,expected] of [
 ['availability','/bot/availability','SHOP_BOT_AVAILABILITY_TOKEN','GET',null,200],
 ['request','/bot/status','SHOP_BOT_REQUEST_TOKEN','POST',{openid:'niuniu-release-readiness-probe-v1'},200],
 ['monitor','/bot/runtime-report','SHOP_BOT_MONITOR_TOKEN','POST',{mode:'invalid-probe',state:'invalid-probe'},400],
 ['delivery','/bot/claim','SHOP_BOT_DELIVERY_TOKEN','POST',{},503],
 ['support','/bot/support-status','SHOP_BOT_SUPPORT_TOKEN','POST',{openid:'niuniu-release-readiness-probe-v1'},200]
]){
 try{
 const token=process.env[env];
 if(!/^[a-f0-9]{64}$/.test(token||'')){console.log(label+' TOKEN_MISSING');continue}
 const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(10000)});
 console.log(label+' HTTP_'+r.status+' '+(r.status===expected?'EXPECTED':'CHECK_REQUIRED'));await r.body?.cancel();
 }catch{console.log(label+' TRANSPORT_FAILED')}
}
