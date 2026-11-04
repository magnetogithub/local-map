# Prompt 22 완료 및 23 통합 인계

22-09 완료 기록이다. 2026-11-04 기준 22-01부터 22-08까지의 구현·실행 근거와 이번 완료 문서를 확인했다. Prompt 22의 공통 경로 일반화는 **대상국 미지정 상태의 제한된 실증 범위에서 완료**했다. 미완료인 22 태스크는 없다. 의존관계와 실행 순서는 [실행 프롬프트 5절](../../prompts/PROMPT_22_COUNTRY_ADAPTERS_AND_INCREMENTAL_CANDIDATES.txt)을 따른다. 상세 pin·검사·산출물 목록은 [기계 판독 완료 기록](prompt22-completion.json)에 있다.

최종 실행 코드 commit은 `7f32e01bddaa5ed6fa05551c2512af5d1d30ad42`, 그 실행 근거 commit은 `83df6dc03d5e54ce10a0204f90d4e005f74c4a6e`다. A producer와 B 증분·C verifier는 정상 merge로 합류했다. 이번 태스크는 완료 문서와 해당 Markdown의 LF 규칙만 추가한다. 이 문서 자신을 포함하는 최종 commit은 내부에 고정하지 않고 최종 답변·로컬 실행 기록으로 연결한다.

## 구현과 실제 사용 범위

공통 schema·타입은 [contracts.ts](../../scripts/country-candidates/contracts.ts)와 [interfaces.ts](../../scripts/country-candidates/interfaces.ts)에 있다. registry의 `createCountryGeometryRegistry`, source factory의 `createSourceGeometryAdapter`, `prepareRegisteredCountryCandidate`, `produceCountryGeometryCandidate`가 명시적으로 등록한 source profile을 처리한다. `readCandidateBaseline`·`assertCandidateBaselineCurrent`는 실제 최신 canonical 입력을 읽고, `prepareIncrementalCandidate`는 대상국 교체와 비대상국 보존을 연결한다. `createCandidateArtifactVerifier`, `checkGeometryCandidateCompletion`, `createGeometryCandidateHandoff`가 독립 파일 검증과 21의 인계를 수행한다. 저장은 `FileCandidateRunStorage`, CLI 연결은 `runCandidateCli`가 담당한다.

[공통 CLI](../../scripts/country-candidates/run.cjs)의 기본 registry에서 실제 확인한 등록 자료는 다음과 같다. feature·component·현재 셀 수는 서로 다른 관측값이다.

| 국가 | 채택 profile | 지원·실행 모드 | 원본 feature / component | 현재 셀 | 원본 부모 확인 / 미확정 feature |
| --- | --- | --- | --- | --- | --- |
| KOR | geoBoundaries gbOpen KOR ADM2 2020 | interpret | 228 / 389 | 322 | 228 / 0 |
| PRK | geoBoundaries gbOpen PRK ADM2 82179303 | interpret | 179 / 230 | 194 | 179 / 0 |
| CHN | geoBoundaries CHN ADM3 62558664 | interpret | 2,864 / 3,508 | 3,319 | 1,663 / 1,201 |

세 나라 모두 실제 source-lock·hierarchy·raw 입력과 최신 snapshot에서 해석했다. 공식 State를 확정할 수 없는 원본은 null을 유지한다. KOR의 고정 raw는 실제 228 features이며 원본 metadata의 229와 구별한다. PRK의 표기 시점에는 2019/2013 차이가 있고, CHN은 2017 표기와 2021 처리 기록이 함께 있는 자료다. 정확한 scenario-date 행정 경계라고 새로 인증하지 않는다. 원본 시점·라이선스·crosswalk·한계의 근거는 고정한 source-lock을 유지한다.

실제 세 나라의 전국 geometry 재생성, 신규 source 채택, 검증된 기존 산출물 replay는 수행하지 않았다. 기본 adapter는 generate/replay를 지원한다고 광고하지 않는다. `createSourceGeometryAdapter`의 새 생성 경로는 유효하고 양의 면적으로 서로 겹치지 않는 source component와 명시적 잔여 영역 정책을 지원한다. 새로운 source·catalog·adapter를 사용하는 합성 AAA 자료로 생성부터 인계까지 검증했으며, test-only adapter는 기본 registry에 들어가지 않는다.

```powershell
node scripts/country-candidates/run.cjs interpret --country KOR --run-id kor-inspect-01
node scripts/country-candidates/run.cjs interpret --country PRK --run-id prk-inspect-01
node scripts/country-candidates/run.cjs interpret --country CHN --run-id chn-inspect-01
```

새로운 실제 원본은 조사·채택 후 `scripts/country-candidates/adapters/<binding>.ts`에서 trusted `createBinding`을 구현하고 원본·계층·정책·interpreter 코드 pin을 선언해야 한다. 그 뒤 `generate --country <CountryId> --run-id <새 ID> --binding <모듈>`로 준비하고, 같은 binding의 `verify`로 완료 후보를 재검증한다. 이 표기는 인터페이스이며 미등록 국가나 예시 binding이 준비되어 있다는 뜻이 아니다. 실제 옵션과 제한은 [CLI 사용 문서](../../docs/development/country-candidate-cli-v1.md)를 따른다.

