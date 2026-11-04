import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {BASELINE_READER_CODE_PATHS, readCandidateBaseline, assertCandidateBaselineCurrent} from './baseline';
import {baselineSnapshotSchema} from './contracts';
import {geographyCountryIdSchema} from '../../src/lib/geography/state-province-contract';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';

const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const country = geographyCountryIdSchema.parse;
import {createBaselineDiskFixture as diskFixture, baselineFixtureRoots as temporary} from './test-only/baseline-disk-fixture';
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of temporary.splice(0)) {
    const allowed = fs.realpathSync(path.resolve('.tmp/country-candidate-baseline-tests')) + path.sep;
    if (!fs.realpathSync(root).startsWith(allowed)) throw Error('Unsafe fixture cleanup path');
    fs.rmSync(root, {recursive: true, force: true});
  }
});

describe('latest canonical country baseline reader', () => {
  it('physically pins explicit adapter code dependencies without changing target geometry and rechecks them for staleness', async () => {
    const f = diskFixture();
    const dependency = f.write('scripts/country-candidates/test-adapter.ts', Buffer.from('// explicit test adapter\n'), true);
    const old = await readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA')});
    const snapshot = await readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA'), codeDependencies: [dependency]});
    expect(snapshot.base.codePins).toContainEqual(dependency);
    expect(snapshot.base.contentRoot).not.toBe(old.base.contentRoot);
    expect(snapshot.target).toEqual(old.target);
    expect(snapshot.preservation).toEqual(old.preservation);
    await expect(readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA'), codeDependencies: [{...dependency, sha256: 'f'.repeat(64)}]})).rejects.toThrow('PIN_MISMATCH');
    const data = f.write('data/raw/not-code.json', {source: true});
    await expect(readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA'), codeDependencies: [data]})).rejects.toThrow('ADAPTER_CODE_DEPENDENCY_PATH');
    fs.appendFileSync(path.join(f.root, dependency.path), '// changed');
    await expect(assertCandidateBaselineCurrent({workspaceRoot: f.root, snapshot})).rejects.toThrow('STALE_BASELINE');
  });
  it('pins the complete local runtime import graph, including reused geometry operations', () => {
    const visited = new Set<string>();
    const walk = (file: string) => {
      if (visited.has(file)) return;
      visited.add(file);
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      for (const node of source.statements) {
        if ((!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) || !node.moduleSpecifier ||
          !ts.isStringLiteral(node.moduleSpecifier) || ts.isExportDeclaration(node) && node.isTypeOnly) continue;
        const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
        if (clause?.isTypeOnly || clause?.namedBindings && ts.isNamedImports(clause.namedBindings) && !clause.name && clause.namedBindings.elements.every(e => e.isTypeOnly)) continue;
        const id = node.moduleSpecifier.text;
        if (!id.startsWith('.') && !id.startsWith('@/')) continue;
        const relative = id.startsWith('@/') ? `src/${id.slice(2)}` : path.join(path.dirname(file), id).replaceAll('\\', '/');
        const found = [relative, relative + '.ts', relative + '.mjs'].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
        if (found) walk(found);
      }
    };
    walk('scripts/country-candidates/baseline.ts');
    expect([...visited].filter(file => !BASELINE_READER_CODE_PATHS.includes(file))).toEqual([]);
  });

  it('finds the unique canonical input by hash and preserves exact geometry, holes, detached land and transitive seeds', async () => {
    const f = diskFixture();
    const snapshot = await readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA')});
    expect(baselineSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot.base.canonicalBundle).toEqual(f.canonicalPin);
    expect(snapshot.target.cells.map(c => c.geometry)).toEqual(f.features.slice(0, 3).map(f => f.geometry));
    expect(snapshot.target.cells[0].seedParentIds).toEqual([f.seedA, f.seedB].sort());
    expect(snapshot.target.cells[2].province.stateId).toBeNull();
    expect(snapshot.target.envelope.type).toBe('MultiPolygon');
    expect(snapshot.target.envelope.coordinates).toHaveLength(2);
    expect(snapshot.fineCountryInputs.map(p => p.countryId)).toEqual(['AAA', 'BBB']);
    expect(snapshot.preservation.nonTargetCellIds).toEqual(f.ids.slice(3));
    expect(snapshot.preservation.roots.features).toBe(sha(canonicalStringify(Object.fromEntries(f.features.slice(3).map(f => [f.id, f])))));
    await expect(assertCandidateBaselineCurrent({workspaceRoot: f.root, snapshot})).resolves.toBeUndefined();
  });

  it.each(['seed', 'aggregate-seed', 'duplicate-record', 'duplicate-parent', 'lock-country', 'stage', 'ambiguous', 'missing-bundle', 'missing-file', 'geometry-root', 'metadata-ref', 'raw-pin', 'lfs'])('rejects %s without historical fallback', async corruption => {
    const f = diskFixture({corruption});
    await expect(readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA')})).rejects.toThrow();
  });

  it('rejects an unregistered country even when a valid input exists', async () => {
    const f = diskFixture();
    await expect(readCandidateBaseline({workspaceRoot: f.root, countryId: country('CCC')})).rejects.toThrow('UNREGISTERED_COUNTRY');
  });

  it.each(['pointer', 'input', 'code', 'missing'])('rejects stale %s bytes after capture', async what => {
    const f = diskFixture(), snapshot = await readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA')});
    const pin = what === 'pointer' ? snapshot.base.geographyPointer : what === 'code' ? snapshot.base.codePins[0] : snapshot.base.canonicalBundle;
    if (what === 'missing') fs.unlinkSync(path.join(f.root, pin.path));
    else fs.appendFileSync(path.join(f.root, pin.path), '\n');
    await expect(assertCandidateBaselineCurrent({workspaceRoot: f.root, snapshot})).rejects.toThrow('STALE_BASELINE');
  });

  it('rejects a physical junction outside the workspace', async () => {
    const f = diskFixture(), outside = diskFixture();
    const directory = path.join(f.root, 'fixtures/geography');
    fs.rmSync(directory, {recursive: true});
    fs.symlinkSync(path.join(outside.root, 'fixtures/geography'), directory, 'junction');
    await expect(readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA')})).rejects.toThrow('UNSAFE_PATH');
    fs.unlinkSync(directory);
  });

  it('captures a new latest catalog and changed non-target bytes instead of retaining old snapshot state', async () => {
    const first = diskFixture(), second = diskFixture({changedNeighbor: true, bundleFirst: true});
    const a = await readCandidateBaseline({workspaceRoot: first.root, countryId: country('AAA')});
    const b = await readCandidateBaseline({workspaceRoot: second.root, countryId: country('AAA')});
    expect(b.target).toEqual(a.target);
    expect(b.base.contentRoot).not.toBe(a.base.contentRoot);
    expect(b.base.catalogRef.geometryRoot).not.toBe(a.base.catalogRef.geometryRoot);
    expect(b.preservation.nonTargetCellIds).toEqual(a.preservation.nonTargetCellIds);
    expect(b.preservation.roots.features).not.toBe(a.preservation.roots.features);
    const neighbor = await readCandidateBaseline({workspaceRoot: second.root, countryId: country('BBB')});
    expect(neighbor.target.cells).toHaveLength(2);
    expect(neighbor.target.cells[1].province.geometryStatus).toBe('source-free');
  });

  it('rejects a pointer changed during capture, including changes with the same parsed JSON', async () => {
    const f = diskFixture(), original = fs.readFileSync;
    let changed = false;
    vi.spyOn(fs, 'readFileSync').mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
      const bytes = original(...args);
      if (!changed && String(args[0]) === path.join(f.root, f.canonicalPin.path)) {
        changed = true; fs.appendFileSync(path.join(f.root, f.catalogPointer.path), '\n');
      }
      return bytes;
    });
    await expect(readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA')})).rejects.toThrow('STALE_BASELINE');
  });

  it('pins consumed reader code before capture and rejects code edited during the read', async () => {
    const f = diskFixture(), original = fs.readFileSync;
    let changed = false;
    vi.spyOn(fs, 'readFileSync').mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
      const bytes = original(...args);
      if (!changed && String(args[0]) === path.join(f.root, f.canonicalPin.path)) {
        changed = true; fs.appendFileSync(path.join(f.root, BASELINE_READER_CODE_PATHS[0]), '\n');
      }
      return bytes;
    });
    await expect(readCandidateBaseline({workspaceRoot: f.root, countryId: country('AAA')})).rejects.toThrow('STALE_BASELINE');
  });
});
