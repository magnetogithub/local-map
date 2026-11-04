import {describe, expect, it, vi} from 'vitest';
import clipping from 'polygon-clipping';
import {candidateAgainstSnapshotSchema, candidateEnvelopeSchema} from './contracts';
import {prepareRegisteredCountryCandidate} from './prepare';
import {createSourceProducerFixture} from './test-only/source-fixture';
import {rectangle} from './test-only/fixtures';
import {createSourceGeometryAdapter} from './adapters/source';
import {createCountryGeometryRegistry} from './registry';

async function prepare(f: ReturnType<typeof createSourceProducerFixture>, assertCurrent = vi.fn(async () => {})) {
  const result = await prepareRegisteredCountryCandidate({registry: f.registry, request: f.request,
    snapshot: f.snapshot, inputs: f.sourceInputs, context: f.context, assertCurrent});
  expect(assertCurrent).toHaveBeenCalledTimes(2);
  if (result.status !== 'produced-candidate') throw Error('Expected real source-to-candidate generation');
  return result.candidate;
}
describe('common source producer via the registry', () => {
  it('generates coarse-to-fine and fine-to-fine replacements from actual source bytes, with local topology and explicit residual', async () => {
    const f = createSourceProducerFixture(), originalSnapshot = structuredClone(f.snapshot);
    expect(f.adapter.descriptor.profiles[0].sourcePartitionPolicy).toEqual(f.policyPin);
    const c = await prepare(f);
    expect(candidateAgainstSnapshotSchema.safeParse({snapshot: f.snapshot, candidate: c}).success).toBe(true);
    expect(c.cells).toHaveLength(5);
    expect(c.cells.filter(cell => cell.predecessors.some(p => p.baselineCellId === f.ids.leftId))).toHaveLength(2);
    expect(c.cells.filter(cell => cell.predecessors.some(p => p.baselineCellId === f.ids.rightId))).toHaveLength(2);
    expect(c.cells.filter(cell => cell.geometryStatus === 'source-free')).toHaveLength(1);
    expect(c.areaAccounting).toMatchObject({envelopeArea: 5, sumCellArea: 5, unionArea: 5, sourceFreeArea: 1, missingArea: 0, overlapArea: 0, outsideArea: 0});
    expect(c.areaAccounting.ledger[0].area).toBe(1);
    expect(c.localTopology.status).toBe('producer-checked');
    expect(c.localTopology.edges.length).toBeGreaterThan(0);
    expect(c.localTopology.adjacency.every(a => a.neighborLocalIds.every(n => c.localTopology.adjacency.find(b => b.localId === n)!.neighborLocalIds.includes(a.localId)))).toBe(true);
    expect(JSON.stringify(c.localTopology)).not.toContain('territory:catalog:');
    expect(f.snapshot).toEqual(originalSnapshot);
    expect(c.globalOrdinalsAssigned).toBe(false); expect(c.runtimePublication).toBe(false);
  });
  it('preserves multiple spatial predecessors, all previous parents/seeds and official null independently', async () => {
    const f = createSourceProducerFixture({features: [{id: 'joined-source-family', geometry: rectangle(0, 0, 2, 2)}]});
    const c = await prepare(f), cell = c.cells.find(p => p.precision === 'fine')!;
    expect(new Set(cell.predecessors.map(p => p.baselineCellId))).toEqual(new Set([f.ids.leftId, f.ids.rightId]));
    expect(cell.previousParentIds).toHaveLength(2);
    expect(new Set(cell.seedParentIds)).toEqual(new Set([f.ids.seed1, f.ids.seed2, f.ids.seed3]));
    expect(cell.predecessors.every(p => p.intersectionAreaDegrees2 === 2)).toBe(true);
    expect(cell.stateId).toBeNull(); expect(cell.parentStatus).toBe('unassigned');
    expect(cell.predecessors.some(p => p.baselineCellId === f.ids.farId)).toBe(false);
  });
  it('keeps disconnected original components, original holes and source-group identity instead of inventing source parents', async () => {
    const withHole = rectangle(0, 0, 2, 2);
    withHole.coordinates.push([...rectangle(0.5, 0.5, 0.5, 0.5).coordinates[0]].reverse());
    const f = createSourceProducerFixture({features: [{id: 'multi-source', geometry: {type: 'MultiPolygon',
      coordinates: [withHole.coordinates, rectangle(10, 0, 1, 1).coordinates]}}]});
    const c = await prepare(f), fine = c.cells.filter(p => p.precision === 'fine');
    expect(fine).toHaveLength(2); expect(new Set(fine.map(p => p.sources[0].sourceFeatureId))).toEqual(new Set(['multi-source']));
    expect(fine.some(p => p.geometry.type === 'Polygon' && p.geometry.coordinates.length === 2)).toBe(true);
    expect(c.areaAccounting.sourceFreeArea).toBeCloseTo(0.25);
    expect(c.cells.find(p => p.geometryStatus === 'source-free')!.stateId).toBeNull();
  });
  it('clips one source component into disconnected candidate parts while retaining its original component identity', async () => {
    const f = createSourceProducerFixture({features: [{id: 'wide-component', geometry: rectangle(0, 0, 11, 2)}]});
    const c = await prepare(f), fine = c.cells.filter(p => p.precision === 'fine');
    expect(fine).toHaveLength(2); expect(fine[0].localId).not.toBe(fine[1].localId);
    expect(fine[0].sourceComponents).toEqual(fine[1].sourceComponents);
    expect(c.areaAccounting.sourceFreeArea).toBe(0);
    expect(c.limitations.some(l => l.includes('outside-envelope area=17'))).toBe(true);
  });
  it('preserves holes of the current envelope even where the new raw source covers them', async () => {
    const f = createSourceProducerFixture({features: [{id: 'land', geometry: rectangle(0, 0, 2, 2)}]});
    const hole = [...rectangle(0.25, 0.25, 0.25, 0.25).coordinates[0]].reverse();
    const envelopeMain = rectangle(0, 0, 2, 2); envelopeMain.coordinates.push(hole);
    f.snapshot.target.envelope = {type: 'MultiPolygon', coordinates: [envelopeMain.coordinates, rectangle(10, 0, 1, 1).coordinates]};
    const left = rectangle(0, 0, 1, 2); left.coordinates.push(hole); f.snapshot.target.cells[0].geometry = left;
    const c = await prepare(f);
    expect(c.cells.find(cell => cell.precision === 'fine')!.geometry.coordinates).toHaveLength(2);
    expect(c.areaAccounting.unionArea).toBeCloseTo(5 - 0.0625);
  });
  it('does not remove a tiny positive predecessor or add an adjacent line-contact predecessor', async () => {
    const tiny = 1e-10;
    const f = createSourceProducerFixture({features: [{id: 'cross-seam', geometry: rectangle(0, 0, 1 + tiny, 2)},
      {id: 'rest', geometry: rectangle(1 + tiny, 0, 1 - tiny, 2)}]});
    const c = await prepare(f), first = c.cells.find(p => p.sources.some(s => s.sourceFeatureId === 'cross-seam'))!;
    expect(first.predecessors.map(p => p.baselineCellId)).toContain(f.ids.rightId);
    expect(first.predecessors.find(p => p.baselineCellId === f.ids.rightId)!.intersectionAreaDegrees2).toBeLessThan(1e-9);
    const exact = await prepare(createSourceProducerFixture());
    expect(exact.cells.filter(p => p.sources.some(s => s.sourceFeatureId.startsWith('left'))).every(p => p.predecessors.length === 1)).toBe(true);
  });
  it('is deterministic under source enumeration and keeps same-name source families as independent IDs', async () => {
    const features = [{id: 'west', geometry: rectangle(0, 0, 1, 2)}, {id: 'east', geometry: rectangle(1, 0, 1, 2)}];
    const a = createSourceProducerFixture({features}), b = createSourceProducerFixture({features: [...features].reverse()});
    const ca = await prepare(a), cb = await prepare(b);
    // Raw artifact/version legitimately changes with byte order. Same input identity + interpreted enumeration is invariant.
    const input = {request: a.request, snapshot: a.snapshot, inputs: a.sourceInputs};
    const interpreted = await a.adapter.interpret(input);
    const reordered = await a.adapter.produce({...input, interpreted: {...interpreted, features: [...interpreted.features].reverse()}, replay: null});
    expect(reordered).toEqual(ca);
    expect(cb.cells).toHaveLength(ca.cells.length);
    const fine = ca.cells.filter(p => p.precision === 'fine');
    expect(fine[0].names.displayName).toEqual(fine[1].names.displayName);
    expect(fine[0].localId).not.toEqual(fine[1].localId);
  });
  it('rejects source overlap and entirely outside components without filling by feature order or nearest owner', async () => {
    const overlap = createSourceProducerFixture({features: [{id: 'a', geometry: rectangle(0, 0, 1.5, 2)}, {id: 'b', geometry: rectangle(1, 0, 1, 2)}]});
    await expect(prepare(overlap)).rejects.toMatchObject({code: 'UNSUPPORTED_PROFILE'});
    const outside = createSourceProducerFixture({features: [{id: 'outside', geometry: rectangle(20, 0, 1, 1)}]});
    await expect(prepare(outside)).rejects.toMatchObject({code: 'UNSUPPORTED_PROFILE'});
    const noResiduals = createSourceProducerFixture({allowResiduals: false});
    await expect(prepare(noResiduals)).rejects.toMatchObject({code: 'UNSUPPORTED_PROFILE'});
  });
  it('rejects invalid source geometry and missing/tampered source bytes', async () => {
    const invalid = createSourceProducerFixture({features: [{id: 'bowtie', geometry: {type: 'Polygon', coordinates: [[[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]]]}}]});
    await expect(prepare(invalid)).rejects.toMatchObject({code: 'VERIFICATION_FAILED'});
    const missing = createSourceProducerFixture(); missing.sourceInputs.delete(missing.sourcePin.path);
    await expect(prepare(missing)).rejects.toMatchObject({code: 'INPUT_MISSING'});
    const changed = createSourceProducerFixture(); changed.replaceBytes(changed.sourcePin, {tampered: true});
    await expect(prepare(changed)).rejects.toMatchObject({code: 'PIN_MISMATCH'});
  });
  it('requires explicit runtime/code dependencies and refuses a replay capability without verified replay binding', () => {
    const f = createSourceProducerFixture();
    const rebound = createSourceGeometryAdapter({descriptor: f.descriptor, interpret: f.adapter.interpret, policy: f.policyPin});
    expect(rebound.descriptor.profiles[0].version).toBe(f.descriptor.profiles[0].version);
    expect(createSourceProducerFixture({allowResiduals: false}).descriptor.profiles[0].version).not.toBe(f.descriptor.profiles[0].version);
    expect(() => createSourceGeometryAdapter({descriptor: {...f.descriptor, profiles: f.descriptor.profiles.map(p => ({...p, inputPins: p.inputPins.filter(i => i.path !== f.policyPin.path)}))},
      interpret: f.adapter.interpret, policy: f.policyPin})).toThrow(/policy/);
    expect(() => createSourceGeometryAdapter({descriptor: {...f.descriptor, profiles: f.descriptor.profiles.map(p => ({...p, codePins: p.codePins.slice(1)}))},
      interpret: f.adapter.interpret, policy: f.policyPin})).toThrow(/code pins/);
    expect(() => createSourceGeometryAdapter({descriptor: {...f.descriptor, profiles: f.descriptor.profiles.map(p => ({...p, requirements: []}))},
      interpret: f.adapter.interpret, policy: f.policyPin})).toThrow(/dependency/);
    expect(() => createSourceGeometryAdapter({descriptor: {...f.descriptor, profiles: f.descriptor.profiles.map(p => ({...p, supportedModes: ['replay']}))},
      interpret: f.adapter.interpret, policy: f.policyPin})).toThrow(/replay/);
  });
  it('uses the explicit country/run context and aborts on the final current-input recheck', async () => {
    const f = createSourceProducerFixture(), assertCurrent = vi.fn(async () => {if (assertCurrent.mock.calls.length === 2) throw Error('STALE_BASELINE');});
    await expect(prepare(f, assertCurrent)).rejects.toThrow('STALE_BASELINE');
    await expect(prepareRegisteredCountryCandidate({registry: f.registry, request: f.request, snapshot: f.snapshot,
      inputs: f.sourceInputs, context: {...f.context, runId: 'other-run'}, assertCurrent: async () => {}})).rejects.toThrow();
  });
  it('isolates caller-owned request/snapshot/bytes and rejects a mutating interpreter', async () => {
    const f = createSourceProducerFixture(), original = new Uint8Array(f.sourceInputs.get(f.sourcePin.path)!.bytes);
    const registry = createCountryGeometryRegistry({runtime: [{kind: 'node-package', name: 'polygon-clipping', version: '0.15.7'},
      {kind: 'node-package', name: 'jsts', version: '2.12.1'}]});
    registry.register({...f.adapter, async interpret(input) {
      const result = await f.adapter.interpret(input);
      input.inputs.get(f.sourcePin.path)!.bytes[0] ^= 1;
      return result;
    }});
    await expect(prepareRegisteredCountryCandidate({registry, request: f.request, snapshot: f.snapshot, inputs: f.sourceInputs,
      context: f.context, assertCurrent: async () => {}})).rejects.toMatchObject({code: 'PIN_MISMATCH'});
    expect(f.sourceInputs.get(f.sourcePin.path)!.bytes).toEqual(original);
  });
  it('independently matches the exact target envelope union and never outputs an incomplete publication object', async () => {
    const f = createSourceProducerFixture(), c = await prepare(f);
    const mp = (g: typeof c.cells[number]['geometry']): clipping.MultiPolygon => g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const union = clipping.union(mp(c.cells[0].geometry), ...c.cells.slice(1).map(p => mp(p.geometry)));
    expect(clipping.difference(mp(f.snapshot.target.envelope), union)).toEqual([]);
    expect(clipping.difference(union, mp(f.snapshot.target.envelope))).toEqual([]);
    expect(candidateEnvelopeSchema.safeParse(c).success).toBe(true);
    expect(c.integrationStatus).toBe('integration-pending');
    expect(c).not.toHaveProperty('report.topology.pass');
  });
});
