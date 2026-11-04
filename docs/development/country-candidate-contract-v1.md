# 국가 geometry 후보·adapter·증분 인계 계약 v1

이 문서는 Prompt 22-02의 공통 구현 계약이다. [22-01 조사](../../reports/maintenance/prompt22-baseline.json)와 [Prompt 22의 3·5절](../../prompts/PROMPT_22_COUNTRY_ADAPTERS_AND_INCREMENTAL_CANDIDATES.txt)을 따른다. 실제 공통 기준 commit은 [실행 기록](../../reports/maintenance/prompt22-contract.json)과 최종 답변에 연결한다. 문서·schema가 존재한다는 사실은 registry·생성기·최신 reader·독립 verifier·CLI가 완성됐다는 뜻이 아니다.

22-03에서 공통 registry와 채택 자료의 interpret 전용 metadata bridge를 구현했다. 현재 API·지원 범위는 [adapter 등록과 국가 선택](country-geometry-adapters-v1.md)을 참조한다. 선택/입력 해석은 base·등록 국가·target identity만 필요한 `CandidateRegistryContext`를 받고, producer는 계속 전체 geometry snapshot을 요구한다. 기존 full snapshot을 전달하는 호출은 호환된다.

현재 구현된 파일은 다음과 같다.

| 파일 | 책임 |
| --- | --- |
| [contracts.ts](../../scripts/country-candidates/contracts.ts) | 엄격한 wire schema, 후보 ID와 baseline reference seal, 구조·참조 일관성 검사 |
| [interfaces.ts](../../scripts/country-candidates/interfaces.ts) | registry·producer·reader·assembler·verifier·storage·인계 함수 경계와 오류 코드 |
| [test-only/fixtures.ts](../../scripts/country-candidates/test-only/fixtures.ts) | 메모리상의 가상 AAA/BBB 원본·source-lock·계층·adapter·registry·정상/음성 사례 |
| [contracts.test.ts](../../scripts/country-candidates/contracts.test.ts) | 구조·lineage·상태·입출력 계약과 fixture 자체의 검증 |
| [tsconfig.json](../../scripts/country-candidates/tsconfig.json) | 새 디렉터리의 명시적 TypeScript 검사 범위 |

## 기존 표현과의 연결

`GeographyArtifact`, `CountryId`, `ProvinceId`/기존 `TerritoryId`, `StateId`, Source·Names·Evidence·precision·geometryStatus·verified/unassigned 부모는 [기존 지리 계약](../../src/lib/geography/state-province-contract.ts)을 재사용한다. Polygon/MultiPolygon은 기존 `polygonGeometryV2Schema`와 `CanonicalGeometry` 타입을 사용하고 닫힌 ring·유한 WGS84 좌표를 검사한다. schema는 형상을 정규화하거나 좌표를 보정하지 않는다. self-intersection·winding·중복·coverage·adjacency의 실질 검사는 22-07이 수행한다.

기존 metadata province는 `provinceId`가 최종 catalog ID다. 후보 cell은 해당 필드를 제거하고 `localId`를 사용한다. `candidateCellSchema`에 최종 `provinceId`, ordinal, owner/controller를 넣으면 거부된다. 공식 `stateId`와 게임 분할 경계인 `administrativeParentKey`, 기존 `previousParentId`, 전이 `seedParentIds`는 별도 필드다. `sourceCountryId`로 현재 점령 상태를 추정하지 않는다.

현재 KOR/PRK wrapper와 과거 source-lock·handoff·proof는 변경하지 않는다. top-level handoff inventory에 wrapper가 빠져 기존 함수가 `PROMPT19_GENERATOR_CONTRACT_REQUIRED`로 거부되고, 과거 coarse/baseline 경로와 일부 중간 파일도 없다. 현재 채택 KOR는 `KOR-ADM2-2020.json`이며 기본 `KOR.json`의 ADM3와 다르다. CHN geometry-v12/df4f04 replay는 활성 1765f1 수동 셀 병합 이전 자료다. 이 자료를 최신 base로 재표시하지 않는다.

## 기준선과 입력

`CandidateBaselineRef`는 다음을 모두 담는다.

