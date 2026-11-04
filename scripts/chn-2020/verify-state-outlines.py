"""Independent delivered State-line vs actual province-union boundary check."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
from shapely.geometry import shape
ROOT=Path(__file__).resolve().parents[2]
def read(p):return json.loads((ROOT/p).read_bytes())
def pin(p):
    b=(ROOT/p).read_bytes();return dict(path=p,sha256=hashlib.sha256(b).hexdigest(),byteLength=len(b))
def verify(pointer_path):
    pointer=read(pointer_path);base=pointer['root']
    stamp=read(base+'/metadata/CHN-state-integration.json')
    p=stamp['membership'];assert pin(p['path'])==p
    members=read(p['path']);rows={r['provinceId']:r['stateId'] for r in members['provinces']}
    provenance=read(base+'/provenance.json');candidate=read(provenance['inputs'][0]['path'])
    unions=json.loads(gzip.decompress((ROOT/base/stamp['stateGeometry']['path']).read_bytes()))
    boundaries={f['id']:shape(f['geometry']).boundary for f in unions['features']}
    mismatches=[];count=0
    for edge in candidate['edges']:
        a=rows.get(edge['leftTerritoryId']);b=rows.get(edge['rightTerritoryId'])
        if not a or not b or a==b:continue
        line=shape(edge['geometry']);count+=1
        for side in (a,b):
            outside=line.difference(boundaries[side])
            if outside.length>0:mismatches.append(dict(edgeId=edge['id'],stateId=side,outsideBoundaryLengthDegrees=outside.length,bounds=outside.bounds))
    report=dict(schemaVersion='chn-state-outline-verification-v1',**{'pass':not mismatches},
        pointer=pin(pointer_path),membership=stamp['membership'],stateGeometry=stamp['stateGeometry'],
        stateBoundaryEdges=count,checkedSides=count*2,mismatches=mismatches,
        method='GEOS LineString difference from each of its two assigned State union boundaries. Strict zero positive length; no epsilon, buffer, snapping or coordinate modification.',
        code=pin('scripts/chn-2020/verify-state-outlines.py'))
    data=(json.dumps(report,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode()
    file='reports/chn-state-integration-20261104/outlines-'+hashlib.sha256(data).hexdigest()[:20]+'.json'
    if not (ROOT/file).exists():(ROOT/file).write_bytes(data)
    print(json.dumps(dict(report=pin(file),passed=report['pass'],edges=count,mismatches=len(mismatches),examples=mismatches[:3])),flush=True)
    assert not mismatches,'STATE_LINE_OUTSIDE_PROVINCE_UNION_BOUNDARY'
if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--pointer',required=True);verify(parser.parse_args().pointer)
