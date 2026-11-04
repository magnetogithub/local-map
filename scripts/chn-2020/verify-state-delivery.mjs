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
for(const entry of [stamp.province,stamp.micro]){
  const features=gzip(entry.artifact.path).features;assert.deepEqual(features.map(f=>f.id),entry.edgeOrdinals);
  for(const f of features)assert.deepEqual(f.geometry,edges[f.id-1].geometry);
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
  counts:{assets:assets.size,tiles,decodedEdgeInstances,stateBoundaryEdges:boundary.length,microEdges:micro.length,cells:actual.size},
  checks:{allArtifactPins:true,provinceGeometryBytesUnchanged:true,nonTargetMembershipUnchanged:true,seedHistoryRootUnchanged:true,
    stateMembershipMatches:true,deliveredStateGeometryMatches:true,exactStateLineGeometry:true,allTileFillUnchanged:true,allTileEdgeCoordinatesUnchanged:true,tileStateClassificationMatches:true},
  code:[pin('scripts/chn-2020/verify-state-delivery.mjs')],executedCodeCommit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()};
const output=Buffer.from(JSON.stringify(report,null,2)+'\n'),file=`reports/chn-state-integration-20261104/delivery-${sha(output).slice(0,20)}.json`;
if(fs.existsSync(file))assert.deepEqual(fs.readFileSync(file),output);else fs.writeFileSync(file,output,{flag:'wx'});
console.log(JSON.stringify({report:pin(file),counts:report.counts,checks:report.checks}));
