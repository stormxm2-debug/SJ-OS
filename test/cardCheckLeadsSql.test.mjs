// 고립 SQL 엔진(PGlite)에서 명함 무료체크 리드 마이그레이션을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=<pglite 설치 폴더> node --test test/cardCheckLeadsSql.test.mjs
//
// 검증 범위:
//  1) 표·컬럼·인덱스·RLS 켜짐 + 멱등 적용(두 번 실행) + 컬럼 GRANT(직원은 status·memo 만 UPDATE)
//  2) RLS — 재직 직원은 전체 SELECT, 퇴사자는 0행, anon 직접 접근 완전 차단, INSERT/DELETE 불가
//     · 직원은 status·memo 만 수정 가능(owner_name 등 원본 컬럼 수정은 거부)
//  3) CHECK 제약 — status 5종 · owner_name 필수 · answers 객체 · yes/no 개수 범위 · source_key unique
//  4) 멱등 저장 — service_role upsert(on conflict (source_key) do nothing) 재전송 시 1행 유지,
//     이미 있는 행의 상태·메모를 덮지 않는다
//  5) updated_at 트리거 — 상태 수정 시 now() 로 갱신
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
  if (process.env.SJ_HEALTH_SQL_QA_DIR) ({ PGlite } = require(join(process.env.SJ_HEALTH_SQL_QA_DIR, 'node_modules/@electric-sql/pglite')))
}
const skip = !PGlite && '격리 SQL QA 엔진 미설치 — SJ_HEALTH_SQL_QA_DIR=/workspace/work/sql-qa 참고'

const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const FC_A = id(1)
const FC_B = id(2)
const OFFICE = id(3)
const OWNER = id(4)
const INACTIVE = id(5)

const MIGRATION_SQL = new URL('../supabase/migrations/20261228_card_check_leads.sql', import.meta.url)

async function baseSetup() {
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

    grant usage on schema public to service_role;
    alter default privileges in schema public grant all on tables to service_role;

    insert into public.profiles (id, name, role, status) values
      ('${FC_A}', '설계사A', 'sales', 'active'),
      ('${FC_B}', '설계사B', 'sales', 'active'),
      ('${OFFICE}', '총무', 'back-office', 'active'),
      ('${OWNER}', '대표', 'owner', 'active'),
      ('${INACTIVE}', '퇴사자', 'sales', 'inactive');
  `)
  const sql = await readFile(MIGRATION_SQL, 'utf8')
  await db.exec(sql)
  await db.exec(sql) // 두 번 적용해도 깨지지 않는다(멱등)
  return db
}

async function as(db, uid, role = 'authenticated') {
  await db.exec(
    `reset role; select set_config('request.jwt.claim.role', '', false); set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`
  )
}

/** service_role(엣지 함수·서버 — RLS 우회) */
async function asService(db) {
  await db.exec(
    `reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`
  )
}

const ANSWERS = JSON.stringify({
  version: 1,
  items: [
    { key: 'q1', no: '①', category: '보험', question: '암 진단비, 얼마 나오시는지 아시나요?', answer: 'yes', detail: '5,000만원' }
  ],
  freeText: '⑤ 기장비가 궁금해요',
  consent: true,
  consentText: '위 개인정보 수집·이용에 동의합니다.'
})

async function insertLead(db, opts = {}) {
  const {
    sourceKey = 'form-a:2026-12-28T11:05:12.000Z',
    ownerName = '오창연',
    ownerPhone = '010-8466-1620',
    customerName = '홍길동',
    customerPhone = '010-1234-5678',
    status = 'new',
    submittedAt = '2026-12-28T11:05:12Z',
    updatedAt = null
  } = opts
  return db.query(
    `insert into public.card_check_leads
       (source_key, form_id, sheet_tab, owner_name, owner_phone, customer_name, customer_phone, answers, yes_count, no_count, status, memo, submitted_at, updated_at)
     values ($1, 'form-a', $2, $2, $3, $4, $5, $6::jsonb, 1, 0, $7, null, $8, coalesce($9::timestamptz, now()))
     returning *`,
    [sourceKey, ownerName, ownerPhone, customerName, customerPhone, ANSWERS, status, submittedAt, updatedAt]
  )
}

test('card_check_leads — 표·컬럼·인덱스·RLS 켜짐 + 멱등 적용 + 컬럼 GRANT(직원은 status·memo 만)', { skip }, async () => {
  const db = await baseSetup()
  try {
    const cols = (
      await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name='card_check_leads'`)
    ).rows.map((r) => r.column_name)
    for (const c of [
      'id', 'source_key', 'form_id', 'sheet_tab', 'owner_name', 'owner_phone', 'customer_name', 'customer_phone',
      'answers', 'yes_count', 'no_count', 'status', 'memo', 'submitted_at', 'created_at', 'updated_at'
    ]) {
      assert.ok(cols.includes(c), `컬럼 ${c} 가 있어야 한다`)
    }
    const idx = (await db.query(`select indexname from pg_indexes where tablename='card_check_leads'`)).rows.map((r) => r.indexname)
    assert.ok(idx.includes('card_check_leads_submitted_idx'), 'submitted_at desc 인덱스')
    assert.ok(idx.includes('card_check_leads_owner_submitted_idx'), '(owner_name, submitted_at desc) 인덱스')
    assert.ok(idx.includes('card_check_leads_status_idx'), 'status 인덱스')
    const rls = (await db.query(`select relrowsecurity from pg_class where relname='card_check_leads'`)).rows[0]
    assert.equal(rls.relrowsecurity, true, 'RLS 가 켜져 있어야 한다')

    // GRANT — 직원은 SELECT + (status, memo) UPDATE 만. anon 은 아무 권한 없음.
    const priv = async (role, col, what) =>
      (await db.query(`select has_column_privilege($1, 'public.card_check_leads', $2, $3) as ok`, [role, col, what])).rows[0].ok
    const tablePriv = async (role, what) =>
      (await db.query(`select has_table_privilege($1, 'public.card_check_leads', $2) as ok`, [role, what])).rows[0].ok
    assert.equal(await tablePriv('authenticated', 'SELECT'), true)
    assert.equal(await tablePriv('authenticated', 'INSERT'), false)
    assert.equal(await tablePriv('authenticated', 'DELETE'), false)
    assert.equal(await priv('authenticated', 'status', 'UPDATE'), true)
    assert.equal(await priv('authenticated', 'memo', 'UPDATE'), true)
    assert.equal(await priv('authenticated', 'owner_name', 'UPDATE'), false, '지점장 이름은 직원이 못 바꾼다')
    assert.equal(await priv('authenticated', 'customer_phone', 'UPDATE'), false)
    assert.equal(await priv('authenticated', 'answers', 'UPDATE'), false)
    for (const what of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      assert.equal(await tablePriv('anon', what), false, `anon ${what} 불가`)
    }
    assert.equal(await tablePriv('service_role', 'INSERT'), true)

    // 기본값 — service_role 로 최소 컬럼만 넣어도 status=new · counts=0 · answers={}
    await asService(db)
    const r = (
      await db.query(
        `insert into public.card_check_leads (source_key, owner_name) values ('min-key', '오창연') returning *`
      )
    ).rows[0]
    assert.equal(r.status, 'new')
    assert.equal(r.yes_count, 0)
    assert.equal(r.no_count, 0)
    assert.deepEqual(r.answers, {})
    assert.ok(r.id && r.created_at && r.updated_at && r.submitted_at)
  } finally {
    await db.close()
  }
})

