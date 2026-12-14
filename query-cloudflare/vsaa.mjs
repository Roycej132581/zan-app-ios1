// Not exposed as a public route. Requires trusted server-side owner verification and provider authorization before use.
export async function queryVerifiedOwnerProfile({verifiedOwnerQQ,requestedQQ},env,fetchImpl=fetch){
 if(typeof verifiedOwnerQQ!=='string'||!(/^[1-9]\d{4,10}$/).test(verifiedOwnerQQ)||verifiedOwnerQQ!==requestedQQ)return {ok:false,error:'OWNER_VERIFICATION_REQUIRED'};
 if(env.VSAA_AUTHORIZED_TEST!=='true')return {ok:false,error:'PROVIDER_DISABLED'};
 if(!env.VSAA_API_KEY)return {ok:false,error:'KEY_REQUIRED'};
 try{
 const url=new URL('https://api.vsaa.cn/api/qq/info.php');url.searchParams.set('key',env.VSAA_API_KEY);url.searchParams.set('action','uin.profile');url.searchParams.set('uin',verifiedOwnerQQ);
 const r=await fetchImpl(url,{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)});
 if(!r.ok)return {ok:false,error:r.status===429?'RATE_LIMIT':'UPSTREAM_UNAVAILABLE'};
 const b=await r.json();if(Number(b.code)!==200||String(b.data?.uin??'')!==verifiedOwnerQQ)return {ok:false,error:'UPSTREAM_UNAVAILABLE'};
 const d=b.data,clean=s=>typeof s==='string'&&s.trim()?s.slice(0,300):null,l=Number(d.qqLevel),t=Number(d.regTime);
 return {ok:true,profile:{qq:verifiedOwnerQQ,nickname:clean(d.nick),level:[0,'0',false].includes(d.isHideQQLevel)&&d.qqLevel!=null&&d.qqLevel!==''&&Number.isSafeInteger(l)&&l>=0?l:null,registeredAt:Number.isSafeInteger(t)&&t>0&&t<=Date.now()/1000?new Date(t*1000).toISOString():null,signature:clean(d.longNick)}};
 }catch{return {ok:false,error:'UPSTREAM_UNAVAILABLE'};}
}