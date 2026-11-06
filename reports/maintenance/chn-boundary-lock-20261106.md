# 중국 단순화 경계·state 소속 확정 — 2026-11-06

기존에 승인한 단순화 경계를 복구하고 로컬 운영 앱에 반영했다. 중국의 현재
프로빈스 3,319개와 31개 state 소속은 그 단순화 경계의 구획과 일치한다.
이 보고서는 이전 `chn-state-integration-20261104.md`의 화면 검증 완료 판단을
정정한다. 이전 통합에서는 소속을 맞추면서 표시선을 원본 shared edge 좌표로
바꿨고, 기존 단순화 표현을 잃은 회귀를 검증 조건으로 잡지 못했다.

## 확정한 기준

- 단순화 표시선: `internal-line-delivery-56b7e7dee436df260de7/delivery.json`.
- 기존 표시 소속: `province-render-8b7fa995667410d4d2be/index.json`.
- 모든 현재 프로빈스의 단일 소속 원장:
  `state-integration-membership-4b59313ed03d26aa28f9/membership.json`.
- state 선택·조회·검색과 경계 분류는 같은 catalog의 실제 부모 ID를 사용한다.
  별도 ADM1 폴리곤에서 부모를 다시 추정하지 않는다.

이전 표시에서 소속이 있던 3,290개는 현재 state와 모두 일치한다. 이전에 표시
소속이 null이었던 29개 중 24개는 기존 내부 경계 연결을 따라 같은 state에
이어지고, 연결이 없는 섬 5개는 확정 원장의 개별 근거를 유지한다. 기존의
유효한 소속을 다른 state로 바꾼 경우는 없다. 단순화 경계의 state 구간
1,001개와 내부 구간 7,560개가 현재 소속으로 분류한 결과와 정확히 같다.

단순화는 표시 좌표에 적용한다. 실제 프로빈스 폴리곤, 그 합집합인 state
geometry, TerritoryId, 국가 외곽·해안, 수동 병합, 이전 부모와 seed 이력은
유지한다. 표시를 맞추려고 실제 영토 좌표를 이동하거나 섬을 삭제하지 않았다.

## 재발 방지

`scripts/chn-2020/package-state-delivery.mjs`의
`CHN_SIMPLIFIED_BOUNDARY_POLICY`가 기존 승인 자료의 경로·SHA-256·크기를
고정한다. 생성기는 원래 topology의 ID·ordinal·양측 incidence·좌표를 대조하고,
기존 표시 소속 및 모든 state/내부 경계 분류가 현재 부모와 같아야만 그
단순화 좌표를 재사용한다. 원본 좌표로 대체하는 fallback은 없다.

`verify-state-delivery.mjs`는 생성기와 별도로 승인 pin을 고정하고, 실제 전달
gzip bytes까지 대조한다. 모든 폴리곤·타일·소속·역사 보존 검사도 유지한다.
runtime은 정책이 빠졌거나 승인한 단순화선 hash와 다르면 거부한다.
`AGENTS.md`와 [공통 설명](../../docs/geography/chn-state-integration-v1.md)에도
같은 기준을 반영했다.

현재 정책은 승인 시점의 topology와 ordinal까지 확인한다. 이후 다른 국가의
추가 등으로 전역 topology가 달라지면, 안정된 CHN edge ID를 따라 단순화선과
소속을 함께 보존했음을 검증한 후 successor/rebase 정책을 명시적으로 발행해야
한다. 검증 실패를 원본 선 fallback이나 임의 부모 재추정으로 우회하지 않는다.

## 검증 결과

| 검사 | 결과 |
| --- | --- |
| 새 배포물의 모든 artifact pin | 6,040개 통과 |
| 이전 활성 자료 대비 게임 artifact | 6,032개 동일 |
| 전체 실제 프로빈스·edge | 8,004개 / 26,272개 보존 |
| 타일 decode 및 이전 형상 비교 | 5,461개 타일 통과 |
| 관련 Vitest | 6개 파일, 45개 통과 |
| 독립 gate Node 테스트 | 6개 통과, skip/todo 0 |
| ESLint / git diff --check | 통과 |
| 운영 빌드·TypeScript | 통과 |
| 브라우저 | 13개 위치·모드, page error·외부 요청 0 |
| 점령 → undo → redo | CHN 통제 수 3,319 → 3,320 → 3,319 → 3,320 |
| 별도 운영 모드 API/UI smoke | 통과, 외부 AI 호출 0 |
| 실제 실행 앱의 두 표시 asset | 승인 hash·크기와 일치 |

