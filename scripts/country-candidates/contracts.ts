import {z} from 'zod';
import {
  geographyArtifactSchema as artifact, geographyCatalogRefSchema, geographyCountryIdSchema as country,
  geographyEvidenceSchema, geographyMetadataRefSchema, geographyProvinceSchema, geographySha256Schema as hash,
  geographySourceSchema, geographyNamesSchema, stateIdSchema, provinceIdSchema,
} from '../../src/lib/geography/state-province-contract';
import {polygonGeometryV2Schema} from '../../src/lib/commands/territory-partition-v2';
import {canonicalSerialize, canonicalStringify} from '../../src/lib/world/canonical-serializer';
import {sha256Hex} from '../../src/lib/world/sha256';
import type {CanonicalGeometry} from '../../src/lib/world/canonical-geometry-serializer';

// Offline wire contracts only: importing this module never reads files or selects an adapter.
const text = z.string().min(1).max(512).refine(v => v === v.trim() && !/[\u0000-\u001f]/u.test(v));
const nonnegative = z.number().finite().nonnegative();
const positive = z.number().finite().positive();
const evidence = z.array(geographyEvidenceSchema).min(1);
const ordered = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const issue = (ctx: z.RefinementCtx, message: string) => ctx.addIssue({code: 'custom', message});
const same = (a: unknown, b: unknown) => canonicalStringify(a) === canonicalStringify(b);
function distinct<T extends z.ZodType>(schema: T, minimum = 0) {
  return z.array(schema).min(minimum).superRefine((values, ctx) => {
    const keys = values.map(v => canonicalStringify(v));
    if (new Set(keys).size !== keys.length) issue(ctx, 'Duplicate set member');
  });
}
function pins(minimum = 0) {
  return z.array(artifact).min(minimum).superRefine((values, ctx) => {
    if (new Set(values.map(v => v.path)).size !== values.length) issue(ctx, 'Duplicate artifact path');
  });
}
export const candidateRunIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const candidateLocalIdSchema = z.string().regex(/^[A-Z][A-Z0-9]{2}:cell:[a-f0-9]{64}$/).brand<'CandidateLocalId'>();
const localEdgeId = z.string().regex(/^[A-Z][A-Z0-9]{2}:edge:[a-f0-9]{64}$/);
export type CandidateLocalId = z.infer<typeof candidateLocalIdSchema>;
export const candidateModeSchema = z.enum(['generate', 'replay', 'interpret']);
export const adapterRefSchema = z.strictObject({adapterId: text, adapterVersion: text, profileId: text, profileVersion: text});

/** Existing polygon wire representation; topology/validity is independently checked in 22-07. */
export const candidateGeometrySchema = polygonGeometryV2Schema.superRefine((geometry, ctx) => {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const polygon of polygons) for (const ring of polygon) {
    if (!same(ring[0], ring[ring.length - 1])) issue(ctx, 'Unclosed polygon ring');
    if (ring.some(([x, y]) => Math.abs(x) > 180 || Math.abs(y) > 90)) issue(ctx, 'Expected WGS84 longitude/latitude');
  }
});
const position = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
const lineGeometry = z.strictObject({type: z.literal('MultiLineString'), coordinates: z.array(z.array(position).min(2)).min(1)});

export const baselineRefBodySchema = z.strictObject({
  schemaVersion: z.literal('country-candidate-base-ref-v1'),
  catalogRef: geographyCatalogRefSchema, metadataRef: geographyMetadataRefSchema,
  catalogPointer: artifact, geographyPointer: artifact,
  index: artifact, descriptor: artifact, catalogManifest: artifact, provenance: artifact, canonicalBundle: artifact,
  geographyManifest: artifact, metadata: artifact, admission: artifact,
  inputPins: pins(1), codePins: pins(1),
});
export const baselineRefSchema = baselineRefBodySchema.extend({contentRoot: hash}).superRefine((value, ctx) => {
  const {contentRoot, ...body} = value;
  if (contentRoot !== sha256Hex(canonicalSerialize(body))) issue(ctx, 'Baseline reference contentRoot mismatch');
});
export function sealBaselineRef(value: z.input<typeof baselineRefBodySchema>) {
  const body = baselineRefBodySchema.parse(value);
  return baselineRefSchema.parse({...body, contentRoot: sha256Hex(canonicalSerialize(body))});
}
export type CandidateBaselineRef = z.infer<typeof baselineRefSchema>;

