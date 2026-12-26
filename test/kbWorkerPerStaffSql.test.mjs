// 고립 SQL 엔진(PGlite)에서 '회원별 격리' 마이그레이션(20261224_kb_worker_per_staff.sql)을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=/tmp/sj-health-sql-qa node --test test/kbWorkerPerStaffSql.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
let PGlite
try {
  ({ PGlite } = require('@electric-sql/pglite'))
} catch {
  if (process.env.SJ_HEALTH_SQL_QA_DIR) ({ PGlite } = require(join(process.env.SJ_HEALTH_SQL_QA_DIR, 'node_modules/@electric-sql/pglite')))
}
const skip = !PGlite && '격리 SQL QA 엔진 미설치 — SJ_HEALTH_SQL_QA_DIR=/tmp/sj-health-sql-qa 참고'

const id = (n) => {
  const x = n.toString(16).padStart(2, '0')
  return `000000${x}-0000-4000-8000-0000000000${x}`
}
const FC_A = id(1)
const FC_B = id(2)
const OFFICE = id(3)
const OWNER = id(4)
const INACTIVE = id(5)
const CUST_A = id(6)
const CUST_B = id(7)
const REG_A = id(8)
const REG_A2 = id(9)
const REG_B = id(10)
const REG_DONE = id(11)
const REG_A3 = id(12)
const SIG = 'data:image/png;base64,iVBORw0KGgo='

const MIGRATIONS = [
  '../supabase/migrations/20261223_registration_pre_consents.sql',
  '../supabase/migrations/20261224_registration_pre_consents_max12.sql',
  '../supabase/migrations/20261224_enfax_fax_queue.sql',
  '../supabase/migrations/20261224_kb_worker_per_staff.sql',
  '../supabase/migrations/20261225_kb_register_requested_at.sql',
  '../supabase/migrations/20261225_kb_register_requested_at_partial.sql'
]

