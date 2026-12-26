// 고립 SQL 엔진(PGlite)에서 자동청구 팩스 안전 가드 마이그레이션(20261226_claim_fax_safety_guards.sql)을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=/workspace/work/tools/sj-health-sql-qa node --test test/claimFaxSafetySql.test.mjs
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

const MIGRATION = new URL('../supabase/migrations/20261226_claim_fax_safety_guards.sql', import.meta.url)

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
    grant execute on function auth.uid() to authenticated, anon, service_role;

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
    grant execute on function public.current_user_role() to authenticated, anon, service_role;
    grant execute on function public.is_owner_or_admin() to authenticated, anon, service_role;
    grant execute on function public.is_backoffice() to authenticated, anon, service_role;

    -- 20261226 마이그레이션 전 모양(새 컬럼 없음 · status CHECK 에 unknown 없음)
    create table public.claim_fax_submissions (
      id uuid primary key default gen_random_uuid(),
      staff_id uuid not null references public.profiles(id) on delete cascade,
      customer_name text,
      documents jsonb not null default '[]'::jsonb,
      consent boolean not null default false,
      note text,
      created_at timestamptz not null default now()
    );
    create table public.claim_fax_targets (
      id uuid primary key default gen_random_uuid(),
      submission_id uuid not null references public.claim_fax_submissions(id) on delete cascade,
      insurer text not null,
      fax text not null default '',
      file_paths text[] not null default '{}',
      status text not null default 'queued' check (status in ('queued','sending','sent','failed')),
      provider_group_id text,
      error text,
      sent_at timestamptz,
      created_at timestamptz not null default now()
    );

    -- Supabase 처럼 authenticated 에게 표 조회 권한을 준다(실제 운영은 RLS 가 행을 좁힌다 — 여기선 함수 권한만 본다)
    grant select on public.claim_fax_targets, public.claim_fax_submissions to authenticated;

    insert into public.profiles (id, name, role, status) values
      ('${FC_A}', '설계사A', 'fc', 'active'),
      ('${FC_B}', '설계사B', 'fc', 'active'),
      ('${OFFICE}', '총무', 'back-office', 'active'),
      ('${OWNER}', '대표', 'owner', 'active'),
      ('${ADMIN}', '관리자', 'admin', 'active');
  `)
  const sql = await readFile(MIGRATION, 'utf8')
  await db.exec(sql)
  await db.exec(sql) // 두 번 적용해도 깨지지 않는다(멱등)
  return db
}

async function as(db, uid, role = 'authenticated') {
  await db.exec(`reset role; select set_config('request.jwt.claim.role', '', false); set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
}

const addSubmission = async (db, staffId, name = '홍길동') =>
  (await db.query(
    `insert into public.claim_fax_submissions (staff_id, customer_name, consent, note) values ($1, $2, true, 'KB손해보험 고객등록 동의서') returning id`,
    [staffId, name]
  )).rows[0].id

const addTarget = async (db, submissionId, status = 'queued') =>
  (await db.query(
    `insert into public.claim_fax_targets (submission_id, insurer, fax, file_paths, status) values ($1, 'KB손해보험 고객등록동의서', '05051364943', array['a.pdf'], $2) returning id`,
    [submissionId, status]
  )).rows[0].id

test('claim_fax 안전 가드 SQL — 새 컬럼·결과불명 상태·인덱스·멱등 적용', { skip }, async () => {
  const db = await setup()
  try {
    const cols = (await db.query(
      `select column_name from information_schema.columns where table_schema='public' and table_name='claim_fax_targets'`
    )).rows.map((r) => r.column_name)
    for (const c of ['request_id', 'receipt_confirmed_at', 'receipt_confirmed_by']) assert.ok(cols.includes(c), `컬럼 ${c}`)
    const idx = (await db.query(`select indexname from pg_indexes where tablename='claim_fax_targets'`)).rows.map((r) => r.indexname)
    assert.ok(idx.includes('claim_fax_targets_request_idx'))

    const sub = await addSubmission(db, FC_A)
    // 결과불명('unknown') 허용
    const unknownId = await addTarget(db, sub, 'unknown')
    assert.ok(unknownId)
    // 기존 상태도 그대로
    for (const st of ['queued', 'sending', 'sent', 'failed']) assert.ok(await addTarget(db, sub, st), st)
    // 이상한 상태는 여전히 막힌다
    await assert.rejects(() => addTarget(db, sub, 'weird'), /check constraint|violates/i)
  } finally {
    await db.close()
  }
})

