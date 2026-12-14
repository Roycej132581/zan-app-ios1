import {randomBytes} from 'node:crypto';
const shop='https://niuniu-qq-shop-admin.roycej132.workers.dev';
export const pickupNote='该笔支付宝订单已确认到账。请在提卡网页粘贴支付宝交易订单号：'+shop+'/shop/pickup\n请勿在群里发订单号或卡密。';
const start=/https:\/\/niuniu-qq-shop-admin\.roycej132\.workers\.dev\/shop\/start(?:\?sku=qq-level-[a-z-]{1,32})?(?=\s|$)/;
export function groupPickupTracker({token,fetcher=fetch,now=Date.now,random=()=>randomBytes(16).toString('hex')}={}){
 const pending=new Map();
 let closed=false, busy=false;
 const expire=()=>{for(const [ref,p] of pending)if(p.deadline<=now())pending.delete(ref);};
 return {
  prepare(content,group,id,received){
   if(!token||closed)return {content};
   expire();if(pending.size>=150||!start.test(content))return {content};
   const ref=random(),deadline=received+270000;
   if(deadline<=now())return {content};
   return {content:content.replace(start,s=>s+(s.includes('?')?'&':'?')+'from='+ref),
    accepted:()=>{if(!closed)pending.set(ref,{group,id,deadline});}};
  },
  async poll(send){
   if(!token||closed||busy)return;expire();if(!pending.size)return;
   busy=true;
   try{
    const refs=[...pending.keys()];
    for(let i=0;i<refs.length&&!closed;i+=25){
     const batch=refs.slice(i,i+25), r=await fetcher(shop+'/bot/group-pickup-status',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({refs:batch}),redirect:'error',signal:AbortSignal.timeout(3500)});
     if(!r.ok)return;
     const d=await r.json();if(d.ok!==true||!Array.isArray(d.refs))return;
     for(const ref of d.refs){
      if(closed||!batch.includes(ref))continue;
      const p=pending.get(ref);if(!p)continue;
      pending.delete(ref);
      if(p.deadline>now())try{await send(p.group,p.id,pickupNote);}catch{}
     }
    }
   }catch{}finally{busy=false;}
  },
  close(){closed=true;pending.clear();}
 };
}