회귀 테스트는 state 충돌, 원래 topology 좌표 변경, 소속은 맞지만 전달 선을
원본으로 바꾼 경우를 거부한다. runtime 테스트는 정책 누락과 원본 표시 hash
대체를 거부한다. 수정 전의 c2ff 배포물도 새 독립 검증에서 정책 누락으로
실패하는 것을 확인했다.

| 표시선 | 복잡한 선의 정점 | 확정 단순화 정점 | 전달 bytes |
| --- | ---: | ---: | ---: |
| state | 84,671 | 31,281 | 529,518 |
| 내부 프로빈스 | 691,237 | 201,460 | 3,420,794 |

표시선 합계는 11,840,916 → 3,950,312 bytes로 줄었다. 브라우저 초기 측정은
첫 dev compile과 동시에 실행한 조건이므로 속도 개선 근거로 쓰지 않는다.
운영 빌드는 기존의 동적 파일 추적 관련 경고 8개를 유지하며 오류 없이 완료했다.
운영 smoke에서 화면 전환으로 취소된 labels 요청 1건은 page error가 아니다.

기존 raw 화면과 같은 위치·배율의 [복구 화면](../chn-state-integration-20261104/browser-after-simplified-lock-20261106/game-central-debug.png)을
[수정 전 화면](../chn-state-integration-20261104/browser-after-retry4/game-central-debug.png)과 직접 비교했다.
중국 전체·내륙·해안·톈진 병합·Zayü·섬을 확인했다. 첫 수정 전 캡처 시도는
개발 전용 debug bridge가 없는 production 서버에서 대기 시간 초과로 실패했고,
성공으로 집계하지 않았다. 해당 진단은 `.tmp/chn-boundary-lock-20261106/diagnostics/`에
보존하고, 비교에는 기존의 동일 위치 raw 화면을 사용했다.

근거:
[활성화 검증](../chn-boundary-lock-20261106/activation-b7ea2c223dd855655b9f.json),
[독립 배포 검증](../chn-state-integration-20261104/delivery-aa3bc074311235df7e0c.json),
[브라우저·게임](../chn-state-integration-20261104/browser-after-simplified-lock-20261106/verification.json),
[운영 smoke](../chn-boundary-lock-20261106/production-smoke/evidence.json),
[최종 실행 앱](../chn-boundary-lock-20261106/final-app-check.json).

## 활성 자료와 재현

현재 catalog는 `catalog-v3-prompt19-CHN-states-f880a856188d217c91e5`이고,
metadataRef는 `9b7496528ea012271b0623f315717b92b9b6f20ba571c53dab943ef0b7324db0`이다.
원장은 `4b59313ed03d26aa28f9509372ed5eb41a9bf07c9c2e1b7ef2fe87b26d8e7ded`,
승인 표시 delivery는 `56b7e7dee436df260de72144c5357f62192ea6e485238e1774761e53847097a1`이다.

실행 앱은 http://127.0.0.1:3002 이며, 일반 production provider를 사용한다.
새 게임에서 이 catalog를 사용한다. 이전 catalog 게임의 내용을 재작성하거나
자동 이관하지 않는다. QA 서버 게임 1개는 종료 전에 ignored 경로의 체크포인트로
보존했다. 활성화 이전 두 포인터 bytes도 이 보고서 폴더의 snapshot에 보존했다.

```powershell
node scripts/chn-2020/verify-state-delivery.mjs --pointer data/derived/prompt19/mixed-world-v2-f880a856188d217c91e5.pointer.json
node scripts/geography/build-current-metadata.cjs --verify data/derived/geography/9b7496528ea012271b0623f315717b92b9b6f20ba571c53dab943ef0b7324db0/manifest.json
node node_modules/vitest/vitest.mjs run src/lib/map/integrated-state-delivery.test.ts src/lib/map/operational-delivery.test.ts src/lib/map/province-presentation.test.ts src/lib/geography/chn-state-integration.test.ts scripts/chn-2020/simplified-state-delivery.test.ts scripts/chn-2020/state-delivery-candidate.test.ts --reporter=dot
node --test scripts/chn-2020/state-integration-gate.node-test.mjs
```

생성·검증 코드 commit은 `4051dba`, guarded publication은 `2083710`, 검증된
catalog·metadata·포인터 발행은 `d350f47`이다. 생성 당시 packager 코드는
그 commit의 파일 및 candidate provenance의 codeInputs로 고정된다.
같은 작업 공간에서 진행 중인 일본 관련 파일·packager 수정은 이 변경에 포함하지
않았으며 되돌리지 않았다. 과거의 원본·proof·완료 보고서도 덮어쓰지 않았다.
