/** Actual in-memory source bytes -> interpreter -> new common producer; never production registration. */
import fs from 'node:fs';
import {canonicalSerialize} from '../../../src/lib/world/canonical-serializer';
import {geographyNamesSchema, geographySourceSchema, type GeographyArtifact} from '../../../src/lib/geography/state-province-contract';
import {sha256Hex} from '../../../src/lib/world/sha256';
import {createCandidateContractFixture, fixtureHash, rectangle} from './fixtures';
import {candidateGeometrySchema, sealBaselineRef} from '../contracts';
import {createCountryGeometryRegistry, checkedInputBytes} from '../registry';
import {createSourceGeometryAdapter} from '../adapters/source';
import {CANDIDATE_PRODUCER_CODE_PATHS} from '../producer-code';

type FeatureInput = {id: string; geometry: unknown; stateId?: string | null};
export function createSourceProducerFixture(options: {features?: FeatureInput[]; allowResiduals?: boolean} = {}) {
  const f = createCandidateContractFixture();
  const featureInputs = options.features ?? [
    {id: 'left-south', geometry: rectangle(0, 0, 1, 1), stateId: 'fixture-state:AAA:west'},
    {id: 'left-north', geometry: rectangle(0, 1, 1, 1), stateId: 'fixture-state:AAA:west'},
    {id: 'right-south', geometry: rectangle(1, 0, 1, 1)}, {id: 'right-north', geometry: rectangle(1, 1, 1, 1)},
  ];
  const raw = f.pin('fixtures/new-source/AAA/source.geojson', {type: 'FeatureCollection', features: featureInputs.map(p => ({
    type: 'Feature', properties: {shapeID: p.id, shapeGroup: 'AAA', shapeName: 'Shared name'}, geometry: p.geometry,
  }))});
  const hierarchy = f.pin('fixtures/new-source/AAA/hierarchy.json', {countryId: 'AAA', parents: featureInputs.map(p => ({sourceFeatureId: p.id, stateId: p.stateId ?? null}))});
  const policy = f.pin('fixtures/new-source/AAA/policy.json', {schemaVersion: 'country-source-partition-policy-v1', countryId: 'AAA', allowSourceFreeResiduals: options.allowResiduals ?? true});
  const lock = f.pin('fixtures/new-source/AAA/source-lock.json', {countryId: 'AAA', raw, hierarchy, policy});
  const codePins = [...CANDIDATE_PRODUCER_CODE_PATHS, 'scripts/country-candidates/test-only/source-fixture.ts'].map(path => {
    const bytes = fs.readFileSync(path), pin = {path, sha256: sha256Hex(bytes), byteLength: bytes.length};
    f.artifacts.set(path, {pin, bytes}); return pin;
  });
  const {contentRoot: originalRoot, ...body} = f.snapshot.base;
  const snapshot = {...f.snapshot, base: sealBaselineRef({...body, codePins: [...body.codePins, ...codePins]})};
  const descriptor = {...f.descriptor, adapterId: 'test-only-source-partition', profiles: f.descriptor.profiles.map(p => ({...p,
    profileId: 'test-only-new-source', version: lock.sha256, sourceIds: ['test-only-new-source'],
    sourceLocks: [lock], hierarchies: [hierarchy], inputPins: [raw, lock, hierarchy, policy], codePins,
    supportedModes: ['generate' as const, 'interpret' as const], expectedFeatureCount: featureInputs.length,
    licenseEvidence: [{artifact: lock, locator: 'synthetic', method: 'test-only-no-real-world-source'}],
    requirements: [{kind: 'node-package' as const, name: 'polygon-clipping', version: '0.15.7'}, {kind: 'node-package' as const, name: 'jsts', version: '2.12.1'}],
  }))};
  const adapter = createSourceGeometryAdapter({descriptor, policy,
    async interpret(input) {
      const actual = JSON.parse(new TextDecoder().decode(checkedInputBytes(input.inputs, raw)));
      const families = JSON.parse(new TextDecoder().decode(checkedInputBytes(input.inputs, hierarchy)));
      return {countryId: input.request.countryId, limitations: ['Fictional source; no real data adoption.'],
        features: actual.features.flatMap((feature: {properties: {shapeID: string}; geometry: unknown}) => {
          const geometry = candidateGeometrySchema.parse(feature.geometry), id = feature.properties.shapeID;
          const family = families.parents.find((p: {sourceFeatureId: string}) => p.sourceFeatureId === id);
          const source = geographySourceSchema.parse({sourceId: 'test-only-new-source', sourceFeatureId: id, sourceVersion: 'fixture-v1',
            artifact: raw, temporalStatus: 'unknown', temporalNotes: ['Synthetic fixture.']});
          const evidence = [{artifact: hierarchy, locator: `feature:${id}`, method: 'test-only-explicit-parent-table'}];
          const nameEvidence = [{artifact: raw, locator: `shapeID:${id}`, method: 'test-only-source-name'}];
          const names = geographyNamesSchema.parse({displayName: 'Shared name', displayBasis: 'source', displayEvidence: nameEvidence,
            sourceName: {value: 'Shared name', basis: 'source', evidence: nameEvidence}, nameKo: null, nameEn: null, aliases: []});
          return (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).map(coordinates => ({source,
            componentHash: fixtureHash({namespace: 'prompt22-raw-source-component-v1', coordinates}),
            geometry: {type: 'Polygon' as const, coordinates}, names,
            parent: family.stateId ? {status: 'verified' as const, stateId: f.snapshot.target.cells[0].province.stateId!, evidence}
              : {status: 'unassigned' as const, stateId: null, reason: 'Explicitly unconfirmed synthetic parent.', evidence}}));
        })};
    }});
  const registry = createCountryGeometryRegistry({runtime: [{kind: 'node-package', name: 'polygon-clipping', version: '0.15.7'},
    {kind: 'node-package', name: 'jsts', version: '2.12.1'}]});
  registry.register(adapter);
  const profile = adapter.descriptor.profiles[0];
  const request = {...f.request, sourceLock: lock, hierarchy, inputs: profile.inputPins,
    adapter: {adapterId: descriptor.adapterId, adapterVersion: descriptor.version, profileId: profile.profileId, profileVersion: profile.version}};
  const processRoot = `.tmp/country-prep/AAA/${request.runId}/worker-1`;
  const context = {countryId: request.countryId, runId: request.runId, processKey: 'worker-1', workspaceRoot: process.cwd(),
    outputRoot: `data/derived/country-prep/AAA/${request.runId}/candidate`, stagingRoot: `${processRoot}/staging`,
    tempRoot: `${processRoot}/os-temp`, cacheRoot: `${processRoot}/cache`, logsRoot: `${processRoot}/logs`};
  return {...f, originalRoot, snapshot, descriptor: adapter.descriptor, adapter, registry, request, context, sourceInputs: f.artifacts,
    sourcePin: raw, sourceLockPin: lock, hierarchyPin: hierarchy, producerCodePins: codePins, policyPin: policy,
    replaceBytes(pin: GeographyArtifact, value: unknown) {f.artifacts.set(pin.path, {pin, bytes: canonicalSerialize(value)});}};
}
