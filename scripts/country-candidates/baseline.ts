/** Offline active-input reader. No runtime/game imports, generation, publication or fallback. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {z} from 'zod';
import {normalizeGeometry, polygons} from '../prompt14-catalog-core.mjs';
import {ringsFromSegments} from '../prompt14-boundary-arrangement.mjs';
import {
  geographyArtifactSchema as artifact, geographyCatalogRefSchema as catalogRefSchema,
  geographyCountryIdSchema as country, geographyMetadataRefSchema, geographyMetadataSchema,
  geographySha256Schema as hash, provinceIdSchema,
  type GeographyArtifact,
} from '../../src/lib/geography/state-province-contract';
import {geographyManifestSchema, validateGeographyAdmissionEvidence} from '../../src/lib/geography/state-province-io';
import {validateGeographyMetadata} from '../../src/lib/geography/state-province-validation';
import {createWorldGeometryCatalogContract} from '../../src/lib/world/world-geometry-catalog-ref';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';
import {
  baselineSnapshotSchema, candidateGeometrySchema, sealBaselineRef,
  type CandidateBaselineSnapshot,
} from './contracts';
import type {ReadCandidateBaseline, AssertCandidateBaselineCurrent, CandidateErrorCode} from './interfaces';
import {acceptContainedCellMerge} from '../catalog-cell-merge-gate.mjs';
import {acceptStateIntegration} from '../chn-2020/state-integration-gate.mjs';
import {CANDIDATE_PRODUCER_CODE_PATHS} from './producer-code';
import type {OperationalCell, OperationalAdministrativeParent} from '../../src/lib/world/operational-catalog';

const catalogPointerPath = 'data/runtime/operational-catalog/current.json';
const geographyPointerPath = 'data/runtime/geography/current.json';
const ordered = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const same = (a: unknown, b: unknown) => canonicalStringify(a) === canonicalStringify(b);
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const count = z.number().int().nonnegative();
const text = z.string().min(1);
const pin = artifact.passthrough(); // Existing inventories annotate pins with countryId.
const countryPin = pin.extend({countryId: country});
const pointerSchema = z.strictObject({catalogVersion: text, root: artifact.shape.path, index: artifact.omit({path: true})});
const geoPointerSchema = z.strictObject({schemaVersion: z.literal('geography-registry-v1'), catalogRef: catalogRefSchema,
  metadataRef: geographyMetadataRefSchema, manifest: artifact});
const counts = z.strictObject({countries: count, cells: count, edges: count, administrativeParents: count, previousParents: count});
const descriptorSchema = z.strictObject({schemaVersion: z.literal('operational-catalog-v1'), catalogRef: catalogRefSchema,
  counts, countryOrder: z.array(country).min(1),
  indexRoots: z.strictObject({catalogOrder: hash, administrativeMembership: hash, previousParent: hash})});
const deliveryRefSchema = z.object({catalogVersion: text, geometryRoot: hash, topologyRoot: hash, renderArtifactRoot: hash,
  catalogOrderRoot: hash, administrativeMembershipRoot: hash, previousParentRoot: hash});
const manifestSchema = z.object({schemaVersion: z.literal('operational-world-delivery-v2'), ref: deliveryRefSchema, counts});
const indexSchema = z.object({schemaVersion: z.literal('operational-world-delivery-v2'), artifacts: z.array(artifact).min(1)});
const administrativeSchema = z.object({parentKey: text, sourceCountryId: country,
  kind: z.enum(['administrative', 'country-envelope-residual']), count, start: count}).passthrough();
const previousSchema = z.object({oldTerritoryId: provinceIdSchema, sourceCountryId: country,
  seedParentIds: z.array(provinceIdSchema).min(1).optional(), count, start: count}).passthrough();
const parentsSchema = z.object({administrative: z.array(administrativeSchema), previous: z.array(previousSchema)});
const recordSchema = z.object({id: provinceIdSchema, countryId: country, administrativeParentKey: text,
  previousParentId: provinceIdSchema, seedParentIds: z.array(provinceIdSchema).min(1).optional()}).passthrough();
const featureSchema = z.object({type: z.literal('Feature'), id: provinceIdSchema, geometry: candidateGeometrySchema,
  properties: z.object({countryId: country, administrativeParentKey: text.optional(), seedParentIds: z.array(provinceIdSchema).min(1).optional()}).passthrough()}).passthrough();
const edgeSchema = z.object({id: text, leftTerritoryId: provinceIdSchema, rightTerritoryId: provinceIdSchema.nullable()}).passthrough();
const bundleSchema = z.object({schemaVersion: z.literal('prompt19-joined-world-input-v1'), features: z.array(featureSchema).min(1),
  records: z.array(recordSchema).min(1), edges: z.array(edgeSchema), parents: parentsSchema,
  regionNames: z.record(z.string(), z.unknown()).optional(), report: z.record(z.string(), z.unknown())});
const provenanceSchema = z.object({stage: z.enum(['19-02-C', 'fine-derived-macro', 'fine-national-coast-reconciled',
  'fine-boundary-sliver-cleanup', 'fine-western-sector-complete', 'incremental-country-CHN', 'manual-contained-cell-merge', 'CHN-state-integration']),
  inputRoot: hash, inputs: z.array(pin).min(1), sourceLockArtifacts: z.array(countryPin),
  hierarchyArtifacts: z.array(countryPin), fineCountries: z.array(country).optional(),
  sourceLocks: z.array(z.object({countryId: country}).passthrough()).optional(),
  codeInputs: z.array(z.object({path: artifact.shape.path, sha256: hash, byteLength: count.optional()})),
  nationalBoundaryVerification: pin.nullable().optional(), incrementalVerification: pin.optional(),
  manualCellMerge: z.record(z.string(), z.unknown()).optional(), incremental: z.record(z.string(), z.unknown()).optional(),
  stateIntegration: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

export class CandidateBaselineError extends Error {
  constructor(readonly code: CandidateErrorCode, message: string) {super(`${code}:${message}`); this.name = 'CandidateBaselineError';}
}
function requireBaseline(ok: unknown, message: string, code: CandidateErrorCode = 'VERIFICATION_FAILED'): asserts ok {
  if (!ok) throw new CandidateBaselineError(code, message);
}
function parse<T>(schema: z.ZodType<T>, value: unknown, location: string): T {
  const result = schema.safeParse(value);
  requireBaseline(result.success, `SCHEMA:${location}:${result.success ? '' : result.error.issues[0]?.message}`);
  return result.data;
}
const identity = (p: GeographyArtifact): GeographyArtifact => ({path: p.path, sha256: p.sha256, byteLength: p.byteLength});
const isRuntimeCodePath = (file: string) => file.startsWith('scripts/') || file.startsWith('src/') || ['package.json', 'package-lock.json'].includes(file);
/** Historical code pins are rediscovered through provenance, not promoted into adapter dependencies. */
export const candidateBaselineCodeDependencies = (snapshot: CandidateBaselineSnapshot) => snapshot.base.codePins.filter(p => isRuntimeCodePath(p.path));
const setEqual = (a: readonly string[], b: readonly string[]) => new Set(a).size === a.length &&
  new Set(b).size === b.length && same([...a].sort(ordered), [...b].sort(ordered));

