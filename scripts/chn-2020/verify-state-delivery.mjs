import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {VectorTile} from '@mapbox/vector-tile';
import {PbfReader} from 'pbf';
const i=process.argv.indexOf('--pointer');assert.ok(i>=0);const pointerPath=process.argv[i+1];
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin=p=>{const b=fs.readFileSync(p);return {path:p,sha256:sha(b),byteLength:b.length};};
const read=p=>JSON.parse(fs.readFileSync(p));
const checked=p=>{assert.deepEqual(pin(p.path),p);return read(p.path);};
// Independent acceptance pins: membership completeness must never authorize a
// return to the unsimplified presentation which caused the reported regression.
const acceptedDisplayPin={path:'data/derived/chn-2020/internal-line-delivery-56b7e7dee436df260de7/delivery.json',
  sha256:'56b7e7dee436df260de72144c5357f62192ea6e485238e1774761e53847097a1',byteLength:5315344};
const acceptedPresentationPin={path:'data/derived/chn-2020/province-render-8b7fa995667410d4d2be/index.json',
  sha256:'8b7fa995667410d4d2be83b04d5147f3600162167740f1c28e873b609d9d9615',byteLength:630925};
const pointer=read(pointerPath),index=checked({path:`${pointer.root}/artifact-index.json`,...pointer.index});
const assets=new Map(index.artifacts.map(p=>[p.path,p]));
assert.equal(assets.size,index.artifacts.length);
const bytes=file=>{const p=assets.get(file),b=fs.readFileSync(`${pointer.root}/${file}`);assert.equal(b.length,p.byteLength);assert.equal(sha(b),p.sha256);return b;};
for(const p of index.artifacts)bytes(p.path);
const json=file=>JSON.parse(bytes(file)),gzip=file=>JSON.parse(gunzipSync(bytes(file)));
const descriptor=json('catalog.json'),provenance=json('provenance.json'),stage=provenance.stateIntegration;
assert.equal(provenance.stage,'CHN-state-integration');
const baseline=checked(stage.baseline.pointer),oldDescriptor=read(`${baseline.root}/catalog.json`);
const membership=checked(stage.membership),sourceGeometry=checked(stage.stateGeometry);
const proof=checked(provenance.incrementalVerification);assert.equal(proof.pass,true);assert.equal(proof.after.sha256,provenance.inputRoot);
assert.equal(descriptor.catalogRef.geometryRoot,oldDescriptor.catalogRef.geometryRoot,'GEOMETRY_ROOT_CHANGED');
assert.equal(descriptor.indexRoots.catalogOrder,oldDescriptor.indexRoots.catalogOrder,'ID_ORDER_CHANGED');
assert.equal(descriptor.indexRoots.previousParent,oldDescriptor.indexRoots.previousParent,'HISTORY_ROOT_CHANGED');
const parents=gzip('metadata/parents.json.gz'),oldParents=JSON.parse(gunzipSync(fs.readFileSync(`${baseline.root}/metadata/parents.json.gz`)));
assert.deepEqual(parents.previous,oldParents.previous);
const actual=new Map(),cellsByOrdinal=new Map();
for(const country of descriptor.countryOrder){
  const rows=gzip(`metadata/countries/${country}.json.gz`).rows;
  const oldRows=JSON.parse(gunzipSync(fs.readFileSync(`${baseline.root}/metadata/countries/${country}.json.gz`))).rows;
  assert.equal(rows.length,oldRows.length);
  for(let j=0;j<rows.length;j++){
    const [ordinal,id,a,p]=rows[j],old=oldRows[j];assert.equal(ordinal,old[0]);assert.equal(id,old[1]);assert.equal(p,old[3]);
    const parent=parents.administrative[a-1],oldParent=oldParents.administrative[old[2]-1];
    assert.equal(parent.sourceCountryId,country);
    if(country!=='CHN')assert.equal(parent.parentKey,oldParent.parentKey);
    actual.set(id,{stateId:parent.parentKey,country,ordinal});cellsByOrdinal.set(ordinal,{stateId:parent.parentKey,country,id});
  }
  // All exact delivery polygons, including every island/hole, stay byte-identical.
  assert.deepEqual(bytes(`detail/countries/${country}.geojson.gz`),fs.readFileSync(`${baseline.root}/detail/countries/${country}.geojson.gz`));
}
for(const row of membership.provinces)assert.equal(actual.get(row.provinceId)?.stateId,row.stateId);
assert.equal(membership.provinces.length,[...actual.values()].filter(c=>c.country==='CHN').length);
const stamp=json('metadata/CHN-state-integration.json');assert.deepEqual(stamp.membership,stage.membership);
assert.deepEqual(gzip(stamp.stateGeometry.path),sourceGeometry);
const detail=json('detail-index.json'),edges=[];
for(const shard of detail.edgeDetails)edges.push(...gzip(shard.artifact.path).edges);
const boundary=[],micro=[];
for(const e of edges){
  const a=cellsByOrdinal.get(e.left),b=cellsByOrdinal.get(e.right);
  if(b&&a.country==='CHN'&&b.country==='CHN'){
    const different=a.stateId!==b.stateId;assert.equal(e.flags.administrative,different);
    assert.equal(e.boundaryClass,different?'administrative':'operational');(different?boundary:micro).push(e.ordinal);
  }
}
assert.deepEqual(boundary,stamp.province.edgeOrdinals);assert.deepEqual(micro,stamp.micro.edgeOrdinals);
assert.equal(stamp.boundaryPolicy?.schemaVersion,'chn-simplified-state-boundaries-v1','SIMPLIFIED_STATE_BOUNDARY_POLICY_REQUIRED');
assert.deepEqual(stamp.boundaryPolicy.acceptedDisplay,acceptedDisplayPin);
assert.deepEqual(stamp.boundaryPolicy.acceptedPresentation,acceptedPresentationPin);
const acceptedDisplay=checked(acceptedDisplayPin),acceptedPresentation=checked(acceptedPresentationPin);
const acceptedProducer=checked(acceptedDisplay.producer),acceptedProof=checked(acceptedDisplay.verification);
assert.equal(acceptedProducer.pass,true);assert.equal(acceptedProof.pass,true);
assert.deepEqual(acceptedProof.producer,acceptedDisplay.producer);
assert.deepEqual(acceptedProducer.inputs,acceptedDisplay.inputs);
assert.deepEqual(acceptedProducer.catalogRef,acceptedDisplay.catalogRef);
assert.deepEqual(acceptedProof.baseCatalogRef,acceptedDisplay.catalogRef);
assert.deepEqual(acceptedPresentation.independentVerification,acceptedDisplay.verification);
assert.deepEqual(acceptedPresentation.catalogRef,acceptedDisplay.catalogRef);
for(const p of [...Object.values(acceptedDisplay.inputs),...acceptedProof.sourcePins,acceptedProducer.code,acceptedProof.verifier])assert.deepEqual(pin(p.path),p);
assert.deepEqual(checked(acceptedPresentation.acceptedPresentation).cells,acceptedPresentation.cells);
const acceptedPointer=checked(acceptedDisplay.inputs.pointer);
assert.deepEqual(acceptedPointer,baseline,'ACCEPTED_DISPLAY_BASELINE_CHANGED');
const acceptedDetail=checked(acceptedDisplay.inputs.detailIndex),acceptedEdges=[];
for(const shard of acceptedDetail.edgeDetails){
  const file=`${acceptedPointer.root}/${shard.artifact.path}`;
  assert.deepEqual(pin(file),{...shard.artifact,path:file});
  acceptedEdges.push(...JSON.parse(gunzipSync(fs.readFileSync(file))).edges);
}
assert.equal(acceptedEdges.length,edges.length);
for(let n=0;n<edges.length;n++){
  const current=edges[n],previous=acceptedEdges[n];
  assert.deepEqual([current.id,current.ordinal,current.left,current.right],[previous.id,previous.ordinal,previous.left,previous.right],'SIMPLIFIED_EDGE_IDENTITY_CHANGED');
  assert.deepEqual(current.geometry,previous.geometry,'SIMPLIFIED_EDGE_SOURCE_COORDINATES_CHANGED');
}
assert.equal(acceptedPresentation.cells.length,membership.provinces.length);
let retainedDisplayMemberships=0,resolvedPreviouslyNullMemberships=0;
for(const row of acceptedPresentation.cells){
  const current=actual.get(row.id);assert.ok(current&&current.country==='CHN');assert.equal(current.ordinal,row.ordinal);
  if(row.renderProvinceId!==null){
    assert.equal(current.stateId,`fine-macro:CHN:${row.renderProvinceId}`,'ACCEPTED_SIMPLIFIED_DISPLAY_MEMBERSHIP_CHANGED');retainedDisplayMemberships++;
  }else resolvedPreviouslyNullMemberships++;
}
const displayMetrics={};
for(const kind of ['province','micro']){
  const entry=stamp[kind],accepted=acceptedDisplay[kind],acceptedBytes=Buffer.from(accepted.payloadBase64,'base64');
  assert.equal(sha(acceptedBytes),accepted.artifact.sha256);assert.equal(acceptedBytes.length,accepted.artifact.byteLength);
  assert.deepEqual(entry.edgeOrdinals,accepted.edgeOrdinals,'SIMPLIFIED_BOUNDARY_CLASSIFICATION_CHANGED');
  assert.deepEqual(entry.artifact,accepted.artifact,'SIMPLIFIED_BOUNDARY_ARTIFACT_CHANGED');
  assert.deepEqual(entry.bounds,accepted.bounds.map(Number));assert.equal(entry.minZoom,accepted.minZoom);assert.equal(entry.maxZoom,accepted.maxZoom);
  assert.deepEqual(bytes(entry.artifact.path),acceptedBytes,'SIMPLIFIED_BOUNDARY_COORDINATES_REPLACED');
  assert.deepEqual(acceptedProof.artifacts[kind],acceptedProducer[`${kind}Geometry`]);
  const collection=gzip(entry.artifact.path);assert.deepEqual(collection,checked(acceptedProof.artifacts[kind]));
  const features=collection.features;assert.deepEqual(features.map(f=>f.id),entry.edgeOrdinals);
  const rawVertices=features.reduce((n,f)=>n+edges[f.id-1].geometry.coordinates.length,0);
  const vertices=features.reduce((n,f)=>n+f.geometry.coordinates.length,0);
  assert.ok(vertices<rawVertices,'UNSIMPLIFIED_BOUNDARY_REGRESSION');
  displayMetrics[kind]={edges:features.length,vertices,rawVertices,byteLength:acceptedBytes.length};
}
// Decode every delivered tile. Fill and edge coordinates must be identical to
// the former accepted delivery; only CHN internal boundary classifications change.
const layer=(tile,name)=>{const l=tile.layers[name];return l?Array.from({length:l.length},(_,n)=>{const f=l.feature(n);return {id:f.id,type:f.type,geometry:f.loadGeometry().map(r=>r.map(p=>[p.x,p.y]))};}):[];};
let tiles=0,decodedEdgeInstances=0;
for(const p of index.artifacts.filter(p=>p.path.startsWith('tiles/'))){
  const tile=new VectorTile(new PbfReader(gunzipSync(bytes(p.path))));
  const old=new VectorTile(new PbfReader(gunzipSync(fs.readFileSync(`${baseline.root}/${p.path}`))));
  assert.deepEqual(layer(tile,'territories'),layer(old,'territories'),'TILE_FILL_CHANGED:'+p.path);
  assert.deepEqual(layer(tile,'edges'),layer(old,'edges'),'TILE_EDGE_GEOMETRY_CHANGED:'+p.path);
  const z=Number(p.path.split('/')[1]),admin=[];
  const l=tile.layers.edges;
  if(l)for(let j=0;j<l.length;j++){
    const f=l.feature(j),edge=edges[f.id-1];assert.ok(edge);assert.equal(f.properties.a,Number(edge.flags.administrative));
    if(edge.flags.administrative)admin.push(f.id);decodedEdgeInstances++;
  }
  assert.deepEqual(layer(tile,'administrative').map(f=>f.id),z>=4?admin:[]);
  tiles++;
}
const report={schemaVersion:'chn-state-delivery-verification-v1',pass:true,pointer:pin(pointerPath),catalogRef:descriptor.catalogRef,
  membership:stage.membership,stateGeometry:stage.stateGeometry,independentGeometryProof:provenance.incrementalVerification,
  boundaryPolicy:stamp.boundaryPolicy,displayMetrics,retainedDisplayMemberships,resolvedPreviouslyNullMemberships,
  counts:{assets:assets.size,tiles,decodedEdgeInstances,stateBoundaryEdges:boundary.length,microEdges:micro.length,cells:actual.size},
  checks:{allArtifactPins:true,provinceGeometryBytesUnchanged:true,nonTargetMembershipUnchanged:true,seedHistoryRootUnchanged:true,
    stateMembershipMatches:true,deliveredStateGeometryMatches:true,acceptedSimplifiedStateLineGeometry:true,acceptedDisplayMembershipsPreserved:true,
    rawEdgeSourcesUnchanged:true,allTileFillUnchanged:true,allTileEdgeCoordinatesUnchanged:true,tileStateClassificationMatches:true},
  code:[pin('scripts/chn-2020/verify-state-delivery.mjs')],executedCodeCommit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()};
const output=Buffer.from(JSON.stringify(report,null,2)+'\n'),file=`reports/chn-state-integration-20261104/delivery-${sha(output).slice(0,20)}.json`;
if(fs.existsSync(file))assert.deepEqual(fs.readFileSync(file),output);else fs.writeFileSync(file,output,{flag:'wx'});
console.log(JSON.stringify({report:pin(file),counts:report.counts,checks:report.checks}));
