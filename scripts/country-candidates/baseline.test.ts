import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import ts from 'typescript';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {BASELINE_READER_CODE_PATHS, readCandidateBaseline, assertCandidateBaselineCurrent} from './baseline';
import {baselineSnapshotSchema} from './contracts';
import {rectangle, fixtureTerritory} from './test-only/fixtures';
import {createStateProvinceContractFixture} from '../../src/lib/test-only/state-province-contract-fixture';
import {geographyCountryIdSchema, sealGeographyMetadata, countGeographyCountry, type GeographyArtifact} from '../../src/lib/geography/state-province-contract';
import {canonicalStringify} from '../../src/lib/world/canonical-serializer';

const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const json = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');
const country = geographyCountryIdSchema.parse;
const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of temporary.splice(0)) {
    const allowed = fs.realpathSync(path.resolve('.tmp/country-candidate-baseline-tests')) + path.sep;
    if (!fs.realpathSync(root).startsWith(allowed)) throw Error('Unsafe fixture cleanup path');
    fs.rmSync(root, {recursive: true, force: true});
  }
});

/** Production-shaped tiny files in an isolated root. Uses the same reader and metadata admission. */
function diskFixture(options: {changedNeighbor?: boolean; corruption?: string; bundleFirst?: boolean} = {}) {
  const parent = path.resolve('.tmp/country-candidate-baseline-tests');
  fs.mkdirSync(parent, {recursive: true});
  const root = fs.mkdtempSync(path.join(parent, 'run-')); temporary.push(root);
  const write = (file: string, value: unknown, raw = false): GeographyArtifact => {
    const bytes = raw ? Buffer.from(value as Uint8Array) : json(value);
    const output = path.join(root, file); fs.mkdirSync(path.dirname(output), {recursive: true}); fs.writeFileSync(output, bytes);
    return {path: file, sha256: sha(bytes), byteLength: bytes.length};
  };
  for (const file of BASELINE_READER_CODE_PATHS) write(file, fs.readFileSync(file), true);
  const f = createStateProvinceContractFixture();
  for (const [file, bytes] of f.files) write(file, bytes, true);
  const administrative = f.context.administrativeParents.map(({ordinal, ...p}) => {void ordinal; return p;});
  const seedA = fixtureTerritory('aggregate-seed-a'), seedB = fixtureTerritory('aggregate-seed-b');
  const previous = f.ids.map((id, i) => ({oldTerritoryId: id, seedParentIds: i < 2 ? [seedA, seedB] : [id],
    sourceCountryId: i < 3 ? 'AAA' : 'BBB', start: i, count: 1}));
  // Two cells share a representative previous parent but retain distinct per-cell seed subsets.
  previous[0].count = 2; previous[1].count = 0;
  previous.splice(1, 1);
  const geometries = [rectangle(0, 0, 1, 1), rectangle(1, 0, 1, 1), rectangle(5, 0, 2, 2), rectangle(10, 0, 1, 1), rectangle(12, 0, 1, 1)];
  if (options.changedNeighbor) geometries[3] = rectangle(10, 0, 1, 2);
  geometries[2].coordinates.push(rectangle(5.5, 0.5, 1, 1).coordinates[0].slice().reverse());
  const features = f.ids.map((id, i) => ({type: 'Feature', id, properties: {countryId: i < 3 ? 'AAA' : 'BBB',
    administrativeParentKey: administrative[f.context.cells[i].administrativeOrdinal - 1].parentKey,
    seedParentIds: [i === 0 ? seedA : i === 1 ? seedB : id]}, geometry: geometries[i]}));
  const records = features.map((f, i) => ({id: f.id, countryId: f.properties.countryId,
    administrativeParentKey: f.properties.administrativeParentKey, previousParentId: i < 2 ? features[0].id : f.id,
    seedParentIds: f.properties.seedParentIds}));
  if (options.corruption === 'seed') features[0].properties.seedParentIds = [seedB];
  if (options.corruption === 'aggregate-seed') previous[0].seedParentIds.push(fixtureTerritory('unexplained-seed'));
  if (options.corruption === 'duplicate-record') records[1].id = records[0].id;
  const sourcePin = f.metadata.provenance.inputs[0];
  const sourceLocks = ['AAA', 'BBB'].map(countryId => ({countryId, sources: [{sourceId: 'fixture', artifact: sourcePin}], normalizedInput: sourcePin}));
  const sourceLockArtifacts = sourceLocks.map(lock => ({...write(`fixtures/${lock.countryId}/lock.json`, lock), countryId: lock.countryId}));
  const hierarchyArtifacts = ['AAA', 'BBB'].map(countryId => ({...write(`fixtures/${countryId}/hierarchy.json`, {countryId, macroGroups: []}), countryId}));
  if (options.corruption === 'lock-country') sourceLockArtifacts[0] = {...write('fixtures/AAA/lock.json', {...sourceLocks[0], countryId: 'BBB'}), countryId: 'AAA'};
  const bundle = {schemaVersion: 'prompt19-joined-world-input-v1', records, features, edges: [], parents: {administrative: [...administrative], previous: [...previous]},
    regionNames: {'AAA:west': {name: 'West'}, 'BBB:east': {name: 'East'}}, report: {sourceLockArtifacts, hierarchyArtifacts}};
  if (options.corruption === 'duplicate-parent') bundle.parents.administrative.push(bundle.parents.administrative[0]);
  const canonicalPin = write('fixtures/current-canonical.json', bundle);
  const geometryRoot = sha(json(features.map((f, i) => ({type: 'Feature', id: i + 1, properties: {}, geometry: f.geometry}))));
  const ref = {...f.catalog.ref, geometryRoot, manifestPath: `/data/territory-catalog/${f.catalog.ref.catalogVersion}/manifest.json`};
  if (options.corruption === 'geometry-root') ref.geometryRoot = 'f'.repeat(64);
  const counts = {countries: 2, cells: 5, edges: 0, administrativeParents: administrative.length, previousParents: previous.length};
  const indexRoots = {catalogOrder: sha(json(f.ids)), administrativeMembership: sha(json(administrative)), previousParent: sha(json(previous))};
  const deliveryRef = {catalogVersion: ref.catalogVersion, geometryRoot, topologyRoot: ref.topologyRoot, renderArtifactRoot: ref.renderArtifactRoot,
    catalogOrderRoot: indexRoots.catalogOrder, administrativeMembershipRoot: indexRoots.administrativeMembership, previousParentRoot: indexRoots.previousParent};
  const deliveryRoot = 'fixtures/delivery';
  const artifacts: GeographyArtifact[] = [];
  const deliver = (file: string, value: unknown) => {
    const p = write(`${deliveryRoot}/${file}`, file.endsWith('.gz') ? gzipSync(json(value)) : json(value), true);
    const relative = {...p, path: file}; artifacts.push(relative); return relative;
  };
  deliver('catalog.json', {schemaVersion: 'operational-catalog-v1', catalogRef: ref, counts, indexRoots, countryOrder: ['AAA', 'BBB']});
  deliver('manifest.json', {schemaVersion: 'operational-world-delivery-v2', ref: deliveryRef, counts});
  const dummy = write('fixtures/unrelated-input.json', {fixture: true});
  const provenance = {stage: options.corruption === 'stage' ? 'unknown-future-stage' : '19-02-C', inputRoot: canonicalPin.sha256,
    inputs: options.bundleFirst ? [canonicalPin, dummy] : [dummy, canonicalPin], fineCountries: ['AAA', 'BBB'],
    sourceLocks, sourceLockArtifacts, hierarchyArtifacts, codeInputs: []};
  if (options.corruption === 'ambiguous') provenance.inputs.push({...canonicalPin, path: 'fixtures/alias.json'});
  if (options.corruption === 'missing-bundle') provenance.inputs = [dummy];
  const provenanceDelivery = deliver('provenance.json', provenance);
  deliver('metadata/parents.json.gz', {administrative, previous});
  const countries = ['AAA', 'BBB'].map((countryId, i) => ({countryId, cellCount: i === 0 ? 3 : 2,
    metadata: deliver(`metadata/${countryId}.json.gz`, {countryId,
      columns: ['cellOrdinal', 'cellId', 'administrativeOrdinal', 'previousParentOrdinal'],
      rows: f.context.cells.filter(c => c.sourceCountryId === countryId).map(c => [c.ordinal, c.id, c.administrativeOrdinal, c.ordinal <= 2 ? 1 : c.ordinal - 1])})}));
  deliver('detail-index.json', {schemaVersion: 'operational-world-delivery-v2', ref: deliveryRef, countries});
  const index = write(`${deliveryRoot}/artifact-index.json`, {schemaVersion: 'operational-world-delivery-v2', artifacts});
  const catalogPointer = write('data/runtime/operational-catalog/current.json', {catalogVersion: ref.catalogVersion, root: deliveryRoot,
    index: {sha256: index.sha256, byteLength: index.byteLength}});
  const {metadataRef: _metadataRef, ...body} = structuredClone(f.metadata); void _metadataRef;
  body.catalogRef = ref;
  body.provinces[3].precision = 'fine'; // The preserved country is also fine; no special real-country list.
  body.provinces[4].precision = 'residual';
  body.provenance.inputs.push(canonicalPin, {...provenanceDelivery, path: `${deliveryRoot}/provenance.json`},
    ...sourceLockArtifacts.map(({countryId, ...p}) => {void countryId; return p;}), ...hierarchyArtifacts.map(({countryId, ...p}) => {void countryId; return p;}));
  for (const c of body.countries) c.counts = countGeographyCountry(body, c.sourceCountryId);
  if (options.corruption === 'metadata-ref') body.catalogRef = {...body.catalogRef, topologyRoot: 'f'.repeat(64)};
  const metadata = sealGeographyMetadata(body);
  const metadataPin = write('fixtures/geography/active-metadata.json.gz', gzipSync(json(metadata)), true);
  const admissionPin = write('fixtures/geography/active-admission.json', {...f.admission, catalogRef: ref, metadataRef: metadata.metadataRef});
  const manifest = write('fixtures/geography/active-manifest.json', {schemaVersion: 'state-province-manifest-v1', purpose: 'production',
    catalogRef: ref, metadataRef: metadata.metadataRef, metadata: metadataPin, admission: admissionPin});
  write('data/runtime/geography/current.json', {schemaVersion: 'geography-registry-v1', catalogRef: ref, metadataRef: metadata.metadataRef, manifest});
  if (options.corruption === 'raw-pin') fs.appendFileSync(path.join(root, sourcePin.path), 'changed');
  if (options.corruption === 'missing-file') fs.unlinkSync(path.join(root, canonicalPin.path));
  if (options.corruption === 'lfs') fs.writeFileSync(path.join(root, canonicalPin.path), 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64));
  return {root, write, canonicalPin, catalogPointer, metadata, records, features, seedA, seedB, ids: f.ids};
}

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