/** Physical containment and byte checks apply to every read, including historical proof inputs. */
class Reader {
  readonly root: string;
  readonly pins = new Map<string, GeographyArtifact>();
  constructor(root: string) {this.root = fs.realpathSync(root);}
  read(relative: string, expected?: {sha256: string; byteLength?: number}): Buffer {
    parse(artifact.shape.path, relative, 'artifact.path');
    let real: string;
    try {real = fs.realpathSync(path.join(this.root, relative));}
    catch {throw new CandidateBaselineError('INPUT_MISSING', relative);}
    const resolved = path.relative(this.root, real);
    requireBaseline(resolved !== '' && !resolved.startsWith(`..${path.sep}`) && resolved !== '..' && !path.isAbsolute(resolved), relative, 'UNSAFE_PATH');
    requireBaseline(fs.statSync(real).isFile(), `NOT_FILE:${relative}`, 'INPUT_MISSING');
    const bytes = fs.readFileSync(real), p = {path: relative, sha256: digest(bytes), byteLength: bytes.length};
    requireBaseline(!bytes.subarray(0, 100).toString().startsWith('version https://git-lfs.github.com/spec/v1'), `LFS_POINTER:${relative}`, 'INPUT_MISSING');
    const prior = this.pins.get(relative);
    requireBaseline(!prior || same(prior, p), `READ_CHANGED:${relative}`, 'STALE_BASELINE');
    requireBaseline(!expected || p.sha256 === expected.sha256 && (expected.byteLength === undefined || p.byteLength === expected.byteLength), relative, 'PIN_MISMATCH');
    this.pins.set(relative, p); return bytes;
  }
  json(relative: string, expected?: {sha256: string; byteLength?: number}): unknown {
    const bytes = this.read(relative, expected);
    try {return JSON.parse((relative.endsWith('.gz') ? gunzipSync(bytes, {maxOutputLength: 512 * 1024 * 1024}) : bytes).toString('utf8'));}
    catch {throw new CandidateBaselineError('VERIFICATION_FAILED', `JSON:${relative}`);}
  }
  artifact(p: GeographyArtifact) {this.read(p.path, p); return identity(p);}
  get(relative: string) {return this.pins.get(relative)!;}
  unchanged() {for (const p of this.pins.values()) this.read(p.path, p);}
}

