# KB손해보험 고객등록 로컬 자동 입력기 — 사용 가이드 (윈도우 PC)

> **한 줄 요약:** SJ INVEST 데스크톱 앱에서 KB스마트비서를 열어 직접 로그인한 뒤, 고객등록 화면에서 버튼 한 번 누르면
> **성명·주민등록번호(앞6/뒤7)·휴대폰·우편번호/주소·이메일·동의 체크만 자동으로 채워 줍니다.**
> **최종 [저장/등록/제출] 버튼은 절대 자동 클릭하지 않습니다** — 세종님이 화면을 확인한 뒤 직접 누릅니다.

---

## 왜 이 방식인가요?

| 항목 | 내용 |
|---|---|
| KB GA 포털 | `https://nsales.kbinsure.co.kr/eus/ch/ch_index.jsp` (KB스마트비서 GA/교차 전용) |
| 필수 보안 | **MiAgent** 보안 프로그램 + **등록PC 확인** → 등록된 본인 윈도우 PC에서만 로그인 가능 |
| 그래서 | 로그인·인증서 입력은 **자동화하지 않습니다** (설계사가 직접 로그인). 로그인 **이후** 화면의 입력칸만 채웁니다. |
| 셀렉터 | 실제 전산 화면의 칸 이름은 로그인 전에는 볼 수 없으므로 **추측하지 않습니다.** 라벨 기반 자동 매칭 + **1회 추출한 `kb-selectors.json`** 우선 적용 |

### 안전 원칙 (코드·테스트로 강제)

1. **최종 저장/등록/제출 버튼 자동 클릭 금지** — 주입 스크립트에 `.click()`·`.submit()` 이 아예 없고, 버튼 셀렉터가 잡히면
   `blocked` 로 기록만 합니다. 결과 보고에도 `submitted: false` 가 박힙니다.
2. **주민등록번호·비밀번호는 메모리 전용** — 로그·파일·DB·localStorage/sessionStorage·네트워크 어디에도 쓰지 않습니다.
   KB 창의 세션도 `persist:` 없는 **메모리 파티션**이라 앱을 끄면 쿠키가 사라집니다.
3. **셀렉터 추출은 구조만** — input/select/textarea 의 라벨·name·id·type·maxlength 만 읽습니다. `value`·체크상태는 읽지 않습니다.
4. KB 창에는 preload 없음 · `contextIsolation` · `sandbox` · `nodeIntegration off`, 외부 이동/팝업은 https 만.

---

## 초간단 5단계 (윈도우 PC)

### 0) 준비
- 이 기능이 들어간 **SJ INVEST 데스크톱 앱** 최신 빌드(업데이트 알림 → 재시작).
- KB스마트비서에 로그인할 수 있는 본인 PC (**MiAgent 설치 + 등록PC** 상태).

### 1) 고객등록 현황에서 KB 카드 찾기
SJ INVEST 앱 → **고객등록 관리(고객등록 현황)** → 직원이 요청한 대기 카드 중 **KB손해보험**이 포함된 카드에
**`[KB손보 자동 입력 준비]`** 버튼이 생깁니다. 눌러서 패널을 펼칩니다.

### 2) `[① KB스마트비서 열기]` → **직접 로그인**
- SJ INVEST 안에 KB 전용 창이 열립니다. 공동인증서/아이디로 **세종님이 직접 로그인**하세요.
- 로그인 후 **고객등록 화면**으로 이동해 둡니다 (화면은 그대로 두세요).

### 3) (처음 한 번만) `[③ 화면 셀렉터 추출·저장]`
- KB 전산 화면의 입력칸 구조를 읽어 `kb-selectors.json` 을 자동으로 저장합니다.
- 이제부터는 같은 화면에서 라벨이 애매한 칸도 정확히 찾습니다.
- 만약 SJ-OS 창에서 MiAgent 가 인식되지 않아 KB 전산이 열리지 않는다면 → 아래 **"Chrome/Edge 콘솔 스니펫"** 으로
  구조만 먼저 추출해서 패널의 **고급: kb-selectors.json** 칸에 붙여넣고 `[설정 저장]` 해 두세요.

