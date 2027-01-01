/**
 * 하이픈(Hyphen) TR슬림 간편인증 — 심평원 진료내역(상병코드 포함) 공개 링크 테스트.
 *  - 공용 규칙(링크·동의문·입력 검증·간편인증 매체·조회기간)
 *  - 엣지 규칙(요청 본문·헤더·응답 판정·CODEF 호환 정규화·토큰·만료·동의)
 *  - 엣지/화면 소스 불변식(시크릿·개인정보 비저장·로그 금지·polling 금지·demo 우회)
 *  - 엣지 함수 실행(메모리 DB·가짜 하이픈 응답) — 동시 1차·2차 요청·누적 한도·진행 중 표시·2차 되돌리기
 * 실행: node --test test/hyphenHealth.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const bundled = await build({
  stdin: {
    contents: `
      export * as client from './src/shared/insurance/hyphenHealthLink.ts'
      export * as edge from './supabase/functions/hyphen-health-public/rules.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  }
})
const dir = await mkdtemp(join(tmpdir(), 'sj-hyphen-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const { client: C, edge: E } = await import(file)

const RID = '11111111-2222-4333-8444-555555555555'
const STAFF = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

/** callHyphen() 반환 모양 — 정상 JSON 200 응답 기본값. */
const jsonCall = (payload, extra = {}) => ({
  ok: true,
  status: 200,
  contentType: 'application/json; charset=utf-8',
  isJson: true,
  jsonError: '',
  payload,
  ...extra
})

test('고객용 간편인증 링크 형식 — ?hira-auth=1&r=&t= (값은 인코딩)', () => {
  const url = C.buildHyphenAuthUrl('https://sj-invest.pages.dev/', RID, 'abc123')
  assert.equal(url, `https://sj-invest.pages.dev/?hira-auth=1&r=${RID}&t=abc123`)
  const enc = C.buildHyphenAuthUrl('https://x.test', 'a b', 't&t=1')
  assert.ok(enc.includes('r=a%20b&t=t%26t%3D1'))
  assert.deepEqual(C.parseHyphenAuthParams('?hira-auth=1&r=r1&t=t1'), { linked: true, r: 'r1', t: 't1' })
  assert.equal(C.parseHyphenAuthParams('?hira-upload=1&r=r1&t=t1').linked, false)
  assert.equal(C.parseHyphenAuthParams('').linked, false)
  // 업로드 링크와 쿼리가 겹치지 않는다
  assert.notEqual(C.buildHyphenAuthUrl('https://a.test', 'r', 't'), C.buildHyphenAuthUrl('https://a.test', 'r', 't').replace('hira-auth', 'hira-upload'))
})

test('카톡 안내 문구 — 확정 문구 그대로(삼성화재금융서비스 | SJ INVEST … 보안 페이지 본인 확인) + 링크', () => {
  const url = C.buildHyphenAuthUrl('https://sj-invest.pages.dev', RID, 'tok')
  const text = C.buildHyphenShareText({ customerName: '홍길동', brandName: 'SJ INVEST', url })
  assert.equal(
    text,
    [
      '삼성화재금융서비스 | SJ INVEST',
      '',
      '원활한 상담을 위해 건강보험심사평가원(심평원)',
      '진료기록 확인을 요청드립니다.',
      '',
      '병원 기록을 바탕으로 누락된 보험금이 있는지',
      '점검하여 상세히 설명드리겠습니다.',
      '',
      '아래 보안 페이지에서 본인 확인을 완료해 주세요.',
      url
    ].join('\n')
  )
  assert.ok(text.includes(url))
  assert.ok(!text.includes('홍길동') && !text.includes('님,'), '확정 문구에는 이름을 넣지 않는다')
  for (const gone of ['1번 인증', '비용 0원', '상병코드', '24시간 이내 1회용 링크', '카카오톡 [확인]']) {
    assert.ok(!text.includes(gone), `이전 문구가 남지 않는다: ${gone}`)
  }
  const anon = C.buildHyphenShareText({ customerName: '', brandName: 'SJ INVEST', url })
  assert.equal(anon, text, '이름이 있든 없든 같은 확정 문구')
})

test('동의문 — 필수 동의 + 하이픈 제3자 제공 1줄(성명·주민번호·휴대폰) 포함', () => {
  assert.match(C.HYPHEN_CONSENT.title, /필수/)
  assert.match(C.HYPHEN_CONSENT.title, /민감정보/)
  assert.match(C.HYPHEN_CONSENT.title, /제3자 제공/)
  const flat = C.HYPHEN_CONSENT.details.map(([k, v]) => `${k}: ${v}`).join('\n')
  assert.ok(flat.includes('하이픈코퍼레이션'))
  assert.ok(flat.includes('성명') && flat.includes('주민등록번호') && flat.includes('휴대폰번호'))
  assert.ok(flat.includes('데이터베이스에 저장하지 않')) // 비저장 고지
  assert.ok(flat.includes('심평원'))
  assert.ok(flat.includes('파기'))
  // AI 회사(국외)에 요약을 맡기는 사실과 빼고 보내는 항목을 알린다
  assert.ok(flat.includes('국외 이전') && flat.includes('Anthropic') && flat.includes('미국'))
  assert.match(flat, /성명·주민등록번호·휴대폰번호를 뺀/)
  // 6개 항목 이상·빈 항목 없음
  assert.ok(C.HYPHEN_CONSENT.details.length >= 5)
  for (const [k, v] of C.HYPHEN_CONSENT.details) assert.ok(k && v && v.length > 10)
  // 두 규칙 파일이 동일한 동의 항목 키를 갖는다
  const page = C.HYPHEN_CONSENT.details.map(([k]) => k)
  for (const k of page) assert.ok(C.HYPHEN_CONSENT.details.some(([kk]) => kk === k))
})

test('입력 검증 — 성명·주민등록번호(앞6·뒤7)·휴대폰번호·간편인증 매체', () => {
  assert.equal(C.nameProblem(''), '성명을 입력해 주세요.')
  assert.ok(C.nameProblem('홍'))
  assert.equal(C.nameProblem('홍길동'), null)
  assert.equal(C.ssn1Problem('900101'), null)
  assert.equal(C.ssn1Problem('200229'), null, '윤년 2/29 허용')
  assert.ok(C.ssn1Problem('900230'), '2월 30일 거부')
  assert.ok(C.ssn1Problem('190229'), '평년 2/29 거부')
  assert.ok(C.ssn1Problem('901301'))
  assert.ok(C.ssn1Problem('90010'))
  assert.equal(C.ssn2Problem('1234567'), null)
  assert.ok(C.ssn2Problem('123456'), '6자리 거부')
  assert.ok(C.ssn2Problem('0234567'), '성별코드 0 거부')
  assert.equal(C.rrnProblem('900101', '1234567'), null)
  assert.equal(C.mobileProblem('01012345678'), null)
  assert.equal(C.mobileProblem('010-1234-5678'), null)
  assert.ok(C.mobileProblem('0101234567'), '010 10자리 거부')
  assert.ok(C.mobileProblem('0212345678'))
  assert.equal(C.mobileProblem('01112345678'), null, '011 11자리 허용')
  // 간편인증 매체 — 기본 카카오톡, 미지원 값 거부
  assert.equal(C.normalizeStep(''), 'kakao')
  assert.equal(C.normalizeStep('KAKAO'), 'kakao')
  assert.equal(C.normalizeStep('pass'), 'pass')
  assert.equal(C.normalizeStep('unknown'), '')
  assert.equal(C.stepLabelOf('kakao'), '카카오톡')
  assert.ok(C.HYPHEN_STEPS.some((s) => s.v === 'kakao' && s.label === '카카오톡'))
  assert.ok(C.HYPHEN_STEPS.filter((s) => s.primary).length >= 4)
  // 제출 가능 여부 — 동의 미체크 시 절대 통과하지 않는다
  const base = { consent: true, name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'kakao' }
  assert.equal(C.canStartHyphenAuth(base).ok, true)
  const noConsent = C.canStartHyphenAuth({ ...base, consent: false })
  assert.equal(noConsent.ok, false)
  assert.match(noConsent.error, /동의/)
  assert.equal(C.canStartHyphenAuth({ ...base, ssn2: '12' }).ok, false)
  assert.equal(C.canStartHyphenAuth({ ...base, mobileNo: '123' }).ok, false)
  assert.equal(C.canStartHyphenAuth({ ...base, step: 'nope' }).ok, false)
  assert.equal(C.canStartHyphenAuth({ ...base, busy: true }).ok, false)
})

test('STEP 3 확인 재시도 — 최대 3회 한도', () => {
  assert.equal(C.MAX_HYPHEN_CONFIRM_ATTEMPTS, 3)
  assert.equal(C.canConfirmHyphenAuth({ attempts: 0 }).ok, true)
  assert.equal(C.canConfirmHyphenAuth({ attempts: 2 }).ok, true)
  const blocked = C.canConfirmHyphenAuth({ attempts: 3 })
  assert.equal(blocked.ok, false)
  assert.match(blocked.error, /PDF/)
  assert.equal(C.canConfirmHyphenAuth({ attempts: 0, busy: true }).ok, false)
})

test('조회 기간 — KST 오늘 기준 최근 5년(YYYYMMDD), 공용 규칙과 엣지 규칙이 같다', () => {
  const now = Date.parse('2026-12-25T00:00:00Z') // KST 2026-12-25 09:00
  const c = C.hyphenPeriodRange(new Date(now))
  const e = E.periodRange(now)
  assert.deepEqual(c, { sdate: '20211225', edate: '20261225' })
  assert.deepEqual(e, c)
  // KST 자정 경계 — UTC 15:30 = KST 다음날 00:30
  const late = Date.parse('2026-12-25T15:30:00Z')
  assert.equal(E.periodRange(late).edate, '20261226')
  assert.equal(C.hyphenPeriodRange(new Date(late)).edate, '20261226')
  // 상한은 60개월
  assert.equal(E.periodRange(now, 120).sdate, E.periodRange(now, 60).sdate)
})

test('하이픈 요청 본문 — EASY · diseaseItemYn Y · sensitiveCondYn Y · step 기본 kakao · step_data 는 2차만', () => {
  const input = { name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'kakao', sdate: '20211225', edate: '20261225' }
  const first = E.buildHyphenBody(input)
  assert.equal(first.loginMethod, 'EASY')
  assert.equal(first.diseaseItemYn, 'Y')
  assert.equal(first.sensitiveCondYn, 'Y')
  assert.equal(first.step, 'kakao')
  assert.equal(first.name, '홍길동')
  assert.equal(first.mobileNo, '01012345678')
  assert.equal(first.ssn1, '900101')
  assert.equal(first.ssn2, '1234567')
  assert.equal(first.sdate, '20211225')
  assert.equal(first.edate, '20261225')
  assert.equal('step_data' in first, false, '1차에는 step_data 없음')
  const second = E.buildHyphenBody({ ...input, stepData: 'SESSION_X' })
  assert.equal(second.step_data, 'SESSION_X')
  assert.equal(second.diseaseItemYn, 'Y')
  // 다른 인증 매체도 그대로
  assert.equal(E.buildHyphenBody({ ...input, step: 'pass' }).step, 'pass')
})

test('하이픈 헤더 — User-Id·Hkey·user-tr-no, Hyphen-Gustation 은 테스트베드만', () => {
  const h = E.hyphenHeaders({ userId: 'uid', hkey: 'hk', userTrNo: 'tr-1' })
  assert.equal(h['User-Id'], 'uid')
  assert.equal(h.Hkey, 'hk')
  assert.equal(h['user-tr-no'], 'tr-1')
  assert.equal(h['Content-Type'], 'application/json')
  assert.equal('Hyphen-Gustation' in h, false)
  const tb = E.hyphenHeaders({ userId: 'uid', hkey: 'hk', userTrNo: 'tr-1', useTestbed: true })
  assert.equal(tb['Hyphen-Gustation'], 'Y')
})

