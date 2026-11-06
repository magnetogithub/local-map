// Publish a presentation-only repair after proving that game data is unchanged.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const option=name=>{const i=process.argv.indexOf(name);assert.ok(i>=0&&process.argv[i+1]&&!process.argv[i+1].startsWith('--'),name);return process.argv[i+1];};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const identity=(file,bytes)=>({path:file.replaceAll('\\','/'),sha256:sha(bytes),byteLength:bytes.length});
const pin=file=>identity(file,fs.readFileSync(file));
const read=file=>JSON.parse(fs.readFileSync(file));
const checkedBytes=p=>{const b=fs.readFileSync(p.path);assert.deepEqual(identity(p.path,b),p,'ARTIFACT_PIN_CHANGED:'+p.path);return b;};
const checked=p=>JSON.parse(checkedBytes(p));
const immutable=(file,bytes)=>{fs.mkdirSync(path.dirname(file),{recursive:true});if(fs.existsSync(file))assert.deepEqual(fs.readFileSync(file),bytes);else fs.writeFileSync(file,bytes,{flag:'wx'});return pin(file);};
const execute=(file,args)=>{const result=spawnSync(process.execPath,[file,...args],{encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});
  assert.equal(result.status,0,`${file}\n${result.stderr}\n${result.stdout}`);return JSON.parse(result.stdout);};
const files=['data/runtime/operational-catalog/current.json','data/runtime/geography/current.json'];
const pointerPath=option('--pointer'),manifestPath=option('--metadata-manifest');
const previousPointerPin=pin(option('--previous-pointer')),previousGeographyPin=pin(option('--previous-geography'));
const beforeBytes=[checkedBytes(previousPointerPin),checkedBytes(previousGeographyPin)];
const requireBaseline=()=>files.forEach((file,i)=>assert.deepEqual(fs.readFileSync(file),beforeBytes[i],'ACTIVE_POINTER_CHANGED:'+file));
requireBaseline();
const previousPointer=JSON.parse(beforeBytes[0]),previousGeography=JSON.parse(beforeBytes[1]);
const pointerPin=pin(pointerPath),pointer=checked(pointerPin),manifestPin=pin(manifestPath),manifest=checked(manifestPin);
assert.notEqual(pointer.catalogVersion,previousPointer.catalogVersion,'NEW_PRESENTATION_CATALOG_REQUIRED');
function catalogData(p){
  assert.ok(p.root.startsWith('data/derived/'),'DERIVED_CATALOG_REQUIRED');
  const index=checked({path:`${p.root}/artifact-index.json`,...p.index}),assets=new Map();
  for(const a of index.artifacts){assert.ok(!assets.has(a.path),'DUPLICATE_ARTIFACT');assert.ok(!path.isAbsolute(a.path)&&!a.path.split(/[\\/]/).includes('..'),'UNSAFE_ARTIFACT_PATH');
    assets.set(a.path,a);checkedBytes({...a,path:`${p.root}/${a.path}`});}
  const json=file=>{assert.ok(assets.has(file),'UNINDEXED_CATALOG_FILE:'+file);return checked({...assets.get(file),path:`${p.root}/${file}`});};
  const descriptor=json('catalog.json');assert.equal(p.catalogVersion,descriptor.catalogRef.catalogVersion);
  return {index,assets,json,descriptor,provenance:json('provenance.json'),stamp:json('metadata/CHN-state-integration.json')};
}
const old=catalogData(previousPointer),next=catalogData(pointer);
assert.deepEqual(previousGeography.catalogRef,old.descriptor.catalogRef,'PREVIOUS_REGISTRY_CATALOG_MISMATCH');
const previousManifest=checked(previousGeography.manifest);assert.deepEqual(previousManifest.catalogRef,old.descriptor.catalogRef);
assert.deepEqual(previousManifest.metadataRef,previousGeography.metadataRef);
for(const value of [old,next])assert.equal(value.provenance.stage,'CHN-state-integration');
assert.equal(next.provenance.inputRoot,old.provenance.inputRoot,'GAME_INPUT_CHANGED');
assert.deepEqual(next.provenance.stateIntegration,old.provenance.stateIntegration,'STATE_INTEGRATION_INPUTS_CHANGED');
assert.deepEqual(next.provenance.incrementalVerification,old.provenance.incrementalVerification,'GEOMETRY_PROOF_CHANGED');
for(const key of ['geometryRoot','topologyRoot'])assert.equal(next.descriptor.catalogRef[key],old.descriptor.catalogRef[key],key.toUpperCase()+'_CHANGED');
assert.deepEqual(next.descriptor.indexRoots,old.descriptor.indexRoots,'GAME_INDEX_ROOTS_CHANGED');
assert.deepEqual(next.stamp.membership,old.stamp.membership,'MEMBERSHIP_CHANGED');
assert.deepEqual(next.stamp.stateGeometry,old.stamp.stateGeometry,'STATE_UNION_CHANGED');
assert.deepEqual(next.stamp.independentVerification,old.stamp.independentVerification,'STATE_PROOF_CHANGED');
const acceptedDisplayPin={path:'data/derived/chn-2020/internal-line-delivery-56b7e7dee436df260de7/delivery.json',
  sha256:'56b7e7dee436df260de72144c5357f62192ea6e485238e1774761e53847097a1',byteLength:5315344};
