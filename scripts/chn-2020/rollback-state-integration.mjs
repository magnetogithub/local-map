import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
const i=process.argv.indexOf('--activation');assert.ok(i>=0);const report=JSON.parse(fs.readFileSync(process.argv[i+1]));
assert.equal(report.activated,true);
const files=['data/runtime/operational-catalog/current.json','data/runtime/geography/current.json'];
const expected=[report.after.catalog.sha256,sha(Buffer.from(JSON.stringify(report.after.geography)+'\n'))];
const before=[report.before.catalog,report.before.geography].map(p=>{const b=fs.readFileSync(p.path);assert.equal(sha(b),p.sha256);assert.equal(b.length,p.byteLength);return b;});
for(let n=0;n<files.length;n++)assert.equal(sha(fs.readFileSync(files[n])),expected[n],'CURRENT_CHANGED_DO_NOT_ROLLBACK');
for(let n=files.length-1;n>=0;n--){assert.equal(sha(fs.readFileSync(files[n])),expected[n]);const tmp=`${files[n]}.rollback-${process.pid}.tmp`;fs.writeFileSync(tmp,before[n],{flag:'wx'});fs.renameSync(tmp,files[n]);}
const result={schemaVersion:'chn-state-integration-rollback-v1',pass:true,reason:'Post-activation map bootstrap rejected unexpected province edgeOrdinals; fix before reactivation.',activation:process.argv[i+1],restored:report.before};
const b=Buffer.from(JSON.stringify(result,null,2)+'\n'),file=`reports/chn-state-integration-20261104/rollback-${sha(b).slice(0,20)}.json`;
if(!fs.existsSync(file))fs.writeFileSync(file,b,{flag:'wx'});
console.log(JSON.stringify({pass:true,report:file}));
