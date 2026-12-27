/**
 * 고립 SQL 엔진(PGlite)에서 엔팩스 OTP 릴레이 마이그레이션을 실제로 실행해 검증한다.
 * 운영 DB·고객 데이터는 읽지 않는다(합성 값만).
 * 실행: SJ_HEALTH_SQL_QA_DIR=<pglite 설치 폴더> node --test test/enfaxOtpRelaySql.test.mjs
 *
 * 검증 범위
 *  1) 표·컬럼·CHECK·RLS + 멱등 적용(두 번 실행)
 *  2) anon · authenticated 는 표를 직접 읽거나 쓸 수 없다(권한 회수 + 정책 없음)
 *  3) claim_latest_enfax_otp — 최신 1건만 · 1회 소비(code NULL) · 다른 직원 것 접근 금지
 *  4) 3분 만료 행은 expired 로 닫히고 code 가 지워진다(꺼내지 못한다)
 *  5) CHECK — 끝난 행은 code NULL 강제 · 꺼내기 전 code 필수 · 형식(4~8자리) · 수명 상한
 *  6) 하루 지난 끝난 행 정리 · service_role 은 직원 무관하게 꺼낸다
 *  7) worker_otp_tokens — 64자 해시만, 클라이언트 접근 금지
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
let PGlite
try {
  ;({ PGlite } = require('@electric-sql/pglite'))
} catch {
  if (process.env.SJ_HEALTH_SQL_QA_DIR) {
    ;({ PGlite } = require(join(process.env.SJ_HEALTH_SQL_QA_DIR, 'node_modules/@electric-sql/pglite')))
  }
}
const skip = !PGlite && '격리 SQL QA 엔진 미설치 — SJ_HEALTH_SQL_QA_DIR=/tmp/sj-health-sql-qa 참고'

const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const FC_A = id(1)
const FC_B = id(2)
const INACTIVE = id(3)

const MIGRATION = new URL('../supabase/migrations/20261228_enfax_otp_relay.sql', import.meta.url)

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
    create function public.is_active_staff() returns boolean language sql stable security definer set search_path to 'public' as $$
      select exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and coalesce(p.status, 'active') = 'active' and coalesce(p.role, '') <> ''
      )
    $$;
    grant execute on function public.current_user_role() to authenticated, anon, service_role;
    grant execute on function public.is_active_staff() to authenticated, anon, service_role;
    grant usage on schema public to service_role;
    alter default privileges in schema public grant all on tables to service_role;

    insert into public.profiles (id, name, role, status) values
      ('${FC_A}', '설계사A', 'sales', 'active'),
      ('${FC_B}', '설계사B', 'sales', 'active'),
      ('${INACTIVE}', '퇴사자', 'sales', 'inactive');
  `)
  const sql = await readFile(MIGRATION, 'utf8')
  await db.exec(sql)
  await db.exec(sql) // 두 번 적용해도 깨지지 않는다(멱등)
  return db
}

async function as(db, uid, role = 'authenticated') {
  await db.exec(
    `reset role; select set_config('request.jwt.claim.role', '', false); set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`
  )
}

async function asService(db) {
  await db.exec(
    `reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`
  )
}

/** service_role(엣지 함수와 같은 경로)로 인증번호 1행 넣기. */
async function insertCode(db, { staff = FC_A, code = '123456', createdAgoMin = 0, ttlMin = 3 } = {}) {
  await asService(db)
  const rows = await db.query(
    `insert into public.enfax_otp_inbox (staff_id, code, created_at, expires_at)
     values ($1, $2, now() - ($3 || ' minutes')::interval, now() - ($3 || ' minutes')::interval + ($4 || ' minutes')::interval)
     returning id, status, code`,
    [staff, code, String(createdAgoMin), String(ttlMin)]
  )
  return rows.rows[0]
}

async function claim(db, staff, asUid = staff) {
  await as(db, asUid)
  const res = await db.query('select * from public.claim_latest_enfax_otp($1)', [staff])
  return res.rows
}

/** 오류가 나야 하는 SQL — 나면 통과, 안 나면 실패. */
async function expectError(db, sql, params = [], re = null) {
  let error = null
  try {
    await db.query(sql, params)
  } catch (e) {
    error = e
  }
  assert.ok(error, `오류가 나야 합니다: ${sql}`)
  if (re) assert.match(String(error.message ?? error), re)
}

test('표·컬럼·RLS 가 생기고 두 번 적용해도 안전하다', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  const cols = await db.query(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'enfax_otp_inbox' order by column_name`
  )
  assert.deepEqual(
    cols.rows.map((r) => r.column_name),
    ['code', 'consumed_at', 'created_at', 'expires_at', 'id', 'source', 'staff_id', 'status']
  )
  const rls = await db.query(
    `select relrowsecurity from pg_class where oid = 'public.enfax_otp_inbox'::regclass`
  )
  assert.equal(rls.rows[0].relrowsecurity, true)
  const tokenCols = await db.query(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'worker_otp_tokens' order by column_name`
  )
  assert.deepEqual(tokenCols.rows.map((r) => r.column_name), ['created_at', 'label', 'staff_id', 'token_hash', 'updated_at'])
})

test('anon · 로그인 직원도 표를 직접 읽거나 쓸 수 없다', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  await insertCode(db, { code: '424242' })
  for (const role of ['anon', 'authenticated']) {
    await as(db, role === 'anon' ? '' : FC_A, role)
    await expectError(db, 'select * from public.enfax_otp_inbox', [], /permission denied/)
    await expectError(
      db,
      `insert into public.enfax_otp_inbox (staff_id, code) values ('${FC_A}', '111111')`,
      [],
      /permission denied/
    )
    await expectError(db, 'select * from public.worker_otp_tokens', [], /permission denied/)
  }
})

