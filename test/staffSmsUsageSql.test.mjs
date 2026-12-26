// 고립 SQL 엔진(PGlite)에서 회원별 문자 사용량 원장 마이그레이션(20261227_staff_sms_usage_logs.sql)을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=/workspace/work/tools/sj-health-sql-qa node --test test/staffSmsUsageSql.test.mjs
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
const skip = !PGlite && '격리 SQL QA 엔진 미설치 — SJ_HEALTH_SQL_QA_DIR=/workspace/work/tools/sj-health-sql-qa 참고'

const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const FC_A = id(1)
const FC_B = id(2)
const OFFICE = id(3)
const OWNER = id(4)
const ADMIN = id(5)
const INACTIVE = id(6)

const MIGRATION = new URL('../supabase/migrations/20261227_staff_sms_usage_logs.sql', import.meta.url)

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

    grant usage on schema public to authenticated, anon, service_role;
    alter default privileges in schema public grant all on tables to service_role;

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
        where p.id = auth.uid()
          and coalesce(p.status, 'active') = 'active'
          and coalesce(p.role, '') <> ''
      )
    $$;
    grant execute on function public.current_user_role() to authenticated, anon, service_role;
    grant execute on function public.is_owner_or_admin() to authenticated, anon, service_role;
    grant execute on function public.is_backoffice() to authenticated, anon, service_role;
    grant execute on function public.is_active_staff() to authenticated, anon, service_role;

    insert into public.profiles (id, name, role, status) values
      ('${FC_A}', '설계사A', 'sales', 'active'),
      ('${FC_B}', '설계사B', 'sales', 'active'),
      ('${OFFICE}', '총무', 'back-office', 'active'),
      ('${OWNER}', '대표', 'owner', 'active'),
      ('${ADMIN}', '관리자', 'admin', 'active'),
      ('${INACTIVE}', '퇴사자', 'sales', 'inactive');
  `)
  const sql = await readFile(MIGRATION, 'utf8')
  await db.exec(sql)
  await db.exec(sql) // 두 번 적용해도 깨지지 않는다(멱등)
  return db
}

async function as(db, uid, role = 'authenticated') {
  await db.exec(`reset role; select set_config('request.jwt.claim.role', '', false); set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
}

async function asService(db) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`)
}

const ROW_SQL = `insert into public.staff_sms_usage_logs (staff_id, kind, msg_type, unit_cost, masked_phone, provider_message_id, created_at)
  values ($1::uuid, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now())) returning *`

async function insertUsage(db, row) {
  return (
    await db.query(ROW_SQL, [
      row.staff ?? FC_A,
      row.kind ?? 'hyphen_auth',
      row.type ?? 'LMS',
      row.unitCost ?? 50,
      row.masked ?? '010-****-5678',
      row.pid === undefined ? 'msg-1' : row.pid,
      row.at ?? null
    ])
  ).rows[0]
}

test('staff_sms_usage_logs — 표·컬럼·인덱스·RLS 켜짐·멱등 적용', { skip }, async () => {
  const db = await setup()
  try {
    const cols = (await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name='staff_sms_usage_logs'`)).rows.map((r) => r.column_name)
    for (const c of ['id', 'staff_id', 'kind', 'msg_type', 'unit_cost', 'masked_phone', 'provider_message_id', 'created_at']) {
      assert.ok(cols.includes(c), `컬럼 ${c} 가 있어야 한다`)
    }
    const idx = (await db.query(`select indexname from pg_indexes where tablename = 'staff_sms_usage_logs'`)).rows.map((r) => r.indexname)
    assert.ok(idx.includes('staff_sms_usage_logs_staff_created_idx'))
    assert.ok(idx.includes('staff_sms_usage_logs_created_idx'))
    const rls = (await db.query(`select relrowsecurity from pg_class where relname = 'staff_sms_usage_logs'`)).rows[0]
    assert.equal(rls.relrowsecurity, true, 'RLS 가 켜져 있어야 한다')
    // 기본 단가 스냅샷 컬럼 기본값은 0 (서버가 보낸 시점 단가를 넣는다)
    const def = (await db.query(`select column_default from information_schema.columns where table_name='staff_sms_usage_logs' and column_name='unit_cost'`)).rows[0]
    assert.match(String(def.column_default), /0/)
  } finally {
    await db.close()
  }
})

