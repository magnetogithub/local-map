# Geometry adapter 등록과 국가 선택 v1

이 문서는 Prompt 22-03의 구현이다. [공통 후보 계약](country-candidate-contract-v1.md)을 따르며, 실제 검증·commit은 [실행 기록](../../reports/maintenance/prompt22-registry.json)에 남긴다.

22-04에서 [source producer와 실행 API](country-candidate-producer-v1.md)를 추가했다. 채택 metadata adapter의 interpret 전용 모드는 유지하며, 별도 명시적인 source profile은 공통 factory로 generate 경로에 연결할 수 있다. KOR/PRK/CHN 전체 raw component 해석의 후속 검증은 producer 기록을 참조한다.

## 공통 진입점

[registry.ts](../../scripts/country-candidates/registry.ts)의 `createCountryGeometryRegistry({runtime})`는 실행별 독립 registry를 만든다. 전역 singleton이나 국가별 분기문은 없다. `register(adapter)`는 descriptor를 공통 schema로 복제·검사하고 고정한다. countryId **또는** adapterId가 이미 등록돼 있으면 `DUPLICATE_ADAPTER`이며, 실패한 등록이 이전 adapter를 덮어쓰지 않는다. profile ID 중복·함수 누락·잘못된 pin·코드/입력 중첩도 거부한다.

`select(request, context)`는 다음을 검사한다.

1. request와 full base reference의 schema/seal, 기준선 countryIds의 고유성.
2. 실제 기준선 등록 국가, 일치하는 target, 명시적으로 등록된 geometry adapter.
3. adapter/profile ID와 각각의 version, 지원 모드와 scenarioDate.
4. profile이 채택한 sourceLock/hierarchy pin과 request 입력의 **정확한 전집합**. 빠진 pin, 바뀐 bytes identity와 추가 타국/미선언 입력은 거부한다.
5. profile의 필수 코드가 base.codePins에 포함되는지와 선언된 실행 의존성.

선택은 adapter 콜백을 호출하지 않는다. 등록한 descriptor/콜백은 이후 호출자 객체의 교체와 분리된다. 반환 descriptor와 그 내부 배열·객체는 고정돼 있다.

`runtime`은 `{kind: executable|node-package|python-package, name, version}[]`다. 선택은 profile의 필수 이름·고정 version(또는 null이면 존재)을 이 목록과 대조한다. registry가 직접 Python·프로세스·설치를 실행하거나 환경을 조사하지 않는다. 실제 runtime을 검사해 목록을 만드는 책임은 명시적인 coordinator에 있으며, registry 통과는 OS 환경을 독립 조사했다는 의미가 아니다. 잘못된 capability는 `UNSUPPORTED_PROFILE`, 입력 pin은 `PIN_MISMATCH`로 거부한다. `CandidateRegistryError`는 기존 공통 오류 코드와 exitCode를 제공한다.

## 해석과 생성의 호출 경계

`select`가 반환한 adapter의 `interpret`/`produce`를 호출하면 선택한 원 request와 full base seal을 다시 대조하고, 전달한 모든 입력 bytes의 SHA-256/길이를 직접 확인한다. request나 run을 바꿔 사용하면 거부한다. 같은 파일명에 다른 bytes를 넣어도 통과하지 않는다. `interpret`의 country/source identity와 `produce`의 country/base/profile/mode 및 출력 schema도 확인한다. 이 검사는 geometry·coverage·predecessor의 독립 검증을 대신하지 않는다.

`CandidateRegistryContext`는 `base`, `countryIds`, `target.countryId`를 받는다. 등록·입력 해석은 B의 미완성 polygon snapshot을 기다릴 필요가 없다. 기존 full snapshot도 그대로 전달할 수 있다. `ProducerInput.snapshot`은 계속 전체 `CandidateBaselineSnapshot`을 요구한다. 이 변경은 interfaces.ts의 역할별 입력 타입을 좁힌 것이며, 공통 wire schema·기존 ID·snapshot 형식은 바꾸지 않는다.

