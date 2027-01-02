// Isolated SQL engine only. Never reads production configuration or customer data.
// Optional QA dependency: npm install --prefix /tmp/sj-health-sql-qa @electric-sql/pglite
// 실행: SJ_HEALTH_SQL_QA_DIR=/tmp/sj-health-sql-qa node --test test/registrationPreConsentRls.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
let PGlite
try { ({ PGlite } = require('@electric-sql/pglite')) } catch {
  if (process.env.SJ_HEALTH_SQL_QA_DIR) ({ PGlite } = require(join(process.env.SJ_HEALTH_SQL_QA_DIR, 'node_modules/@electric-sql/pglite')))
}
const skip = !PGlite && '격리 SQL QA 엔진 미설치 — docs/HEALTH_RECORD_WORKSPACE.md 참고'

const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const FC_A = id(1), FC_B = id(2), OFFICE = id(3), OWNER = id(4)
const REG_A = id(5), REG_B = id(6), REG_DONE = id(7), REG_A2 = id(8)
const SIG = 'data:image/png;base64,iVBORw0KGgo='

test('KB 고객 서명 — 실제 SQL 엔진에서 저장·조회·삭제 권한과 자동 삭제 검증', { skip }, async () => {
  const db = new PGlite()
  try {
    // 운영 baseline.sql 과 같은 정의의 최소 구조
    await db.exec(`
      create role authenticated nologin; create role anon nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated, anon;
      create table public.profiles (id uuid primary key, role text);
      create function public.current_user_role() returns text language sql stable security definer set search_path to 'public' as $$ select role from public.profiles where id = auth.uid() $$;
      create function public.is_owner_or_admin() returns boolean language sql stable security definer set search_path to 'public' as $$ select public.current_user_role() in ('owner','admin') $$;
      create function public.is_backoffice() returns boolean language sql stable security definer set search_path to 'public' as $$ select public.current_user_role() = 'back-office' $$;
      create table public.customer_registrations (id uuid primary key, staff_id uuid not null references public.profiles(id), status text not null default 'requested', note text);
      alter table public.customer_registrations enable row level security;
      create policy cust_reg_backoffice_read on public.customer_registrations for select using (is_backoffice());
      create policy cust_reg_backoffice_update on public.customer_registrations for update using (is_backoffice()) with check (is_backoffice());
      create policy cust_reg_select on public.customer_registrations for select using (is_owner_or_admin() or staff_id = auth.uid());
      create policy cust_reg_update_admin on public.customer_registrations for update using (is_owner_or_admin()) with check (is_owner_or_admin());
      grant all on public.customer_registrations to anon, authenticated;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      insert into public.profiles values ('${FC_A}','sales'),('${FC_B}','sales'),('${OFFICE}','back-office'),('${OWNER}','owner');
      insert into public.customer_registrations(id, staff_id, status) values
        ('${REG_A}','${FC_A}','requested'),('${REG_A2}','${FC_A}','requested'),('${REG_B}','${FC_B}','requested'),('${REG_DONE}','${FC_A}','done');
    `)
    const sql = await readFile(new URL('../supabase/migrations/20261223_registration_pre_consents.sql', import.meta.url), 'utf8')
    await db.exec(sql)
    await db.exec(sql) // 두 번 적용해도 깨지지 않는다
    // 손해보험 10곳 추가 — 동의함 8~12곳(1~12 허용)
    const sqlMax12 = await readFile(new URL('../supabase/migrations/20261224_registration_pre_consents_max12.sql', import.meta.url), 'utf8')
    await db.exec(sqlMax12)
    await db.exec(sqlMax12) // 두 번 적용해도 깨지지 않는다

    const as = (uid, role = 'authenticated') => db.exec(`reset role; set role ${role}; select set_config('request.jwt.claim.sub','${uid}',false);`)
    const insert = (reg, { items = '{1,2,9}', sig = SIG, name = '홍길동' } = {}) =>
      db.query('insert into public.registration_pre_consents(registration_id, signer_name, agreed_items, signature_png) values ($1,$2,$3::smallint[],$4)', [reg, name, items, sig])
    const rows = async () => (await db.query('select registration_id, signature_png from public.registration_pre_consents order by 1')).rows
    const status = async () => (await db.query('select * from public.registration_pre_consent_status($1::uuid[])', [`{${REG_A},${REG_A2},${REG_B}}`])).rows
    const raw = async () => {
      await db.exec('reset role')
      return (await db.query('select registration_id, staff_id from public.registration_pre_consents order by 1')).rows
    }

    // 담당자: 본인의 대기 요청에만 저장
    await as(FC_A)
    await assert.rejects(() => insert(REG_B), /row-level security/, '남의 요청')
    await assert.rejects(() => insert(REG_DONE), /row-level security/, '완료된 요청')
    await assert.rejects(() => insert(REG_A, { items: '{}' }), /check constraint/)
    await assert.rejects(() => insert(REG_A, { items: '{1,13}' }), /check constraint/)
    await insert(REG_A2, { items: '{1,2,3,4,5,6,7,8,9,10,11,12}' })
    await db.exec('reset role')
    await db.query('delete from public.registration_pre_consents where registration_id = $1', [REG_A2])
    await as(FC_A)
    await assert.rejects(() => insert(REG_A, { sig: 'https://example.invalid/x.png' }), /check constraint/)
    await assert.rejects(() => insert(REG_A, { name: '  ' }), /check constraint/)
    await insert(REG_A)
    await assert.rejects(() => insert(REG_A), /duplicate key/, '한 요청에 한 번만')
    await insert(REG_A2)
    // 저장한 사람·시각은 위조할 수 없고, 저장 뒤 고칠 수도 없다
    await assert.rejects(() => db.query(`insert into public.registration_pre_consents(registration_id, staff_id, signer_name, agreed_items, signature_png) values ('${REG_A2}','${FC_B}','a','{1}','${SIG}')`), /permission denied/)
    await assert.rejects(() => db.query(`insert into public.registration_pre_consents(registration_id, signed_at, signer_name, agreed_items, signature_png) values ('${REG_A2}', now(), 'a','{1}','${SIG}')`), /permission denied/)
    await assert.rejects(() => db.query("update public.registration_pre_consents set signer_name = 'x'"), /permission denied/)
    // 담당자는 '받았는지'만 알 수 있고, 서명을 다시 꺼내거나 지울 수 없다
    assert.deepEqual(await rows(), [])
    const mine = await status()
    assert.deepEqual(mine.map((r) => r.registration_id).sort(), [REG_A, REG_A2])
    assert.ok(mine.every((r) => r.signed_at && r.faxed_at === null && Object.keys(r).sort().join() === 'faxed_at,registration_id,signed_at'))
    // 담당자는 팩스 접수 표시를 직접 바꿀 수 없다
    await db.exec(`update public.customer_registrations set consent_faxed_at = now() where id = '${REG_A}'`)
    assert.equal((await status()).filter((r) => r.faxed_at).length, 0)
    await db.query('delete from public.registration_pre_consents')
    assert.equal((await raw()).length, 2)
    assert.ok((await raw()).every((r) => r.staff_id === FC_A))

    // 다른 담당자·비로그인은 존재 여부도 모른다
    await as(FC_B)
    assert.deepEqual(await rows(), [])
    assert.deepEqual((await status()).map((r) => r.registration_id), [REG_B])
    await as('', 'anon')
    await assert.rejects(rows, /permission denied/)
    await assert.rejects(status, /permission denied/)
    await assert.rejects(() => insert(REG_A), /permission denied/)

    // 대표·총무는 자기 휴대폰으로 담당자 요청의 서명도 받을 수 있고, 저장된 서명을 읽을 수 있다
    await as(OWNER)
    await insert(REG_B)
    await assert.rejects(() => insert(REG_DONE), /row-level security/)
    assert.equal((await rows()).length, 3)
    await as(OFFICE)
    assert.equal((await rows())[0].signature_png, SIG)
    await db.exec(`update public.customer_registrations set note = '메모' where id = '${REG_A}'`)
    assert.equal((await rows()).length, 3, '메모 저장으로는 지워지지 않는다')

    // 다시 받기: 지운 뒤 새로 저장
    const del = await db.query('delete from public.registration_pre_consents where registration_id = $1 returning registration_id', [REG_B])
    assert.equal(del.rows.length, 1)
    await insert(REG_B)

    // 팩스 접수 표시 → 서명 자동 삭제, 담당자에게 접수 시각이 보이고, 다시 서명받을 수 없다
    await db.exec(`update public.customer_registrations set consent_faxed_at = now() where id = '${REG_A}'`)
    assert.deepEqual((await rows()).map((r) => r.registration_id), [REG_B, REG_A2])
    await as(FC_A)
    const faxed = (await status()).find((r) => r.registration_id === REG_A)
    assert.ok(faxed.faxed_at && faxed.signed_at === null)
    await assert.rejects(() => insert(REG_A), /row-level security/)

    // 완료·반려되면 남은 서명도 자동 삭제
    await as(OFFICE)
    await db.exec(`update public.customer_registrations set status = 'rejected' where id = '${REG_A2}'`)
    await db.exec(`update public.customer_registrations set status = 'done' where id = '${REG_B}'`)
    assert.deepEqual(await raw(), [])
  } finally {
    await db.close()
  }
})

