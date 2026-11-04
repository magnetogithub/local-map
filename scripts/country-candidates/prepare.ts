import {candidateRunContextSchema, candidateRequestSchema, baselineSnapshotSchema, type CandidateRequest, type CandidateRunContext,
  type CountryGeometryCandidate, type InterpretedCountrySource} from './contracts';
import type {CandidateRegistryContext, CountryGeometryRegistry, PinnedBytes} from './interfaces';
import {checkedInputBytes, requireRegistry} from './registry';

function freezeData<T>(value: T): T {
  if (value && typeof value === 'object') {Object.values(value).forEach(freezeData); Object.freeze(value);}
  return value;
}

/** Explicit execution only. Storage/atomic completion remains 22-08; this function never writes. */
export async function prepareRegisteredCountryCandidate(input: {
  registry: CountryGeometryRegistry; request: CandidateRequest; snapshot: CandidateRegistryContext;
  inputs: PinnedBytes; context: CandidateRunContext;
  // Caller supplies the actual physical pointer/input/code recheck, never a cached success flag.
  assertCurrent: () => Promise<void>;
}): Promise<
  {status: 'interpreted-source'; context: CandidateRunContext; interpreted: InterpretedCountrySource} |
  {status: 'produced-candidate'; context: CandidateRunContext; candidate: CountryGeometryCandidate}
> {
  const context = candidateRunContextSchema.parse(input.context);
  requireRegistry(context.countryId === input.request.countryId && context.runId === input.request.runId,
    'INVALID_REQUEST', 'Execution context and request country/run differ');
  requireRegistry(typeof input.assertCurrent === 'function', 'INVALID_REQUEST', 'Provide an actual current-input recheck');
  await input.assertCurrent();
  const request = freezeData(candidateRequestSchema.parse(input.request));
  const executionSnapshot = freezeData(structuredClone(input.snapshot));
  // Buffer.slice can share storage. Explicit Uint8Array copies keep caller-owned bytes intact.
  const executionInputs = new Map(request.inputs.map(p => [p.path, {
    pin: freezeData({...p}), bytes: new Uint8Array(checkedInputBytes(input.inputs, p)),
  }]));
  const selected = input.registry.select(request, executionSnapshot);
  const interpreted = await selected.interpret({request, snapshot: executionSnapshot, inputs: executionInputs});
  request.inputs.forEach(p => checkedInputBytes(executionInputs, p));
  if (request.mode === 'interpret') {
    await input.assertCurrent(); return {status: 'interpreted-source', context, interpreted};
  }
  requireRegistry(request.mode === 'generate', 'UNSUPPORTED_PROFILE', 'Verified replay artifacts and an explicit replay producer are required');
  const snapshot = freezeData(baselineSnapshotSchema.parse(executionSnapshot));
  const candidate = await selected.produce({request, snapshot, inputs: executionInputs, interpreted, replay: null});
  await input.assertCurrent();
  return {status: 'produced-candidate', context, candidate};
}
