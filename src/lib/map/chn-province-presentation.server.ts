import 'server-only';
import {createHash} from 'node:crypto';
import index from '../../../data/derived/chn-2020/province-render-8b7fa995667410d4d2be/index.json';
import type {OperationalCatalog} from '../world/operational-catalog.server';
import {readProvincePresentation} from './province-presentation.server';
import {readIntegratedStateDelivery} from './integrated-state-delivery.server';

export const CHN_PROVINCE_PRESENTATION_IDENTITY = Object.freeze({
  path: 'data/derived/chn-2020/province-render-8b7fa995667410d4d2be/index.json',
  sha256: '8b7fa995667410d4d2be83b04d5147f3600162167740f1c28e873b609d9d9615', byteLength: 630925,
});

/** The Node writer emits JSON.stringify + LF. Check the exact accepted bytes of
 * this server-only bundled projection, including its full artifact/proof pins. */
export function assertAcceptedProvincePresentation(value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value) + '\n');
  if (bytes.length !== CHN_PROVINCE_PRESENTATION_IDENTITY.byteLength ||
      createHash('sha256').update(bytes).digest('hex') !== CHN_PROVINCE_PRESENTATION_IDENTITY.sha256) throw Error('PROVINCE_PRESENTATION_IDENTITY');
}

export function loadCHNProvincePresentation(catalog: OperationalCatalog) {
  const integrated = readIntegratedStateDelivery(catalog);
  if (integrated) {
    const groups = new Map<number, string>();
    for (const cell of catalog.loadCountry('CHN')) {
      const parent = catalog.administrativeParents[cell.administrativeOrdinal - 1];
      if (parent.kind !== 'administrative' || parent.sourceCountryId !== 'CHN') throw Error('INTEGRATED_STATE_PARENT');
      groups.set(cell.ordinal, parent.parentKey);
    }
    return {groups, root: integrated.membership.sha256, boundaryOrdinals: Object.freeze(integrated.province.edgeOrdinals)};
  }
  assertAcceptedProvincePresentation(index);
  for (const [key, file] of [['metadata', 'metadata/countries/CHN.json.gz'], ['parents', 'metadata/parents.json.gz'], ['incidence', 'metadata/edge-incidence.bin.gz']] as const) {
    const actual = catalog.deliveryArtifact(file), expected = index.inputs[key];
    if (actual.sha256 !== expected.sha256 || actual.byteLength !== expected.byteLength) throw Error('PROVINCE_PRESENTATION_INPUT_CHANGED');
  }
  return {groups: readProvincePresentation(index, catalog), root: CHN_PROVINCE_PRESENTATION_IDENTITY.sha256,
    boundaryOrdinals: Object.freeze([...index.addedBoundaryOrdinals])};
}
