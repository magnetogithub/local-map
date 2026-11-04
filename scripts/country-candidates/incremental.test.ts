import fs from 'node:fs';
import path from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  assembleIncrementalCandidate, prepareIncrementalCandidate, verifyIncrementalCandidate, readCandidateBoundaryEvidence,
  readCandidateRebaseContext, summarizeCountryReplacement, INCREMENTAL_CODE_PATHS,
} from './incremental';
import {readCandidateBaseline} from './baseline';
import {createBaselineDiskFixture, baselineFixtureRoots} from './test-only/baseline-disk-fixture';
import {createCandidateContractFixture, fixtureHash, rectangle} from './test-only/fixtures';
import {candidateEnvelopeSchema, createCandidateLocalId, REQUIRED_GLOBAL_CHECKS,
  type CandidateBaselineSnapshot, type CandidateCell} from './contracts';
import {geographyCountryIdSchema, type GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';
import {geometryMetadata} from '../prompt14-catalog-core.mjs';
import {CANONICAL_P0_VALIDATOR_POLICY as P0} from '../prompt14-source-gate.mjs';

const country = geographyCountryIdSchema.parse;
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of baselineFixtureRoots.splice(0)) {
    const actual = fs.realpathSync(root), parent = fs.realpathSync(path.resolve('.tmp/country-candidate-baseline-tests'));
    if (!actual.startsWith(parent + path.sep)) throw Error('Unsafe fixture cleanup');
    fs.rmSync(actual, {recursive: true, force: true});
  }
});
const uniquePins = (pins: GeographyArtifact[]) => [...new Map(pins.map(p => [p.path, p])).values()];
function makeCandidate(snapshot: CandidateBaselineSnapshot, variant: 'identity' | 'split' | 'merge' = 'split') {
  const cells: CandidateCell[] = snapshot.target.cells.map(old => {
    const {kind, provinceId, ...province} = old.province; void kind; void provinceId;
    const sourceComponents = province.sources.map(source => ({source, componentHash: fixtureHash({source, geometry: old.geometry})}));
    return {...province, geometryStatus: province.geometryStatus === 'source-free' ? 'source-free' : 'game-adjusted',
      localId: createCandidateLocalId(snapshot.target.countryId, sourceComponents, old.geometry), geometry: structuredClone(old.geometry), sourceComponents,
      predecessors: [{baselineCellId: old.province.provinceId, intersectionAreaDegrees2: geometryMetadata(old.geometry).area}],
      previousParentIds: [old.previousParentId], seedParentIds: [...old.seedParentIds],
      residualReason: province.geometryStatus === 'source-free' ? 'Preserve existing source-free land.' : null};
  });
  if (variant === 'split') {
    const index = cells.findIndex(c => c.geometry.type === 'Polygon' && c.geometry.coordinates.length === 1 && c.precision === 'fine');
    const old = cells[index], [x, y] = old.geometry.coordinates[0][0] as [number, number];
    cells.splice(index, 1, ...[rectangle(x, y, 0.5, 1), rectangle(x + 0.5, y, 0.5, 1)].map(geometry => ({...structuredClone(old), geometry,
      localId: createCandidateLocalId(snapshot.target.countryId, old.sourceComponents, geometry),
      predecessors: old.predecessors.map(p => ({...p, intersectionAreaDegrees2: 0.5}))})));
  }
  if (variant === 'merge') {
    const adjacent = cells.filter(c => c.geometry.type === 'Polygon' && c.geometry.coordinates.length === 1);
    const geometry = rectangle(0, 0, 2, 1), sourceComponents = adjacent.flatMap(c => c.sourceComponents);
    const merged: CandidateCell = {...adjacent[0], geometry, sourceComponents,
      sources: [...new Map(adjacent.flatMap(c => c.sources).map(source => [canonicalStringify(source), source])).values()],
      localId: createCandidateLocalId(snapshot.target.countryId, sourceComponents, geometry),
      predecessors: adjacent.flatMap(c => c.predecessors), previousParentIds: [...new Set(adjacent.flatMap(c => c.previousParentIds))],
      seedParentIds: [...new Set(adjacent.flatMap(c => c.seedParentIds))]};
    cells.splice(0, cells.length, ...cells.filter(c => !adjacent.includes(c)), merged);
  }
  const profile = snapshot.fineCountryInputs.find(p => p.countryId === snapshot.target.countryId)!;
  const sourceFree = cells.filter(c => c.geometryStatus === 'source-free');
  const policyCode = snapshot.base.codePins.find(p => p.path === 'scripts/prompt14-source-gate.mjs')!;
  const area = geometryMetadata(snapshot.target.envelope).area;
  return candidateEnvelopeSchema.parse({schemaVersion: 'country-geometry-candidate-v1', countryId: snapshot.target.countryId, base: snapshot.base,
    adapter: {adapterId: 'test-only-current-replacement', adapterVersion: '1', profileId: 'synthetic', profileVersion: '1'}, mode: 'generate',
    identityPolicy: 'prompt22-country-local-cell-v1', cells,
    inputPins: uniquePins([...cells.flatMap(c => c.sources.map(s => s.artifact)), profile.sourceLock, profile.hierarchy]), codePins: [policyCode],
    localTopology: {scope: 'country-local', status: 'unverified', edges: [], adjacency: cells.map(c => ({localId: c.localId, neighborLocalIds: []}))},
    areaAccounting: {policy: {policyId: P0.version, policyCode, areaUnit: 'longitude-latitude-degrees-squared',
      absoluteAreaTolerance: 1e-9, relativeAreaTolerance: 1e-9, predecessorRule: 'all-strictly-positive-area-intersections'},
      envelopeArea: area, sumCellArea: area, unionArea: area, missingArea: 0, overlapArea: 0, outsideArea: 0,
      sourceFreeArea: sourceFree.reduce((sum, c) => sum + geometryMetadata(c.geometry).area, 0),
      ledger: sourceFree.map(c => ({localId: c.localId, area: geometryMetadata(c.geometry).area, reason: c.residualReason!, evidence: c.evidence}))},
    limitations: ['Synthetic candidate input only. Local geometry/topology requires the independent verifier.'],
    integrationStatus: 'integration-pending', globalOrdinalsAssigned: false, runtimePublication: false});
}