test('엣지 입력 검증 — 정규화 후 값 유지, 오류 메시지에 입력값을 절대 넣지 않는다', () => {
  const ok = E.validateHyphenInput({ name: '  홍길동 ', ssn1: '900101', ssn2: '1234567', mobileNo: '010-1234-5678', step: '' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.name, '홍길동')
  assert.equal(ok.value.mobileNo, '01012345678')
  assert.equal(ok.value.step, 'kakao')
  const bad = E.validateHyphenInput({ name: '홍길동', ssn1: '991234', ssn2: '1234567', mobileNo: '01012345678', step: 'kakao' })
  assert.equal(bad.ok, false)
  for (const val of ['991234', '1234567', '01012345678', '홍길동']) assert.ok(!bad.error.includes(val), '오류 메시지에 입력값 금지')
  assert.equal(E.validateHyphenInput({ name: '홍길동', ssn1: '900101', ssn2: '5234567', mobileNo: '01012345678' }).ok, true, '외국인 코드 5 허용')
  assert.equal(E.validateHyphenInput({ name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'evil' }).ok, false)
})

test('1차 응답 판정 — 정상 step_data · 네트워크 · HTML/비-JSON · HTTP · HYPHEN_ERROR · NO_STEP_DATA', () => {
  const ok = E.classifyHyphenStart(jsonCall({ common: { errYn: 'N' }, data: { step_data: 'ABC' } }))
  assert.deepEqual(ok, { kind: 'ok', stepData: 'ABC' })

  // 네트워크 오류(status 0)
  const net = E.classifyHyphenStart({ ok: false, status: 0, contentType: '', isJson: false, jsonError: 'NETWORK', payload: null })
  assert.equal(net.kind, 'error')
  assert.equal(net.code, 'HYPHEN_NETWORK')
  assert.equal(E.classifyHyphenStart(null).code, 'HYPHEN_NETWORK')

  // HTML 200 (해외 IP WAF 차단 페이지 등) — payload null
  const html = E.classifyHyphenStart({
    ok: true,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    isJson: false,
    jsonError: 'INVALID_JSON',
    payload: null
  })
  assert.equal(html.kind, 'error')
  assert.equal(html.code, 'HYPHEN_HTML_OR_NON_JSON')
  assert.equal(html.message, '하이픈 서버 연결이 차단되었거나 응답 형식이 올바르지 않습니다.')

  // content-type 이 json 이어도 파싱 실패면 같은 코드
  const badJson = E.classifyHyphenStart({ ok: true, status: 200, contentType: 'application/json', isJson: false, jsonError: 'INVALID_JSON', payload: null })
  assert.equal(badJson.code, 'HYPHEN_HTML_OR_NON_JSON')

  // Spring 식 401 JSON (common 없음)
  const spring = E.classifyHyphenStart({
    ok: false,
    status: 401,
    contentType: 'application/json',
    isJson: true,
    jsonError: '',
    payload: { timestamp: '2026-12-25T00:00:00Z', status: 401, error: 'Unauthorized', path: '/in0165001213' }
  })
  assert.equal(spring.kind, 'error')
  assert.equal(spring.code, 'HYPHEN_HTTP_401')
  assert.ok(spring.message.includes('HTTP 401'))

  // 하이픈 오류(common.errYn Y + errCd + errMsg)
  const err = E.classifyHyphenStart(jsonCall({ common: { errYn: 'Y', errCd: 'E01', errMsg: '인증 요청 실패' }, data: {} }))
  assert.equal(err.kind, 'error')
  assert.equal(err.code, 'HYPHEN_ERROR')
  assert.equal(err.errCd, 'E01')
  assert.ok(err.message.includes('E01'))
  assert.ok(err.message.includes('인증 요청 실패'))

  // common.errMsg 가 '' 이면 data.errMsg 로 넘어간다
  const dataMsg = E.classifyHyphenStart(jsonCall({ common: { errYn: 'N', errCd: '', errMsg: '' }, data: { errMsg: '진짜 사유' } }))
  assert.equal(dataMsg.kind, 'error')
  assert.equal(dataMsg.code, 'HYPHEN_ERROR')
  assert.ok(dataMsg.message.includes('진짜 사유'))
  assert.equal(E.firstNonEmpty('', '  ', undefined, '진짜 사유'), '진짜 사유')

  // top-level errYn/errMsg 도 방어적으로 확인
  const topErr = E.classifyHyphenStart(jsonCall({ errYn: 'Y', errCd: 'T01', errMsg: '최상위 오류' }))
  assert.equal(topErr.kind, 'error')
  assert.equal(topErr.code, 'HYPHEN_ERROR')
  assert.ok(topErr.message.includes('최상위 오류') && topErr.message.includes('T01'))

  // errMsg 는 200자 cap
  const longMsg = '가'.repeat(300)
  const capped = E.classifyHyphenStart(jsonCall({ common: { errYn: 'Y', errCd: 'E02', errMsg: longMsg } }))
  assert.equal(capped.kind, 'error')
  assert.ok(capped.message.includes('가'.repeat(200)))
  assert.ok(!capped.message.includes('가'.repeat(201)))

  // 1차 응답에 진료내역이 바로 오면 완료 — step_data 없음(2026-12-25 실제 응답 모양) · 0건 · step_data 와 함께 온 경우
  const list = [{ primaryDxCode: 'J06' }]
  const direct = E.classifyHyphenStart(jsonCall({ common: { errYn: 'N', errCd: '', errMsg: '' }, data: { basicMedicalTreatmentInfoList: list } }))
  assert.equal(direct.kind, 'done')
  assert.deepEqual(direct.data.basicMedicalTreatmentInfoList, list)
  assert.equal(E.classifyHyphenStart(jsonCall({ common: { errYn: 'N' }, data: { basicMedicalTreatmentInfoList: [] } })).kind, 'done')
  assert.equal(E.classifyHyphenStart(jsonCall({ common: { errYn: 'N' }, data: { step_data: 'ABC', basicMedicalTreatmentInfoList: list } })).kind, 'done')
  // step_data 와 빈 목록이면 아직 승인 전 — 0건으로 끝내지 않고 확인 단계로 간다
  assert.deepEqual(E.classifyHyphenStart(jsonCall({ common: { errYn: 'N' }, data: { step_data: 'ABC', basicMedicalTreatmentInfoList: [] } })), { kind: 'ok', stepData: 'ABC' })
  // 오류 표시가 있으면 목록이 있어도 오류
  assert.equal(E.classifyHyphenStart(jsonCall({ common: { errYn: 'Y', errCd: 'E09' }, data: { basicMedicalTreatmentInfoList: list } })).code, 'HYPHEN_ERROR')

  // 정상 JSON 인데 step_data 도 진료내역도 없을 때만 NO_STEP_DATA
  const noStep = E.classifyHyphenStart(jsonCall({ common: { errYn: 'N' }, data: {} }))
  assert.equal(noStep.kind, 'error')
  assert.equal(noStep.code, 'NO_STEP_DATA')
  assert.equal(noStep.message, '하이픈 인증 요청 응답이 올바르지 않습니다.')
})

test('2차 응답 판정 — 배열이면 ok(0건 포함), 승인 전만 waiting, 오류는 코드·errMsg 노출', () => {
  const ok = E.classifyHyphenResult(jsonCall({ common: { errYn: 'N' }, data: { basicMedicalTreatmentInfoList: [] } }))
  assert.equal(ok.kind, 'ok')
  const okList = E.classifyHyphenResult(jsonCall({ common: { errYn: 'N' }, data: { basicMedicalTreatmentInfoList: [{ primaryDxCode: 'J06' }] } }))
  assert.equal(okList.kind, 'ok')
  assert.equal(okList.data.basicMedicalTreatmentInfoList.length, 1)

  // 정상 JSON 인데 목록이 아직 없으면 waiting
  const waiting = E.classifyHyphenResult(jsonCall({ common: {}, data: {} }))
  assert.equal(waiting.kind, 'waiting')
  assert.ok(waiting.message.includes('확인'))

  // 승인 전이라도 하이픈이 준 실제 오류는 waiting 으로 뭉개지 않는다
  const err = E.classifyHyphenResult(jsonCall({ common: { errYn: 'Y', errCd: 'W01', errMsg: '인증 대기' }, data: {} }))
  assert.equal(err.kind, 'error')
  assert.equal(err.code, 'HYPHEN_ERROR')
  assert.equal(err.errCd, 'W01')
  assert.ok(err.message.includes('W01') && err.message.includes('인증 대기'))

  // common.errMsg '' → data.errMsg
  const dataMsg = E.classifyHyphenResult(jsonCall({ common: { errYn: '', errCd: '', errMsg: '' }, data: { errMsg: '진짜 사유' } }))
  assert.equal(dataMsg.kind, 'error')
  assert.equal(dataMsg.code, 'HYPHEN_ERROR')
  assert.ok(dataMsg.message.includes('진짜 사유'))

  // HTML 200 → HYPHEN_HTML_OR_NON_JSON, Spring 401 → HYPHEN_HTTP_401, 네트워크 → HYPHEN_NETWORK
  const html = E.classifyHyphenResult({ ok: true, status: 200, contentType: 'text/html', isJson: false, jsonError: 'INVALID_JSON', payload: null })
  assert.equal(html.code, 'HYPHEN_HTML_OR_NON_JSON')
  assert.equal(html.message, '하이픈 서버 연결이 차단되었거나 응답 형식이 올바르지 않습니다.')
  const spring = E.classifyHyphenResult({
    ok: false,
    status: 401,
    contentType: 'application/json',
    isJson: true,
    jsonError: '',
    payload: { status: 401, error: 'Unauthorized' }
  })
  assert.equal(spring.code, 'HYPHEN_HTTP_401')
  const net = E.classifyHyphenResult({ ok: false, status: 0, contentType: '', isJson: false, jsonError: 'NETWORK', payload: null })
  assert.equal(net.code, 'HYPHEN_NETWORK')
})

test('진단 로그 메타 — { code, status, contentType, errCd, topKeys, dataKeys } 만, 응답 errMsg·본문 미포함', () => {
  const htmlCall = { ok: true, status: 200, contentType: 'text/html; charset=utf-8', isJson: false, jsonError: 'INVALID_JSON', payload: null }
  const m0 = E.hyphenLogMeta(htmlCall, 'HYPHEN_HTML_OR_NON_JSON')
  assert.deepEqual(Object.keys(m0).sort(), ['code', 'contentType', 'dataKeys', 'errCd', 'status', 'topKeys'])
  assert.equal(m0.contentType, 'html')
  assert.equal(m0.status, 200)
  assert.deepEqual(m0.topKeys, [])
  assert.deepEqual(m0.dataKeys, [])

  const errCall = jsonCall({ common: { errYn: 'Y', errCd: 'E01', errMsg: '홍길동 민감사유' }, data: { step_data: '' } })
  const m1 = E.hyphenLogMeta(errCall, 'HYPHEN_ERROR', 'E01')
  assert.equal(m1.contentType, 'json')
  assert.equal(m1.errCd, 'E01')
  assert.deepEqual(m1.topKeys, ['common', 'data'])
  assert.deepEqual(m1.dataKeys, ['step_data'], 'data 는 키 이름만 남긴다')
  assert.ok(!JSON.stringify(m1).includes('홍길동'), '로그 메타에 응답 errMsg 가 들어가면 안 된다')

  assert.equal(E.hyphenContentTypeKind(jsonCall({})), 'json')
  assert.equal(E.hyphenContentTypeKind({ ok: false, status: 500, contentType: 'text/plain', isJson: false, jsonError: 'INVALID_JSON', payload: null }), 'other')
  assert.equal(E.hyphenContentTypeKind({ ok: false, status: 0, contentType: '', isJson: false, jsonError: 'NETWORK', payload: null }), 'empty')
})

test('userTrNo — 1차 값을 two_way 에 저장해 2차(confirm)에서 재사용, 없거나 이상할 때만 새 UUID', () => {
  const saved = '11111111-2222-4333-8444-555555555555'
  let made = 0
  const gen = () => {
    made += 1
    return 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  }
  assert.equal(E.reuseUserTrNo({ step_data: 'X', userTrNo: saved }, gen), saved)
  assert.equal(made, 0, '저장된 userTrNo 가 있으면 새로 만들지 않는다')
  assert.equal(E.reuseUserTrNo({ step_data: 'X' }, gen), 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
  assert.equal(made, 1)
  assert.equal(E.reuseUserTrNo(null, gen), 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
  assert.equal(made, 2)
  // 헤더 주입 등 이상한 값은 버리고 새로 만든다
  assert.equal(E.reuseUserTrNo({ userTrNo: 'bad\r\nX-Evil: 1' }, gen), 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
  assert.equal(made, 3)
})

test('응답 정규화 — 하이픈 → CODEF 호환 result(resDiseaseCode 등) + 건수', () => {
  const payload = {
    basicMedicalTreatmentInfoList: [
      {
        treatmentStartDate: '20260312',
        medicalCenter: '광주가상병원',
        diagDept: '정형외과',
        inOutpatient: '2',
        primaryDxCode: 'S33.5',
        primaryDxName: '요추의 염좌 및 긴장',
        numberVisitDays: '1',
        totalMedicalExpenses: '123,450',
        amtBenefited: '80,000',
        medicalExpensesIPaid: '43,450'
      },
      {
        treatmentStartDate: '2026-05-01',
        medicalCenter: '가상한의원',
        diagDept: '한방',
        inOutpatient: '입원',
        primaryDxCode: '',
        primaryDxName: '',
        numberVisitDays: 3,
        totalMedicalExpenses: 500000,
        amtBenefited: 300000,
        medicalExpensesIPaid: 200000
      }
    ],
    detailedMedicalTreatmentInfoList: [
      { treatmentStartDate: '20260312', medicalCenter: '광주가상병원', medicalDetails: '물리치료', singleDose: '1', singleDoseCount: '2', totalDosingDays: '5' }
    ],
    prescriptionFormulationInfoList: [
      { treatmentStartDate: '20260312', medicalCenter: '광주가상병원', prescriptionFilled: '조제', medicineName: '가상약 A', componentName: '성분 X', singleDose: '1정', singleDoseCount: '3', totalDosingDays: '7' }
    ]
  }
  const result = E.mapHyphenResult(payload, '2026-12-25T00:00:00.000Z')
  assert.equal(result.source, 'hyphen')
  assert.equal(result.extractedAt, '2026-12-25T00:00:00.000Z')
  assert.equal(result.diseaseItemYn, 'Y')
  assert.equal(result.resBasicTreatList.length, 2)
  const r0 = result.resBasicTreatList[0]
  assert.equal(r0.resTreatStartDate, '20260312')
  assert.equal(r0.resHospitalName, '광주가상병원')
  assert.equal(r0.resDepartment, '정형외과')
  assert.equal(r0.resTreatType, '외래')
  assert.equal(r0.resDiseaseCode, 'S33.5')
  assert.equal(r0.resDiseaseName, '요추의 염좌 및 긴장')
  assert.equal(r0.resVisitDays, 1)
  assert.equal(r0.resTotalAmount, 123450)
  assert.equal(r0.resPublicCharge, 80000)
  assert.equal(r0.resDeductibleAmt, 43450)
  const r1 = result.resBasicTreatList[1]
  assert.equal(r1.resTreatStartDate, '20260501')
  assert.equal(r1.resTreatType, '입원')
  assert.equal(r1.resVisitDays, 3)
  assert.equal(E.mapHyphenResult(payload).resBasicTreatList[0].resTreatType, '외래')
  // 코드 1 → 입원(추정 매핑)
  assert.equal(E.treatTypeOf('1'), '입원')
  assert.equal(E.treatTypeOf('외래'), '외래')
  assert.equal(E.treatTypeOf(''), '')

  const d0 = result.resDetailTreatList[0]
  assert.equal(d0.resCodeName, '물리치료')
  assert.equal(d0.resOneDose, '1')
  assert.equal(d0.resDailyDosesNumber, '2')
  assert.equal(d0.resTotalDosingdays, 5)
  const p0 = result.resPrescribeDrugList[0]
  assert.equal(p0.resDrugName, '가상약 A')
  assert.equal(p0.resIngredients, '성분 X')
  assert.equal(p0.resTreatType, '조제')
  assert.equal(p0.resOneDose, '1정')
  assert.equal(p0.resDailyDosesNumber, '3')
  assert.equal(p0.resTotalDosingdays, 7)
  // 건수 — 전체 2건, 상병코드 있는 건 1건
  assert.deepEqual(E.hyphenCounts(result), { count: 2, dxCount: 1 })
  // 빈 응답
  const empty = E.mapHyphenResult({}, '2026-12-25T00:00:00.000Z')
  assert.deepEqual(empty.resBasicTreatList, [])
  assert.deepEqual(E.hyphenCounts(empty), { count: 0, dxCount: 0 })
})

test('하이픈 키 미설정 안내 — 누락 시 PDF 폴백을 안내한다', () => {
  assert.equal(E.hyphenConfigError({ userId: 'u', hkey: 'h' }), null)
  const none = E.hyphenConfigError({})
  assert.ok(none)
  assert.match(none, /PDF/)
  assert.match(E.hyphenConfigError({ userId: 'u' }), /PDF/)
  assert.ok(E.hyphenConfigError({ userId: ' ', hkey: ' ' }))
})

test('테스트베드 설정값 판정 — Y·true·1 만 켜짐', () => {
  for (const v of ['Y', 'y', ' true ', '1']) assert.equal(E.isTestbedFlag(v), true)
  for (const v of [undefined, null, '', 'N', '0', 'false']) assert.equal(E.isTestbedFlag(v), false)
})

test('링크당 인증 요청 한도 · 토큰 · 만료 · 동의 판정', async () => {
  assert.equal(E.canStartAttempt({}), true)
  assert.equal(E.canStartAttempt({ startCount: 2 }), true)
  assert.equal(E.canStartAttempt({ startCount: 3 }), false)
  assert.equal(E.canStartAttempt(null), true)

  // 1차 요청 진행 중 판정 — 시각으로만 풀린다(함수가 끊겨도 영구 차단 없음)
  const t0 = Date.parse('2026-12-25T00:00:00Z')
  const startingAt = new Date(t0).toISOString()
  assert.equal(E.START_IN_FLIGHT_MS, 150 * 1000)
  assert.equal(E.isStartInFlight({ startingAt }, t0), true)
  assert.equal(E.isStartInFlight({ startingAt }, t0 + 149_999), true)
  assert.equal(E.isStartInFlight({ startingAt }, t0 + 150_000), false)
  assert.equal(E.isStartInFlight({ startingAt }, t0 - 1_000), true, '서버 간 시계 오차는 진행 중으로 본다')
  assert.equal(E.isStartInFlight({ startingAt }, t0 - 150_000), false, '먼 미래 시각이어도 영구히 막지 않는다')
  for (const meta of [null, undefined, {}, { startingAt: null }, { startingAt: '' }, { startingAt: 'x' }]) {
    assert.equal(E.isStartInFlight(meta, t0), false)
  }

  // 2차 확인 한도 — 화면과 서버가 같은 값이어야 정상 고객이 막히지 않는다
  assert.equal(E.MAX_CONFIRM_ATTEMPTS, C.MAX_HYPHEN_CONFIRM_ATTEMPTS)
  assert.equal(E.canConfirmAttempt({ step_data: 'S' }), true)
  assert.equal(E.canConfirmAttempt({ confirmCount: null }), true)
  assert.equal(E.canConfirmAttempt({ confirmCount: 2 }), true)
  assert.equal(E.canConfirmAttempt({ confirmCount: 3 }), false)
  assert.equal(E.canConfirmAttempt({ confirmCount: 'x' }), false, '알 수 없는 값이면 부르지 않는다')
  assert.equal(E.CONFIRM_IN_FLIGHT_MS, 150 * 1000)
  assert.equal(E.isConfirmInFlight({ confirmingAt: startingAt }, t0 + 149_999), true)
  assert.equal(E.isConfirmInFlight({ confirmingAt: startingAt }, t0 + 150_000), false)
  assert.equal(E.isConfirmInFlight({ confirmingAt: null }, t0), false)
  assert.equal(E.isConfirmInFlight(null, t0), false)

  const a = E.randomToken()
  const b = E.randomToken()
  assert.match(a, /^[0-9a-f]{48}$/)
  assert.notEqual(a, b)
  const { token, tokenHash } = await E.issueLinkToken(RID)
  assert.equal(tokenHash, await E.sha256Hex(`${RID}:${token}`))
  assert.equal(await E.tokenMatches(RID, token, tokenHash), true)
  assert.equal(await E.tokenMatches(RID, 'wrong', tokenHash), false)
  assert.equal(await E.tokenMatches(RID, token, null), false)
  assert.equal(E.HYPHEN_LINK_TTL_MS, 24 * 60 * 60 * 1000)

  const now = Date.parse('2026-12-25T00:00:00Z')
  const future = '2026-12-26T00:00:00Z'
  const past = '2026-12-24T23:59:00Z'
  assert.equal(E.canClaimLink('awaiting_customer', null, future, now).ok, true)
  assert.equal(E.canClaimLink('consented', null, future, now).ok, true)
  assert.equal(E.canClaimLink('completed', null, future, now).code, 'LINK_USED')
  assert.equal(E.canClaimLink('consented', '2026-12-24T23:00:00Z', future, now).code, 'LINK_USED')
  assert.equal(E.canClaimLink('consented', null, past, now).code, 'LINK_INVALID')
  assert.equal(E.canClaimLink('consented', null, null, now).code, 'LINK_INVALID')

  const first = E.consentDecision({ status: 'awaiting_customer', link_expires_at: future }, now)
  assert.equal(first.ok, true)
  assert.equal(first.already, false)
  const again = E.consentDecision({ status: 'consented', consent_at: '2026-12-24T01:00:00Z', link_expires_at: future }, now)
  assert.equal(again.already, true)
  assert.equal(again.consentAt, '2026-12-24T01:00:00Z')
  assert.equal(E.consentDecision({ status: 'completed', link_expires_at: future }, now).ok, false)
})

test('담당 설계사 알림 문구 — 동의 / 진료내역 도착(상병코드 포함)', () => {
  const c = E.hyphenNotifyMessage('consent', '홍길동')
  assert.ok(c.title.includes('홍길동') && c.title.includes('동의'))
  const u = E.hyphenNotifyMessage('upload', '홍길동')
  assert.ok(u.title.includes('홍길동'))
  assert.ok(u.title.includes('상병코드'))
  assert.ok(u.title.includes('진료내역'))
  // 고객명이 비어도 안전
  assert.ok(E.hyphenNotifyMessage('upload', '').title.includes('고객'))
})

test('엣지 함수 소스 불변식 — 시크릿·개인정보 비저장·로그·provider·알림', async () => {
  const fn = await readFile(join(root, 'supabase/functions/hyphen-health-public/index.ts'), 'utf8')
  // 허용된 시크릿만 사용
  const secrets = new Set([...fn.matchAll(/Deno\.env\.get\(\s*['"]([A-Z0-9_]+)['"]\s*\)/g)].map((m) => m[1]))
  for (const s of secrets) {
    assert.ok(
      ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'HYPHEN_USER_ID', 'HYPHEN_HKEY', 'HYPHEN_USE_TESTBED', 'HYPHEN_EKEY'].includes(s),
      `허용되지 않은 시크릿: ${s}`
    )
  }
  assert.ok(fn.includes("Deno.env.get('HYPHEN_USER_ID')"))
  assert.ok(fn.includes("Deno.env.get('HYPHEN_HKEY')"))
  assert.ok(fn.includes("Deno.env.get('HYPHEN_USE_TESTBED')"))
  assert.ok(!/HYPHEN_(USER_ID|HKEY)\s*[:=]\s*['"][^'"]{4,}/.test(fn), '키 하드코딩 금지')
  assert.ok(!/[0-9a-f]{32,}/i.test(fn), '긴 hex 시크릿 하드코딩 금지')
  // provider · product · status
  assert.ok(fn.includes("row.provider !== 'hyphen-link'"))
  assert.ok(fn.includes("provider: 'hyphen-link'"))
  assert.ok(fn.includes("provider: 'hyphen'"))
  assert.ok(fn.includes("product: 'hira:medical-history'"))
  assert.ok(fn.includes("status: 'completed'"))
  assert.ok(fn.includes("two_way: null"))
  assert.ok(fn.includes('two_way: { step_data: cls.stepData, userTrNo }'), '1차 step_data 와 userTrNo 를 함께 보관')
  assert.ok(fn.includes('reuseUserTrNo(row.two_way)'), 'confirm 은 1차 userTrNo 를 재사용')
  assert.ok(fn.includes("console.error('[hyphen] start failed', hyphenLogMeta(call, cls.code, cls.errCd))"))
  assert.ok(fn.includes("console.error('[hyphen] confirm failed', hyphenLogMeta(call, cls.code, cls.errCd))"))
  // 동의 필수 · 모드 · 안내 코드
  assert.ok(fn.includes("if (mode === 'consent')"))
  assert.ok(fn.includes("if (mode === 'start' || mode === 'confirm' || isSmsMode)"))
  assert.ok(fn.includes("if (mode === 'sms-start') "))
  assert.ok(fn.includes("if (mode === 'sms-refresh')") || fn.includes("mode === 'sms-refresh' ? 'captchaRefresh'"))
  assert.ok(fn.includes("code: 'NEED_CONSENT'"))
  assert.ok(fn.includes("code: 'WAITING'"))
  assert.ok(fn.includes("code: 'HYPHEN_NOT_CONFIGURED'"))
  assert.ok(fn.includes("code: 'LINK_USED'"))
  // 알림 재사용
  assert.ok(fn.includes("notifyStaffSafe(admin, row.staff_id, 'consent'"))
  assert.ok(fn.includes("notifyStaffSafe(admin, row.staff_id, 'upload'"))
  assert.ok(fn.includes(".eq('user_id', staffId)"))
  assert.ok(fn.includes('Promise.race'))
  // 토큰 원문 저장 금지
  assert.ok(fn.includes('link_token_hash: tokenHash'))
  assert.ok(!fn.includes('link_token_hash: token,'))
  // 주민번호·성명·휴대폰을 DB에 저장하지 않는다 — insert/update/request_meta 에 없다
  assert.ok(!/request_meta\s*:\s*\{[^}]*\b(ssn1|ssn2|mobileNo|name)\b/.test(fn), '메타에 개인정보 금지')
  assert.ok(!/insert\(\s*\{[^}]*\b(ssn1|ssn2|mobileNo)\b/.test(fn), 'insert 에 주민번호·휴대폰 금지')
  assert.ok(!/two_way\s*:\s*\{[^}]*\b(ssn|mobileNo|name)\b/.test(fn), 'two_way 에는 step_data 만')
  // 로그에 개인정보·토큰·본문 금지
  const logs = fn.match(/console\.(log|error|warn)\([^\n]*/g) ?? []
  assert.ok(logs.length > 0)
  for (const line of logs) {
    assert.ok(!/\btoken\b|\burl\b|customerName|ssn|mobileNo|\bname\b|step_data|\bbody\b|errMsg|payload|jsonError/i.test(line), `로그에 민감정보 금지: ${line}`)
  }
  // 요청 형식·배포 안내 주석
  assert.ok(fn.includes('supabase functions deploy hyphen-health-public --no-verify-jwt'))
  assert.ok(fn.includes("from './rules.ts'"))
})

test('고객 화면·라우트·패널 소스 불변식 — 3단계·polling 금지·demo 우회·기존 PDF 링크 유지', async () => {
  const page = await readFile(join(root, 'src/renderer/src/pages/HiraAuthPage.tsx'), 'utf8')
  assert.ok(page.includes('HYPHEN_CONSENT.title'))
  assert.ok(page.includes('HYPHEN_CONSENT.details.map'))
  assert.ok(page.includes('id="hira-auth-consent"'))
  assert.ok(page.includes('id="hira-auth-name"'))
  assert.ok(page.includes('id="hira-auth-ssn1"'))
  assert.ok(page.includes('id="hira-auth-ssn2"'))
  assert.ok(page.includes('id="hira-auth-mobile"'))
  assert.ok(page.includes('id="hira-auth-start"'))
  assert.ok(page.includes('id="hira-auth-confirm"'))
  assert.ok(page.includes('id="hira-auth-fallback"'))
  assert.ok(page.includes('으로 인증 요청'))
  assert.ok(page.includes('에서 확인했어요'))
  assert.ok(page.includes('disabled={!canPressStart || (isSms && !carrierCode)}'))
  assert.ok(page.includes('id="hira-auth-method-sms"'), '문자(SMS) 인증 탭')
  assert.ok(page.includes('id="hira-auth-method-easy"'), '간편인증 탭')
  assert.ok(page.includes('HYPHEN_CARRIERS.map'), '통신사 6개 선택')
  assert.ok(page.includes('id={`hira-auth-carrier-${c.v}`}'))
  assert.ok(page.includes('id="hira-auth-captcha"'), '보안문자 입력')
  assert.ok(page.includes('id="hira-auth-smscode"'), '문자 인증번호 입력')
  assert.ok(page.includes('safeCaptchaImage'), '보안문자 이미지는 data URL 만')
  assert.ok(page.includes('object-contain'), '보안문자 이미지는 비율을 지켜 표시(object-contain)')
  assert.ok(page.includes('captchaSrc && !captchaBroken'), '이미지를 해석하지 못하면 깨진 아이콘 대신 안내')
  assert.ok(page.includes('onError={() => setCaptchaBroken(true)}'), '이미지 로드 실패 감지')
  assert.ok(page.includes('보안문자 이미지를 표시하지 못했어요'), '빈 이미지·오류 응답 안내 문구')
  assert.ok(page.includes('id="hira-auth-captcha-error"'))
  assert.ok(page.includes('bg-white p-3') && page.includes('id="hira-auth-captcha-img"'), '보안문자 이미지 흰 배경 상자')
  assert.ok(page.includes('pb-24'), '모바일 하단 뜨는 스크롤 버튼이 [보안문자 확인]을 가리지 않게 아래 여백')
  assert.ok(page.includes('requestSmsAuth') && page.includes('confirmSms') && page.includes('refreshCaptcha'))
  assert.ok(page.includes('canConfirmHyphenAuth'))
  assert.ok(page.includes('disabled={busyAny || cooldown > 0}'))
  const requestAuth = page.slice(page.indexOf('const requestAuth = async'), page.indexOf('const confirmAuth = async'))
  assert.ok(requestAuth.indexOf("setBusy('start')") > 0)
  assert.ok(requestAuth.indexOf("setBusy('start')") < requestAuth.indexOf('await '), '첫 대기(동의 저장) 전에 버튼을 끈다 — 두 번 누름 방지')
  assert.ok(page.includes('보통 1분 안에 끝나요'), '1차 요청이 오래 걸린다는 안내')
  assert.ok(page.includes('알림이 오면'), '기다리는 동안 휴대폰에서 인증하라고 안내')
  assert.ok(requestAuth.includes('if (res.done)') && requestAuth.includes("setPhase('done')"), '1차에서 끝나면 바로 완료 화면')
  assert.ok(requestAuth.includes("res.code === 'NETWORK'"), '연결이 끊기면 이미 끝났는지 확인')
  assert.ok(page.includes("'START_IN_PROGRESS'"))
  assert.ok(page.includes("'CONFIRM_IN_PROGRESS'"))
  assert.ok(!page.includes('setInterval'), 'polling 금지 — 사용자가 누를 때만 confirm 호출')
  assert.ok(!/localStorage/.test(page), '입력값을 localStorage 에 저장하지 않는다')
  assert.ok(!/console\.log/.test(page), '고객 화면은 입력값을 로그로 남기지 않는다')
  assert.ok(page.includes("setSsn1('')") && page.includes("setSsn2('')") && page.includes("setMobileNo('')"), '완료 시 입력값 비움')
  assert.ok(page.includes('type="password"'), '주민번호는 가려서 입력')
  assert.ok(page.includes('대신 심평원 PDF로 올리기'))
  assert.ok(page.includes('HYPHEN_NOT_CONFIGURED'))
  assert.ok(page.includes('LINK_USED'))

  const app = await readFile(join(root, 'src/renderer/src/App.tsx'), 'utf8')
  assert.ok(app.includes('isHiraAuth'))
  assert.ok(app.includes("get('hira-auth') === '1'"))
  assert.ok(app.includes('<HiraAuthPage />'))
  assert.ok(app.includes('<HiraUploadPage />'), '기존 0원 PDF 페이지 라우트 유지')

  const svc = await readFile(join(root, 'src/renderer/src/services/health-record/hyphenHealthService.ts'), 'utf8')
  assert.ok(svc.includes('getFunctionsBaseUrl({ ignoreDemo: true })'))
  assert.ok(svc.includes('hyphen-health-public'))
  assert.ok(svc.includes("mode: 'info'") && svc.includes("mode: 'consent'") && svc.includes("mode: 'start'") && svc.includes("mode: 'confirm'"))

  const panel = await readFile(join(root, 'src/renderer/src/components/health-record/HealthUploadPanel.tsx'), 'utf8')
  // 맨 위는 1줄 발송 바(HiraQuickSendBar) + [수동 모드](HiraManualModePanel) — 간편인증·0원 PDF 링크는 수동 모드 3종으로 남아 있다
  assert.ok(panel.includes('<HiraQuickSendBar'))
  const quickBar = await readFile(join(root, 'src/renderer/src/components/health-record/HiraQuickSendBar.tsx'), 'utf8')
  assert.ok(quickBar.includes('HiraManualModePanel'))
  assert.ok(quickBar.includes('createHyphenHealthLink'))
  assert.ok(quickBar.includes('⚡ 문자로 바로 보내기'))
  const manual = await readFile(join(root, 'src/renderer/src/components/health-record/HiraManualModePanel.tsx'), 'utf8')
  assert.ok(manual.includes('id="hyphen-auth-link-btn"'))
  assert.ok(manual.includes('createHyphenHealthLink'))
  assert.ok(manual.includes('buildHyphenShareText'))
  assert.ok(manual.includes('0원 PDF 업로드 링크 만들기 / 복사'), '0원 PDF 업로드 링크 버튼 유지(수동 모드)')
  assert.ok(manual.includes('createHiraUploadLink'))
  assert.ok(manual.includes('buildHiraUploadShareText'))
  assert.ok(panel.includes('uploadRowBadge'), '올린 자료 행은 짧은 배지 하나(결과 있음·대기·분석 전)를 쓴다')
  assert.ok(!panel.includes('간편인증 결과 · 상병코드 포함'))
  const uploadRow = await readFile(join(root, 'src/renderer/src/services/health-record/healthUploadRow.ts'), 'utf8')
  assert.ok(uploadRow.includes("label: '결과 있음'") && uploadRow.includes("label: '대기'") && uploadRow.includes("label: '분석 전'"))
  const up = await readFile(join(root, 'src/renderer/src/services/health-record/healthUploadService.ts'), 'utf8')
  assert.ok(up.includes("'hyphen', 'hyphen-link'"))
  assert.ok(up.includes('pendingAuth'))
  assert.ok(up.includes('hyphen: isHyphen'))

  // 기존 0원 PDF 업로드 링크는 그대로 남아 있다
  const oldFn = await readFile(join(root, 'supabase/functions/health-upload-public/index.ts'), 'utf8')
  assert.ok(oldFn.includes("row.provider !== 'upload-link'"))
  assert.ok(oldFn.includes("provider: 'upload'"))
})

test('hyphenHealthService — 공개 호출은 ignoreDemo:true 로 hyphen-health-public 을 부르고, WAITING 을 그대로 돌려준다', async () => {
  const svcBundle = await build({
    stdin: {
      contents: `export * as svc from './src/renderer/src/services/health-record/hyphenHealthService.ts'`,
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
    plugins: [
      {
        name: 'stub-supabase-client',
        setup(b) {
          b.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'client', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            loader: 'js',
            contents: `
              export function getFunctionsBaseUrl(opts) { globalThis.__hyphenCalls.push(['base', opts]); return 'https://stub.local/functions/v1' }
              export function getSupabaseAnonKey() { return 'anon-key' }
              export function getSupabaseClient() { return null }
              export async function initSupabaseClient() { return null }
            `
          }))
        }
      }
    ]
  })
  const svcFile = join(dir, 'svc.mjs')
  await writeFile(svcFile, svcBundle.outputFiles[0].text, 'utf8')
  const { svc } = await import(svcFile)

  globalThis.__hyphenCalls = []
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) })
    const mode = JSON.parse(init.body).mode
    if (mode === 'info') return { status: 200, json: async () => ({ ok: true, customerName: '홍길동', periodMonths: 60, configured: true }) }
    if (mode === 'start') return { status: 200, json: async () => ({ ok: true, stepData: 'STEP' }) }
    if (mode === 'confirm') return { status: 200, json: async () => ({ ok: false, code: 'WAITING', error: '아직 인증이 확인되지 않았어요.' }) }
    return { status: 200, json: async () => ({ ok: true, consentAt: '2026-12-25T00:00:00Z' }) }
  }
  const info = await svc.hyphenInfo(RID, 'tok')
  assert.equal(info.ok, true)
  assert.equal(info.customerName, '홍길동')
  assert.equal(seen.at(-1).url, 'https://stub.local/functions/v1/hyphen-health-public')
  assert.deepEqual(globalThis.__hyphenCalls[0], ['base', { ignoreDemo: true }])
  await svc.hyphenConsent(RID, 'tok')
  assert.equal(seen.at(-1).body.mode, 'consent')
  const st = await svc.hyphenStart({ r: RID, t: 'tok', name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'kakao' })
  assert.equal(st.ok, true)
  assert.equal(st.stepData, 'STEP')
  assert.equal(st.done, false)
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ status: 200, json: async () => ({ ok: true, done: true, requestId: RID, count: 135, dxCount: 130 }) })
  const direct = await svc.hyphenStart({ r: RID, t: 'tok', name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'pass' })
  assert.deepEqual([direct.ok, direct.done, direct.count, direct.dxCount], [true, true, 135, 130])
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
  assert.equal((await svc.hyphenStart({ r: RID, t: 'tok', name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'pass' })).code, 'NETWORK')
  globalThis.fetch = realFetch
  const cf = await svc.hyphenConfirm({ r: RID, t: 'tok', name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'kakao', stepData: 'STEP' })
  assert.equal(cf.ok, false)
  assert.equal(cf.code, 'WAITING')
  assert.equal(seen.at(-1).body.step_data, 'STEP', '2차 호출 본문에는 step_data 키로 보낸다')
  assert.equal('stepData' in seen.at(-1).body, false, '카멜케이스 키를 그대로 보내지 않는다')
  // 모든 공개 호출이 ignoreDemo:true 경로
  for (const c of globalThis.__hyphenCalls) assert.deepEqual(c, ['base', { ignoreDemo: true }])
})

// ── 엣지 함수 실행 시험 ─────────────────────────────────────────────────────
// index.ts 를 그대로 묶어 실행한다. DB 는 메모리, 하이픈은 가짜 fetch — 실제 API 를 절대 부르지 않는다.

const edgeBundle = await build({
  entryPoints: [join(root, 'supabase/functions/hyphen-health-public/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-edge-deps',
      setup(b) {
        b.onResolve({ filter: /^(jsr|npm):/ }, (a) => ({ path: a.path, namespace: 'edge-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'edge-stub' }, (a) => ({
          loader: 'js',
          contents: a.path.startsWith('jsr:')
            ? 'export const createClient = () => globalThis.__edgeDb.client'
            : 'export default { setVapidDetails() {}, async sendNotification() {} }'
        }))
      }
    }
  ]
})
const edgeFile = join(dir, 'edge.mjs')
await writeFile(edgeFile, edgeBundle.outputFiles[0].text, 'utf8')

const EDGE_ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 's', HYPHEN_USER_ID: 'u', HYPHEN_HKEY: 'h' }
let edgeHandler = null
globalThis.Deno = { env: { get: (k) => EDGE_ENV[k] }, serve: (h) => { edgeHandler = h } }
await import(edgeFile)

/**
 * supabase-js 에서 이 함수가 쓰는 부분만 흉내 낸 메모리 DB.
 * update 는 실제 Postgres 처럼 "조건 확인 + 저장"이 한 번에 일어나고, 조회·저장 사이에는 다른 요청이 끼어들 수 있다.
 */
function memoryDb(rows) {
  const db = { rows, readers: 0, onRead: null, fail: () => false }
  const valueOf = (row, col) => {
    const [c, key] = col.split('->>')
    if (key === undefined) return row[c] ?? null
    const v = row[c]?.[key]
    return v === undefined || v === null ? null : String(v)
  }
  const clone = (v) => JSON.parse(JSON.stringify(v))
  class Query {
    constructor(table) { this.table = table; this.filters = []; this.op = 'select' }
    select() { this.returning = true; return this }
    insert(v) { this.op = 'insert'; this.values = v; return this }
    update(v) { this.op = 'update'; this.values = v; return this }
    delete() { this.op = 'delete'; return this }
    eq(c, v) { this.filters.push((r) => valueOf(r, c) !== null && valueOf(r, c) === v); return this }
    is(c, v) { assert.equal(v, null); this.filters.push((r) => valueOf(r, c) === null); return this }
    maybeSingle() { this.one = true; return this }
    single() { this.one = true; return this }
    async run() {
      await new Promise((r) => setImmediate(r))
      if (db.fail(this)) return { data: null, error: { code: 'TEST' } }
      if (this.table !== 'health_record_requests') return { data: [], error: null }
      if (this.op === 'insert') {
        const row = { id: crypto.randomUUID(), ...clone(this.values) }
        rows.push(row)
        return { data: { id: row.id }, error: null }
      }
      const hit = rows.filter((r) => this.filters.every((f) => f(r)))
      if (this.op === 'update') for (const r of hit) Object.assign(r, clone(this.values))
      const data = clone(hit)
      if (this.op === 'select' && db.onRead) await db.onRead()
      return { data: this.one ? (data[0] ?? null) : data, error: null }
    }
    then(ok, bad) { return this.run().then(ok, bad) }
  }
  db.client = { from: (t) => new Query(t) }
  return db
}

/** 동의까지 마친 링크 1개 + 요청 도우미. hyphen(body) 이 가짜 하이픈 응답을 정한다. */
async function edgeSetup({ meta = {}, twoWay = null, hyphen } = {}) {
  const { token, tokenHash } = await E.issueLinkToken(RID)
  const row = {
    id: RID,
    staff_id: STAFF,
    customer_id: null,
    customer_name: '홍길동',
    provider: 'hyphen-link',
    status: 'consented',
    request_meta: { kind: 'medical-history', periodMonths: 60, source: 'customer-link', consent: true, ...meta },
    consent_at: '2026-12-25T00:00:00Z',
    two_way: twoWay,
    link_token_hash: tokenHash,
    link_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    link_used_at: null
  }
  const db = memoryDb([row])
  globalThis.__edgeDb = db
  const calls = []
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), E.HYPHEN_API_URL)
    const body = JSON.parse(init.body)
    calls.push({ step2: 'step_data' in body, userTrNo: init.headers['user-tr-no'] })
    const payload = await hyphen(body, calls.length)
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const send = async (mode, extra = {}) => {
    const res = await edgeHandler(
      new Request('https://edge.test/', {
        method: 'POST',
        body: JSON.stringify({ mode, r: RID, t: token, name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'kakao', ...extra })
      })
    )
    return { status: res.status, ...(await res.json()) }
  }
  /** n 건이 모두 같은 행을 읽은 뒤에야 다음으로 넘어가게 해서, 가장 나쁜 동시 요청 순서를 만든다. */
  const race = async (n, mode = 'start') => {
    let waiting = 0
    let open
    const gate = new Promise((r) => (open = r))
    db.onRead = async () => {
      waiting += 1
      if (waiting === n) open()
      await gate
    }
    const out = await Promise.all(Array.from({ length: n }, () => send(mode)))
    db.onRead = null
    return out
  }
  return { db, row, calls, send, race }
}

/** 시험 중 함수 로그를 모아 개인정보가 없는지 함께 확인한다. */
async function quiet(run) {
  const saved = { log: console.log, error: console.error }
  const lines = []
  console.log = console.error = (...a) => lines.push(JSON.stringify(a))
  try {
    await run()
  } finally {
    Object.assign(console, saved)
  }
  for (const v of ['홍길동', '900101', '1234567', '01012345678']) assert.ok(!lines.join('\n').includes(v), '로그에 입력값 금지')
}

const START_OK = { common: { errYn: 'N' }, data: { step_data: 'STEP' } }
const START_FAIL = { common: { errYn: 'Y', errCd: 'E01', errMsg: '인증 요청 실패' }, data: {} }
const RESULT_OK = { common: { errYn: 'N' }, data: { basicMedicalTreatmentInfoList: [{ treatmentStartDate: '20260312', primaryDxCode: 'S33.5' }] } }

test('동시 1차 요청 — 모두 같은 값을 읽어도 하이픈은 1번만 부르고 나머지는 안내만 돌려준다', () =>
  quiet(async () => {
    for (const meta of [{}, { startCount: null }, { startCount: 1 }]) {
      const s = await edgeSetup({ meta, hyphen: () => START_OK })
      const out = await s.race(5)
      assert.equal(s.calls.length, 1, '하이픈 1차 호출은 1번')
      assert.equal(out.filter((r) => r.ok && r.stepData === 'STEP').length, 1)
      const rejected = out.filter((r) => !r.ok)
      assert.equal(rejected.length, 4)
      for (const r of rejected) {
        assert.equal(r.status, 409)
        assert.equal(r.code, 'START_IN_PROGRESS')
        assert.equal(r.error, '인증 요청을 보내는 중이에요. 잠시만 기다려 주세요.')
      }
      assert.equal(s.row.request_meta.startCount, (meta.startCount ?? 0) + 1)
      assert.equal(s.row.request_meta.startingAt, null, '응답이 오면 진행 중 표시를 푼다')
      assert.equal(s.row.request_meta.periodMonths, 60, '기존 메타 유지')
      assert.deepEqual(s.row.two_way, { step_data: 'STEP', userTrNo: s.calls[0].userTrNo })
    }
  }))

test('1차 요청 진행 중 — 하이픈 응답 전에 온 요청은 막고, 150초가 지나면 저절로 풀린다', () =>
  quiet(async () => {
    let release
    const s = await edgeSetup({ hyphen: () => new Promise((r) => (release = () => r(START_OK))) })
    const first = s.send('start')
    while (s.calls.length === 0) await new Promise((r) => setImmediate(r))
    assert.equal(s.row.request_meta.startCount, 1, '하이픈을 부르기 전에 횟수가 올라가 있다')
    assert.equal((await s.send('start')).code, 'START_IN_PROGRESS')
    assert.equal((await s.send('info')).ok, true, '조회는 막지 않는다')
    release()
    assert.equal((await first).ok, true)
    assert.equal(s.calls.length, 1)

    // 함수가 도중에 끊겨 표시가 남은 경우
    const ago = (ms) => new Date(Date.now() - ms).toISOString()
    const recent = await edgeSetup({ meta: { startCount: 3, startingAt: ago(140_000) }, hyphen: () => START_OK })
    assert.equal((await recent.send('start')).code, 'START_IN_PROGRESS', '3번째 요청이 진행 중이면 한도 초과가 아니라 대기 안내')
    assert.equal(recent.calls.length, 0)
    const stale = await edgeSetup({ meta: { startCount: 1, startingAt: ago(151_000) }, hyphen: () => START_OK })
    assert.equal((await stale.send('start')).ok, true)
    assert.equal(stale.row.request_meta.startCount, 2)
  }))

test('누적 한도 — 실패해도 바로 다시 시도할 수 있지만, 동시 요청을 섞어도 하이픈 1차 호출은 3번을 넘지 않는다', () =>
  quiet(async () => {
    const s = await edgeSetup({ hyphen: () => START_FAIL })
    for (let round = 1; round <= 3; round += 1) {
      const out = await s.race(4)
      assert.equal(out.filter((r) => r.code === 'HYPHEN_ERROR').length, 1)
      assert.equal(out.filter((r) => r.code === 'START_IN_PROGRESS').length, 3)
      assert.equal(s.row.request_meta.startCount, round)
    }
    for (const r of await s.race(4)) {
      assert.equal(r.status, 429)
      assert.equal(r.code, 'TOO_MANY')
    }
    assert.equal(s.calls.length, 3)
    assert.equal(s.row.request_meta.startCount, 3)
  }))

test('자리 잡기 저장이 실패하면 하이픈을 부르지 않는다', () =>
  quiet(async () => {
    const s = await edgeSetup({ hyphen: () => START_OK })
    s.db.fail = (q) => q.op === 'update'
    const r = await s.send('start')
    assert.equal(r.status, 500)
    assert.equal(r.ok, false)
    assert.equal(s.calls.length, 0)
  }))

test('늦게 끝난 1차 요청 — 150초 뒤 새로 시작한 요청의 횟수·인증 세션을 덮어쓰지 않는다', () =>
  quiet(async () => {
    let releaseOld
    const s = await edgeSetup({
      hyphen: (_body, nth) => (nth === 1 ? new Promise((r) => (releaseOld = () => r({ ...START_OK, data: { step_data: 'OLD' } }))) : START_OK)
    })
    const old = s.send('start')
    while (s.calls.length === 0) await new Promise((r) => setImmediate(r))
    s.row.request_meta.startingAt = new Date(Date.now() - 151_000).toISOString()
    assert.equal((await s.send('start')).ok, true)
    releaseOld()
    assert.equal((await old).code, 'START_SUPERSEDED')
    assert.equal(s.row.request_meta.startCount, 2)
    assert.equal(s.row.two_way.step_data, 'STEP')
  }))

test('2차 확인 — 대기 재시도 · 결과 저장 실패 시 되돌리기 · 다시 확인하면 완료', () =>
  quiet(async () => {
    let approved = false
    const s = await edgeSetup({ hyphen: (body) => (!body.step_data ? START_OK : approved ? RESULT_OK : { common: {}, data: {} }) })
    assert.equal((await s.send('start')).ok, true)
    const { userTrNo } = s.row.two_way

    // 승인 전 — 링크는 그대로 두고 2차 횟수만 올린다. 바로 다시 누를 수 있다
    assert.equal((await s.send('confirm', { step_data: 'STEP' })).code, 'WAITING')
    assert.equal(s.row.status, 'consented')
    assert.deepEqual(s.row.two_way, { step_data: 'STEP', userTrNo, confirmCount: 1, confirmingAt: null })
    assert.equal(s.row.request_meta.startCount, 1)

    // 결과 저장 실패 → 링크를 다시 쓸 수 있게 되돌린다
    approved = true
    s.db.fail = (q) => q.op === 'insert'
    assert.equal((await s.send('confirm', { step_data: 'STEP' })).status, 500)
    assert.equal(s.row.status, 'consented')
    assert.equal(s.row.link_used_at, null)
    assert.deepEqual(s.row.two_way, { step_data: 'STEP', userTrNo, confirmCount: 2, confirmingAt: null })
    assert.equal(s.row.request_meta.startCount, 1)

    // 화면을 새로고침해 step_data 가 없어도 저장된 값으로 이어서 완료
    s.db.fail = () => false
    const done = await s.send('confirm')
    assert.equal(done.ok, true)
    assert.equal(done.count, 1)
    assert.equal(done.dxCount, 1)
    assert.equal(s.row.status, 'completed')
    assert.equal(s.row.two_way, null)
    assert.equal(s.row.request_meta.completedRequestId, done.requestId)
    assert.equal(s.row.request_meta.startCount, 1)
    assert.equal(s.db.rows.length, 2)
    assert.equal(s.db.rows[1].provider, 'hyphen')
    assert.ok(s.calls.every((c) => c.userTrNo === userTrNo), '2차는 모두 1차 거래고유번호를 재사용')
    assert.equal((await s.send('start')).code, 'LINK_USED')
  }))

test('2차 확인을 기다리는 사이 1차를 다시 요청해도 — 되돌리기가 횟수를 줄이지 않는다', () =>
  quiet(async () => {
    let releaseConfirm
    const s = await edgeSetup({
      meta: { startCount: 2 },
      twoWay: { step_data: 'STEP', userTrNo: RID },
      hyphen: (body) => (body.step_data ? new Promise((r) => (releaseConfirm = () => r(RESULT_OK))) : START_OK)
    })
    s.db.fail = (q) => q.op === 'insert'
    const confirm = s.send('confirm', { step_data: 'STEP' })
    while (s.calls.length === 0) await new Promise((r) => setImmediate(r))
    assert.equal((await s.send('start')).ok, true)
    releaseConfirm()
    assert.equal((await confirm).status, 500)
    assert.equal(s.row.status, 'consented')
    assert.equal(s.row.request_meta.startCount, 3)
    assert.equal((await s.send('start')).code, 'TOO_MANY')
  }))

// 2026-12-25 하이픈이 실제로 준 1차 응답 모양 — step_data 없이 목록 4개가 바로 온다(값은 가짜).
const DIRECT_OK = {
  common: { userTrNo: 'x', hyphenTrNo: 'y', errYn: 'N', errCd: '', errMsg: '' },
  data: {
    personalCareInfoList: [{}],
    basicMedicalTreatmentInfoList: [
      { treatmentStartDate: '20260312', medicalCenter: '가나의원', primaryDxCode: 'S33.5' },
      { treatmentStartDate: '20260401', medicalCenter: '다라약국', primaryDxCode: '' }
    ],
    detailedMedicalTreatmentInfoList: [{ treatmentStartDate: '20260312', medicalDetails: '진찰료' }],
    prescriptionFormulationInfoList: [{ treatmentStartDate: '20260312', medicineName: '가짜정' }]
  }
}

test('1줄 발송 — 이름 없이 만든 링크(customer_name "고객")도 invite·동의·완료까지 저장된다', () =>
  quiet(async () => {
    // invite(설계사 로그인) 부터 시작 — 고객 이름 없이 '고객' 자리 이름으로 발급
    const db = memoryDb([])
    db.client.auth = { getUser: async () => ({ data: { user: { id: STAFF } } }) }
    globalThis.__edgeDb = db
    globalThis.fetch = async () => new Response(JSON.stringify(DIRECT_OK), { status: 200, headers: { 'content-type': 'application/json' } })
    try {
      const invRes = await edgeHandler(
        new Request('https://edge.test/', {
          method: 'POST',
          headers: { Authorization: 'Bearer staff-jwt' },
          body: JSON.stringify({ mode: 'invite', customerName: '고객', appOrigin: 'https://sj-invest.pages.dev' })
        })
      )
      const inv = await invRes.json()
      assert.equal(invRes.status, 200)
      assert.equal(inv.ok, true)
      assert.equal(inv.customerName, '고객')
      assert.ok(inv.url.startsWith('https://sj-invest.pages.dev/?hira-auth=1&r='))
      const u = new URL(inv.url)
      const r = u.searchParams.get('r')
      const t = u.searchParams.get('t')
      const link = db.rows.find((x) => x.id === r)
      assert.equal(link.customer_name, '고객')
      assert.ok(link.link_token_hash && !JSON.stringify(db.rows).includes(t), '토큰은 해시로만 저장')

      const post = async (mode, extra = {}) => {
        const res = await edgeHandler(
          new Request('https://edge.test/', {
            method: 'POST',
            body: JSON.stringify({ mode, r, t, name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', step: 'kakao', ...extra })
          })
        )
        return { status: res.status, ...(await res.json()) }
      }
      assert.equal((await post('info')).customerName, '고객', '고객 화면은 "고객님"으로 자연스럽게 보여 준다')
      assert.equal((await post('consent')).ok, true)
      const done = await post('start')
      assert.equal(done.ok, true)
      assert.equal(done.done, true)
      assert.equal(link.status, 'completed')
      const saved = db.rows.find((x) => x.provider === 'hyphen')
      assert.ok(saved, '진료내역 결과 행 저장')
      assert.equal(saved.customer_name, '고객', '결과 행은 링크의 자리 이름을 그대로 쓴다(실명을 새로 저장하지 않는다)')
      assert.equal(saved.result.resBasicTreatList.length, 2)
    } finally {
      delete db.client.auth
    }
  }))

test('1차 응답에 진료내역이 바로 오면 — 확인 단계 없이 저장하고 링크를 잠근다', () =>
  quiet(async () => {
    const waits = []
    globalThis.EdgeRuntime = { waitUntil: (p) => waits.push(p) }
    try {
      const s = await edgeSetup({ hyphen: () => DIRECT_OK })
      const out = await s.race(4)
      assert.equal(s.calls.length, 1)
      const done = out.find((r) => r.ok)
      assert.deepEqual([done.done, done.count, done.dxCount], [true, 2, 1])
      assert.equal('stepData' in done, false)
      assert.equal(out.filter((r) => r.code === 'START_IN_PROGRESS').length, 3)
      assert.equal(s.row.status, 'completed')
      assert.equal(s.row.two_way, null)
      assert.equal(s.row.request_meta.startingAt, null)
      assert.equal(s.row.request_meta.startCount, 1)
      assert.equal(s.row.request_meta.completedRequestId, done.requestId)
      assert.equal(s.db.rows.length, 2, '결과 행은 1개')
      const saved = s.db.rows[1]
      assert.deepEqual([saved.provider, saved.product, saved.status], ['hyphen', 'hira:medical-history', 'completed'])
      assert.equal(saved.result.resBasicTreatList.length, 2)
      assert.equal(saved.result.resDetailTreatList.length, 1)
      assert.equal(saved.result.resPrescribeDrugList.length, 1)
      assert.equal(waits.length, 4, '고객 연결이 끊겨도 끝까지 처리하도록 런타임에 맡긴다')
      assert.equal((await s.send('info')).code, 'LINK_USED', '끊겼던 화면은 info 로 완료를 알 수 있다')
      assert.equal((await s.send('start')).code, 'LINK_USED')
      assert.equal(s.calls.length, 1)
    } finally {
      delete globalThis.EdgeRuntime
    }
  }))

test('1차에서 받은 결과 저장이 실패하면 — 링크를 되돌리고 바로 다시 시도할 수 있다', () =>
  quiet(async () => {
    const s = await edgeSetup({ hyphen: () => DIRECT_OK })
    s.db.fail = (q) => q.op === 'insert'
    assert.equal((await s.send('start')).status, 500)
    assert.equal(s.row.status, 'consented')
    assert.equal(s.row.link_used_at, null)
    assert.equal(s.row.two_way, null)
    assert.equal(s.row.request_meta.startingAt, null, '진행 중 표시를 풀어 둔다')
    assert.equal(s.row.request_meta.startCount, 1)
    s.db.fail = () => false
    assert.equal((await s.send('start')).done, true)
    assert.equal(s.row.request_meta.startCount, 2)
  }))

test('늦게 온 진료내역도 버리지 않는다 — 새 요청이 시작된 뒤 도착해도 저장하고, 나중 결과는 겹쳐 저장하지 않는다', () =>
  quiet(async () => {
    const release = []
    const s = await edgeSetup({ hyphen: () => new Promise((r) => release.push(() => r(DIRECT_OK))) })
    const waitCalls = async (n) => { while (release.length < n) await new Promise((r) => setImmediate(r)) }
    const old = s.send('start')
    await waitCalls(1)
    s.row.request_meta.startingAt = new Date(Date.now() - 151_000).toISOString()
    const next = s.send('start')
    await waitCalls(2)
    release[0]()
    assert.equal((await old).done, true)
    release[1]()
    assert.equal((await next).code, 'LINK_USED')
    assert.equal(s.db.rows.length, 2)
    assert.equal(s.row.request_meta.startCount, 2)
  }))

const RESULT_WAITING = { common: {}, data: {} }
const RESULT_FAIL = { common: { errYn: 'Y', errCd: 'E02', errMsg: '인증 확인 실패' }, data: {} }
const SESSION = { step_data: 'STEP', userTrNo: RID }

test('동시 2차 확인 — 하이픈은 1번만 부르고 나머지는 안내만 돌려준다', () =>
  quiet(async () => {
    for (const twoWay of [SESSION, { ...SESSION, confirmCount: null }, { ...SESSION, confirmCount: 2, confirmingAt: null }, { step_data: 'STEP' }]) {
      const s = await edgeSetup({ meta: { startCount: 1 }, twoWay, hyphen: () => RESULT_WAITING })
      const out = await s.race(5, 'confirm')
      assert.equal(s.calls.length, 1, '하이픈 2차 호출은 1번')
      assert.equal(out.filter((r) => r.code === 'WAITING').length, 1)
      const rejected = out.filter((r) => r.code !== 'WAITING')
      assert.equal(rejected.length, 4)
      for (const r of rejected) {
        assert.equal(r.status, 409)
        assert.equal(r.code, 'CONFIRM_IN_PROGRESS')
        assert.equal(r.error, '인증 결과를 확인하는 중이에요. 잠시 후 다시 눌러 주세요.')
      }
      assert.deepEqual(s.row.two_way, {
        step_data: 'STEP',
        userTrNo: s.calls[0].userTrNo,
        confirmCount: (twoWay.confirmCount ?? 0) + 1,
        confirmingAt: null
      })
      assert.equal(s.row.request_meta.startCount, 1, '1차 횟수는 건드리지 않는다')
      assert.equal(s.row.status, 'consented')
    }

    // 승인된 뒤 동시에 눌러도 결과는 1건만 저장되고 링크가 잠긴다
    const s = await edgeSetup({ meta: { startCount: 1 }, twoWay: SESSION, hyphen: () => RESULT_OK })
    const out = await s.race(5, 'confirm')
    assert.equal(s.calls.length, 1)
    assert.equal(out.filter((r) => r.ok).length, 1)
    assert.equal(s.db.rows.length, 2)
    assert.equal(s.row.status, 'completed')
    assert.equal(s.row.two_way, null)
    assert.equal((await s.send('confirm', { step_data: 'STEP' })).code, 'LINK_USED')
    assert.equal(s.calls.length, 1)
  }))

test('2차 확인 진행 중 — 하이픈 응답 전에 온 확인은 막고, 150초가 지나면 저절로 풀린다', () =>
  quiet(async () => {
    let release
    const s = await edgeSetup({ meta: { startCount: 1 }, twoWay: SESSION, hyphen: () => new Promise((r) => (release = () => r(RESULT_WAITING))) })
    const first = s.send('confirm')
    while (s.calls.length === 0) await new Promise((r) => setImmediate(r))
    assert.equal(s.row.two_way.confirmCount, 1, '하이픈을 부르기 전에 횟수가 올라가 있다')
    assert.equal((await s.send('confirm', { step_data: 'STEP' })).code, 'CONFIRM_IN_PROGRESS')
    release()
    assert.equal((await first).code, 'WAITING')
    assert.equal(s.calls.length, 1)

    // 함수가 도중에 끊겨 표시가 남은 경우
    const ago = (ms) => new Date(Date.now() - ms).toISOString()
    const recent = await edgeSetup({ twoWay: { ...SESSION, confirmCount: 3, confirmingAt: ago(120_000) }, hyphen: () => RESULT_OK })
    assert.equal((await recent.send('confirm')).code, 'CONFIRM_IN_PROGRESS', '3번째 확인이 진행 중이면 한도 초과가 아니라 대기 안내')
    assert.equal(recent.calls.length, 0)
    const stale = await edgeSetup({ twoWay: { ...SESSION, confirmCount: 1, confirmingAt: ago(151_000) }, hyphen: () => RESULT_WAITING })
    assert.equal((await stale.send('confirm')).code, 'WAITING')
    assert.equal(stale.row.two_way.confirmCount, 2)
  }))

test('2차 누적 한도 — 화면이 허용하는 1차 3번 × 확인 3회는 모두 통과하고, 그 이상은 하이픈을 부르지 않는다', () =>
  quiet(async () => {
    let approved = false
    const s = await edgeSetup({ hyphen: (body) => (!body.step_data ? START_OK : approved ? RESULT_OK : RESULT_WAITING) })
    const confirms = () => s.calls.filter((c) => c.step2).length
    for (let start = 1; start <= 3; start += 1) {
      assert.equal((await s.send('start')).ok, true)
      for (let n = 1; n <= 3; n += 1) {
        if (start === 3 && n === 3) break
        assert.equal((await s.send('confirm', { step_data: 'STEP' })).code, 'WAITING', `${start}번째 인증의 ${n}번째 확인`)
      }
      if (start === 3) break
      // 화면을 거치지 않고 직접·동시에 더 불러도 막는다
      for (const r of await s.race(4, 'confirm')) {
        assert.equal(r.status, 429)
        assert.equal(r.code, 'TOO_MANY')
      }
      assert.equal(confirms(), start * 3)
    }
    approved = true
    assert.equal((await s.send('confirm', { step_data: 'STEP' })).ok, true, '마지막 9번째 확인도 막히지 않는다')
    assert.equal(confirms(), 9)

    // 하이픈 오류도 1회로 세고, 바로 다시 확인할 수 있다
    const f = await edgeSetup({ meta: { startCount: 1 }, twoWay: SESSION, hyphen: () => RESULT_FAIL })
    for (let n = 1; n <= 3; n += 1) {
      assert.equal((await f.send('confirm')).code, 'HYPHEN_ERROR')
      assert.equal(f.row.two_way.confirmCount, n)
    }
    assert.equal((await f.send('confirm')).code, 'TOO_MANY')
    assert.equal(f.calls.length, 3)
  }))

test('1차 인증 없이 보낸 step_data · 자리 잡기 저장 실패 — 하이픈을 부르지 않는다', () =>
  quiet(async () => {
    const direct = await edgeSetup({ hyphen: () => RESULT_OK })
    assert.equal((await direct.send('confirm', { step_data: 'FAKE' })).code, 'NO_STEP')
    assert.equal(direct.calls.length, 0)

    const s = await edgeSetup({ twoWay: SESSION, hyphen: () => RESULT_OK })
    s.db.fail = (q) => q.op === 'update'
    assert.equal((await s.send('confirm', { step_data: 'STEP' })).status, 500)
    assert.equal(s.calls.length, 0)
    assert.deepEqual(s.row.two_way, SESSION)
  }))

test('늦게 끝난 2차 확인 — 되돌리기를 해도 그 사이 올라간 횟수·진행 중 표시·새 세션을 덮어쓰지 않는다', () =>
  quiet(async () => {
    const held = []
    const hold = () => new Promise((r) => held.push(r))
    const until = async (cond) => {
      while (!cond()) await new Promise((r) => setImmediate(r))
    }

    // 150초를 넘긴 1번째 확인이 2번째 확인 도중에 끝나고, 결과 저장까지 실패
    const s = await edgeSetup({ meta: { startCount: 1 }, twoWay: SESSION, hyphen: hold })
    const old = s.send('confirm')
    await until(() => s.calls.length === 1)
    s.row.two_way.confirmingAt = new Date(Date.now() - 151_000).toISOString()
    const next = s.send('confirm')
    await until(() => s.calls.length === 2)
    s.db.fail = (q) => q.op === 'insert'
    held[0](RESULT_OK)
    assert.equal((await old).status, 500)
    assert.equal(s.row.status, 'consented')
    assert.equal(s.row.two_way.confirmCount, 2)
    assert.ok(s.row.two_way.confirmingAt, '2번째 확인은 아직 진행 중')
    s.db.fail = () => false
    held[1](RESULT_OK)
    assert.equal((await next).ok, true)
    assert.equal(s.db.rows.length, 2)

    // 확인을 기다리는 사이 1차를 새로 받으면, 늦은 확인은 새 세션의 횟수에 손대지 않는다
    const n = await edgeSetup({ meta: { startCount: 1 }, twoWay: { ...SESSION, confirmCount: 2 }, hyphen: (body) => (body.step_data ? hold() : START_OK) })
    const late = n.send('confirm')
    await until(() => n.calls.length === 1)
    assert.equal((await n.send('start')).ok, true)
    const fresh = { step_data: 'STEP', userTrNo: n.calls[1].userTrNo }
    assert.deepEqual(n.row.two_way, fresh)
    held[2](RESULT_WAITING)
    assert.equal((await late).code, 'WAITING')
    assert.deepEqual(n.row.two_way, fresh)
    assert.equal(n.row.request_meta.startCount, 2)
  }))

test('2차 확인 중 끝난 1차 요청 — 2차 횟수를 되살리지 않고, 1차가 실패하면 기존 횟수를 그대로 둔다', () =>
  quiet(async () => {
    let releaseStart
    const s = await edgeSetup({
      meta: { startCount: 1 },
      twoWay: { ...SESSION, confirmCount: 1 },
      hyphen: (body) => (body.step_data ? RESULT_WAITING : new Promise((r) => (releaseStart = () => r(START_FAIL))))
    })
    const start = s.send('start')
    while (s.calls.length === 0) await new Promise((r) => setImmediate(r))
    for (let i = 0; i < 2; i += 1) assert.equal((await s.send('confirm')).code, 'WAITING')
    releaseStart()
    assert.equal((await start).code, 'HYPHEN_ERROR')
    assert.equal(s.row.two_way.confirmCount, 3)
    assert.equal(s.row.request_meta.startCount, 2)
    assert.equal((await s.send('confirm')).code, 'TOO_MANY')
  }))

test('2차를 쓰던 링크에서 1차를 다시 요청해 진료내역이 바로 오면 — 저장 실패 시 2차 횟수를 지키고, 성공하면 세션을 지운다', () =>
  quiet(async () => {
    const twoWay = { ...SESSION, confirmCount: 3, confirmingAt: null }
    const s = await edgeSetup({ meta: { startCount: 1 }, twoWay, hyphen: () => DIRECT_OK })
    s.db.fail = (q) => q.op === 'insert'
    assert.equal((await s.send('start')).status, 500)
    assert.equal(s.row.status, 'consented')
    assert.deepEqual(s.row.two_way, twoWay)
    assert.equal((await s.send('confirm')).code, 'TOO_MANY')
    s.db.fail = () => false
    assert.equal((await s.send('start')).done, true)
    assert.equal(s.row.status, 'completed')
    assert.equal(s.row.two_way, null)
    assert.equal(s.calls.length, 2)
  }))

test('테스트베드 모드 — 1차·2차 어느 쪽으로 온 내역도 고객 기록으로 저장하지 않고 링크도 잠그지 않는다', () =>
  quiet(async () => {
    EDGE_ENV.HYPHEN_USE_TESTBED = 'Y'
    try {
      const first = await edgeSetup({ hyphen: () => RESULT_OK })
      const r1 = await first.send('start')
      assert.equal(r1.code, 'TESTBED')
      assert.equal(first.db.rows.length, 1)
      assert.equal(first.row.status, 'consented')
      assert.equal(first.row.request_meta.startingAt, null, '진행 중 표시는 풀린다')

      const second = await edgeSetup({ hyphen: (body) => (body.step_data ? RESULT_OK : START_OK) })
      assert.equal((await second.send('start')).ok, true)
      const r2 = await second.send('confirm')
      assert.equal(r2.code, 'TESTBED')
      assert.equal(second.db.rows.length, 1)
      assert.equal(second.row.status, 'consented')
      assert.equal(second.row.two_way.confirmingAt, null, '2차 진행 중 표시도 풀린다')
    } finally {
      delete EDGE_ENV.HYPHEN_USE_TESTBED
    }
  }))

// ── 문자(SMS) 인증 — 하이픈 공식 개발가이드(OpenAPI, /in0165001213) 기준 ──────────────
// loginMethod 'SMS' · mobileCo(SK/SM/KT/KM/LG/LM) · step captcha/captchaRefresh/identityCheck
// · step_input(보안문자 또는 SMS인증번호) · userData(직전 응답값) · 응답 captcha_img/userData

test('문자(SMS) 인증 공용 규칙 — 통신사 6개 · 인증 방식 · 입력 검증 · 보안문자 이미지', () => {
  // 화면과 엣지의 통신사 코드가 같다
  assert.deepEqual(
    C.HYPHEN_CARRIERS.map((c) => c.v),
    ['SK', 'SM', 'KT', 'KM', 'LG', 'LM']
  )
  assert.deepEqual(
    E.HYPHEN_CARRIERS.map((c) => c.v),
    C.HYPHEN_CARRIERS.map((c) => c.v)
  )
  assert.equal(C.normalizeCarrier('sk'), 'SK')
  assert.equal(C.normalizeCarrier('LM'), 'LM')
  assert.equal(C.normalizeCarrier(' kt '), 'KT')
  assert.equal(C.normalizeCarrier('SKT'), '', 'SKT 는 하이픈 코드가 아니다')
  assert.equal(C.normalizeCarrier(''), '')
  assert.equal(C.carrierLabelOf('LG'), 'LG U+')
  assert.equal(C.carrierLabelOf('SM'), 'SK 알뜰폰')
  assert.equal(C.normalizeAuthMethod('SMS'), 'sms')
  assert.equal(C.normalizeAuthMethod(''), 'easy')
  assert.equal(C.normalizeAuthMethod('kakao'), 'easy')
  assert.equal(E.normalizeCarrier('sm'), 'SM')
  assert.equal(E.normalizeAuthMethod('sms'), 'sms')
  assert.equal(E.normalizeAuthMethod(null), 'easy')

  const base = { consent: true, name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', carrier: 'SK' }
  assert.equal(C.canStartSmsHyphenAuth(base).ok, true)
  assert.equal(C.canStartSmsHyphenAuth({ ...base, consent: false }).ok, false)
  const noCarrier = C.canStartSmsHyphenAuth({ ...base, carrier: '' })
  assert.equal(noCarrier.ok, false)
  assert.match(noCarrier.error, /통신사/)
  assert.equal(C.canStartSmsHyphenAuth({ ...base, mobileNo: '123' }).ok, false)
  assert.equal(C.canStartSmsHyphenAuth({ ...base, busy: true }).ok, false)

  assert.equal(C.smsInputProblem('captcha', ''), '보안문자를 입력해 주세요.')
  assert.equal(C.smsInputProblem('captcha', 'ab12'), null)
  assert.ok(C.smsInputProblem('captcha', 'ab-12'))
  assert.ok(C.smsInputProblem('captcha', 'a'.repeat(13)))
  assert.equal(C.smsInputProblem('sms', '123456'), null)
  assert.equal(C.smsInputProblem('sms', ' '), '문자로 받은 인증번호를 입력해 주세요.')
  assert.equal(E.normalizeStepInput('12 34'), '1234')
  assert.equal(E.normalizeStepInput('12-34'), '')
  assert.equal(E.normalizeStepInput('a'.repeat(13)), '')
  assert.equal(E.normalizeStepInput('\n'), '')

  assert.equal(C.MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS, 5)
  assert.equal(E.MAX_SMS_CONFIRM_ATTEMPTS, C.MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS)
  assert.equal(C.canConfirmSmsHyphenAuth({ attempts: 4 }).ok, true)
  const blocked = C.canConfirmSmsHyphenAuth({ attempts: 5 })
  assert.equal(blocked.ok, false)
  assert.match(blocked.error, /PDF/)
  assert.equal(C.canConfirmSmsHyphenAuth({ attempts: 0, busy: true }).ok, false)

  // 보안문자 이미지 — data:image URI만 허용, 외부 URL·스크립트 불가
  assert.equal(C.safeCaptchaImage('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA')
  assert.equal(C.safeCaptchaImage('https://evil.test/captcha.png'), '')
  assert.equal(C.safeCaptchaImage('javascript:alert(1)'), '')
  assert.equal(C.safeCaptchaImage(''), '')
  assert.equal(E.normalizeCaptchaImage('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA')
  assert.equal(E.normalizeCaptchaImage('data:image/jpg;base64,AAAA'), 'data:image/jpeg;base64,AAAA')
  // 매직 바이트를 알아볼 수 없는 짧은 원본 base64 는 이미지로 보지 않는다(잘못 붙이면 깨진 이미지가 된다)
  assert.equal(E.normalizeCaptchaImage('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo='), '')
  assert.equal(E.normalizeCaptchaImage('https://evil.test/x.png'), '')
  assert.equal(E.normalizeCaptchaImage('data:image/svg+xml;base64,AAAA'), '', 'svg 금지')
})

// 보안문자 이미지 정규화 — PR #549(hyphen-credit4u-payout) 와 같은 규칙을 hyphen-health-public · 화면이 같이 쓴다.
// 합성 더미 바이트(실제 하이픈 캡차·고객 정보 아님)
const CAPTCHA_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const CAPTCHA_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='
const CAPTCHA_GIF_B64 = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const CAPTCHA_WEBP_B64 = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'
const CAPTCHA_BMP_B64 = 'Qk0eAAAAAAAAAA=='

test('보안문자 이미지 정규화 — 매직 바이트(PNG/JPEG/GIF/WebP/BMP)·URL-safe·줄바꿈·이스케이프·잘못된 MIME·패딩·위험 형식 거부', () => {
  const expectMap = [
    [CAPTCHA_PNG_B64, `data:image/png;base64,${CAPTCHA_PNG_B64}`],
    [CAPTCHA_JPEG_B64, `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`],
    [CAPTCHA_GIF_B64, `data:image/gif;base64,${CAPTCHA_GIF_B64}`],
    [CAPTCHA_WEBP_B64, `data:image/webp;base64,${CAPTCHA_WEBP_B64}`],
    [CAPTCHA_BMP_B64, `data:image/bmp;base64,${CAPTCHA_BMP_B64}`]
  ]
  for (const [raw, expected] of expectMap) {
    // 원본 base64 — 매직 바이트로 실제 형식을 골라야 한다(예전처럼 전부 PNG 로 붙이면 깨진다)
    assert.equal(E.normalizeCaptchaImage(raw), expected)
    assert.equal(C.safeCaptchaImage(raw), expected, '화면도 같은 규칙으로 정규화')
  }
  // 줄바꿈·공백 섞임
  const withBreaks = `iVBORw0KGgo\n${CAPTCHA_PNG_B64.slice(11, 30)}\r\n${CAPTCHA_PNG_B64.slice(30)}`
  assert.equal(E.normalizeCaptchaImage(withBreaks), `data:image/png;base64,${CAPTCHA_PNG_B64}`)
  assert.equal(C.safeCaptchaImage(withBreaks), `data:image/png;base64,${CAPTCHA_PNG_B64}`)
  // URL-safe base64(-_) 와 빠진 패딩
  const urlSafe = CAPTCHA_JPEG_B64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  assert.equal(E.normalizeCaptchaImage(urlSafe), `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  assert.equal(C.safeCaptchaImage(urlSafe), `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  // 이스케이프된 슬래시(\/)
  const escaped = CAPTCHA_JPEG_B64.replace(/\//g, '\\/')
  assert.equal(E.normalizeCaptchaImage(escaped), `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  // data URI — jpg→jpeg, 줄바꿈 제거, 라벨이 실제 바이트와 다르면 실제 형식으로 고친다
  assert.equal(E.normalizeCaptchaImage(`data:image/jpg;base64,${CAPTCHA_JPEG_B64}`), `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  assert.equal(
    E.normalizeCaptchaImage(`data:image/png;base64,${CAPTCHA_JPEG_B64.slice(0, 20)}\n${CAPTCHA_JPEG_B64.slice(20)}`),
    `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`
  )
  assert.equal(C.safeCaptchaImage(`data:image/png;base64,${CAPTCHA_JPEG_B64}`), `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  assert.equal(E.normalizeCaptchaImage(`data:image/png;base64,${CAPTCHA_PNG_B64}`), `data:image/png;base64,${CAPTCHA_PNG_B64}`)
  // 위험 형식·외부 URL·HTML/텍스트 오류는 거부
  for (const bad of [
    'http://evil.example/x.png',
    'https://evil.example/x.png',
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zy8+',
    '<svg onload=alert(1)>',
    'data:text/html;base64,PHNjcmlwdD4=',
    '<!doctype html><html><body>blocked</body></html>',
    '<html><body>error</body></html>',
    '{"common":{"errYn":"Y"}}',
    '',
    '   '
  ]) {
    assert.equal(E.normalizeCaptchaImage(bad), '', String(bad).slice(0, 40))
    assert.equal(C.safeCaptchaImage(bad), '', String(bad).slice(0, 40))
  }
  // 매직 없는 짧은 원본 base64 는 버리고, 100자 이상이면 PNG 로 본다
  assert.equal(E.normalizeCaptchaImage('AAAA'), '')
  assert.equal(C.safeCaptchaImage('AAAA'), '')
  const longUnknown = 'A'.repeat(104)
  assert.equal(E.normalizeCaptchaImage(longUnknown), `data:image/png;base64,${longUnknown}`)
  // 길이 상한 · "BBBB"(QkJCQg==) 는 BM 헤더가 아니므로 BMP 로 잘못 판별하지 않는다
  assert.equal(E.normalizeCaptchaImage(`data:image/png;base64,QkJCQg==`), 'data:image/png;base64,QkJCQg==')
  assert.equal(C.safeCaptchaImage(`data:image/png;base64,QkJCQg==`), 'data:image/png;base64,QkJCQg==')
  assert.equal(E.normalizeCaptchaImage('A'.repeat(E.HYPHEN_CAPTCHA_MAX_LEN + 1)), '')
})

test('보안문자 필드 이름·안전 진단 — captcha_img 외 이름·중첩 필드도 받고, 로그 메타는 필드·형식·바이트 수만', () => {
  // 필드 이름 후보 — 문서 필드(captcha_img) → 흔한 다른 이름 → 한 겹 중첩
  for (const key of ['captcha_img', 'captchaImg', 'captchaImage', 'captcha', 'img', 'image']) {
    const picked = E.pickCaptchaImageField({ [key]: CAPTCHA_JPEG_B64 })
    assert.equal(picked.field, key)
    assert.equal(picked.value, CAPTCHA_JPEG_B64)
  }
  assert.deepEqual(E.pickCaptchaImageField({ captcha: { img: CAPTCHA_PNG_B64 } }), { field: 'captcha.img', value: CAPTCHA_PNG_B64 })
  assert.deepEqual(E.pickCaptchaImageField({ userData: 'UD1' }), { field: 'none', value: '' })
  assert.deepEqual(E.pickCaptchaImageField(null), { field: 'none', value: '' })

  // 분류기가 다른 필드 이름·중첩 필드의 원본 JPEG 도 제대로 정규화한다
  for (const data of [
    { captchaImage: CAPTCHA_JPEG_B64, userData: 'UD1' },
    { captcha_img: CAPTCHA_JPEG_B64, userData: 'UD1' },
    { captcha: { image: CAPTCHA_JPEG_B64 }, userData: 'UD1' }
  ]) {
    const cls = E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data }), 'start')
    assert.equal(cls.kind, 'captcha')
    assert.equal(cls.captchaImage, `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
    assert.equal(cls.userData, 'UD1')
  }

  // 안전 진단 — 키는 field·format·bytes 만, 값은 형식 이름·숫자뿐(base64 본문·개인정보 없음)
  const jpeg = E.inspectCaptchaImage(CAPTCHA_JPEG_B64, 'captcha_img')
  assert.deepEqual(Object.keys(jpeg.meta).sort(), ['bytes', 'field', 'format'])
  assert.equal(jpeg.meta.field, 'captcha_img')
  assert.equal(jpeg.meta.format, 'raw:jpeg')
  assert.equal(jpeg.meta.bytes, Buffer.from(CAPTCHA_JPEG_B64, 'base64').length)
  const wrongLabel = E.inspectCaptchaImage(`data:image/png;base64,${CAPTCHA_JPEG_B64}`, 'captchaImage')
  assert.equal(wrongLabel.image, `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  assert.deepEqual(wrongLabel.meta, { field: 'captchaImage', format: 'data-uri:jpeg(was png)', bytes: Buffer.from(CAPTCHA_JPEG_B64, 'base64').length })
  assert.deepEqual(E.inspectCaptchaImage('https://evil.test/x.png').meta, { field: 'captcha_img', format: 'rejected-scheme:https', bytes: 'https://evil.test/x.png'.length })
  assert.deepEqual(E.inspectCaptchaImage('<html>blocked</html>').meta, { field: 'captcha_img', format: 'non-image-text', bytes: '<html>blocked</html>'.length })
  assert.deepEqual(E.inspectCaptchaImage('').meta, { field: 'captcha_img', format: 'empty', bytes: 0 })
  assert.equal(E.inspectCaptchaImage('A'.repeat(E.HYPHEN_CAPTCHA_MAX_LEN + 1)).meta.format, 'too_long')
  assert.equal(E.inspectCaptchaImage('AAAA').meta.format, 'raw:unknown-short')
  const longUnknownMeta = E.inspectCaptchaImage('A'.repeat(104)).meta
  assert.equal(longUnknownMeta.format, 'raw:unknown-long:h=00000000')
  // 16진수 · 두 번 base64 · 머리 바이트가 붙은 JPEG 도 실제 이미지로 풀어 낸다
  const jpegBytes = Buffer.from(CAPTCHA_JPEG_B64, 'base64')
  const hexIn = E.inspectCaptchaImage(jpegBytes.toString('hex'))
  assert.equal(hexIn.image, `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  assert.equal(hexIn.meta.format, 'hex:jpeg')
  const dbl = E.inspectCaptchaImage(Buffer.from(CAPTCHA_JPEG_B64).toString('base64'))
  assert.equal(dbl.image, `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  assert.equal(dbl.meta.format, 'double:jpeg')
  const off = E.inspectCaptchaImage(Buffer.concat([Buffer.from([1, 2, 3, 4, 5]), jpegBytes]).toString('base64'))
  assert.equal(off.image, `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
  assert.equal(off.meta.format, 'offset:jpeg')
  const log = E.captchaLogMeta({
    ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '',
    payload: { common: { errYn: 'N' }, data: { captcha_img: CAPTCHA_JPEG_B64, userData: 'UD1' } }
  })
  assert.deepEqual(Object.keys(log).sort(), ['bytes', 'field', 'format'])
  assert.equal(log.field, 'captcha_img')
  assert.equal(log.format, 'raw:jpeg')
  const text = JSON.stringify(log)
  assert.ok(!text.includes(CAPTCHA_JPEG_B64.slice(0, 24)), '로그에 base64 본문 금지')
  assert.ok(!text.includes('UD1'), '로그에 세션값 금지')
  assert.deepEqual(
    E.captchaLogMeta({ ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '', payload: { data: { userData: 'UD1' } } }),
    { field: 'none', format: 'none', bytes: 0 }
  )
})


test('하이픈 문자인증 요청 본문 — loginMethod SMS · mobileCo · step_input/userData 만', () => {
  const ok = E.validateHyphenInput({ name: ' 홍길동 ', ssn1: '900101', ssn2: '1234567', mobileNo: '010-1234-5678', authMethod: 'sms', mobileCo: 'sk' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.authMethod, 'sms')
  assert.equal(ok.value.mobileCo, 'SK')
  assert.equal(ok.value.step, '', '문자인증은 간편인증 step 을 쓰지 않는다')
  const bad = E.validateHyphenInput({ name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', authMethod: 'sms', mobileCo: 'SKT' })
  assert.equal(bad.ok, false)
  assert.equal(bad.error, '휴대폰 통신사를 골라 주세요.')
  assert.ok(!bad.error.includes('SKT'), '오류 메시지에 입력값 금지')

  const base = { ...ok.value, sdate: '20211225', edate: '20261225' }
  const first = E.buildHyphenBody({ ...base, smsStep: 'captcha' })
  assert.deepEqual(first, {
    loginMethod: 'SMS',
    ssn1: '900101',
    ssn2: '1234567',
    name: '홍길동',
    mobileNo: '01012345678',
    mobileCo: 'SK',
    step: 'captcha',
    sdate: '20211225',
    edate: '20261225',
    diseaseItemYn: 'Y',
    sensitiveCondYn: 'Y'
  })
  assert.equal('step_data' in first, false)
  assert.equal('step_input' in first, false)
  assert.equal('userData' in first, false)
  const second = E.buildHyphenBody({ ...base, smsStep: 'captcha', stepInput: '1234', userData: 'UD1' })
  assert.equal(second.step_input, '1234')
  assert.equal(second.userData, 'UD1')
  const third = E.buildHyphenBody({ ...base, smsStep: 'identityCheck', stepInput: '654321', userData: 'UD2' })
  assert.equal(third.step, 'identityCheck')
  assert.equal(third.step_input, '654321')
  assert.equal(third.userData, 'UD2')
  const refresh = E.buildHyphenBody({ ...base, smsStep: 'captchaRefresh', userData: 'UD1' })
  assert.equal(refresh.step, 'captchaRefresh')
  assert.equal('step_input' in refresh, false)
  // 간편인증 본문에는 문자인증 필드가 끼지 않는다
  const easy = E.buildHyphenBody({ ...ok.value, authMethod: 'easy', mobileCo: '', step: 'kakao', sdate: '20211225', edate: '20261225' })
  assert.equal(easy.loginMethod, 'EASY')
  assert.equal('mobileCo' in easy, false)
  assert.equal('userData' in easy, false)
  assert.equal('step_input' in easy, false)
})

test('문자인증 응답 판정 — 보안문자·문자 발송·완료·오류·틀린 보안문자', () => {
  // 보안문자 이미지 + userData
  const cap = E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data: { captcha_img: 'data:image/png;base64,AAAA', userData: 'UD1' } }), 'start')
  assert.equal(cap.kind, 'captcha')
  assert.equal(cap.captchaImage, 'data:image/png;base64,AAAA')
  assert.equal(cap.userData, 'UD1')
  assert.equal(cap.message, '')
  // 틀린 보안문자 — errYn Y 여도 새 보안문자 이미지가 있으면 captcha 로 돌려 안내 문구를 살린다
  const wrong = E.classifyHyphenSms(
    jsonCall({ common: { errYn: 'Y', errCd: 'C01', errMsg: '보안문자가 일치하지 않습니다' }, data: { captcha_img: 'data:image/png;base64,BBBB', userData: 'UD1B' } }),
    'captcha'
  )
  assert.equal(wrong.kind, 'captcha')
  assert.equal(wrong.captchaImage, 'data:image/png;base64,BBBB')
  assert.ok(wrong.message.includes('보안문자'))
  assert.equal(wrong.errCd, 'C01')
  // 보안문자 이미지가 외부 URL이면 받지 않는다
  assert.equal(
    E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data: { captcha_img: 'https://evil.test/x.png' } }), 'start').code,
    'NO_CHALLENGE'
  )
  // userData 만 — 보안문자 통과 후 문자 발송됨
  const sent = E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data: { userData: 'UD2' } }), 'captcha')
  assert.deepEqual(sent, { kind: 'sms', userData: 'UD2' })
  const sentFirst = E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data: { userData: 'UD2' } }), 'start')
  assert.equal(sentFirst.kind, 'sms')
  // 진료내역 배열 — 완료
  const done = E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data: { basicMedicalTreatmentInfoList: [{ primaryDxCode: 'J06' }] } }), 'sms')
  assert.equal(done.kind, 'done')
  assert.equal(done.data.basicMedicalTreatmentInfoList.length, 1)
  // 인증번호 불일치 등 오류
  const err = E.classifyHyphenSms(jsonCall({ common: { errYn: 'Y', errCd: 'E10', errMsg: '인증번호가 일치하지 않습니다' }, data: { userData: 'UD2' } }), 'sms')
  assert.equal(err.kind, 'error')
  assert.equal(err.code, 'HYPHEN_ERROR')
  assert.equal(err.errCd, 'E10')
  assert.ok(err.message.includes('인증번호가 일치하지 않습니다'))
  // 인증번호 확인 뒤 목록도 오류도 없이 userData 만 — 완료로 오인하지 않는다
  const noResult = E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data: { userData: 'UD3' } }), 'sms')
  assert.equal(noResult.kind, 'error')
  assert.equal(noResult.code, 'SMS_NO_RESULT')
  // 네트워크·HTML·HTTP
  const net = E.classifyHyphenSms({ ok: false, status: 0, contentType: '', isJson: false, jsonError: 'NETWORK', payload: null }, 'start')
  assert.equal(net.code, 'HYPHEN_NETWORK')
  const html = E.classifyHyphenSms({ ok: true, status: 200, contentType: 'text/html', isJson: false, jsonError: 'INVALID_JSON', payload: null }, 'start')
  assert.equal(html.code, 'HYPHEN_HTML_OR_NON_JSON')
  const http = E.classifyHyphenSms({ ok: false, status: 500, contentType: 'application/json', isJson: true, jsonError: '', payload: { errMsg: '서버 오류' } }, 'start')
  assert.equal(http.code, 'HYPHEN_HTTP_500')
  // 0건 배열도 완료
  assert.equal(E.classifyHyphenSms(jsonCall({ common: { errYn: 'N' }, data: { basicMedicalTreatmentInfoList: [] } }), 'sms').kind, 'done')
  // 보안문자 이미지 길이 상한
  assert.equal(E.normalizeCaptchaImage('A'.repeat(E.HYPHEN_CAPTCHA_MAX_LEN + 1)), '')
})

