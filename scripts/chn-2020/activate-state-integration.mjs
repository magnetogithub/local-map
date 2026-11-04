import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const option=name=>{const i=process.argv.indexOf(name);assert.ok(i>=0&&process.argv[i+1],name);return process.argv[i+1];};
const pointerPath=option('--pointer'),manifestPath=option('--metadata-manifest');
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin=p=>{const b=fs.readFileSync(p);return {path:p,sha256:sha(b),byteLength:b.length};};
const read=p=>JSON.parse(fs.readFileSync(p));
const checked=p=>{assert.deepEqual(pin(p.path),p);return read(p.path);};
const pointer=read(pointerPath),index=checked({path:`${pointer.root}/artifact-index.json`,...pointer.index});
for(const p of index.artifacts)checkedBytes({...p,path:`${pointer.root}/${p.path}`});
function checkedBytes(p){const b=fs.readFileSync(p.path);assert.equal(b.length,p.byteLength);assert.equal(sha(b),p.sha256);return b;}
const provenance=read(`${pointer.root}/provenance.json`),stage=provenance.stateIntegration;
assert.equal(provenance.stage,'CHN-state-integration');
const proof=checked(provenance.incrementalVerification);assert.equal(proof.pass,true);assert.equal(proof.after.sha256,provenance.inputRoot);
const membership=checked(stage.membership),oldPointer=checked(stage.baseline.pointer),oldGeography=membership.inputs.audit.geographyPointer;
checked(oldGeography);
const manifest=read(manifestPath),descriptor=read(`${pointer.root}/catalog.json`);
assert.equal(manifest.purpose,'production');assert.deepEqual(manifest.catalogRef,descriptor.catalogRef);
assert.equal(pointer.catalogVersion,descriptor.catalogRef.catalogVersion);
const verification=spawnSync(process.execPath,['scripts/geography/build-current-metadata.cjs','--verify',manifestPath,'--pointer',pointerPath],
  {encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});
assert.equal(verification.status,0,verification.stderr);const metadataVerification=JSON.parse(verification.stdout);
assert.equal(metadataVerification.status,'validated-metadata-only');
const files=['data/runtime/operational-catalog/current.json','data/runtime/geography/current.json'];
const oldBytes=files.map(p=>fs.readFileSync(p));
assert.equal(sha(oldBytes[0]),stage.baseline.pointer.sha256,'STALE_OPERATIONAL_BASELINE');
assert.equal(sha(oldBytes[1]),oldGeography.sha256,'STALE_GEOGRAPHY_BASELINE');
const registry={schemaVersion:'geography-registry-v1',catalogRef:manifest.catalogRef,metadataRef:manifest.metadataRef,manifest:pin(manifestPath)};
const newBytes=[fs.readFileSync(pointerPath),Buffer.from(JSON.stringify(registry)+'\n')];
const report={schemaVersion:'chn-state-integration-activation-v1',before:{catalog:stage.baseline.pointer,geography:oldGeography},
  after:{catalog:pin(pointerPath),geography:registry},proof:provenance.incrementalVerification,metadataVerification,
  newGamesRequired:true,saveMigration:'No silent migration; old refs are preserved and rejected by new-catalog sessions.',activated:false};
if(process.argv.includes('--activate')) {
  const ci=process.argv.indexOf('--checkpoint-url');
  if(ci>=0){
    const url=new URL(process.argv[ci+1]);assert.ok(['127.0.0.1','localhost'].includes(url.hostname));
    const response=await fetch(new URL('/api/local-maintenance/operational-games/checkpoint',url),{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({operation:'checkpoint-all',expectedCatalogVersion:oldPointer.catalogVersion})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));report.gameCheckpoint={url:url.origin,result};
  }
  const replace=(file,bytes)=>{const temporary=`${file}.state-integration-${process.pid}.tmp`;fs.writeFileSync(temporary,bytes,{flag:'wx'});fs.renameSync(temporary,file);};
  try {
    for(let i=0;i<files.length;i++){assert.deepEqual(fs.readFileSync(files[i]),oldBytes[i],'ACTIVE_POINTER_CHANGED');replace(files[i],newBytes[i]);}
    report.activated=true;
  } catch(error) {
    for(let i=files.length-1;i>=0;i--)if(fs.readFileSync(files[i]).equals(newBytes[i]))replace(files[i],oldBytes[i]);
    throw error;
  }
}
const bytes=Buffer.from(JSON.stringify(report,null,2)+'\n');const destination=`reports/chn-state-integration-20261104/activation-${sha(bytes).slice(0,20)}.json`;
fs.mkdirSync(path.dirname(destination),{recursive:true});if(fs.existsSync(destination))assert.deepEqual(fs.readFileSync(destination),bytes);else fs.writeFileSync(destination,bytes,{flag:'wx'});
console.log(JSON.stringify({activated:report.activated,report:pin(destination),catalogVersion:pointer.catalogVersion,metadataRef:registry.metadataRef}));