async function setup() {
  const db = new PGlite()
  await db.exec(`
    create role authenticated nologin;
    create role anon nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    grant usage on schema auth to authenticated, anon, service_role;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function auth.role() returns text language sql stable as $$
      select nullif(current_setting('request.jwt.claim.role', true), '')
    $$;
    grant execute on function auth.uid() to authenticated, anon, service_role;
    grant execute on function auth.role() to authenticated, anon, service_role;

    create table public.profiles (id uuid primary key, name text, role text, status text default 'active');
    create function public.current_user_role() returns text language sql stable security definer set search_path to 'public' as $$
      select role from public.profiles where id = auth.uid()
    $$;
    create function public.is_owner_or_admin() returns boolean language sql stable security definer set search_path to 'public' as $$
      select public.current_user_role() in ('owner', 'admin')
    $$;
    create function public.is_backoffice() returns boolean language sql stable security definer set search_path to 'public' as $$
      select public.current_user_role() = 'back-office'
    $$;
    create function public.is_active_staff() returns boolean language sql stable security definer set search_path to 'public' as $$
      select exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and coalesce(p.status, 'active') = 'active' and coalesce(p.role, '') <> ''
      )
    $$;
    grant execute on function public.current_user_role() to authenticated, anon, service_role;
    grant execute on function public.is_owner_or_admin() to authenticated, anon, service_role;
    grant execute on function public.is_backoffice() to authenticated, anon, service_role;
    grant execute on function public.is_active_staff() to authenticated, anon, service_role;

    create table public.customers (
      id uuid primary key,
      owner_staff_id uuid not null references public.profiles(id),
      name text not null,
      registered_insurers text[] default '{}'::text[] not null,
      updated_at timestamptz default now() not null
    );
    alter table public.customers enable row level security;
    create policy customers_select on public.customers for select to public
      using ((is_owner_or_admin() or owner_staff_id = auth.uid()));
    create policy customers_modify_own on public.customers for update to public
      using ((is_owner_or_admin() or owner_staff_id = auth.uid()))
      with check ((is_owner_or_admin() or owner_staff_id = auth.uid()));
    grant all on public.customers to anon, authenticated;

    create table public.customer_registrations (
      id uuid primary key,
      customer_id uuid not null references public.customers(id) on delete cascade,
      staff_id uuid not null references public.profiles(id) on delete cascade,
      insurers text[] not null,
      status text not null default 'requested' check (status in ('requested', 'done', 'rejected')),
      note text,
      requested_at timestamptz not null default now(),
      processed_at timestamptz,
      processed_by uuid
    );
    alter table public.customer_registrations enable row level security;
    create policy cust_reg_backoffice_read on public.customer_registrations for select to public using (is_backoffice());
    create policy cust_reg_backoffice_update on public.customer_registrations for update to public
      using (is_backoffice()) with check (is_backoffice());
    create policy cust_reg_insert on public.customer_registrations for insert to public with check ((staff_id = auth.uid()));
    create policy cust_reg_select on public.customer_registrations for select to public
      using ((is_owner_or_admin() or (staff_id = auth.uid())));
    create policy cust_reg_update_admin on public.customer_registrations for update to public
      using (is_owner_or_admin()) with check (is_owner_or_admin());
    grant all on public.customer_registrations to anon, authenticated;

    create table public.app_settings (
      key text primary key,
      value text,
      updated_by uuid,
      updated_at timestamptz default now() not null
    );
    alter table public.app_settings enable row level security;
    create policy app_settings_select on public.app_settings for select to authenticated using (is_active_staff());
    create policy app_settings_write on public.app_settings for all to authenticated
      using (is_owner_or_admin()) with check (is_owner_or_admin());
    grant all on public.app_settings to anon, authenticated;

    create publication supabase_realtime;
    grant usage on schema public to service_role;
    alter default privileges in schema public grant all on tables to service_role;

    insert into public.profiles (id, name, role, status) values
      ('${FC_A}', '설계사A', 'sales', 'active'),
      ('${FC_B}', '설계사B', 'sales', 'active'),
      ('${OFFICE}', '총무', 'back-office', 'active'),
      ('${OWNER}', '대표', 'owner', 'active'),
      ('${INACTIVE}', '퇴사자', 'sales', 'inactive');

    insert into public.customers (id, owner_staff_id, name, registered_insurers) values
      ('${CUST_A}', '${FC_A}', '고객A', '{삼성화재}'),
      ('${CUST_B}', '${FC_B}', '고객B', '{}');

    insert into public.customer_registrations (id, customer_id, staff_id, insurers, status) values
      ('${REG_A}', '${CUST_A}', '${FC_A}', '{KB손해보험}', 'requested'),
      ('${REG_A2}', '${CUST_A}', '${FC_A}', '{KB손해보험}', 'requested'),
      ('${REG_A3}', '${CUST_A}', '${FC_A}', '{KB손해보험}', 'requested'),
      ('${REG_B}', '${CUST_B}', '${FC_B}', '{KB손해보험}', 'requested'),
      ('${REG_DONE}', '${CUST_A}', '${FC_A}', '{KB손해보험}', 'done');
  `)
  for (const rel of MIGRATIONS) {
    const sql = await readFile(new URL(rel, import.meta.url), 'utf8')
    await db.exec(sql)
    await db.exec(sql) // 두 번 적용해도 깨지지 않는다(멱등)
  }
  return db
}

async function as(db, uid, role = 'authenticated') {
  await db.exec(`reset role; select set_config('request.jwt.claim.role', '', false); set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
}

async function asService(db) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`)
}

const raw = async (db, sql, params = []) => {
  await db.exec('reset role')
  return (await db.query(sql, params)).rows
}

const insertConsent = (db, reg, name = '홍길동') =>
  db.query(
    'insert into public.registration_pre_consents(registration_id, signer_name, agreed_items, signature_png) values ($1,$2,$3::smallint[],$4)',
    [reg, name, '{1,2,9}', SIG]
  )

const insertClaim = (db, { insurer = '삼성화재', fax = '05051611166', path = 'p.pdf', name = '홍길동' } = {}) =>
  db.query(
    `insert into public.enfax_fax_queue (kind, customer_name, insurer_name, fax_number, file_path, file_name)
     values ('claim', $1, $2, $3, $4, '청구서류.pdf') returning id, status, requested_by`,
    [name, insurer, fax, path]
  )

const claimQueue = async (db, worker = 'PC-1', kind = 'claim') =>
  (await db.query('select * from public.enfax_fax_queue_claim($1, $2)', [worker, kind])).rows

const finishQueue = async (db, rowId, status, note = null) =>
  (await db.query('select * from public.enfax_fax_queue_finish($1, $2, $3)', [rowId, status, note])).rows

