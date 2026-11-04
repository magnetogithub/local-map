# 대상국 교체·비대상국 보존·stale 재연결 v1

Prompt 22-06의 B 구현은 [incremental.ts](../../scripts/country-candidates/incremental.ts)다. [22-02 공통 계약](country-candidate-contract-v1.md), [22-05 최신 reader](country-candidate-baseline-v1.md), [Prompt 22의 3·5·6절](../../prompts/PROMPT_22_COUNTRY_ADAPTERS_AND_INCREMENTAL_CANDIDATES.txt)을 따른다. 실행 근거는 [22-06 보고서](../../reports/maintenance/prompt22-incremental.json)에 기록한다.

대상국의 현재 셀 전집합은 snapshot에, replacement는 candidate에 연결한다. 비대상국 자료는 **최신 원 canonical bundle pin과 ID별 보존 commitment**로 그대로 전달한다. 과거 coarse-world에서 복원하지 않으며 새 전역 세계·ID·ordinal·edge·타일·활성 포인터를 만들지 않는다. 반환 상태는 항상 `integration-pending`, `globalOrdinalsAssigned: false`, `runtimePublication: false`다.

## 실제 함수 경계

| 함수 | 실제 수행과 수락 범위 |
| --- | --- |
| `assembleIncrementalCandidate` | 22-02의 `AssembleIncrementalCandidate`를 구현하는 순수 함수. 전체 base 일치, target/source/localId/선언한 lineage와 기존 셀 전집합, 비대상·fine commitment를 연결한다. 파일 IO나 현재성 증명은 수행하지 않는다. |
| `prepareIncrementalCandidate` | 실제 snapshot/candidate 파일과 pin을 읽고 **현재 reader를 다시 실행**한다. snapshot·보존 root·fine 집합을 대조하고 원본/생성 코드·접경 파일을 검사한 뒤 증분 입력·요약·접경 근거·준비 코드 pin을 메모리로 반환한다. 완료 직전에 base 전체 pin을 재검사한다. |
| `verifyIncrementalCandidate` | 제출 incremental 파일을 다시 읽어 artifact 역할·base·비대상 보존·fine 전집합·접경 영향을 독립적으로 재구성한 증분 입력과 비교한다. geometry 독립 verifier의 대체물이 아니다. |
| `readCandidateBoundaryEvidence` | 최신 snapshot 내용과 pin을 재확인하고 canonical `edges`에서 target에 닿는 기존 edge와 이웃 ID 전집합을 반환한다. 호출자가 자기 run의 파일로 저장한다. |
| `summarizeCountryReplacement` | baseline/replacement의 실제 cell·fine/coarse/residual/source-free/null-parent 개수, 제거할 기존 ID·새 localId, 전체 predecessor/previous-parent/seed, 기존 profile과 새 입력 pin을 구분해 기록한다. |
| `readCandidateRebaseContext` | 이전 snapshot과 후보의 연결을 확인하고 변경 없는 source/input bytes를 재검사한 다음 최신 snapshot을 읽는다. 이전 후보를 수정하지 않고 새 producer 실행과 재검증을 요구한다. |

기본 사용 순서는 다음과 같다. 모든 상대 경로는 해당 작업트리 root 기준이다.

```ts
const snapshot = await readCandidateBaseline({workspaceRoot, countryId});
const candidate = await selectedProducer(/* request + snapshot + pinned sources */);

const boundary = await readCandidateBoundaryEvidence({workspaceRoot, snapshot});
// 호출자가 country/run staging에 snapshot, candidate, boundary.oldTargetTouchingEdges를 저장하고 pin한다.
const result = await prepareIncrementalCandidate({workspaceRoot,
  snapshotArtifact, candidateArtifact,
  boundaryImpact: {oldTargetTouchingEdges, neighborCellIds: boundary.neighborCellIds, proposals},
});
// result.incremental을 저장한 뒤 22-07 독립 verifier를 실행한다.
```

`prepareIncrementalCandidate`의 반환값은 `{incremental, summary, boundary, preparationCodePins}`다. `preparationCodePins`는 현재 assembler와 reader의 직접/전이 로컬 코드다. 22-08의 coordinator는 이 pin도 실제 실행 코드 inventory와 22-07의 검토된 dependency 목록에 포함해야 한다. `INCREMENTAL_CODE_PATHS`가 그 경로 전집합을 제공한다. 입력과 준비 코드의 실제 경로·일반 파일·LFS 실체·SHA-256·길이를 검사하고 workspace 밖 symlink/junction은 거부한다.

