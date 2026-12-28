// 고립 SQL 엔진(PGlite)에서 회사 상황판 마이그레이션을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=/workspace/work/sql-qa node --test test/companyBoardSql.test.mjs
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
const skip = !PGlite && '격리 SQL QA 엔진 미설치 — SJ_HEALTH_SQL_QA_DIR=/workspace/work/sql-qa 참고'

const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const FC = id(1)
const OFFICE = id(3)
const OWNER = id(4)
const MIGRATION = new URL('../supabase/migrations/20261228_company_board.sql', import.meta.url)

async function setup() {
  const db = new PGlite()
  await db.exec(`
    create role authenticated nologin; create role anon nologin; create role service_role nologin bypassrls;
    create schema auth; grant usage on schema auth to authenticated, anon, service_role;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon, service_role;
    grant usage on schema public to anon, authenticated, service_role;

    create table public.profiles (id uuid primary key, name text, role text, status text default 'active', created_at timestamptz default now());
    create function public.is_owner_or_admin() returns boolean language sql stable security definer set search_path to 'public' as $$
      select exists (select 1 from public.profiles where id = auth.uid() and role in ('owner', 'admin')) $$;
    grant execute on function public.is_owner_or_admin() to authenticated, anon, service_role;

    create table public.customers (id uuid primary key default gen_random_uuid(), name text);
    create table public.leads (id uuid primary key default gen_random_uuid(), name text not null, status text default 'new' not null,
      assigned_fc_id uuid, assigned_fc_name text, assigned_at timestamptz, first_call_at timestamptz, created_at timestamptz default now(), call_log jsonb);
    create table public.customer_registrations (id uuid primary key default gen_random_uuid(), customer_id uuid, staff_id uuid,
      status text default 'requested', requested_at timestamptz default now(), processed_at timestamptz);
    create table public.schedule_events (id uuid primary key default gen_random_uuid(), staff_id uuid, customer_id uuid, title text, type text,
      starts_at timestamptz, status text default 'planned', manual_customer_name text);
    create table public.performance_entries (id uuid primary key default gen_random_uuid(), staff_id uuid, entry_date date default current_date,
      month text, category text, amount numeric, created_at timestamptz default now());
    create table public.attendance_records (id uuid primary key default gen_random_uuid(), staff_id uuid, type text, "timestamp" timestamptz default now());
    create table public.dev_requests (id uuid primary key default gen_random_uuid(), created_by uuid, title text, detail text, source text, source_ref text, status text default 'new');
    grant select on all tables in schema public to authenticated;
    grant all on all tables in schema public to service_role;

    create schema cron; create table cron.job (name text primary key, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$
      insert into cron.job values (n, s, c) on conflict (name) do update set schedule = excluded.schedule, command = excluded.command; select 1::bigint $$;
    create schema net; create table net.calls (url text, headers jsonb, body jsonb);
    create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) returns bigint language sql as $$
      insert into net.calls values (url, headers, body); select 1::bigint $$;
    create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text);
    insert into vault.decrypted_secrets values ('board_cron_secret', 'test-secret');
    create publication supabase_realtime;

    insert into public.profiles (id, name, role) values ('${FC}', '김설계', 'fc'), ('${OFFICE}', '이총무', 'back-office'), ('${OWNER}', '박대표', 'owner');
  `)
  const sql = await readFile(MIGRATION, 'utf8')
  await db.exec(sql)
  await db.exec(sql) // 두 번 실행해도 안전해야 한다
  return db
}

/** 특정 사람으로 실행 */
async function as(db, uid, fn, role = 'authenticated') {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try { return await fn() } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`) }
}
const rows = async (db, q, p) => (await db.query(q, p)).rows
const newJob = async (db, extra = {}) => {
  const f = { owner_id: OWNER, command: '안내문 만들어 줘', ...extra }
  const k = Object.keys(f)
  return (await rows(db, `insert into public.company_jobs (${k.join(',')}) values (${k.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(f)))[0]
}

test('권한: 대표만 읽고, 직원·총무는 못 읽고, 화면에서는 아무도 직접 쓰지 못한다', { skip }, async () => {
  const db = await setup()
  await newJob(db)
  for (const t of ['company_jobs', 'company_job_events', 'company_settings']) {
    assert.equal((await as(db, OWNER, () => rows(db, `select * from public.${t}`))).length, 1, `${t} 대표`)
    assert.equal((await as(db, FC, () => rows(db, `select * from public.${t}`))).length, 0, `${t} 직원`)
    assert.equal((await as(db, OFFICE, () => rows(db, `select * from public.${t}`))).length, 0, `${t} 총무`)
    await assert.rejects(as(db, null, () => rows(db, `select * from public.${t}`), 'anon'), /permission denied/)
  }
  await assert.rejects(as(db, OWNER, () => db.query(`update public.company_jobs set stage = 'working'`)), /permission denied/)
  await assert.rejects(as(db, OWNER, () => db.query(`update public.company_settings set daily_limit_usd = 99`)), /permission denied/)
  for (const f of ['company_job_claim()', 'company_jobs_wake()', 'company_today_snapshot()']) {
    await assert.rejects(as(db, OWNER, () => db.query(`select public.${f}`)), /permission denied/, f)
  }
})