export const fineCountryInputSchema = z.strictObject({countryId: country, sourceLock: artifact, hierarchy: artifact});
export const preservationSchema = z.strictObject({
  canonicalBundle: artifact, nonTargetCountryIds: distinct(country), nonTargetCellIds: distinct(provinceIdSchema),
  // Hash canonical, ID-keyed blocks of the EXACT pinned bundle; ordinal/order equality is not preservation.
  roots: z.strictObject({features: hash, records: hash, parents: hash, sources: hash, hierarchy: hash, names: hash}),
});
export const baselineCellSchema = z.strictObject({
  province: geographyProvinceSchema, geometry: candidateGeometrySchema,
  administrativeParentKey: text, previousParentId: provinceIdSchema, seedParentIds: distinct(provinceIdSchema, 1),
});
export const baselineSnapshotSchema = z.strictObject({
  schemaVersion: z.literal('country-candidate-baseline-v1'), base: baselineRefSchema,
  countryIds: distinct(country, 1), fineCountryInputs: z.array(fineCountryInputSchema),
  target: z.strictObject({countryId: country, envelope: candidateGeometrySchema, cells: z.array(baselineCellSchema).min(1)}),
  preservation: preservationSchema,
}).superRefine((value, ctx) => {
  const target = value.target.countryId;
  if (!value.countryIds.includes(target)) issue(ctx, 'Unregistered target country');
  const ids = value.target.cells.map(c => c.province.provinceId);
  if (new Set(ids).size !== ids.length || value.target.cells.some(c => c.province.sourceCountryId !== target)) issue(ctx, 'Invalid target cell membership');
  if (!same([...value.preservation.nonTargetCountryIds].sort(ordered), value.countryIds.filter(c => c !== target).sort(ordered))) issue(ctx, 'Incomplete non-target country set');
  if (value.preservation.nonTargetCellIds.some(id => ids.includes(id))) issue(ctx, 'Target cell in preservation set');
  if (!same(value.base.canonicalBundle, value.preservation.canonicalBundle)) issue(ctx, 'Preservation bundle differs from base');
  const fine = value.fineCountryInputs.map(p => p.countryId);
  if (new Set(fine).size !== fine.length || fine.some(c => !value.countryIds.includes(c))) issue(ctx, 'Invalid fine-country input set');
});
export type CandidateBaselineSnapshot = z.infer<typeof baselineSnapshotSchema>;

