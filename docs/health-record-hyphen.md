# 하이픈(Hyphen) TR슬림 — 심평원 진료내역(상병코드 포함) 간편인증 연동

고객이 카톡 인증 **1번**으로 건강보험심사평가원(심평원) 진료내역(상병코드 포함)을 가져와 담당 설계사에게 전달하는 공개 링크 기능입니다.
기존 **0원 · 10초 심평원 PDF 업로드 링크**(`?hira-upload=1`, `health-upload-public`)는 그대로 유지되며, 실패 시 폴백으로 안내합니다.

- 사용 상품: 하이픈 API마켓 「**내 진료내역 조회**」 — https://hyphen.im/product/view?seq=202
- 호출 API: `POST https://api.hyphen.im/in0165001213` (내 진료정보 조회 · 심평원)
- 문의: **1600-4173** (ARS 2번 API마켓, 평일 08:30~17:30) · help@hyphen.im · https://hyphen.im/customer/inquire

## 1. 고객 화면 흐름 (`?hira-auth=1&r=<id>&t=<token>`)

1. 설계사: 「건강기록 → 올린 자료」 상단 **`[고객용 간편인증 링크 만들기]`** → 카톡 안내 문구 복사 (24시간 1회용)
2. 고객(로그인 없음 · 카톡 인앱 포함):
   - **STEP 1** 민감정보(진료내역) 수집·이용 **및 제3자 제공(하이픈)** 동의 체크 → 즉시 서버 기록 + 설계사 알림
   - **STEP 2** 성명 · 주민등록번호(앞 6 · 뒤 7) · 휴대폰번호 + 간편인증 수단(카카오톡 기본) → `[카카오톡으로 인증 요청]`
     → 휴대폰 알림에서 인증하면 **진료내역이 바로 도착해 여기서 끝난다**(보통 이 경로, 1분 안팎). 화면은 인증을 기다리는 동안 안내를 보여 준다.
   - **STEP 3** (하이픈이 `step_data` 로 확인 단계를 요구할 때만) 카카오톡 알림에서 `[확인]` → `[카카오톡에서 확인했어요]` (polling 없음 · 사용자 클릭 시에만 확인 호출 · 최대 3회 · 5초 간격)
3. 완료: `health_record_requests` 에 `provider='hyphen'`, `product='hira:medical-history'`, `status='completed'`, `result`(CODEF 호환) 저장 + 설계사 알림(웹 푸시·토스트)
4. 실패/미설정: **`[대신 심평원 PDF로 올리기]`** 폴백 안내 (담당 설계사에게 PDF 업로드 링크 요청 → 기존 `?hira-upload=1`)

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

- **저장하지 않는 것**: 성명 · 주민등록번호(`ssn1`/`ssn2`) · 휴대폰번호. 하이픈 요청 본문에만 쓰고 DB·로그·에러 메시지에 남기지 않음.
  `two_way` 에는 세션인증값 `step_data`·거래고유번호 `userTrNo`·2차 확인 횟수와 시각만 임시 보관하고, 결과를 저장하면 `null` 로 지운다.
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