test('단계가 바뀔 때마다 시각이 남고, 끝난 시각이 채워졌다가 되돌리면 비워진다', { skip }, async () => {
  const db = await setup()
  const j = await newJob(db)
  for (const s of ['asking', 'planning', 'approval', 'working', 'done']) await db.query('update public.company_jobs set stage = $1 where id = $2', [s, j.id])
  await db.query(`update public.company_jobs set current_note = 'x' where id = $1`, [j.id]) // 단계가 그대로면 기록하지 않는다
  const ev = await rows(db, `select stage from public.company_job_events where job_id = $1 and kind = 'stage' order by at, id`, [j.id])
  assert.deepEqual(ev.map((e) => e.stage), ['intake', 'asking', 'planning', 'approval', 'working', 'done'])
  const fin = async () => (await rows(db, 'select finished_at from public.company_jobs where id = $1', [j.id]))[0].finished_at
  assert.ok(await fin())
  await db.query(`update public.company_jobs set stage = 'working' where id = $1`, [j.id])
  assert.equal(await fin(), null)
})

test('빌리기: 할 일만, 한 번에 한 곳에서만, 기다리는 일과 개발 요청은 건너뛴다', { skip }, async () => {
  const db = await setup()
  const claim = () => rows(db, 'select * from public.company_job_claim()')
  await newJob(db, { stage: 'asking' })
  await newJob(db, { stage: 'approval' })
  await newJob(db, { stage: 'working', track: 'dev' })
  await newJob(db, { stage: 'intake', wait_until: new Date(Date.now() + 60_000).toISOString() })
  assert.equal((await claim()).length, 0)
  const j = await newJob(db, { stage: 'working', track: 'team' })
  const [a] = await claim()
  assert.equal(a.id, j.id)
  assert.equal(a.attempts, 1)
  assert.ok(a.run_token)
  assert.equal((await claim()).length, 0, '이미 빌려 간 일은 다시 주지 않는다')
  await db.query(`update public.company_jobs set lease_until = now() - interval '1 second' where id = $1`, [j.id])
  const [b] = await claim()
  assert.equal(b.id, j.id, '빌린 시간이 지나면 다시 가져간다')
  assert.notEqual(b.run_token, a.run_token)
})

test('예약: 할 일이 없으면 부르지 않고, 있으면 비밀값과 함께 부른다', { skip }, async () => {
  const db = await setup()
  await db.exec('update public.company_settings set auto_enabled = false')
  await db.query('select public.company_jobs_wake()')
  assert.equal((await rows(db, 'select * from net.calls')).length, 0)
  await newJob(db)
  await db.query('select public.company_jobs_wake()')
  const [c] = await rows(db, 'select * from net.calls')
  assert.match(c.url, /functions\/v1\/ai-room$/)
  assert.equal(c.headers['x-cron-secret'], 'test-secret')
  assert.deepEqual(c.body, { mode: 'job-tick' })
  assert.deepEqual((await rows(db, 'select name from cron.job order by 1')).map((r) => r.name), ['sj-company-jobs', 'sj-company-retention'])
})

test('자동 운영: 정한 시각이 되면 하루 한 번만 만들고, 끄면 만들지 않는다', { skip }, async () => {
  const db = await setup()
  const count = async () => Number((await rows(db, `select count(*) n from public.company_jobs where source <> 'ceo'`))[0].n)
  const nowKst = (await rows(db, `select (now() at time zone 'Asia/Seoul')::time as t, extract(hour from now() at time zone 'Asia/Seoul') as h`))[0]
  const h = Number(nowKst.h)
  if (h >= 21) { // 시각 제한(21시) 때문에 밤에는 '지난 시각은 만들지 않는다'만 확인한다
    await db.query('select public.company_jobs_wake()'); assert.ok((await count()) <= 1); return
  }
  await db.query(`update public.company_settings set auto_enabled = false, morning_at = make_time($1, 0, 0), evening_at = time '21:00'`, [h])
  await db.query('select public.company_jobs_wake()')
  assert.equal(await count(), 0)
  await db.exec('update public.company_settings set auto_enabled = true')
  await db.query('select public.company_jobs_wake()')
  await db.query('select public.company_jobs_wake()')
  assert.equal(await count(), 1)
  const [r] = await rows(db, `select * from public.company_jobs where source = 'morning'`)
  assert.equal(r.kind, 'report'); assert.equal(r.stage, 'working'); assert.equal(r.owner_id, OWNER)
})

