# 중국 state·province 통합 결과 — 2026-11-04

중국 state·province 통합 완료. 현재 중국 게임 province 3,319개 모두에 정확히 하나의 기존 stateId가 있고, state geometry와 표시선은 실제 게임 province partition에서 생성된다. 새 불변 카탈로그와 공통 metadata를 활성화했다. 프롬프트 23을 새 기준선에서 시작할 수 있다. 공식 행정 사실의 인증과 게임상 배정은 구분한다.

일반 앱은 **http://127.0.0.1:3002**에서 production 모드로 실행 중이다. 검증용 scripted provider 서버와 분리했다. 새 게임으로 시작한다. 이전 catalog를 참조하는 게임은 자동 이관하지 않으며 기존 참조와 checkpoint를 보존하고 버전 불일치를 명시적으로 거부한다.

## 실제 입력과 미확정 원인

작업 전 활성 포인터는 `catalog-v3-prompt19-incremental-CHN-eade6105593ceeb7beee`였다. 실제 index → provenance → `data/derived/manual-cell-merges/candidate-1765f115ec4568a24c7c/joined-world-input.json`을 추적했다. 과거 보고서의 수치를 실행 상수로 사용하지 않았다.

고정 ADM3 원본에는 공식 행정코드·OSM relation ID·부모 코드가 없다. 별도 역사 ADM1이 원본 전체를 정확히 포함해야만 부모를 허용한 기존 정책 때문에, 경계의 미세한 수치 차이·원본 시점 차이·서로 다른 해안/국가 외곽·분리 component까지 미확정으로 남았다. 중심점이나 최대 중첩을 공식 사실로 승격해 해결하지 않았다.

| 집계 단위 | 실제 값 |
| --- | ---: |
| 원본 ADM3 feature | 2,864 |
| 원본 polygon component | 3,508 |
| 역사 계층의 확인된 원본 feature | 1,663 — 완전 포함 1,660 + 기존 개별 수치 예외 3 |
| 역사 계층의 미확정 원본 feature | 1,201 |
| 현재 CHN 게임 province | 3,319 |
| 현재 raw source를 가진 게임 province | 3,312 |
| source-free 게임 province | 7 |
| 현재 source-region identity | 2,850 |
| 실제 채택 state | 31 — 기존 부모와 채택 hierarchy에서 유도 |
| 현재 부모 누락·중복·타국 부모·없는 부모 | 각각 0 |

1,201개는 [단일 연결 ledger](../../data/derived/chn-2020/state-integration-membership-4b59313ed03d26aa28f9/membership.json)의 `sourceFeatures`에 각각 기록했다. 1,187개는 현재 게임 province와 연결되고, 14개는 원래부터 고정 CHN 게임 envelope 밖이었다. 후자의 원래 `inEnvelopeAreaKm2: 0` sourceTrace도 재검증했다. 원본의 홍콩·마카오 표기를 이유로 국가 분류를 변경하거나 polygon을 추가하지 않았다.

## 근거와 결정의 구분