export const sourceComponentSchema = z.strictObject({source: geographySourceSchema, componentHash: hash});
export const interpretedCountrySourceSchema = z.strictObject({
  countryId: country,
  features: z.array(sourceComponentSchema.extend({geometry: candidateGeometrySchema, names: geographyNamesSchema,
    parent: z.discriminatedUnion('status', [
      z.strictObject({status: z.literal('verified'), stateId: stateIdSchema, evidence}),
      z.strictObject({status: z.literal('unassigned'), stateId: z.null(), reason: text, evidence}),
    ]),
  })).min(1),
  limitations: z.array(text),
});
export type InterpretedCountrySource = z.infer<typeof interpretedCountrySourceSchema>;
export const predecessorSchema = z.strictObject({baselineCellId: provinceIdSchema, intersectionAreaDegrees2: positive});
const [verifiedProvince, gameAssignedProvince, unassignedProvince] = geographyProvinceSchema.options;
const cellFields = {
  localId: candidateLocalIdSchema, geometry: candidateGeometrySchema,
  sourceComponents: z.array(sourceComponentSchema), predecessors: z.array(predecessorSchema).min(1),
  previousParentIds: distinct(provinceIdSchema, 1), seedParentIds: distinct(provinceIdSchema, 1),
  residualReason: text.nullable(),
};
export const candidateCellSchema = z.discriminatedUnion('parentStatus', [
  verifiedProvince.omit({kind: true, provinceId: true}).extend(cellFields),
  gameAssignedProvince.omit({kind: true, provinceId: true}).extend(cellFields),
  unassignedProvince.omit({kind: true, provinceId: true}).extend(cellFields),
]).superRefine((cell, ctx) => {
  if (!cell.localId.startsWith(`${cell.sourceCountryId}:cell:`)) issue(ctx, 'Local ID country mismatch');
  if (new Set(cell.predecessors.map(p => p.baselineCellId)).size !== cell.predecessors.length) issue(ctx, 'Duplicate predecessor');
  if (cell.precision === 'fine' && (!cell.sources.length || !cell.sourceComponents.length)) issue(ctx, 'Fine candidate needs source/component identity');
  if (cell.sourceComponents.some(c => !cell.sources.some(s => same(c.source, s)))) issue(ctx, 'Component source not declared');
  if (new Set(cell.sourceComponents.map(c => canonicalStringify(c))).size !== cell.sourceComponents.length) issue(ctx, 'Duplicate source component');
  if (cell.geometryStatus === 'source-free' && (cell.sources.length || cell.sourceComponents.length || cell.parentStatus === 'verified' || !cell.residualReason)) issue(ctx, 'Source-free land must retain an unassigned or explicit game parent, reason and no invented source');
});
export type CandidateCell = z.infer<typeof candidateCellSchema>;

/** Input geometry must already be canonically normalized by the producer's pinned policy. */
export function createCandidateLocalId(countryId: string, sourceComponents: readonly z.input<typeof sourceComponentSchema>[], geometry: CanonicalGeometry): CandidateLocalId {
  const sourceIdentities = sourceComponents.map(c => sourceComponentSchema.parse(c)).map(({source, componentHash}) => ({
    sourceId: source.sourceId, sourceVersion: source.sourceVersion, sourceFeatureId: source.sourceFeatureId,
    sourceArtifactSha256: source.artifact.sha256, componentHash,
  })).sort((a, b) => ordered(canonicalStringify(a), canonicalStringify(b)));
  return candidateLocalIdSchema.parse(`${country.parse(countryId)}:cell:${sha256Hex(canonicalSerialize({
    namespace: 'prompt22-country-local-cell-v1', countryId, sourceIdentities,
    geometry: candidateGeometrySchema.parse(geometry),
  }))}`);
}

