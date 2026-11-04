/** Explicit test-only registration. Never included in the default adopted registry. */
import fs from 'node:fs';
import path from 'node:path';
import {createSourceGeometryAdapter} from '../adapters/source';
import {CandidateArtifactReader, pinCandidateBytes} from '../verify';
import {candidateGeometrySchema, adapterDescriptorSchema} from '../contracts';
import {geographyNamesSchema, geographySourceSchema} from '../../../src/lib/geography/state-province-contract';
import {hashCanonical} from '../../prompt14-catalog-core.mjs';
import type {CandidateCliBindingOptions, CandidateCliBinding} from '../cli';
import {checkedInputBytes} from '../registry';

export async function createBinding(options: CandidateCliBindingOptions): Promise<CandidateCliBinding> {
  const registrationPath = `fixtures/cli/${options.countryId}/registration.json`;
  const registrationBytes = fs.readFileSync(path.join(options.workspaceRoot, registrationPath));
  const registrationPin = pinCandidateBytes(registrationPath, registrationBytes);
  const registration = JSON.parse(registrationBytes.toString('utf8'));
  const reader = new CandidateArtifactReader(options.workspaceRoot);
  const lock = JSON.parse(reader.read(registration.sourceLock).toString('utf8'));
  const raw = JSON.parse(reader.read(lock.raw).toString('utf8'));
  const descriptor = adapterDescriptorSchema.parse({countryId: options.countryId, adapterId: 'test-only-cli-source', version: '1',
    profiles: [{profileId: 'test-only-disjoint-source', version: 'bound-by-factory', scenarioDates: ['2020-01-01'], sourceIds: ['test-only-cli-source'],
      sourceLocks: [registration.sourceLock], hierarchies: [lock.hierarchy], inputPins: [lock.raw, lock.hierarchy, lock.policy, registration.sourceLock, registrationPin],
      codePins: options.codePins, expectedFeatureCount: raw.features.length, supportedModes: ['generate', 'interpret'],
      sourceVintage: 'Fictional 2020 test partition', licenseEvidence: [{artifact: registration.sourceLock, locator: 'license', method: 'fictional-fixture'}],
      limitations: ['Synthetic source and catalog; no real country adoption.'],
      requirements: [{kind: 'node-package', name: 'polygon-clipping', version: '0.15.7'}, {kind: 'node-package', name: 'jsts', version: '2.12.1'}]}]});
  const adapter = createSourceGeometryAdapter({descriptor, policy: lock.policy, async interpret(input) {
    const source = JSON.parse(Buffer.from(checkedInputBytes(input.inputs, lock.raw)).toString('utf8'));
    const hierarchy = JSON.parse(Buffer.from(checkedInputBytes(input.inputs, lock.hierarchy)).toString('utf8'));
    return {countryId: input.request.countryId, limitations: ['Synthetic source only.'], features: source.features.flatMap((f: {id: string; name: string; geometry: unknown}) => {
      const geometry = candidateGeometrySchema.parse(f.geometry), parent = hierarchy.parents.find((p: {id: string}) => p.id === f.id);
      const sourceRef = geographySourceSchema.parse({sourceId: 'test-only-cli-source', sourceFeatureId: f.id, sourceVersion: 'fixture-2020', artifact: lock.raw,
        temporalStatus: 'unknown', temporalNotes: ['Fictional source.']});
      const parentEvidence = [{artifact: lock.hierarchy, locator: f.id, method: 'explicit-fixture-parent'}];
      const evidence = [{artifact: lock.raw, locator: f.id, method: 'source-name'}];
      const names = geographyNamesSchema.parse({displayName: f.name, displayBasis: 'source', displayEvidence: evidence,
        sourceName: {value: f.name, basis: 'source', evidence}, nameKo: null, nameEn: null, aliases: []});
      return (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).map(coordinates => ({source: sourceRef,
        componentHash: hashCanonical('prompt22-raw-source-component-v1', coordinates), geometry: {type: 'Polygon' as const, coordinates}, names,
        parent: parent?.stateId ? {status: 'verified' as const, stateId: parent.stateId, evidence: parentEvidence}
          : {status: 'unassigned' as const, stateId: null, reason: 'No certified fixture parent.', evidence: parentEvidence}}));
    })};
  }});
  const original = adapter.produce;
  const wrapped = {...adapter, async produce(input: Parameters<typeof original>[0]) {
    const result = await original(input);
    if (registration.fault === 'verifier') result.areaAccounting.unionArea += 1;
    if (registration.fault === 'unrelated') {
      const cell = result.cells.find(c => c.precision === 'fine')!, far = input.snapshot.target.cells.find(c => c.geometry.coordinates.flat(3).some(v => typeof v === 'number' && v >= 5))!;
      cell.predecessors = [{baselineCellId: far.province.provinceId, intersectionAreaDegrees2: 1}];
      cell.previousParentIds = [far.previousParentId]; cell.seedParentIds = far.seedParentIds;
    }
    if (registration.fault === 'during') fs.appendFileSync(path.join(options.workspaceRoot, input.snapshot.base.catalogPointer.path), ' ');
    return result;
  }};
  const d = adapter.descriptor, p = d.profiles[0];
  return {adapters: [wrapped], request: {schemaVersion: 'country-candidate-request-v1', countryId: d.countryId, runId: options.runId,
    adapter: {adapterId: d.adapterId, adapterVersion: d.version, profileId: p.profileId, profileVersion: p.version},
    mode: options.command === 'interpret' ? 'interpret' : 'generate', scenarioDate: '2020-01-01', sourceLock: p.sourceLocks[0], hierarchy: p.hierarchies[0], inputs: p.inputPins},
    source: {publisher: 'Fictional CLI fixture', directReference: 'https://example.invalid/cli-fixture', asOf: '2020-01-01', license: 'Synthetic test only'}};
}
