// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import {expect, it, vi} from 'vitest';
const pointerPath=process.env.CHN_CATALOG_POINTER??'data/runtime/operational-catalog/current.json';
const pointerBytes=fs.readFileSync(pointerPath),pointer=JSON.parse(pointerBytes.toString('utf8'));
vi.doMock('../../data/runtime/operational-catalog/current.json',()=>({default:pointer}));
if(process.env.CHN_CATALOG_POINTER){
  const original=fs.readFileSync;
  vi.spyOn(fs,'readFileSync').mockImplementation(((file:fs.PathOrFileDescriptor,...args:unknown[])=>{
    if(typeof file==='string'&&path.resolve(file)===path.resolve('data/runtime/operational-catalog/current.json'))return args[0]==='utf8'?pointerBytes.toString('utf8'):Buffer.from(pointerBytes);
    return Reflect.apply(original,fs,[file,...args]);
  }) as typeof fs.readFileSync);
}
it('admits the actual candidate map bootstrap before activation, with exact public descriptor fields',async()=>{
  const {prepareOperationalCatalog}=await import('../../src/lib/world/operational-catalog.server');
  const {prepareOperationalMapDelivery}=await import('../../src/lib/map/operational-delivery.server');
  const {loadCHNProvincePresentation}=await import('../../src/lib/map/chn-province-presentation.server');
  const catalog=prepareOperationalCatalog(),delivery=prepareOperationalMapDelivery(catalog);
  expect(delivery.bootstrap.catalog.catalogRef).toEqual(catalog.ref);
  expect(Object.keys(delivery.bootstrap.provinceBoundaryLod!).sort()).toEqual(['artifact','bounds','minZoom','maxZoom'].sort());
  expect(Object.keys(delivery.bootstrap.microBoundaryLod!).sort()).toEqual(['artifact','bounds','minZoom','maxZoom','edgeOrdinals'].sort());
  const display=loadCHNProvincePresentation(catalog);
  for(const c of catalog.loadCountry('CHN'))expect(display.groups.get(c.ordinal)).toBe(catalog.administrativeParents[c.administrativeOrdinal-1].parentKey);
  expect(delivery.bootstrap.provincePresentationBoundaryOrdinals).toEqual(display.boundaryOrdinals);
},120000);