- 전체 catalogRef 5필드와 활성 전체 metadataRef.
- catalog/geography 두 pointer, index·descriptor·catalog manifest·provenance·canonical bundle, geography manifest·metadata·admission의 정확한 pin.
- 실제 소비 입력과 코드의 pin 목록. 각 목록 안의 중복 경로는 거부한다.
- 위 body의 기존 canonical serializer/sha256으로 만든 `contentRoot`. `sealBaselineRef`는 파일을 읽지 않으며, seal은 파일 내용 검증을 대신하지 않는다. reader는 목록을 경로 순으로 정렬하고 같은 입력의 재현 가능한 순서를 유지한다.

`CandidateBaselineSnapshot`은 base, 실제 등록 countryIds, provenance에서 유도한 fineCountryInputs의 source-lock·hierarchy, target envelope와 모든 현재 target cell을 담는다. 현재 cell은 정확한 geometry와 기존 전체 province metadata, 행정 분할 key, previous parent, **완전한** seedParentIds를 가진다. 이전 부모 객체와 record의 seed 집합이 모순되면 reader가 거부한다. coarse/fine/residual 모두 포함한다.

비대상국은 원 canonical bundle pin, 전체 비대상국 country/cell ID 집합과 보존 root로 고정한다. `roots.features/records/parents/sources/hierarchy/names`는 원본 bundle의 해당 비대상국 블록을 ID/key 기준으로 정렬해 canonical serialize한 SHA-256이다. `sources/hierarchy`는 비대상국의 lock/hierarchy pin, `names`는 비대상국에 연결된 regionNames와 활성 metadata 이름 레코드를 포함한다. 원본 객체 내부의 의미 있는 배열·좌표 순서는 보존한다. 22-05·06은 이 정의로 root와 ID 집합을 실제 파일에서 산출·재검증해야 하며 hash 문자열만 신뢰하지 않는다.

canonical bundle은 활성 pointer → 검증한 index/descriptor → provenance.inputRoot와 일치하는 유일한 실제 입력으로 찾는다. 축약된 전달 geometry·표시 타일·실행 중 게임을 대신 쓰지 않는다. 활성 provenance가 수동 병합을 가리키면 그 수정과 proof chain까지 읽는다. 과거 CHN receipt나 coarse-world로 fallback하지 않는다. 누락·모호함·미지원 구조는 진단과 함께 중단한다.

기준선의 source/hierarchy와 원본은 source-vintage-only·partial·unsupported·부모 null·source-free 상태를 유지한다. 실제 feature 수와 시점·라이선스 제한은 profile에 둔다. 국가 목록·현재 셀 수를 공통 성공 상수로 넣지 않는다.

## Adapter와 순수 producer

`AdapterDescriptor`는 countryId, adapter ID/version과 profile 목록이다. profile은 고유 profileId/version, 지원 날짜·sourceIds·모드, source-lock·hierarchy·입력·코드 pin, 원본 시점·라이선스 evidence·한계, 예상 feature 수 또는 null, 실행 의존성을 명시한다. 국가 코드만으로 다른 source profile을 자동 선택하지 않는다.

공통 source partition profile은 `sourcePartitionPolicy`에 정책 artifact pin을 명시한다. 이 pin은 profile의 inputPins에도 포함되며 profile version의 입력이다. producer와 독립 verifier는 같은 공통 policy schema로 파일을 읽고, verifier는 대상국과 `allowSourceFreeResiduals`를 직접 확인한다. 잔여 영역을 금지한 profile의 source-free 후보는 geometry·면적 회계가 맞아도 거부한다. 기존 별도 adapter 계약에는 이 필드를 선택적으로 유지한다.

