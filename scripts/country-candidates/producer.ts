import clipping from 'polygon-clipping';
import {z} from 'zod';
import {geometryMetadata, hashCanonical, normalizeGeometry} from '../prompt14-catalog-core.mjs';
import {buildCatalogTopology, territoryIdForAtom} from '../prompt14-catalog-topology.mjs';
import {CANONICAL_P0_VALIDATOR_POLICY as P0, validatePartitionCoverage, validatePolygonFeatureCollection} from '../prompt14-source-gate.mjs';
import {
  baselineSnapshotSchema, candidateAgainstSnapshotSchema, candidateEnvelopeSchema, candidateGeometrySchema,
  createCandidateLocalId, interpretedCountrySourceSchema,
  type CandidateBaselineSnapshot, type CandidateCell, type CountryGeometryCandidate,
} from './contracts';
import {geographyCountryIdSchema, geographyNamesSchema, type GeographyArtifact, type GeographyEvidence} from '../../src/lib/geography/state-province-contract';
import type {ProducerInput} from './interfaces';
import {CandidateRegistryError, checkedInputBytes, requireRegistry, samePin} from './registry';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';

type Geometry = CandidateCell['geometry'];
const ordered = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const mp = (g: Geometry): clipping.MultiPolygon => g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
const normalized = (g: unknown): Geometry => candidateGeometrySchema.parse(normalizeGeometry(candidateGeometrySchema.parse(g)));
const area = (p: clipping.MultiPolygon) => p.length ? geometryMetadata(normalized({type: 'MultiPolygon', coordinates: p})).area : 0;
const collection = (geometries: Geometry[]) => ({type: 'FeatureCollection', features: geometries.map(geometry => ({type: 'Feature', properties: {}, geometry}))});
const tolerance = (n: number) => Math.max(P0.coverageAbsoluteTolerance, n * P0.coverageRelativeTolerance);
const unique = <T extends string>(values: T[]): T[] => [...new Set(values)].sort(ordered);
const sourcePolicySchema = z.strictObject({schemaVersion: z.literal('country-source-partition-policy-v1'),
  countryId: geographyCountryIdSchema, allowSourceFreeResiduals: z.boolean()});
export function readSourcePartitionPolicy(input: Pick<ProducerInput, 'request' | 'inputs'>, policy: GeographyArtifact) {
  requireRegistry(input.request.inputs.some(p => samePin(p, policy)), 'PIN_MISMATCH', 'Source partition policy is not a declared input');
  try {
    const result = sourcePolicySchema.parse(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(checkedInputBytes(input.inputs, policy))));
    requireRegistry(result.countryId === input.request.countryId, 'UNSUPPORTED_PROFILE', 'Source partition policy belongs to another country');
    return result;
  } catch (error) {
    if (error instanceof CandidateRegistryError) throw error;
    throw new CandidateRegistryError('UNSUPPORTED_PROFILE', 'Malformed pinned source partition policy');
  }
}
export function mergeProducerPins(...groups: readonly GeographyArtifact[][]) {
  const pins = new Map<string, GeographyArtifact>();
  for (const p of groups.flat()) {
    requireRegistry(!pins.has(p.path) || samePin(pins.get(p.path)!, p), 'PIN_MISMATCH', `Conflicting producer pin: ${p.path}`);
    pins.set(p.path, p);
  }
  return [...pins.values()].sort((a, b) => ordered(a.path, b.path));
}
function requireValidity(geometries: Geometry[], label: string) {
  const result = validatePolygonFeatureCollection(collection(geometries), label, P0 as unknown as Parameters<typeof validatePolygonFeatureCollection>[2]);
  requireRegistry(result.pass, 'VERIFICATION_FAILED', `${label}: ${result.errors.slice(0, 3).join('; ')}`);
}
export function candidateIntersectionArea(a: Geometry, b: Geometry): number {return area(clipping.intersection(mp(a), mp(b)));}

