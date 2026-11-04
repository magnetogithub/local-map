import fs from 'node:fs';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {beforeAll, describe, expect, it} from 'vitest';
import {createBaselineDiskFixture} from './test-only/baseline-disk-fixture';
import {rectangle} from './test-only/fixtures';
import {candidateExecutionCodePins, pinCandidateBytes} from './verify';
import {BASELINE_READER_CODE_PATHS} from './baseline';
import {captureBaseline} from '../workspaces/validate-country-handoff.cjs';
import type {GeographyArtifact} from '../../src/lib/geography/state-province-contract';

const repository = process.cwd(), parent = path.resolve('.tmp/prompt22-08/fixtures');
let code: GeographyArtifact[], common: string[];
const git = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', windowsHide: true}).trim();
beforeAll(() => {
  fs.mkdirSync(parent, {recursive: true});
  code = candidateExecutionCodePins(repository, ['scripts/country-candidates/cli.ts', 'scripts/country-candidates/run.cjs',
    'scripts/country-candidates/paths.cjs', 'scripts/country-candidates/test-only/cli-binding.ts', ...BASELINE_READER_CODE_PATHS]);
  common = captureBaseline(repository).dependencies.map((p: GeographyArtifact) => p.path).filter((p: string) => /^(scripts|src|docs)\//.test(p) || /^package(?:-lock)?\.json$/.test(p));
});
function fixture(fault?: string, multi = false) {
  const root = fs.mkdtempSync(path.join(parent, 'case-'));
  const f = createBaselineDiskFixture({root, withBoundary: true, mixedTarget: true});
  for (const file of [...code.map(p => p.path), ...common]) f.write(file, fs.readFileSync(path.join(repository, file)), true);
  const base = 'fixtures/cli/AAA';
  const raw = f.write(`${base}/source.json`, {features: multi
    ? [{id: 'multi', name: 'Same name', geometry: {type: 'MultiPolygon', coordinates: [rectangle(0, 0, 1, 1).coordinates, rectangle(1, 0, 1, 1).coordinates]}}]
    : [{id: 'cross', name: 'Same name', geometry: rectangle(0, 0, 2, 0.5)}, {id: 'west', name: 'Same name', geometry: rectangle(0, 0.5, 1, 0.5)},
      {id: 'east', name: 'Same name', geometry: rectangle(1, 0.5, 1, 0.5)}]});
  const hierarchy = f.write(`${base}/hierarchy.json`, {parents: [{id: multi ? 'multi' : 'west', stateId: f.metadata.states[0].stateId}]});
  const policy = f.write(`${base}/policy.json`, {schemaVersion: 'country-source-partition-policy-v1', countryId: 'AAA', allowSourceFreeResiduals: true});
  const lock = f.write(`${base}/lock.json`, {countryId: 'AAA', raw, hierarchy, policy, license: 'Synthetic test only'});
  f.write(`${base}/registration.json`, {sourceLock: lock, ...(fault ? {fault} : {})});
  f.write('.gitattributes', Buffer.from('* -text\n'), true);
  git(root, 'init', '-q'); git(root, 'add', '.'); git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', '-c', 'core.hooksPath=NUL', 'commit', '-qm', 'Tiny production-shaped CLI authority');
  return {...f, raw};
}
async function run(root: string, runId: string, command = 'generate') {
  const args = ['scripts/country-candidates/run.cjs', command, '--country', 'AAA', '--run-id', runId, '--workspace-root', root,
    '--binding', 'scripts/country-candidates/test-only/cli-binding.ts'];
  return new Promise<{code: number | null; stdout: string; stderr: string; value?: Record<string, unknown>}>(resolve => {
    const child = spawn(process.execPath, args, {cwd: repository, windowsHide: true, env: {...process.env, NODE_OPTIONS: '--max-old-space-size=4096'}});
    let stdout = '', stderr = ''; child.stdout.on('data', b => {stdout += b;}); child.stderr.on('data', b => {stderr += b;});
    child.on('exit', code => {let value; try {value = JSON.parse(stdout);} catch {} resolve({code, stdout, stderr, value});});
  });
}
const output = (root: string, runId: string) => path.join(root, `data/derived/country-prep/AAA/${runId}/candidate`);
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const marker = (root: string, runId: string) => path.join(output(root, runId), 'completion.json');
const pin = (root: string, file: string) => pinCandidateBytes(file, fs.readFileSync(path.join(root, file)));
describe('shared CLI from source to independent geometry handoff', () => {
  it('replaces mixed coarse/fine cells with fresh multiple-predecessor/null/residual candidates and reuses only independently verified completion', async () => {
    const f = fixture(), before = pin(f.root, 'data/runtime/operational-catalog/current.json');
    const r = await run(f.root, 'e2e'); expect(r, r.stderr).toMatchObject({code: 0, value: {status: 'accepted-geometry-candidate', reused: false}});
    const c = json(path.join(output(f.root, 'e2e'), 'candidate.json')), v = json(path.join(output(f.root, 'e2e'), 'verification.json'));
    expect(c.cells.length).toBeGreaterThan(3); expect(c.cells.some((p: {predecessors: unknown[]}) => p.predecessors.length === 2)).toBe(true);
    expect(c.cells.some((p: {stateId: unknown}) => p.stateId === null)).toBe(true); expect(c.areaAccounting.sourceFreeArea).toBe(3);
    expect(v.status).toBe('passed'); expect(Object.values(v.checks).every((p) => (p as {status: string}).status === 'passed')).toBe(true);
    const completed = fs.readFileSync(marker(f.root, 'e2e'));
    expect(await run(f.root, 'e2e')).toMatchObject({code: 0, value: {reused: true}});
    expect(fs.readFileSync(marker(f.root, 'e2e'))).toEqual(completed); expect(pin(f.root, before.path)).toEqual(before);
    console.log(JSON.stringify({scenario: 'source-to-handoff-and-retry', root: path.relative(repository, f.root), runId: 'e2e', cells: c.cells.length, checks: Object.keys(v.checks).length}));
  }, 180_000);
  it('verifies original feature counts independently of MultiPolygon component counts', async () => {
    const f = fixture(undefined, true), r = await run(f.root, 'multi'); expect(r, r.stderr).toMatchObject({code: 0});
    const c = json(path.join(output(f.root, 'multi'), 'candidate.json')); expect(c.cells.filter((p: {precision: string}) => p.precision === 'fine')).toHaveLength(2);
  }, 180_000);
  it('runs one pair concurrently with different runIds and observes isolated OS temp/cache and complete relative artifacts', async () => {
    const f = fixture(), before = ['data/runtime/operational-catalog/current.json', 'data/runtime/geography/current.json', f.canonicalPin.path].map(p => pin(f.root, p));
    const pair = await Promise.all([run(f.root, 'pair-a'), run(f.root, 'pair-b')]); pair.forEach(r => expect(r, r.stderr).toMatchObject({code: 0}));
    const observations = pair.map(r => r.value!.observation as {osTmpdir: string; nodeCompileCache: string; base: string});
    expect(observations[0].osTmpdir).not.toBe(observations[1].osTmpdir); expect(observations[0].nodeCompileCache).not.toBe(observations[1].nodeCompileCache); expect(observations[0].base).toBe(observations[1].base);
    before.forEach(p => expect(pin(f.root, p.path)).toEqual(p));
    for (const id of ['pair-a', 'pair-b']) {const m = json(marker(f.root, id)); m.artifacts.forEach((p: GeographyArtifact) => expect(pin(f.root, p.path)).toEqual(p));}
    console.log(JSON.stringify({scenario: 'concurrent-pair', root: path.relative(repository, f.root), observations, protectedPointersAndBaseUnchanged: true}));
  }, 180_000);
  it.each(['verifier', 'unrelated', 'during'])('rejects %s injection without completion or successful workspace handoff', async fault => {
    const f = fixture(fault), r = await run(f.root, fault); expect(r.code, r.stdout + r.stderr).not.toBe(0);
    expect(fs.existsSync(marker(f.root, fault))).toBe(false); expect(fs.existsSync(path.join(output(f.root, fault), 'workspace-handoff.json'))).toBe(false);
    expect(r.stderr).toContain(fault === 'during' ? 'STALE_BASELINE' : 'VERIFICATION_FAILED');
  }, 180_000);
  it('preserves partial output, rejects collisions and tampered completion instead of silently retrying', async () => {
    const f = fixture(); fs.mkdirSync(output(f.root, 'partial'), {recursive: true}); fs.writeFileSync(path.join(output(f.root, 'partial'), 'candidate.json'), 'partial');
    expect(await run(f.root, 'partial')).toMatchObject({code: 6}); expect(fs.existsSync(marker(f.root, 'partial'))).toBe(false);
    const pair = await Promise.all([run(f.root, 'same'), run(f.root, 'same')]); expect(pair.filter(r => r.code === 0)).toHaveLength(1); expect(pair.filter(r => r.code === 6)).toHaveLength(1);
    fs.appendFileSync(path.join(output(f.root, 'same'), 'candidate.json'), ' '); expect((await run(f.root, 'same')).code).not.toBe(0);
    expect(fs.readFileSync(path.join(output(f.root, 'partial'), 'candidate.json'), 'utf8')).toBe('partial');
  }, 180_000);
  it('rejects an old candidate after a valid neighbor update and reconnects unchanged source bytes to the latest baseline', async () => {
    const f = fixture(); expect(await run(f.root, 'old')).toMatchObject({code: 0});
    const old = json(marker(f.root, 'old')), rawBefore = pin(f.root, f.raw.path);
    createBaselineDiskFixture({root: f.root, withBoundary: true, mixedTarget: true, changedNeighbor: true});
    git(f.root, 'add', '--', 'data/runtime', 'fixtures/current-canonical.json', 'fixtures/delivery', 'fixtures/geography');
    git(f.root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', '-c', 'core.hooksPath=NUL', 'commit', '-qm', 'Adopt the new tiny neighbor baseline');
    expect(await run(f.root, 'old', 'verify')).toMatchObject({code: 5});
    const fresh = await run(f.root, 'fresh'); expect(fresh, fresh.stderr).toMatchObject({code: 0});
    const latest = json(marker(f.root, 'fresh')); expect(old.base.contentRoot).not.toBe(latest.base.contentRoot); expect(old.candidate.sha256).not.toBe(latest.candidate.sha256);
    expect(pin(f.root, f.raw.path)).toEqual(rawBefore); expect(json(marker(f.root, 'old'))).toEqual(old);
    console.log(JSON.stringify({scenario: 'stale-reconnect', root: path.relative(repository, f.root), oldBase: old.base.contentRoot, freshBase: latest.base.contentRoot, originalSourceBytesReused: true}));
  }, 180_000);
});