| 함수 경계 | 입력과 출력 | 실행 제약 |
| --- | --- | --- |
| `CountryGeometryRegistry.register` / `select` | descriptor가 있는 adapter 등록 / request+snapshot으로 adapter 반환 | 22-03 구현. 중복 country **또는** adapterId, 중복 profile, 미등록 국가·잘못된 adapter/version/profile/mode/date/lock은 오류. 등록·선택은 생성·쓰기·Python·네트워크를 실행하지 않음 |
| `adapter.interpret` | 검증된 request/snapshot/PinnedBytes → `InterpretedCountrySource` | source/component·geometry·이름·verified/null 부모·근거를 해석. `interpretedCountrySourceSchema` 사용 |
| `adapter.produce` / `CandidateProducer` | 같은 입력+해석 결과+선택적 replay → in-memory `CountryGeometryCandidate` | 22-04 구현. 파일/네트워크 IO 권한을 전달하지 않음. 호출자가 입력을 동결하고 변경을 검사. 출력 쓰기는 coordinator 소유 |
| `ReadCandidateBaseline` / `AssertCandidateBaselineCurrent` | workspaceRoot+country → snapshot / snapshot의 최신성 재검사 | 22-05 구현. 시작·완료 직전과 인계 때 두 pointer와 실제 소비 코드/입력 전체를 재검사 |
| `AssembleIncrementalCandidate` | snapshot+후보+두 artifact pin+접경 영향 → 증분 입력 | 22-06 구현. 비대상국 원본을 보존하고 완성 세계를 조립하지 않음 |
| `VerifyCandidateArtifacts` | root+country/run+snapshot/candidate/incremental의 pin → 독립 결과 | 22-07 구현. 메모리 객체나 생성기의 pass 값을 대신 받지 않고 실제 파일·원본·geometry를 다시 읽음 |
| `AcceptGeometryCandidateHandoff` | root+completion pin+expectedCountry → 수락 결과 | 22-07 구현. 최신 검증과 검증 보고서 내용·pin을 확인한 뒤 `accepted-geometry-candidate`, `integration-pending` 반환 |
| `CandidateRunStorage` | prepare/writeStaged/complete/readCompleted | 22-08 구현. 실제 경로·staging·원자성·충돌·완료 marker의 단일 작성자 |

`generate`는 실제 원본에서 새 후보를 생성하는 모드, `replay`는 pin한 산출물의 **동일 현재 base** 재검증, `interpret`는 입력 해석만 수행하는 모드다. interpret는 후보 완료 manifest를 만들 수 없다. replay 결과를 새 원본 생성 실증으로 집계하지 않는다. 기존 KOR/PRK/CHN 실제 자료는 우선 해석·현재 입력 연결 회귀 대상으로 사용하고, 현재 base가 다른 역사적 replay는 stale로 거부한다.

CHN의 고정 Python 생성기를 import/선택 과정에서 실행하지 않는다. Python이 필요한 profile의 외부 전처리는 coordinator가 검증된 run-local context에서 명시적으로 준비하고 산출물 pin을 다시 검사한 후 순수 producer에 bytes로 전달한다. 기존 생성기가 별도 고정 원본/lock 경로를 쓰는 동안에는 fresh-generate 지원으로 등록하지 않는다. 실행 의존성 복구는 실제 선택한 모드의 실패에 한정한다.

## 후보 identity·선행 관계·검증

`createCandidateLocalId`의 namespace는 `prompt22-country-local-cell-v1`, wire 표기는 `<CountryId>:cell:<sha256>`이다. country, 정렬한 source identity(sourceId/version/feature ID/원본 artifact hash/component hash), canonical geometry로 결정한다. 이름·별칭·배열 위치·ordinal·대표 seed·활성 metadataRef는 identity 입력이 아니다. source-free는 빈 source identity와 실제 형상을 사용한다. 기존 Prompt19 ID의 hash 정의를 변경하지 않으며, 그 자료를 연결할 때 기존 ID와 새 ID 대응을 명시한다. profile의 geometry 정규화 정책과 코드를 pin한다.

후보마다 `predecessors[{baselineCellId, intersectionAreaDegrees2}]`, 완전한 `previousParentIds`, `seedParentIds`를 기록한다. 양의 면적 교차 **전집합**을 실제 polygon intersection으로 구한다. 선·점 접촉, 가까운 거리, 같은 국가라는 이유로 넣지 않는다. 수치 정책은 기존 canonical P0 정책의 ID/코드 pin, 면적 단위(degrees²), absolute/relative tolerance를 가진다. tolerance는 누락·중복·coverage 회계에 적용하며 임의로 작은 양의 교차를 삭제하는 문턱으로 바꾸지 않는다. 수치적으로 판단이 모호하면 별도 진단과 검증 근거가 필요하다.

