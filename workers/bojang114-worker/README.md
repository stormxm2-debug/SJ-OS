# 🤖 bojang114 / 오마이매니저 자동 조회 워커 — 뼈대 (PR 2)

> **한 줄 요약:** SJ-OS **AI 설계매니저**가 고객 플랜(운전자·종합·수술비·암·간병·치아)과
> 건강체/간편(3.x.5) 등급을 정리해 넘기면, 이 워커가 **오마이매니저 / `samsung.bojang114.com`**
> (한장 보험료 비교)에 로그인 → `/Common/mmlfcpjwt` JWT → `mmlfcp3.ohmymanager.com` SPA 진입 →
> 화면 캡처·PDF·요약 JSON 저장까지의 **뼈대**를 담당합니다.
> PR 2 범위는 **로그인·JWT·진입 확인 + 입력 검증 + 플랜 매핑 + 안전장치**이며,
> 로그인 이후 화면 DOM·검색 API 는 계정 없이 검증할 수 없어 **추측 셀렉터를 넣지 않았습니다**
> (`npm run record` 로 1회 기록하는 구조). 기본은 **DRY_RUN=true**.

---

## ⚠ 안전 원칙 (꼭 읽어 주세요)

1. **DRY_RUN 기본 ON** — `.env` 의 `DRY_RUN=true` 인 동안에는 **브라우저를 열지 않고**
   입력 JSON 검증 + 플랜 매핑 미리보기(`out/dryrun-preview-*.json`)만 저장합니다.
   `--verify-login` 은 로그인 확인 전용(고객 정보 입력·보험료 조회 없음)이라 DRY_RUN 과 무관하게 동작합니다.
2. **비밀번호·토큰·고객정보는 어디에도 평문으로 남기지 않습니다.**
   - `.env` 에만 비밀번호를 적습니다(.gitignore 대상). `.env.example` 만 커밋합니다.
   - JWT 는 메모리에서만 쓰고 `logger.secret` 으로 등록해 모든 로그에서 `[JWT]` 로 가립니다.
   - 요약 JSON·결과 JSON 의 SPA 주소는 `redactUrl` 로 `token=[가림 N자]` 처리합니다.
   - 주민등록번호 뒷자리는 **받지 않습니다** — 입력에 13자리 주민번호 모양이 있으면 거부합니다(생년월일 8자리 + 성별만).
   - 화면 캡처·PDF·결과 JSON(`out/`), 로그(`logs/`), Chrome 프로필(`.chrome-profile/`),
     기록 파일(`recordings/`, `bojang-selectors.json`)은 모두 `.gitignore` 대상입니다.
3. **추측으로 화면을 조작하지 않습니다.** 로그인·검색 셀렉터 기본값은 전부 `null`(수동 로그인 모드)이고,
   `npm run record` 로 기록한 셀렉터(`bojang-selectors.json`)가 있을 때만 자동 로그인·검색이 켜집니다.
   검색 셀렉터가 없으면 실제 조회는 `not_recorded` 로 멈춥니다(종료 코드 2).
4. **과도한 요청 방지** — 모든 요청은 최소 간격(`REQUEST_MIN_INTERVAL_MS`, 기본 2000ms · 하한 300ms)과
   1회 실행 상한(`MAX_REQUESTS_PER_RUN`, 기본 12회 + 로그인 대기 폴링)을 지킵니다.
   재시도는 `MAX_RETRIES`(기본 2회, 상한 5회)까지만 하며 401/403 은 재시도하지 않습니다.
5. **이용약관·내부 API 변경 주의** — `samsung.bojang114.com` / `ohmymanager.com` 의 이용약관과
   내부 API(`/Common/Authorization`, `/Common/mmlfcpjwt`, `mmlfcp3` SPA)는 예고 없이 바뀔 수 있습니다.
   이 워커는 **본인 계정으로 본인 업무(보험료 비교 조회)** 를 돕는 용도로만 쓰고,
   자동화가 약관에 어긋난다고 판단되면 즉시 사용을 중단하세요. 요청을 늘리거나 우회하지 않습니다.
