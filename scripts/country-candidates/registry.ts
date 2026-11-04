import {z} from 'zod';
import {createHash} from 'node:crypto';
import {
  adapterDescriptorSchema, baselineRefSchema, candidateEnvelopeSchema, candidateRequestSchema,
  interpretedCountrySourceSchema, type AdapterDescriptor, type CandidateRequest,
} from './contracts';
import {CANDIDATE_ERROR_EXIT_CODES, type CandidateErrorCode, type CandidateRegistryContext,
  type CountryGeometryAdapter, type CountryGeometryRegistry, type PinnedBytes, type InterpretationInput, type ProducerInput} from './interfaces';
import {geographyCountryIdSchema, type GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';

export class CandidateRegistryError extends Error {
  readonly exitCode: number;
  constructor(readonly code: CandidateErrorCode, message: string) {
    super(message); this.name = 'CandidateRegistryError'; this.exitCode = CANDIDATE_ERROR_EXIT_CODES[code];
  }
}
export function requireRegistry(condition: unknown, code: CandidateErrorCode, message: string): asserts condition {
  if (!condition) throw new CandidateRegistryError(code, message);
}
export const samePin = (a: GeographyArtifact, b: GeographyArtifact) => a.path === b.path && a.sha256 === b.sha256 && a.byteLength === b.byteLength;
export function checkedInputBytes(inputs: PinnedBytes, expected: GeographyArtifact): Uint8Array {
  const supplied = inputs.get(expected.path);
  requireRegistry(supplied, 'INPUT_MISSING', `Missing supplied bytes: ${expected.path}`);
  requireRegistry(samePin(supplied.pin, expected) && supplied.bytes.byteLength === expected.byteLength && createHash('sha256').update(supplied.bytes).digest('hex') === expected.sha256,
    'PIN_MISMATCH', `Supplied bytes changed: ${expected.path}`);
  return supplied.bytes;
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {Object.values(value).forEach(freeze); Object.freeze(value);}
  return value;
}
const same = (a: unknown, b: unknown) => canonicalStringify(a) === canonicalStringify(b);
const runtimeSchema = z.array(z.strictObject({kind: z.enum(['executable', 'node-package', 'python-package']),
  name: z.string().min(1), version: z.string().min(1)}));
export type RegistryRuntimeInventory = z.infer<typeof runtimeSchema>;
const contextSchema = z.object({base: baselineRefSchema,
  countryIds: z.array(geographyCountryIdSchema).min(1), target: z.object({countryId: geographyCountryIdSchema})});

/** No imports of generators, process probes, filesystem operations, global registries or IO callbacks. */
export function createCountryGeometryRegistry(options: {runtime?: RegistryRuntimeInventory} = {}): CountryGeometryRegistry {
  const parsedRuntime = runtimeSchema.safeParse(options.runtime ?? []);
  requireRegistry(parsedRuntime.success, 'INVALID_REQUEST', 'Malformed runtime inventory');
  const runtime = new Map(parsedRuntime.data.map(r => [`${r.kind}:${r.name}`, r.version]));
  requireRegistry(runtime.size === parsedRuntime.data.length, 'INVALID_REQUEST', 'Duplicate runtime capability');
  const byCountry = new Map<string, CountryGeometryAdapter>(), adapterIds = new Set<string>();

  function validateSelection(raw: CandidateRequest, rawContext: CandidateRegistryContext) {
    const requestResult = candidateRequestSchema.safeParse(raw), contextResult = contextSchema.safeParse(rawContext);
    requireRegistry(requestResult.success && contextResult.success, 'INVALID_REQUEST', 'Malformed request or baseline identity');
    const request = requestResult.data, context = contextResult.data;
    requireRegistry(new Set(context.countryIds).size === context.countryIds.length, 'INVALID_REQUEST', 'Duplicate catalog country');
    requireRegistry(context.countryIds.includes(request.countryId), 'UNREGISTERED_COUNTRY', `Country is not in the baseline: ${request.countryId}`);
    requireRegistry(context.target.countryId === request.countryId, 'INVALID_REQUEST', 'Request and snapshot target differ');
    const adapter = byCountry.get(request.countryId);
    requireRegistry(adapter, 'UNREGISTERED_COUNTRY', `No geometry adapter registered: ${request.countryId}`);
    const descriptor = adapter.descriptor, ref = request.adapter;
    requireRegistry(ref.adapterId === descriptor.adapterId && ref.adapterVersion === descriptor.version, 'UNSUPPORTED_PROFILE', 'Adapter identity/version mismatch');
    const profile = descriptor.profiles.find(p => p.profileId === ref.profileId && p.version === ref.profileVersion);
    requireRegistry(profile, 'UNSUPPORTED_PROFILE', 'Unregistered profile/version');
    requireRegistry(profile.supportedModes.includes(request.mode) && profile.scenarioDates.includes(request.scenarioDate), 'UNSUPPORTED_PROFILE', 'Unsupported mode or scenario date');
    requireRegistry(profile.sourceLocks.some(p => samePin(p, request.sourceLock)) && profile.hierarchies.some(p => samePin(p, request.hierarchy)),
      'UNSUPPORTED_PROFILE', 'Source-lock/hierarchy belongs to another profile or country');
    for (const p of [request.sourceLock, request.hierarchy, ...profile.inputPins]) {
      requireRegistry(request.inputs.some(q => samePin(p, q)), 'PIN_MISMATCH', `Missing/changed request input: ${p.path}`);
    }
    requireRegistry(request.inputs.every(p => profile.inputPins.some(q => samePin(p, q))), 'UNSUPPORTED_PROFILE', 'Request contains undeclared/other-country profile data');
    for (const p of profile.codePins) requireRegistry(context.base.codePins.some(q => samePin(p, q)), 'PIN_MISMATCH', `Unpinned adapter code: ${p.path}`);
    for (const requirement of profile.requirements) {
      const version = runtime.get(`${requirement.kind}:${requirement.name}`);
      requireRegistry(version !== undefined && (requirement.version === null || requirement.version === version),
        'UNSUPPORTED_PROFILE', `Missing/incompatible runtime capability: ${requirement.kind}:${requirement.name}`);
    }
    return {request, context, adapter, profile};
  }

  return Object.freeze({
    register(adapter: CountryGeometryAdapter) {
      requireRegistry(adapter && typeof adapter.interpret === 'function' && typeof adapter.produce === 'function', 'INVALID_REQUEST', 'Adapter needs interpret and produce functions');
      const result = adapterDescriptorSchema.safeParse(adapter.descriptor);
      requireRegistry(result.success, 'INVALID_REQUEST', 'Malformed adapter/profile descriptor');
      const descriptor: AdapterDescriptor = freeze(result.data);
      requireRegistry(!byCountry.has(descriptor.countryId) && !adapterIds.has(descriptor.adapterId), 'DUPLICATE_ADAPTER', 'Country or adapter ID already registered');
      for (const profile of descriptor.profiles) {
        const evidence = [...profile.sourceLocks, ...profile.hierarchies, ...profile.licenseEvidence.map(e => e.artifact),
          ...(profile.sourcePartitionPolicy ? [profile.sourcePartitionPolicy] : [])];
        const all = [...profile.inputPins, ...profile.codePins, ...evidence];
        const pins = new Map<string, GeographyArtifact>();
        for (const p of all) {
          requireRegistry(!pins.has(p.path) || samePin(pins.get(p.path)!, p), 'PIN_MISMATCH', `Conflicting profile pin: ${p.path}`);
          pins.set(p.path, p);
        }
        for (const p of evidence) {
          requireRegistry(profile.inputPins.some(q => samePin(p, q)), 'INVALID_REQUEST', 'Profile evidence/locks must be declared inputs');
        }
        requireRegistry(!profile.inputPins.some(p => profile.codePins.some(q => q.path === p.path)), 'INVALID_REQUEST', 'Code and data pins must be separated');
      }
      // Capture callbacks and a schema-cloned/frozen descriptor; later caller mutation cannot change registration.
      const registered = Object.freeze({descriptor, interpret: adapter.interpret.bind(adapter), produce: adapter.produce.bind(adapter)});
      byCountry.set(descriptor.countryId, registered); adapterIds.add(descriptor.adapterId);
    },
    select(raw: CandidateRequest, rawContext: CandidateRegistryContext) {
      const selected = validateSelection(raw, rawContext);
      const guard = (request: CandidateRequest, snapshot: CandidateRegistryContext, inputs: PinnedBytes) => {
        requireRegistry(same(request, selected.request), 'INVALID_REQUEST', 'Selected request was changed before execution');
        requireRegistry(snapshot.base.contentRoot === selected.context.base.contentRoot, 'STALE_BASELINE', 'Selected baseline changed before execution');
        validateSelection(request, snapshot);
        request.inputs.forEach(p => checkedInputBytes(inputs, p));
      };
      return Object.freeze({descriptor: selected.adapter.descriptor,
        async interpret(input: InterpretationInput) {
          guard(input.request, input.snapshot, input.inputs);
          const result = interpretedCountrySourceSchema.safeParse(await selected.adapter.interpret(input));
          requireRegistry(result.success && result.data.countryId === selected.request.countryId, 'VERIFICATION_FAILED', 'Adapter returned malformed/wrong-country interpretation');
          requireRegistry(result.data.features.every(f => selected.profile.sourceIds.includes(f.source.sourceId) && selected.profile.inputPins.some(p => samePin(p, f.source.artifact))),
            'VERIFICATION_FAILED', 'Adapter returned undeclared source identity');
          return result.data;
        },
        async produce(input: ProducerInput) {
          guard(input.request, input.snapshot, input.inputs);
          requireRegistry(selected.request.mode !== 'interpret', 'UNSUPPORTED_PROFILE', 'Interpret-only selection cannot produce a geometry candidate');
          const result = candidateEnvelopeSchema.safeParse(await selected.adapter.produce(input));
          requireRegistry(result.success && result.data.countryId === selected.request.countryId && same(result.data.base, selected.context.base)
            && same(result.data.adapter, selected.request.adapter) && result.data.mode === selected.request.mode,
          'VERIFICATION_FAILED', 'Adapter returned a malformed/wrong-country/base/profile candidate');
          return result.data;
        },
      });
    },
  });
}
