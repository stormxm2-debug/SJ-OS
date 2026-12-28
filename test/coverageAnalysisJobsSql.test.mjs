// 고립 SQL 엔진(PGlite)에서 KB 보장분석 작업표 마이그레이션(20261229_coverage_analysis_jobs.sql)을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=/tmp/sj-health-sql-qa node --test test/coverageAnalysisJobsSql.test.mjs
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

const id = (n) => `0000000${n}-0000-4000-8000-00000000000${n}`
const [FC_A, FC_B, OWNER, INACTIVE, CUST_A, CUST_B, REG_A, REG_B] = [1, 2, 3, 4, 5, 6, 7, 8].map(id)
const sql = await readFile(new URL('../supabase/migrations/20261229_coverage_analysis_jobs.sql', import.meta.url), 'utf8')

async function setup() {
  const db = new PGlite()
  await db.exec(`
    create role authenticated nologin;
    create role anon nologin;
    create schema auth;
    grant usage on schema auth to authenticated, anon;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon;
    create table public.profiles (id uuid primary key, role text, status text default 'active');
    create function public.is_owner_or_admin() returns boolean language sql stable security definer set search_path to 'public' as $$
      select exists (select 1 from public.profiles where id = auth.uid() and role in ('owner', 'admin')) $$;
    create function public.is_active_staff() returns boolean language sql stable security definer set search_path to 'public' as $$
      select exists (select 1 from public.profiles where id = auth.uid() and coalesce(status, 'active') = 'active' and coalesce(role, '') <> '') $$;
    create table public.customers (id uuid primary key, owner_staff_id uuid not null references public.profiles(id), name text not null);
    alter table public.customers enable row level security;
    create policy customers_select on public.customers for select using (is_owner_or_admin() or owner_staff_id = auth.uid());
    create table public.customer_registrations (
      id uuid primary key, customer_id uuid not null references public.customers(id) on delete cascade, staff_id uuid not null references public.profiles(id));
    alter table public.customer_registrations enable row level security;
    create policy cust_reg_select on public.customer_registrations for select using (is_owner_or_admin() or staff_id = auth.uid());
    grant all on public.customers, public.customer_registrations to authenticated;
    insert into public.profiles values ('${FC_A}', 'fc', 'active'), ('${FC_B}', 'fc', 'active'), ('${OWNER}', 'owner', 'active'), ('${INACTIVE}', 'fc', 'inactive');
    insert into public.customers values ('${CUST_A}', '${FC_A}', '고객A'), ('${CUST_B}', '${FC_B}', '고객B');
    insert into public.customer_registrations values ('${REG_A}', '${CUST_A}', '${FC_A}'), ('${REG_B}', '${CUST_B}', '${FC_B}');
  `)
  await db.exec(sql)
  await db.exec(sql) // 멱등 — 두 번 실행해도 안전
  const as = async (user, fn, role = 'authenticated') => {
    await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${user}', false);`)
    try {
      return await fn((q, p) => db.query(q, p))
    } finally {
      await db.exec('reset role')
    }
  }
  return { db, as }
}
const INSERT = 'insert into public.coverage_analysis_jobs (customer_id, registration_id, insurer_key) values ($1, $2, $3)'

test('작업표 — 내 고객만 맡길 수 있고, 대기 중이면 겹쳐 만들어지지 않는다', { skip }, async () => {
  const { as } = await setup()
  await as(FC_A, async (q) => {
    await q(INSERT, [CUST_A, REG_A, 'kb손해'])
    const { rows } = await q('select staff_id, status, attempts from public.coverage_analysis_jobs')
    assert.deepEqual(rows, [{ staff_id: FC_A, status: 'requested', attempts: 0 }])
    await assert.rejects(q(INSERT, [CUST_A, null, 'kb손해']), (e) => e.code === '23505')
    await assert.rejects(q(INSERT, [CUST_B, null, 'kb손해']), (e) => e.code === '42501')
    await assert.rejects(q(INSERT, [CUST_A, REG_B, 'db손해']), (e) => e.code === '42501', '남의 등록 요청에 붙일 수 없다')
    // 끝난 뒤에는 다시 맡길 수 있다
    await q("update public.coverage_analysis_jobs set status = 'done'")
    await q(INSERT, [CUST_A, null, 'kb손해'])
  })
  // 대표도 다른 직원 고객은 맡기지 못한다(그 고객은 그 직원의 PC 가 한다)
  await as(OWNER, (q) => assert.rejects(q(INSERT, [CUST_A, null, 'kb손해']), (e) => e.code === '42501'))
  await as(INACTIVE, (q) => assert.rejects(q(INSERT, [CUST_A, null, 'kb손해']), (e) => e.code === '42501'))
})

test('작업표 — 남의 작업은 보이지도 바뀌지도 않고, 지우기와 주인 바꾸기는 막힌다', { skip }, async () => {
  const { as } = await setup()
  await as(FC_A, (q) => q(INSERT, [CUST_A, null, 'kb손해']))
  await as(FC_B, async (q) => {
    assert.equal((await q('select * from public.coverage_analysis_jobs')).rows.length, 0)
    assert.equal((await q("update public.coverage_analysis_jobs set status = 'failed' returning id")).rows.length, 0)
  })
  await as(FC_A, async (q) => {
    const claimed = await q("update public.coverage_analysis_jobs set status = 'running', attempts = 1, started_at = now(), updated_at = now() where status = 'requested' and attempts = 0 returning id")
    assert.equal(claimed.rows.length, 1)
    await assert.rejects(q('delete from public.coverage_analysis_jobs'), (e) => e.code === '42501')
    await assert.rejects(q(`update public.coverage_analysis_jobs set staff_id = '${FC_B}'`), (e) => e.code === '42501')
    await assert.rejects(q("update public.coverage_analysis_jobs set status = 'etc'"), (e) => e.code === '23514')
  })
  await as(FC_A, (q) => assert.rejects(q('select * from public.coverage_analysis_jobs'), (e) => e.code === '42501'), 'anon')
})