6. **결과는 참고용** — AI 설계매니저 분류·이 매핑은 참고이며, 실제 인수·보험료는 보험사 지침과
   청약 시점에 따라 달라집니다. 최종 청약 전 확인이 필요합니다.

---

## 전체 흐름

```
[PR 1 · SJ-OS 앱]
 고객 플랜 체크(driver/comprehensive/surgery/cancer/nursing/dental)
 + 심평원 진료내역/체크리스트 → 건강체/간편(3.10.5 · 3.5.5 · 3.3.5 · 3.2.5 · 3.1.5 · 3.0.5) 분류
 → [자동조회 연동 JSON 복사]  (schema: sj-os.underwriting-class.v1)
            │  (+ 최소 정보 customer: { birthDate: "YYYY-MM-DD", gender: "male|female" } — 주민번호 뒷자리 없음)
            ▼
[PC · workers/bojang114-worker]
 npm run dry / node dist/index.js --input uw-class.json
   ▶ 입력 검증 + 플랜·등급 → 한장 비교 모드(lifefire|fire)·검색어 프로필 매핑 → out/dryrun-preview-*.json
 npm run verify-login   (1회 확인)
   ▶ BOJANG_PORTAL_URL 열기 → 직접 로그인(또는 기록된 셀렉터로 자동 로그인)
   ▶ POST /Common/mmlfcpjwt (쿠키 세션) → JWT 확보
   ▶ https://mmlfcp3.ohmymanager.com/index.html?token=<JWT>&path=lifefire&device=WEB 진입
   ▶ out/verify-login-*.png · .pdf · .json 저장 (토큰 값은 저장하지 않음)
 DRY_RUN=false + --input  (실제 조회 — 검색 셀렉터 기록 후)
   ▶ 플랜별 SPA(path=lifefire|fire) 진입 → 검색어 입력·조회 → out/lookup-*.json
   ▶ 검색 셀렉터가 없으면 not_recorded 로 멈춤(종료 코드 2)
```

---

## 폴더 구조

```
workers/bojang114-worker/
  package.json · tsconfig.json · scripts/build.mjs
  .env.example                 ← 복사해서 .env 로 (비밀번호는 여기에만!)
  .gitignore                   ← .env · out/ · logs/ · recordings/ · .chrome-profile/ 무시
  bojang-selectors.example.json ← 1회 기록 후 bojang-selectors.json 으로 복사해 채움(.gitignore 대상)
  src/
    config.ts          BOJANG_PORTAL_URL · BOJANG_USER_ID · BOJANG_USER_PW · DRY_RUN · OUTPUT_DIR · REQUEST_MIN_INTERVAL_MS 등
    mask.ts            ID/PW/JWT/주민번호/전화/이메일/URL 토큰 마스킹 + maskDeep
    logger.ts          모든 로그 줄을 마스킹하는 로거 (secret 등록)
    inputSchema.ts     sj-os.underwriting-class.v1 검증·정규화 (+ customer birthDate·gender, 주민번호 거부)
    planMapper.ts      플랜 6종 + 건강체/간편(3.x.5) → 모드(lifefire|fire)·검색어 매핑 표
    selectorConfig.ts  셀렉터 기본값(전부 null) · 기록 파일 병합 · 빠진 셀렉터 목록
    rateLimit.ts       최소 간격 + 1회 요청 상한 레이트 리미터
    portalClient.ts    로그인 확인·조회 오케스트레이션 (드라이버 인터페이스, 순수 헬퍼)
    playwrightDriver.ts Playwright 구현 (Chrome 프로필 · JWT fetch · SPA 진입 · 캡처 · 검색)
    index.ts           CLI (--verify-login · --input <uw-class.json> · --dry-run · --verbose)
    record.ts          npm run record — Playwright codegen 1회 기록
  out/ · logs/ · recordings/ · .chrome-profile/   (실행 후 생성 · 전부 .gitignore)
test/bojang114Worker.test.mjs  ← 루트 npm test 에 포함되는 단위 테스트(모의 드라이버·모의 응답)
```

