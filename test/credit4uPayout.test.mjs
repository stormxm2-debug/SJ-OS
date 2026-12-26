/**
 * 실손형 보장 지급 자동 대조(하이픈 in0017000052 · Credit4U/내보험다보여) — 순수 로직·엣지 규칙·엣지 실행·불변식 테스트.
 * 실행: node --test test/credit4uPayout.test.mjs
 *
 * ★ 합성 더미 데이터만 사용(실고객 정보 없음). 실제 하이픈 API 는 부르지 않는다(fetch 가짜).
 * ★ 확인: 정확/근처/불일치 날짜 매칭, 같은 날 여러 지급 합산, 빈 목록·깨진 날짜/금액, 정액형 별도 표시,
 *   자격증명(userId/userPw) 비저장·비로그·비에코, 시험 모드 헤더 게이팅, 엣지 함수 인증·오류 처리.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-credit4u-'))

async function loadTs(src, tsconfig = 'tsconfig.web.json') {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig, logLevel: 'silent' })
  const file = join(dir, `m-${Math.random().toString(36).slice(2)}.mjs`)
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const M = await loadTs('src/renderer/src/services/health-record/credit4uPayoutMatcher.ts')
const E = await loadTs('supabase/functions/hyphen-credit4u-payout/rules.ts')
const board = await loadTs('src/renderer/src/services/health-record/designManagerBoard.ts')

const SECRET_ID = 'dummy-customer-id-9182'
const SECRET_PW = 'dummy-password-zz91!'

/** 합성 지급 레코드 도우미 */
function rec(over = {}) {
  return {
    rows: 'r0',
    coNm: '가상생명',
    goodsNm: '가상 실손의료비보장보험',
    polNo: 'POL-DUMMY-000',
    orgnAccdOccrDtm: '20250101',
    pmntAmt: '0',
    dtlPmntList: [],
    ...over
  }
}
function dtl(over = {}) {
  return { rows: 'd0', pmntDt: '20251112', pmntClass: '실손', pmntResnNm: '통원', pmntJgmnRstNm: '정상', pmntAmt: '100,000', ...over }
}
const cards = [
  {
    id: 'c1',
    visits: [
      { key: 'v-exact', date: '20261110' },
      { key: 'v-near', date: '20261002' },
      { key: 'v-none', date: '20260819' }
    ]
  },
  {
    id: 'c2',
    visits: [{ key: 'v-surgery', date: '20250601', fixedBenefit: true }]
  }
]

// ─────────────────────────────────────────────────────────────────────────────
// 파싱
// ─────────────────────────────────────────────────────────────────────────────

test('날짜 파싱: YYYYMMDD·시간 포함 문자열·구분자 허용, 깨진 날짜는 빈 문자열', () => {
  assert.equal(M.parseYmd('20261110'), '20261110')
  assert.equal(M.parseYmd('20261110123000'), '20261110')
  assert.equal(M.parseYmd('2026-11-10'), '20261110')
  assert.equal(M.parseYmd('2026.11.10 09:30'), '20261110')
  assert.equal(M.parseYmd('20261340'), '') // 13월 40일
  assert.equal(M.parseYmd('20260230'), '') // 2월 30일
  assert.equal(M.parseYmd(''), '')
  assert.equal(M.parseYmd(null), '')
  assert.equal(M.parseYmd('날짜없음'), '')
})

test('금액 파싱: 쉼표·원·공백·비숫자 허용, 빈 값/숫자 없음은 null', () => {
  assert.equal(M.parseAmount('120,000'), 120000)
  assert.equal(M.parseAmount('120,000원'), 120000)
  assert.equal(M.parseAmount('₩ 1 200 000'), 1200000)
  assert.equal(M.parseAmount(350000), 350000)
  assert.equal(M.parseAmount('0'), 0)
  assert.equal(M.parseAmount(''), null)
  assert.equal(M.parseAmount('금액없음'), null)
  assert.equal(M.parseAmount(null), null)
  assert.equal(M.parseAmount(Number.POSITIVE_INFINITY), null)
  assert.equal(M.parseAmount('(12,000)'), -12000) // 괄호 음수 표기
})

test('일수 차이 계산: YYYYMMDD 절댓값 일수, 잘못된 날짜는 null', () => {
  assert.equal(M.daysBetweenYmd('20261110', '20261110'), 0)
  assert.equal(M.daysBetweenYmd('20261110', '20261113'), 3)
  assert.equal(M.daysBetweenYmd('20261113', '20261110'), 3) // 절댓값
  assert.equal(M.daysBetweenYmd('20261110', 'bad'), null)
})

// ─────────────────────────────────────────────────────────────────────────────
// 대조
// ─────────────────────────────────────────────────────────────────────────────

