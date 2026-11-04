# 최신 활성 국가 후보 기준선 reader v1

Prompt 22-05의 구현은 [baseline.ts](../../scripts/country-candidates/baseline.ts)다. [22-02 계약](country-candidate-contract-v1.md)의 `ReadCandidateBaseline`과 `AssertCandidateBaselineCurrent`를 구현한다. 실행 근거는 [reader 보고서](../../reports/maintenance/prompt22-baseline-reader.json)에 기록한다.

```ts
import {readCandidateBaseline, assertCandidateBaselineCurrent} from './baseline';

const snapshot = await readCandidateBaseline({workspaceRoot, countryId});
// snapshot을 해당 country/run의 staging에 저장하고, 후속 단계에 전달한다.
await assertCandidateBaselineCurrent({workspaceRoot, snapshot});
```

두 함수는 오프라인 파일을 읽고 메모리 값을 반환한다. 완성 후보·증분 조립·독립 후보 검증·CLI는 각각 22-04·06·07·08의 책임이다. 이 reader의 성공만으로 후보나 전역 통합을 완료 처리하지 않는다.

22-04의 producer 연결은 공통 producer 코드 inventory를 기본 pin에 포함하고, 선택 profile의 추가 코드 pin을 `codeDependencies` 인자로 받을 수 있게 한다. 실제 파일·pin·stale 검사는 동일 reader가 수행한다. 자세한 호출과 base seal의 변화는 [producer 계약](country-candidate-producer-v1.md)을 참조한다.

## 읽기와 거부 조건

1. `data/runtime/operational-catalog/current.json`과 `data/runtime/geography/current.json`에서 시작한다. 전체 catalogRef 5필드와 metadataRef를 실제 index·descriptor·두 manifest·metadata·admission에 대조한다.
2. 활성 provenance의 `inputRoot`와 SHA-256이 같은 **유일한** 입력을 canonical bundle로 선택한다. 목록 순서·과거 receipt·coarse-world 경로를 대신 사용하지 않는다. 현재 지원하는 producer wire format은 `prompt19-joined-world-input-v1`, delivery는 `operational-world-delivery-v2`다. stage와 필수 provenance 필드가 미지원 형식이면 진단과 함께 중단한다.
3. canonical feature·record·edge·행정 부모·이전 부모의 ID 집합과 실제 전달 metadata rows를 대조한다. canonical geometry를 catalog ordinal 순서의 기존 producer JSON 표현으로 hash해 `geometryRoot`를 재검사한다. 타일·축약 detail 형상을 입력 geometry로 사용하지 않는다.
4. fine 국가 집합은 provenance의 명시적 집합과 source-lock·hierarchy inventory에서 유도한다. 국가별 고정 목록이나 과거 셀 수를 성공 조건으로 사용하지 않는다. lock·hierarchy·원본·정규화·전처리 코드·관련 evidence pin과 활성 metadata의 입력·코드를 물리 파일에서 검사한다. 기존 공통 metadata admission 검사를 재사용해 공식 부모/null, source, 이름, precision, coverage와 content identity를 검증한다.
5. 현재 수동 병합 stage는 기존 `acceptContainedCellMerge`의 읽기 전용 gate로 검증한다. 활성 correction·plan·before/after·독립 proof·이전 활성 provenance와 proof 연결을 확인한다. Python replay나 geometry 재생성은 실행하지 않는다. 과거 proof 안의 로컬 절대 경로 같은 진단 문자열을 새 입력 경로로 해석하지 않는다.

모든 소비 파일은 저장소 상대 경로·realpath의 workspace 포함 여부·일반 파일 여부·LFS 실체·SHA-256·byteLength를 검사한다. symlink/junction의 workspace 탈출은 거부한다. reader의 코드와 로컬 runtime import 의존성은 시작 시 pin하고 마지막에 재검사한다. 입력도 캡처 종료에 전부 다시 검사한다. 읽는 중 byte 변경은 `STALE_BASELINE`, 누락은 `INPUT_MISSING`, pin 불일치는 `PIN_MISMATCH`, 미지원 schema·참조 불일치는 진단을 가진 `VERIFICATION_FAILED`로 중단한다.