이 함수들은 파일·완료 marker를 쓰지 않는다. 21의 country/run 경로 소유권, staging·원자적 공개·완료 marker·충돌·재시도·OS temp는 22-08 storage/coordinator가 적용한다. 순수 assembler만 실행한 결과를 최신 파일 검증이나 후보 완료로 집계하지 않는다.

## 대상국 교체와 ID별 보존

현재 target의 coarse/fine/residual을 모두 snapshot에서 가져온다. 후보의 `localId`는 공통 identity 함수로 다시 계산한다. 대상국이 다르거나 기존 target 밖 predecessor, 빠진 현재 셀, previous parent 또는 transitive seed 전집합 불일치는 거부한다. source artifact가 후보 inputPins에 없거나 선언 source에 component가 없으면 거부한다. producer의 파일 pin은 실제 파일 경로에서 다시 검사한다.

면적 교차 주장의 참/거짓, 미세한 양의 교차 전집합, official source 부모·형상 validity·local adjacency·면적 회계의 실질 검증은 22-07의 독립 geometry verifier가 수행한다. B는 구조상 맞는 주장을 공간 검증 PASS로 표시하지 않는다. `summary.declaredSourceFreeAreaDegrees2`는 후보가 선언한 값이며 `areaAccountingVerification: independent-verifier-required`로 표시한다.

비대상 보존은 [reader의 여섯 root 정의](country-candidate-baseline-v1.md)를 사용한다.

- 원 feature와 record를 ID별로 정렬한 정확한 객체·geometry·속성.
- 행정 부모와 이전 부모 객체, 원 record의 seed와 부모를 통한 전체 seed 계보.
- fine 국가별 source-lock·hierarchy pin 전집합.
- regionNames와 state/province/sourceRegion 이름 연결.

후보/증분이 임의의 새 비대상 feature·record·부모·원본·계층·이름을 전달하는 슬롯은 없다. 고정한 canonical bundle과 기존 metadata를 참조한다. 실제 파일 gate가 현재 reader로 이 commitment를 다시 계산하므로 위조 root·누락 fine 국가·변경된 원본·이전 base는 거부된다.

비교는 ID와 source/key를 기준으로 한다. target cell 배열, fine-country 배열과 seed 집합의 순서·전역 ordinal 일치를 보존 증거로 사용하지 않는다. 원 객체 내부의 geometry 좌표와 의미 있는 배열은 보정·간소화·재정렬하지 않는다. snapshot/candidate 입력 객체를 변경하지 않으며 반환 증분 자료도 복제해 호출자의 후속 수정이 입력에 전파되지 않게 한다.

`fineCountryInputs`는 **base의 fine profile 전집합**을 그대로 유지한다. 새 target source/profile은 candidate와 그 inputPins로 전달한다. target이 fine 국가였다는 사실과 후보에 실제 fine 셀이 몇 개 있는지를 별도로 기록한다. 다른 fine 국가를 coarse로 되돌리거나 source/hierarchy를 새 target 자료로 덮어쓰지 않는다. source-free·residual·부모 null은 유지하며, 이를 공식 범위 완전성으로 재표시하지 않는다.

## 접경 영향과 별도 proposal

`oldTargetTouchingEdges` 파일은 canonical bundle의 `edges` 중 target endpoint가 하나라도 있는 항목의 **전체 원 객체 JSON 배열**이다. target 내부 edge·coast·공유 국경을 모두 포함한다. `replacementRequiredEdgeIds`가 그 목록이며 23에서 새 target 경계와 함께 교체할 기존 edge를 명시한다. 순서는 무관하나 누락·중복·geometry/속성 변경은 거부한다.

`neighborCellIds`는 이 edge들의 비대상 endpoint 전집합이다. 실제 비대상 ID여도 접경 이웃이 아니면 제출할 수 없다. 다른 기존 edge와 비대상 geometry는 원 canonical pin에 남는다.

비대상 collinear node와 공유 국경 제안은 별도 파일로만 제출한다. 각 `proposals` pin의 JSON은 다음 하위 계약이다.

```json
{
  "schemaVersion": "country-boundary-proposals-v1",
  "countryId": "<실제 CountryId>",
  "baseContentRoot": "<전체 base contentRoot>",
  "proposals": [{
    "kind": "collinear-node",
    "neighborCellId": "<기존 접경 비대상 TerritoryId>",
    "reason": "제안의 이유",
    "payload": {"position": [0, 0]},
    "evidence": [{"path": "<상대 경로>", "sha256": "<hash>", "byteLength": 0}]
  }]
}
```