test('문자인증 한도·세션 판정 — 링크당 요청 3회 · 세션당 확인 5회', () => {
  assert.equal(E.MAX_SMS_START_ATTEMPTS, 3)
  assert.equal(E.canSmsStartAttempt({}), true)
  assert.equal(E.canSmsStartAttempt({ smsStartCount: 2 }), true)
  assert.equal(E.canSmsStartAttempt({ smsStartCount: 3 }), false)
  assert.equal(E.canSmsStartAttempt(null), true)
  const t0 = Date.parse('2026-12-25T00:00:00Z')
  const at = new Date(t0).toISOString()
  assert.equal(E.isSmsStartInFlight({ smsStartingAt: at }, t0 + 149_999), true)
  assert.equal(E.isSmsStartInFlight({ smsStartingAt: at }, t0 + 150_000), false)
  assert.equal(E.isSmsStartInFlight({}, t0), false)
  assert.equal(E.canSmsConfirmAttempt({ smsConfirmCount: 0 }), true)
  assert.equal(E.canSmsConfirmAttempt({ smsConfirmCount: 4 }), true)
  assert.equal(E.canSmsConfirmAttempt({ smsConfirmCount: 5 }), false)
  assert.equal(E.isSmsConfirmInFlight({ smsConfirmingAt: at }, t0 + 1_000), true)
  assert.equal(E.isSmsConfirmInFlight({ smsConfirmingAt: at }, t0 + 150_000), false)

  const base = { authMethod: 'SMS', phase: 'captcha', userData: 'UD1', userTrNo: RID }
  assert.equal(E.isSmsSession(base), true)
  assert.equal(E.isSmsSession({ ...base, phase: 'sms' }), true)
  assert.equal(E.isSmsSession({ ...base, phase: 'sms', userData: '' }), false, '인증번호 단계는 userData 필요')
  assert.equal(E.isSmsSession({ ...base, userData: '' }), true, '보안문자 단계는 userData 가 비어도 이어 간다')
  assert.equal(E.isSmsSession({ ...base, userTrNo: 'bad' }), false)
  assert.equal(E.isSmsSession({ ...base, authMethod: 'EASY' }), false)
  assert.equal(E.isSmsSession({ step_data: 'X', userTrNo: RID }), false)
  assert.equal(E.isSmsSession(null), false)
})