test('staff_sms_usage_logs — service_role 만 INSERT. 번호 원문·토큰·이름 모양은 CHECK 가 거부', { skip }, async () => {
  const db = await setup()
  try {
    await asService(db)
    const ok = await insertUsage(db, {})
    assert.equal(ok.staff_id, FC_A)
    assert.equal(ok.masked_phone, '010-****-5678')
    assert.equal(ok.msg_type, 'LMS')
    assert.equal(ok.unit_cost, 50)
    assert.equal(ok.provider_message_id, 'msg-1')

    // 마스킹 번호만 허용 — 원문 번호(하이픈 유무 모두)·토큰·이름은 CHECK 로 거절
    for (const bad of ['01012345678', '010-1234-5678', '010-****-567', '입력토큰', '+82-10-1234-5678', '']) {
      await assert.rejects(() => insertUsage(db, { masked: bad }), /violates|check/i, `masked_phone=${bad}`)
    }
    // kind · msg_type · unit_cost CHECK
    await assert.rejects(() => insertUsage(db, { kind: 'phishing' }), /violates|check/i)
    await assert.rejects(() => insertUsage(db, { type: 'MMS' }), /violates|check/i)
    await assert.rejects(() => insertUsage(db, { unitCost: -1 }), /violates|check/i)
    // provider_message_id 는 null 또는 1~128자
    const noPid = await insertUsage(db, { pid: null })
    assert.equal(noPid.provider_message_id, null)
    await assert.rejects(() => insertUsage(db, { pid: 'x'.repeat(129) }), /violates|check/i)

    // 클라이언트(authenticated)는 INSERT·UPDATE·DELETE 권한이 없다 — SELECT 만.
    await as(db, OWNER)
    await assert.rejects(() => insertUsage(db, {}), /permission denied|violates row-level security/i)
    await assert.rejects(() => db.query(`update public.staff_sms_usage_logs set unit_cost = 0`), /permission denied|violates row-level security/i)
    await assert.rejects(() => db.query(`delete from public.staff_sms_usage_logs`), /permission denied|violates row-level security/i)
  } finally {
    await db.close()
  }
})

test('staff_sms_usage_logs — RLS: 재직 직원은 자기 행만, 대표·관리자·총무는 전 직원 행, 비활성은 없음', { skip }, async () => {
  const db = await setup()
  try {
    await asService(db)
    await insertUsage(db, { staff: FC_A, type: 'SMS', unitCost: 20, masked: '010-****-1111', at: '2026-12-10T01:00:00Z' })
    await insertUsage(db, { staff: FC_A, type: 'LMS', unitCost: 50, masked: '010-****-2222', at: '2026-12-11T01:00:00Z' })
    await insertUsage(db, { staff: FC_B, type: 'LMS', unitCost: 50, masked: '010-****-3333', at: '2026-12-12T01:00:00Z' })
    await insertUsage(db, { staff: INACTIVE, type: 'SMS', unitCost: 20, masked: '010-****-4444', at: '2026-12-13T01:00:00Z' })

    const view = async (uid) => {
      await as(db, uid)
      return (await db.query(`select staff_id, masked_phone from public.staff_sms_usage_logs`)).rows
    }
    // FC_A — 자기 행 2개만 (남의 행·비활성 행 없음)
    const a = await view(FC_A)
    assert.equal(a.length, 2)
    assert.ok(a.every((r) => r.staff_id === FC_A))
    // FC_B — 자기 행 1개만
    const b = await view(FC_B)
    assert.equal(b.length, 1)
    assert.equal(b[0].staff_id, FC_B)
    // 대표·관리자·총무 — 전 직원 4행
    for (const uid of [OWNER, ADMIN, OFFICE]) {
      const rows = await view(uid)
      assert.equal(rows.length, 4, `${uid} 은 전 직원 행을 본다`)
      assert.equal(new Set(rows.map((r) => r.staff_id)).size, 3, 'FC_A 2행 + FC_B·비활성 각 1행 = 직원 3명')
      assert.ok(rows.some((r) => r.staff_id === INACTIVE), '대표·관리자·총무는 비활성 직원의 과거 행도 본다')
    }
    // 비활성 직원 — 자기 행도 못 본다(재직 직원만)
    const inactive = await view(INACTIVE)
    assert.equal(inactive.length, 0)
    // anon — 아무것도 못 본다
    await db.exec(`reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);`)
    await assert.rejects(() => db.query(`select * from public.staff_sms_usage_logs`), /permission denied/i)
  } finally {
    await db.close()
  }
})