---

## 초간단 세팅 (세종님 윈도우 PC)

**(A) 사람이 직접 한 줄씩** — PowerShell, SJ-OS 저장소 루트에서:

```powershell
cd workers\bojang114-worker; npm install; npm run build; Copy-Item .env.example .env; notepad .env
```

`.env` 에 `BOJANG_USER_ID` · `BOJANG_USER_PW` 만 적고 `DRY_RUN=true` 는 그대로 둡니다
(비밀번호는 채팅·커밋·로그 어디에도 적지 말고 `.env` 에만!).

**(B) 클로드 코드에게 한 줄로 맡길 때** — 아래 한 줄을 그대로 보내면 됩니다:

```
workers/bojang114-worker 에서 npm install && npm run build 후, .env 의 BOJANG_USER_ID/BOJANG_USER_PW 를 내가 직접 채웠다고 보고 npm run verify-login 을 실행해서 로그인 → JWT → 한장 비교 화면 캡처·PDF·요약 JSON 이 out/ 에 저장되는지 확인해줘. 토큰·비밀번호는 로그·파일·커밋에 남기지 말고, 실패하면 어느 단계였는지만 보고해줘.
```

> `--verify-login` 은 Chrome 창을 띄웁니다(headed). 열린 창에서 로그인 화면을 보며
> **직접 로그인**하면(기본 `BOJANG_MANUAL_LOGIN=true`) 워커가 JWT 발급을 3초마다 확인합니다(최대 120초).
> 로그인 셀렉터를 기록해 뒀다면 `BOJANG_MANUAL_LOGIN=false` 로 자동 로그인을 시도합니다.

---

## 사용법

### 1) DRY_RUN 미리보기 (기본 — 브라우저 안 엶)

PR #1 화면의 **[자동조회 연동 JSON 복사]** 내용을 `uw-class.json` 으로 저장하고
`customer` 만 덧붙입니다:

```json
{
  "schema": "sj-os.underwriting-class.v1",
  "generatedAt": "2026-12-24T10:00:00.000Z",
  "underwritingType": "simplified",
  "grade": "simplified",
  "gradeLabel": "간편심사(간편)",
  "recommendedPlan": "3.3.5",
  "simplifiedCode": "3.3.5",
  "requestedPlans": ["cancer", "driver"],
  "flags": {},
  "reasons": ["최근 3개월 고지 문항 통과. ..."],
  "caution": "실제 인수 여부는 보험사별 지침·질병코드에 따라 달라질 수 있어 최종 청약 전 확인 필요",
  "customer": { "birthDate": "1990-04-19", "gender": "male" }
}
```

```powershell
npm run dry -- --input uw-class.json
# 또는: node dist\index.js --input uw-class.json --dry-run
```

결과: `out/dryrun-preview-*.json` — 플랜별 프로필(`mode`, 검색어, 고지기간, 자동조회 진행/보류)과
필요한 셀렉터 준비 상태. `customer` 는 미리보기에서는 없어도 되지만(경고), 실제 조회에서는 필수입니다.

### 2) 로그인 1회 확인 (`--verify-login`)

```powershell
npm run verify-login
# 또는: node dist\index.js --verify-login --verbose
```

- 성공: `out/verify-login-<시각>.png` · `.pdf` · `.json` 이 생기고, 요약 JSON 에
  `ok: true`, `jwt: { issued: true, length, tokenPath }`, `spaUrl`(토큰 가림) 등이 남습니다.
- 실패: 단계(`portal-open` / `login` / `spa`)와 종료 코드 1. 토큰·비밀번호는 로그에 남지 않습니다.

### 3) 화면 1회 기록 (`npm run record`) — 자동 로그인·검색 켤 때

```powershell
npm run record
```

열린 Chrome 창에서 **직접 로그인 → 한장 비교 화면 → 검색어 입력·조회**를 눌러 보고 창을 닫으면
`recordings/bojang114.recorded.js` 가 저장됩니다(.gitignore 대상). 그 다음 클로드 코드에게:

