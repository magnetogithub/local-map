import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {FileCandidateRunStorage, candidateJsonBytes} from './storage';
import {createCandidateContractFixture} from './test-only/fixtures';
import {completionManifestSchema, REQUIRED_GLOBAL_CHECKS} from './contracts';
import {pinCandidateBytes} from './verify';
import {localPath} from './paths.cjs';

function fixture() {
  const parent = path.resolve('.tmp/prompt22-08/storage'); fs.mkdirSync(parent, {recursive: true});
  const root = fs.mkdtempSync(path.join(parent, 'case-')), f = createCandidateContractFixture();
  for (const {pin, bytes} of f.artifacts.values()) {
    fs.mkdirSync(path.dirname(path.join(root, pin.path)), {recursive: true}); fs.writeFileSync(path.join(root, pin.path), bytes);
  }
  return {...f, root};
}
async function prepared(f: ReturnType<typeof fixture>, beforeComplete: ConstructorParameters<typeof FileCandidateRunStorage>[1]) {
  const storage = new FileCandidateRunStorage(f.root, beforeComplete), context = await storage.prepare(f.request, 'worker');
  const roles = await Promise.all(['snapshot', 'candidate', 'incremental', 'verification'].map(name => storage.writeStaged(context, `${name}.json`, candidateJsonBytes({test: name}))));
  storage.publishArtifacts(context);
  const artifacts = roles.map(p => ({...p, path: `${context.outputRoot}/${path.posix.basename(p.path)}`}));
  const [snapshot, candidate, incremental, verification] = artifacts;
  const manifest = completionManifestSchema.parse({schemaVersion: 'country-candidate-completion-v1', status: 'candidate-complete', countryId: f.request.countryId, runId: f.request.runId,
    base: f.snapshot.base, adapter: f.request.adapter, snapshot, candidate, incremental, verification, artifacts, inputPins: f.request.inputs, codePins: f.snapshot.base.codePins,
    integrationStatus: 'integration-pending', requiredGlobalChecks: REQUIRED_GLOBAL_CHECKS, globalOrdinalsAssigned: false, runtimePublication: false});
  return {storage, context, manifest, marker: path.join(f.root, context.outputRoot, 'completion.json')};
}
describe('candidate run storage atomic completion', () => {
  it('does not publish a marker when pre-completion handoff or final current-base verification fails', async () => {
    const f = fixture(), p = await prepared(f, async () => {throw Error('Independent handoff failed');});
    await expect(p.storage.complete(p.context, p.manifest)).rejects.toThrow('Independent handoff failed');
    expect(fs.existsSync(p.marker)).toBe(false); await expect(p.storage.readCompleted(f.request)).rejects.toMatchObject({code: 'INCOMPLETE_OUTPUT'});
  });
  it('checks all artifact pins after acceptance and before publishing the marker', async () => {
    const f = fixture(), p = await prepared(f, async m => {fs.appendFileSync(path.join(f.root, m.candidate.path), ' ');});
    await expect(p.storage.complete(p.context, p.manifest)).rejects.toThrow('PIN_MISMATCH'); expect(fs.existsSync(p.marker)).toBe(false);
  });
  it('writes a no-replace marker and never overwrites a previous completion', async () => {
    const f = fixture(), p = await prepared(f, async () => {}), marker = await p.storage.complete(p.context, p.manifest);
    expect(pinCandidateBytes(marker.path, fs.readFileSync(p.marker))).toEqual(marker);
    await expect(p.storage.complete(p.context, p.manifest)).rejects.toMatchObject({code: 'OUTPUT_CONFLICT'});
    expect(await p.storage.readCompleted(f.request)).toEqual(p.manifest);
  });
  it('refuses a second lease, a changed context and staged traversal', async () => {
    const f = fixture(), storage = new FileCandidateRunStorage(f.root, async () => {}), c = await storage.prepare(f.request, 'first');
    await expect(new FileCandidateRunStorage(f.root, async () => {}).prepare(f.request, 'second')).rejects.toMatchObject({code: 'OUTPUT_CONFLICT'});
    await expect(storage.writeStaged({...c, processKey: 'second'}, 'candidate.json', Buffer.from('{}'))).rejects.toMatchObject({code: 'UNSAFE_PATH'});
    await expect(storage.writeStaged(c, '../candidate.json', Buffer.from('{}'))).rejects.toMatchObject({code: 'UNSAFE_PATH'});
  });
  it('rejects ancestor junctions and preserves the external directory', () => {
    const f = fixture(), outside = fixture(); fs.symlinkSync(outside.root, path.join(f.root, 'escape'), 'junction');
    expect(() => localPath(f.root, 'escape/generated', true)).toThrow('UNSAFE_PATH'); expect(fs.existsSync(path.join(outside.root, 'generated'))).toBe(false);
    expect(() => localPath(f.root, '../escape', true)).toThrow('UNSAFE_PATH');
  });
});
