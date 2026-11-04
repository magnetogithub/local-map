import {beforeAll, describe, expect, it} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createMetadataGeometryAdapters, createMetadataGeometryRegistry} from './adapters/metadata';
import {CandidateRegistryError} from './registry';
import {readCurrentGeographyInput, type GeographyProducerInput} from '../geography/current-input';
import {geographyCountryIdSchema, type GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {sha256Hex} from '../../src/lib/world/sha256';
import {sealBaselineRef, type CandidateRequest} from './contracts';
import type {CandidateRegistryContext, PinnedBytes} from './interfaces';
import {CANDIDATE_PRODUCER_CODE_PATHS} from './producer-code';
import {prepareRegisteredCountryCandidate} from './prepare';
import {sourceText} from '../geography/country-adapters';
import {readCandidateBaseline, assertCandidateBaselineCurrent} from './baseline';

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
    bindings = {metadata, inputs: bytes, codePins: CANDIDATE_PRODUCER_CODE_PATHS.map(pin)};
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
  it.each(['KOR', 'PRK', 'CHN'])('explicitly interprets %s raw components/names and admitted State parents through metadata helpers', async countryId => {
    const registry = createMetadataGeometryRegistry(bindings, runtime), adapter = adapters.find(a => a.descriptor.countryId === countryId)!;
    const request = requestFor(adapter), data = new Map(bytes);
    request.inputs.forEach(p => data.set(p.path, {pin: p, bytes: fs.readFileSync(p.path)}));
    const processRoot = `.tmp/country-prep/${countryId}/${request.runId}/source-regression`;
    const resultWithContext = await prepareRegisteredCountryCandidate({registry, request, snapshot: context(countryId), inputs: data,
      context: {countryId: request.countryId, runId: request.runId, processKey: 'source-regression', workspaceRoot: process.cwd(),
        outputRoot: `data/derived/country-prep/${countryId}/${request.runId}/candidate`, stagingRoot: `${processRoot}/staging`,
        tempRoot: `${processRoot}/os-temp`, cacheRoot: `${processRoot}/cache`, logsRoot: `${processRoot}/logs`},
      async assertCurrent() {
        metadata.assertUnchanged();
        for (const p of [base.catalogPointer, base.geographyPointer, ...base.codePins]) expect(pin(p.path)).toEqual(p);
      }});
    if (resultWithContext.status !== 'interpreted-source') throw Error('Interpret-only real source must not create a candidate');
    const result = resultWithContext.interpreted;
    const fine = metadata.fineProfiles.get(countryId)!;
    expect(new Set(result.features.map(f => f.source.sourceFeatureId))).toEqual(new Set(fine.rawFeatures.keys()));
    const raw = JSON.parse(new TextDecoder().decode(data.get(fine.raw.path)!.bytes));
    const geometryHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const sourceParts = new Map<string, Set<string>>();
    let originalComponentCount = 0;
    for (const f of raw.features) {
      const parts = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      originalComponentCount += parts.length; sourceParts.set(f.properties.shapeID, new Set(parts.map(geometryHash)));
    }
    expect(result.features).toHaveLength(originalComponentCount);
    for (const f of result.features) {
      expect(sourceParts.get(f.source.sourceFeatureId)!.has(geometryHash(f.geometry.coordinates))).toBe(true);
      expect(f.names.sourceName?.value ?? null).toBe(sourceText(fine.rawFeatures.get(f.source.sourceFeatureId)!.shapeName));
      expect(f.source.temporalStatus).toBe('source-vintage-only');
      const assignment = fine.assignments.get(f.source.sourceFeatureId);
      const parent = assignment && metadata.parents.find(p => p.sourceCountryId === countryId && p.kind === 'administrative' && p.macroId === assignment.macroId);
      expect(f.parent.stateId).toBe(parent ? parent.parentKey : null);
    }
    const summary = {scope: 'adopted-source-interpretation', countryId, rawFeatures: fine.rawFeatures.size, components: result.features.length,
      verifiedSourceFamilies: new Set(result.features.filter(f => f.parent.status === 'verified').map(f => f.source.sourceFeatureId)).size,
      unresolvedSourceFamilies: new Set(result.features.filter(f => f.parent.status === 'unassigned').map(f => f.source.sourceFeatureId)).size,
      currentCells: metadata.cells.filter(c => c.sourceCountryId === countryId).length, sourceCoordinatesUnchanged: true, candidateGenerated: false};
    // Existing workspace runner supplies an isolated os.tmpdir before importing this test module.
    fs.writeFileSync(path.join(os.tmpdir(), `producer-source-${countryId}.json`), JSON.stringify(summary, null, 2) + '\n', {flag: 'wx'});
    console.log(JSON.stringify(summary));
  }, 180_000);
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
  it('connects the actual current KOR geometry snapshot and producer code inventory to explicit preparation', async () => {
    const countryId = geographyCountryIdSchema.parse('KOR'), adapter = adapters.find(a => a.descriptor.countryId === countryId)!;
    const request = {...requestFor(adapter), runId: 'producer-current-baseline'};
    const snapshot = await readCandidateBaseline({workspaceRoot: process.cwd(), countryId, codeDependencies: adapter.descriptor.profiles[0].codePins});
    const data = new Map(bytes); request.inputs.forEach(p => data.set(p.path, {pin: p, bytes: fs.readFileSync(p.path)}));
    const root = `.tmp/country-prep/KOR/${request.runId}/current-baseline`;
    const result = await prepareRegisteredCountryCandidate({registry: createMetadataGeometryRegistry(bindings, runtime), request,
      snapshot, inputs: data, context: {countryId, runId: request.runId, processKey: 'current-baseline', workspaceRoot: process.cwd(),
        outputRoot: `data/derived/country-prep/KOR/${request.runId}/candidate`, stagingRoot: `${root}/staging`,
        tempRoot: `${root}/os-temp`, cacheRoot: `${root}/cache`, logsRoot: `${root}/logs`},
      assertCurrent: () => assertCandidateBaselineCurrent({workspaceRoot: process.cwd(), snapshot})});
    expect(result.status).toBe('interpreted-source');
    expect(snapshot.target.cells.length).toBe(metadata.cells.filter(c => c.sourceCountryId === countryId).length);
    expect(adapter.descriptor.profiles[0].codePins.every(p => snapshot.base.codePins.some(q => q.path === p.path && q.sha256 === p.sha256))).toBe(true);
    fs.writeFileSync(path.join(os.tmpdir(), 'producer-current-baseline.json'), JSON.stringify({countryId, base: snapshot.base.contentRoot,
      canonicalBundle: snapshot.base.canonicalBundle, catalogRef: snapshot.base.catalogRef, metadataRef: snapshot.base.metadataRef,
      targetCells: snapshot.target.cells.length, inputPins: snapshot.base.inputPins.length, codePins: snapshot.base.codePins.length,
      status: result.status, candidateGenerated: false}, null, 2) + '\n', {flag: 'wx'});
  }, 180_000);
});
