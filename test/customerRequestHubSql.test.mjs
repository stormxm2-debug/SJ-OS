// 고립 SQL 엔진(PGlite)에서 고객 요청 허브 마이그레이션을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=/workspace/work/sql-qa node --test test/customerRequestHubSql.test.mjs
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
const FC_A = id(1)
const FC_B = id(2)
const OFFICE = id(3)
const OWNER = id(4)
const INACTIVE = id(5)

const MIGRATION = new URL('../supabase/migrations/20261226_customer_request_hubs.sql', import.meta.url)
const HIRA_AUTH = 'https://sj-invest.pages.dev/?hira-auth=1&r=11111111-2222-4333-8444-555555555555&t=tok_abc123'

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

    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to service_role;

    insert into public.profiles (id, name, role, status) values
      ('${FC_A}', '설계사A', 'sales', 'active'),
      ('${FC_B}', '설계사B', 'sales', 'active'),
      ('${OFFICE}', '총무', 'back-office', 'active'),
      ('${OWNER}', '대표', 'owner', 'active'),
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

async function asAnon(db) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); set role anon; select set_config('request.jwt.claim.role', 'anon', false);`)
}

async function asService(db) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`)
}

/** 설계사로 허브 1건 + 항목 만들기(RLS 를 그대로 통과해야 한다). */
async function createHub(db, { name = '김○수', assignee = null, due = null, status = null, items } = {}) {
  const row = (
    await db.query(
      `insert into public.customer_request_hubs (display_name, fc_label, assignee_staff_id, due_at, handoff_status)
       values ($1::text, '김○수 설계사', $2::uuid, $3::timestamptz, coalesce($4::text, case when $2::uuid is null then 'pending_handoff' else 'assigned' end))
       returning *`,
      [name, assignee, due, status]
    )
  ).rows[0]
  const list = items ?? [
    { key: 'hira', state: 'todo', url: HIRA_AUTH },
    { key: 'claim', state: 'todo', url: null },
    { key: 'consent', state: 'done', url: 'https://example.com/sign' }
  ]
  for (const it of list) {
    await db.query(`insert into public.customer_request_hub_items (hub_id, item_key, state, url) values ($1, $2, $3, $4)`, [
      row.id,
      it.key,
      it.state,
      it.url ?? null
    ])
  }
  return row
}