async function fixture(id = 'AAA', variant: 'identity' | 'split' | 'merge' = 'split') {
  const disk = createBaselineDiskFixture({withBoundary: true});
  for (const p of INCREMENTAL_CODE_PATHS) disk.write(p, fs.readFileSync(p), true);
  const snapshot = await readCandidateBaseline({workspaceRoot: disk.root, countryId: country(id)});
  const candidate = makeCandidate(snapshot, variant), prefix = `data/derived/country-prep/${id}/incremental-test/candidate/`;
  const boundary = await readCandidateBoundaryEvidence({workspaceRoot: disk.root, snapshot});
  const edges = disk.write(`${prefix}old-target-edges.json`, boundary.oldTargetTouchingEdges);
  const input = {workspaceRoot: disk.root, snapshotArtifact: disk.write(`${prefix}snapshot.json`, snapshot), candidateArtifact: disk.write(`${prefix}candidate.json`, candidate),
    boundaryImpact: {oldTargetTouchingEdges: edges, neighborCellIds: boundary.neighborCellIds, proposals: [] as GeographyArtifact[]}};
  const prepare = () => prepareIncrementalCandidate(input);
  return {...disk, snapshot, candidate, prefix, boundary, input, prepare};
}

describe('target-only incremental assembly', () => {
  it.each(['candidate', 'multiPredecessor'] as const)('accepts the shared %s fixture without rebuilding any other country', async variant => {
    const f = createCandidateContractFixture(), candidate = f[variant], before = structuredClone(f.snapshot);
    const result = await assembleIncrementalCandidate({snapshot: f.snapshot, candidate, snapshotArtifact: f.pin('fixtures/snapshot.json', f.snapshot),
      candidateArtifact: f.pin('fixtures/candidate.json', candidate), boundaryImpact: {oldTargetTouchingEdges: f.pin('fixtures/edges.json', []), neighborCellIds: [], proposals: []}});
    expect(result.preservation).toEqual(f.snapshot.preservation); expect(result.fineCountryInputs).toEqual(f.snapshot.fineCountryInputs);
    expect(result.requiredGlobalChecks).toEqual(REQUIRED_GLOBAL_CHECKS); expect(result.integrationStatus).toBe('integration-pending');
    result.preservation.nonTargetCellIds.splice(0); expect(f.snapshot).toEqual(before);
    expect(summarizeCountryReplacement(f.snapshot, candidate).replacement).toMatchObject({fine: candidate.cells.length - 1, residual: 1, sourceFree: 1});
  });
  it.each(['AAA', 'BBB'])('replaces %s through the same physical latest-base path while preserving the other fine country', async id => {
    const f = await fixture(id), before = fs.readFileSync(path.join(f.root, f.canonicalPin.path));
    const result = await f.prepare(), {incremental, summary} = result;
    expect(incremental.preservation).toEqual(f.snapshot.preservation);
    expect(incremental.fineCountryInputs).toEqual(f.snapshot.fineCountryInputs);
    expect(summary.replacement.cells).toBe(summary.baseline.cells + 1);
    expect(summary.preservedFineCountryIds).toEqual([id === 'AAA' ? 'BBB' : 'AAA']);
    expect(summary.removedBaselineCellIds).toEqual(f.snapshot.target.cells.map(c => c.province.provinceId).sort());
    expect(fs.readFileSync(path.join(f.root, f.canonicalPin.path))).toEqual(before);
    expect(Object.keys(incremental)).not.toContain('features'); expect(incremental.globalOrdinalsAssigned).toBe(false);
    const incrementalArtifact = f.write(`${f.prefix}incremental.json`, incremental);
    await expect(verifyIncrementalCandidate({...f.input, incrementalArtifact})).resolves.toMatchObject({incremental});
  });
  it('retains every predecessor and transitive seed for a multi-cell replacement, plus detached land and a hole', async () => {
    const f = await fixture('AAA', 'merge'), result = await f.prepare();
    const merged = result.summary.lineage.find(c => c.predecessors.length === 2)!;
    expect(merged.seedParentIds).toEqual([f.seedA, f.seedB].sort()); expect(merged.previousParentIds).toHaveLength(1);
    expect(result.summary.replacement.cells).toBe(result.summary.baseline.cells - 1);
    expect(f.snapshot.target.envelope.type).toBe('MultiPolygon');
    expect(f.candidate.cells.some(c => c.geometry.coordinates.length === 2)).toBe(true);
  });
  it('records actual fine/residual, source-free and unknown-parent status without claiming independent geometry success', async () => {
    const f = await fixture('BBB'), result = await f.prepare();
    expect(result.summary.replacement).toMatchObject({fine: 2, residual: 1, sourceFree: 1, unassigned: 1});
    expect(result.summary.declaredSourceFreeAreaDegrees2).toBe(1);
    expect(result.summary.areaAccountingVerification).toBe('independent-verifier-required');
    expect(result.summary.baselineSourceInputs).toEqual(f.snapshot.fineCountryInputs.find(p => p.countryId === 'BBB'));
  });
  it('compares IDs across cell/province/fine array order, while preserving exact coordinate and record content', async () => {
    const f = await fixture(); f.snapshot.target.cells.reverse(); f.snapshot.fineCountryInputs.reverse(); f.candidate.cells.reverse();
    f.input.snapshotArtifact = f.write(f.input.snapshotArtifact.path, f.snapshot); f.input.candidateArtifact = f.write(f.input.candidateArtifact.path, f.candidate);
    const result = await f.prepare();
    expect(result.incremental.preservation.roots).toEqual(f.snapshot.preservation.roots);
    const incrementalArtifact = f.write(`${f.prefix}incremental.json`, {...result.incremental, fineCountryInputs: [...result.incremental.fineCountryInputs].reverse()});
    await expect(verifyIncrementalCandidate({...f.input, incrementalArtifact})).resolves.toBeDefined();
  });
  it.each(['features', 'records', 'parents', 'sources', 'hierarchy', 'names'] as const)('rejects a forged non-target %s root', async key => {
    const f = await fixture(); f.snapshot.preservation.roots[key] = fixtureHash('changed neighbor');
    f.input.snapshotArtifact = f.write(f.input.snapshotArtifact.path, f.snapshot);
    await expect(f.prepare()).rejects.toThrow('STALE_BASELINE');
  });
  it.each(['root', 'fine-omitted', 'fine-lock', 'wrong-role', 'future-publication'] as const)('rejects a forged incremental %s', async attack => {
    const f = await fixture(), {incremental} = await f.prepare();
    if (attack === 'root') incremental.preservation.roots.features = fixtureHash('changed');
    if (attack === 'fine-omitted') incremental.fineCountryInputs.pop();
    if (attack === 'fine-lock') incremental.fineCountryInputs[1].sourceLock = incremental.fineCountryInputs[0].sourceLock;
    if (attack === 'wrong-role') incremental.candidate = incremental.snapshot;
    if (attack === 'future-publication') Object.assign(incremental, {runtimePublication: true, globalOrdinalsAssigned: true});
    const incrementalArtifact = f.write(`${f.prefix}incremental.json`, incremental);
    await expect(verifyIncrementalCandidate({...f.input, incrementalArtifact})).rejects.toThrow();
  });
  it.each(['source', 'producer-code', 'candidate-pin', 'predecessor', 'seed', 'country'] as const)('rejects changed %s inputs', async attack => {
    const f = await fixture();
    if (attack === 'source') fs.appendFileSync(path.join(f.root, f.candidate.inputPins[0].path), 'changed');
    if (attack === 'producer-code') fs.appendFileSync(path.join(f.root, f.candidate.codePins[0].path), '// changed');
    if (attack === 'candidate-pin') fs.appendFileSync(path.join(f.root, f.input.candidateArtifact.path), ' ');
    if (attack === 'predecessor') f.candidate.cells[0].predecessors[0].baselineCellId = f.snapshot.preservation.nonTargetCellIds[0];
    if (attack === 'seed') f.candidate.cells[0].seedParentIds = [f.ids[4]];
    if (attack === 'country') f.candidate.countryId = country('BBB');
    if (['predecessor', 'seed', 'country'].includes(attack)) f.input.candidateArtifact = f.write(f.input.candidateArtifact.path, f.candidate);
    await expect(f.prepare()).rejects.toThrow();
  });
});