test('회원별 격리 — 요청자 본인은 자기 고객등록 요청의 서명만 읽고, 다른 회원 서명은 볼 수 없다 (pre-consents SELECT)', { skip }, async () => {
  const db = await setup()
  try {
    // 담당자 A: 자기 요청(REG_A)에 서명 저장 → 자기 요청 서명을 읽을 수 있다(워커 fetchPreConsent)
    await as(db, FC_A)
    await insertConsent(db, REG_A)
    let rows = (await db.query('select registration_id from public.registration_pre_consents')).rows
    assert.deepEqual(rows.map((r) => r.registration_id), [REG_A])

    // 남의 요청(REG_B)에는 저장도, 조회도 불가
    await assert.rejects(() => insertConsent(db, REG_B), /row-level security/)
    await as(db, FC_B)
    rows = (await db.query('select registration_id from public.registration_pre_consents')).rows
    assert.deepEqual(rows, [], 'B 는 A 의 서명을 보지 못한다')
    await insertConsent(db, REG_B)
    rows = (await db.query('select registration_id from public.registration_pre_consents')).rows
    assert.deepEqual(rows.map((r) => r.registration_id), [REG_B])

    // 대표·총무는 기존처럼 전체를 본다
    for (const who of [OFFICE, OWNER]) {
      await as(db, who)
      const all = (await db.query('select registration_id from public.registration_pre_consents')).rows.map((r) => r.registration_id)
      assert.deepEqual(all.sort(), [REG_A, REG_B].sort())
    }

    // 퇴사자(비활성)·비로그인은 저장·조회 불가
    await as(db, INACTIVE)
    await assert.rejects(() => insertConsent(db, REG_A2), /row-level security/)
    await as(db, '', 'anon')
    await assert.rejects(() => db.query('select registration_id from public.registration_pre_consents'), /permission denied/)

    // 받았는지 확인 함수(registration_pre_consent_status)는 기존처럼 본인 요청만
    await as(db, FC_A)
    const st = (await db.query('select * from public.registration_pre_consent_status($1::uuid[])', [`{${REG_A},${REG_B}}`])).rows
    assert.deepEqual(st.map((r) => r.registration_id), [REG_A])
  } finally {
    await db.close()
  }
})

