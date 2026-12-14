import assert from 'node:assert/strict';import {run} from './bot-session.mjs';
class FakeSocket extends EventTarget {constructor(){super();queueMicrotask(()=>this.event({op:10,d:{heartbeat_interval:5000}}));}event(p){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(p)}))}send(v){const p=JSON.parse(v);if(p.op===2){queueMicrotask(()=>{this.event({op:0,t:'READY',s:1});const m={op:0,t:'C2C_MESSAGE_CREATE',s:2,d:{id:'msg-test',author:{user_openid:'test-buyer'},content:'商品'}};this.event(m);this.event(m);});}if(p.op===1)queueMicrotask(()=>this.event({op:11}));}close(){}}
let n=0;const fetcher=async(url,opts)=>{if(url.endsWith('getAppAccessToken')){assert.equal(url,'https://bots.qq.com/app/getAppAccessToken');assert.equal(opts.method,'POST');assert.equal(JSON.parse(opts.body).appId,'1906469503');return Response.json({access_token:'fake',expires_in:7200});}if(url.endsWith('/gateway/bot'))return Response.json({url:'wss://api.sgroup.qq.com/test',shards:1});n++;assert.equal(url,'https://api.bot.qq.com/v2/users/test-buyer/messages');const d=JSON.parse(opts.body);assert.equal(d.msg_id,'msg-test');assert.ok(d.content.includes('月卡：¥5.00'));assert.ok(d.content.includes('暂未开放'));return Response.json({id:'fake'});};
let activity=0;const result=await run({secret:'fake',fetcher,Socket:FakeSocket,durationMs:1100,log:()=>{},onHeartbeat:()=>{activity++}});assert.equal(activity,2);assert.equal(result.sent,1);assert.equal(n,1);assert.equal(result.failed,0);console.log('Bounded shopping bot session, passive reply and duplicate message guard passed');

await assert.rejects(run({secret:'fake',fetcher:async()=>{throw Object.assign(new TypeError('hidden detail'),{cause:{code:'ENOTFOUND'}})},log:()=>{}}),/^Error: TOKEN_DNS$/);
await assert.rejects(run({secret:'fake',fetcher:async()=>Response.json({message:'dummy rejection'},{status:401}),log:()=>{}}),/^Error: TOKEN_HTTP_401$/);
await assert.rejects(run({secret:'fake',fetcher:async u=>u.endsWith('getAppAccessToken')?Response.json({access_token:'fake'}):Response.json({message:'dummy rejection'},{status:403}),log:()=>{}}),/^Error: DISCOVERY_HTTP_403$/);
console.log('Connection stage and redacted network failure classification passed');

import {groupMenuReply} from './bot-group.mjs';
const publicFetch=async()=>Response.json({ok:true,items:[{id:'month',name:'月卡',cents:500,available:true}]});
assert.match(await groupMenuReply('购买',{token:'fake',fetcher:publicFetch}),/¥5.00/);
assert.match(await groupMenuReply('<@!123> 购买',{token:'fake',fetcher:publicFetch}),/私聊/);
assert.equal(await groupMenuReply('大家好',{token:'fake',fetcher:publicFetch}),null);
assert.equal(await groupMenuReply('领取卡密 test',{token:'fake',fetcher:publicFetch}),null);
assert.match(await groupMenuReply('领取卡密 test',{mentioned:true}),/私聊/);
assert.match(await groupMenuReply('你好',{mentioned:true}),/私聊/);
class GroupSocket extends EventTarget{
 constructor(){super();queueMicrotask(()=>this.event({op:10,d:{heartbeat_interval:5000}}));}
 event(p){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(p)}))}
 send(v){const p=JSON.parse(v);if(p.op===2)queueMicrotask(()=>{this.event({op:0,t:'READY',s:1});const m={op:0,t:'GROUP_AT_MESSAGE_CREATE',s:2,d:{id:'group-msg',group_openid:'test-group',author:{member_openid:'member'},content:'购买'}};this.event(m);this.event(m);this.event({...m,t:'GROUP_MESSAGE_CREATE'});this.event({...m,t:'GROUP_MESSAGE_CREATE',d:{...m.d,id:'normal',content:'大家好'}});this.event({...m,t:'GROUP_MESSAGE_CREATE',d:{...m.d,id:'purchase',content:'购买'}});});if(p.op===1)queueMicrotask(()=>this.event({op:11}));}
 close(){}
}
let groups=0;
const groupFetch=async(url,opts)=>{if(url.endsWith('getAppAccessToken'))return Response.json({access_token:'fake'});if(url.endsWith('/gateway/bot'))return Response.json({url:'wss://api.sgroup.qq.com/test',shards:1});groups++;assert.equal(url,'https://api.bot.qq.com/v2/groups/test-group/messages');const d=JSON.parse(opts.body);assert.match(d.content,/私聊/);assert.ok(['group-msg','purchase'].includes(d.msg_id));return Response.json({id:'fake'});};
const groupResult=await run({secret:'fake',fetcher:groupFetch,Socket:GroupSocket,durationMs:1100,log:()=>{},groupReply:(message,ctx)=>groupMenuReply(message,{...ctx,token:'fake',fetcher:publicFetch}),reply:()=>{throw Error('group must never enter private checkout')}});
assert.equal(groups,2);assert.equal(groupResult.sent,2);assert.equal(groupResult.failed,0);
console.log('Group AT and authorized group message routing, deduplication and private card isolation passed');

const webFetch=async()=>Response.json({ok:true,items:[{id:'qq-level-month',name:'月卡',cents:500,available:true},{id:'qq-level-year',name:'年卡',cents:4500,available:false}]});
const webOptions={webEnabled:true,token:'fake',fetcher:webFetch};
assert.match(await groupMenuReply('购买',webOptions),/\/shop\/start/);
assert.match(await groupMenuReply('<@!123> 购买 1',webOptions),/\/shop\/start\?sku=qq-level-month/);
assert.match(await groupMenuReply('购买 2',webOptions),/缺货/);
assert.match(await groupMenuReply('购买 3',webOptions),/无效/);
assert.doesNotMatch(await groupMenuReply('提取卡密 SUPER-SECRET',webOptions),/SUPER-SECRET/);
assert.match(await groupMenuReply('提取卡密',webOptions),/支付宝交易订单号/);
assert.match(await groupMenuReply('<@!123> 提卡',webOptions),/\/shop\/pickup/);
assert.match(await groupMenuReply('购买',webOptions),/\/shop\/pickup/);
assert.equal((await groupMenuReply('提卡 202612140000000000',webOptions)).includes('202612140000000000'),false);
console.log('Public group menu and private pickup link routing passed');
