import test from 'node:test';
import assert from 'node:assert/strict';
import {customerReply} from './bot-requests.mjs';
const items=[{id:'qq-level-month',name:'月卡',cents:500,available:true}];
test('numbered menu to Alipay checkout with validated product price and approved cashier link',async()=>{
 let checkout=0;
 const opts={availabilityToken:'test',requestToken:'test',paymentEnabled:true,fetcher:async(url,opt)=>{
 if(url.endsWith('/availability'))return Response.json({ok:true,items});
 if(url.endsWith('/checkout')){checkout++;assert.deepEqual(JSON.parse(opt.body),{openid:'payment-buyer',sku:'qq-level-month',cents:500});return Response.json({ok:true,state:'pending',cents:500,requestId:'mock-id',payUrl:'https://pay.336sc.cn/cashier/mock-order'});}
 throw Error('Unexpected call');
 }};
 const reply=t=>customerReply(t,'payment-buyer',opts);
 assert.match(await reply('商品'),/1\. 月卡/);
 assert.match(await reply('1'),/仅支持支付宝，以实际返回的付款链接为准/);
 assert.match(await reply('支付宝'),/https:\/\/pay\.336sc\.cn\/cashier\/mock-order/);
 assert.equal(checkout,1);
});
test('default disabled gate keeps existing manual request path',async()=>{
 let manual=0;
 const opts={availabilityToken:'test',requestToken:'test',fetcher:async(url,opt)=>{
 if(url.endsWith('/availability'))return Response.json({ok:true,items});
 if(url.endsWith('/request')){manual++;return Response.json({ok:true,item:{sku:'qq-level-month',cents:500,state:'requested',id:'mock'}});}
 throw Error('Unexpected call');
 }};
 const reply=t=>customerReply(t,'manual-buyer',opts);
 await reply('商品');await reply('1');assert.match(await reply('支付宝'),/待管理员审核/);assert.equal(manual,1);
});
