# 국가 geometry 후보 독립 검증·통합 인계 v1

Prompt 22-07의 C 산출물이다. [공통 계약](country-candidate-contract-v1.md), [21 작업 공간 인계](country-workspace-handoff-v1.md), [22 실행 순서](../../prompts/PROMPT_22_COUNTRY_ADAPTERS_AND_INCREMENTAL_CANDIDATES.txt)의 5절을 따른다. 후보 수락은 고정한 전체 base에 대한 `integration-pending` 수락이다. 전역 발행 입력과 활성 포인터는 23에서 생성·검증한다.

## 실행 경계와 A/B 연결

구현은 [verify.ts](../../scripts/country-candidates/verify.ts)의 `createCandidateArtifactVerifier`와 [handoff.ts](../../scripts/country-candidates/handoff.ts)의 `createGeometryCandidateHandoff`다. 반환 함수는 22-02의 `VerifyCandidateArtifacts` / `AcceptGeometryCandidateHandoff` 타입을 구현한다. import만으로 생성기·Python·네트워크·파일 쓰기를 실행하지 않는다. `createCandidateArtifactVerifier` 호출은 검증 코드와 설치 버전을 읽고 pin한다.

```ts
const verify = createCandidateArtifactVerifier({
  executionRoot: checkoutRoot,
  dependencyPins: reviewedAdapterAndBaselineImplementationPins,
  readBaseline, // B / 22-05: 현재 파일에서 snapshot 전체를 다시 유도
  resolveSource, // A: 등록 registry에서 선택한 {adapter, request} 반환
});
const accept = createGeometryCandidateHandoff(verify);
const verification = await verify({workspaceRoot: checkoutRoot, countryId, runId,
  snapshot: snapshotPin, candidate: candidatePin, incremental: incrementalPin});
const accepted = await accept({workspaceRoot: checkoutRoot,
  completion: completionPin, expectedCountryId: countryId});
```

두 서비스는 통합 담당자가 코드로 연결하는 신뢰 경계다. 제출 JSON에서 callback·모듈 경로·registry를 읽어 실행하지 않는다. `dependencyPins`는 실제 연결한 reader/registry/원본 decoder의 직접·전이 코드와 사용 설정을 포함해야 한다. 이 목록을 후보가 지정하게 하거나 비워 두지 않는다. 테스트 전용 adapter는 production registry에 등록하지 않는다.

`readBaseline`은 실제 두 활성 pointer → index/descriptor/manifest/provenance → canonical bundle과 metadata를 읽는 22-05 reader여야 한다. 대상 셀·envelope·행정 부모·previous parent·완전한 seed 집합, 비대상국 ID 및 정확한 feature/record/parent/source/hierarchy/name root와 fine 국가 입력을 다시 유도한다. 제출 snapshot을 반환하거나 hash 문자열을 그대로 복사하는 구현은 사용할 수 없다. C는 이 재계산 결과 **전체**와 제출 snapshot을 비교하고 모든 base/input/code 파일의 실제 bytes를 검사한다. B의 미완성 구현을 C 내부의 과거 baseline fallback으로 대체하지 않는다.

`resolveSource(candidate)`는 등록된 국가·adapter/profile에 대해 원래 요청과 adapter를 반환한다. 요청 runId·mode·date·source-lock·hierarchy·입력 pin과 descriptor의 지원 조건을 C가 다시 검사한다. C가 실제 pin 파일을 읽어 `adapter.interpret`에 전달하고 원본 component·geometry·이름·부모를 재해석한다. `adapter.produce`는 호출하지 않는다. 해석 결과가 candidate의 source/name/parent 선언에서 만들어지지 않도록 decoder의 코드와 입력을 검토한다. 여러 날짜 중 하나를 임의 선택하거나 과거 replay의 base를 현재 것으로 다시 표시하지 않는다.

22-07은 A/B의 생성·최신 reader 구현과 독립적인 C 분기다. 작은 **실제 파일** fixture에 연결한 decoder/authoritative reader로 검증했다. 실제 KOR/PRK/CHN 입력의 합류, 공통 CLI·staging 공개·재시도·동시 실행은 22-08의 검증 범위다. 이 문서의 함수 예시는 현재 존재하는 API이며 `run.cjs`는 이 단계에서 구현하지 않는다.

## 독립 검사의 필수 항목

생성기의 `producer-checked`/pass·완료 marker·보고서 schema parse만으로 성공을 인정하지 않는다. 다음 13개 항목은 모두 실제 실행되어 `passed`여야 한다. failed/not-run/입력 예외는 전체 실패이며 skip/todo 상태를 만들지 않는다.

