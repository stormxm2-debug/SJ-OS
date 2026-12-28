// 고립 SQL 엔진(PGlite)에서 PC 워커 문자 릴레이 대기열 마이그레이션을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=<pglite 설치 폴더> node --test test/smsOutboxQueueSql.test.mjs
//
// 검증 범위:
//  1) 표·컬럼·인덱스·RLS 켜짐 + 멱등 적용(두 번 실행)
//  2) RLS — 재직 직원은 자기 행만 SELECT, 대표·총무는 전체, 퇴사자는 없음. 클라이언트 INSERT/UPDATE/DELETE 불가
//  3) CHECK 제약 — pending/sending 은 원문 번호 필수, sent/failed/expired 는 원문 번호 NULL + completed_at 필수
//  4) claim_next_sms_outbox — FOR UPDATE SKIP LOCKED 원자 선점(두 번 가져가지 않음) · 10분 만료 자동 정리(원문 삭제)
//  5) finish_sms_outbox — sent/failed 마감 시 recipient_to NULL 보장 · 두 번 마감 금지
//     · sent 면 staff_sms_usage_logs 에 정확히 1행(중복 집계 없음) · 사용량 표 미적용이어도 마감은 성공
//  6) 대표 계정 워커 — 전 직원 행을 대신 선점·마감(20261228_sms_outbox_owner_relay.sql) · 다른 역할은 자기 행만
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
const skip = !PGlite && '격리 SQL QA 엔진 미설치 — SJ_HEALTH_SQL_QA_DIR=/tmp/sj-health-sql-qa 참고'

const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const FC_A = id(1)
const FC_B = id(2)
const OFFICE = id(3)
const OWNER = id(4)
const INACTIVE = id(5)

const OUTBOX_SQL = new URL('../supabase/migrations/20261227_sms_outbox_queue.sql', import.meta.url)
const OWNER_RELAY_SQL = new URL('../supabase/migrations/20261228_sms_outbox_owner_relay.sql', import.meta.url)
const USAGE_SQL = new URL('../supabase/migrations/20261227_staff_sms_usage_logs.sql', import.meta.url)

const LINK_ID = id(9)

async function baseSetup({ withUsage = true } = {}) {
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
  if (withUsage) {
    await db.exec(await readFile(USAGE_SQL, 'utf8'))
  }
  const outbox = await readFile(OUTBOX_SQL, 'utf8')
  await db.exec(outbox)
  await db.exec(outbox) // 두 번 적용해도 깨지지 않는다(멱등)
  const ownerRelay = await readFile(OWNER_RELAY_SQL, 'utf8')
  await db.exec(ownerRelay)
  await db.exec(ownerRelay)
  return db
}

async function as(db, uid, role = 'authenticated') {
  await db.exec(
    `reset role; select set_config('request.jwt.claim.role', '', false); set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`
  )
}

/** service_role(엣지 함수·서버 — RLS 우회) 로 실행 */
async function asService(db) {
  await db.exec(
    `reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`
  )
}

/** service_role 로 대기열 1행 넣기 (엣지 함수와 같은 경로) */
const enqueue = (db, opts = {}) => {
  const {
    staff = FC_A,
    linkId = LINK_ID,
    kind = 'hyphen_auth',
    phone = '01012345678',
    masked = '010-****-5678',
    text = '삼성화재금융서비스 | SJ INVEST\n\n아래 보안 페이지에서 본인 확인을 완료해 주세요.\nhttps://sj-invest.pages.dev/?hira-auth=1&r=' + LINK_ID + '&t=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    type = 'LMS',
    expiresAt = null
  } = opts
  return db.query(
    `insert into public.sms_outbox_queue (staff_id, link_id, link_kind, recipient_masked, recipient_to, message_text, msg_type, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, coalesce($8::timestamptz, now() + interval '10 minutes'))
     returning *`,
    [staff, linkId, kind, masked, phone, text, type, expiresAt]
  )
}

const claim = async (db, worker = 'PC-1') => (await db.query('select * from public.claim_next_sms_outbox($1)', [worker])).rows
const finish = async (db, rowId, status, pid = null, err = null, smsCost = 20, lmsCost = 50) =>
  (
    await db.query('select * from public.finish_sms_outbox($1, $2, $3, $4, $5, $6)', [
      rowId,
      status,
      pid,
      err,
      smsCost,
      lmsCost
    ])
  ).rows