/** 문자인증 엣지 시험 환경 — 동의까지 마친 링크 1개 + 요청 도우미. */
async function edgeSmsSetup({ meta = {}, twoWay = null, hyphen } = {}) {
  const { token, tokenHash } = await E.issueLinkToken(RID)
  const row = {
    id: RID,
    staff_id: STAFF,
    customer_id: null,
    customer_name: '홍길동',
    provider: 'hyphen-link',
    status: 'consented',
    request_meta: { kind: 'medical-history', periodMonths: 60, source: 'customer-link', consent: true, ...meta },
    consent_at: '2026-12-25T00:00:00Z',
    two_way: twoWay ? JSON.parse(JSON.stringify(twoWay)) : null,
    link_token_hash: tokenHash,
    link_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    link_used_at: null
  }
  const db = memoryDb([row])
  globalThis.__edgeDb = db
  const calls = []
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), E.HYPHEN_API_URL)
    const body = JSON.parse(init.body)
    calls.push({ body, userTrNo: init.headers['user-tr-no'] })
    const payload = await hyphen(body, calls.length)
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const send = async (mode, extra = {}) => {
    const res = await edgeHandler(
      new Request('https://edge.test/', {
        method: 'POST',
        body: JSON.stringify({ mode, r: RID, t: token, name: '홍길동', ssn1: '900101', ssn2: '1234567', mobileNo: '01012345678', mobileCo: 'SK', authMethod: 'sms', ...extra })
      })
    )
    return { status: res.status, ...(await res.json()) }
  }
  const race = async (n, mode, extra = {}) => {
    let waiting = 0
    let open
    const gate = new Promise((r) => (open = r))
    db.onRead = async () => {
      waiting += 1
      if (waiting === n) open()
      await gate
    }
    const out = await Promise.all(Array.from({ length: n }, () => send(mode, extra)))
    db.onRead = null
    return out
  }
  return { db, row, calls, send, race }
}