test('만 14세 미만 부모 서명 — 저장 규칙과 나중에 더하기 권한', { skip }, async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role authenticated nologin; create role anon nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated, anon;
      create table public.profiles (id uuid primary key, role text);
      create function public.is_owner_or_admin() returns boolean language sql stable security definer as $$ select exists (select 1 from public.profiles where id = auth.uid() and role in ('owner','admin')) $$;
      create function public.is_backoffice() returns boolean language sql stable security definer as $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'back-office') $$;
      create table public.customer_registrations (id uuid primary key, staff_id uuid not null references public.profiles(id), status text not null default 'requested', note text);
      grant select on public.customer_registrations to authenticated;
      insert into public.profiles values ('${FC_A}','sales'),('${FC_B}','sales'),('${OFFICE}','back-office'),('${OWNER}','owner');
      insert into public.customer_registrations(id, staff_id) values ('${REG_A}','${FC_A}'),('${REG_A2}','${FC_A}'),('${REG_B}','${FC_B}');
    `)
    for (const f of ['20261223_registration_pre_consents', '20261224_registration_pre_consents_max12']) {
      await db.exec(await readFile(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), 'utf8'))
    }
    const as = (uid, role = 'authenticated') => db.exec(`reset role; set role ${role}; select set_config('request.jwt.claim.sub','${uid}',false);`)
    // 이 변경 전에 아이 본인 서명만 받아 둔 요청
    await as(FC_A)
    await db.query(`insert into public.registration_pre_consents(registration_id, signer_name, agreed_items, signature_png) values ('${REG_A}','김아이','{1,2}','${SIG}')`)
    await db.exec('reset role')
    const sql = await readFile(new URL('../supabase/migrations/20270102_registration_guardian_signature.sql', import.meta.url), 'utf8')
    await db.exec(sql)
    await db.exec(sql)

    const insert = (reg, { own = null, name = '김부모', rel = '모', sig = SIG } = {}) =>
      db.query(
        'insert into public.registration_pre_consents(registration_id, signer_name, agreed_items, signature_png, guardian_name, guardian_relation, guardian_signature_png) values ($1,$2,$3::smallint[],$4,$5,$6,$7)',
        [reg, '김아이', '{1,2,9}', own, name, rel, sig]
      )
    await as(FC_A)
    for (const bad of [{ name: null }, { name: ' ' }, { rel: null }, { rel: '삼촌' }, { sig: null }, { sig: 'https://example.invalid/x.png' }, { name: null, rel: null, sig: null }]) {
      await assert.rejects(() => insert(REG_A2, bad), /check constraint/, JSON.stringify(bad))
    }
    await insert(REG_A2)

    const add = async (reg, sig = SIG) =>
      (await db.query('select public.registration_add_guardian_signature($1,$2,$3,$4,$5::smallint[]) ok', [reg, '김부모', '부', sig, '{1,2,3}'])).rows[0].ok
    await as(FC_B)
    assert.equal(await add(REG_A), false, '남의 요청')
    await as('', 'anon')
    await assert.rejects(() => add(REG_A), /permission denied/)
    await as(FC_A)
    await assert.rejects(() => add(REG_A, 'x'), /check constraint/)
    assert.equal(await add(REG_A), true)
    assert.equal(await add(REG_A), false, '이미 받은 부모 서명은 바꾸지 못한다')
    assert.equal(await add(REG_B), false, '서명 기록이 없는 요청')
    await as(OWNER)
    const row = (await db.query(`select guardian_name, guardian_relation, agreed_items from public.registration_pre_consents where registration_id = '${REG_A}'`)).rows[0]
    assert.deepEqual({ ...row, agreed_items: [...row.agreed_items] }, { guardian_name: '김부모', guardian_relation: '부', agreed_items: [1, 2, 3] })

    // 팩스 접수 뒤에는 더할 수 없고, 부모 서명도 함께 지워진다
    await db.exec('reset role')
    await db.exec(`update public.customer_registrations set consent_faxed_at = now() where id = '${REG_A}'`)
    assert.equal((await db.query(`select 1 from public.registration_pre_consents where registration_id = '${REG_A}'`)).rows.length, 0)
  } finally {
    await db.close()
  }
})
