import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {acceptStateIntegration} from './state-integration-gate.mjs';

function fixture() {
  const files=new Map(),digest=b=>createHash('sha256').update(b).digest('hex');
  const put=(path,v)=>{const b=Buffer.from(JSON.stringify(v));files.set(path,b);return {path,sha256:digest(b),byteLength:b.length};};
  const state='fine-macro:CHN:macro:CHN:CN-13',id='territory:catalog:'+'1'.repeat(64);
  const baselineBundle=put('old/bundle.json',{}),pointer=put('old/pointer.json',{root:'old'});
  const provenance=put('old/provenance.json',{inputRoot:baselineBundle.sha256});
  const membership=put('new/membership.json',{schemaVersion:'chn-state-membership-v1',code:[],provinces:[{provinceId:id,stateId:state,parentStatus:'game-assigned',administrativeTruthClaim:false}]});
  const stateGeometry=put('new/states.json',{membership});
  const stage={schemaVersion:'chn-state-integration-v1',countryId:'CHN',baseline:{pointer,bundle:baselineBundle,provenance},membership,stateGeometry,code:[]};
  const bundle={report:{stateIntegration:stage},records:[{id,countryId:'CHN',administrativeParentKey:state}],parents:{administrative:[{parentKey:state,kind:'administrative',sourceCountryId:'CHN'}]}};
  const inputBytes=Buffer.from(JSON.stringify(bundle));
  const checks=Object.fromEntries(['exactProvinceIds','exactProvinceGeometry','nonTargetPreservation','seedAndPreviousPreservation','historicalProofPreservation','exactMembership','sourceLedgerComplete','manualMergeConflictResolved','sourceFreeIncluded','stateUnionEquality','nationalUnionEquality','zeroPositiveOverlap','labelsInside'].map(k=>[k,true]));
  const proof={schemaVersion:'chn-state-integration-verification-v1',pass:true,after:{sha256:digest(inputBytes),byteLength:inputBytes.length},before:baselineBundle,baselinePointer:pointer,membership,stateGeometry,checks,counts:{provinces:1},code:[]};
  const checkedPin=p=>{const b=files.get(p.path);assert.ok(b);assert.equal(digest(b),p.sha256);assert.equal(b.length,p.byteLength);return b;};
  return {bundle,inputBytes,proof,files,put,digest,checkedPin};
}
const run=f=>acceptStateIntegration({...f,proofBytes:Buffer.from(JSON.stringify(f.proof))});
test('admits a proof-bound membership upgrade',()=>{const f=fixture();assert.deepEqual(run(f).baselinePointer,{root:'old'});});
test('rejects a missing, failed or unexecuted required check',()=>{for(const v of [undefined,false,'not-run']){const f=fixture();f.proof.checks.stateUnionEquality=v;assert.throws(()=>run(f));}});
test('rejects a proof for different exact candidate bytes',()=>{const f=fixture();f.inputBytes=Buffer.concat([f.inputBytes,Buffer.from('\n')]);assert.throws(()=>run(f));});
test('rejects an absent or wrong-country State',()=>{for(const country of ['KOR',null]){const f=fixture();if(country)f.bundle.parents.administrative[0].sourceCountryId=country;else f.bundle.parents.administrative=[];assert.throws(()=>run(f));}});
test('rejects promoting a game allocation into an official truth claim',()=>{const f=fixture();const m=JSON.parse(f.files.get('new/membership.json'));m.provinces[0].administrativeTruthClaim=true;const p=f.put('new/membership.json',m);f.bundle.report.stateIntegration.membership=p;f.proof.membership=p;const g=f.put('new/states.json',{membership:p});f.bundle.report.stateIntegration.stateGeometry=g;f.proof.stateGeometry=g;assert.throws(()=>run(f));});
test('rejects a changed original baseline',()=>{const f=fixture();f.files.set('old/bundle.json',Buffer.from('{"changed":true}'));assert.throws(()=>run(f));});
