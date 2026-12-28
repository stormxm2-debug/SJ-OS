/**
 * 명함 무료체크 리드(card_check_leads) 공용 규칙 · 화면 · 소스 불변식 테스트.
 * 실행: node --test test/cardCheckLeads.test.mjs
 *
 * 검증 범위
 *  1) 공용 규칙(src/shared/insurance/cardCheckLeads.ts)
 *     - 지점장 11명(이름·번호·폼 ID) · 12문항 + 금액/내용 5칸 상수
 *     - payload 정규화(단건 · 21칸 배열 · 저장 모양 재전송 · 시각/번호/예·아니요/동의 파싱)
 *     - 멱등 키 source_key = {form_id}:{submitted_at ISO} · 행번호/지문 대체 · 같은 입력 두 번 → 같은 키
 *     - 웹훅 토큰 상수 시간 비교 · 헤더 추출
 *     - 상태 요약 · 지점장 드롭다운 · 상태/지점장/검색(고객명·연락처·지점장) 필터 · KST 표시
 *  2) 화면(CardCheckLeadsBoard) 정적 렌더 — 요약 칩·필터·표/카드·tel/sms·상태 1탭·펼침 12문항·메모·
 *     빈 상태 + 구글 시트 연동 설정 접힘 안내·표 미적용/오류/로딩 배너
 *  3) 소스 불변식 — 영업·관리 허브 '명함 리드' 탭 · 라우트/권한 · Router 연결 · Apps Script · 마이그레이션 이름
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-card-check-leads-'))

// ── 1) 공용 규칙 ────────────────────────────────────────────────────────────────
const sharedBundle = await build({
  stdin: {
    contents: `export * as cc from './src/shared/insurance/cardCheckLeads.ts'`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const sharedFile = join(dir, 'shared.mjs')
await writeFile(sharedFile, sharedBundle.outputFiles[0].text, 'utf8')
const { cc: C } = await import(pathToFileURL(sharedFile).href)

const TEAM_NAMES = ['오창연', '박상원', '최재동', '이민형', '김관훈', '전영수', '신의진', '최제우', '장한유', '이웅범', '유성광']
const FORM_A = '1e4DcSV2ie-wac1utnpnC021IurpPXhkaiAJLvCC50WQ' // 오창연
const FORM_B = '1kgYqEJpq6RR8sDMRe6VczhQ3HmStnTLgjVoGGgmHEP8' // 박상원

const fullAnswers = {
  q1: '예',
  q1Detail: '5,000만원',
  q2: '아니요',
  q3: '아니요',
  q4: '예',
  q5: '예',
  q5Detail: '월 15만원',
  q6: '아니요',
  q7: '아니요',
  q8: '예',
  q8Detail: '축의금 100만원',
  q9: '예',
  q9Detail: '네이버, 인스타',
  q10: '예',
  q10Detail: '월 100만원',
  q11: '아니요',
  q12: '아니요',
  freeText: '⑤ 기장비가 궁금해요',
  consent: '위 개인정보 수집·이용에 동의합니다.'
}

const makePayload = (over = {}) => ({
  formId: FORM_A,
  sheetTab: '오창연',
  submittedAt: '2026-12-28T20:05:12+09:00',
  rowNumber: 5,
  customerName: '홍길동',
  customerPhone: '010-1234-5678',
  answers: fullAnswers,
  ...over
})

test('지점장 11명 · 12문항 + 금액/내용 5칸 상수 (메타 summary.json 과 같은 순서)', () => {
  assert.deepEqual(C.CARD_CHECK_TEAM.map((m) => m.name), TEAM_NAMES)
  assert.equal(C.CARD_CHECK_TEAM.length, 11)
  assert.equal(C.findCardCheckMember('오창연').phone, '010-8466-1620')
  assert.equal(C.findCardCheckMember('오창연').formId, FORM_A)
  assert.equal(C.findCardCheckMember('유성광').phone, '010-9907-9610')
  assert.equal(C.findCardCheckMember('유성광').formId, '1F_MnnHTS55hT48Iw6_PIU-nt1GwZWSg9DHvEnPBOda0')
  assert.equal(C.cardCheckMemberByFormId(FORM_B).name, '박상원')
  assert.equal(C.findCardCheckMember('없는사람'), undefined)

  assert.equal(C.CARD_CHECK_QUESTIONS.length, 12)
  assert.deepEqual(C.CARD_CHECK_QUESTIONS.map((q) => q.key), ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10', 'q11', 'q12'])
  const withDetail = C.CARD_CHECK_QUESTIONS.filter((q) => q.detailLabel)
  assert.deepEqual(withDetail.map((q) => q.key), ['q1', 'q5', 'q8', 'q9', 'q10'], '금액/내용 5칸')
  assert.equal(C.CARD_CHECK_FIELD_ORDER.length, 21, '타임스탬프 제외 21개 항목')
  assert.equal(C.CARD_CHECK_LEADS_MIGRATION_FILE, '20261228_card_check_leads.sql')
  assert.equal(C.CARD_CHECK_WEBHOOK_TOKEN_ENV, 'CARD_CHECK_WEBHOOK_TOKEN')
  assert.equal(C.CARD_CHECK_SHEET_ID, '1DEM9IKcxNYBs8S4KY6SMlLIfdafrTSMi0z0evJBBkK4')
  assert.deepEqual([...C.CARD_CHECK_LEAD_STATUSES], ['new', 'contacted', 'consulting', 'contracted', 'hold'])
  assert.deepEqual(C.CARD_CHECK_STATUS_CHIPS.map((c) => c.label), ['전체', '신규', '상담중', '계약'])
  assert.equal(C.cardCheckStatusLabel('consulting'), '상담중')
  assert.equal(C.cardCheckStatusLabel('알수없음'), '신규')
})

test('응답 시각 파싱 — ISO · 구글 시트 한국어 표시(오전/오후) · Date · millis · 잘못된 값', () => {
  assert.equal(C.parseCardCheckTimestamp('2026-12-28T20:05:12+09:00'), '2026-12-28T11:05:12.000Z')
  assert.equal(C.parseCardCheckTimestamp('2026-12-28T11:05:12Z'), '2026-12-28T11:05:12.000Z')
  assert.equal(C.parseCardCheckTimestamp('2026. 12. 28 오후 8:05:12'), '2026-12-28T11:05:12.000Z', 'KST 오후 8:05 = UTC 11:05')
  assert.equal(C.parseCardCheckTimestamp('2026. 12. 28 오전 12:30:00'), '2026-12-27T15:30:00.000Z', '오전 12시 = 자정')
  assert.equal(C.parseCardCheckTimestamp('2026. 12. 28 오후 12:05'), '2026-12-28T03:05:00.000Z', '오후 12시 = 정오')
  assert.equal(C.parseCardCheckTimestamp('2026. 12. 28'), '2026-12-27T15:00:00.000Z', '날짜만 → KST 자정')
  assert.equal(C.parseCardCheckTimestamp(new Date('2026-12-28T11:05:12Z')), '2026-12-28T11:05:12.000Z')
  assert.equal(C.parseCardCheckTimestamp(Date.UTC(2026, 11, 28, 11, 5, 12)), '2026-12-28T11:05:12.000Z')
  assert.equal(C.parseCardCheckTimestamp(''), null)
  assert.equal(C.parseCardCheckTimestamp('not-a-date'), null)
  assert.equal(C.parseCardCheckTimestamp('1999. 1. 1'), null)
  assert.equal(C.parseCardCheckTimestamp(null), null)
})

test('전화번호 정규화 · tel/sms 링크', () => {
  assert.equal(C.normalizeCardCheckPhone('01012345678'), '010-1234-5678')
  assert.equal(C.normalizeCardCheckPhone('010-1234-5678'), '010-1234-5678')
  assert.equal(C.normalizeCardCheckPhone('+82 10-1234-5678'), '010-1234-5678')
  assert.equal(C.normalizeCardCheckPhone('0101234567'), '010-123-4567')
  assert.equal(C.normalizeCardCheckPhone('02-123-4567'), '02-123-4567')
  assert.equal(C.normalizeCardCheckPhone(''), null)
  assert.equal(C.normalizeCardCheckPhone('abc'), null)
  assert.equal(C.normalizeCardCheckPhone('12345'), null)
  assert.equal(C.cardCheckTelHref('010-1234-5678'), 'tel:01012345678')
  assert.equal(C.cardCheckSmsHref('010-1234-5678'), 'sms:01012345678')
  assert.equal(C.cardCheckTelHref(''), null)
  assert.equal(C.cardCheckSmsHref(null), null)
})

test('예/아니요 파싱 · 동의 파싱', () => {
  for (const v of ['예', '네', 'YES', 'y', 'true', true, 1, ' o ']) assert.equal(C.parseCardCheckAnswer(v), 'yes', String(v))
  for (const v of ['아니요', '아니오', 'NO', 'n', 'false', false, 0]) assert.equal(C.parseCardCheckAnswer(v), 'no', String(v))
  for (const v of ['', '모르겠음', null, undefined, 3]) assert.equal(C.parseCardCheckAnswer(v), 'unknown', String(v))
})

test('payload 정규화 — 단건: 담당 지점장·번호·폼 ID·예/아니요 개수·금액 5칸·자유작성·동의가 구조화 저장된다', () => {
  const row = C.normalizeCardCheckLead(makePayload(), { nowIso: '2026-12-28T12:00:00Z' })
  assert.ok(row)
  assert.equal(row.source_key, `${FORM_A}:2026-12-28T11:05:12.000Z`, '멱등 키 = {form_id}:{submitted_at ISO}')
  assert.equal(row.form_id, FORM_A)
  assert.equal(row.sheet_tab, '오창연')
  assert.equal(row.owner_name, '오창연', '탭 이름 = 담당 지점장')
  assert.equal(row.owner_phone, '010-8466-1620', '11명 번호 자동 매칭')
  assert.equal(row.customer_name, '홍길동')
  assert.equal(row.customer_phone, '010-1234-5678')
  assert.equal(row.submitted_at, '2026-12-28T11:05:12.000Z')
  assert.equal(row.yes_count, 6, 'q1 q4 q5 q8 q9 q10')
  assert.equal(row.no_count, 6)
  assert.equal(row.answers.version, 1)
  assert.equal(row.answers.items.length, 12)
  assert.deepEqual(row.answers.items[0], {
    key: 'q1',
    no: '①',
    category: '보험',
    question: '암 진단비, 얼마 나오시는지 아시나요?',
    answer: 'yes',
    detail: '5,000만원',
    detailLabel: '① 암 진단비 금액'
  })
  assert.equal(row.answers.items[4].detail, '월 15만원')
  assert.equal(row.answers.items[7].detail, '축의금 100만원')
  assert.equal(row.answers.items[8].detail, '네이버, 인스타')
  assert.equal(row.answers.items[9].detail, '월 100만원')
  assert.equal(row.answers.items[11].answer, 'no')
  assert.equal(row.answers.freeText, '⑤ 기장비가 궁금해요')
  assert.equal(row.answers.consent, true)
  assert.equal(row.answers.consentText, '위 개인정보 수집·이용에 동의합니다.')
  // 같은 payload 를 두 번 정규화하면 완전히 같다 → upsert 중복 저장 없음
  assert.deepEqual(C.normalizeCardCheckLead(makePayload(), { nowIso: '2026-12-28T23:59:00Z' }), row, 'nowIso 가 달라도 결과 동일')
})

test('payload 정규화 — 탭 이름 대신 폼 ID 만 있어도 지점장을 찾고, 번호·이름은 최상위 값이 우선', () => {
  const byForm = C.normalizeCardCheckLead({
    formId: FORM_B,
    submittedAt: '2026-12-28T10:00:00+09:00',
    answers: { q1: '아니요' },
    customerName: '김가상',
    customerPhone: '010 9999 8888'
  })
  assert.equal(byForm.owner_name, '박상원')
  assert.equal(byForm.owner_phone, '010-5084-0557')
  assert.equal(byForm.customer_phone, '010-9999-8888')
  assert.equal(byForm.yes_count, 0)
  assert.equal(byForm.no_count, 1)
  assert.equal(byForm.answers.consent, false)
  assert.equal(byForm.answers.items[0].answer, 'no')
  assert.equal(byForm.answers.items[1].answer, 'unknown', '빈 항목은 unknown')

  // 답변 안의 이름·번호도 읽는다(최상위가 비어 있을 때)
  const fromAnswers = C.normalizeCardCheckLead({
    sheetTab: '박상원',
    submittedAt: '2026-12-28T10:00:00+09:00',
    answers: { q1: '예', customerName: '이더미', customerPhone: '01033334444', consent: '' }
  })
  assert.equal(fromAnswers.customer_name, '이더미')
  assert.equal(fromAnswers.customer_phone, '010-3333-4444')
  assert.equal(fromAnswers.answers.consent, false)
})

test('payload 정규화 — 시트 21칸 배열 · 저장 모양(items) 재전송도 같은 결과', () => {
  const fields = [
    '예', '5,000만원', '아니요', '아니요', '예',
    '예', '월 15만원', '아니요', '아니요', '예', '축의금 100만원',
    '예', '네이버, 인스타', '예', '월 100만원', '아니요', '아니요',
    '⑤ 기장비가 궁금해요', '홍길동', '010-1234-5678', '위 개인정보 수집·이용에 동의합니다.'
  ]
  assert.equal(fields.length, 21)
  const fromFields = C.normalizeCardCheckLead({
    formId: FORM_A,
    sheetTab: '오창연',
    submittedAt: '2026-12-28T11:05:12.000Z',
    fields
  })
  const fromMap = C.normalizeCardCheckLead(makePayload({ submittedAt: '2026-12-28T11:05:12.000Z' }))
  assert.deepEqual(fromFields, fromMap, '배열 입력 = 객체 입력')

  // 저장된 모양 그대로 다시 들어와도(백필) 같은 행이 된다
  const roundTrip = C.normalizeCardCheckLead({
    formId: FORM_A,
    sheetTab: '오창연',
    submittedAt: '2026-12-28T11:05:12.000Z',
    customerName: fromMap.customer_name,
    customerPhone: fromMap.customer_phone,
    answers: fromMap.answers
  })
  assert.equal(roundTrip.source_key, fromMap.source_key)
  assert.equal(roundTrip.yes_count, 6)
  assert.equal(roundTrip.no_count, 6)
  assert.equal(roundTrip.answers.items[0].detail, '5,000만원')
  assert.equal(roundTrip.answers.consent, true)
  assert.equal(roundTrip.answers.freeText, '⑤ 기장비가 궁금해요')
})

test('멱등 키 — 시각이 없으면 행번호, 그것도 없으면 지문 해시. 잘못된 입력은 null', () => {
  const noTime = C.normalizeCardCheckLead(
    { formId: FORM_A, sheetTab: '오창연', submittedAt: '읽을수없음', rowNumber: 7, answers: { q1: '예' } },
    { nowIso: '2026-12-28T12:00:00.000Z' }
  )
  assert.equal(noTime.source_key, `${FORM_A}:row:7`)
  assert.equal(noTime.submitted_at, '2026-12-28T12:00:00.000Z', '시각을 못 읽으면 지금 시각으로')

  const fp1 = C.normalizeCardCheckLead({ sheetTab: '오창연', answers: { q1: '예' }, customerName: '홍길동' }, { nowIso: '2026-12-28T12:00:00.000Z' })
  const fp2 = C.normalizeCardCheckLead({ sheetTab: '오창연', answers: { q1: '예' }, customerName: '홍길동' }, { nowIso: '2026-12-29T12:00:00.000Z' })
  assert.match(fp1.source_key, new RegExp(`^${FORM_A}:fp:[0-9a-f]{8}$`), '폼 ID 는 탭 이름으로 채운다')
  assert.equal(fp1.source_key, fp2.source_key, '같은 내용 → 같은 지문')
  const fp3 = C.normalizeCardCheckLead({ sheetTab: '오창연', answers: { q1: '예' }, customerName: '김가상' })
  assert.notEqual(fp1.source_key, fp3.source_key)

  // 팀에 없는 지점장 이름도 받는다(탭 이름 그대로) — 폼 ID 가 없으니 tab: 접두
  const unknownOwner = C.normalizeCardCheckLead({ sheetTab: '새지점장', submittedAt: '2026-12-28T10:00:00+09:00', answers: { q1: '예' } })
  assert.equal(unknownOwner.owner_name, '새지점장')
  assert.equal(unknownOwner.owner_phone, null)
  assert.equal(unknownOwner.source_key, `tab:새지점장:2026-12-28T01:00:00.000Z`)

  // 명시적 sourceKey 존중
  const explicit = C.normalizeCardCheckLead({ sheetTab: '오창연', sourceKey: 'manual-key-1', answers: {} })
  assert.equal(explicit.source_key, 'manual-key-1')

  // 담당 지점장을 알 수 없으면 null (skipped)
  assert.equal(C.normalizeCardCheckLead({}), null)
  assert.equal(C.normalizeCardCheckLead(null), null)
  assert.equal(C.normalizeCardCheckLead('text'), null)
  assert.equal(C.normalizeCardCheckLead([]), null)
})

test('웹훅 토큰 — 상수 시간 비교 · 헤더 추출(x-webhook-token / Authorization Bearer)', async () => {
  const token = 's3cr3t-token-value-1234567890'
  assert.equal(await C.verifyCardCheckWebhookToken(token, token), true)
  assert.equal(await C.verifyCardCheckWebhookToken(` ${token} `, token), true)
  assert.equal(await C.verifyCardCheckWebhookToken(token + 'x', token), false)
  assert.equal(await C.verifyCardCheckWebhookToken(token.slice(0, -1), token), false)
  assert.equal(await C.verifyCardCheckWebhookToken('', token), false)
  assert.equal(await C.verifyCardCheckWebhookToken(token, ''), false)
  assert.equal(await C.verifyCardCheckWebhookToken(token, '한글토큰'), false)
  assert.equal(await C.verifyCardCheckWebhookToken('한글토큰', '한글토큰'), true)

  const H = (headers) => ({ get: (name) => headers[String(name).toLowerCase()] ?? null })
  assert.equal(C.extractCardCheckWebhookToken(H({ 'x-webhook-token': ' abc ' })), 'abc')
  assert.equal(C.extractCardCheckWebhookToken(H({ authorization: 'Bearer abc' })), 'abc')
  assert.equal(C.extractCardCheckWebhookToken(H({ authorization: 'bearer   abc  ' })), 'abc')
  assert.equal(C.extractCardCheckWebhookToken(H({ authorization: 'Basic abc' })), '')
  assert.equal(C.extractCardCheckWebhookToken(H({})), '')
  // x-webhook-token 이 우선
  assert.equal(C.extractCardCheckWebhookToken(H({ 'x-webhook-token': 'first', authorization: 'Bearer second' })), 'first')
})

test('상태 요약 · 지점장 드롭다운(11명 + DB 등장 이름) · 상태/지점장/검색 필터', () => {
  const row = (id, owner, name, phone, status, extra = {}) =>
    C.coerceCardCheckLeadRow({
      id,
      source_key: `k-${id}`,
      owner_name: owner,
      owner_phone: C.findCardCheckMember(owner)?.phone ?? null,
      customer_name: name,
      customer_phone: phone,
      answers: { version: 1, items: [], freeText: '', consent: true },
      yes_count: 2,
      no_count: 3,
      status,
      memo: null,
      submitted_at: '2026-12-28T11:05:00Z',
      created_at: '2026-12-28T11:05:00Z',
      updated_at: '2026-12-28T11:05:00Z',
      ...extra
    })
  const rows = [
    row('1', '오창연', '홍길동', '010-1234-5678', 'new'),
    row('2', '박상원', '김가상', '010-9999-8888', 'consulting'),
    row('3', '오창연', '이더미', '010-5555-4444', 'contracted'),
    row('4', '외부지점장', '박가상', '010-2222-3333', 'hold'),
    row('5', '박상원', '최가상', '010-1234-0000', 'contacted')
  ]
  const sum = C.summarizeCardCheckLeads(rows)
  assert.deepEqual(sum, { total: 5, new: 1, contacted: 1, consulting: 1, contracted: 1, hold: 1 })

  const owners = C.cardCheckOwnerOptions(rows)
  assert.deepEqual(owners.slice(0, 11), TEAM_NAMES, '팀 11명 순서 그대로')
  assert.deepEqual(owners.slice(11), ['외부지점장'], 'DB 에만 있는 이름은 뒤에')

  assert.deepEqual(C.filterCardCheckLeads(rows, { status: 'all' }).map((r) => r.id), ['1', '2', '3', '4', '5'])
  assert.deepEqual(C.filterCardCheckLeads(rows, { status: 'new' }).map((r) => r.id), ['1'])
  assert.deepEqual(C.filterCardCheckLeads(rows, { status: 'consulting' }).map((r) => r.id), ['2'])
  assert.deepEqual(C.filterCardCheckLeads(rows, { status: 'contracted' }).map((r) => r.id), ['3'])
  assert.deepEqual(C.filterCardCheckLeads(rows, { owner: '오창연' }).map((r) => r.id), ['1', '3'])
  assert.deepEqual(C.filterCardCheckLeads(rows, { query: '홍길' }).map((r) => r.id), ['1'], '고객명 검색')
  assert.deepEqual(C.filterCardCheckLeads(rows, { query: '1234' }).map((r) => r.id), ['1', '5'], '연락처 숫자 검색')
  assert.deepEqual(C.filterCardCheckLeads(rows, { query: '010-9999' }).map((r) => r.id), ['2'], '하이픈 번호 검색')
  assert.deepEqual(C.filterCardCheckLeads(rows, { query: '박상원' }).map((r) => r.id), ['2', '5'], '지점장 검색')
  assert.deepEqual(C.filterCardCheckLeads(rows, { status: 'new', owner: '박상원' }).map((r) => r.id), [], '칩 + 지점장 함께')
  assert.deepEqual(C.filterCardCheckLeads(rows, { status: 'new', owner: '오창연', query: '1234' }).map((r) => r.id), ['1'])
  assert.deepEqual(C.filterCardCheckLeads(rows, { query: '없는사람' }).map((r) => r.id), [])

  assert.equal(C.formatCardCheckKst('2026-12-28T11:05:00Z'), '2026-12-28 20:05')
  assert.equal(C.formatCardCheckKst('2026-12-31T15:00:00Z'), '2027-01-01 00:00')
  assert.equal(C.formatCardCheckKst('nope'), '—')
  assert.equal(C.isCardCheckLeadsTableMissing({ code: '42P01', message: 'relation "public.card_check_leads" does not exist' }), true)
  assert.equal(C.isCardCheckLeadsTableMissing({ code: 'PGRST205', message: "Could not find the table 'public.card_check_leads'" }), true)
  assert.equal(C.isCardCheckLeadsTableMissing({ code: '42501', message: 'permission denied' }), false)
  assert.equal(C.isCardCheckLeadsTableMissing(null), false)
})

test('DB 행 되돌리기(coerce) — answers 가 문자열이어도 읽고, 개수가 없으면 answers 에서 센다', () => {
  const answers = C.normalizeCardCheckLead(makePayload()).answers
  const asString = C.coerceCardCheckLeadRow({
    id: 'row-1',
    source_key: 'sk',
    owner_name: '오창연',
    answers: JSON.stringify(answers),
    status: 'weird',
    submitted_at: '2026-12-28T11:05:12Z'
  })
  assert.equal(asString.status, 'new', '알 수 없는 상태는 new')
  assert.equal(asString.yes_count, 6, 'yes_count 없으면 answers 에서 센다')
  assert.equal(asString.no_count, 6)
  assert.equal(asString.answers.items[0].answer, 'yes')
  assert.equal(asString.answers.items[0].detail, '5,000만원')
  assert.equal(asString.answers.consent, true)
  assert.equal(asString.answers.freeText, '⑤ 기장비가 궁금해요')
  assert.equal(C.coerceCardCheckLeadRow({ owner_name: 'x' }), null, 'id 없으면 null')
  assert.equal(C.coerceCardCheckLeadRow(null), null)

  // 옛/빈 객체 answers
  const empty = C.normalizeStoredCardCheckAnswers({})
  assert.equal(empty.items.length, 12)
  assert.ok(empty.items.every((i) => i.answer === 'unknown'))
  assert.equal(empty.consent, false)
})

// ── 2) 화면 정적 렌더 ────────────────────────────────────────────────────────────
const uiEntry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import CardCheckLeadsBoard from './src/renderer/src/components/card-check/CardCheckLeadsBoard'
import * as cc from './src/shared/insurance/cardCheckLeads'
export const renderBoard = (props) => renderToStaticMarkup(h(CardCheckLeadsBoard, props))
export const cc = cc
`
const uiOut = await build({
  stdin: { contents: uiEntry, loader: 'tsx', resolveDir: root },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  tsconfig: join(root, 'tsconfig.web.json'),
  jsx: 'automatic',
  logLevel: 'silent',
  alias: { '@renderer': join(root, 'src/renderer/src'), '@shared': join(root, 'src/shared') },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
})
const uiFile = join(dir, 'ui.cjs')
await writeFile(uiFile, uiOut.outputFiles[0].text, 'utf8')
const UI = createRequire(import.meta.url)(uiFile)

function dummyRow(over = {}) {
  const lead = C.normalizeCardCheckLead(makePayload(), { nowIso: '2026-12-28T12:00:00Z' })
  return {
    id: 'lead-1',
    ...lead,
    status: 'new',
    memo: null,
    created_at: '2026-12-28T11:05:12Z',
    updated_at: '2026-12-28T11:05:12Z',
    ...over
  }
}

const ROWS = [
  dummyRow({ id: 'lead-1' }),
  dummyRow({
    id: 'lead-2',
    owner_name: '박상원',
    owner_phone: '010-5084-0557',
    customer_name: '김가상',
    customer_phone: '010-2222-3333',
    status: 'consulting',
    memo: '오전 통화 예정',
    submitted_at: '2026-12-27T02:10:00Z',
    yes_count: 2,
    no_count: 10,
    answers: {
      version: 1,
      items: C.CARD_CHECK_QUESTIONS.map((q) => ({ key: q.key, no: q.no, category: q.category, question: q.question, answer: 'no', detail: '', ...(q.detailLabel ? { detailLabel: q.detailLabel } : {}) })),
      freeText: '',
      consent: true
    }
  }),
  dummyRow({
    id: 'lead-3',
    owner_name: '외부지점장',
    owner_phone: null,
    customer_name: '이더미',
    customer_phone: null,
    status: 'contracted',
    yes_count: 0,
    no_count: 0,
    submitted_at: '2026-12-26T01:00:00Z'
  })
]

test('Board(1280/390) — 요약 칩·지점장 드롭다운·표 컬럼·tel/sms 원탭·상태 선택·행 내용', () => {
  const html = UI.renderBoard({ rows: ROWS, loading: false, configured: true, onRefresh: () => {}, onChangeStatus: () => {}, onSaveMemo: () => {} })
  assert.ok(html.includes('data-testid="card-check-leads-board"'))
  assert.ok(html.includes('명함 리드'))
  // 요약 칩: 전체 3 · 신규 1 · 상담중 1 · 계약 1
  for (const label of ['전체', '신규', '상담중', '계약']) assert.ok(html.includes(label), label)
  assert.match(html, /data-testid="card-check-chip-all"[^>]*>.*?전체.*?>3</)
  assert.match(html, /data-testid="card-check-chip-new"[^>]*>.*?신규.*?>1</)
  assert.match(html, /data-testid="card-check-chip-consulting"[^>]*>.*?상담중.*?>1</)
  assert.match(html, /data-testid="card-check-chip-contracted"[^>]*>.*?계약.*?>1</)
  // 지점장 드롭다운: 전체 + 11명 + DB 등장 이름
  assert.ok(html.includes('data-testid="card-check-owner-select"'))
  for (const name of [...TEAM_NAMES, '외부지점장']) assert.ok(html.includes(`>${name}</option>`), name)
  assert.ok(html.includes('value="all"') && html.includes('지점장 전체</option>'))
  assert.ok(html.includes('data-testid="card-check-search"'))
  assert.ok(html.includes('data-testid="card-check-count"'))
  // 표 컬럼
  for (const col of ['담당 지점장', '고객명', '연락처', '응답', '접수시각', '상태', '상세']) assert.ok(html.includes(col), col)
  // 1280 표 + 390 카드 둘 다
  assert.ok(html.includes('data-testid="card-check-leads-desktop"'))
  assert.ok(html.includes('data-testid="card-check-mobile-cards"'))
  assert.ok(html.includes('data-testid="card-check-table"'))
  // 행 내용 — 지점장 배지 · 고객명 · 번호 · tel/sms · 예/아니요 · KST 시각
  assert.ok(html.includes('홍길동') && html.includes('김가상') && html.includes('이더미'))
  assert.ok(html.includes('data-testid="card-check-tel-lead-1"'))
  assert.ok(html.includes('href="tel:01012345678"'))
  assert.ok(html.includes('href="sms:01012345678"'))
  assert.ok(html.includes('href="tel:01022223333"'))
  assert.ok(html.includes('예 6 / 아니요 6'))
  assert.ok(html.includes('예 2 / 아니요 10'))
  assert.ok(html.includes('2026-12-28 20:05'), '접수시각 KST')
  assert.ok(html.includes('2026-12-27 11:10'))
  assert.ok(html.includes('연락처 없음'), '번호가 없으면 링크 없이 안내')
  // 상태 1탭 드롭다운 — 5개 상태 모두
  assert.ok(html.includes('data-testid="card-check-status-lead-1"'))
  for (const label of ['신규', '연락됨', '상담중', '계약', '보류']) assert.ok(html.includes(`>${label}</option>`), label)
  // 기본은 접힘 — 상세/메모가 렌더되지 않는다
  assert.ok(!html.includes('data-testid="card-check-detail-lead-1"'))
})

test('Board — 펼침: 12문항 예/아니요 + 금액/내용 5칸 + 자유작성 + 메모 저장 버튼', () => {
  const html = UI.renderBoard({
    rows: ROWS,
    loading: false,
    configured: true,
    initialExpandedId: 'lead-1',
    onChangeStatus: () => {},
    onSaveMemo: () => {}
  })
  assert.ok(html.includes('data-testid="card-check-detail-lead-1"'))
  for (const q of C.CARD_CHECK_QUESTIONS) {
    assert.ok(html.includes(q.question), q.question)
  }
  // 금액/내용 5칸 값
  for (const v of ['5,000만원', '월 15만원', '축의금 100만원', '네이버, 인스타', '월 100만원']) assert.ok(html.includes(v), v)
  assert.ok(html.includes('⑤ 기장비가 궁금해요'), '자유작성')
  assert.ok(html.includes('동의: 위 개인정보 수집·이용에 동의합니다.'))
  assert.ok(html.includes('data-testid="card-check-memo-lead-1"'))
  assert.ok(html.includes('data-testid="card-check-memo-save-lead-1"'))
  assert.ok(html.includes('메모 저장'))
  // 390 카드 쪽에도 같은 상세(모바일 전용 id)
  assert.ok(html.includes('data-testid="card-check-mobile-detail-lead-1"'))
  assert.ok(html.includes('data-testid="card-check-mobile-memo-lead-1"'))
  // 다른 행은 접힘
  assert.ok(!html.includes('data-testid="card-check-detail-lead-2"'))
  // 메모가 있는 행은 펼치면 메모 원문이 들어 있다
  const html2 = UI.renderBoard({ rows: ROWS, loading: false, configured: true, initialExpandedId: 'lead-2', onSaveMemo: () => {} })
  assert.ok(html2.includes('오전 통화 예정'))
})

test('Board — 필터(상태 칩·지점장·검색) 초기값에 따라 목록이 걸러진다', () => {
  const countOf = (html) => {
    const m = html.match(/data-testid="card-check-count">([^<]+)</)
    return m ? m[1] : null
  }
  const consulting = UI.renderBoard({ rows: ROWS, loading: false, configured: true, initialStatus: 'consulting' })
  assert.equal(countOf(consulting), '1건')
  assert.ok(consulting.includes('김가상'))
  assert.ok(!consulting.includes('>홍길동<'))
  assert.ok(consulting.includes('aria-pressed="true"'))

  const owner = UI.renderBoard({ rows: ROWS, loading: false, configured: true, initialOwner: '박상원' })
  assert.equal(countOf(owner), '1건')
  assert.ok(owner.includes('김가상') && !owner.includes('>홍길동<'))

  const byPhone = UI.renderBoard({ rows: ROWS, loading: false, configured: true, initialQuery: '1234' })
  assert.equal(countOf(byPhone), '1건')
  assert.ok(byPhone.includes('홍길동'))

  const byOwnerName = UI.renderBoard({ rows: ROWS, loading: false, configured: true, initialQuery: '오창연' })
  assert.equal(countOf(byOwnerName), '1건')

  const none = UI.renderBoard({ rows: ROWS, loading: false, configured: true, initialQuery: '없는사람' })
  assert.equal(countOf(none), '0건')
  assert.ok(none.includes('data-testid="card-check-filtered-empty"'))
  assert.ok(none.includes('조건에 맞는 명함 리드가 없습니다.'))
  assert.ok(none.includes('필터 초기화'))
})

test('Board — 빈 상태: 안내 문구 + 접힌 구글 시트 연동 설정(시크릿·Verify JWT·마이그레이션 안내)', () => {
  const html = UI.renderBoard({ rows: [], loading: false, configured: true, onRefresh: () => {} })
  assert.ok(html.includes('data-testid="card-check-empty"'))
  assert.ok(html.includes('아직 들어온 명함 무료체크 신청이 없습니다.'))
  assert.ok(html.includes('<details'), '접힘 안내(details)')
  assert.ok(html.includes('data-testid="card-check-integration-guide"'))
  assert.ok(html.includes('구글 시트 연동 설정'))
  assert.ok(html.includes('docs/card-check-apps-script.gs'))
  assert.ok(html.includes('CARD_CHECK_WEBHOOK_TOKEN'))
  assert.ok(html.includes('Verify JWT OFF'))
  assert.ok(html.includes('20261228_card_check_leads.sql'))
  assert.ok(html.includes('installTriggers()'))
  assert.ok(html.includes('backfillAllTabs()'))
  assert.ok(html.includes('SJ-INVEST-팀-1분무료체크-통합응답'))
})

test('Board — 표 미적용 배너 · 오류 배너 · 로딩', () => {
  const notApplied = UI.renderBoard({ rows: [], loading: false, configured: false })
  assert.ok(notApplied.includes('data-testid="card-check-not-applied"'))
  assert.ok(notApplied.includes('20261228_card_check_leads.sql'))
  assert.ok(!notApplied.includes('data-testid="card-check-empty"'))

  const errored = UI.renderBoard({ rows: [], loading: false, configured: true, error: '명함 리드를 불러오지 못했습니다.' })
  assert.ok(errored.includes('data-testid="card-check-error"'))
  assert.ok(errored.includes('명함 리드를 불러오지 못했습니다.'))

  const loading = UI.renderBoard({ rows: [], loading: true, configured: true })
  assert.ok(loading.includes('data-testid="card-check-loading"'))
  assert.ok(loading.includes('불러오는 중'))

  const notice = UI.renderBoard({ rows: ROWS, loading: false, configured: true, notice: '저장하지 못했습니다.' })
  assert.ok(notice.includes('저장하지 못했습니다.'))
})

// ── 3) 소스 불변식 ──────────────────────────────────────────────────────────────
const read = (p) => readFile(join(root, p), 'utf8')

test('영업·관리 허브에 명함 리드 탭 — 메인 6칸 유지 · 재직 직원 공용 라우트 · Router 연결', async () => {
  const hubBundle = await build({ entryPoints: ['src/renderer/src/navigation/menuHubs.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const hubFile = join(dir, 'hubs.mjs')
  await writeFile(hubFile, hubBundle.outputFiles[0].text, 'utf8')
  const M = await import(pathToFileURL(hubFile).href)

  assert.deepEqual(M.MAIN_MENU_HUBS.map((h) => h.key), ['hub-home', 'hub-schedule', 'hub-customer', 'hub-coverage', 'hub-claim', 'hub-more'], 'B안 6칸 유지')
  const more = M.findHub('hub-more')
  const item = more.members.find((m) => m.key === 'card-check-leads')
  assert.ok(item, '영업·관리 허브에 명함 리드 항목')
  assert.equal(item.label, '명함 리드')
  assert.equal(M.hubOfView('card-check-leads').key, 'hub-more')
  for (const role of ['fc', 'team-leader', 'owner', 'admin', 'back-office']) {
    assert.ok(M.hubMembersFor(more, role).some((m) => m.key === 'card-check-leads'), `${role} 탭에 보인다`)
  }
  assert.ok(M.HUB_VIEW_KEYS.has('card-check-leads'))

  const router = await read('src/renderer/src/components/Router.tsx')
  assert.ok(router.includes("import CardCheckLeadsPage from '@renderer/pages/CardCheckLeadsPage'"))
  assert.ok(router.includes("case 'card-check-leads':"))
  assert.ok(router.includes('<CardCheckLeadsPage />'))

  const types = await read('src/renderer/src/navigation/types.ts')
  assert.ok(types.includes("| { name: 'card-check-leads' }"))
  const access = await read('src/renderer/src/navigation/roleAccess.ts')
  assert.ok(/STAFF_ROUTES[\s\S]*'card-check-leads'/.test(access), 'FC 도 열 수 있는 직원 공용 라우트')
})

test('Apps Script(docs/card-check-apps-script.gs) — PropertiesService 보관 · 하드코딩 시크릿 없음 · 11명 매칭', async () => {
  const gs = await read('docs/card-check-apps-script.gs')
  for (const fn of ['function onFormSubmit(e)', 'function installTriggers()', 'function backfillAllTabs()', 'function showCardCheckConfig()']) {
    assert.ok(gs.includes(fn), fn)
  }
  assert.ok(gs.includes('PropertiesService.getScriptProperties()'), '토큰·주소는 스크립트 속성에 보관')
  assert.ok(gs.includes("getProperty('WEBHOOK_URL')") && gs.includes("getProperty('WEBHOOK_TOKEN')"))
  assert.ok(gs.includes("'x-webhook-token'"))
  assert.ok(gs.includes('https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/ingest-card-check-lead'))
  assert.ok(gs.includes('installTriggers') && gs.includes("newTrigger('onFormSubmit')"))
  assert.ok(!/getProperty\('WEBHOOK_TOKEN'\)\s*\|\|\s*'[^']+'/.test(gs), '토큰 기본값(하드코딩) 없음')
  for (const name of TEAM_NAMES) assert.ok(gs.includes(`name: '${name}'`), name)
  for (const m of C.CARD_CHECK_TEAM) assert.ok(gs.includes(m.formId), `${m.name} 폼 ID`)
  assert.ok(gs.includes(C.CARD_CHECK_SHEET_ID))
  assert.ok(gs.includes("sheet.getName()"), '탭 이름 = 담당 지점장')
  assert.ok(gs.includes("t.indexOf('타임스탬프')") && gs.includes('CIRCLES'))
  assert.ok(gs.includes('BATCH_SIZE'))
})

test('마이그레이션 파일 이름 규칙(8자리 날짜 + 스네이크) · 저장소에 같은 이름 중복 없음', async () => {
  const files = await readdir(join(root, 'supabase/migrations'))
  assert.ok(files.includes('20261228_card_check_leads.sql'))
  assert.match('20261228_card_check_leads.sql', /^\d{8}_[a-z0-9_]+\.sql$/)
  assert.equal(files.filter((f) => f === '20261228_card_check_leads.sql').length, 1)
  const sql = await read(join('supabase/migrations', '20261228_card_check_leads.sql'))
  assert.ok(sql.includes('create table if not exists public.card_check_leads'))
  assert.ok(sql.includes('enable row level security'))
  assert.ok(sql.includes('from anon'))
  assert.ok(sql.includes('grant update (status, memo)'))
  assert.ok(sql.includes('public.is_active_staff()'))
  assert.ok(!/grant .* to anon/i.test(sql), 'anon 에 아무 권한도 주지 않는다')
})
