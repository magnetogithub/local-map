import {z} from 'zod';
import {adapterDescriptorSchema, candidateGeometrySchema, interpretedCountrySourceSchema, type AdapterDescriptor} from '../contracts';
import {checkedInputBytes, createCountryGeometryRegistry, requireRegistry, samePin, CandidateRegistryError,
  type RegistryRuntimeInventory} from '../registry';
import type {CountryGeometryAdapter, PinnedBytes} from '../interfaces';
import {geographyArtifactSchema as artifact, stateIdSchema, type GeographyArtifact} from '../../../src/lib/geography/state-province-contract';
import {canonicalSerialize, canonicalStringify} from '../../../src/lib/world/canonical-serializer';
import {sha256Hex} from '../../../src/lib/world/sha256';
import {evidenceAt, parentSource, sourceNames} from '../../geography/country-adapters';
import type {GeographyProducerInput} from '../../geography/current-input';

const sourceLockSchema = z.object({countryId: z.string(), normalizedCrs: z.literal('EPSG:4326'), normalizedInput: artifact,
  sources: z.array(z.object({sourceId: z.string(), version: z.string(), artifact,
    adminLevel: z.number().int().nullable(), originalCrs: z.string(), temporalCoverage: z.string(), scenarioDateCaveat: z.string(),
    license: z.object({name: z.string(), redistributionAllowed: z.literal(true)})})).length(1),
  preprocessing: z.object({description: z.string(), code: z.array(artifact)})});
const hierarchySchema = z.object({countryId: z.string(), artifacts: z.array(artifact).optional(),
  floatingPrecisionExceptions: artifact.optional(), sourceAdmin1: z.object({metadata: artifact.optional()}).optional()});
