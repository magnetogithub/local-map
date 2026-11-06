import assert from 'node:assert/strict';
import {gzipSync,gunzipSync} from 'node:zlib';

// This accepted presentation is the game boundary decision, not an ADM1 lookup.
// Changing it requires an explicit new reviewed policy, never a raw-line fallback.
export const CHN_SIMPLIFIED_BOUNDARY_POLICY = Object.freeze({
  schemaVersion:'chn-simplified-state-boundaries-v1',
  acceptedDisplay:{path:'data/derived/chn-2020/internal-line-delivery-56b7e7dee436df260de7/delivery.json',
    sha256:'56b7e7dee436df260de72144c5357f62192ea6e485238e1774761e53847097a1',byteLength:5315344},
  acceptedPresentation:{path:'data/derived/chn-2020/province-render-8b7fa995667410d4d2be/index.json',
    sha256:'8b7fa995667410d4d2be83b04d5147f3600162167740f1c28e873b609d9d9615',byteLength:630925},
  method:'Retain accepted simplified shared-edge coordinates. State membership must agree with accepted groups and the exact state/micro edge partition. Complete previously null groups from the admitted membership ledger. Reject changed geometry, membership conflicts, missing policy or raw-line substitution.',
});

/** Verify the original topology before reusing its simplified projection.
 * Membership and draw classification must describe exactly the same partition. */
export function prepareSimplifiedStateLines({edges,records,checkedPin,digest}) {
  const checked=(p,label)=>JSON.parse(checkedPin(p,label)),policy=CHN_SIMPLIFIED_BOUNDARY_POLICY;
  const accepted=checked(policy.acceptedDisplay,'accepted-simplified-display');
  const presentation=checked(policy.acceptedPresentation,'accepted-simplified-membership');
  assert.equal(checked(accepted.verification,'accepted-simplified-proof').pass,true);
  assert.equal(checked(presentation.independentVerification,'accepted-membership-proof').pass,true);
  assert.deepEqual(accepted.catalogRef,presentation.catalogRef);
  const pointer=checked(accepted.inputs.pointer,'accepted-simplified-pointer');
  const detail=checked(accepted.inputs.detailIndex,'accepted-simplified-detail-index');
  const oldEdges=detail.edgeDetails.flatMap(s=>JSON.parse(gunzipSync(checkedPin(
    {...s.artifact,path:`${pointer.root}/${s.artifact.path}`},'accepted-edge-shard'))).edges);
  assert.equal(edges.length,oldEdges.length,'SIMPLIFIED_POLICY_EDGE_SET_CHANGED');
  const byId=new Map(edges.map(e=>[e.id,e]));
  for(const old of oldEdges){
    const edge=byId.get(old.id);assert.ok(edge,'SIMPLIFIED_POLICY_EDGE_ID_CHANGED');
    assert.deepEqual([edge.ordinal,edge.left,edge.right,edge.geometry],[old.ordinal,old.left,old.right,old.geometry],
      'SIMPLIFIED_POLICY_RAW_TOPOLOGY_CHANGED');
  }
  const current=new Map(records.filter(r=>r.countryId==='CHN').map(r=>[r.id,r]));
  assert.equal(current.size,presentation.cells.length,'SIMPLIFIED_POLICY_CELL_SET_CHANGED');
  for(const c of presentation.cells){
    const row=current.get(c.id);assert.ok(row,'SIMPLIFIED_POLICY_CELL_ID_CHANGED');
    if(c.renderProvinceId!==null)assert.equal(row.administrativeParentKey,`fine-macro:CHN:${c.renderProvinceId}`,
      'SIMPLIFIED_POLICY_STATE_CONFLICT');
  }
  const selected={province:[],micro:[]};
  for(const e of edges){
    if(!e.right)continue;
    const a=records[e.left-1],b=records[e.right-1];
    if(a.countryId==='CHN'&&b.countryId==='CHN')selected[a.administrativeParentKey===b.administrativeParentKey?'micro':'province'].push(e.ordinal);
  }
  const result={boundaryPolicy:policy};
  for(const kind of ['province','micro']){
    const entry=accepted[kind],bytes=Buffer.from(entry.payloadBase64,'base64');
    assert.equal(bytes.length,entry.artifact.byteLength);assert.equal(digest(bytes),entry.artifact.sha256);
    const value=JSON.parse(gunzipSync(bytes));
    assert.deepEqual(value.features.map(f=>f.id),selected[kind],'SIMPLIFIED_POLICY_STATE_PARTITION_CHANGED');
    assert.deepEqual(entry.edgeOrdinals,selected[kind]);result[kind]={value,entry};
  }
  return result;
}

export function writeStateIntegrationDelivery({stage,proof,edges,records,write,checkedPin,digest}) {
  const prepared=prepareSimplifiedStateLines({edges,records,checkedPin,digest});
  const lines=kind=>{
    const {value,entry}=prepared[kind];
    const bytes=gzipSync(Buffer.from(JSON.stringify(value)+'\n'),{level:9});
    assert.equal(digest(bytes),entry.artifact.sha256,'ACCEPTED_SIMPLIFICATION_ENCODING_CHANGED');
    const artifact=write(entry.artifact.path,value);
    assert.deepEqual(artifact,entry.artifact,'ACCEPTED_SIMPLIFICATION_BYTES_CHANGED');
    return {artifact,bounds:entry.bounds.map(Number),minZoom:2.2,maxZoom:7,edgeOrdinals:entry.edgeOrdinals};
  };
  const stateGeometry=write('detail/states/CHN.geojson.gz',JSON.parse(checkedPin(stage.stateGeometry,'state-unions-delivery')));
  write('metadata/CHN-state-integration.json',{schemaVersion:'chn-state-integration-delivery-v1',membership:stage.membership,
    independentVerification:proof,stateGeometry,boundaryPolicy:prepared.boundaryPolicy,province:lines('province'),micro:lines('micro'),
    method:prepared.boundaryPolicy.method});
}