test('워커 RPC — 메모·팩스 접수·완료(+고객 보험사 병합)는 요청자 본인 또는 대표·관리자·총무만, 남의 요청은 false', { skip }, async () => {
  const db = await setup()
  try {
    // A 본인: 자기 요청 메모·팩스 표시·완료 모두 성공
    await as(db, FC_A)
    await insertConsent(db, REG_A)
    assert.equal((await db.query('select public.registration_worker_mark_note($1, $2)', [REG_A, '[KB자동화] 메모'])).rows[0].registration_worker_mark_note, true)
    // 빈 메모 거부
    await assert.rejects(() => db.query('select public.registration_worker_mark_note($1, $2)', [REG_A, '   ']), /메모 내용이 비어|22023/)
    // 남의 요청(B)은 false + 하나도 안 바뀐다
    assert.equal((await db.query('select public.registration_worker_mark_note($1, $2)', [REG_B, '남의 요청 메모'])).rows[0].registration_worker_mark_note, false)
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_B])).rows[0].registration_worker_mark_faxed, false)
    assert.equal((await db.query('select public.registration_worker_mark_done($1, $2, $3)', [REG_B, '남의 요청 완료', 'KB손해보험'])).rows[0].registration_worker_mark_done, false)

    // 팩스 접수 표시 → consent_faxed_at 기록 + 저장된 서명 자동 삭제(기존 트리거)
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_A])).rows[0].registration_worker_mark_faxed, true)
    let a = (await raw(db, 'select status, note, consent_faxed_at, processed_at from public.customer_registrations where id = $1', [REG_A]))[0]
    assert.ok(a.consent_faxed_at, '팩스 접수 시각이 기록된다')
    assert.equal(a.status, 'requested', '상태는 그대로')
    assert.equal((await raw(db, 'select count(*)::int as n from public.registration_pre_consents where registration_id = $1', [REG_A]))[0].n, 0, '서명은 자동 삭제')

    // A 본인 완료 처리 → status done · processed_by=A · 고객 보험사 병합(중복 제거)
    await as(db, FC_A)
    assert.equal((await db.query('select public.registration_worker_mark_done($1, $2, $3)', [REG_A2, '[KB자동화] 완료', 'KB손해보험'])).rows[0].registration_worker_mark_done, true)
    a = (await raw(db, 'select status, note, processed_at, processed_by from public.customer_registrations where id = $1', [REG_A2]))[0]
    assert.equal(a.status, 'done')
    assert.equal(a.note, '[KB자동화] 완료')
    assert.ok(a.processed_at)
    assert.equal(a.processed_by, FC_A)
    assert.deepEqual((await raw(db, 'select registered_insurers from public.customers where id = $1', [CUST_A]))[0].registered_insurers, ['삼성화재', 'KB손해보험'])

    // B 는 A 의 요청을 완료 처리하지 못한다
    await as(db, FC_B)
    assert.equal((await db.query('select public.registration_worker_mark_done($1, $2, $3)', [REG_A, '가로채기', 'KB손해보험'])).rows[0].registration_worker_mark_done, false)
    assert.equal((await db.query('select public.registration_worker_mark_note($1, $2)', [REG_A, '가로채기'])).rows[0].registration_worker_mark_note, false)
    const aStill = (await raw(db, 'select status, note from public.customer_registrations where id = $1', [REG_A]))[0]
    assert.equal(aStill.status, 'requested')
    assert.equal(aStill.note, '[KB자동화] 메모')

    // 대표는 남의 요청(B)도 완료 처리할 수 있고(기존 관리자 수동 처리 유지), 메모를 안 넘기면 기존 메모를 지우지 않는다
    await as(db, FC_B)
    await insertConsent(db, REG_B)
    await as(db, OFFICE)
    assert.equal((await db.query('select public.registration_worker_mark_note($1, $2)', [REG_B, '총무 메모'])).rows[0].registration_worker_mark_note, true)
    await as(db, OWNER)
    assert.equal((await db.query('select public.registration_worker_mark_done($1, $2, $3)', [REG_B, null, 'KB손해보험'])).rows[0].registration_worker_mark_done, true)
    const b = (await raw(db, 'select status, note, processed_by from public.customer_registrations where id = $1', [REG_B]))[0]
    assert.equal(b.status, 'done')
    assert.equal(b.note, '총무 메모', 'p_note 가 null 이면 기존 메모 유지')
    assert.equal(b.processed_by, OWNER)
    assert.deepEqual((await raw(db, 'select registered_insurers from public.customers where id = $1', [CUST_B]))[0].registered_insurers, ['KB손해보험'])

    // 이미 있는 보험사를 다시 병합해도 중복이 생기지 않는다
    assert.equal((await db.query('select public.registration_worker_mark_done($1, $2, $3)', [REG_A3, null, '삼성화재'])).rows[0].registration_worker_mark_done, true)
    assert.deepEqual((await raw(db, 'select registered_insurers from public.customers where id = $1', [CUST_A]))[0].registered_insurers, ['삼성화재', 'KB손해보험'])

    // 권한 없는 계정(퇴사·비로그인)은 42501 / permission denied
    await as(db, INACTIVE)
    for (const sql of [
      `select public.registration_worker_mark_note('${REG_A}', 'x')`,
      `select public.registration_worker_mark_faxed('${REG_A}')`,
      `select public.registration_worker_mark_done('${REG_A}', 'x', 'KB손해보험')`
    ]) {
      await assert.rejects(() => db.query(sql), /재직 직원 계정|42501/)
    }
    await as(db, '', 'anon')
    await assert.rejects(() => db.query(`select public.registration_worker_mark_note('${REG_A}', 'x')`), /permission denied/)
  } finally {
    await db.close()
  }
})