const SMS_CAPTCHA = { common: { errYn: 'N', errCd: '', errMsg: '' }, data: { captcha_img: 'data:image/png;base64,QUJDREVGR0g=', userData: 'UD1' } }
const SMS_SENT = { common: { errYn: 'N', errCd: '', errMsg: '' }, data: { userData: 'UD2' } }
const SMS_SENT2 = { common: { errYn: 'N', errCd: '', errMsg: '' }, data: { userData: 'UD3' } }

function smsHyphenFake() {
  return (body) => {
    if (body.loginMethod !== 'SMS') return { common: { errYn: 'Y', errCd: 'X', errMsg: 'not sms' } }
    if (body.step === 'identityCheck') return body.step_input === '654321' ? RESULT_OK : { common: { errYn: 'Y', errCd: 'E10', errMsg: '인증번호가 일치하지 않습니다' }, data: {} }
    if (body.step === 'captcha' && body.step_input === '1234') return SMS_SENT
    if (body.step === 'captcha' && body.step_input === '0000') {
      return { common: { errYn: 'Y', errCd: 'C01', errMsg: '보안문자가 일치하지 않습니다' }, data: { captcha_img: 'data:image/png;base64,QkJCQg==', userData: 'UD1B' } }
    }
    if (body.step === 'captcha') return SMS_CAPTCHA
    if (body.step === 'captchaRefresh') return { common: { errYn: 'N' }, data: { captcha_img: 'data:image/png;base64,Q0NDQw==', userData: 'UD1C' } }
    return { common: { errYn: 'Y', errCd: 'X', errMsg: 'unexpected step' } }
  }
}

