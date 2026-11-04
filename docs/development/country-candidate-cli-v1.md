# 공통 국가 후보 CLI v1

22-08은 [producer](country-candidate-producer-v1.md), [최신 기준선 reader](country-candidate-baseline-v1.md), [증분 조립기](country-candidate-incremental-v1.md), [독립 검증·인계](country-candidate-integration-handoff-v1.md)를 같은 실행 경로로 연결한다. 실행 근거는 [22-08 보고서](../../reports/maintenance/prompt22-cli.json)에 기록한다. 실제 국가를 새로 채택하거나 활성 포인터·게임을 변경하지 않는다.

## 실행

저장소 루트에서 설치된 Node와 lockfile에 맞는 의존성을 사용한다.

```powershell
node scripts/country-candidates/run.cjs interpret --country KOR --run-id kor-source-check-01
node scripts/country-candidates/run.cjs interpret --country PRK --run-id prk-source-check-01
node scripts/country-candidates/run.cjs interpret --country CHN --run-id chn-source-check-01
```

기본 registry는 현재 채택된 metadata adapter를 명시적으로 등록한다. 세 나라 모두 **interpret 전용**이다. 실제 최신 snapshot과 raw component·이름·검증된 State 또는 null을 읽고 비대상국·fine 국가 보존 commitment를 기록한다. `generate`를 요청하면 미지원 모드로 거부한다. 해석 성공은 후보 생성·완료·geometry 인계 성공이 아니며 완료 marker를 만들지 않는다. 전국 재생성이나 과거 산출물 replay는 지원한다고 광고하지 않는다.

새 source profile에는 저장소의 `scripts/country-candidates/adapters/<binding>.ts`에 명시적으로 등록한 trusted binding이 필요하다. 요청 JSON이 실행 코드를 선택하지 않는다.

```powershell
node scripts/country-candidates/run.cjs generate --country AAA --run-id source-run-01 --binding scripts/country-candidates/adapters/my-source.ts
node scripts/country-candidates/run.cjs verify --country AAA --run-id source-run-01 --binding scripts/country-candidates/adapters/my-source.ts
```

`AAA`와 `my-source.ts`는 인터페이스 예시이며 기본 등록 자료가 아니다. `createBinding(options)`은 `CandidateCliBinding`의 실제 adapter 목록, country/run/mode가 일치하는 request, 원본 출처·시점·권리 정보와 선택적인 재확인 함수를 반환한다. 함수는 선택한 원본·계층·정책과 interpreter 코드의 pin을 선언해야 한다. CLI는 실행 코드의 상대 import closure, lockfile, adapter codePins를 실제 workspace에서 확인하고 baseline seal에 포함한다. 임의 코드 pin을 제출해 registry 선택이나 독립 검증을 우회할 수 없다. 생성·인계를 수행하는 코드는 해당 작업트리에 커밋되어 있어야 한다.

`--workspace-root <절대 경로>`는 코드 bytes가 같은 다른 준비 작업트리 또는 명시적인 작은 연습 기준을 읽을 때 쓴다. 기본값은 현재 작업 디렉터리다. 실제 실행은 CLI 코드의 저장소에서 하며 모든 읽기·쓰기 대상은 지정 workspace에 대해 물리 경로와 pin을 검사한다. 테스트용 adapter는 `test-only/cli-binding.ts`에만 있고 기본 registry에는 등록하지 않는다. [CLI 검사](../../scripts/country-candidates/cli.test.ts)는 작은 production-shaped 원본·catalog·metadata·Git 기준을 만든 다음 이 CLI를 별도 Node 프로세스로 실행한다.

## 실행·저장 경계

부모 프로세스는 country/run/process별 디렉터리를 확인하고 새 Node worker에 TEMP·TMP·TMPDIR·Node compile cache를 전달한다. worker는 실제 `os.tmpdir()`와 cache 경로를 관측한다.

```text
.tmp/country-prep/<CountryId>/<runId>/<processKey>/
  staging/                 # 독립 검증 전 산출물
  os-temp/ cache/ logs/    # 해당 프로세스만 소유
data/derived/country-prep/<CountryId>/<runId>/candidate/
  snapshot.json
  candidate.json
  old-target-edges.json
  incremental.json
  verification.json
  workspace-handoff.json
  completion.json          # 모든 검사 후 마지막에 생기는 marker
```

