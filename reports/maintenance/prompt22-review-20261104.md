# Prompt 22 전체 검증

사용자가 검증 대상을 23에서 **22**로 정정한 요청에 따른 검증이다. Prompt 22는 대상국 미지정 상태에서 요구한 공통 후보 준비·증분 교체·독립 검증·인계 범위까지 완료했다. 독립 검증의 정책 누락 1건을 수정하고 관련 검사를 다시 실행했다. 미해결인 22 범위의 발견 사항은 없다. 실제 신규 국가의 통합·활성 전환은 후속 범위다.

검토 시작 commit은 `abb996034492c2b8a7c5aaf633dbb9342a92919c`, 수정한 실행 코드 commit은 `d87a891e0a2b89aacbb230c3eacd636f24f6c790`이다. 수정 후 전체 검사는 해당 commit과 같은 코드 bytes에서 실행했다. main과 기본 준비 작업트리에 공통 수정 commit을 정상 fast-forward로 반영했다. 이 보고서를 포함하는 commit은 최종 응답으로 연결한다. 이 검증 작업에서 원격 push는 실행하지 않았다.

상세 명령·시간·종료 코드·pin·관측 결과는 [기계 판독 검증 기록](prompt22-review-20261104.json)에 보존했다. 원래 [완료 기록](prompt22-completion.md)과 [실행 프롬프트](../../prompts/PROMPT_22_COUNTRY_ADAPTERS_AND_INCREMENTAL_CANDIDATES.txt)는 보존했다. 이번 기록이 아래 수정 코드와 새 검사 결과를 추가한다.

## 발견 및 수정

**P2 — 원본이 덮지 않는 잔여 영역의 허용 정책을 독립 verifier가 검사하지 않았다.** 생성기는 고정된 `allowSourceFreeResiduals: false`를 지켰으나, verifier는 source·면적 회계·geometry가 맞는지만 검사했다. 금지 정책이 고정된 후보에 source-free 면적 1을 남겨도 13개 필수 검사가 모두 통과하는 재현을 확보했다. 독립 검증을 거치는 외부 후보의 수락 경계가 생성기의 정책보다 약했다.

[공통 계약](../../scripts/country-candidates/contracts.ts)의 profile에 정책 artifact pin을 연결하고 [source adapter](../../scripts/country-candidates/adapters/source.ts)가 이를 선언하도록 수정했다. [registry](../../scripts/country-candidates/registry.ts)는 선언한 정책이 입력 pin에도 포함되는지 확인한다. [verifier](../../scripts/country-candidates/verify.ts)는 고정된 정책 파일을 직접 읽어 schema·국가·허용 여부를 검사한다. 정책 선언을 쓰지 않는 기존 profile의 호환은 유지한다. 정책의 유무와 내용은 trusted binding이 선언하는 profile과 코드 pin으로 고정된다.

동일 재현은 수정 후 `source-and-state`에서 `SOURCE_FREE_NOT_AUTHORIZED`로 거부된다. 나머지 12개 검사는 통과해 거부 원인을 분리했다. 허용 정책은 같은 종류의 유효 잔여 영역을 수락한다. 정책 누락 선언 거부 및 허용/금지 독립 검증 회귀 검사 3개를 추가했고, 기존 producer 검사에도 정책 pin 연결을 확인했다. 계약 문서와 이미 존재하는 CLI를 미구현으로 서술하던 producer 문서도 맞췄다.

## 검증 결과

| 검사 | 결과와 범위 |
| --- | --- |
| 수정 후 전체 관련 Vitest | **203/203**, 12개 파일, 실패·pending·todo 0. 모든 필수 assertion이 실행됐다. |
| 별도 Node test runner | **37/37**, 실패·skip·todo·cancelled 0. 기존 KOR/PRK 함수·CLI·파일 검사, CHN 입력/proof gate, 기존 인계 호환 포함. |
| 타입·정적 검사 | 후보 도구 전용 TypeScript, 프로젝트 TypeScript, 후보 도구 전체 ESLint 모두 exit 0. |
| 현재 실제 metadata | `validated-metadata-only`, exit 0. 두 활성 pointer 보존. |
| 실제 세 나라 CLI | KOR·PRK·CHN의 기본 registry `interpret` 각각 exit 0. 실제 활성 snapshot과 source-lock·원본·계층을 읽었다. |
| 합성 CLI E2E | 실제 CLI의 생성 → 증분 입력 → 13개 독립 검사 → 인계 → 완료 marker를 새 실행에서 확인. MultiPolygon·다중 predecessor·null 부모·source-free·비대상 fine 보존 포함. |
| 실제 동시 실행 | 같은 합성 국가의 서로 다른 runId 두 개가 **4,811ms** 겹쳐 실행돼 각각 완료. OS temp·cache·출력 분리와 상대 출력 보존 검사 통과. |
| 음성·복구 검사 | 같은 runId 충돌, 미완성 출력, 변조, stale 기준, 생성 중 기준 변경, 최신 snapshot 재연결 후 새 run 완료를 검사. |
| pin 보존 | main·기본 준비 작업트리 각각 기존 입력 **308/308**, 현재 실행 코드 **68/68**, 보호 파일 **55/55**, 기존 보고서 **28/28** 일치. |

