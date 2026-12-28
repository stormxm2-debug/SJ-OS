# 하이픈(Hyphen) TR슬림 — 심평원 진료내역(상병코드 포함) 간편인증 · 문자(SMS) 인증 연동

고객이 카톡 인증 **1번**(간편인증) 또는 **문자(SMS) 인증번호**로 건강보험심사평가원(심평원) 진료내역(상병코드 포함)을 가져와 담당 설계사에게 전달하는 공개 링크 기능입니다.
기존 **0원 · 10초 심평원 PDF 업로드 링크**(`?hira-upload=1`, `health-upload-public`)는 그대로 유지되며, 실패 시 폴백으로 안내합니다.

- 사용 상품: 하이픈 API마켓 「**내 진료내역 조회**」 — https://hyphen.im/product/view?seq=202
- 호출 API: `POST https://api.hyphen.im/in0165001213` (내 진료정보 조회 · 심평원)
- 개발가이드(OpenAPI 3.1): https://hyphen.im/product-api/view?seq=202 → `https://api.hyphen.im/v3/api-docs/내 진료내역 조회`
- 문의: **1600-4173** (ARS 2번 API마켓, 평일 08:30~17:30) · help@hyphen.im · https://hyphen.im/customer/inquire

## 1. 고객 화면 흐름 (`?hira-auth=1&r=<id>&t=<token>`)

1. 설계사: 「건강기록 → 올린 자료」 맨 위 1줄 바에 고객 번호 → **`[⚡ 문자로 바로 보내기]`**(링크 발급 + 문자 한 번에) 또는 **`[수동 모드]`** → **`[카톡 문구 복사]`** (24시간 1회용)
2. 고객(로그인 없음 · 카톡 인앱 포함):
   - **STEP 1** 민감정보(진료내역) 수집·이용 **및 제3자 제공(하이픈)** 동의 체크 → 즉시 서버 기록 + 설계사 알림
   - **STEP 2** 성명 · 주민등록번호(앞 6 · 뒤 7) · 휴대폰번호 + 인증 방식 선택
     - **간편인증**(카카오톡 기본) → `[카카오톡으로 인증 요청]` → 휴대폰 알림에서 인증하면 **진료내역이 바로 도착해 여기서 끝난다**(보통 이 경로, 1분 안팎). 화면은 인증을 기다리는 동안 안내를 보여 준다.
     - **문자(SMS)** → 통신사(SKT/KT/LG U+ · 알뜰폰 3종) 선택 → `[문자(SMS)로 인증 요청]` → 보안문자 입력 → 휴대폰으로 온 문자 인증번호 입력 → 완료 (아래 1-2)
   - **STEP 3** (하이픈이 `step_data` 로 확인 단계를 요구할 때만, 간편인증) 카카오톡 알림에서 `[확인]` → `[카카오톡에서 확인했어요]` (polling 없음 · 사용자 클릭 시에만 확인 호출 · 최대 3회 · 5초 간격)
3. 완료: `health_record_requests` 에 `provider='hyphen'`, `product='hira:medical-history'`, `status='completed'`, `result`(CODEF 호환) 저장 + 설계사 알림(웹 푸시·토스트)
4. 실패/미설정: **`[대신 심평원 PDF로 올리기]`** 폴백 안내 (담당 설계사에게 PDF 업로드 링크 요청 → 기존 `?hira-upload=1`)

### 1-2. 문자(SMS) 인증 — 공식 개발가이드로 확인한 필드만 사용

`/in0165001213` OpenAPI 스키마(`im.hyphen.market.infotech.dao.req.IN0165001213Req`) 기준:

