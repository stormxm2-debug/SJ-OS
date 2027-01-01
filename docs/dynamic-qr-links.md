# 명함 동적 QR 주소 (`/q/<slug>`)

명함에 인쇄하는 QR에는 구글 폼 주소를 직접 박지 않고 **`https://sj-invest.pages.dev/q/<slug>`** 만 박아 둔다.
그 뒤에서 `src/renderer/public/_redirects` 한 줄이 손님을 지금 연결된 곳으로 **302(임시 이동)** 보낸다.
그래서 **종이 명함은 다시 인쇄하지 않고**, 목적지(`/card` ↔ `/check` ↔ 다른 사이트)만 바꿀 수 있다.

- `/card` — 이름·직함·전화번호만 있는 연락처 페이지(`card.html`). **지금 연결된 곳.**
- `/check` — 1분 점검 페이지(`check.html`). 광고 심의를 마칠 때까지 `/card`로 보낸다.

## 심의를 마친 뒤

1. `src/shared/legal/adReview.ts`에 심의한 곳, 심의필 번호, 유효기간을 적는다. 점검 페이지 맨 아래에 심의 표시가 들어간다.
2. `_redirects`에서 `/check`와 `/check.html` 두 줄을 지운다.
3. 점검 페이지로 보낼 사람의 줄에서 `/card?owner=`를 `/check?owner=`로 바꾼다.
4. 심의받은 문구를 고치면 다시 심의를 받아야 한다. 유효기간이 끝나면 `/card`로 되돌린다.

심의 번호가 비어 있는데 `/check`로 연결하면 `test/dynamicQrLinks.test.mjs`가 실패한다.

## 12명 주소