`candidateAgainstSnapshotSchema`는 full base 일치, 대상국·실제 선행 ID membership, 선언한 previous/seed 전이 전집합, 현재 target cell 누락 여부를 검사한다. **면적 수치나 교차 주장의 진실성을 검사하지 않는다.** fixture의 공간적으로 무관한 셀/선 접촉 공격은 ID·seed가 모두 맞아 구조 검사를 통과한다. C는 이 두 사례를 실제 면적 재계산으로 거부해야 한다. 22-02의 fixture 검사를 독립 verifier 구현 완료로 보고하지 않는다.

`localTopology`는 local edge ID·local endpoint·MultiLineString·길이와 대칭 adjacency를 담는다. 상태는 unverified/producer-checked이며 전역 PASS가 아니다. 임시 noder catalog ID를 출력하지 않는다. `areaAccounting`은 envelope·셀 합·union·누락·중복·초과·source-free 면적과 reason/geometry 참조/evidence ledger를 담는다. source-free cell에는 null 부모·빈 원본·이유·ledger가 필수다. 섬·hole·해안·국경 보존과 전체 원본/공식 부모 범위의 완전성은 서로 독립적으로 검사한다.

`CandidateVerification`은 pins, base-current, adapter-country-profile, identity, source-and-state, predecessor-intersections, seed-closure, geometry, local-topology, area-accounting, non-target-preservation, fine-country-preservation, boundary-impact를 모두 포함한다. 하나라도 failed/not-run이면 passed를 선언할 수 없고 skipped/todo는 허용 상태가 아니다. schema가 passed 보고서를 parse했다는 사실만으로 실제 검증이 실행됐다고 인정하지 않는다. C가 pin한 입력·코드로 독립 계산을 수행하고 실제 결과를 이 형식으로 내보낸다.

## 증분 자료와 23의 인계 경계

`IncrementalCountryCandidate`는 base, candidate/snapshot pin, 정확한 비대상국 보존 commitment, fineCountryInputs, boundaryImpact, requiredGlobalChecks를 가진다. `incrementalAgainstSnapshotSchema`는 base·country·보존 commitment·fine 국가별 원본/계층 전집합이 snapshot과 같은지, 이웃 ID가 실제 비대상국인지 검사한다. 새 target 후보의 원본은 candidate inputPins로 전달하며, baseline fine-country 원본을 덮어쓰지 않는다.

접경 영향은 기존 target-touching edge artifact, 비대상국 이웃 ID, 별도 collinear-node/shared-border proposal artifact다. proposal을 비대상국 feature에 적용하거나 새 전역 edge로 간주하지 않는다. `integrationStatus: integration-pending`, `globalOrdinalsAssigned: false`, `runtimePublication: false`는 후보·증분·완료 자료의 고정값이다. 기존 `prompt19-joined-world-input-v1`에 미완성 edge와 topology.pass를 넣지 않는다.

23에서 shared-borders, global-topology, final-ids-and-ordinals, tiles, chn-display, whole-metadata, game-compatibility, active-switch를 확인한다. 해당 없음의 판단도 통합 측의 실제 근거로 남기며, 후보에서 체크 목록을 생략하지 않는다. 단일국 후보의 자체 identity를 활성 전체 metadataRef로 사용하지 않는다.

21의 기존 workspace handoff 세 단계(unassigned/source-preparation/country-metadata-preparation)와 그 성공 의미는 유지한다. 22-07은 geometry 후보 전용 하위 계약/수락 진입점을 추가하고, 기존 capture/check의 최신 메인 ancestry·baseCommit·실제 dependency pin·검증 코드 commit·영향 검토 규칙을 연결한다. 후보 localId를 현재 catalog 전집합을 요구하는 `validateCountryMetadataInput`에 넣지 않는다. 이번 단계에서는 기존 helper를 수정하지 않는다.

## CLI·출력·실패 계약

아래 CLI는 **22-08에서 구현할 설계**이며 현재 실행 가능한 명령이 아니다.

```text
node scripts/country-candidates/run.cjs --request <repository-relative-request.json>
node scripts/country-candidates/run.cjs --verify <repository-relative-completion.json>
node scripts/country-candidates/run.cjs --handoff <repository-relative-completion.json>
```

