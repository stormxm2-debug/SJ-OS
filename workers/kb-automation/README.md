# 🤖 KB손해보험 고객등록 자동화 워커 (윈도우 PC 상주)

> **한 줄 요약:** 직원 휴대폰의 SJ 앱에서 **고객 서명**을 받으면, 이 워커가 윈도우 PC에서
> KB스마트비서 로그인 → OTP 입력 → 3쪽 동의서 출력 → 동의 항목·작성일·서명 자동 채움
> → 솔라피 또는 엔팩스(`KB_FAX_MODE`) 발송 → SJ 앱에 **KB 승인 대기** 표시까지 이어서 진행합니다.
> 같은 워커가 **③ 보험금 청구 Step 4 [📠 엔팩스로 보내기]** 로 등록된 청구서 PDF(`enfax_fax_queue` 대기열)도
> 엔팩스로 대신 보냅니다 — 보험금 청구는 PDF 저장·엔팩스 중 회원이 고르는 2택입니다.

전체 흐름:

```
[고객등록 · 고객등록 = 엔팩스 자동 발송 모드 (KB_FAX_MODE=enfax)]
[휴대폰·PC] 고객에게 보험사 동의서 PDF 를 보여주고 → SJ 앱 [일괄 보험사 동의서 서명] (한 번 서명으로 요청에 포함된 모든 손해보험사 동의서가 같은 서명을 쓴다)
[PC 워커] 서명이 들어온 요청 감지 (15초마다)
  → KB스마트비서 로그인 · OTP 자동 입력
  → 3쪽 동의서 출력 (별도 프로그램이 열리면 downloads/ 에 PDF 로 자동 저장, 안 되면 사람이 저장 — manualSave)
  → 그 고객의 동의 항목 · 서명 · 서명한 날짜 자동 채움
  → 엔팩스(www.enfax.com) 웹 발송 — 기본은 사람이 확인 후 [팩스보내기] 클릭 (solapi=기존 솔라피 경로도 그대로 있음)
  → SJ 앱에 'KB 동의서 팩스 접수 · KB 승인 대기' 표시 + 저장된 서명 삭제
[PC 워커 · KB_AUTO_REGISTER_AFTER_FAX=true (기본) = 원패스 자동 고객등록]
  → 팩스 접수 직후 즉시(0초) 첫 확인 → 승인 대기면 90초 → 2분 → 5분 → 10분 … 백오프로 다시 확인 (동의서 PDF·팩스 재발송 없음 · 최대 120분)
  → KB 승인이 확인되면 같은 워커가 고객등록 화면 → 고객정보 입력 → 최종 [등록/제출] → SJ 앱 자동 '완료'까지 스스로 끝냄
  → 아직 승인 전이면 실패로 닫지 않고 메모 '동의 승인 대기 중 (재시도 N회 · 다음 확인 HH:mm)' + 다음 백오프 예약
  → 최대 대기를 넘기거나 되돌릴 수 없는 오류면 중단 + 메모 '자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능'
[사람 · 선택] SJ 앱 [KB 승인됨 · 고객등록 진행] (확인 모달 1회 → register_requested_at 기록) → 백오프를 건너뛰고 바로 고객등록 시도
[PC 워커 · --register-only 또는 kb-flow.json "registerOnly": true 로 따로 돌릴 때]
  → 동의서 PDF·팩스 생략 · KB스마트비서 로그인 · OTP → 고객등록 화면 → 고객정보 입력
  → KB 창과 cmd 창에 "확인 후 Enter (취소: Ctrl+C)" → 사람이 Enter 를 눌렀을 때만 최종 [등록/제출]
  → SJ 앱 자동 '완료'(고객 보험사 반영) · 실패/취소 시 메모만 남기고 상태 유지

[보험금 청구 · 보험금 청구 = enfax_fax_queue 대기열 감시 발송 (KB_FAX_MODE=enfax)]
[휴대폰·PC] ③ 보험금 청구 Step 4 → 보험사별 [📄 모바일팩스용 PDF 저장](무료) 또는 [📠 엔팩스로 보내기](확인 모달 1회)
  → 병합 청구서 PDF 를 비공개 Storage(claim-fax/{uid}/enfax/…)에 올리고 enfax_fax_queue(kind='claim', status='pending') 등록
[PC 워커] 15초마다 대기열 확인 → pending 1건 원자적 선점(processing) → PDF 내려받기 → 엔팩스 발송 → sent / failed 마감
[화면] 상태 배지: 대기 중 → PC 발송 중 → 발송 완료 / 발송 실패
```

---

## ⚠ 안전 원칙 (꼭 읽어 주세요)

1. **DRY_RUN 기본 ON** — `.env` 의 `DRY_RUN=true` 인 동안에는 **KB 최종 [등록/제출] 클릭 ✗ · 솔라피 팩스 발송 ✗ · SJ-OS 상태 변경 ✗**.
   대신 3쪽 동의서를 13슬롯까지 채운 PDF(`out/`)와 로그·요약(`logs/`)만 남깁니다.
   → 먼저 DRY_RUN 으로 한 번 돌려 **KB 화면에 값이 제대로 들어가는지 눈으로 확인**한 뒤에만 `DRY_RUN=false` 로 바꾸세요.
2. **제출 전 사람 확인(기본 ON)** — `.env` 의 `REGISTER_CONFIRM_BEFORE_SUBMIT=true`(기본값)이면
   고객정보를 KB 화면에 다 채운 뒤 **KB 창과 cmd 창에 `확인 후 Enter (취소: Ctrl+C)`** 를 띄우고 멈춥니다.
   사람이 KB 화면을 눈으로 확인하고 **Enter 를 눌렀을 때만** 최종 [등록/제출] 을 클릭합니다(취소는 `Ctrl+C` — 제출 안 함).
   입력이 끊긴 경우(터미널이 아닌 실행 등)에도 제출하지 않습니다. `DRY_RUN=true` 이면 이 게이트와 상관없이 절대 클릭하지 않습니다.
   ⚠ 예외: **팩스 접수 뒤 원패스 자동 고객등록**(`KB_AUTO_REGISTER_AFTER_FAX=true`, 기본) 시도는 무인으로 돌기 때문에 이 Enter 확인을 생략합니다. Enter 확인을 반드시 쓰려면 `KB_AUTO_REGISTER_AFTER_FAX=false` 로 두세요.
2. **추측 셀렉터 없음** — KB는 MiAgent·등록PC 확인 뒤에만 화면이 보이므로, 모든 셀렉터는 세종님 PC에서
   `npm run record` 로 1회 기록해 만든 **`kb-flow.json`** 에만 둡니다. (리눅스 개발 환경에는 셀렉터를 넣지 않았습니다.)
3. **로그에 평문 금지** — 주민번호 뒷자리·비밀번호·OTP 코드·서명 이미지는 로그 파일/콘솔에 절대 출력되지 않습니다.
   `.env` · `kb-flow.json` · 실명 PDF(`out/`, `downloads/`) · 서명 PNG · 브라우저 프로필은 모두 `.gitignore` 처리되어 있습니다.

---

## 초간단 5단계 (윈도우 PC)

### 1) 워커 폴더로 이동 + 설치 · 빌드
KB스마트비서에 로그인할 수 있는 **본인 PC**(MiAgent 설치 + 등록PC)에서, SJ-OS 저장소의 `workers\kb-automation` 폴더에서:

```powershell
cd workers\kb-automation
npm install
npm run build
```

### 2) `.env` 채우기
`.env.example` 을 복사해 `.env` 로 만들고 아래 3가지만 채웁니다 (`DRY_RUN=true` 는 그대로!).

```powershell
Copy-Item .env.example .env
notepad .env
```

