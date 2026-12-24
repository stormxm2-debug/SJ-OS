-- 손해보험 10곳 고객등록 동의서 추가 — 보험사마다 동의함 체크가 8~12곳이다.
--  - 기존 registration_pre_consents.agreed_items 는 1~9(KB손해보험 9곳)만 허용했다.
--  - NH농협 10 · DB 11 · 롯데 12 · 메리츠 10 · 한화 12 · 현대 10 · 흥국 11 처럼 9곳을 넘는
--    보험사는 고객이 동의한 항목을 저장할 수 없어 제약을 1~12로 넓힌다.
--  - 적용 전: 앱 배포와 함께 운영 DB 에 적용한다(담당자 서명 저장이 막히지 않게).
--  - 이 파일은 20261223_registration_pre_consents.sql 을 먼저 적용한 DB 를 전제로 한다.

alter table public.registration_pre_consents
  drop constraint if exists registration_pre_consents_agreed_items_check;

alter table public.registration_pre_consents
  add constraint registration_pre_consents_agreed_items_check check (
    cardinality(agreed_items) between 1 and 12
    and agreed_items <@ array[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]::smallint[]
  );