export const localTopologySchema = z.strictObject({
  scope: z.literal('country-local'), status: z.enum(['unverified', 'producer-checked']),
  edges: z.array(z.strictObject({localEdgeId, leftLocalId: candidateLocalIdSchema, rightLocalId: candidateLocalIdSchema.nullable(), geometry: lineGeometry, lengthKm: positive})),
  adjacency: z.array(z.strictObject({localId: candidateLocalIdSchema, neighborLocalIds: distinct(candidateLocalIdSchema)})),
});
export const numericPolicySchema = z.strictObject({
  policyId: text, policyCode: artifact, areaUnit: z.literal('longitude-latitude-degrees-squared'),
  absoluteAreaTolerance: nonnegative, relativeAreaTolerance: nonnegative,
  predecessorRule: z.literal('all-strictly-positive-area-intersections'),
});
export const areaAccountingSchema = z.strictObject({
  policy: numericPolicySchema, envelopeArea: positive, sumCellArea: positive, unionArea: positive,
  missingArea: nonnegative, overlapArea: nonnegative, outsideArea: nonnegative, sourceFreeArea: nonnegative,
  ledger: z.array(z.strictObject({localId: candidateLocalIdSchema, area: positive, reason: text, evidence})),
});
export const candidateEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal('country-geometry-candidate-v1'),
  countryId: country, base: baselineRefSchema, adapter: adapterRefSchema, mode: z.enum(['generate', 'replay']),
  identityPolicy: z.literal('prompt22-country-local-cell-v1'),
  cells: z.array(candidateCellSchema).min(1), localTopology: localTopologySchema, areaAccounting: areaAccountingSchema,
  inputPins: pins(1), codePins: pins(1), limitations: z.array(text),
  integrationStatus: z.literal('integration-pending'), globalOrdinalsAssigned: z.literal(false), runtimePublication: z.literal(false),
}).superRefine((value, ctx) => {
  const ids = value.cells.map(c => c.localId), known = new Set(ids);
  if (known.size !== ids.length || value.cells.some(c => c.sourceCountryId !== value.countryId)) issue(ctx, 'Duplicate/wrong-country candidate cells');
  const edges = value.localTopology.edges;
  if (new Set(edges.map(e => e.localEdgeId)).size !== edges.length) issue(ctx, 'Duplicate local edge');
  if (edges.some(e => !e.localEdgeId.startsWith(`${value.countryId}:edge:`) || !known.has(e.leftLocalId) || (e.rightLocalId !== null && (!known.has(e.rightLocalId) || e.leftLocalId === e.rightLocalId)))) issue(ctx, 'Invalid local edge endpoints');
  const rows = value.localTopology.adjacency;
  if (rows.length !== ids.length || new Set(rows.map(r => r.localId)).size !== ids.length || rows.some(r => !known.has(r.localId))) issue(ctx, 'Incomplete local adjacency');
  for (const row of rows) for (const neighbor of row.neighborLocalIds) {
    if (neighbor === row.localId || !known.has(neighbor) || !rows.find(r => r.localId === neighbor)?.neighborLocalIds.includes(row.localId)) issue(ctx, 'Invalid/asymmetric local adjacency');
  }
  if (value.areaAccounting.ledger.some(l => !known.has(l.localId))) issue(ctx, 'Ledger references an unknown candidate');
  if (value.cells.some(c => c.geometryStatus === 'source-free' && !value.areaAccounting.ledger.some(l => l.localId === c.localId))) issue(ctx, 'Source-free candidate missing from area ledger');
});
export type CountryGeometryCandidate = z.infer<typeof candidateEnvelopeSchema>;

/** Structural/link checks only. Spatial claims MUST be recomputed by the independent verifier. */
export const candidateAgainstSnapshotSchema = z.strictObject({snapshot: baselineSnapshotSchema, candidate: candidateEnvelopeSchema}).superRefine(({snapshot, candidate}, ctx) => {
  if (!same(snapshot.base, candidate.base)) issue(ctx, 'Stale/different complete baseline reference');
  if (candidate.countryId !== snapshot.target.countryId) issue(ctx, 'Wrong target country');
  const cells = new Map(snapshot.target.cells.map(c => [c.province.provinceId, c]));
  const used = new Set<string>();
  for (const cell of candidate.cells) {
    const preceding = cell.predecessors.map(p => {used.add(p.baselineCellId); return cells.get(p.baselineCellId);});
    if (preceding.some(p => !p)) {issue(ctx, 'Unknown/non-target predecessor'); continue;}
    const previous = [...new Set(preceding.flatMap(p => p ? [p.previousParentId] : []))].sort(ordered);
    const seeds = [...new Set(preceding.flatMap(p => p?.seedParentIds ?? []))].sort(ordered);
    if (!same(previous, [...cell.previousParentIds].sort(ordered)) || !same(seeds, [...cell.seedParentIds].sort(ordered))) issue(ctx, 'Incomplete previous-parent/transitive seed closure');
  }
  if (used.size !== cells.size) issue(ctx, 'Current target predecessor set omitted');
});

export const sourcePartitionPolicySchema = z.strictObject({schemaVersion: z.literal('country-source-partition-policy-v1'),
  countryId: country, allowSourceFreeResiduals: z.boolean()});