test('대조 전(records=null): 모든 방문·카드가 not_checked(미대조)', () => {
  const r = M.buildCredit4uPayoutMatch(cards, null)
  assert.equal(r.checked, false)
  assert.equal(r.visits['v-exact'].status, 'not_checked')
  assert.equal(r.visits['v-exact'].label, '미대조')
  assert.equal(r.cards.c1.status, 'not_checked')
  assert.equal(r.cards.c2.status, 'not_checked')
  assert.equal(r.cards.c2.fixedBenefit, true)
  assert.equal(r.cards.c2.fixedBenefitLabel, '정액 별도 확인')
  assert.equal(r.summary.notCheckedVisits, 4)
})

test('빈 지급 목록([]): 대조 완료 상태 — 모든 방문 지급기록 없음 · 청구 확인 필요', () => {
  const r = M.buildCredit4uPayoutMatch(cards, [])
  assert.equal(r.checked, true)
  assert.equal(r.visits['v-exact'].status, 'unmatched')
  assert.equal(r.visits['v-exact'].label, '지급기록 없음 · 청구 확인 필요')
  assert.equal(r.cards.c1.status, 'unmatched')
  assert.equal(r.cards.c1.label, '지급기록 없음 · 청구 확인 필요')
  assert.equal(r.summary.unmatchedVisits, 4)
})

test('정확 매칭(exact): 진료일 = 지급일/사고일 → 실손 지급 확인 · 금액 · 지급일 · 심사결과', () => {
  const records = [
    rec({
      coNm: '가상생명',
      orgnAccdOccrDtm: '20261110',
      dtlPmntList: [dtl({ pmntDt: '20261112', pmntAmt: '120,000', pmntJgmnRstNm: '정상' })]
    })
  ]
  const r = M.buildCredit4uPayoutMatch(cards, records)
  const v = r.visits['v-exact']
  assert.equal(v.status, 'paid')
  assert.equal(v.match, 'exact')
  assert.equal(v.amount, 120000)
  assert.deepEqual(v.paidDates, ['20261112'])
  assert.match(v.label, /^실손 지급 확인 · 120,000원 · 2026\.11\.12 지급 · 심사결과 정상$/)
  assert.equal(v.details[0].insurerName, '가상생명')
  assert.equal(v.details[0].matchedOn, 'accident')

  // 지급일(pmntDt)이 진료일과 같은 날이어도 exact
  const byPaid = M.buildCredit4uPayoutMatch(cards, [rec({ orgnAccdOccrDtm: '20200101', dtlPmntList: [dtl({ pmntDt: '20261002', pmntAmt: '30,000' })] })])
  assert.equal(byPaid.visits['v-near'].match, 'exact')
  assert.equal(byPaid.visits['v-near'].details[0].matchedOn, 'payment')
})

test('근처 매칭(near): ±1~3일은 근처 날짜 매칭 — 확인 필요, ±4일 이상은 지급기록 없음', () => {
  const threeDays = M.buildCredit4uPayoutMatch(cards, [
    rec({ orgnAccdOccrDtm: '20200101', dtlPmntList: [dtl({ pmntDt: '20261005', pmntAmt: '50,000' })] }) // 10-02 +3일
  ])
  const near = threeDays.visits['v-near']
  assert.equal(near.status, 'paid')
  assert.equal(near.match, 'near')
  assert.equal(near.distanceDays, 3)
  assert.equal(near.amount, 50000)
  assert.ok(near.label.startsWith('근처 날짜 매칭 — 확인 필요 · 50,000원'))
  assert.ok(near.label.endsWith('3일 차이'))
  assert.equal(threeDays.cards.c1.match, 'near')
  assert.ok(threeDays.cards.c1.label.startsWith('근처 날짜 매칭 — 확인 필요'))

  const fourDays = M.buildCredit4uPayoutMatch(cards, [
    rec({ orgnAccdOccrDtm: '20200101', dtlPmntList: [dtl({ pmntDt: '20261006', pmntAmt: '50,000' })] }) // 10-02 +4일
  ])
  assert.equal(fourDays.visits['v-near'].status, 'unmatched')
  assert.equal(fourDays.visits['v-near'].match, 'none')
})