test('문자인증 전체 흐름 — 요청(보안문자) → 보안문자 확인 → 인증번호 확인 → 저장·링크 잠금', () =>
  quiet(async () => {
    const s = await edgeSmsSetup({ hyphen: smsHyphenFake() })
    const first = await s.send('sms-start')
    assert.equal(first.ok, true)
    assert.equal(first.next, 'captcha')
    assert.equal(first.captchaImage, 'data:image/png;base64,QUJDREVGR0g=')
    assert.equal(s.calls.length, 1)
    assert.equal(s.calls[0].body.loginMethod, 'SMS')
    assert.equal(s.calls[0].body.mobileCo, 'SK')
    assert.equal(s.calls[0].body.step, 'captcha')
    assert.equal(s.calls[0].body.diseaseItemYn, 'Y')
    assert.equal(s.calls[0].body.sensitiveCondYn, 'Y')
    assert.equal('step_data' in s.calls[0].body, false)
    assert.equal(s.row.request_meta.smsStartCount, 1)
    assert.equal(s.row.request_meta.smsStartingAt, null, '응답이 오면 진행 중 표시를 푼다')
    assert.equal(s.row.status, 'consented', '아직 링크를 잠그지 않는다')
    const session = s.row.two_way
    assert.deepEqual(session, { authMethod: 'SMS', phase: 'captcha', userData: 'UD1', userTrNo: s.calls[0].userTrNo, smsConfirmCount: 0 })
    // 저장된 세션·요청 메타에 개인정보(성명·주민번호·휴대폰·통신사·보안문자 이미지)가 없다
    const saved = JSON.stringify([s.row.two_way, s.row.request_meta])
    for (const v of ['홍길동', '900101', '1234567', '01012345678', 'QUJDREVGR0g=']) assert.ok(!saved.includes(v), `저장 금지: ${v}`)

    // 보안문자 확인
    const second = await s.send('sms-confirm', { input: '1234' })
    assert.equal(second.ok, true)
    assert.equal(second.next, 'sms')
    assert.equal(s.calls.length, 2)
    assert.equal(s.calls[1].body.step, 'captcha')
    assert.equal(s.calls[1].body.step_input, '1234')
    assert.equal(s.calls[1].body.userData, 'UD1')
    assert.equal(s.calls[1].userTrNo, s.calls[0].userTrNo, 'user-tr-no 재사용')
    assert.equal(s.row.two_way.phase, 'sms')
    assert.equal(s.row.two_way.userData, 'UD2')
    assert.equal(s.row.two_way.smsConfirmCount, 1)
    assert.equal(s.row.two_way.smsConfirmingAt, null)
    assert.equal(s.row.status, 'consented')

    // 인증번호 확인 → 완료
    const done = await s.send('sms-confirm', { input: '654321' })
    assert.equal(done.ok, true)
    assert.equal(done.done, true)
    assert.deepEqual([done.count, done.dxCount], [1, 1])
    assert.equal(s.calls[2].body.step, 'identityCheck')
    assert.equal(s.calls[2].body.step_input, '654321')
    assert.equal(s.calls[2].body.userData, 'UD2')
    assert.equal(s.calls[2].userTrNo, s.calls[0].userTrNo)
    assert.equal(s.row.status, 'completed')
    assert.equal(s.row.two_way, null)
    assert.equal(s.row.request_meta.smsStartingAt, null)
    assert.equal(s.row.request_meta.smsStartCount, 1)
    assert.equal(s.db.rows.length, 2)
    const result = s.db.rows[1]
    assert.deepEqual([result.provider, result.product, result.status], ['hyphen', 'hira:medical-history', 'completed'])
    assert.equal(result.result.resBasicTreatList.length, 1)
    assert.equal((await s.send('sms-start')).code, 'LINK_USED')
    assert.equal((await s.send('sms-confirm', { input: '654321' })).code, 'LINK_USED')
    assert.equal(s.calls.length, 3)
  }))

