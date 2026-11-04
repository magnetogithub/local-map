import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {describe, expect, it} from 'vitest';
import {readCandidateBaseline, assertCandidateBaselineCurrent} from './baseline';
import {geographyCountryIdSchema, geographyMetadataSchema} from '../../src/lib/geography/state-province-contract';

describe('offline active canonical input regression', () => {
  it('reads every currently adopted fine country without mutating either pointer', async () => {
    const pointerPaths = ['data/runtime/operational-catalog/current.json', 'data/runtime/geography/current.json'];
    const before = pointerPaths.map(p => fs.readFileSync(p));
    const pointer = JSON.parse(before[0].toString());
    const provenance = JSON.parse(fs.readFileSync(`${pointer.root}/provenance.json`, 'utf8'));
    const geography = JSON.parse(before[1].toString());
    const manifest = JSON.parse(fs.readFileSync(geography.manifest.path, 'utf8'));
    const metadata = geographyMetadataSchema.parse(JSON.parse(gunzipSync(fs.readFileSync(manifest.metadata.path)).toString()));
    const countries = provenance.fineCountries ?? provenance.sourceLockArtifacts.map((p: {countryId: string}) => p.countryId);
    expect(countries.length).toBeGreaterThan(0);
    let contentRoot: string | null = null;
    for (const id of [...countries].sort()) {
      const snapshot = await readCandidateBaseline({workspaceRoot: process.cwd(), countryId: geographyCountryIdSchema.parse(id)});
      const expected = metadata.provinces.filter(p => p.sourceCountryId === id);
      expect(snapshot.base.catalogRef).toEqual(geography.catalogRef);
      expect(snapshot.base.metadataRef).toEqual(geography.metadataRef);
      expect(snapshot.base.canonicalBundle.sha256).toBe(provenance.inputRoot);
      expect(snapshot.target.cells.map(c => c.province).sort((a, b) => a.provinceId.localeCompare(b.provinceId)))
        .toEqual(expected.sort((a, b) => a.provinceId.localeCompare(b.provinceId)));
      expect(snapshot.preservation.nonTargetCellIds).toEqual(metadata.provinces.filter(p => p.sourceCountryId !== id).map(p => p.provinceId).sort());
      expect(snapshot.fineCountryInputs.map(p => p.countryId)).toEqual([...countries].sort());
      if (contentRoot) expect(snapshot.base.contentRoot).toBe(contentRoot);
      contentRoot = snapshot.base.contentRoot;
      await assertCandidateBaselineCurrent({workspaceRoot: process.cwd(), snapshot});
      console.log(JSON.stringify({countryId: id, base: contentRoot, canonicalBundle: snapshot.base.canonicalBundle,
        targetCells: expected.length, precision: Object.fromEntries(['fine', 'coarse', 'residual'].map(k => [k, expected.filter(p => p.precision === k).length])),
        unassignedParents: expected.filter(p => p.stateId === null).length,
        transitiveSeeds: new Set(snapshot.target.cells.flatMap(c => c.seedParentIds)).size,
        inputPins: snapshot.base.inputPins.length, codePins: snapshot.base.codePins.length,
        preservedCells: snapshot.preservation.nonTargetCellIds.length, preservedRoots: snapshot.preservation.roots}));
    }
    expect(pointerPaths.map(p => fs.readFileSync(p))).toEqual(before);
  }, 300_000);
});