test('같은 날 여러 지급: 금액 합산·건수·지급일 나열, 카드 금액은 지급 방문 합계', () => {
  const records = [
    rec({
      rows: 'r1',
      coNm: '가상생명',
      orgnAccdOccrDtm: '20261110',
      dtlPmntList: [
        dtl({ rows: 'd1', pmntDt: '20261112', pmntAmt: '120,000', pmntJgmnRstNm: '정상' }),
        dtl({ rows: 'd2', pmntDt: '20261112', pmntAmt: '80,500', pmntJgmnRstNm: '정상' })
      ]
    }),
    rec({
      rows: 'r2',
      coNm: '가상손해보험',
      orgnAccdOccrDtm: '20261110',
      dtlPmntList: [dtl({ rows: 'd3', pmntDt: '20261113', pmntAmt: '19,500', pmntJgmnRstNm: '일부지급' })]
    })
  ]
  const r = M.buildCredit4uPayoutMatch(cards, records)
  const v = r.visits['v-exact']
  assert.equal(v.match, 'exact')
  assert.equal(v.count, 3)
  assert.equal(v.amount, 120000 + 80500 + 19500)
  assert.deepEqual(v.paidDates, ['20261112', '20261113'])
  assert.ok(v.label.includes('220,000원'))
  assert.ok(v.label.includes('2026.11.12, 2026.11.13 지급'))
  assert.ok(v.label.includes('심사결과 정상 / 일부지급'))
  assert.ok(v.label.includes('3건'))
  assert.equal(r.cards.c1.status, 'paid')
  assert.equal(r.cards.c1.paidAmount, 220000)
  assert.equal(r.cards.c1.label, '실손 지급 확인 · 220,000원')
  assert.equal(r.summary.paidAmount, 220000)
})

test('카드 상태 합산: 예약 매칭이 있으면 paid, 근처만 있으면 near, 전부 없으면 unmatched + 정액 별도 확인', () => {
  const r = M.buildCredit4uPayoutMatch(cards, [
    rec({ orgnAccdOccrDtm: '20261110', dtlPmntList: [dtl({ pmntDt: '20261112', pmntAmt: '120,000' })] })
  ])
  // c1: v-exact paid, v-near/v-none unmatched → paid 카드
  assert.equal(r.cards.c1.status, 'paid')
  assert.equal(r.cards.c1.match, 'exact')
  assert.equal(r.cards.c1.paidVisitCount, 1)
  assert.equal(r.cards.c1.label, '실손 지급 확인 · 120,000원')
  // c2: 수술 방문 unmatched 이지만 정액형 별도 확인 플래그
  assert.equal(r.cards.c2.status, 'unmatched')
  assert.equal(r.cards.c2.fixedBenefit, true)
  assert.equal(r.cards.c2.fixedBenefitLabel, '정액 별도 확인')
  assert.equal(r.summary.paidVisits, 1)
  assert.equal(r.summary.unmatchedVisits, 3)
})

test('지급 상세가 빈 레코드는 사고발생일·총액으로 한 건처럼 대조한다', () => {
  const r = M.buildCredit4uPayoutMatch(cards, [
    rec({ orgnAccdOccrDtm: '20250601120000', pmntAmt: '900,000원', dtlPmntList: [] })
  ])
  const v = r.visits['v-surgery']
  assert.equal(v.status, 'paid')
  assert.equal(v.match, 'exact')
  assert.equal(v.amount, 900000)
  assert.equal(v.details[0].matchedOn, 'accident')
  assert.ok(v.label.includes('사고일 기준'))
  assert.ok(v.label.includes('900,000원'))
})

test('깨진 날짜·금액: 추정하지 않는다 — 금액 확인 필요·대조 불가·날짜 없는 후보는 매칭하지 않음', () => {
  const r = M.buildCredit4uPayoutMatch(cards, [
    rec({ orgnAccdOccrDtm: '이상한날짜', dtlPmntList: [dtl({ pmntDt: '2026-11-10', pmntAmt: '금액오류' })] })
  ])
  // 2026-11-10 날짜는 구분자가 있어도 정상 파싱되지만 금액을 못 읽음
  const v = r.visits['v-exact']
  assert.equal(v.match, 'exact')
  assert.equal(v.amount, null)
  assert.ok(v.label.includes('금액 확인 필요'))
  assert.ok(!v.label.includes('NaN'))

  // 날짜가 전혀 없는 레코드는 아무것도 매칭하지 않는다(날짜 0으로 섞지 않음)
  const noDate = M.buildCredit4uPayoutMatch(cards, [rec({ orgnAccdOccrDtm: 'x', dtlPmntList: [] })])
  assert.equal(noDate.summary.paidVisits, 0)
  assert.equal(noDate.summary.unmatchedVisits, 4)

  // 진료일이 깨진 방문은 대조 불가로 표시
  const undated = M.buildCredit4uPayoutMatch([{ id: 'c9', visits: [{ key: 'vu', date: '' }] }], [])
  assert.equal(undated.visits['vu'].status, 'unmatched')
  assert.match(undated.visits['vu'].label, /진료일 확인 필요 · 대조 불가/)
})

