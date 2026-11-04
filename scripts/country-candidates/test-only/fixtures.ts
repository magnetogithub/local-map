/** Fictional AAA/BBB, in-memory pins/locks and registry. Never import from production code. */
import {
  adapterDescriptorSchema, baselineSnapshotSchema, candidateEnvelopeSchema, candidateRequestSchema,
  createCandidateLocalId, sealBaselineRef,
  interpretedCountrySourceSchema,
  type CandidateCell, type CandidateBaselineSnapshot,
} from '../contracts';
import type {CountryGeometryAdapter} from '../interfaces';
import {canonicalSerialize} from '../../../src/lib/world/canonical-serializer';
import {sha256Hex} from '../../../src/lib/world/sha256';
import {
  geographyCountryIdSchema, geographyNamesSchema, geographyProvinceSchema, geographySourceSchema, provinceIdSchema,
  type GeographyArtifact,
} from '../../../src/lib/geography/state-province-contract';

export const fixtureHash = (value: unknown) => sha256Hex(canonicalSerialize(value));
export const fixtureTerritory = (name: string) => provinceIdSchema.parse(`territory:catalog:${fixtureHash(name)}`);
export const rectangle = (x: number, y: number, w: number, h: number): {type: 'Polygon'; coordinates: [number, number][][]} => ({
  type: 'Polygon' as const, coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]],
});