/** Every strictly positive intersection and its full existing previous/seed closure; never nearest ID. */
export function candidatePredecessors(geometry: Geometry, snapshot: CandidateBaselineSnapshot) {
  const preceding = snapshot.target.cells.map(old => ({old, intersection: candidateIntersectionArea(geometry, old.geometry)})).filter(p => p.intersection > 0);
  requireRegistry(preceding.length > 0, 'VERIFICATION_FAILED', 'Candidate has no positive-area current predecessor');
  const coveredArea = preceding.reduce((n, p) => n + p.intersection, 0), ownArea = geometryMetadata(geometry).area;
  requireRegistry(Math.abs(coveredArea - ownArea) <= tolerance(ownArea), 'VERIFICATION_FAILED', 'Predecessor intersections do not account for the complete candidate');
  return {
    predecessors: preceding.map(p => ({baselineCellId: p.old.province.provinceId, intersectionAreaDegrees2: p.intersection}))
      .sort((a, b) => ordered(a.baselineCellId, b.baselineCellId)),
    previousParentIds: unique(preceding.map(p => p.old.previousParentId)),
    seedParentIds: unique(preceding.flatMap(p => p.old.seedParentIds)),
  };
}
export function candidateBoundaryLengthKm(lines: [number, number][][]): number {
  const rad = Math.PI / 180;
  return lines.reduce((total, line) => total + line.slice(1).reduce((n, b, i) => {
    const a = line[i], h = Math.sin((b[1] - a[1]) * rad / 2) ** 2
      + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin((b[0] - a[0]) * rad / 2) ** 2;
    return n + 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
  }, 0), 0);
}
export function buildCandidateLocalTopology(cells: CandidateCell[], envelope: Geometry, countryId: string): CountryGeometryCandidate['localTopology'] {
  const atoms = cells.map(c => ({canonicalAtomKey: c.localId, geometry: c.geometry, identity: {sourceCountryId: countryId}}));
  const local = new Map(atoms.map(a => [territoryIdForAtom(a.canonicalAtomKey), a.canonicalAtomKey]));
  const topology = buildCatalogTopology(atoms, {type: 'FeatureCollection', features: [{type: 'Feature', properties: {countryId}, geometry: envelope}]});
  const edges = topology.edges.map(e => {
    const leftLocalId = local.get(e.leftTerritoryId)!, rightLocalId = e.rightTerritoryId === null ? null : local.get(e.rightTerritoryId)!;
    requireRegistry(leftLocalId && (e.rightTerritoryId === null || rightLocalId), 'VERIFICATION_FAILED', 'Unmapped local topology endpoint');
    const geometry = {type: 'MultiLineString' as const, coordinates: [e.geometry.coordinates as [number, number][]]};
    return {localEdgeId: `${countryId}:edge:${hashCanonical('prompt22-country-local-edge-v1', {countryId, leftLocalId, rightLocalId, geometry})}`,
      leftLocalId, rightLocalId, geometry, lengthKm: candidateBoundaryLengthKm(geometry.coordinates)};
  }).sort((a, b) => ordered(a.localEdgeId, b.localEdgeId));
  return {scope: 'country-local', status: 'producer-checked', edges,
    adjacency: cells.map(c => ({localId: c.localId,
      neighborLocalIds: unique(topology.adjacency[territoryIdForAtom(c.localId)].map((id: string) => local.get(id)!))}))};
}

