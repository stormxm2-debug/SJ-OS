# 엔팩스 OTP 자동 입력 — 폰 문자 3줄 릴레이

엔팩스가 **보안로그인(휴대폰 인증번호)** 을 요구할 때, 폰으로 온 엔팩스 인증번호 문자를 PC 워커가
열린 엔팩스 크롬 창에 **자동으로 넣어 줍니다.** 문자가 안 오거나 실패하면 예전처럼 열린 창에서 직접
입력하면 됩니다(사람이 입력하는 동작은 그대로).

```
폰(MacroDroid) ── 엔팩스 문자 ──▶ Supabase 엣지(ingest-enfax-otp) ──▶ 3분 보관(1회용)
                                                                          │
PC 워커(enfaxSender) ── 2초마다 확인 ──▶ 인증번호 꺼내기 ──▶ 열린 엔팩스 창에 입력
```

- 인증번호는 **3분 만료 · 꺼내는 순간 DB 에서 삭제(1회 소비)** — 다시 쓰이지 않습니다.
- 문자 **원문은 저장하지 않습니다** — 서버에는 4~8자리 숫자만, 그마저도 바로 지웁니다.
- 인증번호·토큰은 워커 **로그·화면 캡처·응답 어디에도 평문으로 남지 않습니다.**

---

## SJ OTP 앱을 이미 쓰고 있다면 준비할 것이 없습니다
폰의 **SJ OTP 앱**이 엔팩스 문자를 서버(`otp_codes`)로 보내고 있으면 아래 3단계(MacroDroid)는 필요 없습니다.
워커가 보안로그인 화면에서 **[인증번호 받기]를 직접 누르고**, 그 뒤에 온 엔팩스 문자의 번호만 넣습니다.

- KB 등 다른 곳의 번호, 요청하기 전에 와 있던 번호, 다른 직원의 번호는 쓰지 않습니다.
- [인증번호 받기]는 75초 간격으로 최대 3번만 누릅니다(엔팩스는 1분에 한 번만 보내 줍니다).
- 모르는 안내창이 뜨면 건드리지 않고 직접 입력하기를 기다립니다(최대 5분).
- 앱으로 온 문자는 다른 보험사 문자와 똑같이 `otp_codes` 에 남습니다(아래 1회용 보관함과 다름).

## 한 번만 준비하기 (3단계) — SJ OTP 앱을 쓰지 않을 때

### 1) SQL 1회 적용
`supabase/migrations/20261228_enfax_otp_relay.sql` — `main` 에 병합되면 GitHub Actions 가 운영 DB 에
자동 실행합니다. 손으로 하려면 Supabase SQL 편집기에 그대로 붙여넣어 실행하세요(여러 번 실행해도 안전).

### 1-1) 엣지 함수는 로그인 없이 받아야 합니다 (배포 1줄)
MacroDroid 에는 Supabase 로그인(JWT)이 없으므로 `ingest-enfax-otp` 는 **JWT 검증을 끄고** 배포해야 합니다.
`.github/workflows/supabase-deploy.yml` 의 `NO_VERIFY_JWT` 목록에 함수 이름을 추가하세요:

```yaml
  NO_VERIFY_JWT: >-
    health-record-public
    hyphen-health-public
    ingest-enfax-otp          # ← 이 줄 추가
    otp-ingest
    push-send
    referral-digest
```

(임시 방법) 이미 JWT 검증이 켜진 채로 배포됐다면 Supabase 대시보드 → Edge Functions → `ingest-enfax-otp`
→ Settings 에서 **Verify JWT 를 끄면** 됩니다. 함수를 직접 올릴 때는
`supabase functions deploy ingest-enfax-otp --no-verify-jwt`.
JWT 검증을 끄더라도 이 함수는 **기기 토큰(아래 2) 없이는 아무것도 저장하지 않습니다.**

### 2) 기기 토큰 발급 (PC)

```powershell
cd C:\SJ-OS\workers\kb-automation
npm run enfax-otp-token
```

- `.env` 의 `SJ_STAFF_PHONE` / `SJ_STAFF_PASSWORD`(본인 SJ-OS 계정)로 로그인해 토큰을 만듭니다.
- 화면에 `직원ID:비밀값` 모양의 토큰이 **한 번만** 나옵니다. 그 값을 3)에 붙여넣으세요.
- 다시 실행하면 새 토큰이 나오고 **이전 토큰은 즉시 무효**가 됩니다(폰 설정도 새 값으로).

### 3) 폰 MacroDroid 매크로 (3줄)

**트리거** — `SMS 수신`
- 보낸 사람/내용 필터: 내용에 `엔팩스` 또는 `enfax` 포함

**동작** — `HTTP 요청`
- 방식: `POST`
- URL: `https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/ingest-enfax-otp`
- 콘텐츠 유형: `application/json`
- 본문(JSON):
  ```json
  { "text": "{sms_message}", "token": "<2)에서 받은 토큰>" }
  ```
  `{sms_message}` 는 MacroDroid 의 마법 텍스트(문자 내용)로 넣으면 됩니다.

**확인** — 매크로를 저장하고 엔팩스 로그인 1회로 시험해 보세요. 문자가 오면 몇 초 안에 열린
엔팩스 창의 인증번호 칸이 채워집니다. 실패해도 직접 입력하면 그대로 진행됩니다.

---

## 끄고 싶을 때
`.env` 에 `ENFAX_OTP_RELAY=false` 를 적고 워커를 다시 켜면 예전처럼 사람이 직접 입력합니다
(문자 릴레이만 끄고 엔팩스 발송은 그대로). 폰 MacroDroid 매크로는 꺼 두면 됩니다.

## 안 될 때
| 증상 | 확인 |
|---|---|
| 폰 HTTP 요청이 401 (본문이 JSON 이 아닌 401/`Invalid JWT`) | 함수가 JWT 검증 켜진 채 배포됨 — 위 1-1) 참고 |
| 워커 로그에 `OTP 릴레이를 쓸 수 없습니다 … SQL` | 1) SQL 미적용 — `20261228_enfax_otp_relay.sql` 실행 |
| `bad_token` · 401 (JSON 응답) | 토큰 오타/재발급 전 토큰 — `npm run enfax-otp-token` 다시, 폰 본문 갱신 |
| 문자가 와도 자동 입력 안 됨 | 문자에 `엔팩스`/`enfax` 가 있는지, MacroDroid 매크로가 켜져 있는지, 인증번호가 3분 안에 왔는지 |
| 화면은 채워졌는데 로그인이 안 됨 | 엔팩스가 확인 버튼을 요구 — 열린 창에서 `[확인]` 을 눌러 주세요(워커는 id 가 확실한 버튼만 누릅니다) |
| 429 `too_many` | 10분 안에 20건 넘게 들어옴 — 잠시 뒤 다시(오작동 매크로 확인) |

## 워커 로그에서 보이는 문구
- `[엔팩스 OTP 릴레이] ON — … 2초마다 …` : 정상
- `문자로 받은 인증번호를 보안로그인 화면(1번 후보)에 입력했습니다(값은 로그에 남기지 않음).`
- `인증번호 확인 버튼을 눌렀습니다.` / `… Enter 로 제출했습니다.`
- `OTP 릴레이를 쓸 수 없습니다 (…) — 이번에는 열린 엔팩스 창에서 인증번호를 직접 입력해 주세요.`