`assertCandidateBaselineCurrent`는 pointer만 비교하지 않는다. snapshot의 이름 있는 모든 artifact와 input/code inventory를 실제 파일에서 재검사한다. 완료 직전·인계 시점에 호출해야 한다. HEAD나 설명 문서만 바뀌고 소비 파일 bytes가 그대로인 경우에는 stale로 간주하지 않는다. 전체 snapshot 내용·보존 root의 독립 재계산은 후속 verifier가 새 reader 결과와 대조해야 한다.

## 현재 셀과 계보

대상국의 모든 coarse·fine·residual 셀에 정확한 canonical geometry, 기존 province metadata, `administrativeParentKey`, `previousParentId`, 전체 전이 `seedParentIds`를 제공한다. 행정 부모와 게임용 분할·이전 부모는 같은 필드로 합치지 않는다.

현재 wire format은 셀 record/feature에 그 셀의 seed 부분집합을 기록하고, 여러 셀이 공유하는 이전 부모에는 그 합집합을 기록한다. reader는 record와 feature의 seed 일치, 부모 seed 안의 포함 관계, 모든 멤버 seed의 합집합과 부모 seed의 일치를 검사한다. snapshot은 이전 부모를 거친 **전체** seed 집합을 제공한다. 원 record의 부분집합은 canonical bundle pin으로 보존한다. 대표 seed 하나로 축소하거나 부모의 추가 seed를 버리지 않는다.

envelope는 현재 canonical 셀들의 정확한 경계를 결합한 것이다. 기존 `normalizeGeometry`와 `ringsFromSegments`를 사용해 반대 방향의 동일 공유 선분을 상쇄하고 남은 외곽·hole·섬을 조립한다. 좌표 반올림·간소화·오차 확대는 하지 않는다. 반복/같은 방향 선분, 열린 경계나 모호한 hole은 실패한다. 대규모 CHN 입력에서 일반 polygon union의 큐 한도가 실제로 발생해 기존 arrangement 경계 추출 연산을 재사용했다.

## 비대상국 보존 commitment

원본 canonical bundle pin과 전체 비대상 country/cell ID 집합을 보존한다. root는 기존 canonical serializer의 JSON에 SHA-256을 적용한다. 바깥 객체는 ID/key로 정렬하고, 원 객체 내부의 좌표·배열은 유지한다.

| root | 입력 |
| --- | --- |
| features | 비대상 feature의 `id → 원 feature` 객체 |
| records | 비대상 record의 `id → 원 record` 객체 |
| parents | `administrative[parentKey]`, `previous[oldTerritoryId]`의 원본 부모 객체 |
| sources | 비대상 fine 국가의 `countryId → {countryId, sourceLock}` pin |
| hierarchy | 비대상 fine 국가의 `countryId → {countryId, hierarchy}` pin |
| names | 대상국 접두사 `<CountryId>:`를 제외한 원 regionNames, 비대상 state/province/sourceRegion의 ID별 `{id,names}` |

coarse 국가의 원본 근거는 전체 canonical/metadata 및 그 source input pin으로 고정된다. sources/hierarchy root가 새 원본 채택을 뜻하지 않는다. 접경 edge는 canonical bundle의 기존 근거이며, 이 reader는 새 edge나 이웃 geometry를 만들지 않는다.

## 재현 검사

```powershell
node scripts/workspaces/run-verification.mjs --workspace-key prompt22-baseline --run-id <고유-id> -- scripts/country-candidates/baseline.test.ts scripts/country-candidates/contracts.test.ts
node scripts/workspaces/run-verification.mjs --workspace-key prompt22-baseline --run-id <다른-고유-id> -- scripts/country-candidates/baseline.active.test.ts
```

실제 활성 검사는 현재 fine 국가를 동적으로 유도해 순서대로 읽으며 큰 canonical 자료를 사용한다. 충분한 Node heap이 필요한 환경에서는 runner **자식 환경**에 `NODE_OPTIONS=--max-old-space-size=8192`를 전달한다. fixture와 cache/temp/result는 기존 21 runner의 고유 실행 루트를 사용한다. Next build·서버·게임 세션·활성 전환은 이 검사의 범위가 아니다.