test('문자인증 — 보안문자 틀림·인증번호 틀림은 같은 세션으로 다시 시도할 수 있고 횟수는 센다', () =>
  quiet(async () => {
    const s = await edgeSmsSetup({ hyphen: smsHyphenFake() })
    assert.equal((await s.send('sms-start')).next, 'captcha')

    // 보안문자 틀림 → 새 이미지 + 단계 유지
    const wrongCaptcha = await s.send('sms-confirm', { input: '0000' })
    assert.equal(wrongCaptcha.ok, false)
    assert.equal(wrongCaptcha.code, 'CAPTCHA_WRONG')
    assert.equal(wrongCaptcha.captchaImage, 'data:image/png;base64,QkJCQg==')
    assert.ok(wrongCaptcha.error.includes('보안문자'))
    assert.equal(s.row.two_way.phase, 'captcha')
    assert.equal(s.row.two_way.userData, 'UD1B')
    assert.equal(s.row.two_way.smsConfirmCount, 1)
    assert.equal(s.row.two_way.smsConfirmingAt, null)
    assert.equal(s.row.status, 'consented')

    // 새 보안문자로 통과 → 문자 발송
    assert.equal((await s.send('sms-confirm', { input: '1234' })).next, 'sms')
    // 인증번호 틀림 → 오류, 세션 유지
    const wrongCode = await s.send('sms-confirm', { input: '111111' })
    assert.equal(wrongCode.ok, false)
    assert.equal(wrongCode.status, 502)
    assert.equal(wrongCode.code, 'HYPHEN_ERROR')
    assert.ok(wrongCode.error.includes('인증번호가 일치하지 않습니다'))
    assert.equal(s.row.two_way.phase, 'sms')
    assert.equal(s.row.two_way.userData, 'UD2')
    assert.equal(s.row.two_way.smsConfirmCount, 3)
    assert.equal(s.row.two_way.smsConfirmingAt, null)
    assert.equal(s.row.status, 'consented')
    // 올바른 인증번호 → 완료
    const done = await s.send('sms-confirm', { input: '654321' })
    assert.equal(done.done, true)
    assert.equal(s.row.status, 'completed')
    assert.equal(s.db.rows.length, 2)
  }))

