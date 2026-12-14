import {catalog} from './catalog.mjs';
export function parseCardText(text){
 if(typeof text!=='string'||Buffer.byteLength(text,'utf8')>2_000_000)throw Error('INVALID_FILE');
 const lines=text.replace(/^\uFEFF/,'').split(/\r\n|\n|\r/).map(x=>x.trim()).filter(Boolean);
 if(!lines.length||lines.length>5000||lines.some(x=>x.length>2048||/[\x00-\x1f\x7f]/.test(x)))throw Error('INVALID_CARD_LINES');
 return lines;
}
// Trusted administrator runtime only; never expose this function to QQ customer commands.
export function importCardText(shop,productId,text){
 if(!catalog.variants.some(v=>v.id===productId)||!shop.catalog().some(p=>p.id===productId))throw Error('INVALID_PRODUCT');
 const lines=parseCardText(text);
 const imported=shop.importCards(productId,lines);
 return {productId,submitted:lines.length,imported,duplicates:lines.length-imported,stock:shop.catalog().find(p=>p.id===productId).stock};
}