describe('boundary impact and stale reattachment', () => {
  it('hands off every old internal/coast/shared edge and separate proposals without editing neighbors', async () => {
    const f = await fixture(), before = fs.readFileSync(path.join(f.root, f.canonicalPin.path));
    expect(f.boundary.replacementRequiredEdgeIds).toEqual(['coast-AAA', 'internal-AAA', 'shared-border']);
    const proposal = f.write(`${f.prefix}neighbor-noding.json`, {schemaVersion: 'country-boundary-proposals-v1', countryId: 'AAA', baseContentRoot: f.snapshot.base.contentRoot,
      proposals: [{kind: 'collinear-node', neighborCellId: f.boundary.neighborCellIds[0], reason: 'Integration must align a new target subdivision endpoint.',
        payload: {position: [2, 0.5]}, evidence: [f.canonicalPin]}]});
    f.input.boundaryImpact.proposals = [proposal];
    const result = await f.prepare(); expect(result.boundary.proposalApplication).toBe('deferred-to-global-integration');
    expect(result.incremental.boundaryImpact.proposals).toEqual([proposal]);
    expect(fs.readFileSync(path.join(f.root, f.canonicalPin.path))).toEqual(before);
  });
  it.each(['missing-edge', 'changed-edge', 'wrong-neighbor', 'stale-proposal'] as const)('rejects %s boundary evidence', async attack => {
    const f = await fixture();
    if (attack === 'missing-edge') f.boundary.oldTargetTouchingEdges.pop();
    if (attack === 'changed-edge') f.boundary.oldTargetTouchingEdges[0].geometry = {type: 'LineString', coordinates: [[0, 0], [0, 1]]};
    if (attack === 'wrong-neighbor') f.input.boundaryImpact.neighborCellIds = [f.ids[4]];
    if (attack === 'stale-proposal') f.input.boundaryImpact.proposals = [f.write(`${f.prefix}stale-proposal.json`, {schemaVersion: 'country-boundary-proposals-v1',
      countryId: 'AAA', baseContentRoot: fixtureHash('stale'), proposals: [{kind: 'shared-border', neighborCellId: f.ids[3], reason: 'Synthetic stale proposal', payload: {}, evidence: [f.canonicalPin]}]})];
    f.input.boundaryImpact.oldTargetTouchingEdges = f.write(f.input.boundaryImpact.oldTargetTouchingEdges.path, f.boundary.oldTargetTouchingEdges);
    await expect(f.prepare()).rejects.toThrow();
  });
  it('rejects a pointer change during preparation without producing a completion marker', async () => {
    const f = await fixture(), original = fs.readFileSync.bind(fs); let changed = false;
    vi.spyOn(fs, 'readFileSync').mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
      if (!changed && String(args[0]) === path.join(f.root, f.input.boundaryImpact.oldTargetTouchingEdges.path)) {
        changed = true; fs.appendFileSync(path.join(f.root, f.snapshot.base.geographyPointer.path), '\n');
      }
      return original(...args);
    });
    await expect(f.prepare()).rejects.toThrow('STALE_BASELINE'); expect(changed).toBe(true);
    expect(fs.existsSync(path.join(f.root, `${f.prefix}completion.json`))).toBe(false);
  });
  it('rejects missing and physically escaped candidate source inputs', async () => {
    const f = await fixture(), outside = path.join(path.dirname(f.root), `outside-${path.basename(f.root)}`);
    fs.mkdirSync(outside); baselineFixtureRoots.push(outside);
    fs.writeFileSync(path.join(outside, 'source.json'), 'fictional');
    fs.symlinkSync(outside, path.join(f.root, 'escape'), 'junction');
    f.candidate.inputPins.push({path: 'escape/source.json', byteLength: 9, sha256: 'a'.repeat(64)});
    f.input.candidateArtifact = f.write(f.input.candidateArtifact.path, f.candidate);
    await expect(f.prepare()).rejects.toThrow('UNSAFE_PATH');
    fs.unlinkSync(path.join(f.root, 'escape')); // Junction cleanup before outside directory removal.
    fs.unlinkSync(path.join(f.root, f.candidate.inputPins[0].path));
    await expect(f.prepare()).rejects.toThrow();
  });
  it('reuses unchanged source bytes on a newer neighbor baseline, then rebuilds candidate and preservation evidence', async () => {
    const f = await fixture(), previousBase = structuredClone(f.candidate.base), sourcePins = structuredClone(f.candidate.inputPins);
    const oldCandidatePin = f.input.candidateArtifact;
    createBaselineDiskFixture({root: f.root, withBoundary: true, changedNeighbor: true});
    await expect(f.prepare()).rejects.toThrow('STALE_BASELINE');
    const context = await readCandidateRebaseContext({workspaceRoot: f.root, previousSnapshot: f.snapshot, candidate: f.candidate});
    expect(context.baseChanged).toBe(true); expect(context.regenerateCandidateRequired).toBe(true);
    expect(context.reusableInputPins).toEqual(sourcePins); expect(f.candidate.base).toEqual(previousBase);
    expect(context.snapshot.preservation.roots.features).not.toBe(f.snapshot.preservation.roots.features);
    const candidate = makeCandidate(context.snapshot), prefix = 'data/derived/country-prep/AAA/rebased-run/candidate/';
    const boundary = await readCandidateBoundaryEvidence({workspaceRoot: f.root, snapshot: context.snapshot});
    const input = {workspaceRoot: f.root, snapshotArtifact: f.write(`${prefix}snapshot.json`, context.snapshot), candidateArtifact: f.write(`${prefix}candidate.json`, candidate),
      boundaryImpact: {oldTargetTouchingEdges: f.write(`${prefix}old-target-edges.json`, boundary.oldTargetTouchingEdges), neighborCellIds: boundary.neighborCellIds, proposals: []}};
    expect(input.candidateArtifact.sha256).not.toBe(oldCandidatePin.sha256);
    const result = await prepareIncrementalCandidate(input);
    expect(result.incremental.base).toEqual(context.snapshot.base);
    expect(result.incremental.preservation).toEqual(context.snapshot.preservation);
    expect(candidate.inputPins).toEqual(sourcePins);
  });
});