const rawSchema = z.object({type: z.literal('FeatureCollection'), features: z.array(z.object({
  properties: z.record(z.string(), z.unknown()), geometry: z.unknown(),
})).min(1)});
function jsonInput(inputs: PinnedBytes, pin: GeographyArtifact): unknown {
  try {return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(checkedInputBytes(inputs, pin)));}
  catch (error) {
    if (error instanceof CandidateRegistryError) throw error;
    throw new CandidateRegistryError('INVALID_REQUEST', `Invalid UTF-8 JSON: ${pin.path}`);
  }
}
function uniquePins(values: GeographyArtifact[]) {
  const result = new Map<string, GeographyArtifact>();
  for (const value of values) {
    const p = artifact.parse(value), old = result.get(p.path);
    requireRegistry(!old || samePin(old, p), 'PIN_MISMATCH', `Conflicting binding pin: ${p.path}`);
    result.set(p.path, p);
  }
  return [...result.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export type MetadataAdapterBinding = Readonly<{
  // Already explicitly read/verified by the existing offline metadata reader. No implicit reads here.
  metadata: GeographyProducerInput; inputs: PinnedBytes; codePins: GeographyArtifact[];
}>;
export const METADATA_ADAPTER_CODE_PATHS = Object.freeze(['scripts/country-candidates/registry.ts',
  'scripts/country-candidates/adapters/metadata.ts', 'scripts/country-candidates/contracts.ts', 'scripts/country-candidates/interfaces.ts']);

/** Explicit, in-memory registration factory. It never opens files, probes runtimes or invokes producers. */
export function createMetadataGeometryAdapters(binding: MetadataAdapterBinding): CountryGeometryAdapter[] {
  const {metadata, inputs} = binding;
  requireRegistry(METADATA_ADAPTER_CODE_PATHS.every(path => binding.codePins.some(p => p.path === path)),
    'INVALID_REQUEST', 'Pin all registry/metadata bridge contract code before binding');
  const packageLockPin = metadata.codePins.find(p => p.path === 'package-lock.json');
  requireRegistry(packageLockPin, 'PIN_MISMATCH', 'Metadata must pin the package lock');
  const packages = z.object({packages: z.record(z.string(), z.object({version: z.string().optional()}))})
    .safeParse(jsonInput(inputs, packageLockPin));
  const zodVersion = packages.success && packages.data.packages['node_modules/zod']?.version;
  requireRegistry(zodVersion, 'UNSUPPORTED_PROFILE', 'Pinned package lock has no zod runtime version');
  return [...metadata.fineProfiles.values()].sort((a, b) => a.countryId < b.countryId ? -1 : 1).map(fine => {
    const lockResult = sourceLockSchema.safeParse(jsonInput(inputs, fine.lock));
    const hierarchyResult = hierarchySchema.safeParse(jsonInput(inputs, fine.hierarchy));
    requireRegistry(lockResult.success && hierarchyResult.success, 'UNSUPPORTED_PROFILE', 'Unsupported adopted source-lock/hierarchy shape');
    const lock = lockResult.data, hierarchy = hierarchyResult.data, source = lock.sources[0];
    requireRegistry(lock.countryId === fine.countryId && hierarchy.countryId === fine.countryId && metadata.descriptor.countryOrder.includes(fine.countryId),
      'UNSUPPORTED_PROFILE', 'Adopted source/hierarchy country is not registered or does not match');
    requireRegistry(source.sourceId === fine.sourceId && source.version === fine.sourceVersion && samePin(source.artifact, fine.raw) && samePin(lock.normalizedInput, fine.normalized),
      'PIN_MISMATCH', 'Adopted source profile disagrees with checked metadata');
    const dataPins = uniquePins([fine.lock, fine.hierarchy, fine.raw, fine.normalized, fine.macroArtifact,
      ...(hierarchy.artifacts ?? []), ...(hierarchy.floatingPrecisionExceptions ? [hierarchy.floatingPrecisionExceptions] : []),
      ...(hierarchy.sourceAdmin1?.metadata ? [hierarchy.sourceAdmin1.metadata] : [])]);
    requireRegistry(dataPins.every(p => metadata.inputPins.some(q => samePin(p, q))), 'PIN_MISMATCH', 'Profile data was not checked by the metadata reader');
    const descriptor: AdapterDescriptor = adapterDescriptorSchema.parse({
      adapterId: `adopted-metadata-${fine.countryId}`, version: '1', countryId: fine.countryId,
      profiles: [{profileId: source.sourceId, version: fine.lock.sha256, scenarioDates: [metadata.scenarioDate], sourceIds: [source.sourceId],
        sourceLocks: [fine.lock], hierarchies: [fine.hierarchy], inputPins: dataPins,
        codePins: uniquePins([...metadata.codePins, ...lock.preprocessing.code, ...binding.codePins]), supportedModes: ['interpret'],
        expectedFeatureCount: fine.rawFeatures.size, sourceVintage: source.temporalCoverage,
        licenseEvidence: [evidenceAt(fine.lock, 'sources[0].license', 'already-adopted-source-license')],
        limitations: [
          'Interpretation of adopted raw components and existing metadata hierarchy only; no geometry candidate generation/replay/publication.',
          `Country crosswalk: raw shapeGroup=${fine.countryId}; source adminLevel=${source.adminLevel ?? 'unconfirmed'}.`,
          ...((`Original CRS: ${source.originalCrs}`.match(/[\s\S]{1,500}/g) ?? []).map(s => s.trim()).filter(Boolean)),
          `Preprocessing and coordinates policy: ${fine.lock.path}#preprocessing; source version is fixed by this lock.`,
          'Original source licensing and temporal caveats are retained from pinned local evidence; no new source adoption is implied.',
          ...((source.scenarioDateCaveat.match(/[\s\S]{1,500}/g) ?? []).map(s => s.trim()).filter(Boolean)),
        ], requirements: [{kind: 'executable', name: 'node', version: null}, {kind: 'node-package', name: 'zod', version: zodVersion}],
      }],
    });
    return {descriptor,
      async interpret(input) {
        requireRegistry(input.request.countryId === fine.countryId && samePin(input.request.sourceLock, fine.lock) && samePin(input.request.hierarchy, fine.hierarchy),
          'UNSUPPORTED_PROFILE', 'Wrong country/source-lock/hierarchy for adopted metadata bridge');
        requireRegistry(canonicalStringify(input.snapshot.base.catalogRef) === canonicalStringify(metadata.catalog.ref)
          && samePin(input.snapshot.base.canonicalBundle, metadata.bundle), 'STALE_BASELINE', 'Metadata bridge belongs to a different canonical baseline');
        dataPins.forEach(p => checkedInputBytes(input.inputs, p));
        const rawResult = rawSchema.safeParse(jsonInput(input.inputs, fine.raw));
        requireRegistry(rawResult.success && rawResult.data.features.length === fine.rawFeatures.size, 'UNSUPPORTED_PROFILE', 'Adopted raw feature count/schema changed');
        const seen = new Set<string>();
        const features = rawResult.data.features.flatMap(feature => {
          const id = String(feature.properties.shapeID), known = fine.rawFeatures.get(id);
          requireRegistry(!seen.has(id) && known && feature.properties.shapeGroup === fine.countryId && known.shapeName === feature.properties.shapeName
            && (source.adminLevel === null || feature.properties.shapeType === `ADM${source.adminLevel}`),
            'UNSUPPORTED_PROFILE', 'Wrong-country/unknown/duplicate adopted raw feature');
          seen.add(id);
          const sourceRef = {sourceId: fine.sourceId, sourceFeatureId: id, sourceVersion: fine.sourceVersion, artifact: fine.raw,
            temporalStatus: 'source-vintage-only', temporalNotes: ['Pinned source vintage; exact scenario-date status is not certified. See source-lock evidence.']};
          const rawEvidence = [evidenceAt(fine.raw, `shapeID:${id}`, 'pinned-source-name')];
          const assignment = fine.assignments.get(id);
          const parents = assignment ? metadata.parents.filter(p => p.sourceCountryId === fine.countryId && p.kind === 'administrative' && p.macroId === assignment.macroId) : [];
          requireRegistry(parents.length <= 1, 'UNSUPPORTED_PROFILE', 'Ambiguous admitted State for source hierarchy');
          const parentEvidence = [evidenceAt(fine.hierarchy, `sourceFeatureId:${id}`, assignment?.method ?? 'explicit-unresolved-parent')];
          let parent;
          if (assignment && parents[0]) {
            const admitted = parentSource(metadata, parents[0]);
            parent = {status: 'verified' as const, stateId: stateIdSchema.parse(parents[0].parentKey), evidence: [...parentEvidence, ...admitted.evidence]};
          } else {
            requireRegistry(assignment || fine.unresolved.has(id), 'UNSUPPORTED_PROFILE', 'Missing source hierarchy classification');
            parent = {status: 'unassigned' as const, stateId: null,
              reason: assignment ? 'Known source macro has no admitted State in this catalog.' : 'Source hierarchy explicitly leaves the official parent unconfirmed.', evidence: parentEvidence};
          }
          const geometry = candidateGeometrySchema.parse(feature.geometry);
          const parts = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
          return parts.map(coordinates => ({source: sourceRef,
            componentHash: sha256Hex(canonicalSerialize({namespace: 'prompt22-raw-source-component-v1', coordinates})),
            geometry: {type: 'Polygon' as const, coordinates},
            names: sourceNames(feature.properties.shapeName, rawEvidence, `${fine.countryId} source ${id}`, feature.properties), parent}));
        });
        return interpretedCountrySourceSchema.parse({countryId: fine.countryId, features, limitations: descriptor.profiles[0].limitations});
      },
      async produce() {throw new CandidateRegistryError('UNSUPPORTED_PROFILE', 'This adopted metadata adapter supports interpretation only');},
    };
  });
}

export function createMetadataGeometryRegistry(binding: MetadataAdapterBinding, runtime: RegistryRuntimeInventory) {
  const registry = createCountryGeometryRegistry({runtime});
  createMetadataGeometryAdapters(binding).forEach(adapter => registry.register(adapter));
  return registry;
}