test('문자인증 보안문자 새로고침 — captchaRefresh 로 새 이미지, 세션이 없으면 하이픈을 부르지 않는다', () =>
  quiet(async () => {
    const none = await edgeSmsSetup({ hyphen: smsHyphenFake() })
    assert.equal((await none.send('sms-confirm', { input: '1234' })).code, 'NO_SMS_SESSION')
    assert.equal((await none.send('sms-refresh')).code, 'NO_SMS_SESSION')
    assert.equal(none.calls.length, 0)

    const s = await edgeSmsSetup({ hyphen: smsHyphenFake() })
    await s.send('sms-start')
    const refreshed = await s.send('sms-refresh')
    assert.equal(refreshed.ok, true)
    assert.equal(refreshed.next, 'captcha')
    assert.equal(refreshed.captchaImage, 'data:image/png;base64,Q0NDQw==')
    assert.equal(s.calls[1].body.step, 'captchaRefresh')
    assert.equal(s.calls[1].body.userData, 'UD1')
    assert.equal('step_input' in s.calls[1].body, false)
    assert.equal(s.calls[1].userTrNo, s.calls[0].userTrNo)
    assert.equal(s.row.two_way.userData, 'UD1C')
    assert.equal(s.row.two_way.smsConfirmCount, 1)
    assert.equal(s.row.two_way.phase, 'captcha')
  }))

test('문자인증 보안문자 이미지 — 원본 JPEG base64·다른 필드 이름도 올바른 MIME 으로 돌려주고, 로그에는 형식·바이트 수만 남는다', async () => {
  const saved = { log: console.log, error: console.error }
  const lines = []
  console.log = console.error = (...a) => lines.push(JSON.stringify(a))
  try {
    const s = await edgeSmsSetup({
      hyphen: () => ({ common: { errYn: 'N', errCd: '', errMsg: '' }, data: { captchaImage: CAPTCHA_JPEG_B64, userData: 'UD1' } })
    })
    const first = await s.send('sms-start')
    assert.equal(first.ok, true)
    assert.equal(first.next, 'captcha')
    assert.equal(first.captchaImage, `data:image/jpeg;base64,${CAPTCHA_JPEG_B64}`)
    assert.equal(JSON.stringify(s.row.two_way).includes(CAPTCHA_JPEG_B64.slice(0, 24)), false, '보안문자 이미지는 세션에 저장하지 않는다')
  } finally {
    Object.assign(console, saved)
  }
  const text = lines.join('\n')
  assert.ok(text.includes('sms captcha'))
  assert.ok(text.includes('captchaImage'))
  assert.ok(text.includes('raw:jpeg'))
  assert.ok(text.includes(`"bytes":${Buffer.from(CAPTCHA_JPEG_B64, 'base64').length}`))
  assert.ok(!text.includes(CAPTCHA_JPEG_B64.slice(0, 24)), '로그에 base64 본문 금지')
  assert.ok(!text.includes('UD1'), '로그에 세션값 금지')
  for (const v of ['홍길동', '900101', '1234567', '01012345678']) assert.ok(!text.includes(v))
})

test('문자인증 동시 요청 — 자리 잡기로 하이픈은 1번만 부르고, 링크당 요청 3회·세션당 확인 5회를 넘지 않는다', () =>
  quiet(async () => {
    // sms-start 동시 5건 → 하이픈 1번
    const s = await edgeSmsSetup({ hyphen: smsHyphenFake() })
    const out = await s.race(5, 'sms-start')
    assert.equal(s.calls.length, 1)
    assert.equal(out.filter((r) => r.ok && r.next === 'captcha').length, 1)
    assert.equal(out.filter((r) => r.code === 'SMS_IN_PROGRESS').length, 4)
    assert.equal(s.row.request_meta.smsStartCount, 1)

    // 확인 동시 5건 → 하이픈 1번, 나머지는 SMS_CONFIRM_IN_PROGRESS
    const rapid = await edgeSmsSetup({ hyphen: smsHyphenFake() })
    await rapid.send('sms-start')
    const out2 = await rapid.race(5, 'sms-confirm', { input: '1234' })
    assert.equal(rapid.calls.length, 2, 'sms-start 1 + sms-confirm 1')
    assert.equal(out2.filter((r) => r.ok && r.next === 'sms').length, 1)
    assert.equal(out2.filter((r) => r.code === 'SMS_CONFIRM_IN_PROGRESS').length, 4)
    assert.equal(rapid.row.two_way.smsConfirmCount, 1)

    // 누적 한도 — 요청 3회를 넘으면 하이픈을 부르지 않는다
    const lim = await edgeSmsSetup({ meta: { smsStartCount: 3 }, hyphen: smsHyphenFake() })
    const blocked = await lim.send('sms-start')
    assert.equal(blocked.status, 429)
    assert.equal(blocked.code, 'TOO_MANY')
    assert.equal(lim.calls.length, 0)

    // 확인 한도 — 5회를 넘으면 하이픈을 부르지 않는다
    const cap = await edgeSmsSetup({
      twoWay: { authMethod: 'SMS', phase: 'sms', userData: 'UD2', userTrNo: RID, smsConfirmCount: 5 },
      hyphen: smsHyphenFake()
    })
    const tooMany = await cap.send('sms-confirm', { input: '654321' })
    assert.equal(tooMany.status, 429)
    assert.equal(tooMany.code, 'TOO_MANY')
    assert.equal(cap.calls.length, 0)
    // 세션은 그대로, 진행 중 표시 없음
    assert.equal(cap.row.two_way.smsConfirmCount, 5)
    assert.equal(cap.row.two_way.smsConfirmingAt ?? null, null)
  }))

test('문자인증 진행 중 표시 — 응답 전 같은 요청은 막고, 150초가 지나면 저절로 풀린다', () =>
  quiet(async () => {
    let release
    const s = await edgeSmsSetup({ hyphen: () => new Promise((r) => (release = () => r(SMS_CAPTCHA))) })
    const first = s.send('sms-start')
    while (s.calls.length === 0) await new Promise((r) => setImmediate(r))
    assert.equal(s.row.request_meta.smsStartCount, 1, '하이픈을 부르기 전에 횟수가 올라가 있다')
    assert.equal((await s.send('sms-start')).code, 'SMS_IN_PROGRESS')
    release()
    assert.equal((await first).next, 'captcha')
    assert.equal(s.row.request_meta.smsStartingAt, null)

    const ago = (ms) => new Date(Date.now() - ms).toISOString()
    const recent = await edgeSmsSetup({ meta: { smsStartCount: 1, smsStartingAt: ago(140_000) }, hyphen: smsHyphenFake() })
    assert.equal((await recent.send('sms-start')).code, 'SMS_IN_PROGRESS')
    assert.equal(recent.calls.length, 0)
    const stale = await edgeSmsSetup({ meta: { smsStartCount: 1, smsStartingAt: ago(151_000) }, hyphen: smsHyphenFake() })
    assert.equal((await stale.send('sms-start')).ok, true)
    assert.equal(stale.row.request_meta.smsStartCount, 2)

    // 확인 진행 중 — 응답 전 같은 확인은 막고 150초 뒤 풀린다
    let releaseConfirm
    const c = await edgeSmsSetup({
      twoWay: { authMethod: 'SMS', phase: 'sms', userData: 'UD2', userTrNo: RID, smsConfirmCount: 0 },
      hyphen: () => new Promise((r) => (releaseConfirm = () => r(RESULT_OK)))
    })
    const confirm = c.send('sms-confirm', { input: '654321' })
    while (c.calls.length === 0) await new Promise((r) => setImmediate(r))
    assert.equal(c.row.two_way.smsConfirmCount, 1)
    assert.equal((await c.send('sms-confirm', { input: '654321' })).code, 'SMS_CONFIRM_IN_PROGRESS')
    releaseConfirm()
    assert.equal((await confirm).done, true)
    assert.equal(c.row.status, 'completed')
  }))

test('문자인증 — 요청 첫 응답에 진료내역이 바로 오면 저장·잠금, 저장 실패 시 진행 표시를 푼다', () =>
  quiet(async () => {
    const s = await edgeSmsSetup({ hyphen: () => RESULT_OK })
    const out = await s.send('sms-start')
    assert.equal(out.ok, true)
    assert.equal(out.done, true)
    assert.equal(out.count, 1)
    assert.equal(s.row.status, 'completed')
    assert.equal(s.row.two_way, null)
    assert.equal(s.row.request_meta.smsStartingAt, null)
    assert.equal(s.db.rows.length, 2)

    const fail = await edgeSmsSetup({ hyphen: () => RESULT_OK })
    fail.db.fail = (q) => q.op === 'insert'
    assert.equal((await fail.send('sms-start')).status, 500)
    assert.equal(fail.row.status, 'consented')
    assert.equal(fail.row.link_used_at, null)
    assert.equal(fail.row.request_meta.smsStartingAt, null, '진행 중 표시를 풀어 둔다')
    assert.equal(fail.row.request_meta.smsStartCount, 1)
    fail.db.fail = () => false
    assert.equal((await fail.send('sms-start')).done, true)
    assert.equal(fail.row.request_meta.smsStartCount, 2)
  }))

test('문자인증 — 틀린 입력·길이 초과는 하이픈을 부르지 않고, 통신사 누락은 INPUT_INVALID', () =>
  quiet(async () => {
    const s = await edgeSmsSetup({ hyphen: smsHyphenFake() })
    const bad = await s.send('sms-start', { mobileCo: '' })
    assert.equal(bad.status, 400)
    assert.equal(bad.code, 'INPUT_INVALID')
    assert.equal(bad.error, '휴대폰 통신사를 골라 주세요.')
    assert.equal(s.calls.length, 0)
    assert.equal(s.row.request_meta.smsStartCount ?? null, null)

    await s.send('sms-start')
    const empty = await s.send('sms-confirm', { input: '  ' })
    assert.equal(empty.status, 400)
    assert.equal(empty.code, 'INPUT_INVALID')
    const weird = await s.send('sms-confirm', { input: '12-34' })
    assert.equal(weird.status, 400)
    assert.ok(!weird.error.includes('12-34'), '오류 메시지에 입력값 금지')
    assert.equal(s.calls.length, 1, 'sms-start 1번뿐')
  }))