const acceptedPresentationPin={path:'data/derived/chn-2020/province-render-8b7fa995667410d4d2be/index.json',
  sha256:'8b7fa995667410d4d2be83b04d5147f3600162167740f1c28e873b609d9d9615',byteLength:630925};
const acceptedDisplay=checked(acceptedDisplayPin);checked(acceptedPresentationPin);
assert.equal(next.stamp.boundaryPolicy?.schemaVersion,'chn-simplified-state-boundaries-v1','SIMPLIFICATION_POLICY_REQUIRED');
assert.deepEqual(next.stamp.boundaryPolicy.acceptedDisplay,acceptedDisplayPin);
assert.deepEqual(next.stamp.boundaryPolicy.acceptedPresentation,acceptedPresentationPin);
for(const kind of ['province','micro']){
  assert.deepEqual(next.stamp[kind].edgeOrdinals,old.stamp[kind].edgeOrdinals,'GAME_BOUNDARY_PARTITION_CHANGED');
  assert.deepEqual(next.stamp[kind].edgeOrdinals,acceptedDisplay[kind].edgeOrdinals,'ACCEPTED_PARTITION_CHANGED');
  assert.deepEqual(next.stamp[kind].artifact,acceptedDisplay[kind].artifact,'ACCEPTED_SIMPLIFIED_ASSET_CHANGED');
  assert.deepEqual(checkedBytes({...next.stamp[kind].artifact,path:`${pointer.root}/${next.stamp[kind].artifact.path}`}),
    Buffer.from(acceptedDisplay[kind].payloadBase64,'base64'),'SIMPLIFIED_COORDINATES_CHANGED');
}
// Root-bearing descriptors are re-emitted with the new catalog version and
// render root. Their complete remaining content must stay identical.
const descriptors=new Map([['catalog.json','catalogRef'],['manifest.json','ref'],['tile-index.json','ref'],['detail-index.json','ref']]);
const withoutPresentationRef=(value,key,file)=>{const copy=structuredClone(value);for(const name of ['catalogVersion','renderArtifactRoot','manifestPath'])delete copy[key][name];
  if(file==='manifest.json'){delete copy.tileIndex;delete copy.detailIndex;}return copy;};
for(const value of [old,next]){
  const deliveryManifest=value.json('manifest.json');
  assert.deepEqual(deliveryManifest.tileIndex,value.assets.get('tile-index.json'),'MANIFEST_TILE_INDEX_PIN_CHANGED');
  assert.deepEqual(deliveryManifest.detailIndex,value.assets.get('detail-index.json'),'MANIFEST_DETAIL_INDEX_PIN_CHANGED');
}
const mutable=new Set(['provenance.json','metadata/CHN-state-integration.json',...descriptors.keys()]);
const oldPaths=[...old.assets.keys()].filter(p=>!p.startsWith('display/')).sort(),nextPaths=[...next.assets.keys()].filter(p=>!p.startsWith('display/')).sort();
assert.deepEqual(nextPaths,oldPaths,'GAME_ARTIFACT_SET_CHANGED');
let unchangedArtifacts=0;const descriptorChanges=[];
for(const file of oldPaths){
  if(descriptors.has(file)){const key=descriptors.get(file);assert.deepEqual(withoutPresentationRef(next.json(file),key,file),withoutPresentationRef(old.json(file),key,file),'NON_PRESENTATION_DESCRIPTOR_CHANGED:'+file);descriptorChanges.push(file);continue;}
  if(mutable.has(file))continue;
  assert.deepEqual(next.assets.get(file),old.assets.get(file),'GAME_ARTIFACT_BYTES_CHANGED:'+file);unchangedArtifacts++;
}
for(const [value,expected]of [[old,old.stamp],[next,next.stamp]])assert.deepEqual([...value.assets.keys()].filter(p=>p.startsWith('display/')).sort(),
  [expected.province.artifact.path,expected.micro.artifact.path].sort(),'UNEXPECTED_DISPLAY_ASSET');