```
workers/bojang114-worker/recordings/bojang114.recorded.js 를 읽고 bojang-selectors.example.json 구조의 bojang-selectors.json 으로 변환해줘. 비밀번호·아이디·고객정보는 넣지 말고 로그인/검색 셀렉터와 JWT 경로만 남겨줘.
```

### 4) 실제 조회 (검색 셀렉터 기록 후)

`.env` 에서 `DRY_RUN=false` 로 바꾸고:

```powershell
node dist\index.js --input uw-class.json
```

- 검색 셀렉터(`search.keywordInput/searchButton/resultRow`)가 없으면 각 플랜이 `not_recorded` 로 표시되고 종료 코드 2 로 멈춥니다.
- 사전심사·확인 필요(`referral`)·판정 보류(`unknown`)는 자동 조회를 보류(`skipped`)합니다. 사람이 인수 확인 후 진행하세요.

---

## 플랜·등급 매핑 표 (`src/planMapper.ts`)

| 플랜 코드 | 이름 | 모드(SPA `path`) | 표준체 검색어 | 간편 검색어 | 비고 |
|---|---|---|---|---|---|
| `driver` | 운전자보험 | `fire` (손해보험 비교) | `운전자보험` | `운전자보험 간편` | 운전자보험은 손해보험사 상품 중심 |
| `comprehensive` | 종합건강보험 | `lifefire` (생명+손해 통합) | `종합건강보험` | `종합건강보험 간편` | |
| `surgery` | 수술비보험 | `lifefire` | `수술비보험` | `수술비보험 간편` | |
| `cancer` | 암보험 | `lifefire` | `암보험` | `암보험 간편` | |
| `nursing` | 간병보험 | `lifefire` | `간병보험` | `간병보험 간편` | |
| `dental` | 치아보험 | `lifefire` | `치아보험` | `치아보험 간편` | |

| 등급 (`underwritingType` / `simplifiedCode`) | `lookbackYears` | 자동 조회 |
|---|---|---|
| `standard` (건강체·표준체) | — | 진행 |
| `simplified` · `3.10.5` | 10 | 진행 |
| `simplified` · `3.5.5` | 5 | 진행 |
| `simplified` · `3.3.5` | 3 | 진행 |
| `simplified` · `3.2.5` | 2 | 진행 |
| `simplified` · `3.1.5` | 1 | 진행 |
| `simplified` · `3.0.5` | 0 (입원·수술 문항 없음) | 진행 |
| `referral` (사전심사·확인 필요) | — | **보류** |
| `unknown` (판정 보류) | — | **보류** |

> ★ 모드·검색어는 **화면 실측 전 초기 매핑값**입니다. 실제 한장 비교 화면에서 `path` 값(`lifefire`/`fire`/그 외)과
> 검색 규칙을 확인한 뒤 `planMapper.ts` 의 `BOJANG_PLAN_MAP` 만 고치면 됩니다.

---

## 환경변수 (`.env`)