### 4) `[② 자동 입력 실행]`
- 열려 있는 KB 창의 **모든 프레임(iframe 포함)** 에서 다음 칸을 찾아 채웁니다:
  `성명 · 주민등록번호 앞6/뒤7(또는 13자리 한 칸) · 휴대폰(한 칸 또는 3칸) · 우편번호 · 주소 · 상세주소 · 이메일(한 칸 또는 아이디/도메인) · 동의 체크`
- 결과 박스에 **어떤 라벨의 칸을 채웠는지**가 나옵니다 (값은 표시하지 않음).
  - `kb-selectors.json` 으로 찾은 칸 → `(kb-selectors.json)`
  - 라벨로 추측해 찾은 칸 → `(라벨 매칭)` ← 화면에서 꼭 확인!
- 이미 값이 있는 칸은 덮어쓰지 않습니다 (`overwrite: true` 옵션은 개발용).

### 5) 화면 확인 → **등록/저장 버튼은 직접 클릭** → `[완료]`
- KB 화면에서 고객 정보(특히 주민번호·연락처·주소)를 눈으로 확인합니다.
- 이상 있으면 그 칸만 직접 고치면 됩니다.
- 확인 후 KB 화면의 **등록/저장** 버튼을 **직접 클릭**하고, SJ INVEST 고객등록 현황에서 `[완료]` 를 누릅니다.

---

## Chrome/Edge 콘솔 스니펫 (1회 추출 · 대안)

KB 전산이 SJ INVEST 내장 창에서 안 열릴 때(또는 미리 셀렉터만 만들어 둘 때):

1. **크롬/엣지**로 KB스마트비서 로그인 → 고객등록 화면 → `F12` → **Console** 탭.
2. 패널의 `[콘솔 스니펫 복사]` (또는 아래 CLI `--print-snippet`) 로 복사한 **1줄**을 콘솔에 붙여넣고 Enter.
3. 필드 구조 JSON 이 출력되고 **클립보드에 복사**됩니다 (개인정보 값 없음).
4. SJ INVEST 패널 → `고급: kb-selectors.json 열기` → 붙여넣기 → `[설정 저장]`.
   (또는 리포지토리에서 CLI 로 변환 — 아래 참고)

> 다른 출처 iframe 안의 칸이 있으면 콘솔 상단의 프레임 선택(드롭다운)에서 그 프레임을 고르고 같은 스니펫을 한 번 더 실행합니다.

### CLI 도우미

```bash
# 1) 콘솔 1줄 스니펫 출력
node scripts/kb-auto-register/inspect-kb-form.mjs --print-snippet

# 2) 콘솔에서 복사한 JSON 을 kb-raw.json 으로 저장한 뒤 → kb-selectors.json 변환
node scripts/kb-auto-register/inspect-kb-form.mjs kb-raw.json --out kb-selectors.json

# 3) (선택) SJ INVEST 데스크톱 앱 userData 폴더에 바로 설치
node scripts/kb-auto-register/inspect-kb-form.mjs kb-raw.json --install
```

- Windows 기본 설치 경로: `%APPDATA%\sj-ai-company\kb-auto-register\kb-selectors.json`
- 앱 패널의 상태줄에 현재 `kb-selectors.json` 경로가 그대로 표시됩니다.

---

## `kb-selectors.json` 직접 지정 (매핑이 애매할 때)

추출 결과는 아래 형태입니다. `fields` 의 키는 논리 필드, 값은 CSS 셀렉터 배열(페이지마다 `querySelectorAll` 로 찾음).

```json
{
  "version": 1,
  "insurer": "KB손해보험",
  "updatedAt": "2026-12-23T11:30:00.000Z",
  "fields": {
    "name": ["#custName"],
    "rrnFront": ["#custRrn1"],
    "rrnBack": ["#custRrn2"],
    "phone": ["input[name=\"hpNo\"]"],
    "zip": ["#postNo"],
    "address": ["#addr1"],
    "email": ["#email"],
    "consent": ["#agree1"]
  }
}
```