test('회원별 워커 락 — 자기 키(registration_worker_slot:<uid>)만 읽고 쓰고, 다른 회원 키·옛 공용 키는 못 쓴다 (app_settings RLS)', { skip }, async () => {
  const db = await setup()
  try {
    // 대표가 옛 공용 키와 다른 설정 한 줄을 미리 둔다
    await as(db, OWNER)
    await db.query(`insert into public.app_settings (key, value) values ('registration_worker_slot', 'legacy'), ('some_setting', 'v')`)

    // 설계사 A: 자기 키 INSERT·UPDATE 성공
    await as(db, FC_A)
    await db.query(`insert into public.app_settings (key, value) values ($1, 'v1')`, [`registration_worker_slot:${FC_A}`])
    const upd = await db.query(`update public.app_settings set value = 'v2' where key = $1 returning key`, [`registration_worker_slot:${FC_A}`])
    assert.equal(upd.rows.length, 1)
    // 다른 회원 키·옛 공용 키 INSERT 불가
    await assert.rejects(
      () => db.query(`insert into public.app_settings (key, value) values ($1, 'x')`, [`registration_worker_slot:${FC_B}`]),
      /row-level security/
    )
    await assert.rejects(
      () => db.query(`insert into public.app_settings (key, value) values ('registration_worker_slot', 'x')`),
      /row-level security/
    )
    // 남의 키·옛 공용 키 UPDATE 는 0행(보이지도, 바뀌지도 않는다)
    assert.equal((await db.query(`update public.app_settings set value = 'hack' where key = 'registration_worker_slot' returning key`)).rows.length, 0)
    assert.equal((await raw(db, `select value from public.app_settings where key = 'registration_worker_slot'`))[0].value, 'legacy')

    // A 는 자기 슬롯 키와 일반 설정만 보고, 남의 슬롯 키는 볼 수 없다
    await as(db, FC_B)
    await db.query(`insert into public.app_settings (key, value) values ($1, 'b1')`, [`registration_worker_slot:${FC_B}`])
    let visible = (await db.query('select key from public.app_settings order by key')).rows.map((r) => r.key)
    assert.deepEqual(visible, ['registration_worker_slot', 'registration_worker_slot:' + FC_B, 'some_setting'].sort(), 'B 는 자기 슬롯 키·일반 설정만 본다')

    await as(db, FC_A)
    visible = (await db.query('select key from public.app_settings order by key')).rows.map((r) => r.key)
    assert.deepEqual(visible, ['registration_worker_slot', 'registration_worker_slot:' + FC_A, 'some_setting'].sort(), 'A 는 B 슬롯 키를 보지 못한다')

    // 대표·관리자는 전부 보고 쓸 수 있다(기존 관리자 동작 유지)
    await as(db, OWNER)
    visible = (await db.query('select key from public.app_settings order by key')).rows.map((r) => r.key)
    assert.deepEqual(visible, ['registration_worker_slot', 'registration_worker_slot:' + FC_A, 'registration_worker_slot:' + FC_B, 'some_setting'].sort())
    assert.equal((await db.query(`update public.app_settings set value = 'admin' where key = $1 returning key`, [`registration_worker_slot:${FC_B}`])).rows.length, 1)

    // 퇴사자·비로그인은 쓰지도 읽지도 못한다
    await as(db, INACTIVE)
    await assert.rejects(
      () => db.query(`insert into public.app_settings (key, value) values ($1, 'x')`, [`registration_worker_slot:${INACTIVE}`]),
      /row-level security/
    )
    await as(db, '', 'anon')
    assert.equal((await db.query('select key from public.app_settings')).rows.length, 0, '비로그인은 아무 슬롯도 못 본다')
    await assert.rejects(
      () => db.query(`insert into public.app_settings (key, value) values ('registration_worker_slot', 'x')`),
      /row-level security/
    )
  } finally {
    await db.close()
  }
})

