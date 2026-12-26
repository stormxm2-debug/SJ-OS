## 왜

`main` 병합 시 Supabase 자동 배포(`supabase-deploy.yml`)는 **엣지 함수는 잘 올리지만 DB 마이그레이션(SQL)은 항상 건너뛰고** 있었습니다. 그래서 새 SQL은 지금까지 대표가 Supabase SQL 편집기에서 직접 실행해야 했습니다.

### 실제로 막힌 이유 (2026-12-27 확인)

1. **DB 비밀번호 시크릿이 없음** — 최근 실행(PR #554 병합, run `51981775644`) 로그:
   `SUPABASE_DB_PASSWORD:` (빈 값) → `::warning::SUPABASE_DB_PASSWORD 가 등록되지 않았습니다 — 운영 DB 에 직접 적용했는지 확인하세요: 20261227_staff_sms_usage_logs.sql`
2. **설령 비밀번호를 넣어도 파일명 검사에서 또 막힘** — 워크플로가 `^[0-9]{14}_.+\.sql$`(14자리 시각)와 중복 버전 없음만 허용:
   - 14자리 형식이 아닌 파일: **69 / 69개** (전부 `20260719_...` 같은 8자리 날짜 이름)
   - 같은 앞자리가 겹치는 버전 그룹: **16개** (예: `20261226` 2개, `20261201` 5개)
3. **운영 DB의 마이그레이션 이력(129건)은 전부 14자리**(`20261225121804` 등)라 저장소 파일 이름(8자리)과 하나도 맞지 않음 → `supabase db push --include-all` 은 옛 SQL 69개를 전부 다시 실행하려 듬.
4. 게다가 실행이 "건너뜀"으로 성공 처리되면 기준 커밋이 전진해서 그 SQL은 다시 후보에 들지 않음.

→ 그래서 **`SUPABASE_DB_PASSWORD` 시크릿만 추가하는 것으로는 자동화가 켜지지 않습니다.** (1 secret + 1 tweak 가 아니라, 이 워크플로를 쓰는 한 DB 비밀번호로는 안전하게 켤 수 없음)

## 바꾼 것 — 워크플로 1개 파일만 (새 시크릿 0개)

`.github/workflows/supabase-deploy.yml` 의 **DB 마이그레이션** 스텝만 교체:

- `supabase link` / `supabase db push` / 14자리 파일명 검사 제거
- 이미 엣지 함수 배포에 쓰는 **`SUPABASE_ACCESS_TOKEN`** 으로 Supabase Management API
  `POST https://api.supabase.com/v1/projects/{ref}/database/query` 를 호출해,
  **직전 성공 배포 이후 바뀐 마이그레이션 파일(pick 단계의 `migrations`)만** 파일 내용 그대로 실행
- 성공(HTTP 200/201)한 파일은 Step Summary 표에 `완료`, 실패하면 `::error` + 스텝 실패(`exit 1`)
  → 실패한 실행은 성공 이력이 아니므로 기준 커밋이 전진하지 않고, 다음 배포에서 그 SQL을 다시 시도
  → 마이그레이션이 실패하면 기존과 동일하게 엣지 함수도 배포하지 않음
- 변경 파일이 없으면 기존처럼 조용히 통과

### 동작 요약

| 상황 | 결과 |
|---|---|
| `supabase/migrations/*.sql` 이 바뀐 PR 병합 | 바뀐 파일만 자동 실행 → 성공 시 그다음 엣지 함수 배포 |
| SQL 실행 실패 | 워크플로 빨간 X, 함수 배포 중단, 다음 배포 때 재시도 |
| SQL 변경 없는 병합 | "바뀐 파일 없음" 통지 후 그대로 함수 배포 |

## 검증

- `yaml.safe_load` 통과, 추출한 스텝 스크립트 `bash -n` 통과
- 로컬 시뮬레이션(curl 스텁): 201 → `완료` 요약·exit 0 / 400 → `::error`·exit 1 / 변경 없음 → notice·exit 0
- `20261227_staff_sms_usage_logs.sql` 를 JSON 본문으로 감싼 길이 3114자 = 원본 파일과 동일 확인

## 참고

- `20261227_staff_sms_usage_logs.sql` 은 이 PR 과 별개로 **이미 운영 DB에 적용 완료**(SQL 편집기에서 실행, 표·RLS·정책 확인).
- 손으로 함수만 배포하는 `workflow_dispatch` 는 기존과 같이 마이그레이션을 실행하지 않습니다(바뀐 파일 기준이라 `workflow_dispatch` 에서는 목록이 비어 있음).
- 병합 전까지는 아무 동작도 바뀌지 않습니다.
