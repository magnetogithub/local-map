# 국가 후보 source producer v1

Prompt 22-04는 registry에서 선택한 adapter를 호출해 **현재** 국가 envelope의 후보를 메모리에서 생성한다. [공통 계약](country-candidate-contract-v1.md), [registry](country-geometry-adapters-v1.md), [최신 기준선 reader](country-candidate-baseline-v1.md)를 재사용한다. 실행 범위·검증·commit은 [producer 기록](../../reports/maintenance/prompt22-producer.json)에 남긴다.

## 실제 구현과 지원 범위

| 파일/API | 책임 |
| --- | --- |
| [producer.ts](../../scripts/country-candidates/producer.ts) / `produceCountryGeometryCandidate` | 검증한 원본 component → 현재 envelope clipping → 실제 면적 기반 선행·seed 연결 → source-free 회계 → local topology |
| 위 파일의 `candidatePredecessors`, `buildCandidateLocalTopology` | 현재 셀 교차 전집합·전이 계보, 기존 noder를 통한 local edge/adjacency 생성 |
| [adapters/source.ts](../../scripts/country-candidates/adapters/source.ts) / `createSourceGeometryAdapter` | 명시적인 새 source profile/interpreter/policy binding. country 분기나 자동 source 채택이 없음 |
| [prepare.ts](../../scripts/country-candidates/prepare.ts) / `prepareRegisteredCountryCandidate` | 지정 country/run/process context, 시작·종료 재검사, registry 선택 → 해석 → producer 호출. 파일을 쓰지 않음 |
| [producer-code.ts](../../scripts/country-candidates/producer-code.ts) | 공통 producer 실행 코드 inventory. 역사적 생성기 receipt와 분리 |

공통 source partition profile은 `generate`와 선택적으로 `interpret`를 지원한다. 유효한 유한 WGS84 source polygon/component가 대상 envelope 안에서 **양의 면적으로 겹치지 않는 경우**를 지원한다. raw source가 겹치거나, component가 대상국 밖에만 있거나, 기존 partition·noding이 불완전하면 진단과 함께 거부한다. 이런 자료는 별도 근거를 가진 arrangement/보정 profile이 필요하다. 좌표 rounding/snap/buffer/repair, 최근접 할당, source 순서로 겹침을 해결하는 fallback은 없다.

현재 채택 KOR·PRK·CHN metadata adapter는 계속 **interpret 전용**이다. 세 나라 모두 실제 raw component/좌표·이름·공식 부모/null과 현재 catalog 연결을 읽어 검사했다. 전국 geometry 재생성이나 새 자료 채택은 수행하지 않았다. 새 source → 후보 생성의 실증은 실제 source/lock/hierarchy/policy bytes를 사용하는 작은 test-only AAA profile에서 수행했다. 미리 만든 후보를 반환하는 22-02 stub을 생성 실증으로 집계하지 않는다.

이 source factory는 `replay`를 지원한다고 등록할 수 없다. 검증된 replay artifact·독립 증거·정확한 base에 대한 전용 binding 없이 과거 산출물을 새 기준으로 재표시하지 않는다. 기존 CHN geometry-v12/df4f04는 활성 수동 병합 이전 자료이며, KOR/PRK 역사적 coarse wrapper도 현재 입력의 범용 생성기가 아니다. 이 태스크에서 실제 replay 성공은 주장하지 않는다.

## 원본·후보·공식 부모

interpreter는 `InterpretedCountrySource`의 sourceId/version/feature ID/component hash, 원본 geometry, 이름·별칭, verified State 또는 null/이유/evidence를 제공한다. profile source-lock/hierarchy/권리/시점·crosswalk 검증 책임은 그 interpreter와 채택 근거에 있다. factory가 임의 자료를 자동 채택하지 않는다.

producer는 기존 `normalizeGeometry`, `geometryMetadata`, `CANONICAL_P0_VALIDATOR_POLICY`, `validatePolygonFeatureCollection`, `validatePartitionCoverage`, `buildCatalogTopology`를 재사용한다. canonical winding·ring start·component 순서를 정리하되 원본의 finite double 좌표값을 반올림하지 않는다. 기존 KOR/PRK core의 국가 enum·coarseParents·source-lock schema를 느슨하게 고치지 않는다.