모듈 import에는 원본 읽기·파일 쓰기·receipt 생성·Python·네트워크·생성기 호출이 없다. 검증된 bytes나 이미 읽은 metadata를 명시적으로 주입해야 한다. 합성 adapter는 테스트 파일에서만 등록하며 production registry에 자동으로 추가되지 않는다.

## 채택 자료와 metadata 연결

[adapters/metadata.ts](../../scripts/country-candidates/adapters/metadata.ts)는 기존 `readCurrentGeographyInput`의 검증된 결과와 source-lock/hierarchy/package-lock **bytes**, 새 registry/bridge 코드 pin을 전달받는 순수 factory다. 기존 reader는 호출자가 명시적으로 실행하며 이 factory가 디스크를 읽지는 않는다.

`createMetadataGeometryAdapters(binding)`는 전달된 `fineProfiles`를 순회한다. 국가 enum·전 세계 고정 개수·새 국가 자동 채택은 없다. `createMetadataGeometryRegistry(binding, runtime)`는 같은 factory의 adapter를 새 공통 registry에 등록하는 편의 함수다. `METADATA_ADAPTER_CODE_PATHS`의 네 코드 파일과 기존 metadata/전처리 코드 pin을 모두 요구한다.

| 현재 채택 profile | source-lock | 근거와 범위 |
| --- | --- | --- |
| KOR geoBoundaries ADM2 | `data/source-locks/prompt19/KOR-ADM2-2020.json` | 고정 revision 9469f095, 실제 228 feature인 배포본. metadata 229 차이와 정확한 2020-01-01 미인증 상태를 유지. 기존 `KOR.json` ADM3를 자동 선택하지 않음 |
| PRK geoBoundaries ADM2 | `data/source-locks/prompt19/PRK.json` | PRK-ADM2-82179303, 실제 179 feature. 2013/2019 시점 충돌과 build date의 의미를 유지 |
| CHN geoBoundaries ADM3 | provenance가 선택한 `CHN-093b45f9a696d17968a8.json` | 고정 revision 9469f095, 실제 2,864 feature. 2017 metadata/2021 처리 및 혼합 시점·미확정 부모를 유지 |

위 수치는 이 배포본의 관측값이다. 공통 registry는 이 국가나 개수를 하드코딩하지 않으며 factory는 검증된 raw feature map의 크기를 해당 profile의 expectedFeatureCount로 설정한다. source-lock hash가 profile version이며 다른 자료는 다른 profile pin으로 등록해야 한다.

생성한 descriptor는 `adopted-metadata-<CountryId>` adapter version 1, sourceId를 profileId, source-lock SHA-256을 profileVersion으로 쓴다. 현재 지원 모드는 **interpret만**이다. `generate`와 `replay` 선택 및 interpret-only adapter의 produce 호출은 명확히 거부한다. 신규 형상 생성·기존 후보 replay·source-free 게임 영역 생성은 22-04 이후의 producer 작업이다.

factory는 source-lock/hierarchy 국가, sourceId/version/raw/normalized pin, 현재 catalog 등록, metadata가 확인한 모든 profile 데이터 pin을 대조한다. EPSG:4326 정규화 계약, raw shapeGroup 국가 crosswalk, ADM 단계, 원본 CRS, 전처리 코드·정책, source vintage·scenario caveat·license evidence가 profile의 pin/limitations에 연결된다. 라이선스·시점은 이미 채택한 로컬 근거를 재사용하며 이번에 새 자료를 조사·채택했다고 표시하지 않는다. 해석 모드의 Node와 정확한 zod version은 pin한 package-lock에서 요구한다. 과거 전처리 Python 코드는 provenance로 pin하되 interpret 모드에서 실행하거나 설치하지 않는다.

명시적으로 `interpret`하면 다음을 수행한다.

