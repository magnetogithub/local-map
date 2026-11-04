"""Build a new immutable CHN membership + province-derived State union candidate.

Historical source parents/seed/previous lineage are not rewritten. All new spatial
allocations have game-assigned status, distinct from retained verified parents.
"""
import argparse
import copy
import hashlib
import json
import sys
sys.dont_write_bytecode = True
from collections import Counter
from pathlib import Path
import shapely
from shapely.geometry import shape, mapping
sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit_state_integration_support import ROOT, read, pin, checked, immutable, encoded

def prepare(preflight_path):
    audit=read(preflight_path)
    assert audit['schemaVersion']=='chn-state-integration-preflight-v1'
    checked(audit['baseline']['pointer'])
    assert all(pin('data/runtime/operational-catalog/current.json')[k]==audit['baseline']['pointer'][k] for k in ('sha256','byteLength')), 'STALE_BASELINE'
    assert not audit['positiveOverlapPairs'], 'EXISTING_PROVINCE_OVERLAPS'
    baseline=checked(audit['baseline']['bundle'])
    review_path='data/source-locks/chn-2020/state-integration-review.json'
    review=read(review_path)
    hierarchy=checked(audit['references']['hierarchy'])
    raw=checked(audit['references']['raw'])
    presentation=checked(audit['references']['presentation'])
    display={c['id']:c for c in presentation['cells']}
    raw_by={f['properties']['shapeID']:f for f in raw['features']}
    candidates={r['sourceFeatureId']:r for r in audit['rawUnresolved']}
    exceptions={r['sourceFeatureId']:r for r in review['familyExceptions']}
    sourcefree={r['provinceId']:r for r in review['sourceFree']}
    parents={p['parentKey']:p for p in baseline['parents']['administrative']}
    states={k:p for k,p in parents.items() if p['sourceCountryId']=='CHN' and p['kind']=='administrative'}
    assignments={a['sourceFeatureId']:a for a in hierarchy['assignments']}
    known_corrections=read('data/source-locks/chn-2020/province-link-references.json')
    correction_ids={r['sourceFeatureId'] for r in known_corrections['families']}
    merged=review['manualMergeResolution']
    merge_record=next(r for r in baseline['report']['manualCellMerge']['operations'] if r['mergedCellId']==merged['provinceId'])
    assert merge_record['mergeIntoCellId'] and merge_record['removeCellId']
    merge_before=checked(baseline['report']['manualCellMerge']['baseline']['bundle'])
    donor=next(f for f in merge_before['features'] if f['id']==merge_record['removeCellId'])
    donor_source=donor['properties']['fineSourceIdentity']['sourceFeatureId']
    features=[f for f in baseline['features'] if f['properties']['countryId']=='CHN']
    old_records={r['id']:r for r in baseline['records']}
    membership=[]
    geometries={}
    source_cells={}
    for f in sorted(features,key=lambda f:f['id']):
        p=f['properties']; fid=p.get('fineSourceIdentity',{}); fid=fid['sourceFeatureId'] if fid else None
        old=parents[p['administrativeParentKey']]
        status='game-assigned'
        if f['id']==merged['provinceId']:
            state=merged['stateId']; method='explicit-user-directed-merge-resolution'; reason=merged['reason']
        elif old['kind']=='administrative':
            state=old['parentKey']; status='verified'; method='retained-source-hierarchy'; reason='Retain previously admitted source-vintage parent. Exact 2020 administrative facts remain uncertified.'
            assert fid in assignments and state=='fine-macro:CHN:'+assignments[fid]['macroId']
        elif fid in exceptions:
            e=exceptions[fid];state=e['stateId'];method='reviewed-official-identity-and-source-location';reason=e['reason']
        elif fid:
            c=candidates[fid]; a=c['historicalADM1']; n=c['naturalEarth']
            assert a and n and a[0]['stateId']==n[0]['stateId'], 'UNREVIEWED_FAMILY:'+fid
            assert len(a)==1 or a[0]['share']>a[1]['share']
            assert len(n)==1 or n[0]['share']>n[1]['share']
            state=a[0]['stateId']; method='reviewed-two-source-location-and-family-lineage'
            reason='Pinned OSM ADM1 and independent Natural Earth ISO-identified region agree; whole source family is carried only within the fixed CHN game envelope. This is a game allocation, not official-code verification.'
            if fid in correction_ids: method='official-display-reference-and-two-source-location'
        else:
            e=sourcefree[f['id']];state=e['stateId'];method='reviewed-source-free-location';reason=e['location']+'; '+e['referenceId']+'; retain fixed country classification and source-free precision.'
        assert state in states, 'INVALID_STATE:'+state
        prior_display=display[f['id']]['renderProvinceId']
        if prior_display: assert state=='fine-macro:CHN:'+prior_display, 'DISPLAY_CONFLICT:'+f['id']
        links=[]
        for source in ([fid] if fid else [])+([donor_source] if f['id']==merged['provinceId'] else []):
            g=shape(raw_by[source]['geometry']); parts=list(g.geoms) if g.geom_type=='MultiPolygon' else [g]
            fg=shape(f['geometry'])
            indices=[i for i,part in enumerate(parts) if part.intersects(fg) and part.intersection(fg).area>0]
            links.append(dict(sourceFeatureId=source,componentIndices=indices,
                              role='merged-donor' if source==donor_source and source!=fid else 'current-family'))
            source_cells.setdefault(source,[]).append(f['id'])
        membership.append(dict(provinceId=f['id'],stateId=state,parentStatus=status,administrativeTruthClaim=status=='verified',
            method=method,reason=reason,previousStateId=old['parentKey'] if old['kind']=='administrative' else None,
            previousCatalogParentKey=old['parentKey'],previousDisplayStateId='fine-macro:CHN:'+prior_display if prior_display else None,
            sourceLinks=links,originalSourceParentId=p.get('sourceParentId'),
            evidence=[dict(artifact=pin(review_path),locator='policy' if fid not in exceptions else 'familyExceptions/'+fid,method=method),
                      dict(artifact=pin(preflight_path),locator='rawUnresolved/'+fid if fid in candidates else 'baseline/bundle',method='pinned-source-and-current-game-link')]))
        geometries.setdefault(state,[]).append(shape(f['geometry']))
    # Exact source feature ledger includes out-of-envelope sources and the donor's
    # many-to-one link. It does not pretend 2864 raw units are 3319 game units.
    ledger=[]
    source_trace={r['sourceFeatureId']:r for r in baseline['report']['incremental']['sourceTrace']}
    for fid,f in sorted(raw_by.items()):
        g=shape(f['geometry']); ids=sorted(set(source_cells.get(fid,[])))
        assigned=sorted({r['stateId'] for r in membership if r['provinceId'] in ids})
        ledger.append(dict(sourceFeatureId=fid,name=f['properties']['shapeName'],
            componentCount=len(g.geoms) if g.geom_type=='MultiPolygon' else 1,
            previouslyUnresolved=fid in candidates,provinceIds=ids,stateIds=assigned,
            disposition='linked-current-provinces' if ids else 'outside-fixed-CHN-game-envelope',originalSourceTrace=source_trace[fid],
            administrativeTruthClaim=fid in assignments,
            method=assignments[fid]['method'] if fid in assignments else 'reviewed-game-allocation' if ids else 'preserve-country-classification-no-polygon-added'))
    inputs=dict(audit=audit['baseline'],preflight=pin(preflight_path),references=audit['references'],review=pin(review_path),
                officialDisplayCorrections=pin('data/source-locks/chn-2020/province-link-references.json'))
    code=[pin('scripts/chn-2020/prepare-state-integration.py'),pin('scripts/chn-2020/audit_state_integration_support.py')]
    data=dict(schemaVersion='chn-state-membership-v1',countryId='CHN',scenarioDate='2020-01-01',
        inputs=inputs,code=code,states=sorted(states),provinces=membership,sourceFeatures=ledger,
        policy=review['policy'],temporalLimitation=review['temporalLimitation'],
        counts=dict(states=len(states),provinces=len(membership),rawFeatures=len(raw_by),rawComponents=sum(r['componentCount'] for r in ledger),
                    parentStatus=dict(Counter(r['parentStatus'] for r in membership)),sourceFree=len(sourcefree),
                    previouslyUnresolved=len(candidates),outsideEnvelope=sum(not r['provinceIds'] for r in ledger)))
    membership_pin=immutable('membership', 'membership.json', data)
    union_features=[]
    for state,gs in sorted(geometries.items()):
        union=shapely.union_all(gs)
        assert union.is_valid and not union.is_empty, 'INVALID_STATE_UNION:'+state
        label=union.representative_point()
        union_features.append(dict(type='Feature',id=state,properties=dict(stateId=state,provinceCount=len(gs),label=[label.x,label.y]),geometry=mapping(union)))
    geometry_pin=immutable('state-unions','states.geojson',dict(type='FeatureCollection',membership=membership_pin,
        coordinatePolicy='Unrounded current IEEE-754 coordinates; GEOS union without grid_size, snap, buffer or province mutation.',features=union_features))
    candidate=copy.deepcopy(baseline)
    rows={r['provinceId']:r for r in membership}
    for r in candidate['records']:
        if r['countryId']=='CHN':r['administrativeParentKey']=rows[r['id']]['stateId']
    for f in candidate['features']:
        if f['properties']['countryId']=='CHN':f['properties']['administrativeParentKey']=rows[f['id']]['stateId']
    used={r['administrativeParentKey'] for r in candidate['records']}
    candidate['parents']['administrative']=[p for p in candidate['parents']['administrative'] if p['parentKey'] in used]
    by_id={r['id']:r for r in candidate['records']}
    for e in candidate['edges']:
        left=by_id[e['leftTerritoryId']];right=by_id.get(e['rightTerritoryId'])
        if right and left['countryId']=='CHN' and right['countryId']=='CHN':
            different=left['administrativeParentKey']!=right['administrativeParentKey']
            e['boundaryClass']='administrative' if different else 'operational'
            e.setdefault('flags',{})['administrative']=different;e['flags']['residual']=False
    candidate['report']['stateIntegration']=dict(schemaVersion='chn-state-integration-v1',countryId='CHN',
        baseline=dict(pointer=audit['baseline']['pointer'],bundle=audit['baseline']['bundle'],provenance=audit['baseline']['provenance']),
        membership=membership_pin,stateGeometry=geometry_pin,code=code,
        method='Reclassify CHN parents only; preserve all province/edge IDs, exact coordinates, seed/previous lineage and historical proofs. State outlines are the union of assigned live provinces.')
    candidate_pin=immutable('candidate','joined-world-input.json',candidate)
    result=dict(candidate=candidate_pin,membership=membership_pin,stateGeometry=geometry_pin,counts=data['counts'])
    print(json.dumps(result,ensure_ascii=False),flush=True)
    return result

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--preflight',required=True)
    prepare(parser.parse_args().preflight)
