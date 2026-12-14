import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {relayStart,relayFinish} from './src/merchant-relay.mjs';
import {signFields,verifyFields} from './src/payment-mengbai-v2.mjs';
const keys=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const merchant=keys(),platform=keys(),env={SHOP_PAYMENT_PID:'test',SHOP_PAYMENT_PRIVATE_KEY:merchant.privateKey,SHOP_PAYMENT_PLATFORM_KEY:platform.publicKey};
const now=()=>1797236363000;
const store=()=>{const m=new Map();return {get:async k=>m.get(k),put:async(k,v)=>m.set(k,v)}};
test('relay signs only read-only fields, checks platform signature, and rejects reuse',async()=>{
 const s=store(),job=await relayStart(s,env,now),p=Object.fromEntries(new URLSearchParams(job.form));
 assert.deepEqual(Object.keys(p).sort(),['pid','sign','sign_type','timestamp']);assert.ok(verifyFields(p,merchant.publicKey));
 await assert.rejects(()=>relayStart(s,env,now),/RELAY_RATE_LIMIT/);
 const d={pid:'test',code:0,timestamp:p.timestamp,sign_type:'RSA'};d.sign=signFields(d,platform.privateKey);
 const input={id:job.id,status:200,body:JSON.stringify(d)};
 assert.deepEqual(await relayFinish(s,env,input,now),{verified:true,result:'MERCHANT_RSA_VERIFIED'});
 await assert.rejects(()=>relayFinish(s,env,input,now),/RELAY_EXPIRED/);
});
test('relay never accepts unsigned responses or expired challenges',async()=>{
 const s=store(),job=await relayStart(s,env,now);
 assert.equal((await relayFinish(s,env,{id:job.id,status:200,body:'{"code":0}'},now)).verified,false);
 const s2=store(),j=await relayStart(s2,env,now);
 await assert.rejects(()=>relayFinish(s2,env,{id:j.id,status:200,body:'{}'},()=>now()+60001),/RELAY_EXPIRED/);
});