## 현재 기준과 교체·보존

세 실제 CLI 해석의 공통 base contentRoot는 `879d3a5ecded7b1a00b075b56a1cdc2c8dddc8316e65e293533c1db33ef2a45a`다. 이는 해당 실행 코드 inventory를 포함한 기준이며 다른 codeDependencies 집합으로 읽은 snapshot의 seal을 임의로 같은 것으로 취급하지 않는다.

- catalogVersion: `catalog-v3-prompt19-incremental-CHN-eade6105593ceeb7beee`
- geometryRoot: `49e2b4ca3850f15b5158089636b3b95f05ef997f2792b40d4105f068a48cf7d5`
- topologyRoot: `b054d23bd63b1c5d17afb06ae0abb5b7332530bcddb9e93d7371f16364df86e2`
- renderArtifactRoot: `f209abaa4966270bd04e3294c75eace7a256b36e052a2a9e8a1f78376e5a0423`
- manifestPath: `/data/territory-catalog/catalog-v3-prompt19-incremental-CHN-eade6105593ceeb7beee/manifest.json`
- metadataRef contentRoot: `d10c6db6e6c56bc2c2c53ee26fb281a042b31d16592d45960814f90028158fbf`
- canonical bundle: `data/derived/manual-cell-merges/candidate-1765f115ec4568a24c7c/joined-world-input.json` — SHA-256 `1765f115ec4568a24c7cac52c94fa65188e065eb53b890719274c8d1c113952e`, 169,441,215 bytes.

완료 JSON에는 두 pointer, index·descriptor·manifest·provenance·metadata·admission과 소비 input 308개·code 68개의 전체 pin을 담았다. 이번 byte 감사에서는 현재·보존 pin 402개를 main·기본 준비 작업트리에서 대조했고, 기존 20/21 보고서 28개도 보존했다. 필수 파일에 LFS pointer만 남아 있는 상태를 실체로 인정하지 않는다.

각 후보는 모든 현재 target cell과 실제 polygon intersection을 수행해 **엄밀히 양수인 교차 전집합**을 predecessor로 가진다. 선·점 접촉과 공간적으로 떨어진 같은 나라 셀은 제외한다. 연결된 셀들의 previousParentIds와 전체 seedParentIds를 보존하며, 이를 공식 State 부모 인증과 구별한다. 이름·배열 순서·ordinal·대표 seed로 localId를 만들지 않는다.

증분 입력은 비대상국의 기존 ID·정확한 geometry·record·부모·source·hierarchy·이름을 canonical bundle의 ID별 commitment로 고정한다. 기존 fine 국가 입력도 전부 유지한다. source가 덮지 않는 실제 envelope land는 명시적으로 허용된 정책 아래 source-free residual, null 부모, 이유·면적·근거 ledger로 남긴다. envelope의 water hole을 land로 채우거나 최근접 부모를 부여하지 않는다. 기존 P0 tolerance와 면적 단위를 유지한다.

합성 E2E에서는 coarse/fine 현재 셀 3개를 새 후보 4개로 교체했다. 다중 predecessor 후보가 있고 source-free 면적은 3 degrees²이며 gap·overlap·outside는 0이다. 동명 원본 ID, null 부모, 전체 seed, MultiPolygon feature/component 구분과 비대상국 fine 보존을 검사했다. 성공한 identity 재사용만으로 교체를 입증한 것으로 집계하지 않았다.

## 실행 출력과 완료 조건

새 출력은 `data/derived/country-prep/<CountryId>/<runId>/candidate/`, staging·OS temp·cache·로그는 `.tmp/country-prep/<CountryId>/<runId>/<processKey>/`다. 실제 국가의 interpret 실행은 로그·해석 근거만 남기며 candidate completion을 만들지 않는다.

생성 실행은 staging 파일을 독립 검증하고, 최종 경로로 연결한 실제 파일을 다시 검증한다. 21 capture/check와 geometry 인계, 최신 pointer·입력·코드·artifact 재확인 후 마지막에 `completion.json`을 기존 파일을 대체하지 않는 원자적 hard link로 확정한다. producer PASS·parseable report·marker 존재만으로 수락하지 않는다.

한 번의 다른 runId 동시 실행 쌍에서 실제 OS temp와 compile cache 분리, 두 pointer·base·각 상대 출력 pin 보존을 확인했다. 같은 runId 충돌, 부분 출력, 면적 회계 변조, 무관한 predecessor, 생성 중 기준 변경은 완료로 승격되지 않았다. 완료 후 변조된 후보는 기존 marker가 남아 있어도 거부한다.

이전 base의 후보 제출은 `STALE_BASELINE`으로 거부했다. 작은 연습 기준의 비대상국 변경을 정상 commit한 뒤 원본 bytes는 재사용하고 snapshot·새 후보·검증·인계를 다시 만들었다. 생산 current로 stale 실험을 하지 않았다. 부분 실행이나 lease는 자동 삭제·덮어쓰기하지 않으며 새 runId를 사용한다. HEAD가 바뀌어 21 영향 검토가 필요한 이전 인계도 현재 CLI에서는 새 run으로 준비한다.

