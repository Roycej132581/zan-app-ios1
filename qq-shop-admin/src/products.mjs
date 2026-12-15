import {randomUUID} from 'node:crypto';
import {catalogReleaseEvidence} from './payment-probe.mjs';
export function initProducts(db){
 db.exec('CREATE TABLE IF NOT EXISTS web_products (id TEXT PRIMARY KEY, active TEXT, draft TEXT, image TEXT, next_image TEXT, revision INTEGER NOT NULL)');
}
export function products(db,base,drafts=false,all=false){
 const map=new Map(base.variants.map(x=>[x.id,{...x,revision:0}]));
 for(const row of db.exec("SELECT id,active,draft,revision,(length(image)>0) AS hasImage FROM web_products ORDER BY rowid").toArray()){
  const v=JSON.parse((drafts&&row.draft)||row.active||(all&&row.draft)||'null');
  if(v)map.set(row.id,{...v,revision:row.revision,hasImage:!!row.hasImage,pending:!!row.draft});
 }
 return {...base,variants:[...map.values()]};
}
export async function saveProduct(storage,base,d){
 const db=storage.sql;
 const bad=()=>{throw Error('INVALID_PRODUCT')};
 if(!d||typeof d.name!=='string'||!d.name.trim()||d.name.length>40||/[\x00-\x1f<>]/.test(d.name)||typeof d.description!=='string'||d.description.length>500||!Number.isSafeInteger(d.cents)||d.cents<1||d.cents>99999999)bad();
 const id=d.id||'item-'+randomUUID();
 if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(id))bad();
 const image=d.image;
 if(image!==undefined&&(typeof image!=='string'||image.length>260000||!/^\/9j\/[A-Za-z0-9+/]+=*$/.test(image)||Buffer.from(image,'base64').subarray(-2).toString('hex')!=='ffd9'))bad();
 const v={id,name:d.name.trim(),cents:d.cents,description:d.description.trim()};
 const verified=(await catalogReleaseEvidence(storage,{variants:[v]})).ready;
 return storage.transactionSync(()=>{
  const items=products(db,base,true).variants,prev=items.find(x=>x.id===id);
  if((d.id&&!prev)||(!prev&&items.length>=50)||items.some(x=>x.id!==id&&x.name===v.name))bad();
  if((prev?.revision||0)!==d.revision)throw Error('CONFLICT');
  const old=products(db,base).variants.find(x=>x.id===id);
  const publish=verified||!!(old&&old.name===v.name&&old.cents===v.cents);
  const photo=db.exec('SELECT image,next_image FROM web_products WHERE id=?',id).toArray()[0];
  const next=image??photo?.next_image??photo?.image??null;
  db.exec('INSERT OR REPLACE INTO web_products(id,active,draft,image,next_image,revision) VALUES(?,?,?,?,?,?)',id,publish?JSON.stringify(v):old?JSON.stringify(old):null,publish?null:JSON.stringify(v),publish?next:photo?.image??null,publish?null:next,d.revision+1);
  return {id,pending:!publish};
 });
}