수정 전 전체 200개 검사도 통과했지만 정책 누락은 그 범위 밖에서 발견했다. 최종 판정은 수정 후 203개 결과를 사용한다. 기존 완료 기록의 193개를 이번 전체 실행 수로 옮겨 쓰지 않았다. 추가로 포함한 실제 활성 baseline·registry 검사와 새 회귀 검사 때문에 수가 달라졌다.

이번 전체 실행이 만든 완료 fixture 7개의 각 artifact 6개를 다시 대조했다. 정상 완료 6개는 모두 일치했다. `same`은 완료 후 candidate 파일을 일부러 바꾸는 음성 검사이므로 1개 불일치가 예상 결과이며, 이후 재사용 시 거부됐다. `old`는 생성 시 유효했고 기준 변경 후 검증 명령이 exit 5로 거부했다. 저장된 과거 `passed`를 최신 기준의 수락으로 해석하지 않는다. 모두 `integration-pending`이며 전역 통합 PASS는 아니다.

원시 실행 기록은 `.tmp/prompt21/prompt22-review/` 및 `.tmp/prompt22/review-20261104/`에 남겼다. 이 로컬 파일들의 SHA-256·크기와 주요 결과는 검증 JSON에 기록했다. `.tmp` 원시 파일은 Git에 포함되지 않으며, 원격 checkout에 파일 자체가 따라간다고 보장하지 않는다.

## 실제 입력과 보존 상태

| 국가 | 원본 feature | component | 현재 셀 | 부모 확인 feature / 미확정 feature |
| --- | ---: | ---: | ---: | ---: |
| KOR | 228 | 389 | 322 | 228 / 0 |
| PRK | 179 | 230 | 194 | 179 / 0 |
| CHN | 2,864 | 3,508 | 3,319 | 1,663 / 1,201 |

CHN에서 공식 부모를 확인하지 못한 원본 1,201개는 미확정으로 유지한다. 원본 feature·component·현재 셀은 서로 다른 집계다. 이름으로 부모나 identity를 새로 추측하지 않는다. 기본 세 나라 adapter의 실제 지원은 **interpret-only**다. 이번 CLI 실행은 전국 geometry 생성이나 신규 국가 후보의 존재를 증명하는 실행이 아니다. 공통 source 생성·인계 경로는 trusted source binding을 쓰는 합성 자료로 검증했다.

현재 catalogVersion은 `catalog-v3-prompt19-incremental-CHN-eade6105593ceeb7beee`다. operational pointer SHA-256은 `8021847cf57984fe05a73ec0dd6842462127bb2e9a400af50dc2b8c1ff8d2609`, geography pointer는 `c626f8dd1fab13bd23381b9e535509d724085c1141ac535c8281c1fd9af4cae8`로 유지됐다. canonical bundle·metadata와 역사적 source-lock/proof도 보호 pin과 일치한다.

수정 후 실제 세 나라 CLI의 공통 base contentRoot는 `c751c07956bfbc1f679e1470f008f45c3c8afa7fa91c4952f2b78da7cf441c74`다. 생성 코드 pin이 바뀌었으므로 이전 완료 보고서의 base seal과 달라지는 것이 맞다. 과거 proof의 기대 hash를 수정하지 않았다. 이전 코드에서 만든 후보는 최신 snapshot과 코드로 새 run을 준비하고 독립 검증해야 한다.

세 나라의 실제 전선 선택 → 한 셀 점령 → undo/redo는 기존 21의 3/3/3 실행 근거를 재사용했다. 이번 검토에서 소비 pin **5,828/5,828**의 일치를 확인했다. 이후 수정은 후보 준비 코드에 한정돼 해당 runtime·session·전선 입력이 변하지 않았다. 사용자 게임과 checkpoint는 읽거나 쓰지 않았다. build·API 서버·브라우저는 이번 오프라인 도구 변경의 검증에 포함하지 않았다.

## 23으로 넘길 경계

22-01 조사, 22-02 계약, 22-03 registry, 22-04 producer, 22-05 최신 baseline, 22-06 증분 보존, 22-07 독립 검증·인계, 22-08 CLI 실증, 22-09 완료 기록을 확인했다. 이번 정책 수정까지 반영한 22는 정해진 범위에서 완료다.

23은 [통합 인계 계약](../../docs/development/country-candidate-integration-handoff-v1.md)의 최신 기준 재검증을 출발점으로 삼는다. 공유 국경·전역 topology·최종 ID/ordinal·타일·CHN 표시·전체 metadata·게임 호환·활성 전환의 8개 후속 검사는 실제 통합 결과로 수행해야 한다. 22의 로컬 후보 성공을 이 검사들의 성공으로 승격하지 않는다. 실제 신규 국가 자료 채택·binding과 정상 플레이까지의 실증도 후속 작업으로 남는다.