| 키 | 뜻 | 라벨 예시 (자동 매칭 규칙) |
|---|---|---|
| `name` | 성명 | 성명 · 고객명 · 이름 · 계약자명 · 가입자명 (`name`) |
| `rrnFront` / `rrnBack` | 주민번호 앞 6 / 뒤 7 | 주민등록번호 · 주민번호 · 실명번호 · `rrn` · `jumin` (2칸이면 maxlength 6/7 로 순서 판단) |
| `rrnFull` | 주민번호 13자리 한 칸 | 위 라벨 + 칸이 1개이고 maxlength 6/7 이 아닐 때 |
| `phone` / `phone1~3` | 휴대폰 | 휴대폰 · 핸드폰 · 연락처 · 전화 · `hp1/hp2/hp3` · `tel1~3` |
| `zip` | 우편번호 | 우편번호 · 우편 · `zip` · `post` (주소 앞 `(12345) …` 도 자동 분리) |
| `address` / `addressDetail` | 주소 / 상세주소 | 주소 · `addr` / 상세주소 · `addr2` |
| `email` / `emailId` / `emailDomain` | 이메일 | 이메일 · 메일 · `email1/email2` |
| `consent` | 동의 체크박스 | 체크박스 + 동의·약관·수집·활용·제공 (거부·철회·아니오 제외) |

- 성명 규칙은 `영문·한자·사업자·법인·회사·담당·설계사·모집·대표·예금주·은행·계좌` 라벨을 **제외**합니다.
- 채운 결과는 항상 화면에 `"라벨"` 로 표시되니, 엉뚱한 칸이 채워졌다면 `kb-selectors.json` 에서 그 키의 셀렉터만 고치면 됩니다.

---

## 클로드 코드용 1줄 실행 프롬프트 (윈도우 PC)

저장소 폴더에서 Claude Code 를 열고 아래 한 줄을 그대로 붙여넣기:

```text
SJ-OS 최신 main을 받아 npm install && npm run typecheck && npm test 를 실행하고, node scripts/kb-auto-register/inspect-kb-form.mjs --print-snippet 으로 KB손보 셀렉터 추출 스니펫을 출력해줘. 그리고 docs/kb-auto-register-guide.md 의 5단계를 요약해줘.
```

---

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| KB 창이 안 열리거나 전산이 차단됨 | 이 PC 가 **등록PC** 인지, MiAgent 가 실행 중인지 확인. 안 되면 Chrome/Edge 로 로그인 후 콘솔 스니펫으로 셀렉터만 추출 |
| "채운 칸이 없습니다" | ① KB 창에서 **로그인 후 고객등록 화면**이 맞는지 ② `[③ 화면 셀렉터 추출·저장]` 을 먼저 했는지 ③ iframe 안 화면인데 다른 출처라 못 들어가는지 |
| 엉뚱한 칸에 들어감 | 결과 박스의 라벨을 보고 `kb-selectors.json` 의 해당 키 셀렉터를 정확히 고쳐 `[설정 저장]` (또는 화면에서 직접 수정) |
| 주민번호가 하나만 채워짐 | 고객 정보의 주민번호가 13자리인지 확인 (마스킹 `******` 이면 앞자리만 채워짐). 2칸 폼이면 maxlength 6/7 단서를 추출 JSON 에서 확인 |
| 일부 프레임 실패 메시지 | KB 화면을 새로고침(F5) 후 `[② 자동 입력 실행]` 다시 |
| 이미 값이 있는 칸을 건드리고 싶지 않음 | 기본 동작이 "빈 칸만 채움" 입니다 — 안전합니다 |

---

## 개발 메모

- 공용 로직/타입: `src/shared/insurerAutoRegister/kbInsure.ts` (페이지 주입용 자기완결 함수 `kbAutoRegisterPageFill` · `kbAutoRegisterPageExtract` 포함)
- Electron 메인 브리지: `src/main/insurerAutoRegister/kbInsure.ts` — IPC `kb-auto-register:status/open-portal/close-portal/fill/extract/get-config/save-config`
- preload: `window.sj.kbAutoRegister` (contextBridge)
- UI: `src/renderer/src/components/customer/KbAutoRegisterPanel.tsx` → `RegistrationAdminPage.tsx` 의 KB 대기 카드
- 테스트: `test/kbAutoRegister.test.mjs` — 라벨 매칭 · 주민번호 앞/뒤 분리 · 비민감 필드 필터 · 메모리 전용(저장소/로그 차단) · 최종 제출 금지 검증
