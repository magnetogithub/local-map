// @vitest-environment node
import {beforeAll, expect, it} from 'vitest';
import {loadOperationalCatalog} from '../world/operational-catalog.server';
import {loadProductionGeography} from './production-geography.server';
import {loadCHNProvincePresentation} from '../map/chn-province-presentation.server';
import {readIntegratedStateDelivery} from '../map/integrated-state-delivery.server';
import {readAllGeographyMembers} from './state-province-index.server';
import {geographyCountryIdSchema} from './state-province-contract';
import type {GeographySnapshot} from './state-province-io';

const catalog=loadOperationalCatalog();
let snapshot: GeographySnapshot;
beforeAll(async()=>{
  const result=await loadProductionGeography({catalogRef:catalog.ref,metadataRef:null});
  if(result.status!=='available')throw Error(JSON.stringify(result));
  snapshot=result.snapshot;
},120000);

it('uses the exact current China province set and the same State for search, inspect, map and selection',()=>{
  expect(readIntegratedStateDelivery(catalog)).not.toBeNull();
  const cells=catalog.loadCountry('CHN'),provinces=snapshot.metadata.provinces.filter(p=>p.sourceCountryId==='CHN');
  expect(provinces.map(p=>p.provinceId).sort()).toEqual(cells.map(c=>c.id).sort());
  const display=loadCHNProvincePresentation(catalog);
  for(const p of provinces){
    const cell=catalog.cell(p.provinceId),parent=catalog.administrativeParents[cell.administrativeOrdinal-1];
    expect(p.stateId).toBe(parent.parentKey);expect(display.groups.get(cell.ordinal)).toBe(p.stateId);
    const inspected=snapshot.inspect({catalogRef:catalog.ref,metadataRef:snapshot.metadata.metadataRef,target:{kind:'province',id:p.provinceId}});
    expect(inspected.ok&&inspected.value.stateId).toBe(p.stateId);
  }
  for(const state of snapshot.metadata.states.filter(s=>s.sourceCountryId==='CHN')){
    const members=readAllGeographyMembers(snapshot,{catalogRef:catalog.ref,metadataRef:snapshot.metadata.metadataRef,target:{kind:'state',id:state.stateId}});
    expect(members.ok&&[...members.value.provinceIds].sort()).toEqual(catalog.administrativeMembership(state.stateId).map(c=>c.id).sort());
  }
});

it('retains residual precision and the explicit game claim on every source-free China polygon',()=>{
  const free=snapshot.metadata.provinces.filter(p=>p.sourceCountryId==='CHN'&&!p.sources.length);
  expect(free.length).toBeGreaterThan(0);
  for(const p of free){expect(p).toMatchObject({precision:'residual',geometryStatus:'source-free',parentStatus:'game-assigned',sources:[]});expect(p.stateId).not.toBeNull();}
  const merged=snapshot.metadata.provinces.find(p=>p.provinceId==='territory:catalog:931baa0ac0bdd543e1b491cf6515c1e8cb37fedaf6191ab993d16b49f5e29e8a');
  expect(merged).toMatchObject({stateId:'fine-macro:CHN:macro:CHN:CN-13',parentStatus:'game-assigned'});
});

it('keeps real same-name counties as independently inspectable source IDs with their own State',()=>{
  const groups=new Map<string,typeof snapshot.metadata.sourceRegions>();
  for(const r of snapshot.metadata.sourceRegions.filter(r=>r.sourceCountryId==='CHN')){
    const key=r.names.displayName;groups.set(key,[...groups.get(key)??[],r]);
  }
  const duplicates=[...groups.values()].find(rs=>rs.length>1)!;expect(duplicates).toBeDefined();
  const found=snapshot.search({sourceCountryId:geographyCountryIdSchema.parse('CHN'),kind:'source-region',query:duplicates[0].names.displayName,page:{offset:0,limit:128}});
  expect(found.ok).toBe(true);if(!found.ok)throw Error(JSON.stringify(found));
  expect(found.value.ambiguous).toBe(true);
  const ids=new Set(found.value.items.map(i=>i.reference.target.id));
  for(const r of duplicates)expect(ids.has(r.sourceRegionId)).toBe(true);
  expect(new Set(duplicates.map(r=>r.sourceRegionId)).size).toBe(duplicates.length);
});
