// Report genuine QQ session activity only. Never log credentials, payloads or raw errors.
export function monitorReporter({token,mode,fetcher=fetch,clock=Date.now,log=console.log}={}){
 let last=null,chain=Promise.resolve(),previous=null;
 function report(state){
  if(!token)return Promise.resolve();
  if(state==='heartbeat'){const now=clock();if(last!==null&&now-last<30000)return chain;last=now;}else last=null;
  chain=chain.then(async()=>{
   let result;
   try{const r=await fetcher('https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/runtime-report',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({mode,state}),redirect:'error',signal:AbortSignal.timeout(5000)});result=r.ok?'OK':'HTTP_'+r.status;await r.body?.cancel();}
   catch{result='TRANSPORT_FAILED'}
   if(result!==previous){previous=result;try{log('Runtime monitor '+result)}catch{}}
  });
  return chain;
 }
 return {onHeartbeat:()=>report('heartbeat'),onOffline:()=>report('offline')};
}