/** Pure, finite disjoint-source profile. No source repair, extrapolation, live games, IO or global IDs. */
export function produceCountryGeometryCandidate(input: ProducerInput, options: {policy: GeographyArtifact}): CountryGeometryCandidate {
  try {
    requireRegistry(input.request.mode === 'generate', 'UNSUPPORTED_PROFILE', 'This source producer supports generate; verified replay is not configured');
    const snapshot = baselineSnapshotSchema.parse(input.snapshot), interpreted = interpretedCountrySourceSchema.parse(input.interpreted);
    requireRegistry(input.request.countryId === snapshot.target.countryId && interpreted.countryId === input.request.countryId,
      'INVALID_REQUEST', 'Producer country/snapshot/source mismatch');
    input.request.inputs.forEach(p => checkedInputBytes(input.inputs, p));
    const partitionPolicy = readSourcePartitionPolicy(input, options.policy);
    const policyCode = snapshot.base.codePins.find(p => p.path === 'scripts/prompt14-source-gate.mjs');
    requireRegistry(policyCode, 'PIN_MISMATCH', 'Pin the existing canonical P0 numeric policy');
    const envelope = normalized(snapshot.target.envelope), oldGeometry = snapshot.target.cells.map(c => normalized(c.geometry));
    requireValidity([envelope, ...oldGeometry], 'current predecessor geometry');
    const baselineCoverage = validatePartitionCoverage(envelope, oldGeometry, P0 as unknown as Parameters<typeof validatePartitionCoverage>[2]);
    requireRegistry(baselineCoverage.pass, 'VERIFICATION_FAILED', 'Current predecessor envelope has a gap/overlap/outside area');
    const seen = new Set<string>();
    const source = interpreted.features.map(f => {
      const key = canonicalStringify({source: f.source, componentHash: f.componentHash});
      requireRegistry(!seen.has(key), 'VERIFICATION_FAILED', 'Duplicate original source component'); seen.add(key);
      requireRegistry(input.request.inputs.some(p => samePin(p, f.source.artifact)), 'PIN_MISMATCH', 'Original source artifact is not an input');
      return {...f, geometry: normalized(f.geometry)};
    }).sort((a, b) => ordered(canonicalStringify({source: a.source, hash: a.componentHash}), canonicalStringify({source: b.source, hash: b.componentHash})));
    requireValidity(source.map(f => f.geometry), 'original normalized source components');
    const cells: CandidateCell[] = [], limits = [...interpreted.limitations];
    const basis: GeographyEvidence = {artifact: snapshot.base.canonicalBundle, locator: `country:${input.request.countryId}`, method: 'exact-current-envelope-source-partition'};
    for (const f of source) {
      const clipped = clipping.intersection(mp(f.geometry), mp(envelope));
      requireRegistry(clipped.length > 0 && area(clipped) > 0, 'UNSUPPORTED_PROFILE', `Source component has no land inside the target envelope: ${f.source.sourceFeatureId}/${f.componentHash}`);
      const outside = area(clipping.difference(mp(f.geometry), mp(envelope)));
      if (outside > 0) limits.push(`Clipped source ${f.source.sourceFeatureId}/${f.componentHash}: outside-envelope area=${outside} degrees squared.`);
      for (const component of clipped) {
        const geometry = normalized({type: 'Polygon', coordinates: component});
        requireRegistry(cells.every(c => candidateIntersectionArea(geometry, c.geometry) === 0), 'UNSUPPORTED_PROFILE', 'Positive-area source overlap requires a separately evidenced arrangement profile');
        const sourceComponents = [{source: f.source, componentHash: f.componentHash}];
        cells.push({localId: createCandidateLocalId(input.request.countryId, sourceComponents, geometry), geometry, sourceComponents,
          sourceCountryId: input.request.countryId, names: f.names, precision: 'fine',
          geometryStatus: canonicalStringify(geometry) === canonicalStringify(f.geometry) ? 'source-exact' : 'game-adjusted',
          sources: [f.source], evidence: [basis], parentEvidence: f.parent.evidence,
          ...(f.parent.status === 'verified' ? {parentStatus: 'verified' as const, stateId: f.parent.stateId, unassignedReason: null}
            : {parentStatus: 'unassigned' as const, stateId: null, unassignedReason: f.parent.reason}),
          ...candidatePredecessors(geometry, snapshot), residualReason: null});
      }
    }
    const sourceUnion = clipping.union(mp(cells[0].geometry), ...cells.slice(1).map(c => mp(c.geometry)));
    const residual = clipping.difference(mp(envelope), sourceUnion);
    requireRegistry(partitionPolicy.allowSourceFreeResiduals || residual.length === 0, 'UNSUPPORTED_PROFILE', 'This profile does not authorize explicit source-free envelope residuals');
    const residualReason = 'Current envelope land not covered by the adopted source; preserve exact land as source-free with official parent unconfirmed.';
    for (const component of residual) {
      const geometry = normalized({type: 'Polygon', coordinates: component}), localId = createCandidateLocalId(input.request.countryId, [], geometry);
      const names = geographyNamesSchema.parse({displayName: `${input.request.countryId} source-free fragment ${localId.slice(-12)}`,
        displayBasis: 'derived', displayEvidence: [basis], sourceName: null, nameKo: null, nameEn: null, aliases: []});
      cells.push({localId, geometry, sourceComponents: [], sourceCountryId: input.request.countryId, names,
        precision: 'residual', geometryStatus: 'source-free', sources: [], evidence: [basis], parentEvidence: [basis],
        parentStatus: 'unassigned', stateId: null, unassignedReason: residualReason, residualReason, ...candidatePredecessors(geometry, snapshot)});
    }
    cells.sort((a, b) => ordered(a.localId, b.localId));
    requireValidity(cells.map(c => c.geometry), 'generated candidate cells');
    const coverage = validatePartitionCoverage(envelope, cells.map(c => c.geometry), P0 as unknown as Parameters<typeof validatePartitionCoverage>[2]);
    requireRegistry(coverage.pass, 'VERIFICATION_FAILED', `Candidate envelope accounting failed: ${JSON.stringify(coverage)}`);
    const candidate = candidateEnvelopeSchema.parse({schemaVersion: 'country-geometry-candidate-v1',
      countryId: input.request.countryId, base: snapshot.base, adapter: input.request.adapter, mode: 'generate',
      identityPolicy: 'prompt22-country-local-cell-v1', cells, localTopology: buildCandidateLocalTopology(cells, envelope, input.request.countryId),
      areaAccounting: {policy: {policyId: P0.version, policyCode, areaUnit: 'longitude-latitude-degrees-squared',
        absoluteAreaTolerance: P0.coverageAbsoluteTolerance, relativeAreaTolerance: P0.coverageRelativeTolerance,
        predecessorRule: 'all-strictly-positive-area-intersections'},
        envelopeArea: geometryMetadata(envelope).area, sumCellArea: cells.reduce((n, c) => n + geometryMetadata(c.geometry).area, 0),
        unionArea: coverage.unionArea, missingArea: coverage.gapArea, overlapArea: coverage.overlapArea, outsideArea: coverage.outOfCountryArea,
        sourceFreeArea: cells.filter(c => c.geometryStatus === 'source-free').reduce((n, c) => n + geometryMetadata(c.geometry).area, 0),
        ledger: cells.filter(c => c.geometryStatus === 'source-free').map(c => ({localId: c.localId, area: geometryMetadata(c.geometry).area, reason: c.residualReason!,
          evidence: [basis, {artifact: options.policy, locator: 'allowSourceFreeResiduals', method: 'explicit-pinned-source-partition-policy'}]}))},
      inputPins: mergeProducerPins(snapshot.base.inputPins, input.request.inputs, [snapshot.base.canonicalBundle]), codePins: snapshot.base.codePins,
      limitations: [...limits, 'Producer checked local geometry only; independent artifact verification and global integration remain required.'],
      integrationStatus: 'integration-pending', globalOrdinalsAssigned: false, runtimePublication: false});
    candidateAgainstSnapshotSchema.parse({snapshot, candidate});
    return candidate;
  } catch (error) {
    if (error instanceof CandidateRegistryError) throw error;
    throw new CandidateRegistryError('VERIFICATION_FAILED', `Source candidate generation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
