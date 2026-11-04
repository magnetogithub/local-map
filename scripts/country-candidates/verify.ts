import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import ts from 'typescript';
import polygonClipping from 'polygon-clipping';
import {
  adapterDescriptorSchema, baselineSnapshotSchema, candidateAgainstSnapshotSchema, candidateEnvelopeSchema,
  candidateRequestSchema, candidateRunIdSchema, candidateVerificationSchema, createCandidateLocalId, incrementalAgainstSnapshotSchema,
  incrementalCandidateSchema, interpretedCountrySourceSchema, sourcePartitionPolicySchema, REQUIRED_CANDIDATE_CHECKS,
  type CandidateBaselineSnapshot, type CandidateRequest, type CandidateVerification, type CountryGeometryCandidate,
} from './contracts';
import type {CountryGeometryAdapter, ReadCandidateBaseline, VerifyCandidateArtifacts} from './interfaces';
import {geographyArtifactSchema, type GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';
import {geometryMetadata, normalizeGeometry, polygons} from '../prompt14-catalog-core.mjs';
import {buildCatalogTopology, territoryIdForAtom} from '../prompt14-catalog-topology.mjs';
import {CANONICAL_P0_VALIDATOR_POLICY as P0, validatePartitionCoverage, validatePolygonFeatureCollection} from '../prompt14-source-gate.mjs';

export const equalCandidateValue = (a: unknown, b: unknown) => canonicalStringify(a) === canonicalStringify(b);
export function requireCandidate(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
export const pinCandidateBytes = (relative: string, bytes: Uint8Array): GeographyArtifact => geographyArtifactSchema.parse({
  path: relative, sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length,
});

/** Read-only, realpath checked, repeatable reads. No LFS pointer or symlink escape is an input. */
export class CandidateArtifactReader {
  readonly pins = new Map<string, GeographyArtifact>();
  readonly root: string;
  constructor(root: string) {this.root = fs.realpathSync(root);}
  read(pin: GeographyArtifact): Buffer {
    geographyArtifactSchema.parse(pin);
    const file = fs.realpathSync(path.resolve(this.root, pin.path));
    const relative = path.relative(this.root, file);
    requireCandidate(relative && !relative.startsWith('..') && !path.isAbsolute(relative) && fs.statSync(file).isFile(), `UNSAFE_PATH:${pin.path}`);
    const bytes = fs.readFileSync(file);
    requireCandidate(!bytes.subarray(0, 80).toString().startsWith('version https://git-lfs.github.com/spec/v1'), `INPUT_MISSING:LFS:${pin.path}`);
    requireCandidate(equalCandidateValue(pin, pinCandidateBytes(pin.path, bytes)), `PIN_MISMATCH:${pin.path}`);
    const previous = this.pins.get(pin.path);
    requireCandidate(!previous || equalCandidateValue(previous, pin), `CONFLICTING_PIN:${pin.path}`);
    this.pins.set(pin.path, pin);
    return bytes;
  }
  json(pin: GeographyArtifact): unknown {
    const bytes = this.read(pin);
    return JSON.parse((pin.path.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8').replace(/^\uFEFF/u, ''));
  }
  assertUnchanged() {for (const pin of this.pins.values()) this.read(pin);}
}

export function mergeCandidatePins(...groups: readonly GeographyArtifact[][]): GeographyArtifact[] {
  const pins = new Map<string, GeographyArtifact>();
  for (const pin of groups.flat()) {
    const previous = pins.get(pin.path);
    requireCandidate(!previous || equalCandidateValue(previous, pin), `CONFLICTING_PIN:${pin.path}`);
    pins.set(pin.path, pin);
  }
  return [...pins.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
export function baselineCandidatePins(snapshot: CandidateBaselineSnapshot): GeographyArtifact[] {
  const {contentRoot, catalogRef, metadataRef, schemaVersion, inputPins, codePins, ...artifacts} = snapshot.base;
  void contentRoot; void catalogRef; void metadataRef; void schemaVersion;
  return mergeCandidatePins(Object.values(artifacts), inputPins, codePins,
    snapshot.fineCountryInputs.flatMap(p => [p.sourceLock, p.hierarchy]));
}

/** Capture the actual C implementation's transitive local imports, including JS geometry kernels. */
export function candidateExecutionCodePins(root: string, entries: readonly string[]): GeographyArtifact[] {
  const found = new Set<string>(), pending = [...entries];
  while (pending.length) {
    const relative = pending.pop()!;
    // Runtime JSON imported by legacy helpers is an active input, never executable code.
    if (found.has(relative) || relative.startsWith('data/')) continue;
    found.add(relative);
    const file = path.join(root, relative), source = fs.readFileSync(file, 'utf8');
    for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
      if (!imported.fileName.startsWith('.')) continue;
      const resolved = ts.resolveModuleName(imported.fileName, file, {
        moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true, resolveJsonModule: true,
      }, ts.sys).resolvedModule;
      requireCandidate(resolved, `VERIFIER_DEPENDENCY:${relative}:${imported.fileName}`);
      pending.push(path.relative(root, resolved.resolvedFileName).split(path.sep).join('/'));
    }
  }
  // Lockfile and local transitive code are byte pinned; installed direct versions are checked below.
  for (const file of ['package.json', 'package-lock.json']) found.add(file);
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  for (const name of ['polygon-clipping', 'jsts', 'zod', 'typescript', 'geojson-vt', '@maplibre/vt-pbf']) {
    const relative = `node_modules/${name}`;
    const installed = JSON.parse(fs.readFileSync(path.join(root, relative, 'package.json'), 'utf8'));
    requireCandidate(installed.version === lock.packages[relative]?.version, `INSTALLED_DEPENDENCY_VERSION:${name}`);
  }
  return [...found].sort().map(file => pinCandidateBytes(file, fs.readFileSync(path.join(root, file))));
}
export function candidateVerifierCodePins(root: string): GeographyArtifact[] {
  return candidateExecutionCodePins(root, ['scripts/country-candidates/verify.ts', 'scripts/country-candidates/handoff.ts']);
}

type ResolvedVerificationSource = Readonly<{adapter: CountryGeometryAdapter; request: CandidateRequest}>;
/** Trusted composition ports, implemented by A/B. Never populated from submitted JSON. */
export type CandidateVerifierServices = Readonly<{
  readBaseline: ReadCandidateBaseline;
  resolveSource(candidate: CountryGeometryCandidate): Promise<ResolvedVerificationSource>;
  // The integrator pins the implementation of the two ports, not candidate-supplied callback code.
  dependencyPins: readonly GeographyArtifact[];
  executionRoot: string;
}>;

type Geometry = CountryGeometryCandidate['cells'][number]['geometry'];
const mp = (g: Geometry) => polygons(g) as polygonClipping.MultiPolygon;
const area = (coordinates: polygonClipping.MultiPolygon) => coordinates.length
  ? geometryMetadata({type: 'MultiPolygon', coordinates}).area as number : 0;
const geometryArea = (g: Geometry): number => geometryMetadata(g).area;
const intersectionArea = (a: Geometry, b: Geometry) => area(polygonClipping.intersection(mp(a), mp(b)));
const tolerance = (scale: number) => Math.max(P0.coverageAbsoluteTolerance, Math.abs(scale) * P0.coverageRelativeTolerance);
const near = (actual: number, expected: number) => Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance(expected);
const setEqual = (a: readonly string[], b: readonly string[]) => equalCandidateValue([...a].sort(), [...b].sort());
const collection = (geometries: Geometry[]) => ({type: 'FeatureCollection', features: geometries.map(geometry => ({type: 'Feature', properties: {}, geometry}))});

export function computeCandidateLocalTopology(candidate: CountryGeometryCandidate, snapshot: CandidateBaselineSnapshot) {
  const atoms = candidate.cells.map(cell => ({geometry: normalizeGeometry(cell.geometry), canonicalAtomKey: cell.localId,
    identity: {sourceCountryId: candidate.countryId}}));
  const topology = buildCatalogTopology(atoms, {type: 'FeatureCollection', features: [{type: 'Feature',
    properties: {countryId: candidate.countryId}, geometry: snapshot.target.envelope}]});
  const ids = new Map(atoms.map((atom, i) => [territoryIdForAtom(atom.canonicalAtomKey), candidate.cells[i].localId]));
  return {edges: topology.edges.map((edge: {leftTerritoryId: string; rightTerritoryId: string | null; geometry: {coordinates: number[][]}}) => ({
    leftLocalId: ids.get(edge.leftTerritoryId)!, rightLocalId: edge.rightTerritoryId ? ids.get(edge.rightTerritoryId)! : null,
    geometry: {type: 'MultiLineString' as const, coordinates: [edge.geometry.coordinates as [number, number][]]},
  })), adjacency: Object.entries(topology.adjacency).map(([id, neighbors]) => ({localId: ids.get(id)!,
    neighborLocalIds: (neighbors as string[]).map(n => ids.get(n)!)}))};
}
export function candidateLineLengthKm(lines: [number, number][][]): number {
  return lines.reduce((total, line) => total + line.slice(1).reduce((sum, b, i) => {
    const a = line[i], radians = Math.PI / 180, dLat = (b[1] - a[1]) * radians, dLon = (b[0] - a[0]) * radians;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin(dLon / 2) ** 2;
    return sum + 6371.0088 * 2 * Math.atan2(Math.sqrt(Math.min(1, h)), Math.sqrt(Math.max(0, 1 - h)));
  }, 0), 0);
}
const segmentKey = (a: number[], b: number[]) => [a.join(','), b.join(',')].sort().join(';');
function edgeSegments(edges: ReturnType<typeof computeCandidateLocalTopology>['edges']) {
  const result = new Map<string, number>();
  for (const edge of edges) for (const line of edge.geometry.coordinates) for (let i = 1; i < line.length; i++) {
    requireCandidate(!equalCandidateValue(line[i - 1], line[i]), 'DEGENERATE_LOCAL_EDGE');
    const key = `${[edge.leftLocalId, edge.rightLocalId ?? ''].sort().join('|')}:${segmentKey(line[i - 1], line[i])}`;
    result.set(key, (result.get(key) ?? 0) + 1);
  }
  return [...result].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

/** No producer is called. A/B ports reread authoritative inputs; C recalculates every candidate claim. */
export function createCandidateArtifactVerifier(services: CandidateVerifierServices): VerifyCandidateArtifacts {
  const ownCodePins = candidateVerifierCodePins(services.executionRoot);
  requireCandidate(services.dependencyPins.length > 0, 'VERIFIER_PORT_CODE_PINS_REQUIRED');
  return async input => {
    candidateRunIdSchema.parse(input.runId);
    const outputDirectory = path.posix.dirname(input.candidate.path);
    const completedDirectory = `data/derived/country-prep/${input.countryId}/${input.runId}/candidate`;
    const stagingPrefix = `.tmp/country-prep/${input.countryId}/${input.runId}/`;
    requireCandidate(outputDirectory === completedDirectory || outputDirectory.startsWith(stagingPrefix)
      && /^[a-z0-9][a-z0-9-]{0,63}\/staging$/.test(outputDirectory.slice(stagingPrefix.length)), 'WRONG_COUNTRY_RUN_OUTPUT_PATH');
    requireCandidate(input.snapshot.path === `${outputDirectory}/snapshot.json` && input.candidate.path === `${outputDirectory}/candidate.json`
      && input.incremental.path === `${outputDirectory}/incremental.json`, 'WRONG_ARTIFACT_ROLE_PATH');
    const reader = new CandidateArtifactReader(input.workspaceRoot);
    // Without a parseable pinned base there is no honest verification report identity: throw a failure.
    const snapshot = baselineSnapshotSchema.parse(reader.json(input.snapshot));
    const checks = Object.fromEntries(REQUIRED_CANDIDATE_CHECKS.map(key => [key, {status: 'not-run', diagnostics: []}])) as unknown as CandidateVerification['checks'];
    const run = async (key: keyof typeof checks, action: () => unknown) => {
      try {await action(); checks[key] = {status: 'passed', diagnostics: []};}
      catch (error) {checks[key] = {status: 'failed', diagnostics: [String(error instanceof Error ? error.message : error).replace(/[\u0000-\u001f]/gu, ' ').slice(0, 512) || 'Verification failed']};}
    };
    let candidate: CountryGeometryCandidate | undefined;
    let incremental: ReturnType<typeof incrementalCandidateSchema.parse> | undefined;
    let current: CandidateBaselineSnapshot | undefined;
    let resolved: ResolvedVerificationSource | undefined;
    let interpreted: ReturnType<typeof interpretedCountrySourceSchema.parse> | undefined;
    let codePins = mergeCandidatePins(snapshot.base.codePins, ownCodePins, [...services.dependencyPins]);
    let inputPins = mergeCandidatePins(baselineCandidatePins(snapshot).filter(p => !snapshot.base.codePins.some(c => c.path === p.path)));
    await run('pins', () => {
      candidate = candidateEnvelopeSchema.parse(reader.json(input.candidate));
      incremental = incrementalCandidateSchema.parse(reader.json(input.incremental));
      requireCandidate(input.countryId === snapshot.target.countryId && candidate.countryId === input.countryId && incremental.countryId === input.countryId, 'WRONG_COUNTRY');
      requireCandidate(equalCandidateValue(incremental.snapshot, input.snapshot) && equalCandidateValue(incremental.candidate, input.candidate), 'ARTIFACT_ROLE_MISMATCH');
      codePins = mergeCandidatePins(codePins, candidate.codePins);
      inputPins = mergeCandidatePins(inputPins, candidate.inputPins);
      for (const p of [...baselineCandidatePins(snapshot), ...inputPins, ...codePins]) reader.read(p);
    });
    await run('base-current', async () => {
      current = baselineSnapshotSchema.parse(await services.readBaseline({workspaceRoot: input.workspaceRoot, countryId: input.countryId}));
      requireCandidate(equalCandidateValue(current, snapshot), 'STALE_BASELINE_OR_FORGED_SNAPSHOT');
    });
    if (candidate && incremental) {
      const c = candidate, inc = incremental;
      await run('adapter-country-profile', async () => {
        resolved = await services.resolveSource(c);
        const descriptor = adapterDescriptorSchema.parse(resolved.adapter.descriptor), request = candidateRequestSchema.parse(resolved.request);
        const profile = descriptor.profiles.find(p => p.profileId === c.adapter.profileId && p.version === c.adapter.profileVersion);
        requireCandidate(descriptor.countryId === c.countryId && descriptor.adapterId === c.adapter.adapterId && descriptor.version === c.adapter.adapterVersion
          && equalCandidateValue(request.adapter, c.adapter) && request.countryId === c.countryId && request.runId === input.runId && request.mode === c.mode, 'UNREGISTERED_OR_WRONG_ADAPTER');
        requireCandidate(profile && profile.supportedModes.includes(c.mode) && profile.scenarioDates.includes(request.scenarioDate), 'UNSUPPORTED_PROFILE_MODE_DATE');
        requireCandidate(profile.sourceLocks.some(p => equalCandidateValue(p, request.sourceLock)) && profile.hierarchies.some(p => equalCandidateValue(p, request.hierarchy)), 'WRONG_SOURCE_LOCK_HIERARCHY');
        requireCandidate(profile.inputPins.every(p => c.inputPins.some(i => equalCandidateValue(i, p)))
          && request.inputs.every(p => c.inputPins.some(i => equalCandidateValue(i, p)))
          && [request.sourceLock, request.hierarchy].every(p => c.inputPins.some(i => equalCandidateValue(i, p)))
          && profile.codePins.every(p => c.codePins.some(i => equalCandidateValue(i, p))), 'MISSING_PROFILE_INPUT_CODE_PIN');
        for (const p of [...profile.inputPins, ...profile.codePins, request.sourceLock, request.hierarchy]) reader.read(p);
      });
      await run('identity', () => {
        requireCandidate(new Set(c.cells.map(cell => cell.localId)).size === c.cells.length, 'DUPLICATE_LOCAL_ID');
        for (const cell of c.cells) requireCandidate(cell.localId === createCandidateLocalId(c.countryId, cell.sourceComponents, cell.geometry), 'LOCAL_ID_MISMATCH');
      });
      await run('source-and-state', async () => {
        requireCandidate(resolved && checks['adapter-country-profile'].status === 'passed', 'SOURCE_PROFILE_NOT_VERIFIED');
        const bytes = new Map(c.inputPins.map(pin => [pin.path, {pin, bytes: reader.read(pin)}]));
        const sourceSnapshot = structuredClone(snapshot), sourceRequest = structuredClone(resolved.request);
        interpreted = interpretedCountrySourceSchema.parse(await resolved.adapter.interpret({request: sourceRequest, snapshot: sourceSnapshot, inputs: bytes}));
        requireCandidate(equalCandidateValue(sourceSnapshot, snapshot) && equalCandidateValue(sourceRequest, resolved.request), 'INTERPRETER_MUTATED_CONTEXT');
        for (const p of c.inputPins) {
          const supplied = bytes.get(p.path);
          requireCandidate(supplied && equalCandidateValue(supplied.pin, p) && equalCandidateValue(pinCandidateBytes(p.path, supplied.bytes), p), 'INTERPRETER_MUTATED_PINNED_BYTES');
        }
        requireCandidate(interpreted.countryId === c.countryId, 'WRONG_SOURCE_COUNTRY');
        const source = interpreted.features, profile = resolved.adapter.descriptor.profiles.find(p => p.profileId === c.adapter.profileId)!;
        if (profile.sourcePartitionPolicy) {
          requireCandidate(profile.inputPins.some(p => equalCandidateValue(p, profile.sourcePartitionPolicy)), 'UNDECLARED_SOURCE_PARTITION_POLICY');
          const policy = sourcePartitionPolicySchema.parse(reader.json(profile.sourcePartitionPolicy));
          requireCandidate(policy.countryId === c.countryId, 'SOURCE_PARTITION_POLICY_COUNTRY');
          requireCandidate(policy.allowSourceFreeResiduals || !c.cells.some(cell => cell.geometryStatus === 'source-free'), 'SOURCE_FREE_NOT_AUTHORIZED');
        }
        const originalFeatureCount = new Set(source.map(f => canonicalStringify([f.source.sourceId, f.source.sourceFeatureId]))).size;
        requireCandidate(profile.expectedFeatureCount === null || originalFeatureCount === profile.expectedFeatureCount, 'SOURCE_FEATURE_COUNT');
        requireCandidate(new Set(source.map(f => canonicalStringify({source: f.source, componentHash: f.componentHash}))).size === source.length, 'DUPLICATE_SOURCE_COMPONENT');
        for (const f of source) {
          requireCandidate(profile.sourceIds.includes(f.source.sourceId) && c.inputPins.some(p => equalCandidateValue(p, f.source.artifact)), 'UNPINNED_OR_WRONG_SOURCE');
          reader.read(f.source.artifact);
        }
        for (const cell of c.cells) {
          const matches = source.filter(f => cell.sourceComponents.some(s => equalCandidateValue(s, {source: f.source, componentHash: f.componentHash})));
          requireCandidate(matches.length === cell.sourceComponents.length && setEqual(cell.sources.map(canonicalStringify), matches.map(f => canonicalStringify(f.source))), 'SOURCE_COMPONENT_IDENTITY');
          const spatial = source.filter(f => intersectionArea(cell.geometry, f.geometry) > 0);
          requireCandidate(setEqual(matches.map(f => canonicalStringify({source: f.source, componentHash: f.componentHash})), spatial.map(f => canonicalStringify({source: f.source, componentHash: f.componentHash}))), 'SOURCE_AREA_MEMBERSHIP');
          const stateIds = [...new Set(matches.map(f => f.parent.stateId))];
          const expectedState = stateIds.length === 1 ? stateIds[0] : null;
          requireCandidate(cell.stateId === expectedState && cell.parentStatus === (expectedState ? 'verified' : 'unassigned'), 'SOURCE_STATE_PARENT');
          requireCandidate(matches.every(f => f.parent.evidence.every(e => cell.parentEvidence.some(actual => equalCandidateValue(actual, e)))), 'SOURCE_PARENT_EVIDENCE');
          if (matches.length === 1) requireCandidate(equalCandidateValue(cell.names, matches[0].names), 'SOURCE_NAME_EVIDENCE');
          if (!matches.length) requireCandidate(cell.geometryStatus === 'source-free' && cell.precision === 'residual' && cell.residualReason, 'UNACCOUNTED_SOURCE_FREE');
          if (cell.geometryStatus === 'source-exact') requireCandidate(matches.length === 1 && equalCandidateValue(normalizeGeometry(cell.geometry), normalizeGeometry(matches[0].geometry)), 'FALSE_SOURCE_EXACT');
        }
        // Evidence pins are read too; an arbitrary locator cannot invent a missing artifact.
        const visit = (value: unknown) => {
          if (!value || typeof value !== 'object') return;
          const parsed = geographyArtifactSchema.safeParse(value);
          if (parsed.success) {reader.read(parsed.data); return;}
          for (const child of Object.values(value)) visit(child);
        };
        visit(c.cells); visit(c.areaAccounting.ledger); visit(interpreted); visit(profile.licenseEvidence);
      });
      await run('predecessor-intersections', () => {
        requireCandidate(equalCandidateValue(c.base, snapshot.base), 'STALE_CANDIDATE_BASE');
        for (const cell of c.cells) {
          const actual = snapshot.target.cells.map(old => ({baselineCellId: old.province.provinceId, intersectionAreaDegrees2: intersectionArea(cell.geometry, old.geometry)}))
            .filter(p => p.intersectionAreaDegrees2 > 0); // Tolerance never deletes a positive predecessor.
          requireCandidate(setEqual(actual.map(p => p.baselineCellId), cell.predecessors.map(p => p.baselineCellId)), 'PREDECESSOR_AREA_MISMATCH');
          for (const p of actual) requireCandidate(near(cell.predecessors.find(d => d.baselineCellId === p.baselineCellId)!.intersectionAreaDegrees2, p.intersectionAreaDegrees2), 'PREDECESSOR_AREA_VALUE');
        }
      });
      await run('seed-closure', () => {candidateAgainstSnapshotSchema.parse({snapshot, candidate: c});});
      await run('geometry', () => {
        requireCandidate(interpreted, 'SOURCE_NOT_VERIFIED');
        const result = validatePolygonFeatureCollection(collection([snapshot.target.envelope, ...snapshot.target.cells.map(p => p.geometry),
          ...c.cells.map(p => p.geometry), ...interpreted.features.map(f => f.geometry)]), 'independent-candidate', P0 as unknown as Parameters<typeof validatePolygonFeatureCollection>[2]);
        requireCandidate(result.pass, `INVALID_GEOMETRY:${result.errors.slice(0, 2).join(';')}`);
      });
      await run('local-topology', () => {
        const expected = computeCandidateLocalTopology(c, snapshot);
        requireCandidate(equalCandidateValue(edgeSegments(c.localTopology.edges), edgeSegments(expected.edges)), 'LOCAL_EDGE_BOUNDARY_OR_OWNERSHIP');
        for (const row of expected.adjacency) requireCandidate(setEqual(row.neighborLocalIds, c.localTopology.adjacency.find(a => a.localId === row.localId)!.neighborLocalIds), 'LOCAL_ADJACENCY_MISMATCH');
        for (const edge of c.localTopology.edges) requireCandidate(near(edge.lengthKm, candidateLineLengthKm(edge.geometry.coordinates)), 'LOCAL_EDGE_LENGTH');
      });
      await run('area-accounting', () => {
        const a = c.areaAccounting, policyPin = pinCandidateBytes('scripts/prompt14-source-gate.mjs', fs.readFileSync(path.join(services.executionRoot, 'scripts/prompt14-source-gate.mjs')));
        requireCandidate(a.policy.policyId === P0.version && equalCandidateValue(a.policy.policyCode, policyPin)
          && a.policy.absoluteAreaTolerance === P0.coverageAbsoluteTolerance && a.policy.relativeAreaTolerance === P0.coverageRelativeTolerance, 'UNTRUSTED_NUMERIC_POLICY');
        reader.read(policyPin);
        const coverage = validatePartitionCoverage(snapshot.target.envelope, c.cells.map(cell => cell.geometry), P0 as unknown as Parameters<typeof validatePartitionCoverage>[2]);
        requireCandidate(coverage.pass, 'CANDIDATE_COVERAGE_GAP_OVERLAP_OUTSIDE');
        const union = polygonClipping.union(mp(c.cells[0].geometry), ...c.cells.slice(1).map(cell => mp(cell.geometry)));
        const envelopeArea = geometryArea(snapshot.target.envelope), unionArea = area(union), sumCellArea = c.cells.reduce((sum, cell) => sum + geometryArea(cell.geometry), 0);
        const actual = {envelopeArea, unionArea, sumCellArea, missingArea: coverage.gapArea!, overlapArea: coverage.overlapArea!, outsideArea: coverage.outOfCountryArea!,
          sourceFreeArea: c.cells.filter(cell => cell.geometryStatus === 'source-free').reduce((sum, cell) => sum + geometryArea(cell.geometry), 0)};
        for (const key of Object.keys(actual) as (keyof typeof actual)[]) requireCandidate(near(a[key], actual[key]), `AREA_ACCOUNTING:${key}`);
        requireCandidate(new Set(a.ledger.map(l => l.localId)).size === a.ledger.length, 'DUPLICATE_AREA_LEDGER');
        for (const entry of a.ledger) {
          const cell = c.cells.find(cell => cell.localId === entry.localId)!;
          requireCandidate(near(entry.area, geometryArea(cell.geometry)) && (!cell.residualReason || entry.reason === cell.residualReason), 'AREA_LEDGER');
        }
      });
      await run('non-target-preservation', () => {
        requireCandidate(current && equalCandidateValue(current.preservation, snapshot.preservation), 'NON_TARGET_BASE_CHANGED');
        incrementalAgainstSnapshotSchema.parse({snapshot: current, incremental: inc});
      });
      await run('fine-country-preservation', () => {
        requireCandidate(current, 'CURRENT_BASE_NOT_VERIFIED');
        const sorted = (values: typeof snapshot.fineCountryInputs) => [...values].sort((a, b) => a.countryId < b.countryId ? -1 : 1);
        requireCandidate(equalCandidateValue(sorted(current.fineCountryInputs), sorted(inc.fineCountryInputs)), 'FINE_COUNTRY_OMITTED_OR_CHANGED');
        for (const profile of inc.fineCountryInputs) {reader.read(profile.sourceLock); reader.read(profile.hierarchy);}
      });
      await run('boundary-impact', () => {
        const world = reader.json(snapshot.base.canonicalBundle) as {edges?: {id: string; leftTerritoryId: string; rightTerritoryId: string | null}[]};
        requireCandidate(Array.isArray(world.edges), 'UNSUPPORTED_CANONICAL_EDGE_INVENTORY');
        const target = new Set(snapshot.target.cells.map(cell => cell.province.provinceId as string));
        const edges = world.edges.filter(e => target.has(e.leftTerritoryId) || e.rightTerritoryId !== null && target.has(e.rightTerritoryId));
        const submitted = reader.json(inc.boundaryImpact.oldTargetTouchingEdges);
        const sort = (values: typeof edges) => [...values].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        requireCandidate(Array.isArray(submitted) && equalCandidateValue(sort(edges), sort(submitted)), 'INCOMPLETE_TARGET_TOUCHING_EDGES');
        const neighbors = [...new Set(edges.flatMap(e => [e.leftTerritoryId, e.rightTerritoryId]).filter((id): id is string => id !== null && !target.has(id)))];
        requireCandidate(setEqual(neighbors, inc.boundaryImpact.neighborCellIds), 'BOUNDARY_NEIGHBOR_SET');
        for (const proposal of inc.boundaryImpact.proposals) reader.read(proposal);
      });
    }
    // A concurrent change during calculation must invalidate a previously passing report.
    await run('base-current', async () => {
      const latest = baselineSnapshotSchema.parse(await services.readBaseline({workspaceRoot: input.workspaceRoot, countryId: input.countryId}));
      requireCandidate(equalCandidateValue(latest, snapshot) && checks['base-current'].status === 'passed', 'STALE_BASELINE');
      reader.assertUnchanged();
    });
    inputPins = mergeCandidatePins(inputPins, [...reader.pins.values()].filter(p => !codePins.some(c => c.path === p.path)
      && !p.path.startsWith(`${outputDirectory}/`)));
    return candidateVerificationSchema.parse({schemaVersion: 'country-candidate-verification-v1',
      status: Object.values(checks).every(c => c.status === 'passed') ? 'passed' : 'failed', countryId: input.countryId, runId: input.runId,
      base: snapshot.base, snapshot: input.snapshot, candidate: input.candidate, incremental: input.incremental, inputPins, codePins, checks});
  };
}