test('요약 문구: 대조 전 미대조, 대조 후 지급 확인·근처·지급기록 없음 건수', () => {
  assert.equal(M.describeCredit4uSummary(M.buildCredit4uPayoutMatch(cards, null)), '미대조')
  const r = M.buildCredit4uPayoutMatch(cards, [
    rec({ orgnAccdOccrDtm: '20261110', dtlPmntList: [dtl({ pmntDt: '20261112', pmntAmt: '120,000' })] })
  ])
  assert.equal(M.describeCredit4uSummary(r), '지급 확인 1건 · 지급기록 없음 3건')
})

test('진료표·CSV 연동: 대조 결과가 행 payoutLabel·정렬·CSV 실손지급 열에 들어간다', async () => {
  // designManagerBoard 빌더로 같은 방문 키의 카드를 만든다
  const care = await loadTs('src/renderer/src/services/health-record/careWorkspace.ts')
  const dummy = {
    resBasicTreatList: [
      { resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resTreatType: '외래', resDiseaseName: '무릎 관절증', resDiseaseCode: 'M17.9', resDeductibleAmt: 120000 },
      { resTreatStartDate: '20261001', resHospitalName: '가상내과', resTreatType: '외래', resDiseaseName: '상병코드 없는 기록' }
    ]
  }
  const b = board.buildDesignManagerBoard(care.buildCareRecords(dummy), { today: new Date(2026, 11, 26) })
  const input = b.cards.map((c) => ({ id: c.id, visits: c.visits.map((v) => ({ key: v.key, date: v.date })) }))
  const match = M.buildCredit4uPayoutMatch(input, [
    rec({ orgnAccdOccrDtm: '20261110', dtlPmntList: [dtl({ pmntDt: '20261112', pmntAmt: '120,000' })] })
  ])
  const rows = board.buildVisitTableRows(b.cards, match)
  const paid = rows.find((r) => r.date === '20261110')
  const none = rows.find((r) => r.date === '20261001')
  assert.equal(paid.payoutStatus, 'paid')
  assert.ok(paid.payoutLabel.startsWith('실손 지급 확인 · 120,000원'))
  assert.equal(none.payoutStatus, 'unmatched')
  assert.equal(none.payoutLabel, '지급기록 없음 · 청구 확인 필요')
  const csv = board.buildVisitTableCsv(rows)
  assert.ok(csv.split('\r\n')[0].includes(',실손지급'))
  assert.ok(csv.includes('실손 지급 확인 · 120,000원'))
  // 실손지급 정렬 — 대조된 지급 결과가 앞, 미대조는 뒤
  const sorted = board.sortVisitTableRows(board.buildVisitTableRows(b.cards), 'payout', 'desc')
  assert.equal(sorted[sorted.length - 1].payoutStatus, 'not_checked')
})

// ─────────────────────────────────────────────────────────────────────────────
// 엣지 규칙(순수)
// ─────────────────────────────────────────────────────────────────────────────

test('엣지 규칙: 요청 헤더 — 시험 모드일 때만 Hyphen-Gustation: Y, 거래고유번호 헤더', () => {
  const prod = E.credit4uHeaders({ userId: 'hyphen-u', hkey: 'hyphen-h', userTrNo: 'tr-1', useTestbed: false })
  assert.equal(prod['Content-Type'], 'application/json')
  assert.equal(prod['User-Id'], 'hyphen-u')
  assert.equal(prod['Hkey'], 'hyphen-h')
  assert.equal(prod['user-tr-no'], 'tr-1')
  assert.equal('Hyphen-Gustation' in prod, false)
  const testbed = E.credit4uHeaders({ userId: 'hyphen-u', hkey: 'hyphen-h', useTestbed: true })
  assert.equal(testbed['Hyphen-Gustation'], 'Y')
  assert.equal(E.isTestbedFlag('Y'), true)
  assert.equal(E.isTestbedFlag('N'), false)
  assert.equal(E.isTestbedFlag(''), false)
  assert.equal(E.isTestbedFlag(undefined), false)
  assert.equal(E.HYPHEN_CREDIT4U_URL, 'https://api.hyphen.im/in0017000052')
})

test('엣지 규칙: 입력 검증·키 미설정 안내 — 오류 문구에 입력값을 되풀이하지 않는다', () => {
  assert.equal(E.hyphenConfigError({ userId: 'u', hkey: 'h' }), null)
  assert.match(E.hyphenConfigError({ userId: '', hkey: 'h' }), /HYPHEN_USER_ID/)
  const bad1 = E.validateCredit4uInput({ userId: '  ', userPw: 'pw' })
  assert.equal(bad1.ok, false)
  const bad2 = E.validateCredit4uInput({ userId: SECRET_ID, userPw: '   ' })
  assert.equal(bad2.ok, false)
  assert.ok(!bad2.error.includes(SECRET_ID))
  const ok = E.validateCredit4uInput({ userId: `  ${SECRET_ID} `, userPw: SECRET_PW })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.userId, SECRET_ID)
  assert.equal(ok.value.userPw, SECRET_PW)
  assert.equal(E.validateCredit4uInput({ userId: 'x'.repeat(101), userPw: 'pw' }).ok, false)
})

