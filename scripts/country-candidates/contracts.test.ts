import {describe, expect, it} from 'vitest';
import clipping from 'polygon-clipping';
import {
  REQUIRED_CANDIDATE_CHECKS, REQUIRED_GLOBAL_CHECKS, adapterDescriptorSchema, baselineRefSchema,
  baselineSnapshotSchema, candidateAgainstSnapshotSchema, candidateCellSchema, candidateEnvelopeSchema,
  candidateGeometrySchema, candidateRequestSchema, candidateRunContextSchema, candidateVerificationSchema,
  completionManifestSchema, createCandidateLocalId, incrementalCandidateSchema, incrementalAgainstSnapshotSchema,
} from './contracts';
import {CANDIDATE_ERROR_EXIT_CODES} from './interfaces';
import {createCandidateContractFixture, fixtureHash, fixtureTerritory, rectangle} from './test-only/fixtures';

describe('country candidate shared wire contract', () => {
  it('represents coarse-to-fine, fine-to-fine, split source families and detached source-free land', () => {
    const {snapshot, candidate, ids, artifacts} = createCandidateContractFixture();
    expect(candidateAgainstSnapshotSchema.safeParse({snapshot, candidate}).success).toBe(true);
    const left = candidate.cells.filter(c => c.predecessors.some(p => p.baselineCellId === ids.leftId));
    expect(left).toHaveLength(2);
    expect(left[0].sourceComponents).toEqual(left[1].sourceComponents);
    expect(left[0].localId).not.toEqual(left[1].localId);
    expect(left[0].names.displayName).toEqual(left[1].names.displayName);
    expect(candidate.cells.filter(c => c.predecessors.some(p => p.baselineCellId === ids.rightId)).every(c => c.precision === 'fine')).toBe(true);
    expect(candidate.cells.find(c => c.geometryStatus === 'source-free')).toMatchObject({
      precision: 'residual', stateId: null, sources: [], sourceComponents: [],
      geometry: rectangle(10, 0, 1, 1), parentStatus: 'unassigned',
    });
    expect([...artifacts.values()].every(a => a.pin.sha256 === fixtureHash(JSON.parse(new TextDecoder().decode(a.bytes))))).toBe(true);
  });

  it('preserves every previous parent and transitive seed in a multi-predecessor candidate', () => {
    const {snapshot, multiPredecessor, ids} = createCandidateContractFixture();
    expect(candidateAgainstSnapshotSchema.safeParse({snapshot, candidate: multiPredecessor}).success).toBe(true);
    const cell = multiPredecessor.cells.find(c => c.predecessors.length === 2)!;
    expect(cell.previousParentIds).toHaveLength(2);
    expect(new Set(cell.seedParentIds)).toEqual(new Set([ids.seed1, ids.seed2, ids.seed3]));
    expect(cell.parentStatus).toBe('unassigned');
    const missingSeed = structuredClone(multiPredecessor);
    missingSeed.cells.find(c => c.predecessors.length === 2)!.seedParentIds.pop();
    expect(candidateAgainstSnapshotSchema.safeParse({snapshot, candidate: missingSeed}).success).toBe(false);
  });

  it('freezes spatially unrelated and line-only predecessor attacks without treating schema success as geometric verification', () => {
    const {snapshot, negativeCases} = createCandidateContractFixture();
    for (const scenario of [negativeCases.spatiallyUnrelated, negativeCases.lineContactOnly]) {
      // All IDs/seeds are plausible and structurally valid. 22-07 must recompute intersections.
      expect(candidateAgainstSnapshotSchema.safeParse({snapshot, candidate: scenario.candidate}).success).toBe(true);
      const cell = scenario.candidate.cells[0], fake = cell.predecessors[1];
      const prior = snapshot.target.cells.find(c => c.province.provinceId === fake.baselineCellId)!;
      const result = clipping.intersection(cell.geometry.coordinates as clipping.Polygon, prior.geometry.coordinates as clipping.Polygon);
      expect(result).toEqual([]);
      expect(fake.intersectionAreaDegrees2).toBeGreaterThan(0);
      expect(scenario.expectedStage).toBe('independent-verifier');
    }
  });

  it('binds pointer bytes and all full base references even when the catalog version is unchanged', () => {
    const {snapshot, negativeCases} = createCandidateContractFixture();
    expect(negativeCases.stale.snapshot.base.catalogRef).toEqual(snapshot.base.catalogRef);
    expect(negativeCases.stale.snapshot.base.contentRoot).not.toBe(snapshot.base.contentRoot);
    expect(candidateAgainstSnapshotSchema.safeParse(negativeCases.stale).success).toBe(false);
    // Strip the test annotations so rejection is specifically the stale reference, not unknown keys.
    expect(candidateAgainstSnapshotSchema.safeParse({snapshot: negativeCases.stale.snapshot, candidate: negativeCases.stale.candidate}).success).toBe(false);
    const tampered = structuredClone(snapshot.base);
    tampered.metadataRef.contentRoot = fixtureHash('different metadata');
    expect(baselineRefSchema.safeParse(tampered).success).toBe(false);
    const missingRoot = {...snapshot.base, catalogRef: {...snapshot.base.catalogRef, topologyRoot: undefined}};
    expect(baselineRefSchema.safeParse(missingRoot).success).toBe(false);
  });

  it('keeps future local IDs, official parents and baseline splitting/seed fields separate', () => {
    const {snapshot, candidate} = createCandidateContractFixture();
    const forged = structuredClone(candidate);
    forged.cells[0].predecessors[0].baselineCellId = fixtureTerritory('wrong-country');
    expect(candidateAgainstSnapshotSchema.safeParse({snapshot, candidate: forged}).success).toBe(false);
    expect(candidateEnvelopeSchema.safeParse({...candidate, topology: {pass: true}}).success).toBe(false);
    expect(candidateEnvelopeSchema.safeParse({...candidate, mode: 'interpret'}).success).toBe(false);
    expect(candidateCellSchema.safeParse({...candidate.cells[0], provinceId: fixtureTerritory('future-id')}).success).toBe(false);
    expect(candidateCellSchema.safeParse({...candidate.cells[0], ownerCountryId: 'AAA'}).success).toBe(false);
    const sourceFree = candidate.cells.find(c => c.geometryStatus === 'source-free')!;
    expect(candidateCellSchema.safeParse({...sourceFree, parentStatus: 'verified', stateId: 'invented', unassignedReason: null}).success).toBe(false);
  });

  it('defines geometry IDs from actual source/component/shape and excludes display names, ordinals and seed selection', () => {
    const {candidate} = createCandidateContractFixture();
    const cell = candidate.cells[0];
    expect(createCandidateLocalId('AAA', cell.sourceComponents, cell.geometry)).toBe(cell.localId);
    const multi = createCandidateContractFixture().multiPredecessor.cells.find(c => c.sourceComponents.length === 2)!;
    expect(createCandidateLocalId('AAA', [...multi.sourceComponents].reverse(), multi.geometry)).toBe(multi.localId);
    expect(createCandidateLocalId('AAA', cell.sourceComponents, rectangle(0, 0, 0.5, 1))).not.toBe(cell.localId);
    expect(createCandidateLocalId('BBB', cell.sourceComponents, cell.geometry)).not.toBe(cell.localId);
    expect(candidateGeometrySchema.safeParse(rectangle(0, 0, 1, 1)).success).toBe(true);
    const withHole = rectangle(0, 0, 2, 2);
    withHole.coordinates.push([...rectangle(0.5, 0.5, 0.5, 0.5).coordinates[0]].reverse());
    expect(candidateGeometrySchema.parse(withHole)).toEqual(withHole);
    const unclosed = rectangle(0, 0, 1, 1); unclosed.coordinates[0][4] = [0.5, 0];
    expect(candidateGeometrySchema.safeParse(unclosed).success).toBe(false);
    expect(candidateGeometrySchema.safeParse(rectangle(180, 0, 1, 1)).success).toBe(false);
    expect(candidateGeometrySchema.safeParse({...rectangle(0, 0, 1, 1), coordinates: [[[0, 0], [Infinity, 0], [1, 1], [0, 0]]]}).success).toBe(false);
  });

  it('fixes duplicate/profile/mode and unregistered-country cases without a production registry', () => {
    const {descriptor, request, snapshot, negativeCases, testRegistry} = createCandidateContractFixture();
    expect(adapterDescriptorSchema.safeParse({...descriptor, profiles: [...descriptor.profiles, descriptor.profiles[0]]}).success).toBe(false);
    expect(candidateRequestSchema.safeParse({...request, mode: 'activate'}).success).toBe(false);
    expect(candidateRequestSchema.safeParse(negativeCases.unregistered.request).success).toBe(true);
    expect(snapshot.countryIds).not.toContain(negativeCases.unregistered.request.countryId);
    expect(testRegistry.has(negativeCases.unregistered.request.countryId)).toBe(false);
    expect(CANDIDATE_ERROR_EXIT_CODES.UNREGISTERED_COUNTRY).not.toBe(0);
    expect(CANDIDATE_ERROR_EXIT_CODES.STALE_BASELINE).toBe(5);
  });

  it('prevents malformed target sets and cross-country/run paths before future physical IO checks', () => {
    const {snapshot, request} = createCandidateContractFixture();
    expect(baselineSnapshotSchema.safeParse({...snapshot, countryIds: ['BBB']}).success).toBe(false);
    expect(baselineSnapshotSchema.safeParse({...snapshot, preservation: {...snapshot.preservation, nonTargetCountryIds: []}}).success).toBe(false);
    const context = {countryId: request.countryId, runId: request.runId, processKey: 'worker-1', workspaceRoot: 'C:/fixture/workspace',
      outputRoot: 'data/derived/country-prep/AAA/contract-fixture/candidate',
      stagingRoot: '.tmp/country-prep/AAA/contract-fixture/worker-1/staging', tempRoot: '.tmp/country-prep/AAA/contract-fixture/worker-1/os-temp',
      cacheRoot: '.tmp/country-prep/AAA/contract-fixture/worker-1/cache', logsRoot: '.tmp/country-prep/AAA/contract-fixture/worker-1/logs'};
    expect(candidateRunContextSchema.safeParse(context).success).toBe(true);
    expect(candidateRunContextSchema.safeParse({...context, outputRoot: context.outputRoot.replace('AAA', 'BBB')}).success).toBe(false);
    expect(candidateRunContextSchema.safeParse({...context, tempRoot: '.tmp/../runtime'}).success).toBe(false);
    expect(candidateRequestSchema.safeParse({...request, runId: '../escape'}).success).toBe(false);
  });

  it('reserves integration-pending inputs and every required global check without a completed-world topology flag', () => {
    const {snapshot, pin} = createCandidateContractFixture();
    const value = {schemaVersion: 'country-incremental-candidate-v1', countryId: 'AAA', base: snapshot.base,
      candidate: pin('fixtures/candidate.json'), snapshot: pin('fixtures/snapshot.json'), preservation: snapshot.preservation,
      fineCountryInputs: snapshot.fineCountryInputs, boundaryImpact: {oldTargetTouchingEdges: pin('fixtures/touching-edges.json'), neighborCellIds: snapshot.preservation.nonTargetCellIds, proposals: []},
      requiredGlobalChecks: [...REQUIRED_GLOBAL_CHECKS], integrationStatus: 'integration-pending', globalOrdinalsAssigned: false, runtimePublication: false};
    expect(incrementalCandidateSchema.safeParse(value).success).toBe(true);
    expect(incrementalAgainstSnapshotSchema.safeParse({snapshot, incremental: value}).success).toBe(true);
    expect(incrementalAgainstSnapshotSchema.safeParse({snapshot, incremental: {...value, fineCountryInputs: value.fineCountryInputs.slice(0, 1)}}).success).toBe(false);
    expect(incrementalAgainstSnapshotSchema.safeParse({snapshot, incremental: {...value, preservation: {...value.preservation,
      roots: {...value.preservation.roots, features: fixtureHash('tampered neighbor')}}}}).success).toBe(false);
    expect(incrementalCandidateSchema.safeParse({...value, topology: {pass: true}}).success).toBe(false);
    expect(incrementalCandidateSchema.safeParse({...value, globalOrdinalsAssigned: true}).success).toBe(false);
    expect(incrementalCandidateSchema.safeParse({...value, requiredGlobalChecks: REQUIRED_GLOBAL_CHECKS.slice(1)}).success).toBe(false);
  });

  it('requires actual execution of every independent check before a report may declare passed', () => {
    const {snapshot, request, pin} = createCandidateContractFixture();
    const checks = Object.fromEntries(REQUIRED_CANDIDATE_CHECKS.map(k => [k, {status: 'passed', diagnostics: []}]));
    const report = {schemaVersion: 'country-candidate-verification-v1', status: 'passed', countryId: 'AAA', runId: request.runId, base: snapshot.base,
      snapshot: pin('fixtures/snapshot.json'), candidate: pin('fixtures/candidate.json'), incremental: pin('fixtures/incremental.json'),
      inputPins: snapshot.base.inputPins, codePins: snapshot.base.codePins, checks};
    expect(candidateVerificationSchema.safeParse(report).success).toBe(true);
    for (const status of ['failed', 'not-run', 'skipped', 'todo']) {
      expect(candidateVerificationSchema.safeParse({...report, checks: {...checks, geometry: {status, diagnostics: ['required']}}}).success).toBe(false);
    }
    const incomplete = {...checks}; delete incomplete.geometry;
    expect(candidateVerificationSchema.safeParse({...report, checks: incomplete}).success).toBe(false);
    expect(candidateVerificationSchema.safeParse({...report, status: 'failed', checks: {...checks, geometry: {status: 'failed', diagnostics: ['invalid']}}}).success).toBe(true);
  });

  it('requires a full output inventory and independent proof in a country/run completion marker', () => {
    const {snapshot, request, pin} = createCandidateContractFixture(), prefix = `data/derived/country-prep/AAA/${request.runId}/candidate/`;
    const snapshotPin = pin(`${prefix}snapshot.json`), candidate = pin(`${prefix}candidate.json`), incremental = pin(`${prefix}incremental.json`), verification = pin(`${prefix}verification.json`);
    const manifest = {schemaVersion: 'country-candidate-completion-v1', status: 'candidate-complete', countryId: 'AAA', runId: request.runId,
      base: snapshot.base, adapter: request.adapter, snapshot: snapshotPin, candidate, incremental, verification,
      artifacts: [snapshotPin, candidate, incremental, verification], inputPins: snapshot.base.inputPins, codePins: snapshot.base.codePins,
      integrationStatus: 'integration-pending', requiredGlobalChecks: [...REQUIRED_GLOBAL_CHECKS], globalOrdinalsAssigned: false, runtimePublication: false};
    expect(completionManifestSchema.safeParse(manifest).success).toBe(true);
    expect(completionManifestSchema.safeParse({...manifest, artifacts: [snapshotPin, candidate, incremental]}).success).toBe(false);
    expect(completionManifestSchema.safeParse({...manifest, artifacts: [...manifest.artifacts, pin(`${prefix}completion.json`)]}).success).toBe(false);
    expect(completionManifestSchema.safeParse({...manifest, runId: 'other-run'}).success).toBe(false);
    expect(completionManifestSchema.safeParse({...manifest, inputPins: [candidate]}).success).toBe(false);
  });
});
