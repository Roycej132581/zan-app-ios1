import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('./src/admin.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(script);
new vm.Script(script[1]);
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);
assert.equal(new Set(ids).size,ids.length);
for(const name of ['refreshPay','payConfig','pausePay','resumePay','payOrders','payResult','pilotCreate','pilotRefresh','pilotInfo'])assert.ok(ids.includes(name));
for(const m of script[1].matchAll(/\$\('([^']+)'\)/g))assert.ok(ids.includes(m[1]),'Missing DOM element '+m[1]);
assert.match(html,/支付宝支付管理/);
assert.match(html,/SHOP_BOT_DELIVERY_TOKEN/);
console.log('Admin HTML, script syntax and referenced controls verified');

assert.match(html,/<h1>牛牛购物管理 V2\.2<\/h1>/);
assert.match(html,/创建一笔 ¥0\.01 测试订单/);

for(const name of ['productsPanel','productPhoto','productName','productIntro','productPrice','saveProduct'])assert.ok(ids.includes(name));