| 필드 | 공식 설명 | 우리가 보내는 값 |
|---|---|---|
| `loginMethod` | 로그인 방법(CERT/ID/EASY/**SMS : 휴대폰 SMS인증**) | `'SMS'` |
| `mobileCo` | 사용자 휴대폰통신사(SK(SKT), SM(SK알뜰폰), KT(KT), KM(KT알뜰폰), LG(LGU+), LM(LG알뜰폰)) *휴대폰 SMS 인증 로그인 시 필수 | 고객이 고른 코드 6종 중 하나 |
| `step` | SMS인증 시 > **captcha : 보안문자 조회 및 확인**, captchaRefresh : 보안문자 새로고침, captchaPass : 보안문자 자동인증, **identityCheck : 인증문자 확인** | `'captcha'` → `'captchaRefresh'`(새로고침) → `'identityCheck'` |
| `step_input` | 인증단계 입력값(보안문자 또는 SMS인증번호) *휴대폰 SMS 인증 로그인 시 필수 | 보안문자 4자리 등 또는 문자 인증번호 |
| `userData` | 인증단계 사용데이터(서비스에서 받은 응답값을 셋팅) *휴대폰 SMS 인증 로그인 시 필수 | 직전 응답 `data.userData` |
| `name`·`ssn1`·`ssn2`·`mobileNo`·`sdate`·`edate`·`diseaseItemYn`·`sensitiveCondYn` | 간편인증과 동일 | 그대로 |
| 응답 `data.captcha_img` | 보안문자 이미지 | 브라우저 화면에만 `data:image/...;base64` 로 표시(DB·로그 저장 안 함) |

흐름(서버가 저장한 `two_way.phase` 로 단계를 정한다 — 화면이 step 을 보내지 않는다):

1. `sms-start` → `loginMethod:'SMS'`, `step:'captcha'` 호출 → `captcha_img` + `userData` → `two_way={authMethod:'SMS', phase:'captcha', userData, userTrNo}` 저장 → `{ ok, next:'captcha', captchaImage }`
2. `sms-confirm` (보안문자 입력) → `step:'captcha'`, `step_input:<보안문자>`, `userData` → 통과하면 `userData` 만 응답 → `phase:'sms'` 로 저장 → `{ ok, next:'sms' }` · 틀리면 새 `captcha_img` 와 `{ ok:false, code:'CAPTCHA_WRONG', captchaImage }`
3. `sms-confirm` (문자 인증번호 입력) → `step:'identityCheck'`, `step_input:<인증번호>`, `userData` → 진료내역 목록 → 간편인증과 같은 저장·잠금·알림 경로(`completeLink`)로 완료
4. `sms-refresh` → `step:'captchaRefresh'` + `userData` → 새 `captcha_img`

- 한도: 링크당 `sms-start` 3회(`request_meta.smsStartCount`) · 문자인증 세션당 확인 5회(`two_way.smsConfirmCount`, 새로고침 포함) · 진행 중 표시 150초(`smsStartingAt`/`smsConfirmingAt`)
- 화면: `HiraAuthPage.tsx` STEP 2 상단의 **`간편인증` / `문자(SMS)` 탭**, 통신사 6개 버튼, 보안문자 입력(이미지·새로고침), 문자 인증번호 입력
- **2026-12-25 공식 스펙에는 필드·step 값만 있고 SMS 단계별 응답 예시가 없다.** 위 단계 전이(`captcha` → `identityCheck`)는 테스트베드 1건으로 처음 확인해야 한다(아래 6-11).


## 2. 가입·계약 체크리스트

| # | 할 일 | URL / 방법 | 메모 |
|---|---|---|---|
| 1 | 회원가입 (담당자 명의) | https://hyphen.im/user/sign-up | 약관 동의 → 이메일 인증 → 회원정보 → 회사정보(사업자) |
| 2 | (필요 시) 사업자인증 | 로그인 후 | 이 상품 필수 여부는 문의로 확인 |
| 3 | 결제수단(신용카드) 등록 · TR슬림 멤버십 결제 | https://hyphen.im 로그인 후 | 상품 페이지 "월 10만원" vs 약관 "110,000원(VAT 포함)" 표기 차이 확인 |
| 4 | 상품 신청 | https://hyphen.im/product/view?seq=202 → [신청하기] | TR슬림은 승인 절차 없이 즉시 권한 |
| 5 | 비즈머니 충전 | 로그인 후 | 1P=1원 · 최소 2만원 · 신용카드만 |
| 6 | 테스트베드 무료 테스트 | https://hyphen.im/product-api/view?seq=202 → Test Request | 일 100건·월 100건 무료, **2분에 1회** 제한 · 헤더 `Hyphen-Gustation: Y` |
| 7 | 키 확인 → Supabase 시크릿 등록 | PC 터미널에서만 (채팅·코드·커밋 금지) | `HYPHEN_USER_ID`(회원ID) · `HYPHEN_HKEY`(가입 메일의 H보안키) |
| 8 | 건당 단가·과금 규칙 문의 | 1600-4173(ARS 2번) · help@hyphen.im | 아래 5번 미확인 사항 그대로 문의 |

## 3. Supabase Edge Function 시크릿 (값은 저장소·채팅에 남기지 않는다)

| 키 | 필수 | 설명 |
|---|---|---|
| `HYPHEN_USER_ID` | O | 하이픈 회원ID (`User-Id` 헤더) |
| `HYPHEN_HKEY` | O | H보안키 (`Hkey` 헤더) |
| `HYPHEN_USE_TESTBED` | 선택 | `Y` 면 `Hyphen-Gustation: Y` 자동 첨부 · 받은 내역은 고객 기록으로 저장하지 않음(`code:'TESTBED'`) (운영 땐 미설정) |
| `HYPHEN_EKEY` | 선택 | 민감정보 암호화키. 1차 구현은 평문 `ssn2/name/mobileNo` 스펙 사용 — 도입 시 이 키로 암호화 전환 |
| 기존 `SUPABASE_URL` · `SUPABASE_ANON_KEY` · `SUPABASE_SERVICE_ROLE_KEY` · `VAPID_*` | 기존 | 웹 푸시 알림 재사용 |

```bash
# PC 터미널에서 (값을 명령 기록에 남기기 싫으면 shell history 주의)
supabase secrets set HYPHEN_USER_ID=... HYPHEN_HKEY=...
# 테스트베드 무료 100건/월 쓸 때만
supabase secrets set HYPHEN_USE_TESTBED=Y

# 배포 — 로그인 없는 고객 공개 함수라 JWT 검증을 끈다
supabase functions deploy hyphen-health-public --no-verify-jwt
```

- 새 SQL 마이그레이션은 **없습니다** — 기존 `health_record_requests` 의 `provider`·`status`(awaiting_customer/consented/completed)·`two_way`·`link_*` 컬럼을 그대로 씁니다.
- 웹 배포 전 `supabase functions deploy` 가 먼저 되어 있어야 고객 링크가 동작합니다(미배포 시 404 → “서버가 아직 배포되지 않았습니다” 안내).
- 배포 순서: PR-A 병합·배포 → 시크릿 등록·함수 배포 → 테스트베드로 본인 1건 → PR-B 병합·배포 → 고객 1건(동의 후)

## 4. 엣지 함수 모드 (`supabase/functions/hyphen-health-public`)

| mode | 인증 | 입력 | 동작 |
|---|---|---|---|
| `invite` | 직원 JWT | `{customerName, customerId?, appOrigin, periodMonths?}` | `provider='hyphen-link'` · `product='hyphen:hira'` · `status='awaiting_customer'` 행 + 24h 토큰(해시만 저장) → `{url}` |
| `info` | 링크 토큰 | `{r,t}` | `{customerName, periodMonths, expiresAt, configured}` |
| `consent` | 링크 토큰 | `{r,t}` | `status='consented'` · `consent_at` · 설계사 알림(멱등) |
| `start` | 링크 토큰 + consented | `{name, ssn1, ssn2, mobileNo, step}` | `startCount` 를 먼저 +1 해 자리를 잡은 요청만 → 하이픈 1차 호출(`diseaseItemYn:'Y'`, `sensitiveCondYn:'Y'`, `loginMethod:'EASY'`) → 진료내역이 바로 오면 `confirm` 과 똑같이 저장·잠금·알림 → `{ok, done:true, requestId, count, dxCount}` / `step_data` 만 오면 `two_way={step_data, userTrNo}` 임시 보관 → `{ok, stepData}` |
| `confirm` | 링크 토큰 + consented + 저장된 1차 세션 | 같은 입력 (+`step_data` 선택) | `two_way.confirmCount` 를 먼저 +1 해 자리를 잡은 요청만 → 하이픈 2차 호출 → `basicMedicalTreatmentInfoList[]` 정규화(CODEF 호환) → `provider='hyphen'` · `product='hira:medical-history'` · `status='completed'` 저장 → 링크 잠금 · `two_way` 제거 → 설계사 알림 → `{ok, requestId, count, dxCount}` |
| `sms-start` | 링크 토큰 + consented | `{name, ssn1, ssn2, mobileNo, mobileCo}` | `smsStartCount` 를 먼저 +1 해 자리를 잡은 요청만 → 하이픈 SMS `step:'captcha'` → `captcha_img` 있으면 `two_way={authMethod:'SMS', phase:'captcha', userData, userTrNo}` → `{ok, next:'captcha', captchaImage}` / `userData` 만 오면 문자 발송됨(`phase:'sms'`) → `{ok, next:'sms'}` / 진료내역이 바로 오면 저장·잠금 |
| `sms-confirm` | 링크 토큰 + consented + 문자인증 세션 | 같은 입력 + `input`(보안문자 또는 인증번호) | `smsConfirmCount` 를 먼저 +1 → phase `captcha`: `step:'captcha'` + `step_input` + `userData` → 통과 시 `{ok, next:'sms'}` / 틀리면 `CAPTCHA_WRONG` + 새 `captchaImage` · phase `sms`: `step:'identityCheck'` + `step_input` + `userData` → 완료 시 `completeLink` 로 저장·잠금·알림 → `{ok, requestId, count, dxCount}` |
| `sms-refresh` | 링크 토큰 + consented + phase `captcha` | 같은 입력 | `two_way.smsConfirmCount` 자리 잡기 → `step:'captchaRefresh'` + `userData` → 새 `captchaImage` |

- 승인 전 2차 호출 응답은 `{ok:false, code:'WAITING'}` (고객 화면에서 “아직 확인되지 않았어요” + 재시도 안내)
- `HYPHEN_USER_ID`/`HYPHEN_HKEY` 미설정 시 `{ok:false, code:'HYPHEN_NOT_CONFIGURED'}` + PDF 폴백 안내
- 링크당 `start` 최대 3회(`request_meta.startCount`) — 과금·남용 차단
  - 횟수는 하이픈을 부르기 **전에** 올린다. 읽은 `startCount` 가 그대로일 때만 저장되므로, 동시에 여러 번 요청해도 1건만 하이픈을 부른다.
  - 실패한 요청도 1회로 센다.
- **하이픈 1차 응답은 고객이 휴대폰에서 인증할 때까지 오지 않는다.** 2026-12-25 실측 47~53초, `step_data` 없이 진료내역 목록 4개가 바로 왔다.
  고객이 다른 앱으로 넘어가 브라우저 연결이 끊겨도 `EdgeRuntime.waitUntil` 로 저장까지 마치고, 화면은 `info` 의 `LINK_USED` 로 완료를 확인한다.
- 1차 요청이 진행 중이면(`request_meta.startingAt` 부터 150초 = 엣지 함수 응답 한도) `{ok:false, code:'START_IN_PROGRESS'}`.
  응답이 오면 바로 풀리고, 함수가 도중에 끊겨도 150초가 지나면 저절로 풀린다.
- 1차 1번당 `confirm` 최대 3회(`two_way.confirmCount`) — 화면 한도(`MAX_HYPHEN_CONFIRM_ATTEMPTS`)와 같은 값. 1차가 링크당 3회이므로 링크당 최대 9회. 넘으면 `{ok:false, code:'TOO_MANY'}`
  - 1차와 같은 방식으로 하이픈을 부르기 **전에** 올리고, 대기(`WAITING`)·오류 응답도 1회로 센다.
  - 횟수는 1차를 새로 받을 때만 0으로 돌아간다(세션이 새로 바뀜). 1차가 실패하거나 결과 저장이 실패해도 줄지 않는다.
  - 서버에 저장된 1차 세션이 없으면 본문에 `step_data` 를 넣어도 `{ok:false, code:'NO_STEP'}` — 하이픈을 부르지 않는다.
  - 5초 간격은 화면에서만 지킨다. 서버는 횟수와 진행 중 여부만 본다.
- 2차 확인이 진행 중이면(`two_way.confirmingAt` 부터 150초, 1차와 같은 기준) `{ok:false, code:'CONFIRM_IN_PROGRESS'}` — 화면은 이 응답을 확인 횟수에서 뺀다.

### 응답 → SJ-OS `result` 매핑 (기존 `HealthRecordPage` · `claim-finder` · `summarize.ts` 무수정 호환)

| 하이픈 (`basicMedicalTreatmentInfoList[]`) | SJ-OS (`resBasicTreatList[]`) |
|---|---|
| `treatmentStartDate` | `resTreatStartDate` (YYYYMMDD) |
| `medicalCenter` | `resHospitalName` |
| `diagDept` | `resDepartment` |
| `inOutpatient` | `resTreatType` (한글은 그대로, 코드 1/2/3 → 입원/외래/응급) |
| `primaryDxCode` / `primaryDxName` | `resDiseaseCode` / `resDiseaseName` |
| `numberVisitDays` | `resVisitDays` |
| `totalMedicalExpenses` | `resTotalAmount` |
| `medicalExpensesIPaid` | `resDeductibleAmt` |
| `amtBenefited` | `resPublicCharge` |
| `detailedMedicalTreatmentInfoList[]` | `resDetailTreatList[]` (`resCodeName`, `resOneDose`, `resDailyDosesNumber`, `resTotalDosingdays`) |
| `prescriptionFormulationInfoList[]` | `resPrescribeDrugList[]` (`resDrugName`, `resIngredients`, `resOneDose`, `resDailyDosesNumber`, `resTotalDosingdays`) |

`result = { resBasicTreatList, resDetailTreatList, resPrescribeDrugList, source:'hyphen', extractedAt, diseaseItemYn:'Y' }`

## 5. 개인정보·보안 원칙

- **저장하지 않는 것**: 성명 · 주민등록번호(`ssn1`/`ssn2`) · 휴대폰번호 · 통신사(`mobileCo`). 하이픈 요청 본문에만 쓰고 DB·로그·에러 메시지에 남기지 않음.
  `two_way` 에는 세션인증값 `step_data`(간편인증) 또는 `userData`·`phase`(문자인증) · 거래고유번호 `userTrNo` · 확인 횟수와 시각만 임시 보관하고, 결과를 저장하면 `null` 로 지운다.
  보안문자 이미지(`captcha_img`)는 응답으로 브라우저에만 돌려주고 DB·로그에 저장하지 않는다. 외부 URL·`javascript:`·SVG·HTML 은 받지 않고 `data:image/(png|jpeg|gif|bmp|webp);base64,` 만 허용한다(길이 12만 자 상한). 하이픈이 접두어 없는 원본 base64(실측: JPEG)·잘못 붙은 MIME·줄바꿈·URL-safe(`-`/`_`)·빠진 패딩·이스케이프된 슬래시로 보내도 매직 바이트로 실제 형식을 판별해 맞는 data URL 로 정규화한다(`normalizeCaptchaImage`/`safeCaptchaImage`, `hyphen-credit4u-payout` 의 `normalizeRecoveryCaptchaImage` 와 같은 규칙). 필드 이름은 `captcha_img` 외에 `captchaImg`·`captchaImage`·`captcha`·`img`·`image`(한 겹 중첩 포함)도 받는다. 로그에는 필드 이름·형식·바이트 수만 남긴다. 화면은 이미지를 `object-contain`·흰 배경으로 그리고, 해석에 실패하거나 빈 값이면 깨진 아이콘 대신 안내 문구를 보여 주며, 모바일 하단 `pb-24` 여백으로 떠 있는 스크롤 버튼이 [보안문자 확인]을 가리지 않게 한다.
- **시크릿**: `HYPHEN_USER_ID` · `HYPHEN_HKEY` · (선택) `HYPHEN_USE_TESTBED` · (선택) `HYPHEN_EKEY` 만 `Deno.env.get` 으로 읽는다. 코드·커밋·로그·채팅에 값 금지.
- **토큰**: 24바이트 랜덤, DB 에는 `sha256(`${id}:${token}`)` 해시만. 24시간 만료·성공 시 1회 잠금. `provider='hyphen-link'` 행만 인정.
- **로그**: 건수·오류 코드만. 고객명·토큰·주민번호·휴대폰·요청 본문 금지.
- **입력값**: 브라우저 메모리에서만. 완료·이탈 시 비움(localStorage 저장 없음). 화면에 주민번호는 마스킹(`type=password`) 표시.
- **이용 약관 메모**: 스크래핑 방식 상품(약관 제7조⑥·제23조④) — SJ INVEST 내부 업무(설계사 1인 운영) 용도로만 쓰고 고객에게 결과를 재제공하거나 타사에 제공하지 않는다.

## 6. 계약 전 미확인 사항 (하이픈 문의·테스트베드로 확정)

1. **건당 단가** — 상품 페이지 비공개("TR 건별 부과"). (참고: 공단 진료정보 "건당 약 200원"은 출처 불명 블로그 언급)
2. **2차(승인 확인) 호출 과금 여부** — 같은 `user-tr-no` 재호출 시 1건으로 계산되는지 → 재시도 횟수 설계에 직결. 과금된다고 보고 1차 1번당 3회(링크당 최대 9회)로 서버에서 막아 둠
3. **간편인증 타임아웃(분)과 승인 전 2차 호출의 실제 `errCd`/`errMsg`** — 현재는 모두 `WAITING` 으로 안내
4. **부상병(secondary dx) 미제공** — 스펙상 `primaryDxCode/Name`(주상병)만
5. **사업자인증 필수 여부** (이 상품)
6. **멤버십 금액 표기 차이** — 상품 페이지 "월 10만원" vs 약관·공지 "110,000원(VAT 포함)"
7. **테스트베드 무료 100건의 현행 유효성** (2022 이벤트 공지 기준 · 2분 1회 제한)
8. **응답 크기/지연** — 5년치 조회 시 Edge 150초 한도 내인지 실측
9. **`inOutpatient` 코드값** — 코드(1/2/3)인지 한글("입원"/"외래")인지 실제 응답으로 확인
10. **세션 재사용(`showCookie`/`cookieData`)** — 스펙은 "조회마다 새 cookie" → 같은 고객 재조회 시 인증 생략 가능한지
11. **SMS 인증 단계 전이(테스트베드 1건 필수)** — 공식 OpenAPI 는 `loginMethod:'SMS'`, `mobileCo`, `step`(captcha / captchaRefresh / captchaPass / identityCheck), `step_input`, `userData`, 응답 `captcha_img` 만 정의하고 단계별 예시가 없다. 현재 구현은 `captcha`(보안문자 조회·확인) → `captcha`+`step_input`(보안문자 통과) → `identityCheck`+`step_input`(문자 인증번호) 순서로 보낸다. 테스트베드(`HYPHEN_USE_TESTBED=Y`)로 본인 1건을 돌려 ① 첫 응답에 `captcha_img`·`userData`가 오는지 ② 보안문자 제출 뒤 `userData`만 와서 문자가 발송되는지 ③ `identityCheck`로 진료내역이 오는지 확인하고, 다르면 `step` 값·`userData`/`step_data` 전달만 바꾸면 된다.

## 7. 건강기록 조회 고객 링크 솔라피 자동 문자 발송 (`send-hira-link-sms`)

`건강기록 조회` 화면 맨 위 1줄 바에서 고객 휴대폰 번호만 넣고 **`[⚡ 문자로 바로 보내기]`** 한 번으로 간편인증 링크(`?hira-auth=1`) 발급 + 솔라피 문자(LMS) 발송을 끝낸다. 자동 문자가 안 되면 오른쪽 **`[수동 모드]`**로 대안 3종을 바로 펼친다.

- **화면 맨 위 1줄 바**(`HiraQuickSendBar.tsx` · 390px 에서는 번호 칸 한 줄 + 버튼 두 개 한 줄로 자연스럽게 접힘): `[ 010-0000-0000 ]` **`[ ⚡ 문자로 바로 보내기 ]`** `[ 수동 모드 ]`
  - 번호 칸은 `010-0000-0000` 하이픈 자동(010 11자리만). ①에서 고른 고객이 있으면 이름·번호가 자동으로 쓰인다.
  - **이름은 선택** — ①이 비어 있어도 번호만으로 바로 발송한다. 링크 행(`health_record_requests.customer_name`)에는 표시 이름 자리 **`고객`**을 넣고(서버 invite 빈 이름 400 통과), 문자 문구에는 이름 자리를 비운다(`'고객'`을 그대로 넘기면 가운데 가리기로 `고○님`이 되므로 빈 문자열 전달). 고객이 인증 때 입력하는 실명은 기존 동의문대로 DB에 저장하지 않고, 결과 행은 링크의 `customer_name`(`고객`)을 그대로 쓴다.
  - 한 번 누르면 `createHyphenHealthLink`(invite) → `sendHiraLinkSms`(`hyphen_auth`)를 순서대로 부른다. 번호가 틀리면 아무것도 부르지 않고 `PHONE_INVALID`.
  - **성공**: 아래에 `✅ 010-****-5678로 발송 완료! 고객님 인증 끝나면 여기로 바로 알림 와요` (가린 번호만 표시). 고객이 인증/업로드를 마치면 기존 실시간 알림·「올린 자료」 저장 그대로.
  - **실패**: 링크 발급 실패·솔라피 오류(`SOLAPI_NOT_CONFIGURED` 503 이면 빠진 시크릿 **이름** 안내)면 오류 상자와 함께 **[수동 모드]가 자동으로 펼쳐지고** 버튼이 강조된다. 문자만 실패했으면 이미 만든 링크·안내 문구를 수동 모드가 그대로 재사용한다(요청 행 중복 생성 없음).
- **수동 모드**(`HiraManualModePanel.tsx`) — 1줄 바 오른쪽 버튼으로 접기/펼치기, 대안 3종:
  1. **`카톡 문구 복사`** — 간편인증 링크를 만들거나 1줄 발송이 만든 링크를 재사용해 카톡에 붙여넣을 안내 문구를 복사(이름 없어도 됨·상자에 문구 표시).
  2. **`문자 앱으로 열기 (sms:)`** — 화면의 번호 + 같은 링크의 문자 문구를 미리 채운 `sms:` 링크(번호·링크가 준비되면 바로 링크로 열림, 아니면 누를 때 링크를 먼저 만든다).
  3. **`0원 PDF 업로드 링크 만들기 / 복사`** — `health-upload-public` invite 로 PDF 업로드 링크(`?hira-upload=1`)를 만들어 안내 문구를 복사(② 자료 종류 반영, 이름 없으면 `고객`).
- **공용 규칙**: `src/renderer/src/services/health-record/hiraQuickSend.ts`(순수 함수 — `quickSendHyphenLink` · `quickLinkName` · `quickSmsName` · `quickSmsHref`). 테스트 `test/hiraQuickSend.test.mjs`. 기존 문자 발송 칸 컴포넌트 `HealthLinkSmsSend.tsx`는 그대로 남아 있다.
- **엣지 함수** `supabase/functions/send-hira-link-sms/index.ts` — 로그인 JWT + **활성 직원**(`profiles.status='active'`)만 호출.
  - 입력 `{ toPhone, url, customerName?, kind?: 'hyphen_auth' | 'pdf_upload' }`
  - `toPhone`: 010 11자리만(하이픈·공백 제거, `+82 10` → `010`). `url`: **`https://sj-invest.pages.dev`**(+ 환경변수 `HIRA_SMS_ALLOWED_ORIGINS`, https origin 만)의 두 고객 링크 형식(`?hira-auth=1` / `?hira-upload=1` + `r`·`t`)만 — 임의 주소 오픈 릴레이(피싱 문자) 차단.
  - 솔라피 `POST https://api.solapi.com/messages/v4/send` (HMAC-SHA256 · 90바이트 이하면 SMS, 넘으면 LMS · 문자에는 가운데를 가린 이름 `김○종님`만).
  - 시크릿: `SOLAPI_API_KEY` · `SOLAPI_API_SECRET` · `SOLAPI_SENDER_PHONE` (기존 send-mms·alimtalk·send-claim-fax 와 같은 이름, 선택 `BRAND_NAME`). 없으면 503 `{ ok:false, code:'SOLAPI_NOT_CONFIGURED', error:'솔라피 문자 발신 설정이 아직 안 돼 있어요.', missing:[키 이름] }`.
  - 로그·응답에 번호 원문·토큰·고객 이름 없음(끝 4자리만). 공용 규칙 `src/shared/insurance/hiraLinkSms.ts`(화면·엣지·테스트).
- **회원별 사용량·월 예상 비용 원장** `public.staff_sms_usage_logs` (`supabase/migrations/20261227_staff_sms_usage_logs.sql` — 운영 DB 에 직접 1회 실행 필요, 미적용이어도 발송은 정상).
  - 발송 성공(솔라피 `messageId`/`groupId`) 뒤 엣지 함수가 `service_role` 로 1행을 **best-effort** 기록한다(표 미적용·insert 실패여도 이미 나간 문자 응답은 200 성공 + 경고 한 줄만).
  - 저장은 최소한만: `staff_id · kind · msg_type · unit_cost(보낸 시점 단가 스냅샷) · masked_phone(010-****-1234 만, CHECK 가 원문 번호 거부) · provider_message_id · created_at`. 번호 원문·토큰·고객 이름은 저장하지 않는다.
  - **단가는 추정치**: 기본 SMS 20원 / LMS 50원, Edge Function 시크릿 `SOLAPI_SMS_UNIT_COST` · `SOLAPI_LMS_UNIT_COST` 로 덮어쓰기. 실제 청구는 솔라피 정산 내역 기준.
  - RLS: 재직 직원은 자기 행만 SELECT, 대표·관리자·총무는 전 직원 SELECT. 클라이언트 INSERT/UPDATE/DELETE 없음(service_role 만).
  - 화면: **관리 → 문자 사용량**(`sms-usage`) — 월 선택(YYYY-MM, 기본 현재 한국 시간 달) · KPI(총 발송 건수·SMS·LMS·예상 총 비용) · 회원별 표(이름·SMS 건수·LMS 건수·합계 건수·예상 금액(원)·마지막 발송일) · 각주. 직원은 `건강기록 조회` 맨 위 **이번 달 내 문자 사용량** 한 줄(본인 행만). 공용 규칙 `src/shared/insurance/smsUsage.ts`.
- 배포: main 병합 시 자동(`.github/workflows/supabase-deploy.yml`, JWT 검사 켜짐). 새 SQL `20261227_staff_sms_usage_logs.sql` 은 자동 실행에서 빠지므로 대표가 Supabase SQL 편집기에서 1회 실행한다.

### 7-1. PC 워커 경유 솔라피 문자 릴레이 (`sms_outbox_queue`)

솔라피 SMS API 키는 발신 IP 화이트리스트를 요구한다. Supabase Edge Function 의 egress IP 가 바뀌면 솔라피가 **`허용되지 않은 IP`**(`NotAllowedIP`) 로 거절하는데, 그때 24시간 켜진 집/사무실 PC 워커(이미 화이트리스트 IP)가 대신 보낸다.

- **흐름**: 엣지 함수 `send-hira-link-sms` 는 ① 솔라피가 IP 거절을 주거나 ② `SOLAPI_RELAY_MODE=worker` 이면 `public.sms_outbox_queue` 에 `pending` 1행을 넣고 **HTTP 202 `{ ok:true, queued:true, queueId, recipientMasked }`** 를 돌려준다. 화면(`HiraQuickSendBar` · `HealthLinkSmsSend`)은 **`📡 PC 워커로 문자 보내는 중… (잠시만요)`** 를 보여 주고 **1.5초마다 최대 18초** 그 행의 status 를 읽는다 — `sent` 면 `✅ 010-****-5678로 발송 완료!`, `failed`/만료/시간 초과면 솔직한 오류와 함께 **[수동 모드] 자동 펼침**(이미 만든 같은 링크 재사용, 중복 링크 없음).
- **PC 워커** (`workers/kb-automation/src/smsOutboxWorker.ts`): 상주 모드(`--watch`)에서 **3초마다** `claim_next_sms_outbox()` 로 1건을 원자적으로 선점(`FOR UPDATE SKIP LOCKED` — 두 워커가 같은 문자를 두 번 보내지 않음) → 솔라피로 보내고 `finish_sms_outbox()` 로 마감. `workers/kb-automation/.env` 에 `SOLAPI_API_KEY` · `SOLAPI_API_SECRET` · `SOLAPI_SENDER_PHONE` 3개가 **모두 있을 때만** 동작하고, 없으면 시작할 때 안내 한 줄만 남기고 건너뛴다.
- **개인정보**: 원문 번호(`recipient_to`)는 `pending`·`sending` 동안만 보관하고 `sent`·`failed`·`expired` 가 되는 순간 **NULL 로 지운다**(DB CHECK `sms_outbox_queue_scrub_check` 강제). 화면·로그·`error_message` 에는 `recipient_masked`(010-****-5678) 만.
- **사용량 원장**: 대기열로 넘긴 건은 엣지가 `staff_sms_usage_logs` 를 쓰지 않고, PC 워커의 `finish_sms_outbox(..., 'sent', ...)` 가 **같은 트랜잭션에서 정확히 1행**을 남긴다(재마감 0행 = 중복 집계 없음).
- **오류 처리**: 일시적 네트워크 오류(fetch 예외)만 1초 뒤 1회 재시도, IP 차단·키/발신번호·수신번호 오류·5xx 등 솔라피 응답 오류는 바로 `failed`.
- **SQL·권한**: `supabase/migrations/20261227_sms_outbox_queue.sql`(main 병합 시 자동 실행 · 멱등). 재직 직원은 자기 행만 SELECT(RLS), 쓰기는 `service_role`(엣지 insert)과 `SECURITY DEFINER` 함수(`claim_next_sms_outbox` · `finish_sms_outbox`)로만 — 로그인한 재직 직원은 자기 계정 행만 선점·마감한다(PC 워커는 그 직원 계정으로 로그인해 돈다). **대표(owner) 계정으로 켠 워커는 전 직원의 행을 대신 선점·마감한다**(`supabase/migrations/20261228_sms_outbox_owner_relay.sql`) — 자기 PC 워커가 없는 직원의 문자도 나가고, 사용량은 문자를 요청한 직원 앞으로 남는다. 대표 워커가 꺼져 있고 본인 워커도 없으면 10분 뒤 만료된다. 10분(`expires_at`)이 지나면 다음 claim 때 `expired` 로 닫고 원문 번호를 지운다.
- **설정(1회)**: 세종님 PC `C:\SJ-OS\workers\kb-automation\.env` 에 위 3개 솔라피 값을 넣고 워커를 재시작한다. (선택) Supabase Edge Function 시크릿 `SOLAPI_RELAY_MODE=worker` 를 넣으면 IP 거절을 기다리지 않고 처음부터 항상 PC 워커로 보낸다.
- **테스트**: `test/smsOutboxQueueSql.test.mjs`(PGlite — RLS · SKIP LOCKED 선점 · 만료/원문 삭제 · `finish` 원문 NULL + 원장 1행), `test/smsRelayQueue.test.mjs`(엣지 IP 거절 202 · 릴레이 모드 · 워커 claim/send/scrub/usage-log · 화면 폴링 queued→sent/failed/timeout). 실제 SMS 는 테스트에서 보내지 않는다.