각 원본 component를 현재 envelope와 교차한다. 하나의 component가 여러 연결된 후보로 나뉘면 모든 후보에 같은 원본 feature/component identity를 남긴다. 후보 localId는 기존 Prompt22 함수로 실제 국가·원본 identity·canonical geometry에서 만든다. 이름·array 위치·현재 ordinal·대표 seed로 identity를 만들지 않는다. source 부분이 envelope 밖에 있으면 그 면적을 limitations에 기록한다. 완전히 밖에 있는 component를 조용히 누락하지 않고 미지원 profile로 거부한다.

공식 State 부모는 interpreter가 제공한 evidence를 유지한다. predecessor 경계로 잘랐다는 이유로 공식 부모를 새로 인증하지 않는다. source 범위가 그대로인 경우 source-exact, clipping으로 달라지면 game-adjusted다. source 사실과 게임용 envelope의 정합은 구분된다.

## 양의 면적 선행 관계와 계보

각 후보를 snapshot의 **모든 현재 target cell**과 실제 polygon intersection한다. 결과 면적이 0보다 큰 모든 셀을 predecessors에 넣는다. 선·점 접촉이나 같은 국가라는 사실은 근거가 아니다. 작은 양의 교차를 tolerance보다 작다는 이유로 지우지 않는다.

교차 면적 합과 후보 전체 면적을 기존 수치 정책으로 대조한다. 연결한 셀의 previousParentId 집합과 **전체** seedParentIds 합집합을 정렬·중복 제거해 보존한다. 단일 대표 seed를 고르지 않는다. coarse → fine, fine → fine, 여러 선행 영토를 가로지르는 원본을 같은 경로로 처리한다. sourceCountryId·공식 State·게임 owner/controller를 섞거나 실행 게임을 읽지 않는다.

현재 target partition 자체도 validity·envelope coverage를 먼저 검사한다. snapshot의 셀 누락·면적 중복·관계 불일치는 성공 후보가 될 수 없다. 최종 `candidateAgainstSnapshotSchema`는 전집합/계보의 구조 일관성을 다시 확인한다. 독립 verifier는 이 선언을 실제 파일과 면적 연산으로 재계산해야 한다.

## Source-free와 면적 회계

source union이 덮지 않은 **현재 envelope의 실제 land**를 difference로 구한다. 이 처리는 profile 입력에 pin한 다음 JSON 정책으로 명시해야 한다.

```json
{
  "schemaVersion": "country-source-partition-policy-v1",
  "countryId": "AAA",
  "allowSourceFreeResiduals": true
}
```

factory의 `policy` artifact는 해당 profile.inputPins/request.inputs에 포함돼야 한다. bytes·국가·schema를 검사하며, false인 profile에 residual이 있으면 실패한다. 정책·입력·코드 등 선언한 profile 사실의 hash로 source factory의 profile version을 정한다. 같은 descriptor를 다시 binding해도 version은 같으며, 정책 bytes가 바뀌면 version도 바뀐다.

허용된 residual은 실제 geometry를 가진 별도 localId, precision=residual, geometryStatus=source-free, 빈 source/component, **stateId=null**, derived display name, 이유와 evidence를 가진다. 원본 identity나 행정 부모를 만들어 채우지 않는다. 기존 envelope의 섬·hole·해안·국경을 유지한다. 원본의 hole이 현재 envelope에서는 land라면 그 land 역시 source-free로 명시하며, envelope의 water hole은 후보에 포함하지 않는다.

면적 ledger는 source-free 셀마다 geometry 면적과 동일한 area, reason, 원 canonical bundle과 명시적 policy evidence를 담는다. 전체 envelope·셀 합·union·누락·중복·초과·source-free 면적을 구하고, policyCode는 실제 기존 source-gate 파일 pin을 사용한다. 모든 숫자는 longitude/latitude degrees²이며 정책 tolerance를 임의 확대하지 않는다.

## Local topology와 출력

기존 robust noder에 후보와 정확한 target envelope만 전달한다. 내부 임시 catalog ID는 candidate localId로 모두 다시 연결하고 공개하지 않는다. edge는 MultiLineString과 실제 길이, local endpoint를 가지며 adjacency는 양의 길이의 공유 육상 경계로 대칭 생성된다. 상태는 `producer-checked`, scope는 `country-local`이다.

