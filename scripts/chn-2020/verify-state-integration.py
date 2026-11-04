"""Independent acceptance for CHN State reclassification; never imports producer.

No epsilon permits missing land or overlap. Existing province coordinates, holes,
components and all non-target records are compared as exact JSON values first.
"""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
from collections import Counter
import shapely
from shapely.geometry import shape
ROOT=Path(__file__).resolve().parents[2]
def read(p):return json.loads((ROOT/p).read_text('utf-8'))
def pin(p):
    b=(ROOT/p).read_bytes();return dict(path=p,sha256=hashlib.sha256(b).hexdigest(),byteLength=len(b))
def checked(p):
    assert pin(p['path'])=={k:p[k] for k in ('path','sha256','byteLength')},'PIN_CHANGED:'+p['path']
    return read(p['path'])

def verify(candidate_path):
    b=read(candidate_path);stage=b['report']['stateIntegration']
    assert stage['schemaVersion']=='chn-state-integration-v1'
    old=checked(stage['baseline']['bundle'])
    m=checked(stage['membership']);geometry=checked(stage['stateGeometry'])
    assert geometry['membership']==stage['membership']
    for p in stage['code']+m['code']:checked_code=(ROOT/p['path']).read_bytes();assert hashlib.sha256(checked_code).hexdigest()==p['sha256'] and len(checked_code)==p['byteLength']
    audit=checked(m['inputs']['preflight']);review=checked(m['inputs']['review'])
    for p in audit['references'].values():checked(p)
    hierarchy=checked(audit['references']['hierarchy']);raw=checked(audit['references']['raw'])
    before={f['id']:f for f in old['features']};after={f['id']:f for f in b['features']}
    br={r['id']:r for r in old['records']};ar={r['id']:r for r in b['records']}
    assert len(before)==len(old['features'])==len(after)==len(b['features'])
    assert set(before)==set(after)==set(br)==set(ar), 'PROVINCE_ID_SET'
    assert b['parents']['previous']==old['parents']['previous'],'PREVIOUS_PARENT_MUTATION'
    oldparents={p['parentKey']:p for p in old['parents']['administrative']}
    parents={p['parentKey']:p for p in b['parents']['administrative']}
    assert len(parents)==len(b['parents']['administrative'])
    for k,p in parents.items():assert p==oldparents[k], 'PARENT_IDENTITY_MUTATION'
    states={k for k,p in parents.items() if p['sourceCountryId']=='CHN' and p['kind']=='administrative'}
    assert set(m['states'])==states
    assert states=={'fine-macro:CHN:'+g['macroId'] for g in hierarchy['macroGroups']}
    target={fid for fid,f in before.items() if f['properties']['countryId']=='CHN'}
    rows={r['provinceId']:r for r in m['provinces']}
    assert set(rows)==target and len(rows)==len(m['provinces']),'MEMBERSHIP_OMITTED_OR_DUPLICATED'
    assert set(parents)=={r['administrativeParentKey'] for r in b['records']},'EMPTY_OR_MISSING_PARENT'
    for fid in before:
        if fid not in target:
            assert before[fid]==after[fid] and br[fid]==ar[fid], 'NON_TARGET_MUTATED:'+fid
            continue
        row=rows[fid];sid=row['stateId']
        assert sid in states and parents[sid]['sourceCountryId']=='CHN','INVALID_STATE:'+fid
        assert row['parentStatus'] in ('verified','game-assigned')
        assert row['administrativeTruthClaim']==(row['parentStatus']=='verified')
        expected=json.loads(json.dumps(before[fid]));expected['properties']['administrativeParentKey']=sid
        assert after[fid]==expected,'PROVINCE_GEOMETRY_OR_HISTORY_MUTATED:'+fid
        expected=dict(br[fid],administrativeParentKey=sid)
        assert ar[fid]==expected,'RECORD_LINEAGE_MUTATED:'+fid
        assert row['previousCatalogParentKey']==br[fid]['administrativeParentKey']
        assert row['originalSourceParentId']==before[fid]['properties'].get('sourceParentId')
        if row['parentStatus']=='verified':assert row['previousStateId']==sid
        assert row['evidence'] and row['reason'] and row['method']
    # Independently classify all edges, preserving geometry, ID, incidence and all
    # non-CHN edge metadata. Historical proof objects are compared unchanged.
    assert len(b['edges'])==len(old['edges'])
    changed_edges=0
    for e,prev in zip(b['edges'],old['edges']):
        expected=json.loads(json.dumps(prev));l=ar[e['leftTerritoryId']];r=ar.get(e['rightTerritoryId'])
        if r and l['countryId']=='CHN' and r['countryId']=='CHN':
            diff=l['administrativeParentKey']!=r['administrativeParentKey']
            expected['boundaryClass']='administrative' if diff else 'operational'
            expected.setdefault('flags',{})['administrative']=diff;expected['flags']['residual']=False
        assert e==expected,'UNEXPECTED_EDGE_MUTATION:'+e['id']
        changed_edges+=e!=prev
    for k in old['report']:assert b['report'][k]==old['report'][k], 'HISTORICAL_PROOF_MUTATED:'+k
    assert b['regionNames']==old['regionNames']
    # Original raw feature/component coverage is a separate ledger. All 1201
    # formerly unresolved records must be individually present, including the
    # excluded non-CHN sources and the donor of the retained manual merge.
    ledger={r['sourceFeatureId']:r for r in m['sourceFeatures']}
    rawids={f['properties']['shapeID'] for f in raw['features']}
    rawgeoms={f['properties']['shapeID']:shape(f['geometry']) for f in raw['features']}
    assert len(ledger)==len(m['sourceFeatures'])==len(rawids) and set(ledger)==rawids
    unresolved={r['sourceFeatureId'] for r in hierarchy['unresolved']}
    assert {r['sourceFeatureId'] for r in ledger.values() if r['previouslyUnresolved']}==unresolved
    links={fid:set() for fid in rawids}
    for row in rows.values():
        primary=before[row['provinceId']]['properties'].get('fineSourceIdentity')
        if primary:assert any(l['sourceFeatureId']==primary['sourceFeatureId'] and l['role']=='current-family' for l in row['sourceLinks'])
        else:assert not row['sourceLinks'] and row['parentStatus']=='game-assigned'
        for link in row['sourceLinks']:
            assert link['sourceFeatureId'] in links
            rg=rawgeoms[link['sourceFeatureId']];cg=shape(after[row['provinceId']]['geometry'])
            components=list(rg.geoms) if rg.geom_type=='MultiPolygon' else [rg]
            assert link['componentIndices']==[i for i,g in enumerate(components) if g.intersects(cg) and g.intersection(cg).area>0], 'SOURCE_COMPONENT_LINK'
            links[link['sourceFeatureId']].add(row['provinceId'])
    for fid,l in ledger.items():
        assert set(l['provinceIds'])==links[fid]
        assert l['stateIds']==sorted({rows[p]['stateId'] for p in links[fid]})
        assert bool(links[fid])==(l['disposition']=='linked-current-provinces')
        trace=next(r for r in old['report']['incremental']['sourceTrace'] if r['sourceFeatureId']==fid)
        assert l['originalSourceTrace']==trace
        assert l['componentCount']==trace['rawComponents']
        if not links[fid]:assert trace['inEnvelopeAreaKm2']==0,'MISSING_IN_ENVELOPE_SOURCE:'+fid
    free={fid for fid in target if not before[fid]['properties'].get('fineSourceIdentity')}
    assert free=={r['provinceId'] for r in review['sourceFree']},'SOURCE_FREE_OMISSION'
    merge=review['manualMergeResolution'];mr=rows[merge['provinceId']]
    assert mr['stateId']==merge['stateId'] and mr['parentStatus']=='game-assigned'
    assert len(mr['sourceLinks'])==2 and any(l['role']=='merged-donor' for l in mr['sourceLinks']),'MERGE_CONFLICT_NOT_ACCOUNTED'
    # Geometry is independently rebuilt from the actual candidate provinces.
    gs={fid:shape(after[fid]['geometry']) for fid in target}
    assert all(g.is_valid and not g.is_empty for g in gs.values())
    tree=shapely.STRtree(list(gs.values()));gids=list(gs)
    for i,g in enumerate(gs.values()):
        for j in tree.query(g,predicate='intersects'):
            if j>i:assert g.intersection(gs[gids[j]]).area==0,'POSITIVE_PROVINCE_OVERLAP'
    sf={f['id']:f for f in geometry['features']}
    assert len(sf)==len(geometry['features'])==len(states) and set(sf)==states
    state_geometries={};per_state=[]
    for sid,f in sf.items():
        ids=sorted(fid for fid in target if rows[fid]['stateId']==sid)
        actual=shape(f['geometry']);expected=shapely.union_all([gs[fid] for fid in ids])
        delta=actual.symmetric_difference(expected)
        assert actual.is_valid and delta.area==0 and actual.equals(expected),'STATE_UNION_MISMATCH:'+sid
        assert f['properties']['provinceCount']==len(ids)
        from shapely.geometry import Point
        assert actual.covers(Point(f['properties']['label'])),'STATE_LABEL_OUTSIDE'
        state_geometries[sid]=actual
        per_state.append(dict(stateId=sid,provinceCount=len(ids),symmetricDifferenceDegrees2=delta.area,
                              components=len(actual.geoms) if actual.geom_type=='MultiPolygon' else 1,
                              holes=sum(len(p.interiors) for p in (actual.geoms if actual.geom_type=='MultiPolygon' else [actual]))))
    allstates=list(state_geometries)
    for i,sid in enumerate(allstates):
        for other in allstates[i+1:]:assert state_geometries[sid].intersection(state_geometries[other]).area==0,'STATE_OVERLAP:'+sid+':'+other
    union=shapely.union_all(list(state_geometries.values()));country=shapely.union_all(list(gs.values()))
    assert union.symmetric_difference(country).area==0 and union.equals(country),'NATIONAL_UNION_MISMATCH'
    # Re-evaluate the decision prerequisites independently from the producer.
    candidates={r['sourceFeatureId']:r for r in audit['rawUnresolved']}
    exceptions={r['sourceFeatureId']:r for r in review['familyExceptions']}
    for row in rows.values():
        if row['parentStatus']=='verified' or row['provinceId']==merge['provinceId']:continue
        p=before[row['provinceId']]['properties'];identity=p.get('fineSourceIdentity')
        if not identity:assert row['stateId']==next(r['stateId'] for r in review['sourceFree'] if r['provinceId']==row['provinceId']);continue
        fid=identity['sourceFeatureId']
        if fid in exceptions:assert row['stateId']==exceptions[fid]['stateId']
        else:
            c=candidates[fid]
            assert c['historicalADM1'][0]['stateId']==c['naturalEarth'][0]['stateId']==row['stateId']
    proof=dict(schemaVersion='chn-state-integration-verification-v1',pass_=True,
        before=stage['baseline']['bundle'],after=pin(candidate_path),baselinePointer=stage['baseline']['pointer'],
        membership=stage['membership'],stateGeometry=stage['stateGeometry'],
        code=[pin('scripts/chn-2020/verify-state-integration.py')],
        executedCodeCommit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
        counts=dict(states=len(states),provinces=len(target),nonTargetProvinces=len(before)-len(target),
                    rawFeatures=len(rawids),rawComponents=sum(r['componentCount'] for r in ledger.values()),
                    previouslyUnresolved=len(unresolved),formerlyUnresolvedOutside=sum(not ledger[f]['provinceIds'] for f in unresolved),
                    parentStatus=dict(Counter(r['parentStatus'] for r in rows.values())),sourceFree=len(free),changedEdgeClassifications=changed_edges),
        checks=dict(exactProvinceIds=True,exactProvinceGeometry=True,nonTargetPreservation=True,seedAndPreviousPreservation=True,
                    historicalProofPreservation=True,exactMembership=True,sourceLedgerComplete=True,manualMergeConflictResolved=True,
                    sourceFreeIncluded=True,stateUnionEquality=True,nationalUnionEquality=True,zeroPositiveOverlap=True,labelsInside=True),
        perState=per_state,areaPolicy=audit['areaPolicy'],runtime=dict(shapely=shapely.__version__,GEOS=shapely.geos_version_string))
    proof['pass']=proof.pop('pass_')
    data=(json.dumps(proof,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode()
    dest='reports/chn-state-integration-20261104/verification-'+hashlib.sha256(data).hexdigest()[:20]+'.json'
    targetfile=ROOT/dest;targetfile.parent.mkdir(parents=True,exist_ok=True)
    if targetfile.exists():assert targetfile.read_bytes()==data
    else:targetfile.write_bytes(data)
    print(json.dumps(dict(proof=pin(dest),counts=proof['counts'],checks=proof['checks'])),flush=True)
    return proof

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--candidate',required=True)
    verify(parser.parse_args().candidate)
