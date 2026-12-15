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
assert.match(await groupMenuReply('<@!123> 购买',{token:'fake',fetcher:publicFetch}),/请勿/);
assert.equal(await groupMenuReply('大家好',{token:'fake',fetcher:publicFetch}),null);
assert.equal(await groupMenuReply('领取卡密 test',{token:'fake',fetcher:publicFetch}),null);
assert.match(await groupMenuReply('领取卡密 test',{mentioned:true}),/请勿/);
assert.match(await groupMenuReply('你好',{mentioned:true}),/请勿/);
class GroupSocket extends EventTarget{
 constructor(){super();queueMicrotask(()=>this.event({op:10,d:{heartbeat_interval:5000}}));}
 event(p){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(p)}))}
 send(v){const p=JSON.parse(v);if(p.op===2)queueMicrotask(()=>{this.event({op:0,t:'READY',s:1});const m={op:0,t:'GROUP_AT_MESSAGE_CREATE',s:2,d:{id:'group-msg',group_openid:'test-group',author:{member_openid:'member'},content:'购买'}};this.event(m);this.event(m);this.event({...m,t:'GROUP_MESSAGE_CREATE'});this.event({...m,t:'GROUP_MESSAGE_CREATE',d:{...m.d,id:'normal',content:'大家好'}});this.event({...m,t:'GROUP_MESSAGE_CREATE',d:{...m.d,id:'purchase',content:'购买'}});});if(p.op===1)queueMicrotask(()=>this.event({op:11}));}
 close(){}
}
let groups=0;
const groupFetch=async(url,opts)=>{if(url.endsWith('getAppAccessToken'))return Response.json({access_token:'fake'});if(url.endsWith('/gateway/bot'))return Response.json({url:'wss://api.sgroup.qq.com/test',shards:1});groups++;assert.equal(url,'https://api.bot.qq.com/v2/groups/test-group/messages');const d=JSON.parse(opts.body);assert.match(d.content,/请勿/);assert.ok(['group-msg','purchase'].includes(d.msg_id));return Response.json({id:'fake'});};
const groupResult=await run({secret:'fake',fetcher:groupFetch,Socket:GroupSocket,durationMs:1100,log:()=>{},groupReply:(message,ctx)=>groupMenuReply(message,{...ctx,token:'fake',fetcher:publicFetch}),reply:()=>{throw Error('group must never enter private checkout')}});
assert.equal(groups,2);assert.equal(groupResult.sent,2);assert.equal(groupResult.failed,0);
console.log('Group AT and authorized group message routing, deduplication and private card isolation passed');
process.env.SHOP_WEB_URL='https://qq.qqniu.cn';
const publicEntry=await groupMenuReply('购买',{token:'fake',fetcher:publicFetch});
assert.ok(publicEntry.includes('https://qq.qqniu.cn'));
assert.doesNotMatch(publicEntry,/私聊|cashier|test-card/);
for (const message of ['购买','商品','套餐','价格','库存','菜单','<@!123> 购买','我的订单']) {
 const reply=await groupMenuReply(message,{mentioned:true,token:'fake',fetcher:publicFetch});
 assert.match(reply,/^https:\/\/qq\.qqniu\.cn\/$/m);
 assert.match(reply,/复制上方网址到手机浏览器打开/);
 assert.match(reply,/iPhone 请使用 Safari/);
 assert.match(reply,/请勿在群/);
 assert.doesNotMatch(reply,/私聊|cashier|test-card/);
}
assert.match(publicEntry,/¥5.00/);