- `SJ_STAFF_PHONE`, `SJ_STAFF_PASSWORD` — **본인** SJ-OS 직원 계정 (앱에 로그인할 때 쓰는 휴대폰 번호). 워커는 이 계정으로 로그인한 **본인이 올린 요청·본인 폰으로 받은 OTP** 만 처리합니다 — 각 회원은 자기 계정·자기 보험사 계정·자기 엔팩스 계정으로 따로 돌립니다(아래 [회원별 격리](#회원별-격리--각자-본인-요청만-처리)).
- `KB_LOGIN_ID`, `KB_LOGIN_PASSWORD` — KB스마트비서 아이디/비밀번호
- `KB_LOGIN_BIRTH` — KB 로그인 화면의 생년월일 칸 (평소 입력하는 형식 그대로)
- (선택) `WORKER_NAME` — 두 대로 번갈아 쓸 때 이 PC 이름 (예: `집`, `사무실 노트북`)
- 서명 파일은 두지 않습니다 — SJ 앱에서 받은 고객 서명을 그 고객의 동의서에만 넣습니다. (예전 `KB_SIGNATURE_FILE` 설정은 더 이상 쓰지 않습니다.)

### 3) (처음 한 번만) KB 화면 기록 → `kb-flow.json`
```powershell
npm run record
```
- Chrome 창이 열리면 **직접 로그인 → OTP → 고객등록 메뉴 → 고객정보 입력 → 동의서 다운로드** 순서로 눌러 보세요.
  (마지막 [등록/제출] 버튼은 눌러 보지 않아도 됩니다.)
- 창을 닫으면 `kb-flow.recorded.js` 가 저장됩니다.
- 이제 **클로드 코드**에게 아래 한 줄을 보내면 `kb-flow.json` 으로 변환해 줍니다:

```
workers/kb-automation/kb-flow.recorded.js 를 읽고 kb-flow.example.json 구조의 kb-flow.json 으로 변환해줘.
비밀번호·OTP·고객정보는 kb-flow.json 에 넣지 말고 셀렉터만 남겨줘.
```

> 또는 `kb-flow.example.json` 을 복사해 셀렉터를 직접 적어도 됩니다. 구조는 아래 [kb-flow.json 구조](#kb-flowjson-구조) 참고.

### 4) DRY_RUN 으로 시험 실행
```powershell
powershell -ExecutionPolicy Bypass -File start-kb-worker.ps1 -Once -DryRun -Verbose
```
또는 `npm run dry`.
- SJ-OS에 KB 고객등록 대기 카드가 있어야 실제 화면 단계가 돕니다(없으면 "대기 없음" 로그만 찍고 끝).
- 확인할 것: `logs/` 로그에 채운 칸 이름만 나오는지 · `out/` 에 채워진 동의서 PDF(체크 9곳·작성일·서명)가 생겼는지 ·
  KB 화면에 고객정보가 맞게 들어갔는지(제출은 안 눌림).

### 5) 실전 가동 (상주 모드)
`.env` 에서 `DRY_RUN=false` 로 바꾼 뒤, 스크립트 더블클릭 또는:

```powershell
powershell -ExecutionPolicy Bypass -File start-kb-worker.ps1
```

- **15초마다**(`POLL_INTERVAL_MS`) SJ-OS의 KB손해보험 고객등록 대기를 확인합니다. 멈추려면 `Ctrl+C`.
- 같은 세션에서 이미 처리(또는 실패)한 등록 건은 다시 건드리지 않습니다 — 재시도가 필요하면 워커를 다시 시작하세요.
- 윈도우 시작 시 자동 실행(원클릭): **`install-autostart.bat` 을 한 번 더블클릭** → 시작 폴더에 바로가기 생성·최소화 창 자동 실행. 로그는 `worker.log`, 끄기는 `shell:startup` 에서 `SJ-OS-KB-Worker.lnk` 삭제. 설정 오류(종료 코드 2)면 다시 켜지 않고 창에 이유를 보여 주며 멈춥니다. 자세한 내용은 [README-AUTOSTART.md](README-AUTOSTART.md).

---

## 두 대로 번갈아 쓰기 (예: 낮에는 사무실, 밤에는 집)

두 PC 에 똑같이 설치하고(각 PC 의 `.env`·`kb-flow.json` 필요) `.env` 에 PC 이름만 다르게 적습니다.

```
WORKER_NAME=집
```

**나중에 켠 PC 가 일하고, 먼저 켜진 PC 는 쉽니다.** 끄는 걸 잊어도 같은 고객을 두 번 처리하지 않습니다.

| 상황 | 동작 |
|---|---|
| 집이 켜진 채 노트북을 켬 | 노트북이 바로 이어받고, 집은 다음 확인 때(15초 안) `쉽니다` 로 바뀝니다 |
| 집이 고객을 처리하는 중 | 노트북이 기다렸다가 그 고객이 끝나면 이어받습니다 |
| 처리하던 PC 가 꺼지거나 인터넷이 끊김 | 신호가 2분 동안 없으면 이어받습니다 |
| `Ctrl+C` 또는 cmd 창 닫기 | 표시를 지워 다른 PC 가 바로 이어받습니다. 크롬이 열려 있으면 하던 고객은 거기서 멈춥니다 |
| 최종 제출·팩스 직전 | 아직 이 PC 차례인지 다시 확인하고, 아니면 보내지 않습니다 |

- **쉬게 된 PC 는 저절로 다시 일하지 않습니다.** 그 PC 에서 다시 쓰려면 `Ctrl+C` 로 끄고 다시 켜 주세요.
- `npm run dry` 로 한 번만 실행해도 나중에 켠 것으로 칩니다 — 켜 둔 다른 PC 의 워커는 쉬게 됩니다.
- 시험 모드(`DRY_RUN=true`)에서는 끝난 고객도 대기로 남습니다. PC 를 바꾸기 전에 SJ 앱에서 **완료 처리**해 주세요.
- 두 PC 모두 이 기능이 들어간 버전이어야 합니다. 옛 버전은 표시를 모르고 계속 일합니다.
- 표시는 서버 `app_settings` 의 **회원별 한 줄**(`registration_worker_slot:<내 staff_id>`)에 PC 이름·시각·처리 중 여부만 적습니다(시험 모드 포함). **재직 직원 계정**이면 본인 키를 적을 수 있습니다.
  같은 회원이 두 PC 를 켜면 그 두 대끼리만 한 대가 일합니다 — **다른 회원이 자기 PC 에서 워커를 켜도 이 PC 는 '쉼'으로 꺼지지 않습니다.**
  적지 못하면 시험 모드는 경고 후 계속하고, 실제 발송 모드(`DRY_RUN=false`)는 멈춥니다.
- **일감이 0건으로 놀고 있어도 ~1분마다 신호(`beat`)를 남깁니다** — SJ 앱 `고객등록 현황` 맨 위 `PC 워커 상태` 배지가 밖에서도 🟢 켜짐으로 보이게 하려는 것입니다(기존 키·기존 형식 그대로, 고객 정보 없음). 앱은 `beat` 가 3분 이내면 켜짐, 오래됐거나 없으면 꺼짐으로 표시합니다.
- PC 마다 다른 보험사를 켜 두어도 일하는 PC 는 한 대입니다.

---

## 회원별 격리 — 각자 본인 요청만 처리

여러 회원(대표·총무·FC)이 각자 PC 에서 워커를 켜도 **서로 섞이지 않습니다.**

| 항목 | 규칙 |
|---|---|
| 고객등록 대기 | `customer_registrations` 에서 **내 계정(staff_id = 로그인한 직원)** 이 올린 요청만 읽습니다. `staff_id` 필터 없이는 조회를 거부합니다 |
| OTP | `otp_codes` 에서 **내 계정 폰으로 받은 OTP** (`staff_id = 내 계정`) 만 집습니다. 다른 회원 OTP 는 절대 쓰지 않습니다 |
| 고객 서명 | `registration_pre_consents` — 내가 올린 요청의 서명만 읽습니다(대표·관리자·총무는 기존처럼 전체) |
| 상태 갱신 | 메모·팩스 접수 표시·완료(+고객 보험사 병합)·고객등록 진행 요청(`registration_worker_mark_register_requested`)은 DB 함수로 보내고, 서버가 "그 요청의 요청자 본인 또는 대표·관리자·총무"인지 확인합니다. 권한이 없으면 조용히 넘기지 않고 실패로 기록합니다 |
| 겹침 방지 락 | 회원별 키 `registration_worker_slot:<내 staff_id>` — 다른 회원이 워커를 켜도 내 PC 는 꺼지지 않습니다 |
| 엔팩스 대기열 | `enfax_fax_queue_claim` 은 **내가 요청한 건(requested_by = 내 계정)** 만 원자적으로 선점합니다 — 다른 회원이 올린 보험금 청구 PDF 가 내 엔팩스 계정으로 나가지 않습니다 |

**각 회원 셋업**: 자기 SJ-OS 계정(`SJ_STAFF_PHONE`/`SJ_STAFF_PASSWORD`), 자기 보험사 계정(`KB_LOGIN_*` 등), 자기 엔팩스 계정(`ENFAX_LOGIN_*`)을 자기 PC 의 `.env` 에 적고 따로 실행합니다.
**필요한 SQL (병합 후 대표가 1회)**: `supabase/migrations/20261224_kb_worker_per_staff.sql` (멱등) — 그리고 팩스 승인 후 고객등록을 쓰려면 `supabase/migrations/20261225_kb_register_requested_at.sql` 도 1회 실행. 이미 `20261223_registration_pre_consents.sql` · `20261224_registration_pre_consents_max12.sql` · `20261224_enfax_fax_queue.sql` 이 적용된 DB 를 전제로 합니다.
- 이 SQL 전에도 대표·관리자 계정 워커는 기존처럼 동작합니다(예전 표 권한으로 내려감).
- 앱의 **고객등록 관리** 화면(대표·관리자·총무 전체 조회·수동 완료/반려·확인·메모)은 그대로입니다.

---

## 멀티 보험사 확장 (`insurers.config.json`)

워커는 이제 보험사 여러 곳을 순회합니다. `insurers.config.json` 이 **없으면** 기존 `.env` 의 `KB_*` + `kb-flow.json` 으로 **KB손해보험 1항목을 자동 합성**하므로 지금 셋업은 그대로 동작합니다.
여러 보험사를 쓰려면 `insurers.config.example.json` 을 `insurers.config.json` 으로 복사해 `insurers[]` 를 채웁니다(gitignored).

- **`enabled: true`** 인 보험사만 처리합니다. `enabled: false` 인 보험사는 flow·슬롯 파일이 아직 없어도 됩니다.
- **`autoFax` 기본값은 `false`** — 모든 보험사가 동의서 PDF **파일 저장까지**(`out/{보험사명}고객등록동의서_{이름}_{ts}.pdf`)만 합니다. 항목에 `"autoFax": true` 를 넣고 `.env` 의 `KB_FAX_MODE`(`solapi`=솔라피 · `enfax`=엔팩스 PC 웹 발송 · 기본 `none`=발송 안 함)를 고를 때만 실제로 보냅니다.
- 자격증명은 파일에 적지 않고 env 이름만 적습니다. 기본 관례: `REG_<SLUG>_LOGIN_ID` · `REG_<SLUG>_LOGIN_PASSWORD` · `REG_<SLUG>_LOGIN_BIRTH` (예: 삼성화재 = `samsung` → `REG_SAMSUNG_LOGIN_ID`). KB 기본값은 기존 `KB_LOGIN_*`.
- 슬롯은 `slots`(배열) 또는 `slotsPath`(JSON 파일)로 보험사별 지정. **손해보험 11곳**(KB·NH농협·DB·라이나·롯데·메리츠·삼성·하나·한화·현대·흥국)은 실측 슬롯이 내장돼 있고, 예시 설정이 가리키는 `flows/*.slots.json` 10개 파일도 그대로 커밋돼 있습니다(로컬 녹화 `flows/*.flow.json` 은 gitignored).
- **공식 접수 FAX**는 `src/shared/insurance/registrationConsentFax.ts` 하나만 씁니다(화이트리스트 8곳 — KB·NH농협·DB·라이나·롯데·삼성·하나·흥국). 메리츠화재·한화손해보험·현대해상 3곳은 FAX 미확인으로 화이트리스트에서 빠져 자동 채움·PDF 저장만 됩니다(`autoFax: true` 로 켜도 발송 불가).

### 새 보험사(예: 삼성화재) 추가 — 3줄
1. `insurers.config.json` 의 `insurers[]` 에 `{ "key": "삼성손해", "enabled": true, "flowPath": "./flows/samsung.flow.json", "slotsPath": "./flows/samsung.slots.json", "autoFax": false, "loginIdEnv": "REG_SAMSUNG_LOGIN_ID", "loginPasswordEnv": "REG_SAMSUNG_LOGIN_PASSWORD", "loginBirthEnv": "REG_SAMSUNG_LOGIN_BIRTH" }` 를 넣고 `portalUrl` 도 적습니다.
2. `.env` 에 `REG_SAMSUNG_LOGIN_*` 값을 채우고, `npm run record -- --insurer 삼성손해` 로 1회 화면을 기록해 `flows/samsung.flow.json` 을 만들고, 동의서 빈 양식의 슬롯 좌표를 `flows/samsung.slots.json` 으로 저장합니다.
3. `npm run typecheck && npm run build` 후 `npm run dry` — `out/` 에 `삼성화재고객등록동의서_{이름}_{ts}_DRYRUN.pdf` 가 생기면 파일 저장까지 완료입니다.

---

## 엔팩스(EnFax) 웹 발송 모드

동의서 PDF 를 솔라피(엣지함수) 대신 **이 PC 의 크롬으로 엔팩스(`https://www.enfax.com`)에 로그인해 보내는 모드**입니다.
기본값은 꺼짐(`KB_FAX_MODE=none`)이고, **고객등록 = 엔팩스 자동 발송 모드**(보험사 설정의 `autoFax: true`, `DRY_RUN=false`)와
**보험금 청구 = `enfax_fax_queue` 대기열 감시 발송**(아래 절) 둘 다 이 모드에서 돕니다. `solapi` 는 기존 솔라피 경로 그대로 남아 있습니다.

### 켜는 순서
1. `.env` 에 엔팩스 계정을 적습니다 — `ENFAX_LOGIN_ID`, `ENFAX_LOGIN_PASSWORD`(이 파일에만; 로그·스크린샷에 남지 않음).
   - `ENFAX_SENDER_NUMBER` 는 비워 두면 엔팩스 기본 발신번호 **031-601-8448** 입니다.
   - `ENFAX_CHROME_PROFILE_DIR`(기본 `./.chrome-profile-enfax`)는 KB 로그인 프로필과 분리된 **엔팩스 전용** 크롬 세션 폴더입니다.
2. `.env` 의 `KB_FAX_MODE=enfax` 로 바꾸고, `insurers.config.json` 의 보내려는 보험사만 `"autoFax": true` 로 켭니다(예시 파일은 전부 `false` 그대로).
3. **`DRY_RUN=true` 로 먼저 연습**합니다 — 이 동안에는 엔팩스 로그인·발송을 하지 않고 동의서 PDF·로그만 남깁니다.
4. 첫 실발송 준비가 되면 `DRY_RUN=false` 로 한 번 돌립니다. 기본값 `ENFAX_CONFIRM_BEFORE_SEND=true` 이면 워커가
   받는 곳·문서·제목을 다 채운 뒤 **`[팩스보내기]`를 누르지 않고 멈춰서 기다립니다.**
   열린 엔팩스 크롬 창에서 내용을 눈으로 확인한 뒤 **직접 `[팩스보내기]`를 누르면** 완료 문구를 확인하고 팩스 접수 처리로 이어갑니다.
   보내지 않으려면 워커 창에서 `Ctrl+C` 를 누릅니다(발송하지 않고 취소).
5. 첫 1건이 확실히 나가는 것을 확인한 뒤에만 `.env` 에 `ENFAX_CONFIRM_BEFORE_SEND=false` 를 적어 자동 클릭으로 바꾸세요.

### 꼭 알아 둘 것
- **보안로그인(휴대폰 인증번호)**: 엔팩스가 휴대폰 인증번호를 요구하면 워커 콘솔에 안내가 뜨고 열린 크롬 창에서 사람이 직접 입력할 때까지 기다립니다(기본 5분).
  인증번호·비밀번호는 워커에 입력하지 않고 로그에도 남기지 않습니다. 자주 쓰는 PC 라면 엔팩스 계정 설정에서 보안로그인을 끄거나, 전용 크롬 프로필로 세션을 유지하세요.
  → **폰 문자 자동 입력(OTP 릴레이, 기본 ON)**: 폰 MacroDroid 가 보낸 엔팩스 인증번호 문자를 워커가 열린 창에 자동으로 넣습니다(3분 만료 · 1회 소비). 준비는 **[README-ENFAX-OTP.md](README-ENFAX-OTP.md)** 참고(매크로 트리거 3줄). 문자가 안 오면 예전처럼 직접 입력하면 됩니다.
- **동시 로그인 세션 끊김**: 엔팩스는 같은 아이디를 다른 곳(다른 PC·휴대폰 등)에서 로그인하면 먼저 로그인한 세션이 끊깁니다.
  이 워커는 전용 크롬 프로필(`.chrome-profile-enfax`)로 한 곳에서만 로그인해 두세요. 다른 기기와 번갈아 로그인하면 워커가 다시 로그인을 요구합니다.
- **발신번호 인증**: 기본 `031-601-8448` 외의 번호로 보내려면 엔팩스에서 **발신번호 인증**을 먼저 마쳐야 목록에 나옵니다.
  `ENFAX_SENDER_NUMBER` 가 목록에 없으면 발송하지 않고 실패로 안내합니다. 팩스표지는 사용하지 않고(무료 씨앗 절약) 즉시 발송합니다.
- **요금(팩스 씨앗)**: 실제 발송하면 엔팩스 잔여 씨앗이 장당 차감됩니다. 실패(통화중·번호오류 등)는 환불됩니다.
- **첫 실발송 1건은 꼭 사람이 화면에서 확인**하세요 — 보험사 공식 접수번호(예: KB `0505-136-4943`)로 엔팩스 발송이 실제로 되는지, 잔여 씨앗이 충분한지 확인한 뒤 자동 클릭으로 바꾸는 것을 권합니다.
- **발송 완료 판정**: `[팩스보내기]`를 실제로 누른 **뒤에** 나온 완료 알림·결과 화면만 완료로 봅니다. 완료로 처리하면 저장된 고객 서명이 지워지므로, 확실하지 않으면 완료로 처리하지 않습니다.
  - 누른 기록이 없어도 발송 화면이 바뀌거나 발송 안내가 뜨면 **`발송 확인 필요`** 로 처리합니다(나갔는데 '미발송'으로 남아 또 보내는 일을 막기 위해). 다른 볼일은 팩스를 보낸 뒤에 봐 주세요.
  - `발송 확인 필요`가 되면 오래 기다리지 않습니다 — SJ 앱에서 [나갔음] 또는 [안 나갔음]을 누르면 약 10초 안에, 누르지 않아도 1분 동안 움직임이 없으면 창을 닫고 다음 일로 넘어갑니다.
  - 누른 단추 이름과 바뀐 화면 주소는 `logs/` 에 `엔팩스 창 — …` 으로 남습니다(고객 정보·주소의 `?` 뒤는 남기지 않음).
  - `발송 확인 필요`가 나오면 이미 나갔을 수 있습니다. **다시 보내기 전에** 엔팩스 발송결과에서 먼저 확인하세요.
- **중복 발송 방지(고객등록 동의서)**: `[팩스보내기]`를 누르기 **직전에** '보내는 중' 기록을 SJ 앱 요청 메모(`발송 확인 필요 … (확인번호 …)`)와
  이 PC 의 `.kb-fax-attempts.json` 에 남깁니다. 완료를 확인하지 못했거나, 누른 직후 창·PC 가 꺼졌거나, 접수 표시 저장이 실패하면
  **워커를 다시 켜도, 다른 PC 에서 켜도 같은 서명으로 다시 보내지 않습니다.** 엔팩스 발송결과를 확인한 뒤 SJ 앱 고객등록 관리 카드에서 고르세요.
  - **[나갔음 · 접수로 표시]** — 팩스는 다시 보내지 않고 승인 대기로 넘어갑니다(이어서 자동 고객등록).
  - **[안 나갔음 · 다시 보내기]** — 켜져 있는 워커가 곧 다시 보냅니다(재시작 불필요).
  - 자동 클릭(`ENFAX_CONFIRM_BEFORE_SEND=false`)에서 '보내는 중' 기록을 서버에 저장하지 못하면 `[팩스보내기]`를 누르지 않습니다.
  - 누른 뒤 뜬 알림이 "발송결과를 확인해 주세요"·"처리 중 오류"·"시간 초과"처럼 애매하면 미발송이 아니라 `발송 확인 필요`로 처리합니다.
- **실패하면**: 콘솔 오류와 함께 `logs/enfax-failure-*.png` 스크린샷이 저장됩니다(로그인 화면이면 비밀번호 칸을 비운 뒤 촬영). 원인을 확인한 뒤 다시 실행하면 이미 팩스를 보낸 건은 서버 표시(`consent_faxed_at`)로 건너뜁니다.

---

## 보험금 청구 엔팩스 대기열 (`enfax_fax_queue`)

SJ 앱 **③ 보험금 청구 Step 4** 에서 보험사별 **[📄 모바일팩스용 PDF 저장](무료) 또는 [📠 엔팩스로 보내기]** 중 고르는 2택입니다.
[📠 엔팩스로 보내기]를 누르면(확인 모달 1회: 수신 보험사·팩스번호·파일명) 병합 청구서 PDF 가 비공개 Storage
`claim-fax/{요청자 uid}/enfax/{id}.pdf` 에 올라가고 `enfax_fax_queue` 에 `kind='claim'` · `status='pending'` 으로 등록됩니다.
이 워커(`src/enfaxQueueWorker.ts`)가 `KB_FAX_MODE=enfax` 일 때 같은 확인 주기 안에 그 대기열을 감시합니다.

### 필요한 것 (딱 한 번만)
1. **SQL 1회 실행** — `supabase/migrations/20261224_enfax_fax_queue.sql` 을 Supabase SQL 편집기에서 실행(멱등).
   회원별 격리(`20261224_kb_worker_per_staff.sql`)까지 적용해야 각자 자기 요청만 처리합니다.
   표·RLS·원자적 선점 함수(`enfax_fax_queue_claim`)·마감 함수(`enfax_fax_queue_finish`)가 생깁니다. 아직 실행하지 않으면 화면에는 “대기열이 아직 준비되지 않았습니다” 안내가 뜨고 발송되지 않습니다.
2. `.env` — `KB_FAX_MODE=enfax`, 엔팩스 계정(`ENFAX_LOGIN_ID`·`ENFAX_LOGIN_PASSWORD`), 그리고 **본인** SJ-OS 직원 계정 `SJ_STAFF_PHONE`/`SJ_STAFF_PASSWORD`(자기 요청만 선점 + `claim-fax` 보관함의 내 요청 PDF 읽기).
3. `DRY_RUN=false` — 단, 처음에는 `DRY_RUN=true` 로 먼저 확인하세요. DRY_RUN 에서는 대기열 상태를 바꾸지 않고 pending 건을 `out/` 에 `_DRYRUN.pdf` 로 미리보기만 저장합니다.
4. `ENFAX_CONFIRM_BEFORE_SEND=true`(기본) 이면 보험금 청구 발송도 엔팩스 창에서 사람이 `[팩스보내기]`를 누릅니다(고객등록과 같은 게이트).

### 동작
- `enfax_fax_queue_claim('claim', WORKER_NAME)` — DB 함수가 **pending 1건을 `FOR UPDATE SKIP LOCKED` 로 원자적으로 `processing` 선점**합니다. PC 두 대가 동시에 켜져 있어도 같은 건을 두 번 보내지 않습니다.
- Storage(`claim-fax` 버킷)에서 PDF 를 내려받아 `out/{보험사명}보험금청구서_{고객명}_{ts}.pdf` 로 저장하고 기존 **`src/enfaxSender.ts`** 로 발송합니다(받는 번호는 대기열의 공식 검증 `fax_number`).
- 성공 → `status='sent'` · `sent_at`(서버 시각) · `result_note` / 실패 → `status='failed'` · `result_note`(비밀번호·주민번호·OTP 마스킹, 300자 이내).
- 화면은 4초 간격으로 상태를 다시 읽어 **대기 중 → PC 발송 중 → 발송 완료 / 발송 실패** 배지를 바꿉니다. 대기 중에는 요청자가 `요청 취소` 할 수 있습니다.
- `kind='registration'` 행은 이 대기열에 넣지 않습니다 — 고객등록은 기존 경로(`KB_FAX_MODE=enfax` + `autoFax: true`)가 그대로 맡습니다.
- `solapi`(솔라피 유료 팩스, 장당 과금) UI 는 계속 OFF(`PAID_FAX_UI_ENABLED=false`) 입니다.

### 문제 해결 (대기열)
| 증상 | 해결 |
|---|---|
| “대기열이 아직 준비되지 않았습니다” | `20261224_enfax_fax_queue.sql` 을 Supabase SQL 편집기에서 1회 실행 |
| `선점 실패: … 재직 직원 계정으로 로그인 필요` | `.env` 의 SJ 계정이 비활성(퇴사) 상태입니다. 앱에 로그인할 때 쓰는 재직 직원 계정으로 넣어 주세요 |
| `어느 대기열 건도 안 가져감` | 대기열 선점은 **본인이 요청한 건(requested_by = 내 계정)** 만 합니다. 요청한 사람의 계정으로 로그인한 워커가 켜져 있어야 합니다(`20261224_kb_worker_per_staff.sql` 적용 후) |
| 보내기 요청이 `대기 중` 에서 안 바뀜 | 이 PC 워커가 켜져 있고 `KB_FAX_MODE=enfax`·`DRY_RUN=false` 인지 확인. 다른 PC 의 워커가 가져갔는지도 로그로 확인 |
| `PC 발송 중` 에서 멈춤 (워커가 도중에 꺼짐) | 중복 발송 방지를 위해 자동으로 다시 잡지 않습니다. 엔팩스 발송결과를 확인한 뒤 SQL 편집기에서 그 행만 `update public.enfax_fax_queue set status='pending', claimed_by_worker=null where id='…';` 로 되돌리거나 `status='failed'` 처리 |
| `발송 실패` · `수신 FAX 번호…` | 공식 FAX 가 미확인인 보험사입니다. 화면의 `[PDF 저장]` 으로 저장해 직접 보내세요 |

---

## 팩스 승인 후 고객등록만 (`registerOnly`)

KB 팩스 승인이 확인된 요청은 **동의서 PDF·팩스를 다시 하지 않고** 고객등록 화면만 실행합니다.

1. SJ 앱(고객등록 관리 · 총무 상황판)에서 **승인 대기** 카드의 **[KB 승인됨 · 고객등록 진행]** 을 누릅니다(확인 모달 1회).
   → `customer_registrations.register_requested_at` 이 기록되고 카드에 **`고객등록 진행 대기 중`** 배지가 보입니다.
   → 이미 요청된 요청은 버튼이 사라지고 시각을 바꿔 다시 요청할 수 없습니다(DB 함수도 `coalesce` 로 덮어쓰지 않음).
2. PC 워커를 **registerOnly** 로 실행합니다 — 둘 중 하나:
   - CLI: `node dist\index.js --once --register-only` (또는 `start-kb-worker.ps1 -RegisterOnly`)
   - `kb-flow.json` 에 `"registerOnly": true` 를 넣기(이 흐름은 `downloadConsentPdf` 셀렉터가 없어도 됩니다)
3. 워커는 `consent_faxed_at` 이 있어도 **`register_requested_at` 이 있는 요청만** 진행합니다
   (`consent_faxed_at` 만 있고 `register_requested_at` 이 없으면 지금처럼 '승인 대기'로 보류).
   - 실행 순서: `login → otp → openCustomerRegister → fillCustomer` → **확인 후 Enter (취소: Ctrl+C)** → `submit` (+ `confirm` · `successWait`)
   - `DRY_RUN=true` 이면 사람 확인 없이 최종 제출 클릭을 생략합니다(절대 클릭하지 않음).
   - 완료 표시(`submit.successWait`)까지 통과하면 — 이 설정이 없으면 KB 안내 상자에 `등록 완료`·`저장되었습니다` 같은 **완료 문구가 떠야만** — 기존 `registration_worker_mark_done` 으로 고객 `registered_insurers` 병합 + `status='done'`.
   - **다른 보험사가 함께 있는 요청**(예: KB+삼성)은 요청 전체를 `done` 으로 바꾸지 않고 `registration_worker_mark_partial_done` 으로 이 보험사만 완료 표시(`kb_registered_at`)합니다 — 고객 보험사 병합 · 진행 요청 해제. 워커를 다시 켜도 같은 요청을 중복 등록하지 않고, 화면에는 `✓ KB 고객등록 완료` 배지가 보입니다(남은 보험사는 별도 처리 후 [완료]).
   - 실패·불확실(완료 표시 없음)·사람 확인 취소 시에는 **메모만 남기고 상태를 유지**합니다(다시 하려면 워커를 다시 시작).
4. 필요 SQL(둘 다 멱등):
   - `supabase/migrations/20261225_kb_register_requested_at.sql` — `register_requested_at` 컬럼 · `registration_worker_mark_register_requested` · 진행 상태 조회에 `register_requested_at` 추가.
   - `supabase/migrations/20261225_kb_register_requested_at_partial.sql` — `kb_registered_at` 컬럼 · `registration_worker_mark_partial_done` · 진행 상태 조회에 `kb_registered_at` 추가(위 파일 다음에 실행).

> 동의서 팩스가 실패(예: 엔팩스 사람 확인 10분 초과)하면 요청 메모에 `[KB자동화] 동의서 팩스 미발송(엔팩스) — …`(또는 `발송 확인 필요 — …`)가 남고, SJ 앱 카드에 같은 안내가 보입니다. 저장된 고객 서명이 그대로 남아 있으니 **PC 워커를 다시 실행**(상주 모드면 Ctrl+C 후 다시 시작, 또는 `--once`)하면 다시 보냅니다. SJ 앱에서 **서명을 새로 받으면** 워커를 껐다 켜지 않아도 새 서명으로 다시 처리합니다. `발송 확인 필요`는 이미 나갔을 수 있어 **워커를 다시 켜도 자동으로 다시 보내지 않습니다** — 엔팩스 발송결과를 확인한 뒤 카드의 [나갔음 · 접수로 표시] 또는 [안 나갔음 · 다시 보내기]를 누르세요.

> 기본(일반) 실행에서도 `register_requested_at` 이 기록된 요청은 이 경로로 처리됩니다. `--register-only` / `registerOnly: true` 는 **그 요청들만** 처리하도록 제한합니다(서명만 받은 요청은 보류).
> 단, `KB_AUTO_REGISTER_AFTER_FAX=true`(기본)이면 아래 '원패스 자동 고객등록'이 켜져 있어 팩스 접수(승인 대기) 요청도 스케줄러가 자동으로 고객등록까지 진행합니다.
> 그 제한을 되돌리려면 `.env` 에 `KB_AUTO_REGISTER_AFTER_FAX=false` 를 적으세요.

---

## 팩스 접수 뒤 원패스 자동 고객등록 (`KB_AUTO_REGISTER_AFTER_FAX`)

> **동의서를 보내고 나면 자동으로 고객등록까지** — 사람이 버튼을 누르지 않아도 팩스 → 승인 대기 → 전산입력(고객등록)을 한 번에 이어서 끝냅니다.

`.env` 의 `KB_AUTO_REGISTER_AFTER_FAX` **기본값은 `true`(켜짐)**. `false` 를 명시하면 예전처럼 승인 대기에서 멈추고 [KB 승인됨 · 고객등록 진행] 수동 버튼을 기다립니다.

### 동작 순서

1. **동의서 팩스 성공** → `consent_faxed_at` 기록(승인 대기). 이 순간부터 이 요청은 자동 고객등록 대상입니다.
2. **첫 자동 시도는 팩스 접수 직후 즉시(0초)** → 승인 대기면 **90초 → 2분 → 5분 → 10분 → 20분 → 30분 → 60분**(이후 60분 간격) 백오프로 다시 봅니다 (`KB_AUTO_REGISTER_BACKOFF_SEC`).
3. **매 확인은 registerOnly 흐름 그대로** — 동의서 PDF 출력·팩스 발송 단계를 통째로 건너뜁니다. **`consent_faxed_at` 이 있는 요청의 팩스는 절대 다시 보내지 않습니다(재발송 0).**
4. **KB 아직 승인 전** — 알림창 또는 화면 안 안내 상자(`submit.confirm`)의 문구가 승인 대기 패턴(예: `승인 대기` · `승인 후 고객등록`)이거나 `kb-flow.json` 의 `autoRegister.pendingSelector` 요소가 보이면, 최종 제출을 누르지 않고(제출 직후 거절된 경우 포함) **완료·실패로 닫지 않음** → 메모 `[KB자동화] 동의 승인 대기 중 (재시도 N회 · 다음 확인 HH:mm)` 을 남기고 다음 백오프 예약.
   인증번호(OTP) 문자가 늦은 경우도 고객등록 화면에 들어가기 전이라 같은 백오프로 다시 시도합니다 → 메모 `[KB자동화] 인증번호를 받지 못해 다시 시도합니다 (재시도 N회 · 다음 확인 HH:mm)`.
5. **KB 승인 확인 → 고객등록 성공** → 상태 `done`(고객 보험사 병합) + 메모 `[KB자동화] KB손해보험 고객등록 완료 (동의서 팩스 후 원패스 자동 처리)`.
6. **최대 대기(기본 120분 · `KB_AUTO_REGISTER_MAX_WAIT_MIN`)가 지나거나 되돌릴 수 없는 오류** → 그 요청의 자동 재시도를 멈추고 상태는 `requested` 그대로 둔 채 메모 `[KB자동화] 자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능` 을 남깁니다. 이후 저절로 다시 시도하지 않습니다(무한 반복·KB 계속 두드리기 방지).
   최종 제출은 눌렀는데 완료 안내를 확인하지 못한 경우에는 이미 등록됐을 수 있으므로 완료로 표시하지도 다시 제출하지도 않고 메모 `[KB자동화] 고객등록 결과 확인 필요 — …` 를 남깁니다. KB 화면에서 등록 여부를 먼저 확인하세요.
7. **수동 요청 우선** — SJ 앱에서 **[KB 승인됨 · 고객등록 진행]** 을 누르면(`register_requested_at`) 백오프·최대 대기·종료 상태를 모두 건너뛰고 **즉시** 고객등록을 시도합니다. 같은 수동 요청으로는 다시 두드리지 않고 승인 대기 중이면 백오프로 넘깁니다. 누른 뒤에도 워커가 멈추면(`자동 승인 대기 종료` · `고객등록 결과 확인 필요`) 대표·총무 화면에 단추가 다시 나타나 한 번 더 요청할 수 있습니다.

### 안전 · 주의

- **무인(원패스) 자동 고객등록 시도(`KB_AUTO_REGISTER_AFTER_FAX=true`, 기본)는 최종 제출 직전 사람 확인(Enter) 게이트를 생략합니다.** 팩스 접수 뒤 자동 재시도와 [KB 승인됨 · 고객등록 진행] 수동 요청 모두 같은 원패스 경로라 Enter 로 멈추지 않습니다. 사람이 KB 화면을 보며 Enter 로 확인하려면 `KB_AUTO_REGISTER_AFTER_FAX=false` 로 두고 수동 [KB 승인됨 · 고객등록 진행] + `--register-only` 흐름을 쓰세요. `DRY_RUN=true` 이면 언제든 최종 제출을 절대 누르지 않습니다.
- **`DRY_RUN=true`** 이면 자동 시도도 KB 포털에 접속하지 않고 `[DRY_RUN] 자동 고객등록 예정 — …` 로그만 남깁니다(상태 파일·메모 변경 없음).
- 재시도 상태는 `workers/kb-automation/.kb-auto-register-state.json`(로컬 PC 전용 · `.gitignore`)에 **시도 횟수·시각만** 저장합니다(개인정보 없음). 워커를 껐다 켜도 이어서 세고, 이 파일이 없거나 깨졌어도 `consent_faxed_at` 경과로 첫 확인·최대 대기를 다시 계산합니다.
- **새 SQL 마이그레이션은 없습니다** — 기존 `consent_faxed_at` · `register_requested_at` · `kb_registered_at` 컬럼만 씁니다.
- 같은 요청에 다른 보험사가 섞여 KB 등록만 이미 끝난 요청(`kb_registered_at`)은 다시 등록하지 않습니다.

### kb-flow.json — 승인 전 상태 감지 (선택)

KB 화면이 승인 전 상태를 따로 보여 주면 `kb-flow.json` 에 적어 두면 더 정확합니다(없어도 알림창 문구로 판별):

```json
"autoRegister": {
  "pendingSelector": "text=동의서 승인 대기",
  "pendingTextPattern": "승인\\s*대기|승인\\s*후\\s*(고객)?\\s*등록",
  "frameUrlIncludes": "nsales.kbinsure.co.kr"
}
```

- `pendingSelector`: 이 요소가 보이면 동의 승인이 아직 안 된 것으로 보고 제출하지 않고 '승인 대기'로 돌려 백오프합니다.
- `pendingTextPattern`: 승인 대기로 볼 알림창 문구 정규식(기본 패턴에 더함).

### 환경변수

| 이름 | 기본값 | 설명 |
|---|---|---|
| `KB_AUTO_REGISTER_AFTER_FAX` | `true` | `true`=원패스 자동 고객등록(팩스 → 승인 대기 → 고객등록). `false`=예전 수동 게이트 |
| `KB_AUTO_REGISTER_MAX_WAIT_MIN` | `120` | 최대 대기(분) — 동의서 팩스 접수 시각부터. 넘으면 자동 재시도 종료 |
| `KB_AUTO_REGISTER_BACKOFF_SEC` | `0,90,120,300,600,1200,1800,3600` | 첫 시도(0=팩스 직후 즉시)부터 차례로 적용할 확인·재시도 간격(초) |
| `KB_AUTO_REGISTER_STATE_PATH` | `./.kb-auto-register-state.json` | 재시도 상태 파일(로컬 · gitignore) |

---

## KB 보장분석 자동 받기 (`flows/kb-analysis.flow.json`)

전체 계획은 [`AUTOMATION_DESIGN.md`](./AUTOMATION_DESIGN.md)에 있습니다.

- KB 고객등록이 끝나거나 `보장분석표` 화면에서 **[KB에서 자동으로 받기]** 를 누르면 작업(`coverage_analysis_jobs`)이 1건 생깁니다.
- 워커가 KB에 로그인해 화면의 이름이 그 고객인지 확인한 뒤 PDF를 받고, 증권별로 읽어 `보장분석표`의 저장된 분석에 넣습니다.
- **`flows/kb-analysis.flow.json` 이 없으면 꺼져 있습니다**(시작 로그에 `[보장분석] 꺼짐`). 단추도 보이지 않고 고객등록은 그대로 돕니다.
- `DRY_RUN=true` 면 KB에 접속하지 않고 할 일만 로그에 적습니다.

켜는 순서: `record-screen.bat` 더블클릭 → 1번(KB 보장분석) → 가린 글을 클로드 코드에 붙여 넣어 아래 모양의 파일을 만듭니다. 셀렉터는 추측하지 않고 기록한 것만 적습니다.

```json
{
  "version": 1,
  "insurerKey": "kb손해",
  "frameUrlIncludes": "nsales.kbinsure.co.kr",
  "steps": [
    { "click": "#보장분석-메뉴" },
    { "fill": "rrnFront", "into": "#주민번호-앞칸" },
    { "click": "#조회-버튼" },
    { "verifyCustomer": "#고객이름이-보이는-자리" }
  ],
  "pdf": { "click": "#출력-버튼", "manualSave": true }
}
```

- `steps` 한 줄에는 `click` · `fill`+`into` · `waitFor` · `verifyCustomer` 중 하나만 적습니다. 가끔만 뜨는 안내 닫기는 `"optional": true` 를 붙입니다.
- `verifyCustomer` 는 반드시 1개 이상 있어야 합니다. 다른 고객의 보장분석을 붙이는 것을 막는 확인입니다.
- `pdf` 에는 동의서와 같은 설정(`manualSave` · `closeClicks` · `fileNameContains` · `timeoutMs`)을 쓸 수 있습니다.

## 클로드 코드 복붙용 1줄 프롬프트 (윈도우 PC 세팅)

> `sj-os 저장소의 workers/kb-automation/README.md 를 읽고, 이 윈도우 PC에서 KB손보 자동화 워커를 세팅해줘. workers/kb-automation 에서 npm install·npm run build 하고, .env 를 채운 뒤(내가 값을 알려주면) npm run record 로 kb-flow.json 만들기까지 도와줘. DRY_RUN 은 true 로 유지하고 npm run dry 로 시험 실행까지 해줘.`

---

## `kb-flow.json` 구조

모든 셀렉터는 **문자열 1개 또는 문자열 배열**(앞에서부터 첫 번째 보이는 것 사용). `frameUrlIncludes` 가 있으면 URL에 그 문자열이 포함되거나 **이름이 같은** iframe 안에서만 찾습니다. 인증 팝업처럼 새로 열린 창도 함께 찾습니다.
`beforeClicks`·`closeClicks` 는 **차례로 누를 셀렉터 목록**입니다(배열 한 칸 = 클릭 한 번).

> 🔒 **`"dryRunOnly": true`** 이면 `DRY_RUN=false` 실행을 거부합니다. 고객 서명이 들어간 시험 PDF(`out/`)를 눈으로 확인한 뒤,
> 실제 팩스를 보내기로 결정했을 때만 `false` 로 바꾸세요. 거부하면 워커는 설정 오류(종료 코드 2)로 끝나고, `start-kb-worker.bat` 은 이유를 보여 주며 멈춥니다.

| 단계 | 필수 키 | 설명 |
|---|---|---|
| `login` | `id` · `password` · `submit` (선택 `birth` · `successWait`) | 아이디·비밀번호는 `.env` 의 `KB_LOGIN_ID`·`KB_LOGIN_PASSWORD` 를 씁니다. 로그인 화면이 안 보이면 저장된 Chrome 세션으로 이미 로그인된 것으로 보고 넘어갑니다. |
| `registerOnly` | (최상위, 선택) `true` | 이 흐름은 팩스 승인 후 고객등록만 — `downloadConsentPdf` 를 건너뛰고 `login → otp → openCustomerRegister → fillCustomer → (Enter 확인) → submit` 만 실행합니다. `downloadConsentPdf` 셀렉터는 없어도 됩니다. CLI `--register-only` 와 같은 효과입니다. |
| `autoRegister` | (최상위, 선택) `pendingSelector` · `pendingTextPattern` · `frameUrlIncludes` | 팩스 접수 뒤 자동 고객등록(원패스)의 **승인 전 상태 감지**. `pendingSelector` 가 보이거나 알림창 문구가 `pendingTextPattern`/기본 패턴에 맞으면 최종 제출 없이 '동의 승인 대기'로 돌려 백오프합니다. |
| `otp` | `input` · `submit` (선택 `beforeClicks` · `requestButton` · `successWait`) | `otp_codes` 에서 요청 직전 시각 이후·`expires_at > now` 인 최신 OTP 를 읽어 입력합니다. 6칸 분할 입력은 `input` 에 셀렉터 6개를 배열로 적으면 한 칸에 한 자리씩 넣습니다. |
| `openCustomerRegister` | `click` (선택 `waitFor`) | 고객등록 메뉴 클릭. |
| `fillCustomer` | `fields.name` 또는 `fields.rrnFull` + 채울 칸 `fields.<키>` (선택 `beforeClicks`) | 키: `name` `rrnFront` `rrnBack` `rrnFull` `phone` `phone1` `phone2` `phone3` `zip` `address` `addressDetail` `email` `emailId` `emailDomain`. SJ-OS 고객 카드의 성명·주민번호·휴대폰·주소에서 자동 분해해 채웁니다. |
| `downloadConsentPdf` | `click` (선택 `fileNameContains`, `timeoutMs`, `beforeRegister`, `beforeClicks`, `fields`, `manualSave`, `manualSaveTimeoutMs`, `closeClicks`) | 클릭 후 Playwright 다운로드를 받아 `downloads/` 에 저장. 다운로드 이벤트가 없으면 `downloads/`(감시 폴더)에서 새 PDF 를 찾습니다. `beforeRegister: true` 면 고객등록 전에 동의서·팩스까지만 하고 끝냅니다(KB 승인 뒤 등록). `manualSave: true` 면 동의서가 별도 프로그램에서 열리는 화면으로 보고, PDF 로 `downloads/` 에 저장될 때까지(기본 5분) 기다립니다. 저장은 워커가 자동으로 하고, 안 되면 사람이 합니다(아래 '동의서 자동 저장'). 주민번호를 넣은 뒤 **이름 칸이 비어 있으면**(보험사에 처음인 고객) SJ-OS 의 성명을 넣고, 보험사가 띄운 이름은 바꾸지 않습니다. 이름 칸은 같은 팝업에서 이름표(고객명·성명·이름)나 id(`…CustNm`)로 찾고, 못 찾으면 `fields.name` 에 셀렉터를 적습니다. |
| `submit` | `click` (선택 `confirm`, `successWait`) | **`DRY_RUN=true` 이면 절대 실행하지 않습니다.** `confirm` 은 제출 뒤 뜨는 안내 상자의 [확인] 버튼 — 누르기 전에 문구를 읽어 승인 전 거절·완료를 구분합니다. `successWait` 이 없으면 완료 문구를 본 경우에만 완료로 처리합니다. |

### 동의서 자동 저장 (오즈 리포트 뷰어)

KB [출력]을 누르면 동의서가 크롬이 아니라 **오즈 리포트 뷰어** 창으로 열립니다. 워커가 그 창에서 `Ctrl+S` → 저장 경로 입력 → [확인]을 대신 누르고 창을 닫습니다.

- [출력] 뒤에 **새로 뜬 창만** 저장합니다. 전에 열어 둔 동의서 창은 건드리지 않습니다.
- 저장 창의 파일 형식이 PDF 가 아니면 PDF 로 바꾼 뒤 저장합니다. PDF 를 고르지 못하면 `저장 창의 목록: …` 을 로그에 남깁니다.
- 저장하는 10초 남짓은 마우스·키보드를 쓰지 말아 주세요. 화면이 잠겨 있으면 저장할 수 없습니다.
- 실패하면 `자동 저장을 하지 못했습니다 — (이유)` 가 나오고 창은 그대로 남습니다. **창 안의 고객 이름을 확인하고** 직접 저장하면 이어서 진행합니다.
- 항상 직접 저장하려면 `.env` 에 `KB_AUTO_SAVE_PDF=false` 를 적습니다.
- 창 조작은 `scripts/oz-save.ps1` 이 하며, 윈도우 기본 PowerShell 만 씁니다(추가 설치 없음).

예시 파일: [`kb-flow.example.json`](./kb-flow.example.json)

---

## 동작 자세히

- **대기 감지** — `customer_registrations` 에서 `status='requested'` + 보험사 정규화 키 `kb손해` (KB손해보험·KB손보). KB라이프·KB생명은 제외.
- **OTP** — SJ-OS `otp_codes` 를 2초 간격으로 조회. `expires_at > now` 이고 요청 시각 이후에 수신된 최신 1건만 사용. OTP 값은 로그에 남기지 않음.
- **13슬롯 자동 채움** — 앱의 실측 좌표(`registrationConsentDefaults.ts`)와 항목 생성(`registrationConsentForm.ts`)을 **그대로 재사용**해 Node(`pdf-lib`)에서 동일하게 그립니다.
  - 1쪽 V체크 3 · 2쪽 V체크 4 · 3쪽 V체크 2 (동의함 9곳)
  - 3쪽 작성일 `YY` `MM` `DD` 3칸
  - 3쪽 서명(인) 1칸
- **고객 서명** — `registration_pre_consents` 에서 그 요청의 동의 항목·서명을 읽어, **고객이 동의한 항목만** V체크하고 서명한 날짜를 작성일로 씁니다.
  - 서명이 없는 요청은 시험·실전 모두 KB 에 접속하지 않고 기다렸다가, 서명이 들어오면 다음 확인 때 바로 진행합니다.
  - **서명은 받은 그날에만 씁니다**(한국시간). 동의서는 처리하는 날 발급되므로, 날짜가 지난 서명은 쓰지 않고 다시 서명받을 때까지 기다립니다.
  - 서명받은 뒤 고객 이름이 바뀌었으면 쓰지 않습니다(다시 받아야 합니다).
  - 팩스 접수가 끝나면 서버에 저장된 서명을 지웁니다. 팩스로 보낸 PDF 사본(서명 포함)은 `claim-fax` 보관함에, 완성 PDF 는 이 PC 의 `out/` 에 남습니다.
- **팩스** — `KB_FAX_MODE` 로 길을 나눕니다(기본 `none` = 발송 안 함).
  - `solapi`: `send-claim-fax` 엣지 함수에 **고정 대상 `KB손해보험 고객등록동의서`** 로만 호출합니다. 목적지 번호는 보내지 않고 서버가 공유 화이트리스트(`registrationConsentFax.ts`)로 **0505-136-4943** 을 정합니다.
  - `enfax`: 위 [엔팩스(EnFax) 웹 발송 모드](#엔팩스enfax-웹-발송-모드) 참고 — PC 크롬으로 `www.enfax.com` 발송 화면을 채우고 (기본) 사람이 확인 후 `[팩스보내기]`를 누릅니다. 공식 접수 FAX 번호를 확인한 보험사만 보냅니다.
  - 같은 확인 주기 안에 [보험금 청구 엔팩스 대기열](#보험금-청구-엔팩스-대기열-enfax_fax_queue) 도 감시합니다 (`enfaxQueueWorker.ts`, `kind='claim'`).
- **팩스 접수 뒤** — `beforeRegister: true` 흐름은 요청을 'KB 승인 대기'로 표시하고 끝냅니다.
  - `KB_AUTO_REGISTER_AFTER_FAX=true`(기본)이면 같은 워커가 **원패스 자동 고객등록**을 이어서 합니다: 팩스 접수 직후 즉시 첫 시도 → 승인 대기면 90초부터 백오프(90초·2분·5분·10분 …)로 다시 확인해 KB 승인이 확인되면 동의서 PDF·팩스 없이 고객등록만 실행(registerOnly) → 완료 처리. 승인 전이면 `동의 승인 대기 중 (재시도 N회 · 다음 확인 HH:mm)` 메모를 남기고 다음 백오프 예약, 최대 대기(기본 120분) 또는 되돌릴 수 없는 오류면 `자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능` 메모와 함께 멈춥니다. 위 [팩스 접수 뒤 원패스 자동 고객등록](#팩스-접수-뒤-원패스-자동-고객등록-kb_auto_register_after_fax).
  - `KB_AUTO_REGISTER_AFTER_FAX=false`(명시)이면 예전처럼 승인 대기에서 멈추고, SJ 앱 **[KB 승인됨 · 고객등록 진행]** 으로 `register_requested_at` 을 기록해 `--register-only` 실행으로 고객등록합니다(이때는 `REGISTER_CONFIRM_BEFORE_SUBMIT=true` 면 **확인 후 Enter**).
  그 외 흐름은 최종 제출 + 팩스 접수 성공 시 `registered_insurers` 에 KB손해보험을 병합하고 요청 상태를 `done` 으로 바꿉니다
  (같은 요청에 다른 보험사가 섞여 있으면 완료 메모만 남깁니다).

## 문제 해결

| 증상 | 해결 |
|---|---|
| 창 제목이 `설정 오류로 멈춤` (종료 코드 2) | 창의 `[멈춘 이유]` 대로 `.env`·`kb-flow.json`·`insurers.config.json` 을 고친 뒤 `start-kb-worker.bat` 을 다시 더블클릭 |
| `kb-flow.json 이 아직 없습니다` | 3단계 `npm run record` → 클로드 코드로 `kb-flow.json` 변환 |
| 로그인 화면 셀렉터를 못 찾음 | `.env` 의 `KB_LOGIN_ID`·`KB_LOGIN_PASSWORD` 확인, 또는 `kb-flow.json` 의 `login.*` 셀렉터 재기록 |
| OTP 가 수신되지 않음 | 폰 OTP 포워더 앱 상태 확인(3분 만료). `OTP_TIMEOUT_MS` 안에 못 받으면 실패로 기록 |
| 동의서 PDF 다운로드 실패 | KB 화면이 PDF 를 새 창에서 여는 방식이면 다운로드로 저장되게 설정하거나 `downloadConsentPdf.fileNameContains` 확인 |
| MiAgent·등록PC 확인 실패 | KB스마트비서는 **등록된 PC**에서만 됩니다. `KB_BROWSER_CHANNEL=chrome`, `KB_HEADLESS=false` 유지 |
| `보험사 화면 로딩이 90초 안에 끝나지 않았습니다` 메모 | 보험사 화면의 '로딩 중' 표시가 걷히지 않아 버튼을 **누르기 전에** 멈춘 것입니다. 15초가 넘는 로딩은 최대 90초까지 스스로 기다립니다. 보험사 사이트가 정상인지 보고 워커를 다시 켜면 처음부터 다시 시도합니다 |
| `보험사 화면이 …초 안에 반응하지 않았습니다 (대상: … · 가린 것: …)` 메모 | 로딩이 아닌 안내창 등이 버튼을 가렸거나 버튼이 눌리지 않는 상태입니다. `가린 것` 에 적힌 창을 KB 크롬 창에서 확인하세요. 자세한 기록은 `worker.log` 에 있습니다 |
| `KB손해보험 안내 — … 주민번호·고객명을 확인…` | (`kb-flow.json` 에 `submit.confirm` 을 적어 둔 경우에만 안내 문구를 읽습니다) 한 번은 자동으로 다시 입력합니다. 그래도 뜨면 KB 크롬 창에서 직접 입력하고 [출력] → PDF 저장(이어서 진행). SJ 앱의 이름·주민번호가 맞는지도 확인 |
| `동의서 출력 화면에서 이름 칸을 찾지 못했습니다 — 보이는 칸: …` | KB 크롬 창에서 이름을 직접 입력하고 [출력] → 이어서 진행. `보이는 칸` 목록에서 고객명 칸의 id 끝부분을 골라 `kb-flow.json` 의 `downloadConsentPdf.fields.name` 에 `[id*="POPUP_CU01_0109P"][id$="_끝부분"]` 으로 적으면 다음부터 자동 입력 |
| `이 PC('…')는 쉽니다` | 다른 PC 에서 워커를 켠 것입니다. 이 PC 에서 다시 쓰려면 `Ctrl+C` 로 끄고 다시 켜기 |
| `겹침 방지 표시를 확인하지 못했습니다` | 인터넷 연결과 `.env` 의 SJ 계정이 대표·관리자인지 확인. 그동안 다른 PC 의 워커는 꺼 두기 |
| `고객 서명 대기` 만 나오고 진행하지 않음 | SJ 앱 고객등록 현황에서 `일괄 동의서 서명 받기`(단일 보험사는 `KB손해보험 고객 서명 받기`)로 먼저 서명을 받기 |
| `서명한 날(…)이 오늘과 달라 다시 서명받아야 합니다` | SJ 앱 `고객등록 관리`(대표·총무)에서 `서명 지우고 다시 받기` → 오늘 다시 서명받으면 바로 진행 |
| `승인을 기다리는 중입니다` 만 나오고 진행하지 않음 | `KB_AUTO_REGISTER_AFTER_FAX=false` 인지 확인(기본 `true` 면 팩스 접수 직후 즉시부터 자동으로 다시 확인). 수동으로 하려면 SJ 앱 승인 대기 카드의 **[KB 승인됨 · 고객등록 진행]** 을 누른 뒤 `--register-only`(또는 `registerOnly: true`)로 워커를 실행. `20261225_kb_register_requested_at.sql` 적용도 확인 |
| `동의 승인 대기 중 (재시도 N회 · 다음 확인 HH:mm)` 메모 | 정상 대기입니다 — KB 승인이 아직 확인되지 않아 다음 확인 시각을 다시 예약한 상태입니다. 워커를 켜 두면 승인 뒤 자동으로 고객등록합니다 |
| `자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능` 메모 | 최대 대기(`KB_AUTO_REGISTER_MAX_WAIT_MIN`, 기본 120분)가 지났거나 되돌릴 수 없는 오류가 있었습니다. KB 승인을 확인했으면 SJ 앱 **[KB 승인됨 · 고객등록 진행]** 을 누르면 백오프 없이 바로 다시 시도합니다 |
| KB 가 `신용정보활용동의서(II) 미동의자` 라고 안내함 | 팩스로 보낸 동의가 아직 KB 에 반영되지 않은 상태입니다. 실패가 아니라 `동의 승인 대기 중` 으로 두고 정해진 간격으로 다시 시도합니다(팩스 재발송 없음 · 최대 `KB_AUTO_REGISTER_MAX_WAIT_MIN`분) |
| `고객등록 결과 확인 필요` 메모가 남음 | [저장]은 눌렀지만 완료 안내를 확인하지 못했습니다. 워커를 다시 켜도, **다른 PC 에서 켜도** 자동으로 다시 저장하지 않습니다. KB 화면에서 확인해 등록돼 있으면 SJ 앱에서 [완료]를, 안 돼 있으면 [KB 승인됨 · 고객등록 진행]을 누르세요 |
| `KB 화면이 열리지 않아 다시 시도합니다` 메모가 남음 | KB 사이트가 세 번 접속해도 열리지 않은 상태입니다. 그대로 두면 적힌 시각에 처음부터 다시 합니다. 계속되면 이 PC 크롬에서 KB 사이트가 열리는지 확인하세요 |
| `동의서 팩스 미발송` / `발송 확인 필요` 메모가 남음 | 사람 확인 대기 10분 초과 등으로 팩스가 안 나간 상태입니다. 저장된 서명은 그대로 있으니 PC 워커를 다시 실행(Ctrl+C 후 재시작 또는 `--once`)하세요. `발송 확인 필요`는 이미 나갔을 수 있는 경우라 자동으로 다시 보내지 않습니다 — 엔팩스 발송결과를 확인한 뒤 SJ 앱 카드에서 [나갔음 · 접수로 표시] 또는 [안 나갔음 · 다시 보내기]를 누르세요 |
| `확인 후 Enter (취소: Ctrl+C)` 에서 멈춤 | 정상입니다 — KB 창의 고객 정보를 확인하고 cmd 창에서 **Enter**. 취소하려면 `Ctrl+C`(제출 안 함) |

## 폴더 설명

```
workers/kb-automation/
  src/config.ts          env 로드 · DRY_RUN(기본 true) · 폴링 간격 · 경로 설정
  src/logger.ts          모든 로그를 거치는 민감값 마스커 (주민번호·비밀번호·OTP·서명)
  src/sjClient.ts        Supabase — KB 대기 조회 · OTP 대기 · 솔라피 팩스 · 상태 처리
  src/workerLease.ts     겹침 방지 — 두 대가 켜져도 나중에 켠 한 대만 일함
  src/customerValues.ts  고객 정보 → 화면 입력 필드 분해 (주민번호 앞/뒤 등)
  src/pdfStamp.ts        13슬롯 동의서 PDF 채움 (pdf-lib, 앱 실측 좌표 재사용)
  src/kbClick.ts         보험사 화면 로딩이 끝날 때까지 기다렸다가 누르기
  src/kbFlow.ts          kb-flow.json 로딩·검증
  src/kbRunner.ts        Playwright 실행기 (login→otp→열기→입력→다운로드→제출)
  src/record.ts          npm run record (playwright codegen 1회 기록) · --menu 는 record-screen.bat 용
  src/recordMask.ts      화면 기록에서 이름·입력값·긴 숫자 가리기
  src/analysisFlow.ts    KB 보장분석 화면 순서(flows/kb-analysis.flow.json) 읽기·검증
  src/coverageAnalysis.ts KB 보장분석 자동 받기 — 작업 고르기 · PDF 받기 · 담보 읽기 · 저장
  src/coverageAnalysisStore.ts 보장분석 작업표 · 판독 서버 · 저장된 분석과 주고받기
  src/faxGate.ts         팩스 발송 가드 (KB_FAX_MODE none/solapi/enfax · autoFax · DRY_RUN)
  src/enfaxSender.ts     엔팩스(www.enfax.com) 웹 발송 — Playwright 로그인·폼 입력·사람 확인 게이트
  src/faxAttempts.ts     동의서 팩스 '보내는 중' 기록(이 PC) — 중복 발송 방지
  src/enfaxQueueWorker.ts 보험금 청구 엔팩스 대기열(enfax_fax_queue · kind='claim') 원자적 선점·발송·마감
  src/index.ts           메인 워커 루프 (--watch / --once / --dry-run / --register-only)
  src/autoRegister.ts    팩스 접수 뒤 원패스 자동 고객등록 스케줄러(백오프·최대 대기·승인 대기 판별·상태 파일)
  kb-flow.example.json   kb-flow.json 구조 예시
  start-kb-worker.ps1    윈도우 더블클릭 실행 스크립트
  start-kb-worker.bat    원클릭 시작 — git pull·필요 시 install/build·중복 실행 방지·worker.log·10초 자동 재시작(설정 오류면 이유를 보여 주고 멈춤)
  record-screen.bat      더블클릭 화면 기록 — 번호로 화면 선택, 가린 글이 메모장으로 열림
  install-autostart.bat  한 번 더블클릭 — 시작 폴더 바로가기(최소화) 설치 + 바로 시작
  README-AUTOSTART.md    자동 시작 설치·확인(worker.log)·끄기 3줄 안내
```