test('customer_request_hubs — 표·컬럼·인덱스·토큰 기본값(무작위 64 hex)·멱등 적용', { skip }, async () => {
  const db = await setup()
  try {
    const hubCols = (await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name='customer_request_hubs'`)).rows.map((r) => r.column_name)
    for (const c of [
      'id', 'token', 'display_name', 'fc_label', 'created_by',
      'assignee_staff_id', 'due_at', 'handoff_status', 'completed_evidence',
      'expires_at', 'revoked_at', 'created_at', 'updated_at'
    ]) {
      assert.ok(hubCols.includes(c), `컬럼 ${c} 가 있어야 한다`)
    }
    const itemCols = (await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name='customer_request_hub_items'`)).rows.map((r) => r.column_name)
    for (const c of ['id', 'hub_id', 'item_key', 'state', 'url', 'updated_at']) assert.ok(itemCols.includes(c))
    const logCols = (await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name='customer_request_hub_access_log'`)).rows.map((r) => r.column_name)
    for (const c of ['id', 'hub_id', 'accessed_at', 'event', 'actor_kind', 'actor_id', 'metadata']) assert.ok(logCols.includes(c))

    const idx = (await db.query(`select indexname from pg_indexes where tablename in ('customer_request_hubs','customer_request_hub_items','customer_request_hub_access_log')`)).rows.map((r) => r.indexname)
    assert.ok(idx.includes('customer_request_hubs_assignee_idx'))
    assert.ok(idx.includes('customer_request_hub_items_hub_idx'))

    // RLS 켜짐
    const rls = (await db.query(`select relname, relrowsecurity from pg_class where relname in ('customer_request_hubs','customer_request_hub_items','customer_request_hub_access_log')`)).rows
    assert.equal(rls.length, 3)
    assert.ok(rls.every((r) => r.relrowsecurity === true), '세 표 모두 RLS 가 켜져 있어야 한다')

    // 토큰은 클라이언트가 넣을 수 없고(기본값만), 무작위 64 hex 로 서로 다르다
    await as(db, FC_A)
    const a = await createHub(db, { name: '김○수' })
    const b = await createHub(db, { name: '박○영' })
    assert.match(a.token, /^[0-9a-f]{64}$/)
    assert.match(b.token, /^[0-9a-f]{64}$/)
    assert.notEqual(a.token, b.token, '토큰은 매번 새 무작위')
    assert.notEqual(a.token, a.id.replace(/-/g, '') + a.id.replace(/-/g, '').slice(0, 32), '토큰은 id 와 무관')
    assert.equal(a.created_by, FC_A)
    assert.equal(a.handoff_status, 'pending_handoff', '담당자 없이 만들면 미처리(인계 대기)')
    await assert.rejects(
      () => db.query(`insert into public.customer_request_hubs (token, display_name) values ('user-picked-token-1234567890', '김○수')`),
      /permission denied/i,
      'token 컬럼은 INSERT 권한이 없다'
    )
  } finally {
    await db.close()
  }
})

test('customer_request_hubs — 이름 2차 가리기·완료 증빙/URL 개인정보 CHECK', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const raw = await createHub(db, { name: '김세종' })
    assert.equal(raw.display_name, '김○종', '실제 이름을 넣어도 서버가 가운데를 가린다')
    const raw2 = await createHub(db, { name: '김세종01012345678' })
    assert.equal(raw2.display_name, '김○종', '숫자(전화번호)는 이름에서 버린다')
    await assert.rejects(() => createHub(db, { name: '01099458675' }), /고객 표시 이름|violates|check/i)

    // 완료 증빙 — 주민등록번호·휴대폰 번호 모양은 CHECK 로 거절
    const hub = raw
    await assert.rejects(
      () => db.query(`update public.customer_request_hubs set completed_evidence = $1 where id = $2`, ['주민번호 900101-1234567 확인', hub.id]),
      /violates|check/i
    )
    await assert.rejects(
      () => db.query(`update public.customer_request_hubs set completed_evidence = $1 where id = $2`, ['연락처 010-9945-8675', hub.id]),
      /violates|check/i
    )
    const good = await db.query(`update public.customer_request_hubs set completed_evidence = $1, due_at = now() + interval '3 days' where id = $2 returning completed_evidence`, [
      '심평원 진료내역 수신 확인 https://example.com/ok?step=2',
      hub.id
    ])
    assert.match(good.rows[0].completed_evidence, /수신 확인/)

    // 개인정보성 쿼리 키가 붙은 링크는 항목 URL CHECK 로 거절
    await assert.rejects(
      () => db.query(`insert into public.customer_request_hub_items (hub_id, item_key, state, url) values ($1, 'claim', 'todo', 'https://x.test/?phone=01012345678')`, [hub.id]),
      /violates|check/i
    )
    await assert.rejects(
      () => db.query(`insert into public.customer_request_hub_items (hub_id, item_key, state, url) values ($1, 'claim', 'todo', 'javascript:alert(1)')`, [hub.id]),
      /violates|check/i
    )

    // 담당자를 정하지 않고 assigned 는 저장되지 않는다(트리거가 pending_handoff 로 되돌린다)
    const fixed = await db.query(`update public.customer_request_hubs set handoff_status = 'assigned' where id = $1 returning handoff_status`, [hub.id])
    assert.equal(fixed.rows[0].handoff_status, 'pending_handoff')
    const assigned = await db.query(`update public.customer_request_hubs set assignee_staff_id = $1, handoff_status = 'assigned' where id = $2 returning handoff_status`, [FC_A, hub.id])
    assert.equal(assigned.rows[0].handoff_status, 'assigned')
    // 기한이 지나도록 미완료 → overdue 상태 저장 허용
    const overdue = await db.query(`update public.customer_request_hubs set due_at = now() - interval '1 day', handoff_status = 'overdue' where id = $1 returning handoff_status`, [hub.id])
    assert.equal(overdue.rows[0].handoff_status, 'overdue')
  } finally {
    await db.close()
  }
})

test('customer_request_hubs — RLS: 작성자·담당자·대표/총무만 보고, anon 은 표에 못 닿는다', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const a = await createHub(db, { name: '김○수', assignee: null })
    await as(db, FC_B)
    const b = await createHub(db, { name: '박○영', assignee: FC_B })

    // A 는 자기 것만, B 는 자기 것만
    await as(db, FC_A)
    assert.deepEqual((await db.query('select id from public.customer_request_hubs')).rows.map((r) => r.id), [a.id])
    assert.deepEqual((await db.query('select hub_id from public.customer_request_hub_items')).rows.map((r) => r.hub_id), [a.id, a.id, a.id])
    await as(db, FC_B)
    assert.deepEqual((await db.query('select id from public.customer_request_hubs')).rows.map((r) => r.id), [b.id])

    // B 는 A 의 허브를 수정하거나 항목을 넣을 수 없다
    await as(db, FC_B)
    const upd = await db.query(`update public.customer_request_hubs set completed_evidence = '가로채기' where id = $1 returning id`, [a.id])
    assert.equal(upd.rows.length, 0)
    await assert.rejects(
      () => db.query(`insert into public.customer_request_hub_items (hub_id, item_key, state) values ($1, 'claim', 'done')`, [a.id]),
      /row-level security|violates/i
    )

    // 대표·총무는 전부 본다
    for (const who of [OWNER, OFFICE]) {
      await as(db, who)
      const all = (await db.query('select id from public.customer_request_hubs')).rows.map((r) => r.id).sort()
      assert.deepEqual(all, [a.id, b.id].sort())
    }

    // 대표가 A 허브 담당자를 B 로 넘기면 B 가 보고 고칠 수 있다(인계)
    await as(db, OWNER)
    await db.query(`update public.customer_request_hubs set assignee_staff_id = $1, handoff_status = 'assigned' where id = $2`, [FC_B, a.id])
    await as(db, FC_B)
    const handed = (await db.query('select id from public.customer_request_hubs')).rows.map((r) => r.id).sort()
    assert.deepEqual(handed, [a.id, b.id].sort())
    const upd2 = await db.query(`update public.customer_request_hubs set handoff_status = 'assigned' where id = $1 returning id`, [a.id])
    assert.equal(upd2.rows.length, 1)

    // 퇴사자(비활성)는 아무것도 못 본다
    await as(db, INACTIVE)
    assert.equal((await db.query('select id from public.customer_request_hubs')).rows.length, 0)
    await assert.rejects(() => createHub(db, { name: '김○수' }), /row-level security|permission denied/i)

    // anon 은 표에 직접 접근 불가(권한 없음)
    await asAnon(db)
    await assert.rejects(() => db.query('select id from public.customer_request_hubs'), /permission denied/i)
    await assert.rejects(() => db.query('select id from public.customer_request_hub_items'), /permission denied/i)
    await assert.rejects(() => db.query('select id from public.customer_request_hub_access_log'), /permission denied/i)

    // 접속기록 조회는 대표·총무만 (일반 설계사는 RLS 로 0건만 본다)
    await as(db, FC_A)
    assert.equal((await db.query('select id from public.customer_request_hub_access_log')).rows.length, 0)
    await as(db, OFFICE)
    assert.equal((await db.query('select count(*)::int as n from public.customer_request_hub_access_log')).rows[0].n >= 0, true)
  } finally {
    await db.close()
  }
})

test('get_customer_request_hub — 최소 반환(가린 이름·항목만) · 만료/폐기/잘못된 토큰 거부 · 접속기록', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const hub = await createHub(db, {
      name: '김세종',
      assignee: FC_A,
      due: new Date(Date.now() + 3 * 86400000).toISOString(),
      status: 'assigned'
    })
    await db.query(`update public.customer_request_hubs set completed_evidence = '메모', revoked_at = null where id = $1`, [hub.id])

    // 고객(anon)이 valid 토큰으로 조회
    await asAnon(db)
    const res = (await db.query(`select public.get_customer_request_hub($1) as j`, [hub.token])).rows[0].j
    assert.equal(res.ok, true)
    assert.deepEqual(Object.keys(res).sort(), ['createdAt', 'fc', 'items', 'name', 'ok'], '최소 반환 — id·token·담당자·기한·증빙·만료 없음')
    assert.equal(res.name, '김○종', '가린 이름만')
    assert.equal(res.fc, '김○수 설계사')
    assert.match(res.createdAt, /^\d{4}-\d{2}-\d{2}$/)
    assert.deepEqual(res.items.map((i) => i.key), ['hira', 'claim', 'consent'], '항목은 고정 순서')
    assert.deepEqual(Object.keys(res.items[0]).sort(), ['key', 'state', 'url'].sort(), '항목도 키·상태·링크만')
    assert.equal(res.items[0].url, HIRA_AUTH)
    assert.equal(res.items[1].url, null)
    assert.equal(JSON.stringify(res).includes('assignee'), false)
    assert.equal(JSON.stringify(res).includes('메모'), false)
    assert.equal(JSON.stringify(res).includes(hub.id), false)
    assert.equal(JSON.stringify(res).includes(hub.token), false)

    await as(db, OFFICE)
    const log = (await db.query(`select event, actor_kind, hub_id from public.customer_request_hub_access_log order by id`)).rows
    assert.equal(log.length, 1)
    assert.equal(log[0].event, 'public_view')
    assert.equal(log[0].actor_kind, 'anon')
    assert.equal(log[0].hub_id, hub.id)

    // 잘못된 토큰 — ok:false reason invalid, hub_id null 로 기록
    await asAnon(db)
    const bad = (await db.query(`select public.get_customer_request_hub('not-a-real-token-0000000000') as j`)).rows[0].j
    assert.deepEqual(bad, { ok: false, reason: 'invalid' })
    const never = (await db.query(`select public.get_customer_request_hub('${'f'.repeat(64)}') as j`)).rows[0].j
    assert.deepEqual(never, { ok: false, reason: 'invalid' })

    // 만료 — ok:false reason expired, denied_expired 기록, 항목은 돌려주지 않는다
    // (expires_at > created_at CHECK 때문에 20일 전에 만든 허브로 만든 뒤 만료시킨다)
    await asService(db)
    await db.query(`update public.customer_request_hubs set created_at = now() - interval '20 days' where id = $1`, [hub.id])
    await as(db, FC_A)
    await db.query(`update public.customer_request_hubs set expires_at = now() - interval '1 second' where id = $1`, [hub.id])
    await asAnon(db)
    const expired = (await db.query(`select public.get_customer_request_hub($1) as j`, [hub.token])).rows[0].j
    assert.deepEqual(expired, { ok: false, reason: 'expired' })

    // 폐기 — ok:false reason revoked
    await as(db, FC_A)
    await db.query(`update public.customer_request_hubs set expires_at = now() + interval '7 days', revoked_at = now() where id = $1`, [hub.id])
    await asAnon(db)
    const revoked = (await db.query(`select public.get_customer_request_hub($1) as j`, [hub.token])).rows[0].j
    assert.deepEqual(revoked, { ok: false, reason: 'revoked' })

    await as(db, OFFICE)
    const events = (await db.query(`select event from public.customer_request_hub_access_log order by id`)).rows.map((r) => r.event)
    assert.deepEqual(events, ['public_view', 'invalid_token', 'invalid_token', 'denied_expired', 'denied_revoked'])
    const nullHub = (await db.query(`select count(*)::int as n from public.customer_request_hub_access_log where event = 'invalid_token' and hub_id is null`)).rows[0].n
    assert.equal(nullHub, 2)
  } finally {
    await db.close()
  }
})

test('ack_customer_request_hub_item — 고객은 todo→received 만, 완료는 직원만', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const hub = await createHub(db, { name: '김○수', items: [{ key: 'hira', state: 'done', url: HIRA_AUTH }, { key: 'claim', state: 'todo' }] })

    await asAnon(db)
    // todo → received
    const first = (await db.query(`select public.ack_customer_request_hub_item($1, 'claim') as j`, [hub.token])).rows[0].j
    assert.deepEqual(first, { ok: true, key: 'claim', state: 'received' })
    // 다시 눌러도 앞으로만 간다(되돌리기·완료 불가)
    const second = (await db.query(`select public.ack_customer_request_hub_item($1, 'claim') as j`, [hub.token])).rows[0].j
    assert.deepEqual(second, { ok: true, key: 'claim', state: 'received' })
    // 이미 완료된 항목은 그대로 done
    const done = (await db.query(`select public.ack_customer_request_hub_item($1, 'hira') as j`, [hub.token])).rows[0].j
    assert.deepEqual(done, { ok: true, key: 'hira', state: 'done' })
    // 모르는 항목 키는 거절
    assert.deepEqual((await db.query(`select public.ack_customer_request_hub_item($1, 'password') as j`, [hub.token])).rows[0].j, { ok: false, reason: 'invalid' })
    // anon 은 표를 직접 고칠 수 없다
    await assert.rejects(() => db.query(`update public.customer_request_hub_items set state = 'done' where hub_id = $1`, [hub.id]), /permission denied/i)

    await as(db, OFFICE)
    const states = (await db.query(`select item_key, state from public.customer_request_hub_items where hub_id = $1 order by item_key`, [hub.id])).rows
    assert.deepEqual(states, [
      { item_key: 'claim', state: 'received' },
      { item_key: 'hira', state: 'done' }
    ])
    const acks = (await db.query(`select metadata from public.customer_request_hub_access_log where event = 'item_ack' order by id`)).rows
    assert.equal(acks.length, 3)
    assert.equal(acks[0].metadata.item_key, 'claim')

    // 만료되면 접수도 거절
    await asService(db)
    await db.query(`update public.customer_request_hubs set created_at = now() - interval '20 days' where id = $1`, [hub.id])
    await as(db, FC_A)
    await db.query(`update public.customer_request_hubs set expires_at = now() - interval '1 second' where id = $1`, [hub.id])
    await asAnon(db)
    assert.deepEqual((await db.query(`select public.ack_customer_request_hub_item($1, 'claim') as j`, [hub.token])).rows[0].j, { ok: false, reason: 'expired' })
  } finally {
    await db.close()
  }
})

test('purge_customer_request_hubs — 만료·폐기 후 90일 지난 허브와 180일 접속기록만 지운다(대표만)', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const oldHub = await createHub(db, { name: '김○수' })
    const freshHub = await createHub(db, { name: '박○영' })

    // 오래된 허브로 만들기(생성 120일 전, 만료 91일 전)
    await asService(db)
    await db.query(`update public.customer_request_hubs set created_at = now() - interval '120 days', expires_at = now() - interval '91 days' where id = $1`, [oldHub.id])
    await db.query(`insert into public.customer_request_hub_access_log (hub_id, accessed_at, event) values ($1, now() - interval '181 days', 'public_view')`, [freshHub.id])

    // 일반 설계사는 실행 불가
    await as(db, FC_A)
    await assert.rejects(() => db.query('select public.purge_customer_request_hubs()'), /대표·관리자|42501/)

    await as(db, OWNER)
    const deleted = (await db.query('select public.purge_customer_request_hubs() as n')).rows[0].n
    assert.equal(deleted, 1)
    const remaining = (await db.query('select id from public.customer_request_hubs')).rows.map((r) => r.id)
    assert.deepEqual(remaining, [freshHub.id], '최근 허브는 남는다')
    const oldItems = (await db.query('select count(*)::int as n from public.customer_request_hub_items where hub_id = $1', [oldHub.id])).rows[0].n
    assert.equal(oldItems, 0, '항목은 cascade 로 함께 파기')
    const oldLogs = (await db.query(`select count(*)::int as n from public.customer_request_hub_access_log where accessed_at < now() - interval '180 days'`)).rows[0].n
    assert.equal(oldLogs, 0, '180일 넘은 접속기록은 파기')
  } finally {
    await db.close()
  }
})