test('엣지 규칙: 자격증명 가리기 — 오류 문구에 아이디·비밀번호가 섞여도 *** 로 가린다', () => {
  const red = E.redactSecrets(`실패: ${SECRET_ID} / ${SECRET_PW} 확인`, [SECRET_ID, SECRET_PW])
  assert.ok(!red.includes(SECRET_ID) && !red.includes(SECRET_PW))
  assert.ok(red.includes('***'))
  assert.equal(E.redactSecrets('abc', ['a', '', null]), 'abc') // 1글자는 가리지 않음(과도한 치환 방지)
})

test('엣지 규칙: 응답 정규화 — data.list 의 허용 문자열 필드만 남기고 나머지(비밀번호류)는 버린다', () => {
  const payload = {
    common: { userTrNo: 'u1', hyphenTrNo: 'h1', errYn: 'N', errCd: '', errMsg: '' },
    data: {
      list: [
        {
          rows: 'r1',
          coNm: '가상생명',
          goodsNm: '가상 실손',
          polNo: 'P1',
          orgnAccdOccrDtm: '20261110',
          pmntAmt: '120,000',
          userPw: SECRET_PW,
          extra: { nested: true },
          dtlPmntList: [
            { rows: 'd1', pmntDt: '20261112', pmntClass: '실손', pmntResnNm: '통원', pmntJgmnRstNm: '정상', pmntAmt: '120,000', userPw: SECRET_PW }
          ]
        },
        'garbage',
        null
      ]
    }
  }
  const list = E.normalizeCredit4uList(payload)
  assert.equal(list.length, 1)
  assert.deepEqual(Object.keys(list[0]).sort(), ['coNm', 'dtlPmntList', 'goodsNm', 'orgnAccdOccrDtm', 'pmntAmt', 'polNo', 'rows'])
  assert.equal(list[0].dtlPmntList.length, 1)
  assert.deepEqual(Object.keys(list[0].dtlPmntList[0]).sort(), ['pmntAmt', 'pmntClass', 'pmntDt', 'pmntJgmnRstNm', 'pmntResnNm', 'rows'])
  assert.ok(!JSON.stringify(list).includes(SECRET_PW))
  assert.equal(E.countPayoutDetails(list), 1)
  assert.deepEqual(E.normalizeCredit4uList({ data: null }), [])
})

test('엣지 규칙: 응답 판정 — 네트워크·HTML 차단·비-JSON·HTTP 오류·errYn·성공(목록/빈 목록)', () => {
  assert.equal(E.classifyCredit4uPayout({ ok: false, status: 0, contentType: '', isJson: false, jsonError: 'NETWORK', payload: null }).code, 'HYPHEN_NETWORK')
  assert.equal(
    E.classifyCredit4uPayout({ ok: false, status: 403, contentType: 'text/html', isJson: false, jsonError: 'INVALID_JSON', payload: null }).code,
    'HYPHEN_HTML_OR_NON_JSON'
  )
  assert.equal(
    E.classifyCredit4uPayout({ ok: true, status: 200, contentType: 'text/plain', isJson: false, jsonError: 'INVALID_JSON', payload: null }).code,
    'HYPHEN_HTML_OR_NON_JSON'
  )
  const http = E.classifyCredit4uPayout({ ok: false, status: 500, contentType: 'application/json', isJson: true, jsonError: '', payload: { common: { errCd: 'E500' } } })
  assert.equal(http.kind, 'error')
  assert.equal(http.code, 'HYPHEN_HTTP_500')
  const logical = E.classifyCredit4uPayout({
    ok: true,
    status: 200,
    contentType: 'application/json',
    isJson: true,
    jsonError: '',
    payload: { common: { errYn: 'Y', errCd: 'C001', errMsg: `로그인 실패 ${SECRET_ID} ${SECRET_PW}` } }
  }, { secrets: [SECRET_ID, SECRET_PW] })
  assert.equal(logical.kind, 'error')
  assert.equal(logical.code, 'HYPHEN_ERROR')
  assert.ok(logical.message.includes('C001'))
  assert.ok(!logical.message.includes(SECRET_ID) && !logical.message.includes(SECRET_PW))
  assert.equal(logical.errCd, 'C001')

  const okCall = E.classifyCredit4uPayout({
    ok: true,
    status: 200,
    contentType: 'application/json',
    isJson: true,
    jsonError: '',
    payload: { common: { errYn: '', errCd: '', errMsg: '' }, data: { list: [{ rows: 'r', coNm: '가상생명', goodsNm: 'g', polNo: 'p', orgnAccdOccrDtm: '20261110', pmntAmt: '1,000', dtlPmntList: [dtl()] }] } }
  })
  assert.equal(okCall.kind, 'ok')
  assert.equal(okCall.entryCount, 1)
  assert.equal(okCall.detailCount, 1)
  const emptyOk = E.classifyCredit4uPayout({ ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '', payload: { common: { errYn: 'N', errCd: '', errMsg: '' }, data: null } })
  assert.equal(emptyOk.kind, 'ok')
  assert.equal(emptyOk.entryCount, 0)
  const meta = E.credit4uLogMeta({ ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '', payload: { common: {}, data: { list: [] } } }, 'CODE', 'E1')
  assert.deepEqual(Object.keys(meta).sort(), ['code', 'contentType', 'dataKeys', 'errCd', 'status', 'topKeys'])
})