test('enfax_fax_queue — 선점은 requested_by = 내 계정인 자기 요청만(다른 회원·대표도 남의 건 못 가져감), service_role 은 전체', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const a = (await insertClaim(db, { name: 'A고객', insurer: '삼성화재' })).rows[0]
    await as(db, FC_B)
    const b = (await insertClaim(db, { name: 'B고객', insurer: 'DB손해보험', fax: '05051814862' })).rows[0]
    await as(db, OWNER)
    const o = (await insertClaim(db, { name: '대표고객', insurer: '현대해상', fax: '05051702020' })).rows[0]

    // A 의 워커: 자기 것(a)만 가져간다 — B 가 먼저 올렸어도 B 것은 건드리지 않는다
    await as(db, FC_A)
    const pickA = await claimQueue(db, 'A-PC')
    assert.deepEqual(pickA.map((r) => r.id), [a.id])
    assert.equal(pickA[0].status, 'processing')
    assert.equal((await claimQueue(db, 'A-PC')).length, 0, '남의 대기 건은 가져가지 않는다')

    // 대표도 남의 건(B· A의 나머지)은 가져가지 못하고 자기 것(o)만 가져간다
    await as(db, OWNER)
    const pickO = await claimQueue(db, 'OWNER-PC')
    assert.deepEqual(pickO.map((r) => r.id), [o.id])

    // B 는 자기 것(b)만
    await as(db, FC_B)
    const pickB = await claimQueue(db, 'B-PC')
    assert.deepEqual(pickB.map((r) => r.id), [b.id])
    assert.equal((await raw(db, 'select status from public.enfax_fax_queue where id = $1', [a.id]))[0].status, 'processing', 'A 의 건은 A 것')

    // 마감: A 본인은 자기 processing 행만, B 는 A 행을 마감하지 못한다
    await as(db, FC_B)
    assert.equal((await finishQueue(db, a.id, 'sent', '가로채기')).length, 0)
    assert.equal((await finishQueue(db, b.id, 'sent', 'B 발송 완료'))[0].status, 'sent')
    await as(db, FC_A)
    assert.equal((await finishQueue(db, a.id, 'failed', 'A 실패'))[0].status, 'failed')
    assert.equal((await finishQueue(db, b.id, 'failed', 'B 건 가로채기')).length, 0)

    // 대표·총무는 기존처럼 processing 행을 마감할 수 있다(관리자 수동 처리 유지)
    await as(db, OFFICE)
    assert.equal((await finishQueue(db, o.id, 'sent', '총무 마감'))[0].status, 'sent')

    // service_role 은 회원 구분 없이 모든 pending 을 선점·마감한다(서버·관리 도구용)
    await as(db, FC_B)
    const b2 = (await insertClaim(db, { name: 'B고객2', insurer: 'DB손해보험', fax: '05051814862' })).rows[0]
    await asService(db)
    await db.query(`insert into public.enfax_fax_queue (kind, insurer_name, fax_number, file_path) values ('claim', '삼성화재', '05051611166', 'svc.pdf')`)
    const svc1 = await claimQueue(db, 'SVC')
    assert.equal(svc1.length, 1)
    assert.equal(svc1[0].id, b2.id, 'service_role 은 다른 회원(B)의 대기 건도 가져간다')
    const svc2 = await claimQueue(db, 'SVC')
    assert.equal(svc2.length, 1)
    assert.equal((await finishQueue(db, svc2[0].id, 'sent', '서버'))[0].status, 'sent')

    // 퇴사자(비활성)·비로그인은 선점·마감 불가
    await as(db, INACTIVE)
    await assert.rejects(() => claimQueue(db, 'X'), /재직 직원 계정|42501/)
    await as(db, '', 'anon')
    await assert.rejects(() => claimQueue(db, 'X'), /permission denied/)
  } finally {
    await db.close()
  }
})

test('고객등록 진행 요청(register_requested_at) — 팩스 접수된 대기 요청에만 본인·대표·총무가 기록, 남의 요청·미팩스·완료는 false', { skip }, async () => {
  const db = await setup()
  try {
    const markRequested = async (reg) =>
      (await db.query('select public.registration_worker_mark_register_requested($1)', [reg])).rows[0]
        .registration_worker_mark_register_requested

    // 팩스 접수 표시(승인 대기) — A 본인 요청 2건, 대표가 B 요청·완료된 요청
    await as(db, FC_A)
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_A])).rows[0].registration_worker_mark_faxed, true)
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_A2])).rows[0].registration_worker_mark_faxed, true)

    // 팩스 전 요청(REG_A3)에는 진행 요청을 기록할 수 없다
    assert.equal(await markRequested(REG_A3), false)

    // 남의 요청(B)은 false + 아무것도 안 바뀐다
    await as(db, FC_B)
    assert.equal(await markRequested(REG_A), false)

    // A 본인: 자기 승인 대기 요청에 기록 → status 는 그대로 requested
    await as(db, FC_A)
    assert.equal(await markRequested(REG_A), true)
    let a = (await raw(db, 'select status, register_requested_at from public.customer_registrations where id = $1', [REG_A]))[0]
    assert.ok(a.register_requested_at, 'register_requested_at 이 기록된다')
    assert.equal(a.status, 'requested', '상태는 그대로')

    // 이미 기록된 시각은 다시 요청해도 덮어쓰지 않는다(coalesce — 재요청·취소 방어)
    await raw(db, "update public.customer_registrations set register_requested_at = '2026-12-25T00:00:00Z' where id = $1", [REG_A])
    await as(db, FC_A)
    assert.equal(await markRequested(REG_A), true)
    const kept = (await raw(db, 'select register_requested_at from public.customer_registrations where id = $1', [REG_A]))[0]
      .register_requested_at
    assert.equal(new Date(kept).toISOString(), '2026-12-25T00:00:00.000Z', '재요청해도 시각이 바뀌지 않는다')

    // 총무(OFFICE)는 A 의 다른 승인 대기 요청(A2)에 기록할 수 있다
    await as(db, OFFICE)
    assert.equal(await markRequested(REG_A2), true)

    // 대표(OWNER)는 B 의 승인 대기 요청에 기록할 수 있다 — 단 팩스 접수 전에는 false
    await as(db, OWNER)
    assert.equal(await markRequested(REG_B), false, '팩스 접수 전에는 진행 요청 불가')
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_B])).rows[0].registration_worker_mark_faxed, true)
    assert.equal(await markRequested(REG_B), true)
    // 완료(done) 요청은 팩스 접수 표시가 있어도 false
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_DONE])).rows[0].registration_worker_mark_faxed, true)
    assert.equal(await markRequested(REG_DONE), false, '완료된 요청은 진행 요청 불가')

    // 진행 상태 조회 RPC 에 register_requested_at 이 포함된다(진행 대기 배지)
    await as(db, FC_A)
    const st = (await db.query('select * from public.registration_pre_consent_status($1::uuid[])', [`{${REG_A}}`])).rows[0]
    assert.ok(st.register_requested_at, 'registration_pre_consent_status 가 register_requested_at 을 돌려준다')
    assert.ok(st.faxed_at)

    // 퇴사자(비활성)·비로그인은 거부
    await as(db, INACTIVE)
    await assert.rejects(() => markRequested(REG_A), /재직 직원 계정|42501/)
    await as(db, '', 'anon')
    await assert.rejects(() => db.query(`select public.registration_worker_mark_register_requested('${REG_A}')`), /permission denied/)
  } finally {
    await db.close()
  }
})