## 검증 근거와 재사용

[22-08 실행 기록](prompt22-cli.json)에 실제 명령·시간·종료 코드·수집 수와 해결한 초기 실패를 보존했다. 최종 유효 Vitest 범위는 **193개**다. 변경 영향을 받은 CLI·storage 13개는 최종 코드로 재실행했고, 그 외 변경되지 않은 180개는 합류 검사에서 통과한 근거를 재사용한다. 앞선 전체 실행의 192/193을 전체 성공으로 다시 표시하지 않는다. 최종 필수 범위의 failed·pending·skip·todo·미실행 항목은 없다.

별도 `node --test` 검사 37개가 통과했다. 기존 KOR/PRK exported 함수·positional CLI의 명시적 handoff 거부, 파일·geometry 검사, CHN 입력/proof gate, 21의 기존 인계 단계 호환을 확인했다. 역사적 생성기·source-lock·proof의 기대 hash를 새 값으로 고치지 않았다. 새 경로는 버전이 구분된 공통 CLI를 사용한다.

타입·lint·diff와 현재 실제 metadata 검증이 통과했다. 세 나라 전선·undo/redo 근거는 소비 pin 5,828개·의존성 버전 및 runtime/session 소비 코드의 일치를 확인해 재사용했다. 21의 관련 session/runtime 239개 검사 근거도 연결한다. 사용자 실행 게임·checkpoint는 읽거나 쓰지 않았다.

이번 22-09는 문서 변경이므로 생성·대규모 테스트를 반복하지 않았다. 기존 독립 proof와 양성 완료 fixture 5개의 전체 artifact/input/code pin, 실제 CLI 3회의 기록, source·계층·base seal을 다시 대조했다. 작은 음성 fixture의 완료 marker 부재도 확인했다. 새로운 의존성 설치·LFS 복구·build·API 서버·브라우저 실행은 필요하지 않았다.

## 23의 입력과 수락 경계

현재 실제 국가의 통합 후보는 없다. 아래 산출물은 **향후 실제 국가 준비의 인계 계약**이며, JSON에 연결한 AAA 완료 자료는 test-only 예제다. 합성 후보를 실제 활성 catalog의 교체 입력으로 제출하지 않는다.

| 전달 파일 | 23이 사용하는 내용 |
| --- | --- |
| `snapshot.json` | 전체 고정 base, 현재 target geometry·State·이전 부모·seed, 비대상국·fine commitment |
| `candidate.json` | replacement geometry·localId·원본 feature/component·이름·State/null·전집합 predecessor·seed·잔여 면적·local topology |
| `incremental.json` | 후보·snapshot pin, 대상국 교체와 비대상국 보존, fine 원본·계층 전집합, 접경 영향 |
| `old-target-edges.json` 및 별도 proposals | 기존 target 접촉 edge 전체와 실제 이웃 ID; noding/shared-border 제안은 적용하지 않은 별도 자료 |
| `verification.json` | 고정한 코드·입출력 pin으로 실행한 13개 독립 필수 검사의 결과 |
| `workspace-handoff.json` | 21 `source-preparation` envelope, 실행 commit·출처·권리·한계·소유권·후속 검사 |
| `completion.json` | 마지막에 확정한 artifact 전집합 pin; `candidate-complete`이면서 `integration-pending` |

23은 최신 snapshot을 같은 명시적 코드 dependency 집합으로 다시 읽고 `verify` 및 geometry 인계를 재실행한다. 후보·실행 코드·원본·계층·두 ref·보존 root·미실행 검사를 함께 대조한다. stale·pin 변조·타국 변경·fine 누락·잘못된 source/State/seed·공간적으로 잘못된 predecessor·부분 출력·위조 proof는 거부한다. base/ref 문자열만 바꿔 재수락하지 않는다.

필수 후속 검사는 `shared-borders`, `global-topology`, `final-ids-and-ordinals`, `tiles`, `chn-display`, `whole-metadata`, `game-compatibility`, `active-switch`다. 기존 target 접촉 edge 교체·공유 국경과 noding, 전역 coverage/adjacency, 최종 ID·ordinal 연결, 타일·CHN 표시 및 수동 병합 보존, 전체 metadata·source/State membership, 게임·undo/redo·session 호환, 최종 두 참조와 활성 전환을 실제 통합 결과로 검증해야 한다. 그 뒤에 packager용 완성 `prompt19-joined-world-input-v1`을 만든다. 로컬 topology 성공을 전역 PASS로 바꾸지 않는다.

대상국은 여전히 미지정이다. 다음 실제 국가 작업은 [국가 지정형 개발 지침](../../prompts/COUNTRY_MICRO_BOUNDARY_GUIDE.txt)에 따른 출처·행정 계층·시점·라이선스 조사와 자료 채택부터 시작하고, 지원되지 않는 중첩·보정 profile에는 별도의 검토된 생성·독립 검증 근거가 필요하다. 23·24와 새 국가 추가는 이번 태스크에서 시작하지 않았다.