assert.equal(manifest.purpose,'production');assert.deepEqual(manifest.catalogRef,next.descriptor.catalogRef);
const deliveryVerification=execute('scripts/chn-2020/verify-state-delivery.mjs',['--pointer',pointerPath]);
const deliveryProof=checked(deliveryVerification.report);assert.equal(deliveryProof.pass,true);assert.deepEqual(deliveryProof.pointer,pointerPin);
const metadataVerification=execute('scripts/geography/build-current-metadata.cjs',['--verify',manifestPath,'--pointer',pointerPath]);
assert.equal(metadataVerification.status,'validated-metadata-only');
requireBaseline();
const registry={schemaVersion:'geography-registry-v1',catalogRef:manifest.catalogRef,metadataRef:manifest.metadataRef,manifest:manifestPin};
const afterBytes=[checkedBytes(pointerPin),Buffer.from(JSON.stringify(registry)+'\n')];
const report={schemaVersion:'chn-simplified-state-delivery-activation-v1',activated:false,
  before:{catalog:previousPointerPin,geography:previousGeographyPin},after:{catalog:pointerPin,geography:registry,
    runtimePointerPins:files.map((file,i)=>identity(file,afterBytes[i]))},boundaryPolicy:next.stamp.boundaryPolicy,
  unchanged:{inputRoot:next.provenance.inputRoot,membership:next.stamp.membership,stateGeometry:next.stamp.stateGeometry,
    geometryRoot:next.descriptor.catalogRef.geometryRoot,topologyRoot:next.descriptor.catalogRef.topologyRoot,indexRoots:next.descriptor.indexRoots,
    artifactCount:unchangedArtifacts},descriptorChanges,deliveryVerification:deliveryVerification.report,metadataVerification,
  code:pin('scripts/chn-2020/activate-simplified-state-delivery.mjs'),
  newGamesRequired:true,saveMigration:'Old catalog games remain preserved; no silent migration.',
  checks:{liveBaselineMatches:true,allOldAndNewArtifactPins:true,gameDataUnchanged:true,acceptedSimplifiedCoordinates:true,independentDeliveryVerified:true,commonMetadataVerified:true}};
const writeReport=()=>{const bytes=Buffer.from(JSON.stringify(report,null,2)+'\n');return immutable(`reports/chn-boundary-lock-20261106/activation-${sha(bytes).slice(0,20)}.json`,bytes);};
if(process.argv.includes('--activate')){
  const checkpointIndex=process.argv.indexOf('--checkpoint-url');
  if(checkpointIndex>=0){
    const url=new URL(option('--checkpoint-url'));assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&url.protocol==='http:'&&!url.username&&!url.password,'LOCAL_CHECKPOINT_ONLY');
    const response=await fetch(new URL('/api/local-maintenance/operational-games/checkpoint',url),{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({operation:'checkpoint-all',expectedCatalogVersion:previousPointer.catalogVersion})});
    const result=await response.json();assert.ok(response.ok&&result.pass===true&&result.activeCatalogVersion===previousPointer.catalogVersion,JSON.stringify(result));report.gameCheckpoint={url:url.origin,result};
  }
  const replace=(file,bytes)=>{const temporary=`${file}.simplified-state-${process.pid}.tmp`;fs.writeFileSync(temporary,bytes,{flag:'wx'});fs.renameSync(temporary,file);};
  try{
    requireBaseline();
    for(let i=0;i<files.length;i++){assert.deepEqual(fs.readFileSync(files[i]),beforeBytes[i],'ACTIVE_POINTER_CHANGED');replace(files[i],afterBytes[i]);}
    files.forEach((file,i)=>assert.deepEqual(fs.readFileSync(file),afterBytes[i],'POINTER_SWITCH_FAILED'));
    report.activated=true;
  }catch(error){
    report.activationError=error instanceof Error?error.message:String(error);report.rollback={restored:[],skippedChangedPointers:[]};
    for(let i=files.length-1;i>=0;i--){if(fs.readFileSync(files[i]).equals(afterBytes[i])){replace(files[i],beforeBytes[i]);report.rollback.restored.push(files[i]);}
      else if(!fs.readFileSync(files[i]).equals(beforeBytes[i]))report.rollback.skippedChangedPointers.push(files[i]);}
    if(report.gameCheckpoint&&fs.readFileSync(files[0]).equals(beforeBytes[0])){
      try{const response=await fetch(new URL('/api/local-maintenance/operational-games/checkpoint',report.gameCheckpoint.url),{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({operation:'abort-checkpoint',expectedCatalogVersion:previousPointer.catalogVersion})});
        const result=await response.json();assert.ok(response.ok&&result.pass===true,JSON.stringify(result));report.rollback.checkpointAbort=result;
      }catch(abortError){report.rollback.checkpointAbortError=abortError instanceof Error?abortError.message:String(abortError);}
    }
    const failed=writeReport();throw Error(`SIMPLIFIED_STATE_ACTIVATION_FAILED:${failed.path}:${report.activationError}`);
  }
}
const output=writeReport();
console.log(JSON.stringify({activated:report.activated,report:output,catalogVersion:pointer.catalogVersion,metadataRef:manifest.metadataRef,unchangedArtifacts}));
