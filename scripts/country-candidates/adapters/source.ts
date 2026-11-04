import {adapterDescriptorSchema, interpretedCountrySourceSchema, type AdapterDescriptor} from '../contracts';
import type {CountryGeometryAdapter, InterpretationInput} from '../interfaces';
import {produceCountryGeometryCandidate, readSourcePartitionPolicy} from '../producer';
import {CANDIDATE_PRODUCER_CODE_PATHS} from '../producer-code';
import {requireRegistry, samePin} from '../registry';
import {CANONICAL_P0_VALIDATOR_POLICY as P0} from '../../prompt14-source-gate.mjs';
import {hashCanonical} from '../../prompt14-catalog-core.mjs';
import type {GeographyArtifact} from '../../../src/lib/geography/state-province-contract';

/** Explicit profile binding. Synthetic interpreters/registrations must remain in test-only modules. */
export function createSourceGeometryAdapter(options: {
  descriptor: AdapterDescriptor; interpret: CountryGeometryAdapter['interpret']; policy: GeographyArtifact;
}): CountryGeometryAdapter {
  const descriptor = adapterDescriptorSchema.parse(options.descriptor);
  for (const profile of descriptor.profiles) {
    requireRegistry(profile.inputPins.some(p => samePin(p, options.policy)), 'PIN_MISMATCH', 'Profile must pin its explicit source-free partition policy');
    requireRegistry(profile.supportedModes.every(m => m === 'generate' || m === 'interpret') && profile.supportedModes.includes('generate'),
      'UNSUPPORTED_PROFILE', 'Source partition profiles support generate/interpret; independently verified replay must be bound separately');
    requireRegistry(CANDIDATE_PRODUCER_CODE_PATHS.every(path => profile.codePins.some(p => p.path === path)), 'PIN_MISMATCH', 'Missing common source producer code pins');
    for (const [name, version] of [['polygon-clipping', P0.clipping.version], ['jsts', P0.validator.version]]) {
      requireRegistry(profile.requirements.some(r => r.kind === 'node-package' && r.name === name && r.version === version),
        'UNSUPPORTED_PROFILE', `Declare the fixed source geometry dependency: ${name}@${version}`);
    }
    // Idempotent identity of the declared profile facts, dependencies and configuration bytes.
    profile.sourcePartitionPolicy = options.policy;
    const {version, ...identity} = profile; void version;
    profile.version = hashCanonical('prompt22-source-partition-profile-v1', {countryId: descriptor.countryId, policy: options.policy, profile: identity});
  }
  const interpret = async (input: InterpretationInput) => {
    readSourcePartitionPolicy(input, options.policy);
    const result = interpretedCountrySourceSchema.parse(await options.interpret(input));
    const profile = descriptor.profiles.find(p => p.profileId === input.request.adapter.profileId && p.version === input.request.adapter.profileVersion);
    requireRegistry(profile && result.countryId === descriptor.countryId, 'UNSUPPORTED_PROFILE', 'Wrong source profile or country');
    const featureCount = new Set(result.features.map(f => JSON.stringify([f.source.sourceId, f.source.sourceFeatureId]))).size;
    requireRegistry(profile.expectedFeatureCount === null || profile.expectedFeatureCount === featureCount, 'UNSUPPORTED_PROFILE', 'Original source feature count changed');
    return result;
  };
  return {descriptor, interpret, async produce(input) {
    return produceCountryGeometryCandidate(input, {policy: options.policy});
  }};
}