export const adapterProfileSchema = z.strictObject({
  profileId: text, version: text, scenarioDates: distinct(z.iso.date(), 1), sourceIds: distinct(text, 1),
  sourceLocks: pins(1), hierarchies: pins(1), inputPins: pins(1), codePins: pins(1), sourcePartitionPolicy: artifact.optional(),
  supportedModes: distinct(candidateModeSchema, 1), expectedFeatureCount: z.number().int().positive().nullable(),
  sourceVintage: text, licenseEvidence: evidence, limitations: z.array(text),
  requirements: z.array(z.strictObject({kind: z.enum(['executable', 'node-package', 'python-package']), name: text, version: text.nullable()})),
});
export const adapterDescriptorSchema = z.strictObject({adapterId: text, version: text, countryId: country, profiles: z.array(adapterProfileSchema).min(1)})
  .superRefine((value, ctx) => {if (new Set(value.profiles.map(p => p.profileId)).size !== value.profiles.length) issue(ctx, 'Duplicate profile registration');});
export const candidateRequestSchema = z.strictObject({
  schemaVersion: z.literal('country-candidate-request-v1'), countryId: country, runId: candidateRunIdSchema,
  adapter: adapterRefSchema, mode: candidateModeSchema, scenarioDate: z.iso.date(),
  sourceLock: artifact, hierarchy: artifact, inputs: pins(1),
});
export const candidateRunContextSchema = z.strictObject({
  countryId: country, runId: candidateRunIdSchema, processKey: candidateRunIdSchema,
  workspaceRoot: text, outputRoot: artifact.shape.path, stagingRoot: artifact.shape.path,
  tempRoot: artifact.shape.path, cacheRoot: artifact.shape.path, logsRoot: artifact.shape.path,
}).superRefine((value, ctx) => {
  if (!/^(?:[A-Za-z]:[\\/]|\/)/.test(value.workspaceRoot)) issue(ctx, 'workspaceRoot must be absolute');
  if (value.outputRoot !== `data/derived/country-prep/${value.countryId}/${value.runId}/candidate`) issue(ctx, 'Output outside assigned country/run');
  const root = `.tmp/country-prep/${value.countryId}/${value.runId}/${value.processKey}`;
  for (const [field, leaf] of [['stagingRoot', 'staging'], ['tempRoot', 'os-temp'], ['cacheRoot', 'cache'], ['logsRoot', 'logs']] as const) {
    if (value[field] !== `${root}/${leaf}`) issue(ctx, `Invalid ${field}`);
  }
});

export const REQUIRED_GLOBAL_CHECKS = ['shared-borders', 'global-topology', 'final-ids-and-ordinals', 'tiles', 'chn-display', 'whole-metadata', 'game-compatibility', 'active-switch'] as const;
const globalChecks = distinct(z.enum(REQUIRED_GLOBAL_CHECKS), REQUIRED_GLOBAL_CHECKS.length);
export const boundaryImpactSchema = z.strictObject({
  oldTargetTouchingEdges: artifact, neighborCellIds: distinct(provinceIdSchema),
  // Proposals are separate artifacts; they never replace a neighbor's baseline feature here.
  proposals: pins(),
});
export const incrementalCandidateSchema = z.strictObject({
  schemaVersion: z.literal('country-incremental-candidate-v1'), countryId: country, base: baselineRefSchema,
  candidate: artifact, snapshot: artifact, preservation: preservationSchema,
  fineCountryInputs: z.array(fineCountryInputSchema), boundaryImpact: boundaryImpactSchema,
  requiredGlobalChecks: globalChecks, integrationStatus: z.literal('integration-pending'),
  globalOrdinalsAssigned: z.literal(false), runtimePublication: z.literal(false),
}).superRefine((value, ctx) => {
  if (!same(value.base.canonicalBundle, value.preservation.canonicalBundle)) issue(ctx, 'Preservation bundle differs from base');
  if (value.preservation.nonTargetCountryIds.includes(value.countryId)) issue(ctx, 'Target included as preserved country');
});
export const incrementalAgainstSnapshotSchema = z.strictObject({snapshot: baselineSnapshotSchema, incremental: incrementalCandidateSchema})
  .superRefine(({snapshot, incremental}, ctx) => {
    if (!same(snapshot.base, incremental.base) || snapshot.target.countryId !== incremental.countryId) issue(ctx, 'Stale/wrong-country incremental input');
    if (!same(snapshot.preservation, incremental.preservation)) issue(ctx, 'Non-target preservation commitment changed');
    const byCountry = (values: z.infer<typeof fineCountryInputSchema>[]) => [...values].sort((a, b) => ordered(a.countryId, b.countryId));
    if (!same(byCountry(snapshot.fineCountryInputs), byCountry(incremental.fineCountryInputs))) issue(ctx, 'Fine-country source/hierarchy inputs changed or omitted');
    if (incremental.boundaryImpact.neighborCellIds.some(id => !snapshot.preservation.nonTargetCellIds.includes(id))) issue(ctx, 'Boundary neighbor is not an existing non-target cell');
  });
