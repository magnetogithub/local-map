import assert from 'node:assert/strict';

/** Separate admission for membership-only upgrades. Historical CHN/merge proofs
 * remain evidence for their original bytes, never re-labelled as a new proof. */
export function acceptStateIntegration({bundle,inputBytes,proofBytes,checkedPin,digest}) {
  const stage=bundle.report.stateIntegration,proof=JSON.parse(proofBytes);
  assert.equal(stage?.schemaVersion,'chn-state-integration-v1');
  assert.equal(stage.countryId,'CHN');
  assert.equal(proof.schemaVersion,'chn-state-integration-verification-v1');
  assert.equal(proof.pass,true);
  assert.equal(proof.after.sha256,digest(inputBytes));assert.equal(proof.after.byteLength,inputBytes.length);
  assert.deepEqual(proof.before,stage.baseline.bundle);assert.deepEqual(proof.baselinePointer,stage.baseline.pointer);
  assert.deepEqual(proof.membership,stage.membership);assert.deepEqual(proof.stateGeometry,stage.stateGeometry);
  for(const check of ['exactProvinceIds','exactProvinceGeometry','nonTargetPreservation','seedAndPreviousPreservation',
    'historicalProofPreservation','exactMembership','sourceLedgerComplete','manualMergeConflictResolved',
    'sourceFreeIncluded','stateUnionEquality','nationalUnionEquality','zeroPositiveOverlap','labelsInside']) assert.equal(proof.checks?.[check],true,check);
  for(const p of [...stage.code,...proof.code])checkedPin(p,`state-integration-code:${p.path}`);
  const membership=JSON.parse(checkedPin(stage.membership,'state-membership'));
  const stateGeometry=JSON.parse(checkedPin(stage.stateGeometry,'state-geometry'));
  assert.equal(membership.schemaVersion,'chn-state-membership-v1');assert.deepEqual(stateGeometry.membership,stage.membership);
  for(const p of membership.code)checkedPin(p,`membership-code:${p.path}`);
  const baselinePointer=JSON.parse(checkedPin(stage.baseline.pointer,'state-baseline-pointer'));
  const baselineBundle=JSON.parse(checkedPin(stage.baseline.bundle,'state-baseline-bundle'));
  const provenance=JSON.parse(checkedPin(stage.baseline.provenance,'state-baseline-provenance'));
  assert.equal(provenance.inputRoot,stage.baseline.bundle.sha256);
  assert.equal(stage.baseline.provenance.path,`${baselinePointer.root}/provenance.json`);
  const rows=new Map(membership.provinces.map(p=>[p.provinceId,p]));
  const target=bundle.records.filter(r=>r.countryId==='CHN');
  assert.equal(rows.size,target.length);assert.equal(rows.size,membership.provinces.length);
  assert.equal(proof.counts.provinces,target.length);
  const parents=new Map(bundle.parents.administrative.map(p=>[p.parentKey,p]));
  for(const r of target) {
    const row=rows.get(r.id),parent=parents.get(row?.stateId);
    assert.equal(row?.stateId,r.administrativeParentKey);assert.equal(parent?.sourceCountryId,'CHN');assert.equal(parent?.kind,'administrative');
    assert.ok(['verified','game-assigned'].includes(row.parentStatus));assert.equal(row.administrativeTruthClaim,row.parentStatus==='verified');
  }
  return {baselinePointer,baselineBundle};
}