test('최신 인증번호 1건만 꺼내고 즉시 지운다 — 두 번째 호출은 빈 결과', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  const older = await insertCode(db, { code: '111111', createdAgoMin: 2 })
  const newer = await insertCode(db, { code: '222222', createdAgoMin: 0 })
  assert.equal(older.status, 'pending')
  assert.equal(newer.code, '222222')

  const first = await claim(db, FC_A)
  assert.equal(first.length, 1)
  assert.equal(first[0].code, '222222', '가장 최근 것')
  assert.ok(first[0].created_at)

  await asService(db)
  const after = await db.query('select id, code, status, consumed_at from public.enfax_otp_inbox order by created_at')
  const consumed = after.rows.find((r) => r.id === newer.id)
  assert.equal(consumed.status, 'consumed')
  assert.equal(consumed.code, null, '꺼낸 인증번호는 DB 에 남지 않는다')
  assert.ok(consumed.consumed_at)

  const second = await claim(db, FC_A)
  assert.equal(second.length, 1)
  assert.equal(second[0].code, '111111', '다음 최신 것')
  const third = await claim(db, FC_A)
  assert.equal(third.length, 0)
})

test('다른 직원의 인증번호는 꺼낼 수 없다(회원별 격리)', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  await insertCode(db, { staff: FC_A, code: '777777' })
  await insertCode(db, { staff: FC_B, code: '888888' })

  await as(db, FC_B)
  const mine = await claim(db, FC_B)
  assert.equal(mine.length, 1)
  assert.equal(mine[0].code, '888888')

  const none = await claim(db, FC_A)
  assert.equal(none.length, 1)
  assert.equal(none[0].code, '777777')
})

test('3분이 지난 인증번호는 expired 로 닫히고 꺼낼 수 없다', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  const expired = await insertCode(db, { code: '999999', createdAgoMin: 5, ttlMin: 3 })
  const rows = await claim(db, FC_A)
  assert.equal(rows.length, 0)
  await asService(db)
  const after = await db.query('select status, code, consumed_at from public.enfax_otp_inbox where id = $1', [expired.id])
  assert.equal(after.rows[0].status, 'expired')
  assert.equal(after.rows[0].code, null)
  assert.equal(after.rows[0].consumed_at, null)
})

test('CHECK — 꺼내기 전에는 인증번호 필수, 끝난 행은 code NULL 강제, 형식·수명 상한', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  await asService(db)
  await expectError(db, `insert into public.enfax_otp_inbox (staff_id, code) values ('${FC_A}', null)`, [], /scrub_check/)
  await expectError(db, `insert into public.enfax_otp_inbox (staff_id, code) values ('${FC_A}', '123')`, [], /code/)
  await expectError(db, `insert into public.enfax_otp_inbox (staff_id, code) values ('${FC_A}', 'abcdef')`, [], /code/)
  await expectError(
    db,
    `insert into public.enfax_otp_inbox (staff_id, code, status) values ('${FC_A}', null, 'consumed')`,
    [],
    /scrub_check/
  )
  await expectError(
    db,
    `insert into public.enfax_otp_inbox (staff_id, code, expires_at) values ('${FC_A}', '123456', now() + interval '20 minutes')`,
    [],
    /ttl_check/
  )

  const row = await insertCode(db, { code: '121212' })
  await expectError(
    db,
    `update public.enfax_otp_inbox set status = 'consumed', consumed_at = now() where id = '${row.id}'`,
    [],
    /scrub_check/
  )
  // 제약을 지키면 된다 — code 를 같이 지운다.
  await db.query(
    `update public.enfax_otp_inbox set status = 'consumed', code = null, consumed_at = now() where id = $1`,
    [row.id]
  )
})

test('하루 지난 끝난 행은 정리되고, service_role 은 직원 무관하게 꺼낸다', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  await asService(db)
  const old = await db.query(
    `insert into public.enfax_otp_inbox (staff_id, code, status, created_at, consumed_at, expires_at)
     values ($1, null, 'consumed', now() - interval '2 days', now() - interval '2 days', now() - interval '2 days' + interval '3 minutes')
     returning id`,
    [FC_A]
  )
  await insertCode(db, { staff: FC_B, code: '313131' })

  // service_role 로 FC_B 것 꺼내기(엣지·서버 경로)
  await asService(db)
  const rows = await db.query('select * from public.claim_latest_enfax_otp($1)', [FC_B])
  assert.equal(rows.rows.length, 1)
  assert.equal(rows.rows[0].code, '313131')

  // FC_A 것도 정리 후 다시 부르면 하루 지난 행이 사라진다.
  await db.query('select * from public.claim_latest_enfax_otp($1)', [FC_A])
  const left = await db.query('select count(*)::int as n from public.enfax_otp_inbox where staff_id = $1 and status <> $2', [FC_A, 'pending'])
  assert.equal(left.rows[0].n, 0)
  assert.ok(old.rows[0].id)
})

test('기기 토큰 표 — 64자 해시만 저장', { skip }, async (t) => {
  const db = await setup()
  t.after(() => db.close())
  await asService(db)
  await db.query(`insert into public.worker_otp_tokens (staff_id, token_hash) values ($1, $2)`, [FC_A, 'a'.repeat(64)])
  await expectError(
    db,
    `insert into public.worker_otp_tokens (staff_id, token_hash) values ('${FC_B}', 'short')`,
    [],
    /token_hash/
  )
  await expectError(
    db,
    `insert into public.worker_otp_tokens (staff_id, token_hash) values ('${FC_B}', '${'z'.repeat(64)}')`,
    [],
    /token_hash/
  )
  const rows = await db.query('select count(*)::int as n from public.worker_otp_tokens')
  assert.equal(rows.rows[0].n, 1)
})