// ─────────────────────────────────────────────────────────────────────────────
// 엣지 함수 실행 (가짜 fetch·가짜 supabase auth — 실제 API 안 부름)
// ─────────────────────────────────────────────────────────────────────────────

const edgeBundle = await build({
  entryPoints: [join(root, 'supabase/functions/hyphen-credit4u-payout/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-edge-deps',
      setup(b) {
        b.onResolve({ filter: /^jsr:/ }, (a) => ({ path: a.path, namespace: 'edge-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'edge-stub' }, () => ({
          loader: 'js',
          contents: 'export const createClient = () => globalThis.__edgeClient'
        }))
      }
    }
  ]
})
const edgeFile = join(dir, 'edge.mjs')
await writeFile(edgeFile, edgeBundle.outputFiles[0].text, 'utf8')

const EDGE_ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', HYPHEN_USER_ID: 'hyphen-u', HYPHEN_HKEY: 'hyphen-h' }
let edgeHandler = null
globalThis.Deno = { env: { get: (k) => EDGE_ENV[k] }, serve: (h) => { edgeHandler = h } }
let edgeAuthOn = true
globalThis.__edgeClient = { auth: { getUser: async () => ({ data: { user: edgeAuthOn ? { id: 'staff-1' } : null } }) } }
await import(pathToFileURL(edgeFile).href)

const logs = []
const realConsoleError = console.error
const realConsoleLog = console.log
console.error = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
console.log = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))