| 필수 항목 | 실제 재검증 |
| --- | --- |
| `pins` | snapshot/candidate/incremental, 두 pointer·canonical/metadata·원본·계층·생성/검증 코드의 SHA-256과 길이, 서로 다른 역할·대상국·증분 artifact 참조 |
| `base-current` | 시작과 종료의 authoritative snapshot 전체 일치, 그 사이 읽은 모든 파일 재검사 |
| `adapter-country-profile` | 국가·등록 descriptor·adapter/profile version·run·mode·date·lock/hierarchy·필수 코드/입력 |
| `identity` | 실제 geometry와 source/version/feature/artifact/component로 localId 재계산, ID 중복 거부 |
| `source-and-state` | 원본 재해석, 양의 면적 source component 전집합, source/부모/null 상태·이름 근거·source-exact 주장·evidence 파일 |
| `predecessor-intersections` | 모든 현재 target cell과 실제 polygon intersection, **양의 면적 전집합**과 선언 수치 |
| `seed-closure` | 실제 선행 셀 membership, 이전 부모와 transitive seed 전집합, 현재 target 누락 |
| `geometry` | 기존 JSTS OGC 유효성·P0 winding·hole 검증; 원본·현재 셀·envelope·후보를 검사 |
| `local-topology` | 기존 robust boundary noder로 모든 경계 segment/side와 adjacency 재계산, 누락/중복/잘못된 endpoint·길이 거부 |
| `area-accounting` | envelope/셀 합/union/gap/overlap/outside/source-free 면적 및 고유 ledger 재계산 |
| `non-target-preservation` | authoritative snapshot의 정확한 비대상국 commitment와 증분 자료 전집합 비교 |
| `fine-country-preservation` | 현재 fine 국가별 source-lock/hierarchy 전집합 유지와 실제 pin 검사 |
| `boundary-impact` | canonical bundle에서 target에 닿는 기존 edge **전집합**과 비대상국 이웃 ID 유도, 제출 자료 및 proposal pin 검사 |

원본 해석·base snapshot조차 신뢰할 수 없으면 보고서에 사용할 정직한 identity가 없으므로 예외를 반환할 수 있다. coordinator는 이 예외도 실패로 집계해야 한다. 그 뒤 실행할 수 없는 검사는 not-run이며 성공으로 승격하지 않는다.

수치 정책은 기존 `prompt14-canonical-p0-validity-jsts-v2`와 정확한 `scripts/prompt14-source-gate.mjs` pin이다. 절대/상대 면적 tolerance는 각각 `1e-9`이고 단위는 경위도 degrees²다. tolerance를 predecessor membership의 절단 문턱으로 사용하지 않는다. 선·점 접촉이나 공간적으로 떨어진 같은 나라 셀은 predecessor가 아니다. 양의 면적 계산이 수치적으로 실패하면 거부하며 임의 거리/최근접 seed로 대체하지 않는다.

현재 verifier는 직접 source 면적 교차와 canonical P0 정책을 지원한다. source-free 후보는 원본 없는 실제 면적과 null 부모·residual 이유·ledger가 필요하다. 별도 조정으로 source 면적 membership을 바꾸는 새 profile은 검토된 독립 validator/evidence 확장이 필요하며 producer의 예외 플래그로 우회하지 않는다. local edge는 기존 noder가 만든 정확한 segment 분해와 ownership을 비교하므로 임의 단순화 edge를 제출하지 않는다. 임시 global TerritoryId는 출력하지 않는다.

접경 자료 `oldTargetTouchingEdges`는 canonical bundle의 `edges`에서 target endpoint를 가진 항목을 **전체 객체 그대로** 저장한 JSON 배열이다. 순서는 무관하며 ID/geometry/ownership/부가 속성은 보존한다. 이 형태가 없는 canonical 구조는 명시적으로 거부한다. `proposals`는 별도 pin 파일이며 적용하지 않는다. proposal의 전역 지리 타당성·최종 공유 국경 적용은 23의 책임이다.

## 완료·21 인계 연결

`completion.json`은 22-02 schema의 단일 country/run 경로와 모든 artifact pin을 갖는다. 인계 함수는 완료 marker·모든 artifact/input/code를 실제로 읽고, 저장된 검증 보고서를 parse하고, **같은 verifier를 다시 실행**해 보고서 전체와 비교한다. 보고서의 base·country/run·출력 3역할·입력/코드 inventory가 완료 manifest와 정확히 일치해야 한다. 이전 결과가 passed여도 현재 코드/입력/pointer가 달라졌으면 재수락하지 않는다.

완료 artifact 목록에 다음 파일을 추가한다.

```text
data/derived/country-prep/<CountryId>/<runId>/candidate/workspace-handoff.json
```

이 파일은 기존 `country-workspace-handoff-v1`, `stage: source-preparation` 형식이다. 미래 localId를 현재 catalog 전집합 metadata helper에 제출하지 않는다. 기존 `unassigned`, `source-preparation`, `country-metadata-preparation`의 CLI·성공 의미·검증기는 변경하지 않는다. geometry 수락은 이 기존 envelope 위의 명시적인 하위 계약이다.

