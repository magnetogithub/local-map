// @vitest-environment node
import fs from 'node:fs';
import {expect,it} from 'vitest';
import {prepareOperationalCatalog} from '../world/operational-catalog.server';
import {readIntegratedStateDelivery} from './integrated-state-delivery.server';

it('rejects missing simplification policy and raw display substitution at runtime',()=>{
  const catalog=prepareOperationalCatalog();
  const pointer=JSON.parse(fs.readFileSync('data/runtime/operational-catalog/current.json','utf8'));
  const stamp=JSON.parse(fs.readFileSync(`${pointer.root}/metadata/CHN-state-integration.json`,'utf8'));
  expect(readIntegratedStateDelivery(catalog)).not.toBeNull();
  const fixture=(value:unknown)=>({...catalog,readDeliveryAsset:(file:string)=>file==='metadata/CHN-state-integration.json'?
    Buffer.from(JSON.stringify(value)):catalog.readDeliveryAsset(file)});
  const absent=structuredClone(stamp);delete absent.boundaryPolicy;
  expect(()=>readIntegratedStateDelivery(fixture(absent))).toThrow();
  const raw=structuredClone(stamp);raw.province.artifact.sha256='07f025b5e5195b6d9c3beb45be90e10a11f99efb4671458e9b4e3de3faf3751d';
  expect(()=>readIntegratedStateDelivery(fixture(raw))).toThrow('INTEGRATED_SIMPLIFIED_BOUNDARY_POLICY_CHANGED');
});