// Pin the reader and its runtime schema/geometry dependencies, independently of historical producer code.
export const BASELINE_READER_CODE_PATHS = [...new Set(['scripts/country-candidates/baseline.ts', 'scripts/country-candidates/contracts.ts',
  'scripts/country-candidates/interfaces.ts', 'scripts/catalog-cell-merge-gate.mjs', 'scripts/chn-2020/state-integration-gate.mjs',
  'scripts/prompt14-catalog-core.mjs', 'scripts/prompt14-boundary-arrangement.mjs',
  'scripts/prompt14-source-gate.mjs', 'scripts/prompt14-shared-topology.mjs', 'scripts/prompt14-exact-ring.mjs', 'scripts/prompt14-repair.mjs',
  'src/lib/geography/state-province-contract.ts', 'src/lib/geography/state-province-io.ts',
  'src/lib/geography/state-province-validation.ts', 'src/lib/commands/territory-partition-v2.ts',
  'src/lib/world/canonical-serializer.ts', 'src/lib/world/sha256.ts', 'src/lib/world/world-geometry-catalog-ref.ts',
  'src/lib/world/country-id.ts', 'src/lib/world/territory-id.ts', 'src/lib/world/immutable-readonly-set.ts',
  'src/lib/world/domain-hash-root.ts', 'src/lib/world/world-v3-validation.ts',
  'src/lib/commands/country-create-v2.ts', 'src/lib/commands/country-establish-v2.ts',
  'src/lib/commands/country-id-v2.ts', 'src/lib/commands/map-command-v2.ts', 'src/lib/commands/plain-command-data-v2.ts',
  'src/lib/world/country-entity.ts', 'src/lib/world/country-names.ts', 'src/lib/world/country-presentation-override.ts',
  'package-lock.json', ...CANDIDATE_PRODUCER_CODE_PATHS])];

/** Find embedded repository pins only in input inventories, never arbitrary diagnostic reports. */
function readInventory(reader: Reader, value: unknown) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {for (const v of value) readInventory(reader, v); return;}
  const v = value as Record<string, unknown>;
  if ('path' in v && 'sha256' in v && 'byteLength' in v) {
    reader.artifact(parse(pin, v, 'input inventory')); return;
  }
  for (const child of Object.values(v)) readInventory(reader, child);
}
const jsonRoot = (value: unknown) => digest(JSON.stringify(value) + '\n');
const keyed = <T>(values: readonly T[], key: (v: T) => string) => Object.fromEntries(
  [...values].sort((a, b) => ordered(key(a), key(b))).map(v => [key(v), v]));
function root(value: unknown) {return digest(canonicalStringify(value));}

/** Union of the exact current cells, preserving islands and holes; never a display outline/bbox. */
function envelope(cells: CandidateBaselineSnapshot['target']['cells']) {
  type Point = [number, number];
  const segments = new Map<string, [Point, Point]>(), seen = new Map<string, number>();
  const pointKey = (p: Point) => `${p[0]},${p[1]}`;
  for (const cell of cells) for (const polygon of polygons(normalizeGeometry(cell.geometry))) for (const ring of polygon) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1] as Point, b = ring[i] as Point;
      const direction = a[0] < b[0] || a[0] === b[0] && a[1] < b[1] ? 1 : -1;
      const key = direction === 1 ? `${pointKey(a)};${pointKey(b)}` : `${pointKey(b)};${pointKey(a)}`;
      const prior = seen.get(key);
      if (prior === undefined) {seen.set(key, direction); segments.set(key, [a, b]);}
      else {
        requireBaseline(prior === -direction && segments.has(key), 'ENVELOPE_NON_PARTITION_SEGMENT');
        segments.delete(key); seen.set(key, 0);
      }
    }
  }
  // The existing arrangement operation preserves exact nodes, positive components and hole rings.
  return parse(candidateGeometrySchema, ringsFromSegments([...segments.values()]), 'target envelope');
}

