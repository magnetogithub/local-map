/** Offline target replacement references. Never assembles/publishes a complete world. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {z} from 'zod';
import {
  baselineSnapshotSchema, candidateAgainstSnapshotSchema, candidateEnvelopeSchema, createCandidateLocalId,
  incrementalAgainstSnapshotSchema, incrementalCandidateSchema, REQUIRED_GLOBAL_CHECKS,
  type CandidateBaselineSnapshot, type CountryGeometryCandidate, type IncrementalCountryCandidate,
} from './contracts';
import {
  geographyArtifactSchema, geographyCountryIdSchema, geographySha256Schema, provinceIdSchema,
  type GeographyArtifact,
} from '../../src/lib/geography/state-province-contract';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';
import {readCandidateBaseline, assertCandidateBaselineCurrent, BASELINE_READER_CODE_PATHS, candidateBaselineCodeDependencies} from './baseline';
import {CANDIDATE_ERROR_EXIT_CODES, type AssembleIncrementalCandidate, type CandidateErrorCode} from './interfaces';

const same = (a: unknown, b: unknown) => canonicalStringify(a) === canonicalStringify(b);
const ordered = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byKey = <T>(values: readonly T[], key: (v: T) => string) => [...values].sort((a, b) => ordered(key(a), key(b)));
const text = z.string().min(1).max(512);
export class CandidateIncrementalError extends Error {
  readonly exitCode: number;
  constructor(readonly code: CandidateErrorCode, message: string) {
    super(`${code}:${message}`); this.name = 'CandidateIncrementalError'; this.exitCode = CANDIDATE_ERROR_EXIT_CODES[code];
  }
}
function requireIncremental(ok: unknown, message: string, code: CandidateErrorCode = 'VERIFICATION_FAILED'): asserts ok {
  if (!ok) throw new CandidateIncrementalError(code, message);
}
function parse<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  requireIncremental(result.success, `SCHEMA:${label}:${result.success ? '' : result.error.issues[0]?.message}`);
  return result.data;
}
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const artifactIdentity = (pin: GeographyArtifact) => ({path: pin.path, sha256: pin.sha256, byteLength: pin.byteLength});

/** Every IO is a bounded, pinned read. A caller owns all staging/manifest writes. */
class InputReader {
  readonly root: string;
  readonly pins = new Map<string, GeographyArtifact>();
  constructor(root: string) {this.root = fs.realpathSync(root);}
  read(pin: GeographyArtifact): Buffer {
    parse(geographyArtifactSchema, pin, 'artifact');
    let real: string;
    try {real = fs.realpathSync(path.join(this.root, pin.path));}
    catch {throw new CandidateIncrementalError('INPUT_MISSING', pin.path);}
    const relative = path.relative(this.root, real);
    requireIncremental(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), pin.path, 'UNSAFE_PATH');
    requireIncremental(fs.statSync(real).isFile(), pin.path, 'INPUT_MISSING');
    const bytes = fs.readFileSync(real);
    requireIncremental(!bytes.subarray(0, 100).toString().startsWith('version https://git-lfs.github.com/spec/v1'), `LFS:${pin.path}`, 'INPUT_MISSING');
    const actual = {path: pin.path, sha256: digest(bytes), byteLength: bytes.length};
    requireIncremental(same(actual, pin), pin.path, 'PIN_MISMATCH');
    const prior = this.pins.get(pin.path);
    requireIncremental(!prior || same(prior, pin), `CONFLICTING_PIN:${pin.path}`, 'PIN_MISMATCH');
    this.pins.set(pin.path, artifactIdentity(pin)); return bytes;
  }
  json(pin: GeographyArtifact): unknown {
    const bytes = this.read(pin);
    try {return JSON.parse((pin.path.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8').replace(/^\uFEFF/u, ''));}
    catch {throw new CandidateIncrementalError('VERIFICATION_FAILED', `JSON:${pin.path}`);}
  }
  capture(relative: string) {
    parse(geographyArtifactSchema.shape.path, relative, 'code.path');
    let real: string;
    try {real = fs.realpathSync(path.join(this.root, relative));}
    catch {throw new CandidateIncrementalError('INPUT_MISSING', relative);}
    const difference = path.relative(this.root, real);
    requireIncremental(difference && difference !== '..' && !difference.startsWith(`..${path.sep}`) && !path.isAbsolute(difference), relative, 'UNSAFE_PATH');
    requireIncremental(fs.statSync(real).isFile(), relative, 'INPUT_MISSING');
    const bytes = fs.readFileSync(real);
    const pin = {path: relative, sha256: digest(bytes), byteLength: bytes.length}; this.read(pin); return pin;
  }
  unchanged() {
    try {for (const pin of this.pins.values()) this.read(pin);}
    catch (error) {throw new CandidateIncrementalError('STALE_BASELINE', error instanceof Error ? error.message : 'Consumed input changed');}
  }
}

export const INCREMENTAL_CODE_PATHS = [...BASELINE_READER_CODE_PATHS, 'scripts/country-candidates/incremental.ts'];
const parseReplacement = (snapshot: CandidateBaselineSnapshot, candidate: CountryGeometryCandidate) => {
  parse(candidateAgainstSnapshotSchema, {snapshot, candidate}, 'replacement');
  for (const cell of candidate.cells) {
    requireIncremental(cell.localId === createCandidateLocalId(candidate.countryId, cell.sourceComponents, cell.geometry), 'LOCAL_ID');
    requireIncremental(cell.sources.every(s => candidate.inputPins.some(p => same(p, s.artifact))
      && cell.sourceComponents.some(c => same(c.source, s))), 'UNPINNED_REPLACEMENT_SOURCE');
  }
};

/** 22-02's pure function boundary. Physical/current-base checks are in prepareIncrementalCandidate. */
export const assembleIncrementalCandidate: AssembleIncrementalCandidate = async input => {
  const snapshot = parse(baselineSnapshotSchema, input.snapshot, 'snapshot');
  const candidate = parse(candidateEnvelopeSchema, input.candidate, 'candidate');
  requireIncremental(same(snapshot.base, candidate.base), 'RECONNECT_TO_LATEST_SNAPSHOT', 'STALE_BASELINE');
  parseReplacement(snapshot, candidate);
  const incremental = parse(incrementalCandidateSchema, {
    schemaVersion: 'country-incremental-candidate-v1', countryId: snapshot.target.countryId, base: snapshot.base,
    candidate: input.candidateArtifact, snapshot: input.snapshotArtifact,
    preservation: snapshot.preservation, fineCountryInputs: snapshot.fineCountryInputs,
    boundaryImpact: input.boundaryImpact, requiredGlobalChecks: [...REQUIRED_GLOBAL_CHECKS],
    integrationStatus: 'integration-pending', globalOrdinalsAssigned: false, runtimePublication: false,
  }, 'incremental');
  requireIncremental(input.candidateArtifact.path !== input.snapshotArtifact.path, 'DISTINCT_ARTIFACT_ROLES');
  parse(incrementalAgainstSnapshotSchema, {snapshot, incremental}, 'preservation');
  // Do not share mutable arrays/objects with the producer/caller.
  return structuredClone(incremental);
};

export function summarizeCountryReplacement(snapshot: CandidateBaselineSnapshot, candidate: CountryGeometryCandidate) {
  parseReplacement(snapshot, candidate);
  const counts = (cells: {precision: string; geometryStatus: string; stateId: unknown}[]) => ({
    cells: cells.length, fine: cells.filter(c => c.precision === 'fine').length,
    coarse: cells.filter(c => c.precision === 'coarse').length, residual: cells.filter(c => c.precision === 'residual').length,
    sourceFree: cells.filter(c => c.geometryStatus === 'source-free').length, unassigned: cells.filter(c => c.stateId === null).length,
  });
  return {countryId: candidate.countryId, baseline: counts(snapshot.target.cells.map(c => c.province)), replacement: counts(candidate.cells),
    removedBaselineCellIds: snapshot.target.cells.map(c => c.province.provinceId).sort(ordered),
    replacementLocalIds: candidate.cells.map(c => c.localId).sort(ordered),
    priorFineProfile: snapshot.fineCountryInputs.some(p => p.countryId === candidate.countryId),
    preservedFineCountryIds: snapshot.fineCountryInputs.filter(p => p.countryId !== candidate.countryId).map(p => p.countryId).sort(ordered),
    baselineSourceInputs: structuredClone(snapshot.fineCountryInputs.find(p => p.countryId === candidate.countryId) ?? null),
    replacementInputPins: structuredClone(candidate.inputPins),
    declaredSourceFreeAreaDegrees2: candidate.areaAccounting.sourceFreeArea,
    areaAccountingVerification: 'independent-verifier-required' as const,
    lineage: candidate.cells.map(c => ({localId: c.localId, predecessors: structuredClone(c.predecessors),
      previousParentIds: [...c.previousParentIds].sort(ordered), seedParentIds: [...c.seedParentIds].sort(ordered)})),
  };
}

const edgeSchema = z.object({id: text, leftTerritoryId: provinceIdSchema, rightTerritoryId: provinceIdSchema.nullable()}).passthrough();
const edgeInventorySchema = z.array(edgeSchema).superRefine((edges, ctx) => {
  if (new Set(edges.map(e => e.id)).size !== edges.length) ctx.addIssue({code: 'custom', message: 'Duplicate edge ID'});
});
export const countryBoundaryProposalSchema = z.strictObject({
  schemaVersion: z.literal('country-boundary-proposals-v1'), countryId: geographyCountryIdSchema,
  baseContentRoot: geographySha256Schema,
  proposals: z.array(z.strictObject({kind: z.enum(['collinear-node', 'shared-border']), neighborCellId: provinceIdSchema,
    reason: text, payload: z.record(z.string(), z.unknown()), evidence: z.array(geographyArtifactSchema).min(1)})).min(1),
});
function boundaryEvidence(reader: InputReader, snapshot: CandidateBaselineSnapshot) {
  const bundle = parse(z.object({edges: edgeInventorySchema}), reader.json(snapshot.base.canonicalBundle), 'canonical edges');
  const target = new Set<string>(snapshot.target.cells.map(c => c.province.provinceId));
  const retained = new Set<string>(snapshot.preservation.nonTargetCellIds);
  const oldTargetTouchingEdges = byKey(bundle.edges.filter(e => target.has(e.leftTerritoryId) || e.rightTerritoryId !== null && target.has(e.rightTerritoryId)), e => e.id);
  const neighborCellIds = [...new Set(oldTargetTouchingEdges.flatMap(e => [e.leftTerritoryId, e.rightTerritoryId])
    .filter((id): id is NonNullable<typeof id> => id !== null && !target.has(id)))].sort(ordered);
  requireIncremental(neighborCellIds.every(id => retained.has(id)), 'NON_TARGET_BOUNDARY_MEMBERSHIP');
  return {oldTargetTouchingEdges, neighborCellIds, replacementRequiredEdgeIds: oldTargetTouchingEdges.map(e => e.id),
    proposalApplication: 'deferred-to-global-integration' as const};
}

/** Produces in-memory evidence bytes for a caller-owned file; never edits a neighbor or global edge. */
export async function readCandidateBoundaryEvidence(input: {workspaceRoot: string; snapshot: CandidateBaselineSnapshot}) {
  const snapshot = parse(baselineSnapshotSchema, input.snapshot, 'snapshot'), reader = new InputReader(input.workspaceRoot);
  const current = await readCandidateBaseline({workspaceRoot: input.workspaceRoot, countryId: snapshot.target.countryId, codeDependencies: candidateBaselineCodeDependencies(snapshot)});
  requireIncremental(equivalentSnapshots(current, snapshot), 'BOUNDARY_BASE_OR_TARGET_CHANGED', 'STALE_BASELINE');
  const result = boundaryEvidence(reader, current);
  await assertCandidateBaselineCurrent({workspaceRoot: input.workspaceRoot, snapshot: current});
  reader.unchanged(); return result;
}
function validateBoundary(reader: InputReader, snapshot: CandidateBaselineSnapshot, impact: IncrementalCountryCandidate['boundaryImpact']) {
  const expected = boundaryEvidence(reader, snapshot);
  const submitted = parse(edgeInventorySchema, reader.json(impact.oldTargetTouchingEdges), 'target-touching edges');
  requireIncremental(same(byKey(submitted, e => e.id), expected.oldTargetTouchingEdges), 'INCOMPLETE_OR_CHANGED_TARGET_TOUCHING_EDGES');
  requireIncremental(same([...impact.neighborCellIds].sort(ordered), expected.neighborCellIds), 'BOUNDARY_NEIGHBOR_SET');
  for (const pin of impact.proposals) {
    const proposal = parse(countryBoundaryProposalSchema, reader.json(pin), 'boundary proposal');
    requireIncremental(proposal.countryId === snapshot.target.countryId && proposal.baseContentRoot === snapshot.base.contentRoot, 'STALE_OR_WRONG_COUNTRY_PROPOSAL');
    for (const item of proposal.proposals) {
      requireIncremental(expected.neighborCellIds.includes(item.neighborCellId), 'PROPOSAL_NON_TARGET_NEIGHBOR');
      for (const evidence of item.evidence) reader.read(evidence);
    }
  }
  return expected;
}

function equivalentSnapshots(a: CandidateBaselineSnapshot, b: CandidateBaselineSnapshot) {
  const normalize = (s: CandidateBaselineSnapshot) => ({...s, countryIds: [...s.countryIds].sort(ordered),
    fineCountryInputs: byKey(s.fineCountryInputs, p => p.countryId),
    target: {...s.target, cells: byKey(s.target.cells.map(c => ({...c, seedParentIds: [...c.seedParentIds].sort(ordered)})), c => c.province.provinceId)},
    preservation: {...s.preservation, nonTargetCountryIds: [...s.preservation.nonTargetCountryIds].sort(ordered), nonTargetCellIds: [...s.preservation.nonTargetCellIds].sort(ordered)},
  });
  return same(normalize(a), normalize(b));
}
export type PrepareIncrementalCandidateInput = Readonly<{
  workspaceRoot: string; snapshotArtifact: GeographyArtifact; candidateArtifact: GeographyArtifact;
  boundaryImpact: IncrementalCountryCandidate['boundaryImpact'];
}>;

/** Actual file/current-base gate. Still integration-pending until C's independent geometry verification. */
export async function prepareIncrementalCandidate(input: PrepareIncrementalCandidateInput) {
  const reader = new InputReader(input.workspaceRoot), preparationCodePins = INCREMENTAL_CODE_PATHS.map(p => reader.capture(p));
  const snapshot = parse(baselineSnapshotSchema, reader.json(input.snapshotArtifact), 'snapshot');
  const candidate = parse(candidateEnvelopeSchema, reader.json(input.candidateArtifact), 'candidate');
  const current = await readCandidateBaseline({workspaceRoot: input.workspaceRoot, countryId: snapshot.target.countryId, codeDependencies: candidateBaselineCodeDependencies(snapshot)});
  requireIncremental(equivalentSnapshots(current, snapshot), 'CURRENT_BASE_OR_PRESERVATION_CHANGED', 'STALE_BASELINE');
  for (const pin of [...candidate.inputPins, ...candidate.codePins]) reader.read(pin);
  const incremental = await assembleIncrementalCandidate({...input, snapshot, candidate});
  const boundary = validateBoundary(reader, current, incremental.boundaryImpact);
  const summary = summarizeCountryReplacement(current, candidate);
  await assertCandidateBaselineCurrent({workspaceRoot: input.workspaceRoot, snapshot: current});
  reader.unchanged();
  return {incremental, summary, boundary, preparationCodePins};
}

/** Re-read a submitted incremental artifact instead of trusting its preservation/fine/boundary claims. */
export async function verifyIncrementalCandidate(input: Omit<PrepareIncrementalCandidateInput, 'boundaryImpact'> & {incrementalArtifact: GeographyArtifact}) {
  const reader = new InputReader(input.workspaceRoot);
  const submitted = parse(incrementalCandidateSchema, reader.json(input.incrementalArtifact), 'incremental');
  requireIncremental(same(submitted.snapshot, input.snapshotArtifact) && same(submitted.candidate, input.candidateArtifact), 'INCREMENTAL_ARTIFACT_ROLE');
  const result = await prepareIncrementalCandidate({...input, boundaryImpact: submitted.boundaryImpact});
  const snapshot = parse(baselineSnapshotSchema, reader.json(input.snapshotArtifact), 'submitted snapshot');
  parse(incrementalAgainstSnapshotSchema, {snapshot, incremental: submitted}, 'submitted preservation');
  const normalize = (i: IncrementalCountryCandidate) => ({...i, fineCountryInputs: byKey(i.fineCountryInputs, f => f.countryId),
    boundaryImpact: {...i.boundaryImpact, neighborCellIds: [...i.boundaryImpact.neighborCellIds].sort(ordered), proposals: byKey(i.boundaryImpact.proposals, p => p.path)}});
  requireIncremental(same(normalize(submitted), normalize(result.incremental)), 'INCREMENTAL_CONTENT');
  await assertCandidateBaselineCurrent({workspaceRoot: input.workspaceRoot, snapshot});
  reader.unchanged(); return result;
}

/** Reuse unchanged source bytes, never relabel the previous candidate as being based on the latest world. */
export async function readCandidateRebaseContext(input: {workspaceRoot: string; previousSnapshot: CandidateBaselineSnapshot; candidate: CountryGeometryCandidate}) {
  const previous = parse(baselineSnapshotSchema, input.previousSnapshot, 'previous snapshot');
  const candidate = parse(candidateEnvelopeSchema, input.candidate, 'previous candidate');
  parseReplacement(previous, candidate);
  const reader = new InputReader(input.workspaceRoot);
  for (const pin of candidate.inputPins) reader.read(pin);
  const snapshot = await readCandidateBaseline({workspaceRoot: input.workspaceRoot, countryId: previous.target.countryId, codeDependencies: candidateBaselineCodeDependencies(previous)});
  await assertCandidateBaselineCurrent({workspaceRoot: input.workspaceRoot, snapshot}); reader.unchanged();
  return {snapshot, previousBase: structuredClone(previous.base), reusableInputPins: structuredClone(candidate.inputPins),
    baseChanged: !same(previous.base, snapshot.base), regenerateCandidateRequired: true as const,
    requiredRevalidation: ['producer', 'predecessor-intersections', 'seed-closure', 'source-and-state', 'area-accounting',
      'local-topology', 'non-target-preservation', 'fine-country-preservation', 'boundary-impact', 'independent-verifier'] as const};
}
