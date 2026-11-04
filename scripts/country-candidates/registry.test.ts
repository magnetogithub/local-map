import {describe, expect, it, vi} from 'vitest';
import {CandidateRegistryError, createCountryGeometryRegistry} from './registry';
import {createCandidateContractFixture, fixtureHash} from './test-only/fixtures';
import {sealBaselineRef} from './contracts';
import type {CountryGeometryAdapter} from './interfaces';

function expectCode(action: () => unknown, code: string) {
  try {action(); throw Error('Expected registry refusal');}
  catch (error) {expect(error).toBeInstanceOf(CandidateRegistryError); expect((error as CandidateRegistryError).code).toBe(code);}
}
describe('country geometry adapter registry', () => {
  it('registers and selects a test-only new adapter without any country branch or execution', () => {
    const f = createCandidateContractFixture(), interpret = vi.fn(f.adapter.interpret), produce = vi.fn(f.adapter.produce);
    const registry = createCountryGeometryRegistry();
    registry.register({...f.adapter, interpret, produce});
    const selected = registry.select(f.request, f.snapshot);
    expect(selected.descriptor).toEqual(f.descriptor);
    expect(interpret).not.toHaveBeenCalled(); expect(produce).not.toHaveBeenCalled();
  });
  it('keeps independent registries and supports another country through the same selection path', () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry();
    const descriptor = {...f.descriptor, countryId: f.snapshot.countryIds[1], adapterId: 'test-only-second-country'};
    registry.register({...f.adapter, descriptor});
    const request = {...f.request, countryId: descriptor.countryId, adapter: {...f.request.adapter, adapterId: descriptor.adapterId}};
    const context = {...f.snapshot, target: {countryId: descriptor.countryId}};
    expect(registry.select(request, context).descriptor.countryId).toBe('BBB');
    expectCode(() => createCountryGeometryRegistry().select(request, context), 'UNREGISTERED_COUNTRY');
  });
  it('rejects unregistered baseline countries, missing adapters and a different target', () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry();
    expectCode(() => registry.select(f.request, f.snapshot), 'UNREGISTERED_COUNTRY');
    registry.register(f.adapter);
    expectCode(() => registry.select(f.negativeCases.unregistered.request, f.snapshot), 'UNREGISTERED_COUNTRY');
    expectCode(() => registry.select(f.request, {...f.snapshot, target: {countryId: f.snapshot.countryIds[1]}}), 'INVALID_REQUEST');
  });
  it('rejects duplicate country, duplicate adapter ID and duplicate profile without replacing a valid registration', () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry(); registry.register(f.adapter);
    expectCode(() => registry.register({...f.adapter, descriptor: {...f.descriptor, adapterId: 'different-id'}}), 'DUPLICATE_ADAPTER');
    expectCode(() => registry.register({...f.adapter, descriptor: {...f.descriptor, countryId: f.snapshot.countryIds[1]}}), 'DUPLICATE_ADAPTER');
    const empty = createCountryGeometryRegistry();
    expectCode(() => empty.register({...f.adapter, descriptor: {...f.descriptor, profiles: [...f.descriptor.profiles, f.descriptor.profiles[0]]}}), 'INVALID_REQUEST');
    expect(registry.select(f.request, f.snapshot).descriptor.adapterId).toBe(f.descriptor.adapterId);
  });
  it.each(['adapterId', 'adapterVersion', 'profileId', 'profileVersion'] as const)('rejects unsupported %s', field => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry(); registry.register(f.adapter);
    expectCode(() => registry.select({...f.request, adapter: {...f.request.adapter, [field]: 'wrong'}}, f.snapshot), 'UNSUPPORTED_PROFILE');
  });
  it('rejects other modes, dates, wrong-country locks, missing and tampered pins', () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry(); registry.register(f.adapter);
    expectCode(() => registry.select({...f.request, mode: 'replay'}, f.snapshot), 'UNSUPPORTED_PROFILE');
    expectCode(() => registry.select({...f.request, scenarioDate: '2021-01-01'}, f.snapshot), 'UNSUPPORTED_PROFILE');
    expectCode(() => registry.select({...f.request, sourceLock: f.snapshot.fineCountryInputs[1].sourceLock}, f.snapshot), 'UNSUPPORTED_PROFILE');
    expectCode(() => registry.select({...f.request, hierarchy: f.snapshot.fineCountryInputs[1].hierarchy}, f.snapshot), 'UNSUPPORTED_PROFILE');
    expectCode(() => registry.select({...f.request, inputs: [f.request.sourceLock]}, f.snapshot), 'PIN_MISMATCH');
    expectCode(() => registry.select({...f.request, inputs: [...f.request.inputs, f.snapshot.fineCountryInputs[1].sourceLock]}, f.snapshot), 'UNSUPPORTED_PROFILE');
    expectCode(() => registry.select({...f.request, inputs: f.request.inputs.map((p, i) => i ? p : {...p, sha256: fixtureHash('tampered')})}, f.snapshot), 'PIN_MISMATCH');
  });
  it('compares required runtime capabilities to the injected inventory without probing or installing', () => {
    const f = createCandidateContractFixture(), adapter = {...f.adapter, descriptor: {...f.descriptor,
      profiles: f.descriptor.profiles.map(p => ({...p, requirements: [{kind: 'python-package' as const, name: 'synthetic-geos', version: '1'}]}))}};
    const missing = createCountryGeometryRegistry(); missing.register(adapter);
    expectCode(() => missing.select(f.request, f.snapshot), 'UNSUPPORTED_PROFILE');
    const wrong = createCountryGeometryRegistry({runtime: [{kind: 'python-package', name: 'synthetic-geos', version: '2'}]}); wrong.register(adapter);
    expectCode(() => wrong.select(f.request, f.snapshot), 'UNSUPPORTED_PROFILE');
    const valid = createCountryGeometryRegistry({runtime: [{kind: 'python-package', name: 'synthetic-geos', version: '1'}]}); valid.register(adapter);
    expect(valid.select(f.request, f.snapshot).descriptor.countryId).toBe('AAA');
  });
  it('refuses conflicting/unlisted evidence and code omitted from the baseline dependency inventory', () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry(); registry.register(f.adapter);
    const {contentRoot: _root, ...body} = f.snapshot.base;
    expect(_root).toBe(f.snapshot.base.contentRoot);
    const context = {...f.snapshot, base: sealBaselineRef({...body, codePins: [body.codePins[1]]})};
    expectCode(() => registry.select(f.request, context), 'PIN_MISMATCH');
    const wrong = {...f.adapter, descriptor: {...f.descriptor, profiles: f.descriptor.profiles.map(p => ({...p,
      sourceLocks: p.sourceLocks.map(pin => ({...pin, sha256: fixtureHash('different')}))}))}};
    expectCode(() => createCountryGeometryRegistry().register(wrong), 'PIN_MISMATCH');
    expectCode(() => createCountryGeometryRegistry().register({...f.adapter, descriptor: {...f.descriptor,
      profiles: f.descriptor.profiles.map(p => ({...p, licenseEvidence: [{...p.licenseEvidence[0], artifact: f.pin('fixtures/unlisted-license.json')}]}))}}), 'INVALID_REQUEST');
  });
  it('requires a declared source partition policy to be pinned as profile input', () => {
    const f = createCandidateContractFixture();
    const policy = f.pin('fixtures/country-candidates/AAA/partition-policy.json', {
      schemaVersion: 'country-source-partition-policy-v1', countryId: 'AAA', allowSourceFreeResiduals: false,
    });
    f.descriptor.profiles[0].sourcePartitionPolicy = policy;
    expectCode(() => createCountryGeometryRegistry().register(f.adapter), 'INVALID_REQUEST');
    f.descriptor.profiles[0].inputPins.push(policy);
    const registry = createCountryGeometryRegistry(); registry.register(f.adapter);
    expect(registry.select({...f.request, inputs: [...f.request.inputs, policy]}, f.snapshot).descriptor.profiles[0].sourcePartitionPolicy).toEqual(policy);
  });
  it('protects registrations against later descriptor and callback replacement', async () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry(), mutable = {...f.adapter}; registry.register(mutable);
    f.descriptor.adapterId = 'mutated'; mutable.produce = vi.fn(f.adapter.produce);
    const selected = registry.select(f.request, f.snapshot);
    expect(selected.descriptor.adapterId).toBe(f.request.adapter.adapterId);
    expect(Object.isFrozen(selected.descriptor.profiles[0].inputPins)).toBe(true);
    const input = {request: f.request, snapshot: f.snapshot, inputs: f.artifacts};
    await selected.produce({...input, interpreted: await selected.interpret(input), replay: null});
    expect(mutable.produce).not.toHaveBeenCalled();
  });
  it('checks bytes and the original base/request again only when an adapter is explicitly called', async () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry(); registry.register(f.adapter);
    const selected = registry.select(f.request, f.snapshot);
    const input = {request: f.request, snapshot: f.snapshot, inputs: f.artifacts};
    expect((await selected.interpret(input)).countryId).toBe('AAA');
    const changed = new Map(f.artifacts), p = f.request.inputs[0];
    changed.set(p.path, {pin: p, bytes: new Uint8Array(p.byteLength)});
    await expect(selected.interpret({...input, inputs: changed})).rejects.toMatchObject({code: 'PIN_MISMATCH'});
    await expect(selected.interpret({...input, snapshot: f.negativeCases.stale.snapshot})).rejects.toMatchObject({code: 'STALE_BASELINE'});
    await expect(selected.interpret({...input, request: {...f.request, runId: 'switched-run'}})).rejects.toMatchObject({code: 'INVALID_REQUEST'});
    const candidate = await selected.produce({...input, interpreted: await selected.interpret(input), replay: null});
    expect(candidate.countryId).toBe('AAA');
  });
  it('rejects a callback returning the wrong country and prevents interpret-only production', async () => {
    const f = createCandidateContractFixture(), registry = createCountryGeometryRegistry();
    registry.register({...f.adapter, async interpret(input) {return {...await f.adapter.interpret(input), countryId: f.snapshot.countryIds[1]};}});
    await expect(registry.select(f.request, f.snapshot).interpret({request: f.request, snapshot: f.snapshot, inputs: f.artifacts})).rejects.toMatchObject({code: 'VERIFICATION_FAILED'});
    const interpretOnly: CountryGeometryAdapter = {...f.adapter, descriptor: {...f.descriptor,
      profiles: f.descriptor.profiles.map(p => ({...p, supportedModes: ['interpret']}))}};
    const other = createCountryGeometryRegistry(); other.register(interpretOnly);
    const request = {...f.request, mode: 'interpret' as const}, selected = other.select(request, f.snapshot);
    await expect(selected.produce({request, snapshot: f.snapshot, inputs: f.artifacts,
      interpreted: await selected.interpret({request, snapshot: f.snapshot, inputs: f.artifacts}), replay: null})).rejects.toMatchObject({code: 'UNSUPPORTED_PROFILE'});
  });
});