test('수동 팩스 고객등록 — consent_faxed_at 이 비어 있어도 한 번에 기록(총무·대표 표 UPDATE RLS) · 요청자 본인은 RPC 로 이어 기록', { skip }, async () => {
  const db = await setup()
  try {
    const guardedUpdate = async (reg) =>
      (
        await db.query(
          `update public.customer_registrations
              set consent_faxed_at = now(), register_requested_at = now()
            where id = $1 and status = 'requested' and consent_faxed_at is null and register_requested_at is null
            returning id`,
          [reg]
        )
      ).rows

    // 총무(OFFICE, back-office) — 표 UPDATE 한 번으로 consent_faxed_at + register_requested_at 기록
    await as(db, OFFICE)
    await insertConsent(db, REG_A)
    assert.equal((await guardedUpdate(REG_A)).length, 1)
    let a = (await raw(db, 'select status, consent_faxed_at, register_requested_at from public.customer_registrations where id = $1', [REG_A]))[0]
    assert.ok(a.consent_faxed_at, 'consent_faxed_at 기록')
    assert.ok(a.register_requested_at, 'register_requested_at 기록')
    assert.equal(a.status, 'requested', '상태는 그대로')
    assert.equal(
      (await raw(db, 'select count(*)::int as n from public.registration_pre_consents where registration_id = $1', [REG_A]))[0].n,
      0,
      '남아 있던 서명은 팩스 접수 표시와 함께 자동 삭제(기존 트리거)'
    )
    // 이미 기록된 요청은 다시 UPDATE 하지 않는다(0행 — 시각 유지)
    await as(db, OWNER)
    assert.equal((await guardedUpdate(REG_A)).length, 0, '이미 기록된 요청은 건드리지 않는다')

    // 요청자 본인(FC_A, sales) — 같은 표 UPDATE 는 RLS 로 0행, 기존 RPC 두 개로 이어서 기록된다
    await as(db, FC_A)
    assert.equal((await guardedUpdate(REG_A2)).length, 0, '요청자 본인은 직접 UPDATE 0행(RLS)')
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_A2])).rows[0].registration_worker_mark_faxed, true)
    assert.equal(
      (await db.query('select public.registration_worker_mark_register_requested($1)', [REG_A2])).rows[0]
        .registration_worker_mark_register_requested,
      true
    )
    a = (await raw(db, 'select consent_faxed_at, register_requested_at from public.customer_registrations where id = $1', [REG_A2]))[0]
    assert.ok(a.consent_faxed_at)
    assert.ok(a.register_requested_at)

    // 남의 요청(B)은 표 UPDATE 0행 + RPC 도 false
    await as(db, FC_A)
    assert.equal((await guardedUpdate(REG_B)).length, 0)
    assert.equal((await db.query('select public.registration_worker_mark_faxed($1)', [REG_B])).rows[0].registration_worker_mark_faxed, false)
    assert.equal(
      (await db.query('select public.registration_worker_mark_register_requested($1)', [REG_B])).rows[0]
        .registration_worker_mark_register_requested,
      false
    )

    // 진행 상태 조회에 두 값이 모두 보인다 — 워커 fetchPreConsent 가 'register_only' 로 판정하는 상태
    await as(db, FC_A)
    const st = (await db.query('select * from public.registration_pre_consent_status($1::uuid[])', [`{${REG_A2}}`])).rows[0]
    assert.ok(st.faxed_at)
    assert.ok(st.register_requested_at)
    assert.equal(st.kb_registered_at, null)
  } finally {
    await db.close()
  }
})