export function createCandidateContractFixture() {
  const artifacts = new Map<string, {pin: GeographyArtifact; bytes: Uint8Array}>();
  const pin = (path: string, value: unknown = {fixture: path}) => {
    const bytes = canonicalSerialize(value), result = {path, sha256: sha256Hex(bytes), byteLength: bytes.length};
    artifacts.set(path, {pin: result, bytes}); return result;
  };
  const code = pin('fixtures/country-candidates/producer.ts', 'test-only synthetic producer'),
    policyCode = pin('fixtures/country-candidates/numeric-policy.ts', 'synthetic rectangle policy; 1e-9 area tolerance');
  const raw = pin('fixtures/country-candidates/AAA/source.geojson', {
    type: 'FeatureCollection', features: [
      {type: 'Feature', id: 'left', geometry: rectangle(0, 0, 1, 2)},
      {type: 'Feature', id: 'right', geometry: rectangle(1, 0, 1, 2)},
    ],
  });
  const lock = pin('fixtures/country-candidates/AAA/source-lock.json', {
    schemaVersion: 'test-only-country-source-lock-v1', countryId: 'AAA', source: raw,
  });
  const hierarchy = pin('fixtures/country-candidates/AAA/hierarchy.json', {
    countryId: 'AAA', verified: [{sourceFeatureId: 'left', stateId: 'fixture-state:AAA:west'}], unresolved: ['right'],
  });
  const bLock = pin('fixtures/country-candidates/BBB/source-lock.json', {countryId: 'BBB', synthetic: true}),
    bHierarchy = pin('fixtures/country-candidates/BBB/hierarchy.json', {countryId: 'BBB', synthetic: true});
  const bundle = pin('fixtures/country-candidates/world.json', {synthetic: true, version: 1});
  const ev = [{artifact: raw, locator: 'fixture:source', method: 'synthetic-contract-evidence'}];
  const source = (id: string) => geographySourceSchema.parse({sourceId: 'synthetic-source', sourceFeatureId: id,
    sourceVersion: 'fixture-v1', artifact: raw, temporalStatus: 'unknown', temporalNotes: ['Fictional geometry; no real-world claim.']});
  const names = geographyNamesSchema.parse({displayName: 'Shared name', displayBasis: 'derived', displayEvidence: ev,
    sourceName: null, nameKo: null, nameEn: null, aliases: []});
  const sourceNames = geographyNamesSchema.parse({...names, displayBasis: 'source', sourceName: {value: 'Shared name', basis: 'source', evidence: ev}});
  const seed1 = fixtureTerritory('seed-1'), seed2 = fixtureTerritory('seed-2'), seed3 = fixtureTerritory('seed-3'), seedFar = fixtureTerritory('seed-far');
  const leftId = fixtureTerritory('coarse-left'), rightId = fixtureTerritory('fine-right'), farId = fixtureTerritory('far-source-free');
  const old1 = fixtureTerritory('previous-left'), old2 = fixtureTerritory('previous-right'), oldFar = fixtureTerritory('previous-far');
  const province = (id: typeof leftId, precision: 'coarse' | 'fine', sourceId: string | null) => geographyProvinceSchema.parse({
    kind: 'province', provinceId: id, sourceCountryId: 'AAA', names: sourceId ? sourceNames : names,
    precision, geometryStatus: sourceId ? 'game-adjusted' : 'source-free', sources: sourceId ? [source(sourceId)] : [],
    evidence: ev, parentEvidence: ev,
    ...(sourceId === 'left' ? {parentStatus: 'verified', stateId: 'fixture-state:AAA:west', unassignedReason: null}
      : {parentStatus: 'unassigned', stateId: null, unassignedReason: 'Synthetic unresolved administrative parent.'}),
  });
  const base = sealBaselineRef({schemaVersion: 'country-candidate-base-ref-v1',
    catalogRef: {catalogVersion: 'catalog-fixture-v1', geometryRoot: fixtureHash('geometry'), topologyRoot: fixtureHash('topology'),
      renderArtifactRoot: fixtureHash('render'), manifestPath: '/data/territory-catalog/catalog-fixture-v1/manifest.json'},
    metadataRef: {schemaVersion: 'geography-metadata-ref-v1', contentRoot: fixtureHash('metadata')},
    catalogPointer: pin('fixtures/country-candidates/catalog-current.json'), geographyPointer: pin('fixtures/country-candidates/geography-current.json'),
    index: pin('fixtures/country-candidates/artifact-index.json'), descriptor: pin('fixtures/country-candidates/catalog.json'),
    catalogManifest: pin('fixtures/country-candidates/manifest.json'), provenance: pin('fixtures/country-candidates/provenance.json'),
    canonicalBundle: bundle, geographyManifest: pin('fixtures/country-candidates/geography/manifest.json'),
    metadata: pin('fixtures/country-candidates/geography/metadata.json'), admission: pin('fixtures/country-candidates/geography/admission.json'),
    inputPins: [raw, lock, hierarchy, bLock, bHierarchy], codePins: [code, policyCode],
  });
  const snapshot = baselineSnapshotSchema.parse({schemaVersion: 'country-candidate-baseline-v1', base,
    countryIds: ['AAA', 'BBB'], fineCountryInputs: [{countryId: 'AAA', sourceLock: lock, hierarchy}, {countryId: 'BBB', sourceLock: bLock, hierarchy: bHierarchy}],
    target: {countryId: 'AAA', envelope: {type: 'MultiPolygon', coordinates: [rectangle(0, 0, 2, 2).coordinates, rectangle(10, 0, 1, 1).coordinates]},
      cells: [
        {province: province(leftId, 'coarse', 'left'), geometry: rectangle(0, 0, 1, 2), administrativeParentKey: 'fixture-state:AAA:west', previousParentId: old1, seedParentIds: [seed1]},
        {province: province(rightId, 'fine', 'right'), geometry: rectangle(1, 0, 1, 2), administrativeParentKey: 'fixture-unresolved:AAA', previousParentId: old2, seedParentIds: [seed2, seed3]},
        {province: province(farId, 'coarse', null), geometry: rectangle(10, 0, 1, 1), administrativeParentKey: 'fixture-unresolved:AAA', previousParentId: oldFar, seedParentIds: [seedFar]},
      ]},
    preservation: {canonicalBundle: bundle, nonTargetCountryIds: ['BBB'], nonTargetCellIds: [fixtureTerritory('BBB-fine-cell')],
      roots: Object.fromEntries(['features', 'records', 'parents', 'sources', 'hierarchy', 'names'].map(k => [k, fixtureHash({unchanged: k})]))},
  });
  const adapterRef = {adapterId: 'test-only-rectangles', adapterVersion: '1', profileId: 'fictional-aaa', profileVersion: '1'};
  const makeCell = (geometry: ReturnType<typeof rectangle>, sourceIds: string[], links: [typeof leftId, number][]): CandidateCell => {
    const sourceComponents = sourceIds.map(id => ({source: source(id), componentHash: fixtureHash({id, geometry: id === 'left' ? rectangle(0, 0, 1, 2) : rectangle(1, 0, 1, 2)})}));
    const preceding = links.map(([id]) => snapshot.target.cells.find(c => c.province.provinceId === id)!);
    const verified = sourceIds.length === 1 && sourceIds[0] === 'left';
    return {
      localId: createCandidateLocalId('AAA', sourceComponents, geometry), geometry, sourceComponents,
      sourceCountryId: geographyCountryIdSchema.parse('AAA'), names: sourceIds.length ? sourceNames : names,
      sources: sourceIds.map(source), evidence: ev, parentEvidence: ev,
      precision: sourceIds.length ? 'fine' : 'residual', geometryStatus: sourceIds.length ? 'game-adjusted' : 'source-free',
      predecessors: links.map(([baselineCellId, intersectionAreaDegrees2]) => ({baselineCellId, intersectionAreaDegrees2})),
      previousParentIds: [...new Set(preceding.map(c => c.previousParentId))], seedParentIds: [...new Set(preceding.flatMap(c => c.seedParentIds))],
      residualReason: sourceIds.length ? null : 'Existing detached baseline island without adopted source; preserve exact geometry.',
      ...(verified ? {parentStatus: 'verified' as const, stateId: snapshot.target.cells[0].province.stateId!, unassignedReason: null}
        : {parentStatus: 'unassigned' as const, stateId: null, unassignedReason: 'No certified source parent.'}),
    };
  };
  const makeCandidate = (cells: CandidateCell[]) => candidateEnvelopeSchema.parse({
    schemaVersion: 'country-geometry-candidate-v1', countryId: 'AAA', base, adapter: adapterRef, mode: 'generate',
    identityPolicy: 'prompt22-country-local-cell-v1', cells,
    localTopology: {scope: 'country-local', status: 'unverified', edges: [], adjacency: cells.map(c => ({localId: c.localId, neighborLocalIds: []}))},
    areaAccounting: {policy: {policyId: 'fixture-prompt14-compatible', policyCode, areaUnit: 'longitude-latitude-degrees-squared',
      absoluteAreaTolerance: 1e-9, relativeAreaTolerance: 1e-9, predecessorRule: 'all-strictly-positive-area-intersections'},
      envelopeArea: 5, sumCellArea: 5, unionArea: 5, missingArea: 0, overlapArea: 0, outsideArea: 0, sourceFreeArea: 1,
      ledger: cells.filter(c => c.geometryStatus === 'source-free').map(c => ({localId: c.localId, area: 1, reason: c.residualReason!, evidence: ev}))},
    inputPins: [raw, lock, hierarchy], codePins: [code, policyCode], limitations: ['Unverified synthetic local topology; not a completed/verified candidate.'],
    integrationStatus: 'integration-pending', globalOrdinalsAssigned: false, runtimePublication: false,
  });
  const lowerLeft = makeCell(rectangle(0, 0, 1, 1), ['left'], [[leftId, 1]]),
    upperLeft = makeCell(rectangle(0, 1, 1, 1), ['left'], [[leftId, 1]]),
    lowerRight = makeCell(rectangle(1, 0, 1, 1), ['right'], [[rightId, 1]]),
    upperRight = makeCell(rectangle(1, 1, 1, 1), ['right'], [[rightId, 1]]),
    detached = makeCell(rectangle(10, 0, 1, 1), [], [[farId, 1]]);
  const candidate = makeCandidate([lowerLeft, upperLeft, lowerRight, upperRight, detached]);
  const multiPredecessor = makeCandidate([lowerLeft, lowerRight,
    makeCell(rectangle(0, 1, 2, 1), ['left', 'right'], [[leftId, 1], [rightId, 1]]), detached]);
  const unrelated = structuredClone(candidate);
  unrelated.cells[0].predecessors.push({baselineCellId: farId, intersectionAreaDegrees2: 0.25});
  unrelated.cells[0].previousParentIds.push(oldFar); unrelated.cells[0].seedParentIds.push(seedFar);
  const lineContact = structuredClone(candidate);
  lineContact.cells[0].predecessors.push({baselineCellId: rightId, intersectionAreaDegrees2: 0.25});
  lineContact.cells[0].previousParentIds.push(old2); lineContact.cells[0].seedParentIds.push(seed2, seed3);
  const {contentRoot: oldContentRoot, ...oldBody} = base;
  const changedPointerBytes = canonicalSerialize({synthetic: 'new-pointer-bytes'});
  const staleSnapshot: CandidateBaselineSnapshot = {...snapshot,
    base: sealBaselineRef({...oldBody, catalogPointer: {path: base.catalogPointer.path,
      sha256: sha256Hex(changedPointerBytes), byteLength: changedPointerBytes.length}})};
  const request = candidateRequestSchema.parse({schemaVersion: 'country-candidate-request-v1', countryId: 'AAA', runId: 'contract-fixture',
    adapter: adapterRef, mode: 'generate', scenarioDate: '2020-01-01', sourceLock: lock, hierarchy, inputs: [raw, lock, hierarchy]});
  const descriptor = adapterDescriptorSchema.parse({adapterId: adapterRef.adapterId, version: '1', countryId: 'AAA',
    profiles: [{profileId: adapterRef.profileId, version: '1', scenarioDates: ['2020-01-01'], sourceIds: ['synthetic-source'],
      sourceLocks: [lock], hierarchies: [hierarchy], inputPins: [raw, lock, hierarchy], codePins: [code], supportedModes: ['generate'],
      expectedFeatureCount: 2, sourceVintage: 'fictional', licenseEvidence: ev, limitations: ['Test-only; no real source adoption.'], requirements: []}]});
  const adapter: CountryGeometryAdapter = {descriptor,
    async interpret() {return interpretedCountrySourceSchema.parse({countryId: request.countryId,
      features: ['left', 'right'].map(id => ({source: source(id), componentHash: fixtureHash({id,
        geometry: id === 'left' ? rectangle(0, 0, 1, 2) : rectangle(1, 0, 1, 2)}),
        geometry: id === 'left' ? rectangle(0, 0, 1, 2) : rectangle(1, 0, 1, 2), names: sourceNames,
        parent: id === 'left' ? {status: 'verified', stateId: 'fixture-state:AAA:west', evidence: ev}
          : {status: 'unassigned', stateId: null, reason: 'Synthetic unknown parent.', evidence: ev}})),
      limitations: ['Synthetic interface fixture only.']});},
    async produce() {return structuredClone(candidate);},
  };
  return {snapshot, candidate, multiPredecessor, request, descriptor, adapter,
    testRegistry: new Map([[request.countryId, adapter]]), artifacts, pin,
    ids: {leftId, rightId, farId, seed1, seed2, seed3, seedFar},
    negativeCases: {
      spatiallyUnrelated: {candidate: unrelated, expectedStage: 'independent-verifier', expectedError: 'PREDECESSOR_AREA_MISMATCH'},
      lineContactOnly: {candidate: lineContact, expectedStage: 'independent-verifier', expectedError: 'PREDECESSOR_AREA_MISMATCH'},
      stale: {snapshot: staleSnapshot, candidate, oldContentRoot, expectedStage: 'structure-and-independent-verifier', expectedError: 'STALE_BASELINE'},
      unregistered: {request: {...request, countryId: geographyCountryIdSchema.parse('CCC')}, expectedStage: 'registry', expectedError: 'UNREGISTERED_COUNTRY'},
    }};
}