- 필요한 실제 bytes pin을 확인하고 raw feature 수·고유 shapeID·shapeGroup·shapeType을 profile과 대조한다.
- 원본 Polygon/MultiPolygon의 각 component와 hole을 좌표 변경 없이 반환한다. component hash는 `prompt22-raw-source-component-v1` namespace와 실제 coordinates로 정한다. 이 raw component identity는 기존 Prompt19의 정규화된 component hash를 덮어쓰지 않는다.
- 기존 metadata adapter의 `sourceNames`와 `parentSource`를 호출해 원본 이름·별칭·공식 계층 근거를 재사용한다. State ID는 확인된 hierarchy assignment와 현재 admitted administrative parent의 대응으로만 제공한다.
- 미확정 source 부모는 null/이유/evidence로 유지한다. source macro는 알려졌어도 현재 catalog에 admitted State가 없으면 새 State를 발급하지 않고 null로 남긴다. 현재 셀과 교차한다는 이유로 부모를 인증하지 않는다.
- 실제 raw source-vintage-only 상태와 시점 한계를 유지한다. 기존 게임의 owner/controller나 checkpoint를 읽지 않는다.

## 사용 순서

다음은 실제 TypeScript API이며 CLI 명령이 아니다. `inputs`는 profile의 원본·계층 등 검증한 bytes map, `codePins`는 새 registry/bridge/계약 코드의 실제 pin, `base`는 소비 입력·코드를 포함한 sealed reference다. 실제 경로 격리·최신성 재검사는 coordinator 책임이다.

```typescript
const adapters = createMetadataGeometryAdapters({metadata, inputs, codePins});
const registry = createCountryGeometryRegistry({runtime});
for (const adapter of adapters) registry.register(adapter);
const context = {base, countryIds, target: {countryId: request.countryId}};
const selected = registry.select(request, context); // 생성/입력 해석을 실행하지 않음
const interpreted = await selected.interpret({request, snapshot: context, inputs});
```

sourceLock/hierarchy/request.inputs는 선택한 descriptor profile의 정확한 pin 목록으로 만든다. profile.codePins를 base.codePins에서 생략하면 거부된다. 기존 `scripts/geography/country-adapters.ts`, 생성 wrapper, historical handoff/source-lock/proof, runtime loader의 코드와 bytes는 변경하지 않는다.

## 검증과 후속 범위

공통 registry 테스트는 독립 registry, 새 합성 국가 adapter의 동일 선택 경로, 중복 등록, 미등록 국가, 잘못된 profile/version/date/mode, 다른 국가/미선언 입력, pin/runtime 부족, callback·descriptor 교체, 호출 직전 stale/bytes 변조와 잘못된 출력을 확인한다.

실제 자료 회귀는 기존 offline metadata reader의 자료로 KOR/PRK/CHN 세 profile을 등록·선택한다. KOR/PRK raw component·이름·State 부모의 명시적 해석을 검증하며, CHN은 이 태스크에서 등록·선택/모드 거부까지만 검증한다. CHN의 전체 geometry 해석·새 후보 생성, 독립 geometry 검증·병렬 후보 생성·출력 원자성은 이번 결과로 주장하지 않는다.

별도 `registry-import.node-test.cjs`는 기존 offline 검사와 같은 TypeScript/`@/` alias 해석으로 새 프로세스에서 모듈을 처음 import한다. 프로젝트 data/reports 읽기, 파일 쓰기, mkdir, spawn/exec, fetch를 차단한 상태에서 import·등록·선택과 callback 미실행을 확인한다. Node test runner로 별도 실행하며 Vitest 수집 수에 합산하지 않는다.

최종 검증은 `registry.test.ts`, `registry.integration.test.ts`, `contracts.test.ts`와 재사용한 지리 계약 회귀 파일을 명시한다. 같은 작업트리에 별도 baseline 작업 파일이 추가돼도 디렉터리 필터로 해당 검사를 의도치 않게 다시 실행하지 않는다. 타 작업 파일은 이 태스크의 commit·완료 주장에 포함하지 않는다. 변경하지 않은 활성 자료·기존 pinned 코드와 게임 보존 근거는 pin을 대조해 재사용한다.