test('confirm_claim_fax_receipt — 제출 소유자·대표/관리자·총무만 체크, 확인 시각·확인자를 남기고 상태는 그대로', { skip }, async () => {
  const db = await setup()
  try {
    const subA = await addSubmission(db, FC_A, '고객A')
    const tA = await addTarget(db, subA, 'unknown')
    const subB = await addSubmission(db, FC_B, '고객B')
    const tB = await addTarget(db, subB, 'unknown')

    // 설계사 B(남의 제출)는 체크할 수 없다
    await as(db, FC_B)
    await assert.rejects(() => db.query('select public.confirm_claim_fax_receipt($1)', [tA]), /권한|42501/)
    // 존재하지 않는 대상도 권한 오류
    await assert.rejects(() => db.query('select public.confirm_claim_fax_receipt($1)', [id(9)]), /권한|42501/)

    // 소유자 FC_A 는 자기 제출을 체크할 수 있다
    await as(db, FC_A)
    assert.equal((await db.query('select public.confirm_claim_fax_receipt($1) as ok', [tA])).rows[0].ok, true)
    let row = (await db.query('select status, receipt_confirmed_at, receipt_confirmed_by from public.claim_fax_targets where id=$1', [tA])).rows[0]
    assert.equal(row.status, 'unknown', '상태는 결과불명 그대로 둔다')
    assert.ok(row.receipt_confirmed_at, '확인 시각 기록')
    assert.equal(row.receipt_confirmed_by, FC_A)

    // 두 번 불러도 처음 확인 시각·확인자가 유지된다
    const firstAt = row.receipt_confirmed_at
    await db.query('select public.confirm_claim_fax_receipt($1)', [tA])
    row = (await db.query('select receipt_confirmed_at, receipt_confirmed_by from public.claim_fax_targets where id=$1', [tA])).rows[0]
    assert.equal(new Date(row.receipt_confirmed_at).toISOString(), new Date(firstAt).toISOString())
    assert.equal(row.receipt_confirmed_by, FC_A)

    // 총무(back-office)는 남의 제출도 체크할 수 있다
    await as(db, OFFICE)
    assert.equal((await db.query('select public.confirm_claim_fax_receipt($1) as ok', [tB])).rows[0].ok, true)
    row = (await db.query('select receipt_confirmed_by from public.claim_fax_targets where id=$1', [tB])).rows[0]
    assert.equal(row.receipt_confirmed_by, OFFICE)

    // 대표·관리자도 가능
    await as(db, OWNER)
    assert.equal((await db.query('select public.confirm_claim_fax_receipt($1) as ok', [tA])).rows[0].ok, true)
    await as(db, ADMIN)
    assert.equal((await db.query('select public.confirm_claim_fax_receipt($1) as ok', [tA])).rows[0].ok, true)

    // anon 은 실행할 수 없다
    await as(db, '', 'anon')
    await assert.rejects(() => db.query('select public.confirm_claim_fax_receipt($1)', [tA]), /permission denied|권한/)
  } finally {
    await db.close()
  }
})

test('request_id 저장 — 결과불명 재발송 잠금 판정에 쓰는 receipt_confirmed_at 이 NULL 이면 잠김', { skip }, async () => {
  const db = await setup()
  try {
    const sub = await addSubmission(db, FC_A)
    const t = await addTarget(db, sub, 'queued')
    await db.query(`update public.claim_fax_targets set status='unknown', request_id='req-00000001', error='[결과불명] test' where id=$1`, [t])
    const row = (await db.query('select status, request_id, receipt_confirmed_at from public.claim_fax_targets where id=$1', [t])).rows[0]
    assert.equal(row.status, 'unknown')
    assert.equal(row.request_id, 'req-00000001')
    assert.equal(row.receipt_confirmed_at, null)
  } finally {
    await db.close()
  }
})