test('개발 요청함과 연결: 완료·되돌리기·삭제가 상황판 카드에 따라온다', { skip }, async () => {
  const db = await setup()
  const [dev] = await rows(db, `insert into public.dev_requests (title) values ('버튼 추가') returning id`)
  const j = await newJob(db, { stage: 'working', track: 'dev', dev_request_id: dev.id })
  const stage = async () => (await rows(db, 'select stage, current_note from public.company_jobs where id = $1', [j.id]))[0]
  await db.query(`update public.dev_requests set status = 'doing' where id = $1`, [dev.id])
  assert.equal((await stage()).current_note, '개발 진행 중')
  await db.query(`update public.dev_requests set status = 'done' where id = $1`, [dev.id])
  assert.equal((await stage()).stage, 'done')
  await db.query(`update public.dev_requests set status = 'new' where id = $1`, [dev.id])
  assert.equal((await stage()).stage, 'working')
  await db.query('delete from public.dev_requests where id = $1', [dev.id])
  assert.equal((await stage()).stage, 'stopped')
})

test('직원 흐름: 여섯 단계로 나뉘고, 고객 이름은 가려지고, 개인일정·취소는 빠지고, 직원에게는 안 보인다', { skip }, async () => {
  const db = await setup()
  await db.exec(`
    insert into public.customers (id, name) values ('${id(7)}', '홍길동');
    insert into public.leads (name, assigned_fc_id, assigned_fc_name, assigned_at, first_call_at, call_log, status) values
      ('김철수 010-1234-5678', '${FC}', '김설계', now() - interval '3 hours', now() - interval '2 hours', jsonb_build_array(jsonb_build_object('at', to_char(now() - interval '2 hours', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'outcome', 'absent')), 'absent'),
      ('이영', '${FC}', '김설계', now() - interval '3 hours', now() - interval '1 hour', null, 'called'),
      ('깨진기록', '${FC}', '김설계', now() - interval '3 hours', null, '[{"at":"이상한값"},"글자"]', 'called');
    insert into public.customer_registrations (customer_id, staff_id, status, requested_at, processed_at) values ('${id(7)}', '${FC}', 'done', now() - interval '2 hours', now() - interval '1 hour');
    insert into public.schedule_events (staff_id, manual_customer_name, title, type, starts_at, status) values
      ('${FC}', '남궁민수', 't', 'meeting-1', now() + interval '1 hour', 'planned'), ('${FC}', '홍길동', 't', 'closing', now(), 'planned'),
      ('${FC}', '홍길동', 't', 'delivery', now(), 'done'), ('${FC}', '비밀', 't', 'personal', now(), 'planned'), ('${FC}', '취소됨', 't', 'meeting', now(), 'cancelled');
    insert into public.performance_entries (staff_id, month, category, amount) values ('${FC}', '2026-12', 'life', 50000);
  `)
  const q = `select * from public.company_staff_flow(now() - interval '1 day', now() + interval '1 day')`
  const got = await as(db, OWNER, () => rows(db, q))
  const count = (s) => got.filter((r) => r.stage === s).length
  assert.deepEqual(['db', 'call', 'register', 'meet', 'closing', 'contract'].map(count), [3, 2, 2, 1, 1, 2])
  const labels = got.map((r) => r.label)
  assert.ok(labels.includes('김○수') && labels.includes('이○') && labels.includes('남○○수') && labels.includes('홍○동'))
  assert.ok(!labels.some((l) => /\d|철|길|비밀|취소/.test(l)), labels.join(','))
  assert.equal((await as(db, FC, () => rows(db, q))).length, 0)
  await assert.rejects(as(db, null, () => rows(db, q), 'anon'), /permission denied/)
})

test('막힌 일: 24시간 넘은 것만', { skip }, async () => {
  const db = await setup()
  await db.exec(`
    insert into public.leads (name, assigned_fc_id, assigned_fc_name, assigned_at, created_at) values
      ('김철수', '${FC}', '김설계', now() - interval '30 hours', now() - interval '40 hours'), ('이영희', '${FC}', '김설계', now() - interval '3 hours', now() - interval '40 hours'),
      ('박대기', null, null, null, now() - interval '30 hours');
    insert into public.customer_registrations (staff_id, requested_at) values ('${FC}', now() - interval '30 hours'), ('${FC}', now());
  `)
  const got = await as(db, OWNER, () => rows(db, 'select kind from public.company_staff_stuck()'))
  assert.deepEqual(got.map((r) => r.kind).sort(), ['no-call', 'pending', 'unassigned'])
  assert.equal((await as(db, FC, () => rows(db, 'select * from public.company_staff_stuck()'))).length, 0)
})

test('AI 에게 주는 요약에는 이름이 없고, 오늘 비용은 오늘 것만 더한다', { skip }, async () => {
  const db = await setup()
  await db.exec(`insert into public.leads (name, assigned_fc_id, assigned_fc_name, assigned_at) values ('김철수', '${FC}', '김설계', now())`)
  const j = await newJob(db)
  await db.query(`insert into public.company_job_events (job_id, kind, stage, cost_usd, at) values ($1, 'ai', 'intake', 0.5, now()), ($1, 'ai', 'intake', 9, now() - interval '2 days')`, [j.id])
  const [{ s, c }] = await as(db, null, () => rows(db, 'select public.company_today_snapshot() s, public.company_ai_spend_today() c'), 'service_role')
  assert.match(s, /DB 배정 — 오늘 1건/)
  assert.ok(!/김철수|김설계|박대표/.test(s))
  assert.equal(Number(c), 0.5)
})
