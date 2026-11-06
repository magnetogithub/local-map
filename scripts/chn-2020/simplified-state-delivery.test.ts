// @vitest-environment node
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {expect,it} from 'vitest';
import {CHN_SIMPLIFIED_BOUNDARY_POLICY,prepareSimplifiedStateLines,writeStateIntegrationDelivery} from './package-state-delivery.mjs';

const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
type Pin={path:string;sha256:string;byteLength:number};
const checkedPin=(p:Pin)=>{const bytes=fs.readFileSync(p.path);expect(bytes.length).toBe(p.byteLength);expect(digest(bytes)).toBe(p.sha256);return bytes;};
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8'));
const pointer=read(process.env.CHN_CATALOG_POINTER??'data/runtime/operational-catalog/current.json');
const descriptor=read(`${pointer.root}/catalog.json`),detail=read(`${pointer.root}/detail-index.json`);
const provenance=read(`${pointer.root}/provenance.json`);
const parents=JSON.parse(gunzipSync(fs.readFileSync(`${pointer.root}/metadata/parents.json.gz`)));
const records:Array<{id:string;countryId:string;administrativeParentKey:string}>=[];
for(const countryId of descriptor.countryOrder){
  const metadata=JSON.parse(gunzipSync(fs.readFileSync(`${pointer.root}/metadata/countries/${countryId}.json.gz`)));
  for(const [ordinal,id,admin] of metadata.rows)records[ordinal-1]={id,countryId,administrativeParentKey:parents.administrative[admin-1].parentKey};
}
const edges=detail.edgeDetails.flatMap((s:{artifact:Pin})=>JSON.parse(gunzipSync(checkedPin({...s.artifact,path:`${pointer.root}/${s.artifact.path}`}))).edges);
const accepted=JSON.parse(checkedPin(CHN_SIMPLIFIED_BOUNDARY_POLICY.acceptedDisplay));
const presentation=JSON.parse(checkedPin(CHN_SIMPLIFIED_BOUNDARY_POLICY.acceptedPresentation));
const fixture={edges,records,checkedPin,digest};

it('retains the accepted simplified coordinates and the current State partition together',()=>{
  const result=prepareSimplifiedStateLines(fixture);
  expect(result.boundaryPolicy).toEqual(CHN_SIMPLIFIED_BOUNDARY_POLICY);
  for(const kind of ['province','micro'] as const){
    const {value,entry}=result[kind],bytes=gzipSync(Buffer.from(JSON.stringify(value)+'\n'),{level:9});
    expect(bytes.equals(Buffer.from(accepted[kind].payloadBase64,'base64'))).toBe(true);
    expect(value.features.map((f:{id:number})=>f.id)).toEqual(entry.edgeOrdinals);
    let simplifiedVertices=0,rawVertices=0;
    for(const feature of value.features){
      const edge=edges[feature.id-1],a=records[edge.left-1],b=records[edge.right-1];
      expect(a.countryId).toBe('CHN');expect(b.countryId).toBe('CHN');
      expect(a.administrativeParentKey===b.administrativeParentKey).toBe(kind==='micro');
      simplifiedVertices+=feature.geometry.coordinates.length;rawVertices+=edge.geometry.coordinates.length;
    }
    expect(simplifiedVertices).toBeLessThan(rawVertices);
  }
},120000);

it('rejects a province State which conflicts with the accepted simplified boundary groups',()=>{
  const known=presentation.cells.find((c:{renderProvinceId:string|null})=>c.renderProvinceId!==null);
  const changed=records.map(r=>r.id===known.id?{...r,administrativeParentKey:'fine-macro:CHN:macro:CHN:CN-00'}:r);
  expect(()=>prepareSimplifiedStateLines({...fixture,records:changed})).toThrow('SIMPLIFIED_POLICY_STATE_CONFLICT');
},120000);

it('rejects changed shared source coordinates before reusing their simplified projection',()=>{
  const ordinal=accepted.province.edgeOrdinals[0];
  const changed=edges.map((e:{ordinal:number;geometry:{coordinates:number[][]}})=>e.ordinal===ordinal?
    {...e,geometry:{...e.geometry,coordinates:e.geometry.coordinates.map((p:number[],n:number)=>n===0?[p[0]+0.001,p[1]]:p)}}:e);
  expect(()=>prepareSimplifiedStateLines({...fixture,edges:changed})).toThrow('SIMPLIFIED_POLICY_RAW_TOPOLOGY_CHANGED');
},120000);

it('rejects a delivery writer which substitutes raw coordinates despite correct State membership',()=>{
  const write=(file:string,value:unknown)=>{
    let encoded=value;
    if(file.startsWith('display/chn-')){
      const kind=file.includes('province-lines-')?'province':'micro';
      encoded={type:'FeatureCollection',features:accepted[kind].edgeOrdinals.map((ordinal:number)=>
        ({type:'Feature',id:ordinal,properties:{},geometry:edges[ordinal-1].geometry}))};
    }
    const bytes=gzipSync(Buffer.from(JSON.stringify(encoded)+'\n'),{level:9});
    return {path:file,sha256:digest(bytes),byteLength:bytes.length};
  };
  expect(()=>writeStateIntegrationDelivery({...fixture,stage:provenance.stateIntegration,proof:provenance.incrementalVerification,write}))
    .toThrow('ACCEPTED_SIMPLIFICATION_BYTES_CHANGED');
},120000);
