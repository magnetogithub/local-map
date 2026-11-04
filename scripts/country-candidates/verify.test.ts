import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {beforeAll, describe, expect, it} from 'vitest';
import {
  baselineSnapshotSchema, completionManifestSchema, incrementalCandidateSchema,
  REQUIRED_GLOBAL_CHECKS, sealBaselineRef, createCandidateLocalId,
  type CandidateBaselineSnapshot,
} from './contracts';
import {createCandidateContractFixture, fixtureHash, rectangle} from './test-only/fixtures';
import {
  candidateVerifierCodePins, createCandidateArtifactVerifier, pinCandidateBytes, computeCandidateLocalTopology,
  candidateLineLengthKm, mergeCandidatePins, CandidateArtifactReader,
} from './verify';
import {createGeometryCandidateHandoff} from './handoff';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';
import {CANONICAL_P0_VALIDATOR_POLICY as P0} from '../prompt14-source-gate.mjs';
import type {GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {captureBaseline} from '../workspaces/validate-country-handoff.cjs';
import type {CountryGeometryAdapter} from './interfaces';

const repository = process.cwd(), fixtureParent = path.join(repository, '.tmp/prompt22-07/verifier-fixtures');
let code: GeographyArtifact[];
const json = (root: string, file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const write = (root: string, file: string, value: unknown) => {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(canonicalStringify(value));
  fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
  fs.writeFileSync(path.join(root, file), bytes);
  return pinCandidateBytes(file, bytes);
};
const filePin = (root: string, file: string) => pinCandidateBytes(file, fs.readFileSync(path.join(root, file)));
const git = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', windowsHide: true}).trim();
beforeAll(() => {
  fs.mkdirSync(fixtureParent, {recursive: true});
  code = candidateVerifierCodePins(repository);
});

async function fixture(variant: 'candidate' | 'multiPredecessor' | 'spatiallyUnrelated' | 'lineContactOnly' = 'candidate') {
  const root = fs.mkdtempSync(path.join(fixtureParent, 'case-')), f = createCandidateContractFixture();
  for (const p of code) write(root, p.path, fs.readFileSync(path.join(repository, p.path)));
  const testCode = filePin(repository, 'scripts/country-candidates/verify.test.ts');
  write(root, testCode.path, fs.readFileSync(path.join(repository, testCode.path)));
  for (const {pin, bytes} of f.artifacts.values()) write(root, pin.path, Buffer.from(bytes));
  const bId = f.snapshot.preservation.nonTargetCellIds[0];
  const world = {schemaVersion: 'test-only-canonical-world-v1',
    features: [...f.snapshot.target.cells.map(c => ({id: c.province.provinceId, geometry: c.geometry, countryId: 'AAA'})),
      {id: bId, geometry: rectangle(2, 0, 1, 2), countryId: 'BBB'}],
    records: [...f.snapshot.target.cells.map(c => ({id: c.province.provinceId, countryId: 'AAA',
      administrativeParentKey: c.administrativeParentKey, previousParentId: c.previousParentId, seedParentIds: c.seedParentIds})),
      {id: bId, countryId: 'BBB', administrativeParentKey: 'BBB:state', previousParentId: bId, seedParentIds: [bId]}],
    parents: [{countryId: 'BBB', parentKey: 'BBB:state'}], names: [{id: bId, name: 'Preserved BBB name'}],
    edges: [{id: 'base-border', leftTerritoryId: f.ids.rightId, rightTerritoryId: bId,
      geometry: {type: 'LineString', coordinates: [[2, 0], [2, 2]]}}]};
  write(root, f.snapshot.base.canonicalBundle.path, world);
  write(root, 'fixtures/country-candidates/current-provinces.json', f.snapshot.target.cells.map(c => c.province));
  // This authority is separate from submitted snapshot/candidate. The B test port reads and re-derives it.
  write(root, 'fixtures/country-candidates/authority.json', f.snapshot);
  const readBaseline = async (): Promise<CandidateBaselineSnapshot> => {
    const authority: CandidateBaselineSnapshot = json(root, 'fixtures/country-candidates/authority.json');
    const w: typeof world = json(root, authority.base.canonicalBundle.path);
    const {contentRoot, ...body} = authority.base; void contentRoot;
    for (const [key, value] of Object.entries(body)) {
      if (value && typeof value === 'object' && 'path' in value) Object.assign(body, {[key]: filePin(root, value.path)});
    }
    body.inputPins = body.inputPins.map(p => filePin(root, p.path)); body.codePins = body.codePins.map(p => filePin(root, p.path));
    const base = sealBaselineRef(body);
    const provinces: typeof f.snapshot.target.cells[number]['province'][] = json(root, 'fixtures/country-candidates/current-provinces.json');
    const byId = new Map(provinces.map(p => [p.provinceId as string, p]));
    const target = w.records.filter(r => r.countryId === 'AAA').map(r => ({province: byId.get(r.id)!,
      geometry: w.features.find(v => v.id === r.id)!.geometry, administrativeParentKey: r.administrativeParentKey,
      previousParentId: r.previousParentId, seedParentIds: r.seedParentIds}));
    const preserved = w.records.filter(r => r.countryId !== 'AAA'), sort = <T extends {id: string}>(rows: T[]) => rows.sort((a, b) => a.id < b.id ? -1 : 1);
    return baselineSnapshotSchema.parse({...authority, base, target: {...authority.target, cells: target}, preservation: {
      canonicalBundle: base.canonicalBundle, nonTargetCountryIds: [...new Set(preserved.map(r => r.countryId))], nonTargetCellIds: preserved.map(r => r.id),
      roots: {features: fixtureHash(sort(w.features.filter(r => r.countryId !== 'AAA'))), records: fixtureHash(sort(preserved)),
        parents: fixtureHash(w.parents), sources: fixtureHash(authority.fineCountryInputs.filter(p => p.countryId !== 'AAA').map(p => filePin(root, p.sourceLock.path))),
        hierarchy: fixtureHash(authority.fineCountryInputs.filter(p => p.countryId !== 'AAA').map(p => filePin(root, p.hierarchy.path))), names: fixtureHash(w.names)},
    }});
  };
  const snapshot = await readBaseline();
  const candidate = structuredClone(variant === 'candidate' ? f.candidate : variant === 'multiPredecessor' ? f.multiPredecessor : f.negativeCases[variant].candidate);
  candidate.base = snapshot.base;
  const policyCode = filePin(root, 'scripts/prompt14-source-gate.mjs');
  candidate.areaAccounting.policy = {...candidate.areaAccounting.policy, policyId: P0.version, policyCode};
  candidate.codePins = mergeCandidatePins(candidate.codePins, [policyCode]);
  const topology = computeCandidateLocalTopology(candidate, snapshot);
  candidate.localTopology = {scope: 'country-local', status: 'unverified', adjacency: topology.adjacency,
    edges: topology.edges.map((e, i) => ({...e, localEdgeId: `AAA:edge:${fixtureHash(i)}`, lengthKm: candidateLineLengthKm(e.geometry.coordinates)}))};
  const prefix = `data/derived/country-prep/AAA/${f.request.runId}/candidate/`;
  const snapshotPin = write(root, `${prefix}snapshot.json`, snapshot);
  const edges = write(root, `${prefix}old-target-edges.json`, world.edges);
  const save = () => {
    const candidatePin = write(root, `${prefix}candidate.json`, candidate);
    const incremental = incrementalCandidateSchema.parse({schemaVersion: 'country-incremental-candidate-v1', countryId: 'AAA', base: snapshot.base,
      candidate: candidatePin, snapshot: snapshotPin, preservation: snapshot.preservation, fineCountryInputs: snapshot.fineCountryInputs,
      boundaryImpact: {oldTargetTouchingEdges: edges, neighborCellIds: [bId], proposals: []}, requiredGlobalChecks: REQUIRED_GLOBAL_CHECKS,
      integrationStatus: 'integration-pending', globalOrdinalsAssigned: false, runtimePublication: false});
    const incrementalPin = write(root, `${prefix}incremental.json`, incremental);
    return {workspaceRoot: root, countryId: f.request.countryId, runId: f.request.runId, snapshot: snapshotPin, candidate: candidatePin, incremental: incrementalPin};
  };
  let registered = true, mutateOnRead = 0, reads = 0;
  const adapter: CountryGeometryAdapter = {...f.adapter, async interpret(input) {
    const raw = JSON.parse(Buffer.from(input.inputs.get(f.request.inputs[0].path)!.bytes).toString()) as {features: {id: string; geometry: ReturnType<typeof rectangle>}[]};
    const hierarchy = JSON.parse(Buffer.from(input.inputs.get(f.request.hierarchy.path)!.bytes).toString()) as {countryId: string; verified: {sourceFeatureId: string; stateId: string}[]};
    const template = await f.adapter.interpret(input);
    return {...template, countryId: hierarchy.countryId as typeof template.countryId, features: raw.features.map(feature => ({
      ...template.features.find(t => t.source.sourceFeatureId === feature.id)!, geometry: feature.geometry,
      componentHash: fixtureHash({id: feature.id, geometry: feature.geometry}),
      parent: hierarchy.verified.find(v => v.sourceFeatureId === feature.id)
        ? {status: 'verified' as const, stateId: hierarchy.verified.find(v => v.sourceFeatureId === feature.id)!.stateId as NonNullable<typeof template.features[number]['parent']['stateId']>, evidence: template.features[0].parent.evidence}
        : {status: 'unassigned' as const, stateId: null, reason: 'No certified source parent.', evidence: template.features[0].parent.evidence},
    }))};
  }};
  const verify = createCandidateArtifactVerifier({executionRoot: repository, dependencyPins: [testCode],
    async readBaseline() {
      reads++;
      if (reads === mutateOnRead) write(root, snapshot.base.catalogPointer.path, {changed: true});
      return readBaseline();
    }, async resolveSource() {
      if (!registered) throw Error('UNREGISTERED_COUNTRY');
      return {adapter, request: f.request};
    }});
  return {root, f, candidate, snapshot, prefix, edges, save, verify, readBaseline, bId,
    unregister: () => {registered = false;}, changeDuringRead: (n: number) => {mutateOnRead = n;}};
}

describe('independent pinned candidate verification', () => {
  it.each([true, false])('checks the admitted source-free policy when residuals are allowed=%s', async allowed => {
    const f = await fixture();
    const policy = write(f.root, 'fixtures/country-candidates/AAA/partition-policy.json', {
      schemaVersion: 'country-source-partition-policy-v1', countryId: 'AAA', allowSourceFreeResiduals: allowed,
    });
    const profile = f.f.adapter.descriptor.profiles[0];
    profile.sourcePartitionPolicy = policy; profile.inputPins.push(policy);
    f.f.request.inputs.push(policy); f.candidate.inputPins.push(policy);
    const result = await f.verify(f.save());
    expect(result.status).toBe(allowed ? 'passed' : 'failed');
    if (!allowed) expect(result.checks['source-and-state'].diagnostics).toContain('SOURCE_FREE_NOT_AUTHORIZED');
  });
  it.each(['candidate', 'multiPredecessor'] as const)('accepts %s after recalculation, retaining null parent/source-free and pending global checks', async variant => {
    const f = await fixture(variant), result = await f.verify(f.save());
    expect(result.checks).toEqual(Object.fromEntries(Object.keys(result.checks).map(k => [k, {status: 'passed', diagnostics: []}])));
    expect(result.status).toBe('passed');
    expect(result.codePins.some(p => p.path === 'scripts/prompt14-catalog-topology.mjs')).toBe(true);
  });
  it.each(['spatiallyUnrelated', 'lineContactOnly'] as const)('rejects structurally plausible %s predecessor', async variant => {
    const f = await fixture(variant), result = await f.verify(f.save());
    expect(result.checks['seed-closure'].status).toBe('passed');
    expect(result.checks['predecessor-intersections'].diagnostics).toContain('PREDECESSOR_AREA_MISMATCH');
    expect(result.status).toBe('failed');
  });
  it('rejects an omitted positive-area predecessor even when declared seed closure is consistent', async () => {
    const f = await fixture('multiPredecessor');
    const cell = f.candidate.cells.find(c => c.predecessors.length === 2)!;
    cell.predecessors.pop(); cell.previousParentIds = [f.snapshot.target.cells[0].previousParentId]; cell.seedParentIds = [f.f.ids.seed1];
    const result = await f.verify(f.save());
    expect(result.checks['predecessor-intersections'].status).toBe('failed');
  });
  it.each(['identity', 'seed', 'state', 'source', 'adjacency', 'edge', 'length', 'accounting', 'policy', 'ledger'] as const)('rejects forged %s', async attack => {
    const f = await fixture();
    if (attack === 'identity') {
      const old = f.candidate.cells[0].localId, id = `AAA:cell:${fixtureHash('forged-id')}` as typeof old;
      f.candidate.cells[0].localId = id;
      f.candidate.localTopology = JSON.parse(JSON.stringify(f.candidate.localTopology).split(old).join(id));
    }
    if (attack === 'seed') f.candidate.cells[2].seedParentIds.pop();
    if (attack === 'state') Object.assign(f.candidate.cells[0], {stateId: 'fake-state'});
    if (attack === 'source') {
      f.candidate.cells[0].sourceComponents[0].componentHash = fixtureHash('invented');
      f.candidate.cells[0].localId = createCandidateLocalId('AAA', f.candidate.cells[0].sourceComponents, f.candidate.cells[0].geometry);
      // Keep topology references consistent so the source check is reached.
      const old = f.f.candidate.cells[0].localId, id = f.candidate.cells[0].localId;
      f.candidate.localTopology = JSON.parse(JSON.stringify(f.candidate.localTopology).split(old).join(id));
    }
    if (attack === 'adjacency') f.candidate.localTopology.adjacency.forEach(a => {a.neighborLocalIds = [];});
    if (attack === 'edge') f.candidate.localTopology.edges.pop();
    if (attack === 'length') f.candidate.localTopology.edges[0].lengthKm *= 2;
    if (attack === 'accounting') f.candidate.areaAccounting.unionArea += 1;
    if (attack === 'policy') f.candidate.areaAccounting.policy.absoluteAreaTolerance = 100;
    if (attack === 'ledger') f.candidate.areaAccounting.ledger[0].area = 2;
    const result = await f.verify(f.save());
    const check = {identity: 'identity', seed: 'seed-closure', state: 'source-and-state', source: 'source-and-state',
      adjacency: 'local-topology', edge: 'local-topology', length: 'local-topology', accounting: 'area-accounting', policy: 'area-accounting', ledger: 'area-accounting'} as const;
    expect(result.checks.pins.status).toBe('passed');
    expect(result.checks[check[attack]].status).toBe('failed');
    expect(result.status).toBe('failed');
  });
  it.each(['pin', 'missing', 'wrong-country', 'adapter', 'stale', 'during', 'non-target', 'fine', 'boundary'] as const)('rejects %s input', async attack => {
    const f = await fixture(), input = f.save();
    if (attack === 'pin') fs.appendFileSync(path.join(f.root, input.candidate.path), ' ');
    if (attack === 'missing') fs.unlinkSync(path.join(f.root, f.candidate.inputPins[0].path));
    if (attack === 'wrong-country') input.countryId = 'BBB' as typeof input.countryId;
    if (attack === 'adapter') f.unregister();
    if (attack === 'stale') write(f.root, f.snapshot.base.catalogPointer.path, {changed: true});
    if (attack === 'during') f.changeDuringRead(2);
    if (attack === 'non-target') {
      const w = json(f.root, f.snapshot.base.canonicalBundle.path); w.features.find((v: {countryId: string}) => v.countryId === 'BBB').geometry = rectangle(2, 0, 2, 2);
      write(f.root, f.snapshot.base.canonicalBundle.path, w);
    }
    if (attack === 'fine') {const inc = json(f.root, input.incremental.path); inc.fineCountryInputs.pop(); input.incremental = write(f.root, input.incremental.path, inc);}
    if (attack === 'boundary') {write(f.root, f.edges.path, []); const inc = json(f.root, input.incremental.path); inc.boundaryImpact.oldTargetTouchingEdges = filePin(f.root, f.edges.path); input.incremental = write(f.root, input.incremental.path, inc);}
    if (attack === 'wrong-country') {await expect(f.verify(input)).rejects.toThrow('WRONG_COUNTRY_RUN_OUTPUT_PATH'); return;}
    const result = await f.verify(input);
    expect(result.status).toBe('failed');
    expect(Object.values(result.checks).some(c => c.status !== 'passed')).toBe(true);
  });
  it('rejects invalid winding, self intersection, gaps, overlap and extra land', async () => {
    for (const geometry of [rectangle(0, 0, 0.9, 1), rectangle(0, 0, 1.1, 1), rectangle(-0.1, 0, 1.1, 1),
      {type: 'Polygon' as const, coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]] as [number, number][]]},
      {...rectangle(0, 0, 1, 1), coordinates: [rectangle(0, 0, 1, 1).coordinates[0].reverse()]}]) {
      const f = await fixture(), old = f.candidate.cells[0].localId;
      f.candidate.cells[0].geometry = geometry;
      const id = createCandidateLocalId('AAA', f.candidate.cells[0].sourceComponents, geometry); f.candidate.cells[0].localId = id;
      f.candidate.localTopology = JSON.parse(JSON.stringify(f.candidate.localTopology).split(old).join(id));
      expect((await f.verify(f.save())).status).toBe('failed');
    }
  });
  it('rejects missing or unparseable pinned snapshot without issuing an identity-bearing success report', async () => {
    const f = await fixture(), input = f.save();
    fs.unlinkSync(path.join(f.root, input.snapshot.path));
    await expect(f.verify(input)).rejects.toThrow();
  });
  it('checks real paths and refuses a junction escaping the input root', async () => {
    const f = await fixture(), outside = fs.mkdtempSync(path.join(fixtureParent, 'outside-'));
    write(outside, 'secret.json', {fictional: true});
    fs.symlinkSync(outside, path.join(f.root, 'escape'), 'junction');
    const p = pinCandidateBytes('escape/secret.json', fs.readFileSync(path.join(outside, 'secret.json')));
    expect(() => new CandidateArtifactReader(f.root).read(p)).toThrow('UNSAFE_PATH');
  });
});