비대상국 feature를 수정하거나 공유 국경의 최종 edge를 조립하지 않는다. `integrationStatus=integration-pending`, `globalOrdinalsAssigned=false`, `runtimePublication=false`를 유지한다. producer 성공은 독립 검증·완료 manifest·23의 전역 통합 성공이 아니다.

`prepareRegisteredCountryCandidate`에는 유효한 `CandidateRunContext`와 실제 `assertCurrent` 함수를 반드시 주입한다. 지정 output/staging/temp/cache/log 경로의 country/run/process를 검증하고, 시작과 결과 반환 직전에 pointer·소비 입력·코드를 재확인한다. request/snapshot은 복제·고정하고 supplied bytes도 별도로 복사해 caller 소유 값을 보호한다. 변조된 bytes, 다른 run/target, 최종 stale는 결과 반환을 중단한다.

이 API는 메모리 결과를 반환한다. 저장·실제 경로 realpath/junction 검사·프로세스 실행·staging 공개·재시도·완료 marker는 22-08 storage/CLI에서 수행한다. 공통 진입점은 [run.cjs](../../scripts/country-candidates/run.cjs)이며 실행 방법과 저장·완료 조건은 [CLI 문서](country-candidate-cli-v1.md)를 따른다.

## 기준선에 producer 의존성을 연결하기

최신 reader는 `CANDIDATE_PRODUCER_CODE_PATHS`를 기본 code inventory에 포함한다. 코드 소비자는 자신의 추가 interpreter 파일을 다음과 같이 명시할 수 있다.

```typescript
const snapshot = await readCandidateBaseline({
  workspaceRoot,
  countryId,
  codeDependencies: adapter.descriptor.profiles[0].codePins,
});
const result = await prepareRegisteredCountryCandidate({
  registry, request, snapshot, inputs, context,
  assertCurrent: () => assertCandidateBaselineCurrent({workspaceRoot, snapshot}),
});
```

추가 code dependency는 실제 workspace의 scripts/src 또는 package-lock 경로에서 SHA-256/길이/물리 경로를 검사하고 baseline seal에 포함한다. 누락·pin 불일치·생성 중 변경은 실패한다. 기존 호출 인자는 호환된다. 이 변경은 target/보존 geometry를 바꾸지 않지만 코드 inventory가 늘어 seal은 달라질 수 있다. 오래된 후보의 base 문자열만 바꿔 재사용하지 않는다. 독립 verifier의 최신 snapshot 캡처도 같은 명시적 adapter dependency 집합을 사용해야 한다.

`expectedFeatureCount`는 **고유 sourceId/sourceFeatureId의 수**다. MultiPolygon component 수나 생성 셀 수와 다르다. source factory는 이를 구분해 검사하며, 후속 verifier 역시 component 배열 길이를 배포본 feature 수로 비교해서는 안 된다.

## 호환 검증과 인계

기존 preparePrompt19Country(countryId, root)와 positional CLI, KOR/PRK 물리 경로 검사, CHN 전용 Python/coordinator/packager 코드는 수정하지 않는다. 현재 KOR/PRK wrapper의 명시적 handoff 거부, 기존 geometry/파일 Node 검사, CHN input/proof packaging gate를 별도 Node runner로 검사한다. 이전 source-lock/proof/handoff의 기대 hash를 새 코드 값으로 덮어쓰지 않는다.

새 단위 검사는 실제 in-memory source bytes에서 생성하며 coarse/fine 교체, 여러 predecessor와 seed, 같은 이름의 독립 source, original component 분할, source/envelope hole과 떨어진 섬, tiny positive/line-only 교차, residual 정책, source overlap/외부 component/invalid geometry/입력 변조·runtime 부족·stale를 확인한다. 실제 자료 회귀는 KOR·PRK·CHN 전체 원본 component의 좌표 hash·이름·State/null 연결과 현재 셀 수를 run-local 근거에 기록한다. CHN 전국 재생성이나 게임 전환을 수행한 것으로 집계하지 않는다.
