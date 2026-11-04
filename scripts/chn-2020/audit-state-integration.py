"""Read-only preflight: actual active inputs, independent spatial candidates and overlaps.

Candidates are NOT parent decisions. No source, catalog or geometry is modified.
"""
import hashlib
import json
from pathlib import Path
from collections import Counter
import shapely
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[2]

def read(p):
    return json.loads((ROOT / p).read_text('utf-8'))

def pin(p):
    b = (ROOT / p).read_bytes()
    return dict(path=p, sha256=hashlib.sha256(b).hexdigest(), byteLength=len(b))

def checked(p):
    assert pin(p['path']) == {k: p[k] for k in ('path', 'sha256', 'byteLength')}, p
    return read(p['path'])

def snapshot(p):
    data=(ROOT/p).read_bytes();key=hashlib.sha256(data).hexdigest()
    destination='data/derived/chn-2020/state-integration-baseline-'+key[:20]+'/'+Path(p).parent.name+'-pointer.json'
    target=ROOT/destination;target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists():assert target.read_bytes()==data
    else:target.write_bytes(data)
    return pin(destination)

def overlaps(g, refs):
    result = []
    for sid, rg in refs:
        if g.intersects(rg):
            area = g.intersection(rg).area
            if area > 0:
                result.append(dict(stateId=sid, share=area/g.area))
    return sorted(result, key=lambda r: (-r['share'], r['stateId']))

