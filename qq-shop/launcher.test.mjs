import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const cwd=mkdtempSync(join(tmpdir(),'niuniu-launcher-'));
try{
 const env={...process.env};
 for(const k of Object.keys(env))if(k.startsWith('SHOP_'))delete env[k];
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('../index.js',import.meta.url))],{cwd,env,encoding:'utf8',timeout:5000});
 assert.equal(r.status,1);assert.match(r.stderr,/Bot setup incomplete/);
 console.log('Short launcher imports successfully and fails closed without runtime credentials');
}finally{rmSync(cwd,{recursive:true,force:true})}