async function completedFixture() {
  const f = await fixture(), input = f.save(), report = await f.verify(input);
  expect(report.status).toBe('passed');
  const verification = write(f.root, `${f.prefix}verification.json`, report);
  // Minimal real Prompt21 indexed active envelope. These are tiny fictional inputs only.
  const catalogRoot = 'data/catalogs/synthetic-handoff-v1', catalogRef = f.snapshot.base.catalogRef, metadataRef = f.snapshot.base.metadataRef;
  write(f.root, `${catalogRoot}/catalog.json`, {catalogRef, countryOrder: ['AAA', 'BBB']});
  const {manifestPath, ...ref} = catalogRef; void manifestPath;
  write(f.root, `${catalogRoot}/manifest.json`, {ref: {...ref, catalogOrderRoot: fixtureHash('order')}});
  write(f.root, `${catalogRoot}/artifact-index.json`, {schemaVersion: 'operational-world-delivery-v2', artifacts: ['catalog.json', 'manifest.json'].map(file => ({...filePin(f.root, `${catalogRoot}/${file}`), path: file}))});
  write(f.root, 'data/runtime/operational-catalog/current.json', {catalogVersion: catalogRef.catalogVersion, root: catalogRoot, index: filePin(f.root, `${catalogRoot}/artifact-index.json`)});
  write(f.root, 'data/geography/metadata.json', {fictional: true}); write(f.root, 'data/geography/admission.json', {fictional: true});
  write(f.root, 'data/geography/manifest.json', {schemaVersion: 'state-province-manifest-v1', purpose: 'production', catalogRef, metadataRef,
    metadata: filePin(f.root, 'data/geography/metadata.json'), admission: filePin(f.root, 'data/geography/admission.json')});
  write(f.root, 'data/runtime/geography/current.json', {schemaVersion: 'geography-registry-v1', catalogRef, metadataRef, manifest: filePin(f.root, 'data/geography/manifest.json')});
  for (const file of ['docs/geography/country-metadata-handoff-v1.md', 'docs/development/workspace-ownership-v1.md',
    'docs/development/workspace-layout-v1.md', 'docs/development/country-workspace-handoff-v1.md']) write(f.root, file, fs.readFileSync(path.join(repository, file)));
  // Prompt21 dynamically walks these two shared TS entry points too.
  const copied = new Set<string>();
  const copy = (file: string) => {
    if (copied.has(file)) return; copied.add(file);
    if (!file.startsWith('data/') || !fs.existsSync(path.join(f.root, file))) write(f.root, file, fs.readFileSync(path.join(repository, file)));
    const text = fs.readFileSync(path.join(repository, file), 'utf8');
    for (const match of text.matchAll(/(?:from\s*|import\s*)['"]([^'"]+)['"]/g)) {
      if (!match[1].startsWith('.')) continue;
      const resolved = path.resolve(repository, path.dirname(file), match[1]);
      const found = [resolved, `${resolved}.ts`, `${resolved}.json`].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
      if (found) copy(path.relative(repository, found).split(path.sep).join('/'));
    }
  };
  copy('src/lib/geography/country-metadata-input.ts'); copy('src/lib/geography/state-province-io.ts');
  write(f.root, '.gitattributes', Buffer.from('* -text\n'));
  git(f.root, 'init', '-q'); git(f.root, 'config', 'user.name', 'Synthetic Fixture'); git(f.root, 'config', 'user.email', 'fixture@invalid');
  git(f.root, 'add', '.'); git(f.root, '-c', 'core.hooksPath=NUL', 'commit', '-qm', 'Synthetic geometry handoff authority');
  const head = git(f.root, 'rev-parse', 'HEAD'), required = mergeCandidatePins(report.inputPins, report.codePins);
  const baseline = captureBaseline(f.root, required.map(p => p.path));
  const envelope = {schemaVersion: 'country-workspace-handoff-v1', contracts: baseline.contracts, stage: 'source-preparation', countryId: 'AAA',
    baseCommit: head, catalogRef, metadataRef, dependencies: baseline.dependencies, inputs: f.candidate.inputPins,
    outputs: [input.snapshot, input.candidate, input.incremental, verification], producer: {command: 'synthetic-source-fixture', codeCommit: head},
    source: {status: 'researched', publisher: 'Fictional publisher', directReference: 'https://example.invalid/AAA', asOf: '2020-01-01', license: 'Synthetic only',
      sourceLock: f.f.request.sourceLock, hierarchyEvidence: [f.f.request.hierarchy]},
    ownership: {ownedPaths: [f.prefix.slice(0, -1)], sharedChanges: [], nonTargetImpact: 'Pinned BBB preserved.'},
    quality: {names: 'partial', parents: 'partial', coverage: 'partial', limitations: ['Fictional fixtures only.']},
    verification: [{check: 'country-geometry-candidate', command: 'independent-file-verifier', cwd: '.', codeCommit: head, status: 'passed', exitCode: 0,
      dependencies: baseline.dependencies, artifacts: [verification], reason: null}], revalidation: {nextChecks: [...REQUIRED_GLOBAL_CHECKS]}, impactReview: null};
  const workspace = write(f.root, `${f.prefix}workspace-handoff.json`, envelope);
  const completion = completionManifestSchema.parse({schemaVersion: 'country-candidate-completion-v1', status: 'candidate-complete', countryId: 'AAA', runId: input.runId,
    base: report.base, adapter: f.candidate.adapter, snapshot: input.snapshot, candidate: input.candidate, incremental: input.incremental, verification,
    artifacts: [input.snapshot, input.candidate, input.incremental, verification, f.edges, workspace], inputPins: report.inputPins, codePins: report.codePins,
    integrationStatus: 'integration-pending', requiredGlobalChecks: REQUIRED_GLOBAL_CHECKS, globalOrdinalsAssigned: false, runtimePublication: false});
  const completionPin = write(f.root, `${f.prefix}completion.json`, completion);
  return {...f, input, report, completion, completionPin, envelope, workspace,
    accept: createGeometryCandidateHandoff(f.verify)};
}

