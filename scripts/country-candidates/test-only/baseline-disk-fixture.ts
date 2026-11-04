import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {BASELINE_READER_CODE_PATHS} from '../baseline';
import {rectangle, fixtureTerritory} from './fixtures';
import {createStateProvinceContractFixture} from '../../../src/lib/test-only/state-province-contract-fixture';
import {sealGeographyMetadata, countGeographyCountry, type GeographyArtifact} from '../../../src/lib/geography/state-province-contract';

export const baselineFixtureRoots: string[] = [];
const temporary = baselineFixtureRoots;
const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const json = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');

/** Production-shaped tiny files in an isolated root. Uses the same reader and metadata admission. */
export function createBaselineDiskFixture(options: {changedNeighbor?: boolean; corruption?: string; bundleFirst?: boolean; root?: string; withBoundary?: boolean; mixedTarget?: boolean} = {}) {
  const parent = path.resolve('.tmp/country-candidate-baseline-tests');
  fs.mkdirSync(parent, {recursive: true});
  const root = options.root ?? fs.mkdtempSync(path.join(parent, 'run-'));
  if (!temporary.includes(root)) temporary.push(root);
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
  if (options.withBoundary) geometries[3] = rectangle(2, 0, 1, 1);
  if (options.changedNeighbor) geometries[3] = rectangle(options.withBoundary ? 2 : 10, 0, 1, 2);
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
  const edges = options.withBoundary ? [
    {id: 'internal-AAA', leftTerritoryId: f.ids[0], rightTerritoryId: f.ids[1], geometry: {type: 'LineString', coordinates: [[1, 0], [1, 1]]}},
    {id: 'shared-border', leftTerritoryId: f.ids[1], rightTerritoryId: f.ids[3], geometry: {type: 'LineString', coordinates: [[2, 0], [2, 1]]}},
    {id: 'coast-AAA', leftTerritoryId: f.ids[2], rightTerritoryId: null, geometry: {type: 'LineString', coordinates: [[5, 0], [7, 0]]}},
    {id: 'coast-BBB', leftTerritoryId: f.ids[4], rightTerritoryId: null, geometry: {type: 'LineString', coordinates: [[12, 0], [13, 0]]}},
  ] : [];
  const bundle = {schemaVersion: 'prompt19-joined-world-input-v1', records, features, edges, parents: {administrative: [...administrative], previous: [...previous]},
    regionNames: {'AAA:west': {name: 'West'}, 'BBB:east': {name: 'East'}}, report: {sourceLockArtifacts, hierarchyArtifacts}};
  if (options.corruption === 'duplicate-parent') bundle.parents.administrative.push(bundle.parents.administrative[0]);
  const canonicalPin = write('fixtures/current-canonical.json', bundle);
  const geometryRoot = sha(json(features.map((f, i) => ({type: 'Feature', id: i + 1, properties: {}, geometry: f.geometry}))));
  const ref = {...f.catalog.ref, geometryRoot, manifestPath: `/data/territory-catalog/${f.catalog.ref.catalogVersion}/manifest.json`};
  if (options.corruption === 'geometry-root') ref.geometryRoot = 'f'.repeat(64);
  const counts = {countries: 2, cells: 5, edges: edges.length, administrativeParents: administrative.length, previousParents: previous.length};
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
  if (options.mixedTarget) body.provinces[0].precision = 'coarse';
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