test('card_check_leads — RLS: 재직 직원 전체 SELECT, 퇴사자 0행, anon 완전 차단, INSERT/DELETE 불가', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const a = (await insertLead(db, { sourceKey: 'key-a', customerName: '홍길동', ownerName: '오창연' })).rows[0]
    const b = (await insertLead(db, { sourceKey: 'key-b', customerName: '김가상', ownerName: '박상원' })).rows[0]

    for (const who of [FC_A, FC_B, OWNER, OFFICE]) {
      await as(db, who)
      const rows = (await db.query('select id from public.card_check_leads')).rows.map((r) => r.id)
      assert.deepEqual(rows.sort(), [a.id, b.id].sort(), '재직 직원은 두 지점장 리드 모두 조회')
    }
    await as(db, INACTIVE)
    assert.equal((await db.query('select id from public.card_check_leads')).rows.length, 0, '퇴사자는 0행')

    // anon — 표 직접 접근 불가
    await as(db, null, 'anon')
    await assert.rejects(() => db.query('select * from public.card_check_leads'), /permission denied/i)
    await assert.rejects(
      () => db.query(`insert into public.card_check_leads (source_key, owner_name) values ('anon-key', '오창연')`),
      /permission denied/i
    )

    // 직원 — INSERT·DELETE 권한 없음
    await as(db, FC_A)
    await assert.rejects(
      () => db.query(`insert into public.card_check_leads (source_key, owner_name) values ('fc-key', '오창연')`),
      /permission denied/i
    )
    await assert.rejects(() => db.query(`delete from public.card_check_leads where id=$1`, [a.id]), /permission denied/i)

    // 직원 — status·memo 수정은 된다
    const upd = await db.query(
      `update public.card_check_leads set status='consulting', memo='오전 통화 예정' where id=$1 returning status, memo`,
      [a.id]
    )
    assert.equal(upd.rows.length, 1)
    assert.deepEqual(upd.rows[0], { status: 'consulting', memo: '오전 통화 예정' })
    // 다른 직원 리드도 같은 규칙(공용)
    await as(db, FC_B)
    const updB = await db.query(`update public.card_check_leads set status='contracted' where id=$1 returning status`, [a.id])
    assert.equal(updB.rows[0].status, 'contracted')

    // 직원 — 원본 컬럼(owner_name·customer_phone·answers) 수정은 컬럼 권한 거부
    await as(db, FC_A)
    await assert.rejects(
      () => db.query(`update public.card_check_leads set owner_name='박상원' where id=$1`, [a.id]),
      /permission denied/i
    )
    await assert.rejects(
      () => db.query(`update public.card_check_leads set customer_phone='010-0000-0000' where id=$1`, [a.id]),
      /permission denied/i
    )
    await assert.rejects(
      () => db.query(`update public.card_check_leads set answers='{}'::jsonb where id=$1`, [a.id]),
      /permission denied/i
    )
    // 잘못된 상태값은 CHECK 가 막는다
    await assert.rejects(
      () => db.query(`update public.card_check_leads set status='done' where id=$1`, [a.id]),
      /check constraint|violates/i
    )
  } finally {
    await db.close()
  }
})