export const readCandidateBaseline: ReadCandidateBaseline = async ({workspaceRoot, countryId, codeDependencies = []}) => {
  parse(country, countryId, 'countryId');
  const reader = new Reader(workspaceRoot), codePaths = new Set<string>();
  for (const file of BASELINE_READER_CODE_PATHS) {reader.read(file); codePaths.add(file);}
  for (const value of codeDependencies) {
    const dependency = parse(artifact, value, 'adapter code dependency');
    requireBaseline(isRuntimeCodePath(dependency.path), 'ADAPTER_CODE_DEPENDENCY_PATH');
    reader.artifact(dependency); codePaths.add(dependency.path);
  }
  const addCode = (p: {path: string; sha256: string; byteLength?: number}) => {
    reader.read(p.path, p); codePaths.add(p.path);
  };
  const pointer = parse(pointerSchema, reader.json(catalogPointerPath), catalogPointerPath);
  const geography = parse(geoPointerSchema, reader.json(geographyPointerPath), geographyPointerPath);
  const indexPath = `${pointer.root}/artifact-index.json`;
  const index = parse(indexSchema, reader.json(indexPath, pointer.index), indexPath);
  const indexed = new Map(index.artifacts.map(p => [p.path, p]));
  requireBaseline(indexed.size === index.artifacts.length, 'DUPLICATE_INDEX_PATH');
  const deliveryPin = (file: string) => {
    const p = indexed.get(file); requireBaseline(p, `NOT_INDEXED:${file}`);
    return {...p, path: `${pointer.root}/${p.path}`};
  };
  const delivery = (file: string) => {const p = deliveryPin(file); return reader.json(p.path, p);};
  const descriptor = parse(descriptorSchema, delivery('catalog.json'), 'catalog.json');
  const manifest = parse(manifestSchema, delivery('manifest.json'), 'catalog manifest');
  const ref = descriptor.catalogRef;
  requireBaseline(pointer.catalogVersion === ref.catalogVersion && same(ref, geography.catalogRef) &&
    ref.manifestPath === `/data/territory-catalog/${ref.catalogVersion}/manifest.json` &&
    ['catalogVersion', 'geometryRoot', 'topologyRoot', 'renderArtifactRoot'].every(k =>
      manifest.ref[k as keyof typeof manifest.ref] === ref[k as keyof typeof ref]) && same(manifest.counts, descriptor.counts), 'CATALOG_REFERENCE');
  requireBaseline(setEqual(descriptor.countryOrder, [...new Set(descriptor.countryOrder)]) && descriptor.countryOrder.length === descriptor.counts.countries, 'COUNTRY_SET');
  requireBaseline(descriptor.countryOrder.includes(countryId), countryId, 'UNREGISTERED_COUNTRY');
  const provenance = parse(provenanceSchema, delivery('provenance.json'), 'provenance (unsupported structures require a new reader profile)');
  const matches = provenance.inputs.filter(p => p.sha256 === provenance.inputRoot);
  requireBaseline(matches.length === 1, 'CANONICAL_INPUT_NOT_UNIQUE');
  const canonicalPin = identity(matches[0]);
  const canonicalBytes = reader.read(canonicalPin.path, canonicalPin);
  const rawBundle: unknown = JSON.parse(canonicalBytes.toString('utf8'));
  parse(bundleSchema, rawBundle, 'canonical producer bundle');
  // Preserve the producer's object/coordinate ordering, including legacy JSON hash inputs.
  const bundle = rawBundle as z.infer<typeof bundleSchema>;
  for (const p of provenance.inputs) reader.artifact(p);
  for (const p of provenance.codeInputs) addCode(p);
  // Use the existing read-only merge admission gate; no Python replay or generator is invoked.
  if (provenance.stage === 'CHN-state-integration') {
    requireBaseline(provenance.stateIntegration && provenance.incrementalVerification &&
      same(bundle.report.stateIntegration, provenance.stateIntegration), 'STATE_INTEGRATION_CHAIN');
    acceptStateIntegration({bundle, inputBytes: canonicalBytes,
      proofBytes: reader.read(provenance.incrementalVerification.path, provenance.incrementalVerification),
      checkedPin: (p: GeographyArtifact) => reader.read(p.path, p), digest});
    readInventory(reader, provenance.stateIntegration);
  } else if (provenance.stage === 'manual-contained-cell-merge') {
    requireBaseline(provenance.manualCellMerge && provenance.incrementalVerification &&
      same(bundle.report.manualCellMerge, provenance.manualCellMerge), 'MANUAL_MERGE_CHAIN');
    acceptContainedCellMerge({bundle, inputBytes: canonicalBytes,
      proofBytes: reader.read(provenance.incrementalVerification.path, provenance.incrementalVerification),
      checkedPin: (p: GeographyArtifact) => reader.read(p.path, p), digest});
    const correction = provenance.manualCellMerge;
    for (const p of parse(z.array(pin), correction.code, 'manual correction code')) addCode(p);
  } else requireBaseline(!bundle.report.manualCellMerge && !provenance.manualCellMerge, 'UNDECLARED_MANUAL_MERGE');
  for (const p of [provenance.nationalBoundaryVerification, provenance.incrementalVerification]) if (p) {
    const proof = parse(z.object({pass: z.literal(true)}).passthrough(), reader.json(p.path, p), 'independent proof');
    if (p === provenance.incrementalVerification) {
      const after = parse(pin, proof.after, 'proof.after');
      requireBaseline(same(identity(after), canonicalPin), 'PROOF_INPUT_MISMATCH');
    }
  }
  readInventory(reader, provenance.incremental);
  const fine = provenance.fineCountries ?? provenance.sourceLockArtifacts.map(p => p.countryId);
  requireBaseline(setEqual(fine, provenance.sourceLockArtifacts.map(p => p.countryId)) &&
    setEqual(fine, provenance.hierarchyArtifacts.map(p => p.countryId)) &&
    (!provenance.sourceLocks || setEqual(fine, provenance.sourceLocks.map(p => p.countryId))) &&
    fine.every(c => descriptor.countryOrder.includes(c)), 'FINE_INPUT_SET');
  const fineCountryInputs = [...fine].sort(ordered).map(countryId => {
    const lock = provenance.sourceLockArtifacts.find(p => p.countryId === countryId)!;
    const hierarchy = provenance.hierarchyArtifacts.find(p => p.countryId === countryId)!;
    const lockDoc = parse(z.object({countryId: country, sources: z.array(z.object({artifact: pin}).passthrough()).min(1),
      normalizedInput: pin}).passthrough(), reader.json(lock.path, lock), 'source-lock');
    const hierarchyDoc = parse(z.object({countryId: country}).passthrough(), reader.json(hierarchy.path, hierarchy), 'hierarchy');
    requireBaseline(lockDoc.countryId === countryId && hierarchyDoc.countryId === countryId, 'FINE_INPUT_COUNTRY');
    const embeddedLock = provenance.sourceLocks?.find(l => l.countryId === countryId);
    requireBaseline(!provenance.sourceLocks || embeddedLock && same(embeddedLock, lockDoc), 'EMBEDDED_SOURCE_LOCK');
    readInventory(reader, lockDoc); readInventory(reader, hierarchyDoc);
    const preprocessing = lockDoc.preprocessing as {code?: GeographyArtifact[]} | undefined;
    for (const p of preprocessing?.code ?? []) addCode(parse(pin, p, 'source preprocessing code'));
    return {countryId, sourceLock: identity(lock), hierarchy: identity(hierarchy)};
  });
  for (const field of ['sourceLockArtifacts', 'hierarchyArtifacts'] as const) if (bundle.report[field])
    requireBaseline(same(bundle.report[field], provenance[field]), `BUNDLE_${field}`);

  const rawParents = delivery('metadata/parents.json.gz');
  parse(parentsSchema, rawParents, 'delivery parents');
  const parents = rawParents as z.infer<typeof parentsSchema>;
  requireBaseline(parents.administrative.length === descriptor.counts.administrativeParents && parents.previous.length === descriptor.counts.previousParents &&
    jsonRoot(parents.administrative) === descriptor.indexRoots.administrativeMembership && jsonRoot(parents.previous) === descriptor.indexRoots.previousParent &&
    manifest.ref.catalogOrderRoot === descriptor.indexRoots.catalogOrder && manifest.ref.administrativeMembershipRoot === descriptor.indexRoots.administrativeMembership &&
    manifest.ref.previousParentRoot === descriptor.indexRoots.previousParent, 'PARENT_ROOTS');
  const detail = parse(z.object({schemaVersion: z.literal('operational-world-delivery-v2'), ref: deliveryRefSchema,
    countries: z.array(z.object({countryId: country, cellCount: count, metadata: artifact}))}), delivery('detail-index.json'), 'detail index');
  requireBaseline(same(detail.ref, manifest.ref) && same(detail.countries.map(c => c.countryId), descriptor.countryOrder), 'DETAIL_REFERENCE');
  const cells: OperationalCell[] = [];
  for (const entry of detail.countries) {
    requireBaseline(same(entry.metadata, indexed.get(entry.metadata.path) ?? null), 'COUNTRY_METADATA_PIN');
    const rows = parse(z.object({countryId: country, columns: z.array(text),
      rows: z.array(z.tuple([count, provinceIdSchema, count, count]))}), delivery(entry.metadata.path), 'country rows');
    requireBaseline(rows.countryId === entry.countryId && rows.rows.length === entry.cellCount &&
      rows.columns.join(',') === 'cellOrdinal,cellId,administrativeOrdinal,previousParentOrdinal', 'COUNTRY_ROWS');
    for (const [ordinal, id, a, p] of rows.rows) {
      requireBaseline(parents.administrative[a - 1]?.sourceCountryId === entry.countryId && parents.previous[p - 1]?.sourceCountryId === entry.countryId, `CELL_PARENT_COUNTRY:${id}`);
      cells.push({id, ordinal, sourceCountryId: entry.countryId, administrativeOrdinal: a, previousParentOrdinal: p});
    }
  }
  cells.sort((a, b) => a.ordinal - b.ordinal);
  requireBaseline(cells.length === descriptor.counts.cells && cells.every((c, i) => c.ordinal === i + 1) &&
    new Set(cells.map(c => c.id)).size === cells.length && jsonRoot(cells.map(c => c.id)) === descriptor.indexRoots.catalogOrder, 'CELL_MEMBERSHIP');
  const records = new Map(bundle.records.map(r => [r.id, r])), features = new Map(bundle.features.map(f => [f.id, f]));
  const administrative = new Map(bundle.parents.administrative.map(p => [p.parentKey, p]));
  const previous = new Map(bundle.parents.previous.map(p => [p.oldTerritoryId, p]));
  requireBaseline(records.size === cells.length && bundle.records.length === cells.length && features.size === cells.length && bundle.features.length === cells.length &&
    administrative.size === bundle.parents.administrative.length && previous.size === bundle.parents.previous.length &&
    administrative.size === parents.administrative.length && previous.size === parents.previous.length && bundle.edges.length === descriptor.counts.edges, 'BUNDLE_MEMBERSHIP');
  for (const [i, group] of [parents.administrative, parents.previous].entries()) for (const parent of group) {
    const original = i === 0 ? administrative.get((parent as z.infer<typeof administrativeSchema>).parentKey) : previous.get((parent as z.infer<typeof previousSchema>).oldTerritoryId);
    requireBaseline(original, 'MISSING_CANONICAL_PARENT');
    const stripPresentation = (value: typeof parent) => Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'start' && k !== 'count'));
    requireBaseline(same(stripPresentation(original), stripPresentation(parent)), 'PARENT_IDENTITY');
  }
  const geometryHash = createHash('sha256').update('[');
  const seedGroups = new Map<string, Set<string>>();
  const adminCounts = new Map<string, number>(), previousCounts = new Map<string, number>();
  const resolved = cells.map((cell, i) => {
    const record = records.get(cell.id), feature = features.get(cell.id);
    const a = parents.administrative[cell.administrativeOrdinal - 1], p = parents.previous[cell.previousParentOrdinal - 1];
    requireBaseline(record && feature && record.countryId === cell.sourceCountryId && feature.properties.countryId === cell.sourceCountryId &&
      record.administrativeParentKey === a.parentKey && record.previousParentId === p.oldTerritoryId &&
      (!feature.properties.administrativeParentKey || feature.properties.administrativeParentKey === a.parentKey), `CELL_LINK:${cell.id}`);
    const seeds = p.seedParentIds ?? [p.oldTerritoryId];
    const recordSeeds = record.seedParentIds ?? [record.previousParentId];
    requireBaseline(new Set(seeds).size === seeds.length && new Set(recordSeeds).size === recordSeeds.length &&
      recordSeeds.every(id => seeds.includes(id)) &&
      setEqual(recordSeeds, feature.properties.seedParentIds ?? recordSeeds), `SEED_CLOSURE:${cell.id}`);
    const group = seedGroups.get(p.oldTerritoryId) ?? new Set<string>();
    for (const id of recordSeeds) group.add(id);
    seedGroups.set(p.oldTerritoryId, group);
    adminCounts.set(a.parentKey, (adminCounts.get(a.parentKey) ?? 0) + 1);
    previousCounts.set(p.oldTerritoryId, (previousCounts.get(p.oldTerritoryId) ?? 0) + 1);
    geometryHash.update((i ? ',' : '') + JSON.stringify({type: 'Feature', id: i + 1, properties: {}, geometry: feature.geometry}));
    return {cell, record, feature, seeds};
  });
  requireBaseline(parents.administrative.every(p => p.count === (adminCounts.get(p.parentKey) ?? 0)) &&
    parents.previous.every(p => p.count === (previousCounts.get(p.oldTerritoryId) ?? 0) &&
      setEqual(p.seedParentIds ?? [p.oldTerritoryId], [...(seedGroups.get(p.oldTerritoryId) ?? [])])), 'PARENT_MEMBERSHIP_AND_SEEDS');
  requireBaseline(geometryHash.update(']\n').digest('hex') === ref.geometryRoot, 'CANONICAL_GEOMETRY_ROOT');
  requireBaseline(new Set(bundle.edges.map(e => e.id)).size === bundle.edges.length && bundle.edges.every(e => records.has(e.leftTerritoryId) &&
    (e.rightTerritoryId === null || records.has(e.rightTerritoryId) && e.rightTerritoryId !== e.leftTerritoryId)), 'EDGE_MEMBERSHIP');
  const geoManifest = parse(geographyManifestSchema, reader.json(geography.manifest.path, geography.manifest), 'geography manifest');
  requireBaseline(geoManifest.purpose === 'production' && same(geoManifest.catalogRef, ref) && same(geoManifest.metadataRef, geography.metadataRef) &&
    geoManifest.metadata.path !== geoManifest.admission.path, 'GEOGRAPHY_REFERENCE');
  const metadata = parse(geographyMetadataSchema, reader.json(geoManifest.metadata.path, geoManifest.metadata), 'metadata');
  for (const p of metadata.provenance.inputs) reader.artifact(p);
  for (const p of metadata.provenance.code) addCode(p);
  const metadataInputs = new Map(metadata.provenance.inputs.map(p => [p.path, p]));
  for (const p of [canonicalPin, deliveryPin('provenance.json'), ...fineCountryInputs.flatMap(f => [f.sourceLock, f.hierarchy])])
    requireBaseline(same(metadataInputs.get(p.path) ?? null, p), `METADATA_BASE_INPUT:${p.path}`);
  const admission = validateGeographyAdmissionEvidence(reader.json(geoManifest.admission.path, geoManifest.admission), geoManifest);
  requireBaseline(admission.ok, 'ADMISSION_REFERENCE');
  const catalog = createWorldGeometryCatalogContract({ref, territoryOrder: cells.map(c => c.id),
    territoriesById: Object.fromEntries(cells.map(c => [c.id, {id: c.id, sourceCountryId: c.sourceCountryId}]))});
  const admitted = validateGeographyMetadata(metadata, {catalog, cells, countryIds: descriptor.countryOrder,
    administrativeParents: parents.administrative as unknown as OperationalAdministrativeParent[], ...admission.value}, geography.metadataRef);
  requireBaseline(admitted.ok, `METADATA_ADMISSION:${admitted.ok ? '' : JSON.stringify(admitted.diagnostics)}`);
  const provinces = new Map(metadata.provinces.map(p => [p.provinceId, p]));
  requireBaseline(metadata.provinces.every(p => p.precision !== 'fine' || fine.includes(p.sourceCountryId)), 'UNDECLARED_FINE_COUNTRY');
  const targetCells = resolved.filter(r => r.cell.sourceCountryId === countryId).map(({cell, record, feature, seeds}) => ({
    province: provinces.get(cell.id)!, geometry: feature.geometry, administrativeParentKey: record.administrativeParentKey,
    previousParentId: record.previousParentId, seedParentIds: [...seeds].sort(ordered),
  })).sort((a, b) => ordered(a.province.provinceId, b.province.provinceId));
  requireBaseline(targetCells.length, 'EMPTY_TARGET');
  const nonTarget = bundle.records.filter(r => r.countryId !== countryId), ids = new Set(nonTarget.map(r => r.id));
  const nonTargetFine = fineCountryInputs.filter(f => f.countryId !== countryId);
  const preservation = {canonicalBundle: canonicalPin, nonTargetCountryIds: descriptor.countryOrder.filter(c => c !== countryId).sort(ordered),
    nonTargetCellIds: [...ids].sort(ordered), roots: {
      features: root(keyed(bundle.features.filter(f => ids.has(f.id)), f => f.id)), records: root(keyed(nonTarget, r => r.id)),
      parents: root({administrative: keyed(bundle.parents.administrative.filter(p => p.sourceCountryId !== countryId), p => p.parentKey),
        previous: keyed(bundle.parents.previous.filter(p => p.sourceCountryId !== countryId), p => p.oldTerritoryId)}),
      sources: root(keyed(nonTargetFine.map(f => ({countryId: f.countryId, sourceLock: f.sourceLock})), f => f.countryId)),
      hierarchy: root(keyed(nonTargetFine.map(f => ({countryId: f.countryId, hierarchy: f.hierarchy})), f => f.countryId)),
      names: root({regionNames: Object.fromEntries(Object.entries(bundle.regionNames ?? {}).filter(([k]) => !k.startsWith(`${countryId}:`)).sort(([a], [b]) => ordered(a, b))),
        states: keyed(metadata.states.filter(p => p.sourceCountryId !== countryId).map(p => ({id: p.stateId, names: p.names})), p => p.id),
        provinces: keyed(metadata.provinces.filter(p => p.sourceCountryId !== countryId).map(p => ({id: p.provinceId, names: p.names})), p => p.id),
        sourceRegions: keyed(metadata.sourceRegions.filter(p => p.sourceCountryId !== countryId).map(p => ({id: p.sourceRegionId, names: p.names})), p => p.id)}),
    }};
  const targetEnvelope = envelope(targetCells);
  const inputPins = [...reader.pins.values()].filter(p => !codePaths.has(p.path)).sort((a, b) => ordered(a.path, b.path));
  const codePins = [...reader.pins.values()].filter(p => codePaths.has(p.path)).sort((a, b) => ordered(a.path, b.path));
  reader.unchanged();
  return baselineSnapshotSchema.parse({schemaVersion: 'country-candidate-baseline-v1',
    base: sealBaselineRef({schemaVersion: 'country-candidate-base-ref-v1', catalogRef: ref, metadataRef: geography.metadataRef,
      catalogPointer: reader.get(catalogPointerPath), geographyPointer: reader.get(geographyPointerPath), index: reader.get(indexPath),
      descriptor: deliveryPin('catalog.json'), catalogManifest: deliveryPin('manifest.json'), provenance: deliveryPin('provenance.json'),
      canonicalBundle: canonicalPin, geographyManifest: geography.manifest, metadata: geoManifest.metadata, admission: geoManifest.admission,
      inputPins, codePins}), countryIds: [...descriptor.countryOrder].sort(ordered), fineCountryInputs,
    target: {countryId, cells: targetCells, envelope: targetEnvelope}, preservation});
};

export const assertCandidateBaselineCurrent: AssertCandidateBaselineCurrent = async ({workspaceRoot, snapshot}) => {
  const parsed = parse(baselineSnapshotSchema, snapshot, 'snapshot'), reader = new Reader(workspaceRoot);
  const {base} = parsed;
  const named = [base.catalogPointer, base.geographyPointer, base.index, base.descriptor, base.catalogManifest,
    base.provenance, base.canonicalBundle, base.geographyManifest, base.metadata, base.admission, ...base.inputPins, ...base.codePins];
  requireBaseline(base.catalogPointer.path === catalogPointerPath && base.geographyPointer.path === geographyPointerPath, 'ACTIVE_POINTER_PATHS');
  try {for (const p of named) reader.artifact(p); reader.unchanged();}
  catch (error) {
    if (error instanceof CandidateBaselineError) throw new CandidateBaselineError('STALE_BASELINE', error.message);
    throw error;
  }
};
