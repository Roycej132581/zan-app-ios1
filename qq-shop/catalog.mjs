import {readFileSync} from 'node:fs';
const data=JSON.parse(readFileSync(new URL('./catalog.json',import.meta.url),'utf8'));
export const catalog=Object.freeze({...data,variants:Object.freeze(data.variants.map(v=>Object.freeze(v)))});
// Initial import only: retain administrator price changes on subsequent starts.
export function seedCatalog(shop){return shop.tx(()=>{const stmt=shop.db.prepare('INSERT OR IGNORE INTO products(id,name,cents) VALUES(?,?,?)');let n=0;for(const v of catalog.variants)n+=Number(stmt.run(v.id,catalog.name+' '+v.name,v.cents).changes);return n;});}
export function menu(shop){const rows=new Map(shop.catalog().map(p=>[p.id,p]));return [catalog.name,...catalog.variants.map(v=>{const p=rows.get(v.id);if(!p)return v.name+'｜已下架';return v.name+'｜¥'+(p.cents/100).toFixed(2)+'｜'+(p.stock>0?'有库存':'暂时缺货');})].join('\n');}