test('부분 완료(kb_registered_at) — 다른 보험사가 섞인 요청에서 이 보험사만 기록(고객 병합·진행 요청 해제), 남의 요청·완료는 false', { skip }, async () => {
  const db = await setup()
  try {
    const markPartial = async (reg, insurer = 'KB손해보험') =>
      (
        await db.query('select public.registration_worker_mark_partial_done($1, $2, $3)', [reg, '[KB자동화] KB손해보험 등록 완료', insurer])
      ).rows[0].registration_worker_mark_partial_done

    // A 본인 요청(REG_A — 고객A 는 이미 '삼성화재' 보유)에 팩스 접수 + 진행 요청이 있는 상태
    await as(db, FC_A)
    await db.query('select public.registration_worker_mark_faxed($1)', [REG_A])
    await db.query('select public.registration_worker_mark_register_requested($1)', [REG_A])
    assert.equal(await markPartial(REG_A), true)

    let a = (await raw(db, 'select status, kb_registered_at, register_requested_at, note from public.customer_registrations where id = $1', [REG_A]))[0]
    assert.equal(a.status, 'requested', '요청 전체는 완료로 바꾸지 않는다')
    assert.ok(a.kb_registered_at, 'kb_registered_at 이 기록된다')
    assert.equal(a.register_requested_at, null, '진행 요청을 소비해 재실행 때 다시 집지 않는다')
    assert.match(a.note, /KB손해보험 등록 완료/)
    const cust = (await raw(db, 'select registered_insurers from public.customers where id = $1', [CUST_A]))[0]
    assert.deepEqual(cust.registered_insurers, ['삼성화재', 'KB손해보험'], '고객 보험사에 중복 없이 병합')

    // 두 번째 호출도 성공하되 시각은 유지(멱등)
    await as(db, FC_A)
    assert.equal(await markPartial(REG_A), true)
    a = (await raw(db, 'select kb_registered_at from public.customer_registrations where id = $1', [REG_A]))[0]
    const keptAt = a.kb_registered_at
    assert.ok(keptAt)

    // 남의 요청(REG_B)은 false + 아무것도 안 바뀐다
    await as(db, FC_A)
    assert.equal(await markPartial(REG_B), false)
    const b = (await raw(db, 'select kb_registered_at from public.customer_registrations where id = $1', [REG_B]))[0]
    assert.equal(b.kb_registered_at, null)

    // 완료된 요청(REG_DONE)은 false
    await as(db, FC_A)
    assert.equal(await markPartial(REG_DONE), false)

    // 퇴사자(비활성)·비로그인은 거부
    await as(db, INACTIVE)
    await assert.rejects(() => markPartial(REG_A), /재직 직원 계정|42501/)
    await as(db, '', 'anon')
    await assert.rejects(() => db.query(`select public.registration_worker_mark_partial_done('${REG_A}')`), /permission denied/)

    // 진행 상태 조회 RPC 가 kb_registered_at 을 돌려준다(부분 완료 배지)
    await as(db, FC_A)
    const st = (await db.query('select * from public.registration_pre_consent_status($1::uuid[])', [`{${REG_A}}`])).rows[0]
    assert.ok(st.kb_registered_at, 'registration_pre_consent_status 가 kb_registered_at 을 돌려준다')
    assert.equal(st.register_requested_at, null)
  } finally {
    await db.close()
  }
})