| 번호 | 이름 | QR 에 박히는 주소 | 지금 연결된 곳 |
| --- | --- | --- | --- |
| 00 | 김세종 총괄 대표 | `https://sj-invest.pages.dev/q/kimsejong` | `/card?owner=kimsejong` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLScR5Bo2rNz8WDlXxRLFz-m5f3wmN5btneJELkYJsUh_J2KFWA/viewform)) |
| 01 | 오창연 지점장 | `https://sj-invest.pages.dev/q/ohchangyeon` | `/card?owner=ohchangyeon` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLSdJQRQ-6963xMpNVmsYd6izFAcfW6A4uiIs4Tpf_tvlkQOJcA/viewform)) |
| 02 | 박상원 지점장 | `https://sj-invest.pages.dev/q/parksangwon` | `/card?owner=parksangwon` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLSf8T2AoqBcWFJ9ReV6-krfm3EtCD2xHsSk1C__TEJPIppZ0-A/viewform)) |
| 03 | 최재동 지점장 | `https://sj-invest.pages.dev/q/choijaedong` | `/card?owner=choijaedong` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLScSn3omH7Ml-6CYuZHym1jEOfsmoHLfOYt0kLPTCdPT7EeCZQ/viewform)) |
| 04 | 이민형 지점장 | `https://sj-invest.pages.dev/q/leeminhyeong` | `/card?owner=leeminhyeong` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLSeLB0gWLUVxGUBHOwAtRRGFSkfQV2bj014_yi8mgzVyvr27NA/viewform)) |
| 05 | 김관훈 지점장 | `https://sj-invest.pages.dev/q/kimkwanhun` | `/card?owner=kimkwanhun` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLSfpDjQiZ5oZw3A5iLrOSPbzILbXyr2x_pQyzHUv7Iq-Y5Brow/viewform)) |
| 06 | 전영수 지점장 | `https://sj-invest.pages.dev/q/jeonyoungsoo` | `/card?owner=jeonyoungsoo` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLScquVXXdNFsQN8MsmP5igiR5GTpnmSBpTqblRRdGOb5jyEjFg/viewform)) |
| 07 | 신의진 지점장 | `https://sj-invest.pages.dev/q/shinuijin` | `/card?owner=shinuijin` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLScE4wKQWZmGIRIEqSOybHPa8X1GzcaZ6WhWvQDFVWdcIfAlcw/viewform)) |
| 08 | 최제우 지점장 | `https://sj-invest.pages.dev/q/choijewoo` | `/card?owner=choijewoo` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLScmyCwm9n5HW4akye-ZkcYxe0ryCxD6Cx_uiiVSYs50szk-iA/viewform)) |
| 09 | 장한유 지점장 | `https://sj-invest.pages.dev/q/janghanyoo` | `/card?owner=janghanyoo` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLSfNdn-6meFvLh8F_LGtdZZ2BjD5CeXRzZi3ix2-yXRRtZn1LQ/viewform)) |
| 10 | 이웅범 지점장 | `https://sj-invest.pages.dev/q/leewoongbeom` | `/card?owner=leewoongbeom` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLSe_a2vZiMOnJM-4EakEPem5PeDVU-HUuT6T3QG7dL8-1aKI4A/viewform)) |
| 11 | 유성광 지점장 | `https://sj-invest.pages.dev/q/yooseonggwang` | `/card?owner=yooseonggwang` ([구글 폼 백업](https://docs.google.com/forms/d/e/1FAIpQLSerD_OtU1MT7mM9H1EXVxCMdTHJzRaAKB4AtOJKErKabCvPCw/viewform)) |

## 목적지 바꾸는 법 (1줄, 2분)

1. GitHub에서 [`src/renderer/public/_redirects`](https://github.com/stormxm2-debug/SJ-OS/blob/main/src/renderer/public/_redirects) 를 열고 연필(Edit) 버튼을 누른다.
2. 바꿀 사람의 줄에서 **오른쪽 주소만** 고친다. 왼쪽 `/q/<slug>` 와 맨 끝 `302` 는 그대로 둔다.

   ```
   /q/ohchangyeon  https://docs.google.com/forms/d/e/1FAIpQLSd.../viewform  302
   ```

   예를 들어 연락처 페이지로 보내려면:

   ```
   /q/ohchangyeon  https://sj-invest.pages.dev/card?owner=ohchangyeon  302
   ```

   다른 사이트라면 `https://...` 전체 주소를 그대로 적는다. (주소에 공백이 있으면 안 된다)
3. **Commit changes** 를 누른다. `main` 에 들어가면 GitHub Actions `웹(PWA) 배포` 가 자동으로 돌고, 보통 **2분 안**에 `sj-invest.pages.dev` 에 반영된다.

## 확인

```bash
curl -sI https://sj-invest.pages.dev/q/kimsejong | head -5
# HTTP/2 302
# location: https://sj-invest.pages.dev/card?owner=kimsejong
```

휴대폰 브라우저에서 `https://sj-invest.pages.dev/q/kimsejong` 을 열어 목적지로 넘어가면 된다.

`/card?owner=<slug>` 나 `/check?owner=<slug>` 로 들어오면 담당자 표시와 문자(`sms:`)·전화(`tel:`) 번호가 그 명함 주인(김세종 총괄 대표 + 지점장 11명)의 이름·직함·번호로 자동으로 바뀐다. 주소의 `owner` 값은 페이지 안 화이트리스트에 있는 slug 일 때만 쓰고, 없거나 모르는 값이면 김세종 총괄 대표(기본값)로 보여 준다.

## 꼭 지킬 것

- **`302` 를 `301` 로 바꾸지 않는다.** 301(영구 이동)은 손님 폰·브라우저가 옛 목적지를 기억(캐시)해서, 나중에 주소를 바꿔도 새 곳으로 가지 않는다.
- **12줄은 `/*  /index.html  200` (SPA 규칙) 보다 위에 있어야 한다.** Cloudflare Pages·Netlify 모두 위에서부터 처음 맞는 규칙 하나만 쓴다. 아래로 옮기면 `/q/...` 가 앱 화면으로 떨어진다.
- **왼쪽 `/q/<slug>` 는 바꾸지 않는다.** 바꾸면 이미 인쇄한 명함 QR과 어긋난다.
- **주소 끝에 `/` 를 붙이지 않는다.** `_redirects` 는 `/q/kimsejong` 과 `/q/kimsejong/` 을 다른 주소로 본다. 명함 QR에는 `/q/<slug>` 그대로 들어간다.
- 같은 `/q/<slug>` 줄을 두 개 만들지 않는다. 위에 있는 줄 하나만 적용된다.

## 문법 참고

- 형식: `[source] [destination] [code?]` — Cloudflare Pages 는 코드를 빼면 302, Netlify 는 301 이므로 **항상 `302` 를 적는다**.
- 파일 위치: `src/renderer/public/_redirects` → 웹 빌드(`npm run build:web`) 때 `dist/_redirects` 로 복사된다.
- `netlify.toml` 의 `[[redirects]]` 보다 `_redirects` 파일이 먼저 처리되므로 Netlify 미리보기에서도 그대로 동작한다.
- 검증 테스트: `test/dynamicQrLinks.test.mjs` (`npm test` 에 포함).
