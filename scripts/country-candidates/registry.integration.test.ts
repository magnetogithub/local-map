import {beforeAll, describe, expect, it} from 'vitest';
import fs from 'node:fs';
import {createMetadataGeometryAdapters, createMetadataGeometryRegistry} from './adapters/metadata';
import {CandidateRegistryError} from './registry';
import {readCurrentGeographyInput, type GeographyProducerInput} from '../geography/current-input';
import {geographyCountryIdSchema, type GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {sha256Hex} from '../../src/lib/world/sha256';
import {sealBaselineRef, type CandidateRequest} from './contracts';
import type {CandidateRegistryContext, PinnedBytes} from './interfaces';

// Read-only existing metadata reader, NOT the future 22-05 geometry snapshot implementation.
const pin = (path: string): GeographyArtifact => {const bytes = fs.readFileSync(path); return {path, sha256: sha256Hex(bytes), byteLength: bytes.length};};
describe('adopted metadata profile registration', () => {
  let metadata: GeographyProducerInput;
  let bindings: Parameters<typeof createMetadataGeometryAdapters>[0];
  let adapters: ReturnType<typeof createMetadataGeometryAdapters>;
  let base: CandidateRegistryContext['base'];
  let runtime: Parameters<typeof createMetadataGeometryRegistry>[1];
  const bytes = new Map<string, {pin: GeographyArtifact; bytes: Uint8Array}>();
  beforeAll(() => {
    metadata = readCurrentGeographyInput();
    for (const p of [...metadata.fineProfiles.values()].flatMap(p => [p.lock, p.hierarchy]).concat(metadata.codePins.filter(p => p.path === 'package-lock.json'))) {
      bytes.set(p.path, {pin: p, bytes: fs.readFileSync(p.path)});
    }
    bindings = {metadata, inputs: bytes, codePins: ['scripts/country-candidates/registry.ts', 'scripts/country-candidates/adapters/metadata.ts',
      'scripts/country-candidates/contracts.ts', 'scripts/country-candidates/interfaces.ts'].map(pin)};
    adapters = createMetadataGeometryAdapters(bindings);
    const catalogPointer = JSON.parse(fs.readFileSync('data/runtime/operational-catalog/current.json', 'utf8'));
    const geographyPointer = JSON.parse(fs.readFileSync('data/runtime/geography/current.json', 'utf8'));
    const geographyManifest = JSON.parse(fs.readFileSync(geographyPointer.manifest.path, 'utf8'));
    const codes = new Map(adapters.flatMap(a => a.descriptor.profiles.flatMap(p => p.codePins)).map(p => [p.path, p]));
    base = sealBaselineRef({schemaVersion: 'country-candidate-base-ref-v1', catalogRef: metadata.catalog.ref, metadataRef: geographyPointer.metadataRef,
      catalogPointer: pin('data/runtime/operational-catalog/current.json'), geographyPointer: pin('data/runtime/geography/current.json'),
      index: pin(`${catalogPointer.root}/artifact-index.json`), descriptor: pin(`${catalogPointer.root}/catalog.json`),
      catalogManifest: pin(`${catalogPointer.root}/manifest.json`), provenance: metadata.provenance, canonicalBundle: metadata.bundle,
      geographyManifest: geographyPointer.manifest, metadata: geographyManifest.metadata, admission: geographyManifest.admission,
      inputPins: metadata.inputPins, codePins: [...codes.values()]});
    runtime = [{kind: 'executable', name: 'node', version: process.versions.node},
      {kind: 'node-package', name: 'zod', version: JSON.parse(fs.readFileSync('node_modules/zod/package.json', 'utf8')).version}];
  });
  function requestFor(adapter: typeof adapters[number]): CandidateRequest {
    const d = adapter.descriptor, p = d.profiles[0];
    return {schemaVersion: 'country-candidate-request-v1', countryId: d.countryId, runId: 'registry-real-input', mode: 'interpret',
      adapter: {adapterId: d.adapterId, adapterVersion: d.version, profileId: p.profileId, profileVersion: p.version},
      scenarioDate: p.scenarioDates[0], sourceLock: p.sourceLocks[0], hierarchy: p.hierarchies[0], inputs: p.inputPins};
  }
  function context(countryId: string): CandidateRegistryContext {
    return {base, countryIds: metadata.descriptor.countryOrder.map(id => geographyCountryIdSchema.parse(id)), target: {countryId: geographyCountryIdSchema.parse(countryId)}};
  }
  it('registers real KOR/PRK/CHN profiles from checked provenance and selects interpretation without running a generator', () => {
    const registry = createMetadataGeometryRegistry(bindings, runtime);
    expect(adapters.length).toBe(metadata.fineProfiles.size);
    for (const adapter of adapters) {
      const request = requestFor(adapter), selected = registry.select(request, context(request.countryId)), profile = selected.descriptor.profiles[0];
      expect(profile.supportedModes).toEqual(['interpret']);
      expect(profile.expectedFeatureCount).toBe(metadata.fineProfiles.get(request.countryId)!.rawFeatures.size);
      expect(profile.licenseEvidence[0].artifact).toEqual(request.sourceLock);
      expect(profile.limitations.some(t => t.includes('adminLevel'))).toBe(true);
      expect(() => registry.select({...request, mode: 'generate'}, context(request.countryId))).toThrow(CandidateRegistryError);
      expect(() => registry.select({...request, mode: 'replay'}, context(request.countryId))).toThrow(CandidateRegistryError);
    }
    expect(adapters.map(a => a.descriptor.countryId)).toEqual(expect.arrayContaining(['KOR', 'PRK', 'CHN']));
  });
  it.each(['KOR', 'PRK'])('explicitly interprets %s raw components/names and admitted State parents through metadata helpers', async countryId => {
    const registry = createMetadataGeometryRegistry(bindings, runtime), adapter = adapters.find(a => a.descriptor.countryId === countryId)!;
    const request = requestFor(adapter), data = new Map(bytes);
    request.inputs.forEach(p => data.set(p.path, {pin: p, bytes: fs.readFileSync(p.path)}));
    const result = await registry.select(request, context(countryId)).interpret({request, snapshot: context(countryId), inputs: data});
    const fine = metadata.fineProfiles.get(countryId)!;
    expect(new Set(result.features.map(f => f.source.sourceFeatureId))).toEqual(new Set(fine.rawFeatures.keys()));
    expect(result.features.every(f => f.parent.status === 'verified')).toBe(true);
    const raw = JSON.parse(new TextDecoder().decode(data.get(fine.raw.path)!.bytes));
    const sourceParts = new Map<string, unknown[]>();
    for (const f of raw.features) sourceParts.set(f.properties.shapeID, f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates);
    for (const f of result.features) {
      expect(sourceParts.get(f.source.sourceFeatureId)).toContainEqual(f.geometry.coordinates);
      expect(f.names.sourceName?.value).toBe(fine.rawFeatures.get(f.source.sourceFeatureId)!.shapeName);
      expect(f.source.temporalStatus).toBe('source-vintage-only');
    }
  });
  it('rejects another country inside a newly pinned lock instead of accepting a matching filename', () => {
    const fine = metadata.fineProfiles.get('KOR')!, original = bytes.get(fine.lock.path)!;
    const value = JSON.parse(new TextDecoder().decode(original.bytes)); value.countryId = 'PRK';
    const changedBytes = new TextEncoder().encode(JSON.stringify(value));
    const changedPin = {...fine.lock, sha256: sha256Hex(changedBytes), byteLength: changedBytes.length};
    const badInput = new Map(bytes); badInput.set(changedPin.path, {pin: changedPin, bytes: changedBytes});
    const badMetadata = {...metadata, fineProfiles: new Map([['KOR', {...fine, lock: changedPin}]]),
      inputPins: metadata.inputPins.map(p => p.path === fine.lock.path ? changedPin : p)};
    expect(() => createMetadataGeometryAdapters({...bindings, metadata: badMetadata, inputs: badInput as PinnedBytes})).toThrow(/country/);
  });
});