export const REQUIRED_CANDIDATE_CHECKS = ['pins', 'base-current', 'adapter-country-profile', 'identity', 'source-and-state', 'predecessor-intersections', 'seed-closure', 'geometry', 'local-topology', 'area-accounting', 'non-target-preservation', 'fine-country-preservation', 'boundary-impact'] as const;
const checkResult = z.strictObject({status: z.enum(['passed', 'failed', 'not-run']), diagnostics: z.array(text)});
export const candidateVerificationSchema = z.strictObject({
  schemaVersion: z.literal('country-candidate-verification-v1'), status: z.enum(['passed', 'failed']),
  countryId: country, runId: candidateRunIdSchema, base: baselineRefSchema,
  snapshot: artifact, candidate: artifact, incremental: artifact, inputPins: pins(1), codePins: pins(1),
  checks: z.record(z.enum(REQUIRED_CANDIDATE_CHECKS), checkResult),
}).superRefine((value, ctx) => {
  const passed = Object.values(value.checks).every(c => c.status === 'passed');
  if ((value.status === 'passed') !== passed) issue(ctx, 'Missing/failed/not-run required verification cannot pass');
});
export const completionManifestSchema = z.strictObject({
  schemaVersion: z.literal('country-candidate-completion-v1'), status: z.literal('candidate-complete'),
  countryId: country, runId: candidateRunIdSchema, base: baselineRefSchema, adapter: adapterRefSchema,
  snapshot: artifact, candidate: artifact, incremental: artifact, verification: artifact,
  artifacts: pins(4), inputPins: pins(1), codePins: pins(1),
  integrationStatus: z.literal('integration-pending'), requiredGlobalChecks: globalChecks,
  globalOrdinalsAssigned: z.literal(false), runtimePublication: z.literal(false),
}).superRefine((value, ctx) => {
  const prefix = `data/derived/country-prep/${value.countryId}/${value.runId}/candidate/`;
  if (value.artifacts.some(p => !p.path.startsWith(prefix))) issue(ctx, 'Artifact outside assigned completed output');
  for (const p of [value.snapshot, value.candidate, value.incremental, value.verification]) {
    if (!value.artifacts.some(a => same(a, p))) issue(ctx, 'Missing completed artifact pin');
  }
  if (new Set([value.snapshot.path, value.candidate.path, value.incremental.path, value.verification.path]).size !== 4) issue(ctx, 'Distinct artifact roles need distinct files');
  if (value.artifacts.some(p => p.path.endsWith('/completion.json'))) issue(ctx, 'Completion manifest must not hash itself');
  if (value.inputPins.some(p => value.artifacts.some(a => a.path === p.path))) issue(ctx, 'Output overwrites an input');
});

export type AdapterDescriptor = z.infer<typeof adapterDescriptorSchema>;
export type CandidateRequest = z.infer<typeof candidateRequestSchema>;
export type CandidateRunContext = z.infer<typeof candidateRunContextSchema>;
export type IncrementalCountryCandidate = z.infer<typeof incrementalCandidateSchema>;
export type CandidateVerification = z.infer<typeof candidateVerificationSchema>;
export type CandidateCompletionManifest = z.infer<typeof completionManifestSchema>;