[출처 검토](../../data/source-locks/chn-2020/state-integration-review.json)는 OSM/geoBoundaries의 기존 ODbL 원본과 Natural Earth의 기존 public-domain snapshot을 유지한다. raw 좌표나 역사 hierarchy·proof는 수정하지 않았다. ADM3의 2017 표기와 2021 처리 이력, 역사 ADM1의 2017 시점/2020 배포, 정확한 2020-01-01 행정 사실을 인증할 수 없다는 한계를 보존했다. [NBS 설명](https://www.stats.gov.cn/hd/lyzx/zxgk/202104/t20210401_1815920.html)의 2020 코드는 6월 30일 기준이며, 원본 ID와의 검증된 코드 crosswalk가 없는 상태에서 소급 인증에 사용하지 않았다.

| 현재 province의 parentStatus | 수 | 의미 |
| --- | ---: | --- |
| `verified` | 1,945 | 기존에 admission된 source-vintage 근거와 부모를 유지 |
| `game-assigned` | 1,374 | 근거가 있는 게임 배정. 공식 행정 사실 인증으로 표시하지 않음 |

새 게임 배정의 방법별 수는 두 자료의 위치·source lineage 대조 1,356개, 명시적 공식 identity/위치 예외 8개, 기존 공식 표시 보정 근거와 두 자료의 대조 2개, source-free 위치 검토 7개, 수동 병합 충돌 해소 1개다. 공식 자료가 identity를 뒷받침해도 새 연결을 무조건 `verified`로 올리지 않았다.

Aksai는 Gansu 정부의 Jiuquan 소속 자료와 역사 ADM1/원본 위치를 통해 coarse Natural Earth의 Qinghai 후보를 배제했다. Lunan은 2019 정부 통계표의 Hebei/Tangshan 소속과 원본 위치를 통해 coarse Tianjin 후보를 배제했다. Zayü·Junshan의 기존 공식 보정 근거도 유지했다. 이미 CHN으로 분류된 Paracel 도서와 source-free 도서는 Hainan/Guangxi에 게임상 배정하되 정치적 귀속을 새로 판정하지 않았다.

Binhai 원본 `62558664B17454932046206`은 원래의 Tianjin province들과, 이전 사용자가 Huanghua로 병합한 Hebei province에 연결된다. 이를 조용히 한쪽 공식 소속으로 덮지 않았다. 병합 recipient `territory:catalog:931baa0a…`의 두 raw source/component 링크, 기존 수동 보정, donor/recipient ID와 명시적 게임 배정 사유를 기록했다. mainland Binhai는 Tianjin, 병합된 게임 객체는 Hebei로 유지된다. 기존 source identity·seed·previous parent·역사 proof는 그대로다.

## 단일 기준과 실제 소비

`Province.stateId`는 기존 `TerritoryId`와 기존 administrative parentKey를 사용한다. 중복 ID 체계를 만들지 않았다. 공통 계약에 `game-assigned`를 추가해 이름 검색·inspect·source-region summary에서도 품질 구분을 유지한다. residual은 source-free 정밀도를 유지하면서 근거가 있는 게임 부모를 가질 수 있고, source-free를 verified로 표시할 수 없다.

오프라인 기준은 `chn-state-membership-v1` ledger다. 패키저가 이를 현재 catalog administrative membership으로 반영하고 공통 metadata builder가 같은 연결을 소비한다. 새 CHN 화면 경계는 catalog membership과 최종 shared edge를 읽는다. 기존 표시표는 보존되지만 새 카탈로그의 부모를 별도로 추정하지 않는다. 역사 catalog는 기존 표시 경로를 유지한다.

주요 코드와 산출 경로는 다음과 같다.

- [공통 계약](../../docs/geography/state-province-contract-v1.md), [CHN 계약·재현 경로](../../docs/geography/chn-state-integration-v1.md)
- `scripts/chn-2020/prepare-state-integration.py`, `verify-state-integration.py`, `verify-state-outlines.py`
- `scripts/chn-2020/state-integration-gate.mjs`, `package-state-delivery.mjs`, 기존 `prepare-prompt19-mixed-world.mjs`
- `scripts/geography/current-input.ts`, `country-adapters.ts`, `metadata-builder.ts`, `verify-metadata.ts`
- `src/lib/map/integrated-state-delivery.server.ts`, `chn-province-presentation.server.ts`, `chn-boundary-display-lod.server.ts`
- `src/lib/geography/state-province-*`, 기존 operational State/region 선택 경로

State geometry는 `detail/states/CHN.geojson.gz`로 전달하며 각 feature에 내부 label point를 기록했다. 실제 state 표시선은 final shared edge에서 분류한 1,001개 선이다. 별도 ADM1 polygon을 화면 위에 다시 덧그리지 않는다.

## 독립 검증과 보존

[독립 geometry 검증](../chn-state-integration-20261104/verification-6e02992c29d0d940c5d7.json)은 생성기를 import하지 않는다. 모든 province geometry를 정확한 JSON 값으로 비교하고, 실제 province로 state 합집합을 다시 계산했다. 각 state 및 전체 CHN union의 symmetric difference 면적은 0이고 topological equality도 성립했다. province/state 사이 양의 면적 겹침은 0이다. hole·섬·분리 component는 원래 province geometry가 정확히 같다는 검사와 union 동일성으로 보존된다.

[경계선 검증](../chn-state-integration-20261104/outlines-1dd4f1e8d2c4476279be.json)은 1,001개 선의 양쪽 2,002면을 실제 state union boundary와 대조했다. 경계를 벗어난 양의 길이는 0이다. 면적은 CRS84의 degree², 선 길이 predicate는 degree 단위의 GEOS 연산이며, 기존 IEEE-754 좌표를 반올림하지 않았다. 임의 epsilon·buffer·snap으로 불일치를 숨기지 않았다. 게임 거리·면적 상한은 기존 km/km² 정책을 유지했다.

[전달 검증](../chn-state-integration-20261104/delivery-baf8a721317b3f0b6b43.json)은 6,040개 artifact pin과 5,461개 타일을 검사하고 199,892개 타일 edge instance를 디코딩했다. 전 세계 타일의 fill과 edge 좌표는 이전 전달물과 같다. CHN 내부 선의 행정 분류만 새 membership과 대조해 검증했다. 모든 국가의 exact country geometry gzip bytes도 이전과 동일하다.

| 보존 항목 | 결과 |
| --- | --- |
| 전체 8,004 province ID와 ordinal | 동일 |
| CHN 3,319 province geometry | 동일 |
| 비대상 246개국, 4,685 province geometry·부모·fine 상태 | 동일 |
| edge ID·좌표·incidence·adjacency | 동일 |
| previous-parent root·seed lineage·역사적 proof | 동일 |
| 기존 수동 병합·Zayü/Junshan 표시 보정 | 유지 |
| 부모가 없던 CHN residual 기술 부모 | 모든 province 배정 후 빈 부모만 제거 |
| 변경된 CHN 내부 edge 분류 | 8,561 — 좌표/identity 변경 없음 |

## 검사 실행 결과

[테스트 집계](../chn-state-integration-20261104/test-summary.json)는 testcase ID로 합류한 최종 결과다. skip·todo·미실행은 성공으로 세지 않았다. 첫 실행에서 공통 파일/포인터가 미커밋 상태여서 CLI 8개가 실행되지 않은 기록은 남겼고, 정상 커밋 뒤 8개를 실제 재실행해 모두 통과했다.

| 검사 | 최종 실행 결과 |
| --- | --- |
| geography·metadata·map·기존 게임 버전/checkpoint 회귀 | 177/177 |
| country-candidates 전체 및 clean CLI 재실행 | 155/155 |
| 실제 후보 map bootstrap | 1/1 |
| 위 Vitest 합집합 | **333/333**, 실패·미실행·todo 0 |
| 별도 Node gate 검사 | **18/18**, 실패·skip·todo 0 |
| 실제 catalog 플레이 성능 probe | before/candidate 각각 pass; CHN↔PRK, KOR↔PRK 진입 및 실제 2턴·undo/redo 검사 |
| 전체 TypeScript·변경 코드 ESLint·diff whitespace | exit 0 |
| production build | exit 0; 기존 동적 파일 tracing 관련 경고 8개 보존 |
| production API·별도 실제 브라우저 부팅 | pass, 외부 AI 0회 |
| 실제 CHN 브라우저 경계·점령·undo/redo | pass, 외부 AI 0회 |

[코드 검사 기록](../chn-state-integration-20261104/code-checks.json), [production API/UI](../chn-state-integration-20261104/production-smoke/evidence.json), [CHN 화면·게임 검사](../chn-state-integration-20261104/browser-after-retry4/verification.json)를 함께 남겼다. production smoke에서 화면 전환 중 labels 요청 취소 1건이 기록됐으며, page error는 없고 지도 부팅은 완료됐다.

실제 명령은 다음과 같다. `<…>`는 이번 실행 artifact 경로의 축약이며 실제 pin은 아래 표와 각 JSON에 있다.

```powershell
& ..\.map-tools/python312/python.exe scripts/chn-2020/audit-state-integration.py
& ..\.map-tools/python312/python.exe scripts/chn-2020/prepare-state-integration.py --preflight reports/chn-state-integration-20261104/preflight-638b680179362db87448.json
& ..\.map-tools/python312/python.exe scripts/chn-2020/verify-state-integration.py --candidate data/derived/chn-2020/state-integration-candidate-1bb6250ae14c007c8491/joined-world-input.json
node --max-old-space-size=8192 scripts/prepare-prompt19-mixed-world.mjs --input <위 candidate> --state-integration-verification reports/chn-state-integration-20261104/verification-6e02992c29d0d940c5d7.json --no-activate
node scripts/chn-2020/verify-state-delivery.mjs --pointer data/derived/prompt19/mixed-world-v2-c2ff4bccd087d9ecf865.pointer.json
& ..\.map-tools/python312/python.exe scripts/chn-2020/verify-state-outlines.py --pointer data/derived/prompt19/mixed-world-v2-c2ff4bccd087d9ecf865.pointer.json
node scripts/geography/build-current-metadata.cjs --verify data/derived/geography/87e35e086361762837a68e2e0df1629a1e11085a72406a0c4064eede978839f2/manifest.json
node scripts/chn-2020/verify-state-browser.mjs after http://127.0.0.1:3004 retry4
```

타입·린트·Node 명령의 전체 인자와 exit code는 `code-checks.json`에 있다. 실제 catalog probe는 `CHN_VERIFY_STRICT=1`, PRK→CHN은 `CHN_VERIFY_PRK_DIRECTION=north`로 전후 동일하게 실행했다. 방향 미지정의 기존 baseline은 후속 접촉 검사가 실패했으므로 통과로 세지 않았다. 상한이나 점령 결과를 수정하지 않았다. 기존에 유효한 북쪽 접촉을 실제 자료에서 선택한 검사다.

## 활성 참조·commit·제한

| artifact | SHA-256 |
| --- | --- |
| 새 catalog index | `b604ab8c112534eab952f42877e8882d270f72f9a124d8905e7b0db984316730` |
| candidate bundle | `1bb6250ae14c007c84915d2bae7e579f7cc304445c19f6bc6a1ca0ca0af1d86a` |
| 단일 membership ledger | `4b59313ed03d26aa28f9509372ed5eb41a9bf07c9c2e1b7ef2fe87b26d8e7ded` |
| state union 원본 artifact | `b7fced5c4d4463f8b66731b76d86261174a5dddb74dda3e611de2496efae54d7` |
| geography metadataRef | `87e35e086361762837a68e2e0df1629a1e11085a72406a0c4064eede978839f2` |
| geography manifest | `33dab2dde95b73b13ddb78c617ee04bb3062f22b58987ea3dfba8b5eee2131e9` |

새 catalog는 `catalog-v3-prompt19-CHN-states-c2ff4bccd087d9ecf865`다. geometryRoot는 전후 동일한 `49e2b4ca3850f15b5158089636b3b95f05ef997f2792b40d4105f068a48cf7d5`다. topologyRoot는 행정 분류를 포함하므로 `55cdd3cc896b2a2dca8b4e11256c89cb86bd1afad8a3106832254cd731df2594`로 바뀌었다.

실행 코드 commit은 `fb366e3`(생성·독립 검증·패키저·공통 계약), `a91b72e`(runtime/metadata identity 수정과 실제 회귀), `d034139`(독립 outline·브라우저 검사)다. 검증된 불변 artifact와 활성 포인터는 `7a6b592`에 반영했다. attribution/계약 설명은 `4052901`에 맞췄다. 원본 hash나 과거 proof의 기대값을 수동으로 수정하지 않았다.

첫 활성화 후 strict map descriptor에서 불필요한 `edgeOrdinals` 필드가 거부돼 [guarded rollback](../chn-state-integration-20261104/rollback-584b759ed7655b1aaff0.json)을 수행했다. 후보 map bootstrap 검사를 추가해 수정했고, metadata는 가변 포인터 대신 같은 bytes의 불변 포인터를 provenance에 기록하도록 보완했다. 최종 재활성화는 [activation-adfc2…](../chn-state-integration-20261104/activation-adfc2f17ae872c64c420.json)이다. 실패한 브라우저 검사와 미채택 초기 실험은 진단 기록으로 보존하며 성공 집계에서 제외했다.

남는 제한은 행정 자료의 혼합 시점과 공식 코드 crosswalk의 부재다. 원본 adapter의 `interpret`가 공식 근거 1,663 / 미확정 1,201을 계속 반환하는 것은 정상이며, 현재 게임 province의 부모 미확정 0과 다른 단위다. 각 source-free 객체의 county identity는 만들지 않았다.

정확한 게임 shared edge를 전달하면서 화면 선 payload는 약 3.95 MB에서 11.84 MB로 커졌다. 전체 catalog 전달물은 108,945,219 → 124,009,835 bytes다. State union gzip 2,986,029 bytes도 포함된다. 정적 데이터는 재사용하며 턴마다 union을 계산하지 않는다. 첫 cold game 생성은 단일 측정에서 1.29 → 1.66초였고 warm 생성은 약 0.1ms였다. 두 방향 실제 턴 plan/commit은 전후 상한을 유지하며 통과했다. 브라우저 초기화 측정은 compile/server/OS cache와 동시 부하가 달라 속도 개선의 증거로 해석하지 않는다. 더 큰 exact line payload는 후속 성능 조정 시 고려할 제한이다.

## 직접 확인과 프롬프트 23 인계

http://127.0.0.1:3002 에서 새 게임을 만들고 중국을 선택한다. 일반 모드에서 흰 state 경계와 검은 해안/국경을 확인한다. 설정의 **지도 디버그 모드**를 켜고 실제 커서를 중국에 올리면 중국과 육상 접경국의 province 경계가 표시된다. 국가 선택 패널만 여는 것으로 hover scope가 바뀌지는 않는다. 근접 경계 확인 때는 기존 **지도 국가명** 설정을 끄면 큰 국가 glyph가 경계를 가리지 않는다.

[Tianjin/Hebei 병합 경계](../chn-state-integration-20261104/browser-after-retry4/game-tianjin-debug.png), [Zayü 접경](../chn-state-integration-20261104/browser-after-retry4/game-zayu-debug.png), [중부 province 경계](../chn-state-integration-20261104/browser-after-retry4/game-central-debug.png), [도서](../chn-state-integration-20261104/browser-after-retry4/paracel.png), [실제 점령](../chn-state-integration-20261104/browser-after-retry4/game-occupied.png), [redo](../chn-state-integration-20261104/browser-after-retry4/game-redone.png) 화면을 남겼고 대표 경계를 직접 시각 검토했다. 브라우저에서 실제 통제 영토 3,319 → 3,320 → undo 3,319 → redo 3,320을 확인했다. 소유권은 바뀌지 않았다.

프롬프트 23 진행 가능. 새 catalogRef·metadataRef와 membership pin을 기준선으로 고정하고 `game-assigned`를 보존해야 한다. raw hierarchy의 null을 게임 부모에 다시 덮거나 공식 사실로 승격하지 않는다. Prompt 22 baseline reader의 현재 세 나라 읽기와 보존 검사는 통과했다. 이번 작업은 기존 공유 국경 좌표를 유지하고 필요한 종속 artifact만 갱신했으며, 23의 공유 국경 재조립·전역 통합을 실행한 것으로 간주하지 않는다.
