import assert from 'node:assert/strict';
import {inventoryReply,renderInventory} from './bot-inventory.mjs';
const items=[{id:'qq-level-month',name:'月卡',cents:500,available:true},{id:'qq-level-quarter',name:'季卡',cents:1200,available:false},{id:'qq-level-half-year',name:'半年卡',cents:2200,available:false},{id:'qq-level-year',name:'年卡',cents:4500,available:false}];
let n=0;const fetcher=async(url,opts)=>{n++;assert.equal(opts.headers.Authorization,'Bearer test');return Response.json({ok:true,items});};
const text=await inventoryReply('商品',{token:'test',fetcher});assert.ok(text.includes('1. 月卡：¥5.00 · 有库存'));assert.ok(text.includes('4. 年卡：¥45.00 · 暂时缺货'));assert.ok((await inventoryReply('购买',{token:'test',fetcher})).includes('暂未开放'));assert.equal(n,1);
items.push({id:'new-five',name:'新增商品',cents:800,available:true});
assert.match(await inventoryReply('商品',{token:'test',fetcher}),/5\. 新增商品：¥8.00/);
assert.ok((await inventoryReply('库存',{token:'test',fetcher:async()=>Response.json({}, {status:401})})).includes('实时库存暂时无法查询'));
console.log('Numbered dynamic stock bridge and payment guard passed');

assert.match(renderInventory(items,{paymentEnabled:true}),/取消支付/);assert.ok(!renderInventory(items,{paymentEnabled:true}).includes('暂未开放自助付款'));