| 변수 | 기본값 | 설명 |
|---|---|---|
| `DRY_RUN` | `true` | `true` 면 브라우저를 열지 않고 미리보기만. `false` 일 때만 `--input` 실제 조회 |
| `BOJANG_PORTAL_URL` | `https://samsung.bojang114.com` | 포털 주소. `https://ga.ohmymanager.com` 등 오마이매니저 계열로 교체 가능 |
| `BOJANG_LOGIN_PATH` | (빈 값) | 로그인 화면 경로. 비우면 포털 주소 그대로 |
| `BOJANG_JWT_PATH` | `/Common/mmlfcpjwt` | JWT 발급 경로(조사 기준 — 미검증) |
| `BOJANG_SPA_URL` | `https://mmlfcp3.ohmymanager.com/index.html` | 한장 비교 SPA 주소(조사 기준 — 미검증) |
| `BOJANG_USER_ID` / `BOJANG_USER_PW` | (빈 값) | 포털 계정 — `.env` 에만. 기본은 수동 로그인 |
| `BOJANG_MANUAL_LOGIN` | `true` | `true` 수동 로그인 대기 / `false` 기록된 셀렉터로 자동 로그인 시도 |
| `REQUEST_MIN_INTERVAL_MS` | `2000` | 요청 최소 간격(하한 300ms) |
| `MAX_RETRIES` | `2` | 실패 시 추가 재시도(0~5). 401/403 은 재시도 안 함 |
| `RETRY_DELAY_MS` | `1500` | 재시도 대기 |
| `BOJANG_TIMEOUT_MS` | `30000` | 단일 요청 타임아웃 |
| `BOJANG_LOGIN_WAIT_MS` / `BOJANG_LOGIN_POLL_MS` | `120000` / `3000` | 로그인 후 JWT 대기 시간·확인 주기 |
| `MAX_REQUESTS_PER_RUN` | `12` | 1회 실행 조회 요청 상한(로그인 대기 폴링은 별도) |
| `BOJANG_HEADLESS` | `false` | 기본 headed — 화면이 보여야 로그인·확인에 안전 |
| `BOJANG_BROWSER_CHANNEL` | `chrome` | Chrome 채널 |
| `BOJANG_CHROME_PROFILE_DIR` | `./.chrome-profile` | 로그인 세션 유지 폴더 |
| `OUTPUT_DIR` | `./out` | 캡처·PDF·JSON 저장 폴더 |
| `BOJANG_LOG_DIR` | `./logs` | 로그 폴더 |
| `BOJANG_SELECTORS_PATH` | `./bojang-selectors.json` | 기록된 셀렉터 파일 |
| `BOJANG_VERBOSE` | `false` | 디버그 로그 |

---

## 테스트

```powershell
cd workers\bojang114-worker
npm run typecheck
npm run build
npm test          # 루트 test/bojang114Worker.test.mjs (모의 드라이버·모의 응답, 실제 로그인 없음)
```

루트에서 `npm run typecheck` · `npm test` 도 그대로 통과해야 합니다(이 패키지는 루트 `src/` 밖의 독립 패키지).

---

## ⚠ 미검증 / TODO (실제 계정 로그인 후 1회 확인 필요)

계정 없이 검증할 수 없는 부분이라 **추측으로 하드코딩하지 않았습니다**:

1. **로그인 화면 셀렉터** (`login.idInput/pwInput/submitButton`, `login.urlPath`)
   — 기본은 수동 로그인(`BOJANG_MANUAL_LOGIN=true`)으로 우회. `npm run record` 후 `bojang-selectors.json` 에 기록.
2. **`POST /Common/mmlfcpjwt` 응답 형태** — 요청 본문(빈 JSON `{}` 로 보냄)·응답 JSON 키(`token`, `data.token` …)
   는 후보 경로로 탐색. 실제 응답 키가 다르면 `jwt.tokenPaths` 에 추가.
   (조사상 `/Common/Authorization` 은 로그인 폼 제출 경로 — 화면 기록으로 확인.)
3. **한장 비교 SPA `path` 파라미터 값** — 조사 기준 `lifefire` / `fire`. 실제 화면에서 다른 값이 쓰이면 `planMapper.ts` 의 `BOJANG_MODE`·`BOJANG_PLAN_MAP` 수정.
4. **검색(보험료 조회) DOM·API** — `search.*` 셀렉터·행 구조(회사/상품/보험료)·상품명 검색 규칙 미검증.
   기록 전에는 실제 조회가 `not_recorded` 로 멈춥니다. SPA 내부 API(`api/ProductPremiums`, `api/PrintProducts` 등)를
   직접 호출하는 어댑터는 화면 기록·실측 후 별도 PR 로 추가하는 것을 권장합니다(현재는 화면 셀렉터 기반 검색 뼈대만).
5. **요금·상품 비교 결과의 정확성** — 화면에 보이는 값을 그대로 저장할 뿐, 보험사 인수·보험료를 보증하지 않습니다.

관련: `src/shared/insurance/designPlans.ts` · `src/shared/insurance/healthClassClassifier.ts` (PR #526)
· `docs/` · `workers/kb-automation/` (같은 저장소의 PC 자동화 워커 선례)