`kind`는 `collinear-node` 또는 `shared-border`다. 예시 숫자·문자열은 형식을 설명하는 placeholder이며 실제 근거가 아니다. B는 국가·전체 base·실제 이웃 membership과 evidence bytes를 검사한다. `payload`의 지리 타당성과 최종 적용은 23이 검증한다. proposal을 비대상 형상에 적용하지 않으며 `proposalApplication: deferred-to-global-integration`으로 넘긴다.

## stale 거부와 최신 재연결

시작 시 현재 reader의 전체 snapshot을 제출 snapshot과 대조한다. 두 pointer만 같아도 canonical/metadata/source/hierarchy/소비 코드가 달라지면 수락하지 않는다. 종료 시에는 `assertCandidateBaselineCurrent`와 모든 자체 소비 파일의 재검사를 수행한다. 제출 증분 검사도 마지막에 다시 base pin을 확인한다. 오류는 기존 오류 분류를 쓰는 `CandidateIncrementalError` 또는 reader의 `CandidateBaselineError`로 반환하며 실패/예외에서 완료 marker를 만들지 않는다.

```ts
const context = await readCandidateRebaseContext({workspaceRoot, previousSnapshot, candidate: previousCandidate});
// context.reusableInputPins는 bytes가 그대로인 실제 원본/정규화/계층 입력이다.
// context.snapshot과 현재 adapter/code로 producer를 다시 실행한다.
const newCandidate = await selectedProducer(/* new snapshot + reviewed current request/code */);
// 새 run의 snapshot/candidate/boundary/incremental을 작성하고 prepare 및 독립 verifier를 다시 실행한다.
```

이 API는 `previousCandidate.base`를 변경하지 않는다. `regenerateCandidateRequired: true`와 producer, predecessor 교차, seed/source, 면적/local topology, 비대상·fine 보존, 접경 영향, 독립 verifier의 필수 재검증 목록을 반환한다. 원본 bytes가 그대로여도 새 base/candidate/incremental/verification/인계 pin은 갱신해야 한다. profile나 코드가 바뀌면 현재 registry와 요청을 다시 확인한다. 이전 후보의 base/ref 문자열만 바꿔 재수락하지 않는다.

## 22-08·23 합류와 검증 근거

22-08은 A의 등록 producer → B의 최신 snapshot/증분 파일 gate → C의 독립 geometry verifier → 원자적 완료/21 인계를 연결한다. 이번 B 실행의 기준은 해당 실행 보고서에 고정한 commit이다. 다른 작업 공간의 미합류 코드·입력 변경은 합류 시 소비 pin을 대조하고 영향받는 snapshot·후보·검증을 갱신한다.

23에는 고정 base, snapshot, replacement 후보, 비대상 commitment/fine 입력 전집합, 기존 target-touching edges와 이웃/별도 proposals를 넘긴다. `shared-borders`, `global-topology`, `final-ids-and-ordinals`, `tiles`, `chn-display`, `whole-metadata`, `game-compatibility`, `active-switch`를 모두 후속 필수 검사로 유지한다. 완성 packager 입력은 전역 통합 후 생성한다.

```powershell
node scripts/workspaces/run-verification.mjs --workspace-key prompt22-06 --run-id <unique-run> -- scripts/country-candidates/incremental.test.ts scripts/country-candidates/baseline.test.ts scripts/country-candidates/contracts.test.ts
node node_modules/typescript/bin/tsc --noEmit -p scripts/country-candidates/tsconfig.json --incremental false
node node_modules/eslint/bin/eslint.js --max-warnings 0 scripts/country-candidates/incremental.ts scripts/country-candidates/incremental.test.ts scripts/country-candidates/test-only/baseline-disk-fixture.ts scripts/country-candidates/baseline.test.ts
git diff --check
```

새 검사 파일은 기존 Vitest `scripts/**/*.test.{mjs,ts}`에 수집된다. 기존 22-05의 작은 파일 fixture를 test-only helper로 옮겨 같은 reader·metadata admission으로 검사하며 기존 reader의 테스트 본문과 생산 코드는 유지한다. 두 가상 국가의 실제 파일 교체·preservation·접경·stale 재연결을 검증한다. 실제 국가 전국 재생성·공통 CLI·동시 실행·최종 전역 통합을 이번 결과로 주장하지 않는다.