해석만 한 실행은 `logs/interpretation.json`을 남기며 위 완료 산출물을 만들지 않는다. 로그에는 실행 종료 코드와 실제 경로 관측도 남긴다. 기존 조상 디렉터리의 junction/symlink를 따라 출력하지 않으며 다른 국가·run 또는 입력 경로에 쓸 수 없다.

생성 순서는 다음과 같다.

1. registry 선택, 실제 최신 snapshot, 명시적 source bytes 검증, producer 호출.
2. staging에 snapshot·candidate·기존 접촉 edge·증분 입력을 저장하고 **실제 파일**로 독립 검증.
3. 검증된 파일의 참조를 최종 run 경로로 연결하고 디렉터리를 이동한다. 최종 파일을 다시 독립 검증한다.
4. 21의 capture/check를 사용하는 workspace envelope와 22의 geometry 인계를 검사한다. 이 시점에는 완료 marker가 없다.
5. 현재 pointer·모든 소비 입력·코드와 완료 artifact pin을 재확인하고, 동기화한 manifest bytes를 **기존 파일을 대체하지 않는 원자적 hard link**로 `completion.json`에 확정한다.

완료 manifest는 자기 자신을 hash하지 않는다. 생성기 PASS나 제출된 manifest만으로 완료·인계를 인정하지 않는다. stored verification과 재실행한 독립 report가 같아야 하며 실제 실행 코드 commit도 검사한다. 최종 ID·ordinal·공유 국경·전역 topology·타일·metadata·활성 전환은 `integration-pending`으로 남는다.

## 재시도·동시 실행·stale

같은 country/run에는 불변 lease를 하나만 부여한다. 동일 run의 동시 실행은 충돌로 거부한다. 다른 runId는 서로 다른 staging·OS temp·cache·로그·출력을 사용한다. 성공한 run의 재시도와 `verify`는 전체 완료 artifact, 입력·코드, 현재 base와 독립 인계를 다시 확인한 경우에만 기존 bytes를 재사용한다.

부분 출력, 기존 lease, 완료 marker 없는 최종 디렉터리, 입력·출력 변조는 자동 삭제·덮어쓰기하지 않는다. 실패 자료를 보존하고 새 runId를 사용한다. 생성 중 pointer/입력/코드가 바뀌면 완료를 중단한다. 완료 후 기준이 바뀐 후보는 `STALE_BASELINE`으로 거부하며, 원본 bytes가 같더라도 새 snapshot에서 후보·증분 입력·검증·인계를 다시 만든다. 과거 base 문자열만 바꿔 재사용하지 않는다. 21의 capture/check가 소비하는 공통 코드·입력은 커밋된 상태여야 한다. HEAD 변경에 따른 영향 검토가 필요한 과거 인계도 자동 수정하지 않으며, 현재 CLI에서는 새 runId로 다시 인계한다.

주요 종료 코드는 요청·등록·지원 모드 `2`, 입력·pin·경로 `3`, 독립 검증 `4`, stale `5`, 출력 충돌·부분 생성 `6`이다. 실패·미실행·skip·todo는 성공으로 집계하지 않는다.

## 검증 범위

작은 새 source의 coarse→fine·fine→fine, 다중 predecessor와 전체 seed, null 부모, source-free residual, MultiPolygon component를 공통 CLI의 생성부터 geometry 인계까지 검증한다. 한 쌍의 다른 runId 동시 실행에서 실제 OS temp/cache, 두 포인터와 base, 각 완료 artifact를 대조한다. 무관한 predecessor·면적 회계 변조·생성 중 변경·부분 출력·충돌·이전 후보·최신 기준 재연결을 음성/양성 사례로 검사한다.

기존 KOR/PRK 함수·positional CLI·파일 검사와 CHN proof gate를 별도 Node test runner로 확인한다. 현재 metadata 검증과 지리 계약 검사, 변경 관련 타입·lint·diff를 실행한다. 소비 코드·입력이 같은 세 나라 전선·undo/redo·session 근거는 21의 byte inventory를 재대조한 뒤 연결한다. 실제 국가 전국 재생성·전역 조립·브라우저 부팅·활성 전환은 이번 실증에 포함하지 않는다.