test('card_check_leads — CHECK 제약 · source_key unique', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    // source_key 중복 불가
    await insertLead(db, { sourceKey: 'dup-key' })
    await assert.rejects(() => insertLead(db, { sourceKey: 'dup-key' }), /duplicate key|unique/i)

    // source_key 빈 문자열 불가
    await assert.rejects(() => insertLead(db, { sourceKey: '   ' }), /check constraint|violates/i)
    // owner_name 필수
    await assert.rejects(
      () => db.query(`insert into public.card_check_leads (source_key, owner_name) values ('k1', '   ')`),
      /check constraint|violates/i
    )
    // owner_name 40자 초과 불가
    await assert.rejects(() => insertLead(db, { sourceKey: 'k2', ownerName: '가'.repeat(41) }), /check constraint|violates/i)
    // well-formed answers 만
    await assert.rejects(
      () =>
        db.query(
          `insert into public.card_check_leads (source_key, owner_name, answers) values ('k3', '오창연', '[]'::jsonb)`
        ),
      /check constraint|violates/i
    )
    // yes_count / no_count 범위
    await assert.rejects(
      () => db.query(`insert into public.card_check_leads (source_key, owner_name, yes_count) values ('k4', '오창연', -1)`),
      /check constraint|violates/i
    )
    await assert.rejects(
      () => db.query(`insert into public.card_check_leads (source_key, owner_name, no_count) values ('k5', '오창연', 101)`),
      /check constraint|violates/i
    )
    // 잘못된 status
    await assert.rejects(
      () => db.query(`insert into public.card_check_leads (source_key, owner_name, status) values ('k6', '오창연', 'done')`),
      /check constraint|violates/i
    )
    // memo 2000자 초과 불가
    await assert.rejects(
      () =>
        db.query(`insert into public.card_check_leads (source_key, owner_name, memo) values ('k7', '오창연', repeat('가', 2001))`),
      /check constraint|violates/i
    )
  } finally {
    await db.close()
  }
})

test('card_check_leads — 멱등 저장: on conflict (source_key) do nothing 재전송이 상태·메모를 덮지 않는다', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const first = (await insertLead(db, { sourceKey: 'idem-key', status: 'new' })).rows[0]
    await as(db, FC_A)
    await db.query(`update public.card_check_leads set status='consulting', memo='상담 중' where id=$1`, [first.id])

    // 엣지 함수와 같은 upsert (source_key 충돌 시 무시)
    await asService(db)
    const res = await db.query(
      `insert into public.card_check_leads
         (source_key, form_id, sheet_tab, owner_name, owner_phone, customer_name, customer_phone, answers, yes_count, no_count, submitted_at)
       values ('idem-key', 'form-a', '오창연', '오창연', '010-8466-1620', '홍길동', '010-1234-5678', $1::jsonb, 1, 0, '2026-12-28T11:05:12Z')
       on conflict (source_key) do nothing
       returning id`,
      [ANSWERS]
    )
    assert.equal(res.rows.length, 0, '이미 있으면 아무 행도 돌려주지 않는다(inserted 0)')
    const count = (await db.query(`select count(*)::int as n from public.card_check_leads where source_key='idem-key'`)).rows[0].n
    assert.equal(count, 1)
    const row = (await db.query(`select status, memo from public.card_check_leads where source_key='idem-key'`)).rows[0]
    assert.deepEqual(row, { status: 'consulting', memo: '상담 중' }, '재전송이 직원이 바꾼 상태·메모를 덮지 않는다')

    // 새 키는 새 행으로 들어간다
    const fresh = await db.query(
      `insert into public.card_check_leads (source_key, owner_name) values ('new-key', '오창연') on conflict (source_key) do nothing returning id`
    )
    assert.equal(fresh.rows.length, 1)
  } finally {
    await db.close()
  }
})

test('card_check_leads — updated_at 트리거: 상태 수정 시 now() 로 갱신 · created_at 은 그대로', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const row = (
      await insertLead(db, {
        sourceKey: 'touch-key',
        submittedAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      })
    ).rows[0]
    await as(db, FC_A)
    const upd = (
      await db.query(`update public.card_check_leads set status='contacted' where id=$1 returning updated_at, created_at`, [row.id])
    ).rows[0]
    assert.ok(new Date(upd.updated_at).getTime() > new Date('2026-12-02T00:00:00Z').getTime(), 'updated_at 이 now() 로 갱신')
    assert.ok(new Date(upd.created_at).getTime() <= new Date(upd.updated_at).getTime())
  } finally {
    await db.close()
  }
})
