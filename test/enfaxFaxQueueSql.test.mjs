// 고립 SQL 엔진(PGlite)에서 엔팩스 발송 대기열 마이그레이션을 실제로 실행해 검증한다.
// 운영 DB·고객 데이터는 전혀 읽지 않는다(합성 값만).
// 실행: SJ_HEALTH_SQL_QA_DIR=/tmp/sj-health-sql-qa node --test test/enfaxFaxQueueSql.test.mjs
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

const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const FC_A = id(1)
const FC_B = id(2)
const OFFICE = id(3)
const OWNER = id(4)
const INACTIVE = id(5)

const MIGRATION = new URL('../supabase/migrations/20261224_enfax_fax_queue.sql', import.meta.url)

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

    create publication supabase_realtime;
    -- 실제 Supabase 처럼 service_role 은 새 표에도 기본 권한을 갖는다(RLS 는 bypass).
    grant usage on schema public to service_role;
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

/** service_role(서버·엣지함수 — RLS 우회) 로 실행 */
async function asService(db) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); set role service_role; select set_config('request.jwt.claim.role', 'service_role', false);`)
}

const insertClaim = (db, { insurer = '삼성화재', fax = '05051611166', path = 'p.pdf', name = '홍길동' } = {}) =>
  db.query(
    `insert into public.enfax_fax_queue (kind, customer_name, insurer_name, fax_number, file_path, file_name)
     values ('claim', $1, $2, $3, $4, '청구서류.pdf') returning id, status, requested_by`,
    [name, insurer, fax, path]
  )

const claim = async (db, worker = 'PC-1', kind = 'claim') =>
  (await db.query('select * from public.enfax_fax_queue_claim($1, $2)', [worker, kind])).rows

const finish = async (db, rowId, status, note = null) =>
  (await db.query('select * from public.enfax_fax_queue_finish($1, $2, $3)', [rowId, status, note])).rows

test('enfax_fax_queue — 표·인덱스·실시간 게시·멱등 적용', { skip }, async () => {
  const db = await setup()
  try {
    const cols = (await db.query(
      `select column_name from information_schema.columns where table_schema='public' and table_name='enfax_fax_queue'`
    )).rows.map((r) => r.column_name)
    for (const c of [
      'id', 'kind', 'customer_name', 'insurer_name', 'fax_number', 'file_path', 'file_name',
      'status', 'requested_by', 'claimed_by_worker', 'result_note', 'created_at', 'updated_at', 'sent_at'
    ]) {
      assert.ok(cols.includes(c), `컬럼 ${c} 가 있어야 한다`)
    }
    const idx = (await db.query(`select indexname from pg_indexes where tablename='enfax_fax_queue'`)).rows.map((r) => r.indexname)
    assert.ok(idx.includes('enfax_fax_queue_claim_idx'))
    const pub = await db.query(
      `select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='enfax_fax_queue'`
    )
    assert.equal(pub.rows.length, 1, '화면 실시간 배지용으로 supabase_realtime 게시에 올라간다')
  } finally {
    await db.close()
  }
})

test('enfax_fax_queue — 설계사는 자기 요청만 보고 넣을 수 있고, 상태 위조·직접 수정은 막힌다 (RLS)', { skip }, async () => {
  const db = await setup()
  try {
    // 설계사 A 가 보험금 청구 팩스 1건 등록
    await as(db, FC_A)
    const a = (await insertClaim(db, { name: 'A고객', fax: '05051611166' })).rows[0]
    assert.equal(a.status, 'pending')
    assert.equal(a.requested_by, FC_A)

    // 설계사 B 도 1건 등록
    await as(db, FC_B)
    const b = (await insertClaim(db, { name: 'B고객', insurer: 'DB손해보험', fax: '05051814862' })).rows[0]

    // A 는 자기 것만, B 는 자기 것만 본다
    await as(db, FC_A)
    let rows = (await db.query('select id from public.enfax_fax_queue')).rows.map((r) => r.id)
    assert.deepEqual(rows, [a.id])
    await as(db, FC_B)
    rows = (await db.query('select id from public.enfax_fax_queue')).rows.map((r) => r.id)
    assert.deepEqual(rows, [b.id])

    // 대표·총무는 전부 본다
    for (const who of [OWNER, OFFICE]) {
      await as(db, who)
      const all = (await db.query('select id from public.enfax_fax_queue')).rows.map((r) => r.id)
      assert.deepEqual(all.sort(), [a.id, b.id].sort())
    }

    // 퇴사자(비활성)는 조회·등록 불가
    await as(db, INACTIVE)
    assert.equal((await db.query('select id from public.enfax_fax_queue')).rows.length, 0)
    await assert.rejects(() => insertClaim(db), /row-level security|permission denied/i)

    // kind='registration' 위조 등록 불가(웹에서는 claim 만)
    await as(db, FC_A)
    await assert.rejects(
      () => db.query(
        `insert into public.enfax_fax_queue (kind, insurer_name, fax_number, file_path) values ('registration', 'KB손해보험', '05051364943', 'x.pdf')`
      ),
      /row-level security|permission denied/i
    )

    // 잘못된 팩스번호(문자·짧은 번호)는 CHECK 에서 막힌다
    await assert.rejects(() => insertClaim(db, { fax: '0505-ABC' }), /check constraint|violates/i)
    await assert.rejects(() => insertClaim(db, { fax: '1234' }), /check constraint|violates/i)

    // 상태를 직접 update 하려 해도 UPDATE 권한이 없다
    await assert.rejects(
      () => db.query(`update public.enfax_fax_queue set status='sent', sent_at=now() where id=$1`, [a.id]),
      /permission denied/i
    )

    // 설계사는 대기열 선점·마감 함수를 부를 수 없다(42501)
    await assert.rejects(() => claim(db, '설계사PC'), /대표·관리자·총무|42501/)
    await assert.rejects(() => finish(db, a.id, 'sent', 'x'), /대표·관리자·총무|42501/)

    // 요청자 본인은 대기 중인 자기 요청을 취소할 수 있다 — 남의 요청·이미 처리된 행은 불가
    await as(db, FC_A)
    assert.equal((await db.query(`select * from public.enfax_fax_queue_cancel($1)`, [b.id])).rows.length, 0, '남의 요청 취소 불가')
    const canceled = (await db.query(`select * from public.enfax_fax_queue_cancel($1)`, [a.id])).rows[0]
    assert.equal(canceled.status, 'canceled')
  } finally {
    await db.close()
  }
})

test('enfax_fax_queue — 워커 선점은 원자적(두 워커가 같은 행을 두 번 가져가지 않음) + 상태 전이', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const r1 = (await insertClaim(db, { name: 'A고객' })).rows[0]
    const r2 = (await insertClaim(db, { name: 'B고객' })).rows[0]
    // kind='registration' 은 claim 선점 대상이 아니다 (서버가 넣는 행 — service_role)
    await asService(db)
    await db.query(
      `insert into public.enfax_fax_queue (kind, insurer_name, fax_number, file_path) values ('registration', 'KB손해보험', '05051364943', 'reg.pdf')`
    )

    // 워커 1 이 먼저 가져간다 → processing · claimed_by_worker
    await as(db, OWNER)
    const first = await claim(db, '사무실PC')
    assert.equal(first.length, 1)
    assert.equal(first[0].id, r1.id)
    assert.equal(first[0].status, 'processing')
    assert.equal(first[0].claimed_by_worker, '사무실PC')

    // 워커 2 가 곧바로 이어서 가져가면 방금 잠근 r1 이 아니라 다음 대기(r2)를 가져간다
    const second = await claim(db, '집노트북')
    assert.equal(second.length, 1)
    assert.equal(second[0].id, r2.id)
    assert.equal(second[0].claimed_by_worker, '집노트북')
    assert.notEqual(second[0].id, first[0].id, '같은 행을 두 워커가 가져가지 않는다')

    // 대기가 없으면 null(0행)
    assert.equal((await claim(db, '세번째PC')).length, 0)

    // claim 결과의 processing 행은 다시 claim 대상이 아니다
    assert.equal((await claim(db, '네번째PC')).length, 0)

    // 성공 마감 → sent · sent_at 서버 시각
    const done = await finish(db, r1.id, 'sent', '엔팩스 발송 완료')
    assert.equal(done.length, 1)
    assert.equal(done[0].status, 'sent')
    assert.ok(done[0].sent_at, 'sent_at 이 채워진다')
    assert.equal(done[0].result_note, '엔팩스 발송 완료')

    // 이미 마감된 행은 다시 마감할 수 없다(두 번 마감 방지)
    assert.equal((await finish(db, r1.id, 'failed', '다시')).length, 0)
    const still = (await db.query('select status, result_note from public.enfax_fax_queue where id=$1', [r1.id])).rows[0]
    assert.equal(still.status, 'sent')
    assert.equal(still.result_note, '엔팩스 발송 완료')

    // 실패 마감 → failed · sent_at 없음 · 결과 메모 저장
    const failed = await finish(db, r2.id, 'failed', '수신 팩스번호 오류')
    assert.equal(failed[0].status, 'failed')
    assert.equal(failed[0].sent_at, null)
    assert.equal(failed[0].result_note, '수신 팩스번호 오류')

    // 허용되지 않는 상태값은 거부
    await as(db, OWNER)
    await db.query(`insert into public.enfax_fax_queue (kind, insurer_name, fax_number, file_path) values ('claim', '삼성화재', '05051611166', 'z.pdf')`)
    const third = await claim(db, '사무실PC')
    await assert.rejects(() => finish(db, third[0].id, 'pending', 'x'), /sent·failed·canceled|22023/)
    await assert.rejects(() => finish(db, third[0].id, 'processing', 'x'), /sent·failed·canceled|22023/)

    // service_role(서버 함수)도 선점·마감 가능
    await asService(db)
    const thirdPicked = await claim(db, '서버PC')
    assert.equal(thirdPicked.length, 0, '이미 processing 인 행은 다시 가져가지 않는다')
    await as(db, OWNER)
    const fourthRow = (await db.query(`insert into public.enfax_fax_queue (kind, insurer_name, fax_number, file_path) values ('claim', '삼성화재', '05051611166', 's.pdf') returning id`)).rows[0]
    await asService(db)
    const servicePicked = await claim(db, '서버PC')
    assert.equal(servicePicked[0].id, fourthRow.id)
    assert.equal((await finish(db, fourthRow.id, 'sent', '서버 발송 완료'))[0].status, 'sent')

    // 긴 메모는 500자로 잘린다
    await as(db, OWNER)
    await db.query(`insert into public.enfax_fax_queue (kind, insurer_name, fax_number, file_path) values ('claim', '삼성화재', '05051611166', 'q.pdf')`)
    const fourth = await claim(db, '사무실PC')
    const longNote = '가'.repeat(900)
    const clipped = await finish(db, fourth[0].id, 'failed', longNote)
    assert.ok(clipped[0].result_note.length <= 500, 'result_note 는 500자 이하')
  } finally {
    await db.close()
  }
})

test('enfax_fax_queue — 보험금 청구(claim)과 고객등록(registration) 대기열은 섞이지 않는다', { skip }, async () => {
  const db = await setup()
  try {
    await as(db, FC_A)
    const claimRow = (await insertClaim(db)).rows[0]
    await asService(db)
    const regRow = (await db.query(
      `insert into public.enfax_fax_queue (kind, insurer_name, fax_number, file_path) values ('registration', 'KB손해보험', '05051364943', 'reg.pdf') returning id`
    )).rows[0]

    const claimPick = await claim(db, 'PC', 'claim')
    assert.deepEqual(claimPick.map((r) => r.id), [claimRow.id], 'claim 워커는 보험금 청구만 가져간다')
    assert.equal((await claim(db, 'PC', 'claim')).length, 0)
    const regPick = await claim(db, 'PC', 'registration')
    assert.deepEqual(regPick.map((r) => r.id), [regRow.id])
  } finally {
    await db.close()
  }
})
