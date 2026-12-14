import {readFileSync} from 'node:fs';
const catalog=JSON.parse(readFileSync(new URL('./catalog.json',import.meta.url),'utf8'));
export function shopReply(message){
 const text=String(message||'').trim();
 if(text!=='购买'&&/付款|支付|到账|卡密|下单|购买/.test(text))return '牛牛购物助手：购买功能正在接入测试，暂未开放收款及自动发卡。请不要提前付款或发送支付密码、验证码。\n回复“购买”查看套餐价格。';
 if(text==='购买'||/商品|套餐|价格|月卡|季卡|半年卡|年卡|菜单/.test(text))return [catalog.name,...catalog.variants.map((v,i)=>(i+1)+'. '+v.name+'：¥'+(v.cents/100).toFixed(2)),'实时库存未确认，请回复“购买”刷新。','暂未开放自助购买。'].join('\n');
 return '你好，我是牛牛购物助手。\n回复：购买 / 我的订单 / 客服。\n当前为连接测试阶段，暂未开放付款。';
}