세 옵션은 상호 배타적이다. request는 `candidateRequestSchema`의 countryId/runId, adapter/profile version, generate/replay/interpret, scenarioDate, sourceLock/hierarchy/inputs를 담는다. 실제 등록 국가·profile과 pinned 입력을 함께 확인한다. `--verify`는 검증 JSON을 stdout으로 내고 기존 파일·완료 marker·pointer를 쓰지 않는다. `--handoff`는 최신 base 재검사와 독립 verifier를 수행한 결과만 stdout으로 반환한다. 인계 artifact를 저장해야 하면 호출자가 자기 country/run reports 경로를 명시적으로 소유한다.

| 경로 | 소유자·규칙 |
| --- | --- |
| `data/derived/country-prep/<country>/<runId>/candidate/` | 지정된 유일한 완성 출력. `snapshot.json`, `candidate.json`, `incremental.json`, `verification.json`, 추가 geometry/ledger artifact, 마지막 `completion.json` |
| `.tmp/country-prep/<country>/<runId>/<processKey>/staging/` | 실행별 staging. 실패해도 다른 실행 자료를 삭제하지 않음 |
| 위 process root의 `os-temp/`, `cache/`, `logs/` | 자식 프로세스 TEMP/TMP/TMPDIR·cache·진단. 도구 import 전에 환경 구성 |
| `data/raw/country-prep/<country>/<runId>/`, `data/source-locks/country-prep/<country>/<runId>/` | 새 국가 준비용 읽기 입력. 이미 채택된 pin은 기존 경로에서도 읽을 수 있으며 출력과 분리 |
| `reports/country-prep/<country>/<runId>/` | 실패·stale·인계 로그. 실패 자료가 후보 완료로 인식되지 않음 |

`candidateRunContextSchema`는 lexical country/run/process 경로를 검사한다. storage 구현은 **쓰기 전에** root와 input realpath, 기존 가장 가까운 output 부모, 모든 새 디렉터리의 실제 경로를 확인한다. symlink/junction 탈출, 다른 국가·runtime 쓰기, 입력/출력 겹침을 거부한다. 문자열 검사만으로 실제 경로가 안전하다고 판정하지 않는다.

성공 순서는 request/registry 검증 → 최신 snapshot과 소비 pin 확인 → 해석/생성 → 증분 준비 → staging 파일 완성 → 독립 verifier → pointer·소비 pin 재검사 → 완성 디렉터리 원자적 공개다. 공개 전에 `completion.json`을 staging의 마지막 파일로 작성하고, 최종 경로를 점유하지 않는 원자적 directory rename 등으로 파일들과 함께 공개한다. 이미 존재하는 최종 경로는 덮어쓰지 않는다. 완료 marker는 자기 자신을 hash하지 않고 모든 artifact와 독립 보고서를 pin한다. C의 보고서가 실제로 passed이고 해당 base/country/run/input/code/output과 일치하는지 storage가 내용까지 확인해야 한다.

같은 runId 재시도는 기존 완료 manifest·전체 artifact pin·base·code·입력이 모두 동일하고 최신성/독립 검증이 다시 통과할 때만 완료 결과를 재사용한다. marker 없는 디렉터리·다른 pin·부분 생성은 오류이며 새 runId로 이어간다. 두 run이 같은 내용이어도 미완성 결과를 공유하지 않는다. 완료 후 base가 바뀌면 기존 후보는 고정 base의 보존 자료로 남고 최신 수락은 stale로 거부한다. 원본 bytes가 그대로여도 최신 snapshot에 다시 연결해 후보·증분·검증을 갱신한다.

| 종료 코드 | 분류 |
| --- | --- |
| 0 | interpret의 입력 해석 성공, 검증된 candidate-complete, 또는 해당 읽기 검증/인계 수락. stdout의 status로 구분 |
| 2 | 잘못된 request/국가/중복 adapter/미지원 profile·mode·date |
| 3 | 입력 누락·pin 불일치·실제 경로 탈출 |
| 4 | 독립 검증 실패 또는 필수 검사 미실행 |
| 5 | stale base/소비 코드·입력 변경. 단순 HEAD 문서 변경은 pin·영향 검토로 판단 |
| 6 | 출력 충돌·부분 생성·불완전 완료 |
| 1 | 그 밖의 내부 오류 |