def main():
    pointer = read('data/runtime/operational-catalog/current.json')
    index = checked(dict(path=pointer['root']+'/artifact-index.json', **pointer['index']))
    pp = next(p for p in index['artifacts'] if p['path'] == 'provenance.json')
    prov = checked(dict(pp, path=pointer['root']+'/provenance.json'))
    bp = next(p for p in prov['inputs'] if p['sha256'] == prov['inputRoot'])
    bundle = checked(bp)
    hierarchy = read('data/source-locks/chn-2020/CHN-hierarchy.json')
    raw = checked(hierarchy['sourceFine'])
    adm1 = checked(hierarchy['sourceAdmin1']['artifact'])
    macro = {m['sourceFeatureId']: 'fine-macro:CHN:'+m['macroId'] for m in hierarchy['macroGroups']}
    refs = [(macro[f['properties']['shapeID']], shape(f['geometry'])) for f in adm1['features']]
    # Numeric ISO crosswalk comes from the already pinned OSM ADM1 macro records.
    # Use ISO identifiers; NE postal abbreviations differ (Hebei HB, Hubei HU).
    iso_postal = {'11':'BJ','12':'TJ','13':'HE','14':'SX','15':'NM','21':'LN','22':'JL','23':'HL',
                  '31':'SH','32':'JS','33':'ZJ','34':'AH','35':'FJ','36':'JX','37':'SD','41':'HA',
                  '42':'HB','43':'HN','44':'GD','45':'GX','46':'HI','50':'CQ','51':'SC','52':'GZ',
                  '53':'YN','54':'XZ','61':'SN','62':'GS','63':'QH','64':'NX','65':'XJ'}
    postal_state = {v: 'fine-macro:CHN:macro:CHN:CN-'+k for k,v in iso_postal.items()}
    ne = read('data/raw/ne_10m_admin_1_states_provinces.geojson')
    nrefs = [(postal_state[f['properties']['iso_3166_2'][3:]], shape(f['geometry'])) for f in ne['features']
             if f['properties']['adm0_a3']=='CHN' and f['properties']['iso_3166_2'][3:] in postal_state]
    pres_path = 'data/derived/chn-2020/province-render-8b7fa995667410d4d2be/index.json'
    presentation = read(pres_path)
    display = {r['id']: r for r in presentation['cells']}
    cells = [f for f in bundle['features'] if f['properties']['countryId']=='CHN']
    gs = [shape(f['geometry']) for f in cells]
    tree = shapely.STRtree(gs)
    pairs = []
    for i,g in enumerate(gs):
        for j in tree.query(g, predicate='intersects'):
            if int(j)<=i: continue
            x = g.intersection(gs[j])
            if x.area>0:
                pairs.append(dict(left=cells[i]['id'], right=cells[j]['id'], areaDegrees2=x.area,
                                  bounds=x.bounds))
    source_cells = {}
    for f in cells:
        p=f['properties']; identity=p.get('fineSourceIdentity')
        if identity: source_cells.setdefault(identity['sourceFeatureId'], []).append(f['id'])
    unresolved = {r['sourceFeatureId'] for r in hierarchy['unresolved']}
    raw_records = []
    for f in raw['features']:
        p=f['properties']; fid=p['shapeID']
        if fid not in unresolved: continue
        g=shape(f['geometry'])
        raw_records.append(dict(sourceFeatureId=fid, name=p['shapeName'], bounds=g.bounds,
            components=len(g.geoms) if g.geom_type=='MultiPolygon' else 1,
            provinceIds=source_cells.get(fid, []), historicalADM1=overlaps(g,refs), naturalEarth=overlaps(g,nrefs)))
    exceptional=[]
    for f,g in zip(cells,gs):
        if display[f['id']]['renderProvinceId'] is None or not f['properties'].get('fineSourceIdentity'):
            exceptional.append(dict(provinceId=f['id'], properties=f['properties'], bounds=g.bounds,
                components=len(g.geoms) if g.geom_type=='MultiPolygon' else 1,
                historicalADM1=overlaps(g,refs), naturalEarth=overlaps(g,nrefs)))
    report=dict(schemaVersion='chn-state-integration-preflight-v1', administrativeTruthClaim=False,
        baseline=dict(pointer=snapshot('data/runtime/operational-catalog/current.json'), bundle=bp,
                      geographyPointer=snapshot('data/runtime/geography/current.json'), provenance=pin(pointer['root']+'/provenance.json')),
        references=dict(hierarchy=pin('data/source-locks/chn-2020/CHN-hierarchy.json'),raw=hierarchy['sourceFine'],
                        historicalADM1=hierarchy['sourceAdmin1']['artifact'], naturalEarth=pin('data/raw/ne_10m_admin_1_states_provinces.geojson'), presentation=pin(pres_path)),
        code=[pin('scripts/chn-2020/audit-state-integration.py')],
        counts=dict(rawFeatures=len(raw['features']),rawComponents=sum(len(shape(f['geometry']).geoms) if f['geometry']['type']=='MultiPolygon' else 1 for f in raw['features']),
                    confirmedRaw=len(hierarchy['assignments']),unresolvedRaw=len(unresolved),provinces=len(cells),
                    sourceFree=sum(not f['properties'].get('fineSourceIdentity') for f in cells),
                    displayUnassigned=sum(display[f['id']]['renderProvinceId'] is None for f in cells),positiveOverlapPairs=len(pairs)),
        areaPolicy='GEOS IEEE double overlay in CRS84 square degrees; positive-area predicate has no tolerance. No buffer, snap or coordinate modification.',
        runtime=dict(shapely=shapely.__version__,GEOS=shapely.geos_version_string),
        rawUnresolved=raw_records,exceptionalProvinces=exceptional,positiveOverlapPairs=pairs,
        manualMerges=bundle['report'].get('manualCellMerge'))
    data=(json.dumps(report,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode()
    dest=ROOT/('reports/chn-state-integration-20261104/preflight-'+hashlib.sha256(data).hexdigest()[:20]+'.json')
    dest.parent.mkdir(parents=True,exist_ok=True)
    if dest.exists(): assert dest.read_bytes()==data, 'IMMUTABLE_REPORT_CHANGED'
    else: dest.write_bytes(data)
    print(json.dumps(dict(report=pin(dest.relative_to(ROOT).as_posix()),counts=report['counts']),ensure_ascii=False),flush=True)

if __name__=='__main__': main()
