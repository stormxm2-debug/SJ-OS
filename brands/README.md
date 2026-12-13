# 회사별 배포 (브랜드)

같은 앱을 회사 이름·마크·전용 서버만 바꿔 따로 배포한다. SJ INVEST 는 기본값이라 폴더가 없다.

- `brands/<id>/brand.env` — 빌드 설정(공개 값만). `VITE_BRAND_*` 설명은 `src/renderer/src/brand/brand.ts`
- `brands/<id>/mark.png` — 화면 로고 옆 마크 (배포 시 `/brand/mark.png`)
- `brands/<id>/icon-512.png` — 홈 화면 앱 아이콘

빌드: `npm run build:web:brand -- <id>` (예: `npm run build:web:brand -- jhflow`)

비밀 키(AI·문자·팩스 등)는 절대 여기에 넣지 않는다 — 그 회사 전용 서버의 시크릿에만 넣는다.