function edgeRequest(body, { auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (auth) headers.Authorization = 'Bearer dummy-staff-jwt'
  return new Request('https://edge.test/hyphen-credit4u-payout', { method: 'POST', headers, body: JSON.stringify(body) })
}

test('엣지 실행: 로그인 없으면 401, 하이픈을 부르지 않는다', async () => {
  edgeAuthOn = false
  let called = 0
  globalThis.fetch = async () => { called += 1; throw new Error('must not call') }
  const res = await edgeHandler(new Request('https://edge.test/', { method: 'POST', body: JSON.stringify({ userId: SECRET_ID, userPw: SECRET_PW }) }))
  assert.equal(res.status, 401)
  const j = await res.json()
  assert.equal(j.code, 'NEED_LOGIN')
  assert.equal(called, 0)
  edgeAuthOn = true
})

test('엣지 실행: 입력 누락은 400이고 하이픈을 부르지 않는다', async () => {
  let called = 0
  globalThis.fetch = async () => { called += 1; throw new Error('must not call') }
  const res = await edgeHandler(edgeRequest({ userId: '', userPw: '' }))
  assert.equal(res.status, 400)
  assert.equal((await res.json()).code, 'INPUT_INVALID')
  assert.equal(called, 0)
})

test('엣지 실행: 성공 — in0017000052 POST, 헤더·본문 정확, 운영에선 Hyphen-Gustation 없음, 응답에 자격증명 없음', async () => {
  delete EDGE_ENV.HYPHEN_USE_TESTBED
  const calls = []
  logs.length = 0
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(
      JSON.stringify({
        common: { userTrNo: 'u1', hyphenTrNo: 'h1', errYn: '', errCd: '', errMsg: '' },
        data: {
          list: [
            {
              rows: 'r1',
              coNm: '가상생명',
              goodsNm: '가상 실손',
              polNo: 'P1',
              orgnAccdOccrDtm: '20261110',
              pmntAmt: '120,000',
              dtlPmntList: [{ rows: 'd1', pmntDt: '20261112', pmntClass: '실손', pmntResnNm: '통원', pmntJgmnRstNm: '정상', pmntAmt: '120,000' }]
            }
          ]
        }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }
  const res = await edgeHandler(edgeRequest({ userId: SECRET_ID, userPw: SECRET_PW }))
  const body = await res.json()
  assert.equal(res.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.entryCount, 1)
  assert.equal(body.detailCount, 1)
  assert.equal(body.testbed, false)
  assert.equal(body.payouts[0].coNm, '가상생명')
  assert.equal('userId' in body, false)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.hyphen.im/in0017000052')
  assert.equal(calls[0].init.method, 'POST')
  const h = calls[0].init.headers
  assert.equal(h['Content-Type'], 'application/json')
  assert.equal(h['User-Id'], 'hyphen-u')
  assert.equal(h['Hkey'], 'hyphen-h')
  assert.match(h['user-tr-no'], /^[0-9a-f-]{36}$/i)
  assert.equal('Hyphen-Gustation' in h, false, '운영에서는 Hyphen-Gustation 을 넣지 않는다')
  assert.deepEqual(JSON.parse(calls[0].init.body), { userId: SECRET_ID, userPw: SECRET_PW })

  // 응답·로그 어디에도 고객 아이디·비밀번호가 없다
  const all = JSON.stringify(body) + '\n' + logs.join('\n')
  assert.ok(!all.includes(SECRET_ID))
  assert.ok(!all.includes(SECRET_PW))
})

test('엣지 실행: HYPHEN_USE_TESTBED=Y 일 때만 Hyphen-Gustation: Y 와 testbed 표시', async () => {
  EDGE_ENV.HYPHEN_USE_TESTBED = 'Y'
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({ common: { errYn: '', errMsg: '' }, data: { list: [] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }
  const res = await edgeHandler(edgeRequest({ userId: SECRET_ID, userPw: SECRET_PW }))
  const body = await res.json()
  assert.equal(res.status, 200)
  assert.equal(calls[0].init.headers['Hyphen-Gustation'], 'Y')
  assert.equal(body.testbed, true)
  assert.equal(body.entryCount, 0)
  delete EDGE_ENV.HYPHEN_USE_TESTBED
})

test('엣지 실행: 하이픈 errYn 오류 — 502, errMsg 에 자격증명이 섞여도 응답·로그에 남기지 않는다', async () => {
  logs.length = 0
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        common: { errYn: 'Y', errCd: 'C401', errMsg: `아이디 ${SECRET_ID} 비밀번호 ${SECRET_PW} 불일치` }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  const res = await edgeHandler(edgeRequest({ userId: SECRET_ID, userPw: SECRET_PW }))
  const body = await res.json()
  assert.equal(res.status, 502)
  assert.equal(body.ok, false)
  assert.equal(body.code, 'HYPHEN_ERROR')
  assert.ok(body.error.includes('C401'))
  assert.ok(!JSON.stringify(body).includes(SECRET_ID))
  assert.ok(!JSON.stringify(body).includes(SECRET_PW))
  assert.ok(!logs.join('\n').includes(SECRET_ID))
  assert.ok(!logs.join('\n').includes(SECRET_PW))
})

test('엣지 실행: WAF HTML 차단 응답은 HYPHEN_HTML_OR_NON_JSON 으로', async () => {
  globalThis.fetch = async () => new Response('<html><body>blocked</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
  const res = await edgeHandler(edgeRequest({ userId: SECRET_ID, userPw: SECRET_PW }))
  const body = await res.json()
  assert.equal(res.status, 502)
  assert.equal(body.code, 'HYPHEN_HTML_OR_NON_JSON')
  assert.ok(!JSON.stringify(body).includes(SECRET_ID))
})

console.error = realConsoleError
console.log = realConsoleLog

// ─────────────────────────────────────────────────────────────────────────────
// 소스 불변식 — 자격증명 비저장·비로그, 비밀번호 입력 속성, 안내 문구
// ─────────────────────────────────────────────────────────────────────────────

test('불변식: 화면·서비스는 자격증명을 저장(localStorage/sessionStorage)하거나 로그로 남기지 않는다', async () => {
  const comp = await readFile(join(root, 'src/renderer/src/components/health-record/DesignManagerBoard.tsx'), 'utf8')
  const svc = await readFile(join(root, 'src/renderer/src/services/health-record/credit4uPayoutService.ts'), 'utf8')
  const matcherSrc = await readFile(join(root, 'src/renderer/src/services/health-record/credit4uPayoutMatcher.ts'), 'utf8')
  const edge = await readFile(join(root, 'supabase/functions/hyphen-credit4u-payout/index.ts'), 'utf8')
  const rules = await readFile(join(root, 'supabase/functions/hyphen-credit4u-payout/rules.ts'), 'utf8')

  for (const src of [comp, svc]) {
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(src), '자격증명을 브라우저 저장소에 남기면 안 됨')
    assert.ok(!/console\.(log|error|warn|info)\(/.test(src), '화면·서비스에서 콘솔 로그 금지')
  }
  // 비밀번호 입력: type=password · autoComplete=off · 제출 직후 상태 비우기
  assert.match(comp, /type="password"/)
  assert.match(comp, /autoComplete="off"/)
  assert.ok(comp.includes('비밀번호는 저장되지 않고 조회 즉시 폐기됩니다'))
  assert.ok(comp.includes('CREDIT4U_ONLY_NOTICE'))
  assert.ok(matcherSrc.includes('실손형 보장 지급내역만 대조되며, 수술비·진단비·일당 등 정액형은 별도 확인이 필요합니다.'))
  assert.ok(comp.includes('setPayoutPw(EMPTY_PAYOUT_INPUT.pw)'))
  assert.ok(comp.includes("fetchCredit4uPayout"))

  // 엣지: 키는 Deno.env 로만, 하이픈 키·자격증명을 로그/저장하지 않음, DB 쓰기 없음
  assert.ok(edge.includes("Deno.env.get('HYPHEN_USER_ID')"))
  assert.ok(edge.includes("Deno.env.get('HYPHEN_HKEY')"))
  assert.ok(edge.includes("Deno.env.get('HYPHEN_USE_TESTBED')"))
  assert.ok(!/\.from\s*\(/.test(edge), 'DB 저장 없음(자격증명·지급내역 저장 금지)')
  assert.ok(edge.includes('https://api.hyphen.im/in0017000052') || rules.includes('https://api.hyphen.im/in0017000052'))
  assert.ok(edge.includes('classifyCredit4uPayout(call, { secrets: [input.userId, input.userPw] })'))
  assert.ok(rules.includes("h['Hyphen-Gustation'] = 'Y'"))
  // 로그는 안전 메타만(본문·errMsg·자격증명 직접 출력 없음)
  assert.ok(edge.includes('credit4uLogMeta(call, cls.code, cls.errCd)'))
  assert.ok(!/console\.(log|error)\([^)]*(userPw|userId|input)\b/.test(edge))
  // 새 저장 스키마 없음 안내
  assert.ok(edge.includes('새 SQL 마이그레이션 없음'))
})

test('실손 대조 안전 고지 — 지급 확정 아님 문구·1줄 대체 행동이 있고, 오류 배너에는 계정 정보를 가린다', async () => {
  // 결과 화면에 반드시 보여 줄 문구(2026-12-26 5팀 판정 2순위)
  assert.equal(M.CREDIT4U_PAYOUT_DISCLAIMER, '지급 여부는 보험사 심사 기준이며 매칭 결과는 지급 확정이 아닙니다.')
  assert.equal(M.CREDIT4U_MANUAL_FALLBACK, '보험사 앱에서 직접 지급내역을 확인하고, 확인 결과를 담당자에게 인계하세요.')
  // 오류 배너: 아이디·비밀번호가 섞여 오면 *** 로 가리고, 장문은 200자로 줄인다
  const red = M.safeCredit4uErrorMessage(`조회 실패: ${SECRET_ID} / ${SECRET_PW} 다시 확인`, [SECRET_ID, SECRET_PW])
  assert.ok(!red.includes(SECRET_ID) && !red.includes(SECRET_PW))
  assert.ok(red.includes('***'))
  assert.ok(M.safeCredit4uErrorMessage('가'.repeat(500)).length <= 201)
  assert.equal(M.safeCredit4uErrorMessage('  짧은   오류  '), '짧은 오류')

  // 화면(DesignManagerBoard): 고지·대체 행동을 렌더하고, 조회 실패 문구는 safeCredit4uErrorMessage 로 가린다
  const comp = await readFile(join(root, 'src/renderer/src/components/health-record/DesignManagerBoard.tsx'), 'utf8')
  assert.ok(comp.includes('CREDIT4U_PAYOUT_DISCLAIMER'))
  assert.ok(comp.includes('CREDIT4U_MANUAL_FALLBACK'))
  assert.ok(comp.includes('data-testid="dm-payout-disclaimer"'))
  assert.ok(comp.includes('data-testid="dm-payout-disclaimer-drawer"'))
  assert.ok(comp.includes('data-testid="dm-payout-fallback"'))
  assert.ok(comp.includes('safeCredit4uErrorMessage(res.error'), '오류 배너에 입력한 아이디·비밀번호를 그대로 노출하지 않는다')
  assert.ok(comp.includes('setPayoutError(safeCredit4uErrorMessage('))
  // 대조 실패로 오류가 난 뒤에도 콘솔 로그·저장소에 자격증명을 남기지 않는다(위 불변식과 함께)
  assert.ok(!/payoutError[^\n]*\buserPw\b/.test(comp), '비밀번호 변수를 오류 배너 문구에 끼워 넣지 않는다')
})