1. verifier를 실제 실행해 `verification.json`을 저장한다. 실패하면 완료 manifest를 만들지 않는다.
2. verifier가 반환한 inputPins/codePins의 경로 전집합을 21 `captureBaseline(root, paths)`에 전달한다. 공통 코드가 committed/clean이어야 한다. 생성 코드 commit과 검증 코드 commit을 실제 Git 기록으로 남긴다.
3. 캡처한 contracts/head/full catalogRef/metadataRef/dependencies로 `workspace-handoff.json`을 작성한다. source-lock/hierarchy와 출처·시점·라이선스·한계는 기존 source-preparation 필드를 유지한다.
4. `outputs`는 snapshot/candidate/incremental/verification pin을 모두 포함한다. `verification`에는 `check: country-geometry-candidate`, 실제 command·cwd·exitCode 0·codeCommit·동일 dependencies·검증 보고서 pin이 필요하다. 후보 출력 폴더는 ownership에 명시한다.
5. envelope 자체를 완료 artifact 목록에 pin한다. 자기 자신이나 completion을 envelope 출력에 넣어 순환 hash를 만들지 않는다. 접경 edge/proposal 등 생성 출력은 artifacts에, 원본·코드 pin은 inputPins/codePins에 둔다.
6. 마지막에 완료 manifest를 확정한다. staging의 원자적 공개와 충돌/부분 생성 처리 구현은 22-08 storage의 책임이다. 완료 marker가 없는 폴더는 인계로 수락하지 않는다.

인계 함수는 예상 country를 통합 측에서 받는다. 생성/검증 코드 pin의 모든 경로가 tracked이며 선언한 실제 실행 commit의 코드와 일치하는지도 Git의 checkout attribute 규칙으로 확인한다. 해당 envelope를 실제 21 `captureBaseline`과 `validateCountryHandoff`에 제출하고 `accepted-source-preparation`을 확인한다. 실제 dependency 목록, base ancestry, producer/validation commit, 다른 HEAD의 영향 검토, source evidence와 출력 소유권 규칙을 그대로 적용한다. 이후 geometry 수락을 `accepted-geometry-candidate` / `integration-pending`으로만 반환한다. 이 함수는 stdout/파일을 쓰거나 current를 전환하지 않는다.

다른 HEAD의 문서 변경은 기존 21의 pin 비교와 impactReview로 처리할 수 있다. 코드·원본·활성 기준이 바뀌면 최신 snapshot에 원본을 다시 연결하고 후보·증분·독립 보고서·인계 pin을 재생성한다. base ref 문자열만 바꿔 과거 후보를 재사용하지 않는다.

## 23에 전달할 자료와 거부 조건

전달물은 전체 base ref와 실제 pin, snapshot, replacement 후보와 source/공식 부모/predecessor/seed/localId, 증분 보존 commitment와 fine 국가 입력, 기존 target-touching edges·이웃 ID·별도 noding/shared-border proposals, 독립 검증 보고서, 완료 manifest·21 envelope다. 비대상국 원본은 pinned canonical bundle에서 ID로 보존하며 proposal을 적용해 덮어쓰지 않는다.

23은 shared-borders, global-topology, final-ids-and-ordinals, tiles, chn-display, whole-metadata, game-compatibility, active-switch를 모두 독립 확인한다. target 교체 경계의 기존 edge 제거와 공유 국경 재조립, 전역 adjacency/coverage/중복, 최종 ID 및 ordinal 연결, 전체 metadata와 게임/undo/redo 호환, 타일·표시·전환 전후 참조를 재검증한다. 그 뒤에만 packager용 `prompt19-joined-world-input-v1` 완성 입력을 만든다.

다른 국가·미등록 adapter, 누락/변조 pin, 잘못된 source/state/seed, 선·점 접촉 predecessor, 양의 교차 누락, 타국 수정·fine 국가 누락, 잘못된 경계 영향, 미실행/실패 검사, stale base, 부분 출력/위조 보고서는 거부한다. `runtimePublication: true`, 전역 ordinal 할당, 전역 완료 상태를 후보 manifest에 넣으면 schema 단계에서 거부한다. local topology의 성공을 전역 topology PASS로 재표시하지 않는다.

## 재현·현재 검증 범위

```powershell
node scripts/workspaces/run-verification.mjs --workspace-key prompt22-07 --run-id <unique-run> -- scripts/country-candidates/verify.test.ts scripts/country-candidates/contracts.test.ts src/lib/geography/country-metadata-input.test.ts
node --test scripts/workspaces/validate-country-handoff.node-test.cjs
node node_modules/typescript/bin/tsc --noEmit -p scripts/country-candidates/tsconfig.json --incremental false
node node_modules/eslint/bin/eslint.js scripts/country-candidates/verify.ts scripts/country-candidates/handoff.ts scripts/country-candidates/verify.test.ts
git diff --check
```

Vitest는 기존 `scripts/**/*.test.{mjs,ts}`와 application 프로젝트로 수집한다. Node 검사는 별도 실행하며 skip/todo를 통과로 세지 않는다. fixture는 `.tmp/prompt22-07/`에 작은 가상 국가·원본·authority와 별도 Git 저장소를 만든다. production 국가·사용자 게임·source-lock·활성 포인터는 변경하지 않는다. 실행 수·시간·pin과 한계는 [22-07 실행 기록](../../reports/maintenance/prompt22-verifier.json)에 남긴다.
