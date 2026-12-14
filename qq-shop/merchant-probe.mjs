// One-shot read-only query from existing Hong Kong container. Never print secrets or response bodies.
const base='https://niuniu-qq-shop-admin.roycej132.workers.dev';
const token=process.env.SHOP_BOT_MONITOR_TOKEN;
if(!/^[a-f0-9]{64}$/.test(token||'')){console.log('MONITOR_TOKEN_MISSING');process.exit(1)}
async function call(path,data){
 const r=await fetch(base+path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(20000)});
 const d=await r.json();if(!r.ok||!d.ok)throw Error(typeof d.error==='string'&&/^[A-Z_]{1,60}$/.test(d.error)?d.error:'RELAY_FAILED');return d;
}
try{
 const job=await call('/bot/merchant-probe-start',{checked:true});
 const p=new URLSearchParams(job.form);
 if(typeof job.id!=='string'||[...p.keys()].length!==4||!['pid','timestamp','sign_type','sign'].every(k=>p.has(k))||p.get('sign_type')!=='RSA')throw Error('INVALID_RELAY_JOB');
 const r=await fetch('https://pay.336sc.cn/api/merchant/info',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:p.toString(),redirect:'manual',signal:AbortSignal.timeout(15000)});
 const reader=r.body?.getReader();let n=0,parts=[];if(reader){while(true){const x=await reader.read();if(x.done)break;n+=x.value.length;if(n>16384){await reader.cancel();throw Error('RESPONSE_TOO_LARGE')}parts.push(x.value);}}
 const body=Buffer.concat(parts).toString('utf8');
 const result=await call('/bot/merchant-probe-finish',{id:job.id,status:r.status,body});
 console.log('PAYMENT_PROBE_HTTP='+r.status);console.log('PAYMENT_PROBE_RESULT='+result.result);
}catch(e){console.log('PAYMENT_PROBE_ERROR='+(/^[A-Z_]{1,60}$/.test(e?.message||'')?e.message:'NETWORK_OR_PROTOCOL_ERROR'));process.exitCode=1}