stdout은 성공/실패 상태와 country/run/full base·artifact pin·오류 코드를 담고 상세 진단은 stderr/run-local log에 기록한다. 실패·stale에서는 성공 완료 marker나 accepted handoff를 만들지 않는다. 외부 AI·유료 API·배포·push는 이 경로에 포함하지 않는다.

## 고정 fixture와 파일 소유권

fixture는 실제 데이터 파일을 만들지 않고 메모리에서만 pin/bytes를 생성한다. AAA는 coarse 왼쪽·fine 오른쪽·떨어진 source-free 섬, BBB는 보존할 fine 국가다. 같은 source/name의 여러 후보, right source의 부모 null, 다중 predecessor와 3개 seed, 공간적으로 무관한 셀·선 접촉 공격, 미등록 CCC, pointer bytes만 달라진 stale base를 포함한다. testRegistry는 fixture 함수 내부에만 있고 production registry에 등록되지 않는다. fixture adapter의 produce는 준비된 작은 자료를 반환하는 인터페이스 stub이며 22-08의 실제 synthetic 생성 E2E를 대신하지 않는다.

| 담당 | 단독 소유·예약 경로 | 공통 변경과의 경계 |
| --- | --- | --- |
| 공통 / 22-02·22-08 | `contracts.ts`, `interfaces.ts`, `contracts.test.ts`, `test-only/fixtures.ts`, 전용 tsconfig, 본 문서·실행 기록, 후속 `run.cjs`/`run.test.ts` | schema·공용 설정·registry 최종 합류는 이 담당자가 순차 반영 |
| A / 22-03·04 | 후속 `registry.ts`, `adapters/*.ts`, `producer.ts`와 전용 tests | 공통 계약을 import. 기존 pinned generator 수정은 실제 소비자·버전 전환 검토 후 공통 담당자에게 제안 |
| B / 22-05·06 | 후속 `baseline.ts`, `incremental.ts`와 전용 tests | snapshot·predecessor·preservation의 실제 계산/독립 IO 구현. A/C의 미완성 구현을 직접 호출하지 않음 |
| C / 22-07 | 후속 `verify.ts`, `handoff.ts`와 전용 tests, `docs/development/country-candidate-integration-handoff-v1.md` | workspace helper 변경은 공통 담당자와 단일 작성자로 합류. producer 없이 pinned fixture 파일을 검증 |
| 통합 / 23 | 공유 국경·전역 topology/ordinal/tiles·최종 geography·활성 전환 | Prompt22 후보 산출물만으로 통합 완료를 선언하지 않음 |

이 표는 22-02의 예약 경로다. 현재 구현 여부는 각 태스크 실행 기록으로 확인한다. A/B/C는 이 계약·fixture가 고정된 공통 commit에서 출발하고 공통 파일을 각각 수정하지 않는다. 정상 로컬 Git으로 공통 기준을 국가 준비 작업트리에 반영하며 기존 변경을 보존한다.

## 이번 단계의 검증

새 경로는 기존 Vitest `scripts/**/*.test.{mjs,ts}` 수집 범위에 포함된다. `run-verification.mjs`에 `scripts/country-candidates/contracts.test.ts`를 명시해 수집 수·passed/failed/pending/todo와 실제 temp/cache 경로를 기록한다. 전용 tsconfig와 새 파일 ESLint, diff/byte 검사를 수행한다. 현재 runtime·source-lock·pinned 생성 코드를 수정하지 않으므로 기존 실제 전선/게임 보존 근거는 22-01의 소비 pin 대조를 근거로 재사용한다.

```powershell
node scripts/workspaces/run-verification.mjs --workspace-key prompt22 --run-id <고유-run-id> -- scripts/country-candidates/contracts.test.ts
node node_modules/typescript/bin/tsc --noEmit -p scripts/country-candidates/tsconfig.json --incremental false
node node_modules/eslint/bin/eslint.js scripts/country-candidates
git diff --check
```

Node `.node-test.mjs/.cjs`는 Vitest에 포함되지 않는다. 이 단계에서 기존 producer를 바꾸지 않았으므로 해당 Node 검사를 새로 실행한 것으로 기록하지 않는다. 후속 구현은 독립 geometry 검증, 실제 입력 해석/지원 모드, 실제 synthetic 생성·동시 실행·stale·실패 원자성을 별도로 증명해야 한다.