test('sms_outbox_queue — 표·컬럼·인덱스·RLS 켜짐 + 멱등 적용', { skip }, async () => {
  const db = await baseSetup()
  try {
    const cols = (
      await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name='sms_outbox_queue'`)
    ).rows.map((r) => r.column_name)
    for (const c of [
      'id', 'staff_id', 'link_id', 'link_kind', 'recipient_masked', 'recipient_to', 'message_text', 'msg_type',
      'status', 'attempts', 'provider_message_id', 'error_message', 'created_at', 'claimed_at', 'completed_at', 'expires_at'
    ]) {
      assert.ok(cols.includes(c), `컬럼 ${c} 가 있어야 한다`)
    }
    const idx = (await db.query(`select indexname from pg_indexes where tablename='sms_outbox_queue'`)).rows.map((r) => r.indexname)
    assert.ok(idx.includes('sms_outbox_queue_claim_idx'))
    assert.ok(idx.includes('sms_outbox_queue_staff_created_idx'))
    const rls = (await db.query(`select relrowsecurity from pg_class where relname='sms_outbox_queue'`)).rows[0]
    assert.equal(rls.relrowsecurity, true, 'RLS 가 켜져 있어야 한다')
    // 만료 기본값 — 만든 시각 + 10분
    await asService(db)
    const row = (await enqueue(db)).rows[0]
    const diffMin =
      (new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()) / 60000
    assert.ok(diffMin > 9.9 && diffMin < 10.1, `expires_at 은 created_at + 10분 (실제 ${diffMin}분)`)
    assert.equal(row.status, 'pending')
    assert.equal(row.recipient_to, '01012345678')
    assert.equal(row.recipient_masked, '010-****-5678')
    // 함수 정의에 FOR UPDATE SKIP LOCKED 가 들어 있다(원자 선점)
    const def = (await db.query(`select pg_get_functiondef('public.claim_next_sms_outbox(text)'::regprocedure) as d`)).rows[0].d
    assert.match(def, /for update skip locked/i)
  } finally {
    await db.close()
  }
})

test('sms_outbox_queue — CHECK 제약: 원문 번호는 pending/sending 에만, 끝나면 NULL + completed_at 필수', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    // pending 인데 원문 번호가 없다 → 거부
    await assert.rejects(
      () =>
        db.query(
          `insert into public.sms_outbox_queue (staff_id, link_kind, recipient_masked, recipient_to, message_text, msg_type)
           values ($1, 'hyphen_auth', '010-****-5678', null, '문구', 'LMS')`,
          [FC_A]
        ),
      /check constraint|violates/i
    )
    // 마스킹과 원문이 어긋난다 → 거부
    await assert.rejects(
      () => enqueue(db, { phone: '01012345678', masked: '010-****-9999' }),
      /check constraint|violates/i
    )
    // 번호 형식 오류·문구 비어 있음·잘못된 종류 → 거부
    await assert.rejects(() => enqueue(db, { phone: '01112345678' }), /check constraint|violates/i)
    await assert.rejects(() => enqueue(db, { text: '   ' }), /check constraint|violates/i)
    await assert.rejects(() => enqueue(db, { kind: 'phishing' }), /check constraint|violates/i)
    await assert.rejects(() => enqueue(db, { type: 'MMS' }), /check constraint|violates/i)

    // 끝난 상태인데 원문 번호가 남아 있다 → 거부
    await assert.rejects(
      () =>
        db.query(
          `insert into public.sms_outbox_queue (staff_id, link_kind, recipient_masked, recipient_to, message_text, msg_type, status, completed_at)
           values ($1, 'hyphen_auth', '010-****-5678', '01012345678', '문구', 'LMS', 'sent', now())`,
          [FC_A]
        ),
      /check constraint|violates/i
    )
    // 끝난 상태인데 completed_at 이 없다 → 거부
    await assert.rejects(
      () =>
        db.query(
          `insert into public.sms_outbox_queue (staff_id, link_kind, recipient_masked, recipient_to, message_text, msg_type, status)
           values ($1, 'hyphen_auth', '010-****-5678', null, '문구', 'LMS', 'sent')`,
          [FC_A]
        ),
      /check constraint|violates/i
    )
    // pending 인데 completed_at 이 있다 → 거부
    await assert.rejects(
      () =>
        db.query(
          `insert into public.sms_outbox_queue (staff_id, link_kind, recipient_masked, recipient_to, message_text, msg_type, completed_at)
           values ($1, 'hyphen_auth', '010-****-5678', '01012345678', '문구', 'LMS', now())`,
          [FC_A]
        ),
      /check constraint|violates/i
    )
  } finally {
    await db.close()
  }
})

test('sms_outbox_queue — RLS: 재직 직원은 자기 행만 SELECT, 대표·총무는 전체, 퇴사자는 없음 · 클라이언트 쓰기 불가', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const a = (await enqueue(db, { staff: FC_A, phone: '01011112222', masked: '010-****-2222' })).rows[0]
    const b = (await enqueue(db, { staff: FC_B, phone: '01033334444', masked: '010-****-4444' })).rows[0]

    await as(db, FC_A)
    let rows = (await db.query('select id from public.sms_outbox_queue')).rows.map((r) => r.id)
    assert.deepEqual(rows, [a.id])
    await as(db, FC_B)
    rows = (await db.query('select id from public.sms_outbox_queue')).rows.map((r) => r.id)
    assert.deepEqual(rows, [b.id])
    for (const who of [OWNER, OFFICE]) {
      await as(db, who)
      const all = (await db.query('select id from public.sms_outbox_queue')).rows.map((r) => r.id)
      assert.deepEqual(all.sort(), [a.id, b.id].sort())
    }
    await as(db, INACTIVE)
    assert.equal((await db.query('select id from public.sms_outbox_queue')).rows.length, 0)

    // 클라이언트는 INSERT·UPDATE·DELETE 권한이 없다 (쓰기는 service_role · SECURITY DEFINER 함수만)
    await as(db, FC_A)
    await assert.rejects(() => enqueue(db, { staff: FC_A }), /permission denied/i)
    await assert.rejects(
      () => db.query(`update public.sms_outbox_queue set status='sent', recipient_to=null, completed_at=now() where id=$1`, [a.id]),
      /permission denied/i
    )
    await assert.rejects(() => db.query(`delete from public.sms_outbox_queue where id=$1`, [a.id]), /permission denied/i)
    // 남의 행은 SELECT 도 안 된다 — id 로 직접 찍어도 0행
    await as(db, FC_B)
    assert.equal((await db.query(`select id from public.sms_outbox_queue where id=$1`, [a.id])).rows.length, 0)
  } finally {
    await db.close()
  }
})

test('claim_next_sms_outbox — 원자 선점(FOR UPDATE SKIP LOCKED): 같은 행을 두 번 가져가지 않는다 · 자기 계정 행만', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const bFirst = (await enqueue(db, { staff: FC_B, phone: '01033334444', masked: '010-****-4444' })).rows[0]
    const a1 = (await enqueue(db, { staff: FC_A, phone: '01011112222', masked: '010-****-2222' })).rows[0]
    const a2 = (await enqueue(db, { staff: FC_A, phone: '01055556666', masked: '010-****-6666' })).rows[0]
    // 같은 ms 에 들어가도 순서가 정해지게 created_at 을 명시한다(a1 → a2 → bFirst 순)
    await db.query(`update public.sms_outbox_queue set created_at = now() - interval '3 minutes' where id=$1`, [a1.id])
    await db.query(`update public.sms_outbox_queue set created_at = now() - interval '2 minutes' where id=$1`, [a2.id])
    await db.query(`update public.sms_outbox_queue set created_at = now() - interval '1 minute' where id=$1`, [bFirst.id])

    // 설계사 A 는 자기 행만 가져간다 — B 행(더 오래됐어도)은 건너뛴다
    await as(db, FC_A)
    const first = await claim(db, 'A-PC')
    assert.equal(first.length, 1)
    assert.equal(first[0].id, a1.id)
    assert.equal(first[0].status, 'sending')
    assert.equal(first[0].attempts, 1)
    assert.ok(first[0].claimed_at)
    // 두 번째 워커가 곧바로 가져가면 방금 잠근 a1 이 아니라 다음 대기(a2)
    const second = await claim(db, 'A-PC-2')
    assert.equal(second[0].id, a2.id)
    assert.notEqual(second[0].id, first[0].id)
    // 대기가 없으면 0행 — 이미 sending 인 행은 다시 대상이 아니다
    assert.equal((await claim(db, 'A-PC-3')).length, 0)

    // 퇴사자·로그인 안 한 계정은 못 가져간다(42501)
    await as(db, INACTIVE)
    await assert.rejects(() => claim(db, '퇴사PC'), /재직 직원 계정|42501/)
    await as(db, null)
    await assert.rejects(() => claim(db, '익명PC'), /재직 직원 계정|42501/)

    // 총무는 자기 계정 행만 — 전 직원 행을 볼 수는 있어도 대신 보내지는 못한다
    await as(db, OFFICE)
    assert.equal((await claim(db, '총무-PC')).length, 0)

    // service_role(서버)은 모든 행 — 남아 있는 B 행을 가져간다
    await asService(db)
    const picked = await claim(db, '서버PC')
    assert.equal(picked.length, 1)
    assert.equal(picked[0].id, bFirst.id)
    assert.equal(picked[0].status, 'sending')
  } finally {
    await db.close()
  }
})

test('claim_next_sms_outbox — 10분 지난 pending · 만료 뒤 sending 은 expired 로 닫고 원문 번호를 NULL 로 지운다', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const expiredPending = (
      await enqueue(db, { staff: FC_A, phone: '01011112222', masked: '010-****-2222', expiresAt: '2000-01-01T00:00:00Z' })
    ).rows[0]
    const fresh = (await enqueue(db, { staff: FC_A, phone: '01055556666', masked: '010-****-6666' })).rows[0]

    await as(db, FC_A)
    // 만료된 pending 은 집히지 않고, 남은 신선한 1건만 집힌다
    const picked = await claim(db, 'A-PC')
    assert.equal(picked.length, 1)
    assert.equal(picked[0].id, fresh.id)

    await asService(db)
    const ex = (await db.query(`select * from public.sms_outbox_queue where id=$1`, [expiredPending.id])).rows[0]
    assert.equal(ex.status, 'expired')
    assert.equal(ex.recipient_to, null, '만료된 행의 원문 번호는 반드시 NULL')
    assert.ok(ex.completed_at)
    assert.ok(ex.error_message && ex.error_message.length > 0)

    // sending 이지만 만료 뒤 1분(유예)이 지난 행 — 다음 claim 때 expired 로 정리 + 원문 삭제
    await db.query(`update public.sms_outbox_queue set expires_at = now() - interval '2 minutes' where id=$1`, [fresh.id])
    const none = await claim(db, 'A-PC-2')
    assert.equal(none.length, 0)
    const stale = (await db.query(`select * from public.sms_outbox_queue where id=$1`, [fresh.id])).rows[0]
    assert.equal(stale.status, 'expired')
    assert.equal(stale.recipient_to, null)
    assert.ok(stale.completed_at)

    // 만료 직후(유예 1분 안)의 sending 은 아직 보내는 중일 수 있어 건드리지 않는다
    const inFlight = (await enqueue(db, { staff: FC_A, phone: '01077778888', masked: '010-****-8888' })).rows[0]
    await claim(db, 'A-PC-3')
    await asService(db)
    await db.query(`update public.sms_outbox_queue set expires_at = now() - interval '10 seconds' where id=$1`, [inFlight.id])
    await as(db, FC_A)
    assert.equal((await claim(db, 'A-PC-4')).length, 0)
    const still = (await db.query(`select status, recipient_to from public.sms_outbox_queue where id=$1`, [inFlight.id])).rows[0]
    assert.equal(still.status, 'sending')
    assert.equal(still.recipient_to, '01077778888')
  } finally {
    await db.close()
  }
})

test('finish_sms_outbox — sent: recipient_to NULL + completed_at + 사용량 원장 정확히 1행(재마감·중복 집계 없음)', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const q1 = (await enqueue(db, { staff: FC_A, phone: '01012345678', masked: '010-****-5678', type: 'LMS' })).rows[0]
    const q2 = (await enqueue(db, { staff: FC_A, phone: '01011112222', masked: '010-****-2222', type: 'SMS' })).rows[0]

    await as(db, FC_A)
    const claimed = await claim(db, 'A-PC')
    assert.equal(claimed[0].id, q1.id)

    const done = await finish(db, q1.id, 'sent', 'msg-abc-123', null, 20, 55)
    assert.equal(done.length, 1)
    assert.equal(done[0].status, 'sent')
    assert.equal(done[0].recipient_to, null, 'sent 가 되는 순간 원문 번호는 NULL 로 지워진다')
    assert.ok(done[0].completed_at)
    assert.equal(done[0].provider_message_id, 'msg-abc-123')
    assert.equal(done[0].error_message, null)

    // 사용량 원장 1행 — 정확히 1행, 원문 번호 없음
    const usage = (await db.query(`select * from public.staff_sms_usage_logs`)).rows
    assert.equal(usage.length, 1)
    assert.equal(usage[0].staff_id, FC_A)
    assert.equal(usage[0].kind, 'hyphen_auth')
    assert.equal(usage[0].msg_type, 'LMS')
    assert.equal(usage[0].unit_cost, 55, 'LMS 단가(넘긴 값) 스냅샷')
    assert.equal(usage[0].masked_phone, '010-****-5678')
    assert.equal(usage[0].provider_message_id, 'msg-abc-123')
    assert.ok(!JSON.stringify(usage).includes('01012345678'), '원장에 번호 원문 금지')

    // 두 번 마감할 수 없다 — 0행, 원장도 그대로 1행
    assert.equal((await finish(db, q1.id, 'failed', null, '다시')).length, 0)
    assert.equal((await db.query(`select count(*)::int as n from public.staff_sms_usage_logs`)).rows[0].n, 1)
    const still = (await db.query(`select status from public.sms_outbox_queue where id=$1`, [q1.id])).rows[0]
    assert.equal(still.status, 'sent')

    // SMS 기본 단가는 20원, 넘긴 25원도 반영된다
    const c2 = await claim(db, 'A-PC')
    assert.equal(c2[0].id, q2.id)
    const done2 = await finish(db, q2.id, 'sent', 'msg-sms-2', null, 25, 55)
    assert.equal(done2[0].recipient_to, null)
    const usage2 = (await db.query(`select * from public.staff_sms_usage_logs order by created_at asc`)).rows
    assert.equal(usage2.length, 2)
    const smsLog = usage2.find((u) => u.msg_type === 'SMS')
    assert.equal(smsLog.unit_cost, 25)
    assert.equal(smsLog.masked_phone, '010-****-2222')

    // sent 가 아닌 상태값은 거부
    await asService(db)
    const q3 = (await enqueue(db)).rows[0]
    await as(db, FC_A)
    await claim(db, 'A-PC')
    await assert.rejects(() => finish(db, q3.id, 'pending', 'x'), /sent · failed|22023/)
    await assert.rejects(() => finish(db, q3.id, 'sending', 'x'), /sent · failed|22023/)
  } finally {
    await db.close()
  }
})

test('finish_sms_outbox — failed·expired: 원문 번호 NULL · 사용량 원장 없음 · 남의 행은 못 마감', { skip }, async () => {
  const db = await baseSetup()
  await asService(db)
  const q1 = (await enqueue(db, { staff: FC_A, phone: '01012345678', masked: '010-****-5678' })).rows[0]
  const q2 = (await enqueue(db, { staff: FC_B, phone: '01099998888', masked: '010-****-8888' })).rows[0]
  await as(db, FC_A)
  await claim(db, 'A-PC')
  // 실패 마감 — 원문 번호 NULL · error_message 저장 · 원장 0행
  const failed = await finish(db, q1.id, 'failed', null, '허용되지 않은 IP 입니다 (010-****-5678)')
  assert.equal(failed.length, 1)
  assert.equal(failed[0].status, 'failed')
  assert.equal(failed[0].recipient_to, null)
  assert.ok(failed[0].completed_at)
  assert.match(failed[0].error_message, /허용되지 않은 IP/)
  assert.equal((await db.query(`select count(*)::int as n from public.staff_sms_usage_logs`)).rows[0].n, 0)

  // 설계사 B 의 행을 설계사 A 가 마감하려 해도 0행 (아직 sending 그대로)
  await as(db, FC_B)
  await claim(db, 'B-PC')
  await as(db, FC_A)
  assert.equal((await finish(db, q2.id, 'sent', 'msg-hack')).length, 0)
  await asService(db)
  const still = (await db.query(`select status, recipient_to from public.sms_outbox_queue where id=$1`, [q2.id])).rows[0]
  assert.equal(still.status, 'sending')
  assert.equal(still.recipient_to, '01099998888')
  // service_role 은 마감 가능
  const done = await finish(db, q2.id, 'sent', 'msg-b-1')
  assert.equal(done.length, 1)
  assert.equal(done[0].recipient_to, null)
})

test('finish_sms_outbox — staff_sms_usage_logs 표가 없어도(미적용 SQL) sent 마감은 그대로 성공한다', { skip }, async () => {
  const db = await baseSetup({ withUsage: false })
  try {
    await asService(db)
    const q = (await enqueue(db, { staff: FC_A })).rows[0]
    await as(db, FC_A)
    await claim(db, 'A-PC')
    const done = await finish(db, q.id, 'sent', 'msg-no-usage-table')
    assert.equal(done.length, 1, '사용량 표가 없어도 문자 발송 마감은 성공해야 한다')
    assert.equal(done[0].status, 'sent')
    assert.equal(done[0].recipient_to, null)
    assert.ok(done[0].completed_at)
  } finally {
    await db.close()
  }
})

test('대표 계정 워커 — 다른 직원 문자를 대신 보내고, 사용량은 요청한 직원 앞으로 1행 남긴다', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const b = (await enqueue(db, { staff: FC_B, phone: '01033334444', masked: '010-****-4444' })).rows[0]
    const own = (await enqueue(db, { staff: OWNER, phone: '01055556666', masked: '010-****-6666' })).rows[0]
    const old = (
      await enqueue(db, { staff: FC_A, phone: '01011112222', masked: '010-****-2222', expiresAt: '2000-01-01T00:00:00Z' })
    ).rows[0]
    await db.query(`update public.sms_outbox_queue set created_at = now() - interval '2 minutes' where id=$1`, [b.id])

    await as(db, OWNER)
    const first = (await claim(db, '대표-PC'))[0]
    assert.equal(first.id, b.id, '오래된 순서대로 — 다른 직원 문자도 가져간다')
    assert.equal(first.recipient_to, '01033334444')
    // 요청한 직원의 워커가 함께 돌아도 이미 선점한 문자는 다시 나가지 않는다
    await as(db, FC_B)
    assert.equal((await claim(db, 'B-PC')).length, 0)

    await as(db, OWNER)
    const done = await finish(db, b.id, 'sent', 'msg-b-1')
    assert.equal(done.length, 1)
    assert.equal(done[0].recipient_to, null)
    assert.equal((await finish(db, b.id, 'sent', 'msg-b-1')).length, 0, '두 번 마감 금지')
    assert.equal((await claim(db, '대표-PC'))[0].id, own.id, '대표 본인 문자도 그대로 나간다')

    await asService(db)
    const usage = (await db.query('select staff_id, masked_phone from public.staff_sms_usage_logs')).rows
    assert.deepEqual(usage, [{ staff_id: FC_B, masked_phone: '010-****-4444' }])
    // 만료된 다른 직원 문자는 보내지 않고 원문 번호를 지운다
    const ex = (await db.query('select status, recipient_to from public.sms_outbox_queue where id=$1', [old.id])).rows[0]
    assert.deepEqual(ex, { status: 'expired', recipient_to: null })
  } finally {
    await db.close()
  }
})

test('대표 계정이라도 재직 중이 아니면 거부 · 관리자·총무는 다른 직원 문자를 선점·마감하지 못한다', { skip }, async () => {
  const db = await baseSetup()
  try {
    await asService(db)
    const a = (await enqueue(db, { staff: FC_A })).rows[0]
    await db.exec(`reset role; update public.profiles set role='admin' where id='${FC_B}'`)
    for (const who of [FC_B, OFFICE]) {
      await as(db, who)
      assert.equal((await claim(db, 'PC')).length, 0)
    }
    await as(db, FC_A)
    assert.equal((await claim(db, 'A-PC'))[0].id, a.id)
    for (const who of [FC_B, OFFICE]) {
      await as(db, who)
      assert.equal((await finish(db, a.id, 'failed', null, 'x')).length, 0)
    }
    await db.exec(`reset role; update public.profiles set status='inactive' where id='${OWNER}'`)
    await as(db, OWNER)
    await assert.rejects(() => claim(db, '대표-PC'), /재직 직원 계정|42501/)
    await assert.rejects(() => finish(db, a.id, 'sent', 'm'), /재직 직원 계정|42501/)
    await as(db, null, 'anon')
    await assert.rejects(() => claim(db, '익명'), /permission denied/i)
  } finally {
    await db.close()
  }
})