describe('Prompt21 geometry handoff sub-contract', () => {
  it('reuses actual capture/check and independently replays a complete report', async () => {
    const f = await completedFixture();
    const result = await f.accept({workspaceRoot: f.root, completion: f.completionPin, expectedCountryId: f.input.countryId});
    expect(result.stage).toBe('accepted-geometry-candidate'); expect(result.integrationStatus).toBe('integration-pending');
  });
  it.each(['country', 'missing-marker', 'forged-report', 'not-run', 'missing-envelope', 'promotion', 'code-pin', 'code-commit', 'stale'] as const)('rejects %s handoff', async attack => {
    const f = await completedFixture(); let expectedCountryId = f.input.countryId;
    if (attack === 'country') expectedCountryId = 'BBB' as typeof expectedCountryId;
    if (attack === 'missing-marker') fs.unlinkSync(path.join(f.root, f.completionPin.path));
    if (attack === 'forged-report' || attack === 'not-run') {
      if (attack === 'forged-report') f.report.checks.geometry.diagnostics = ['Forged successful evidence'];
      else {f.report.status = 'failed'; f.report.checks.geometry.status = 'not-run';}
      f.completion.verification = write(f.root, f.completion.verification.path, f.report);
      f.completion.artifacts = f.completion.artifacts.map(p => p.path === f.completion.verification.path ? f.completion.verification : p);
    }
    if (attack === 'missing-envelope') f.completion.artifacts = f.completion.artifacts.filter(p => p.path !== f.workspace.path);
    if (attack === 'promotion') Object.assign(f.completion, {runtimePublication: true, integrationStatus: 'complete'});
    if (attack === 'code-pin') f.completion.codePins.pop();
    if (attack === 'code-commit') {
      const file = 'scripts/country-candidates/verify.ts', original = fs.readFileSync(path.join(f.root, file));
      write(f.root, file, Buffer.concat([original, Buffer.from('\n// different implementation\n')]));
      git(f.root, 'add', file); git(f.root, '-c', 'core.hooksPath=NUL', 'commit', '-qm', 'Different synthetic verifier');
      f.envelope.verification[0].codeCommit = git(f.root, 'rev-parse', 'HEAD');
      write(f.root, file, original);
      const workspace = write(f.root, f.workspace.path, f.envelope);
      f.completion.artifacts = f.completion.artifacts.map(p => p.path === workspace.path ? workspace : p);
    }
    if (attack === 'stale') write(f.root, f.snapshot.base.geographyPointer.path, {changed: true});
    const completionPin = attack === 'missing-marker' ? f.completionPin : write(f.root, f.completionPin.path, f.completion);
    const accepted = f.accept({workspaceRoot: f.root, completion: completionPin, expectedCountryId});
    if (attack === 'code-commit') await expect(accepted).rejects.toThrow('HANDOFF_EXECUTED_CODE_DIFFERS_FROM_COMMIT');
    else await expect(accepted).rejects.toThrow();
  });
});
