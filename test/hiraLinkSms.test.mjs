/**
 * 건강기록 조회 고객 링크 — 솔라피 자동 문자 발송 테스트.
 * 실행: node --test test/hiraLinkSms.test.mjs
 *
 * 검증 범위:
 *  1) 공용 규칙(src/shared/insurance/hiraLinkSms.ts): 휴대폰 검증·마스킹, 허용 링크(오픈 릴레이 차단),
 *     문자 문구(SMS/LMS·가린 이름·24시간 안내), 솔라피 본문, 시크릿 이름, 로그 마스킹
 *  2) 엣지 함수 send-hira-link-sms 실제 실행(esbuild 번들 + 가짜 supabase/솔라피 fetch — 외부 API 안 부름):
 *     JWT·활성 직원만, 번호 검증, 링크 화이트리스트, 솔라피 HMAC·본문, SOLAPI_NOT_CONFIGURED 503,
 *     솔라피 오류·네트워크 오류 처리, 로그에 번호 원문·토큰 없음
 *  3) 화면 상태 reducer + 컴포넌트 첫 렌더 + 소스 불변식(실시간 알림·복사 버튼 유지)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-hira-link-sms-'))

// ── 1) 공용 규칙 + 화면 상태 reducer ────────────────────────────────────────────
const sharedBundle = await build({
  stdin: {
    contents: `
      export * as rules from './src/shared/insurance/hiraLinkSms.ts'
      export * as ui from './src/renderer/src/services/health-record/hiraLinkSmsUi.ts'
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
const sharedFile = join(dir, 'shared.mjs')
await writeFile(sharedFile, sharedBundle.outputFiles[0].text, 'utf8')
const { rules: R, ui: U } = await import(pathToFileURL(sharedFile).href)

const RID = '11111111-2222-4333-8444-555555555555'
const TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4'
const AUTH_URL = `https://sj-invest.pages.dev/?hira-auth=1&r=${RID}&t=${TOKEN}`
const UPLOAD_URL = `https://sj-invest.pages.dev/?hira-upload=1&r=${RID}&t=${TOKEN}`

// ── 휴대폰 번호 ────────────────────────────────────────────────────────────────

test('휴대폰 번호 — 하이픈·공백을 빼고 010 11자리만 받는다 (+82 10 → 010)', () => {
  assert.equal(R.normalizePhone('010-1234-5678'), '01012345678')
  assert.equal(R.normalizePhone('010 1234 5678'), '01012345678')
  assert.equal(R.normalizePhone('+82 10-1234-5678'), '01012345678')
  assert.equal(R.normalizePhone('821012345678'), '01012345678')
  assert.equal(R.phoneProblem('010-1234-5678'), null)
  assert.equal(R.phoneProblem('01012345678'), null)
  assert.equal(R.phoneProblem('+821012345678'), null)
  // 틀린 번호
  assert.match(R.phoneProblem(''), /입력/)
  assert.match(R.phoneProblem('010-1234-567'), /확인/)
  assert.match(R.phoneProblem('010123456789'), /확인/)
  assert.match(R.phoneProblem('011-1234-5678'), /확인/)
  assert.match(R.phoneProblem('02-123-4567'), /확인/)
  assert.match(R.phoneProblem('abc'), /숫자/)
  // 입력 칸 표시 — 하이픈 자동
  assert.equal(R.formatPhoneInput('010'), '010')
  assert.equal(R.formatPhoneInput('0101234'), '010-1234')
  assert.equal(R.formatPhoneInput('01012345678'), '010-1234-5678')
  assert.equal(R.formatPhoneInput('010-1234-5678'), '010-1234-5678')
  assert.equal(R.formatPhoneInput('010123456789999'), '010-1234-5678', '11자리까지만')
  // 마스킹 — 끝 4자리만
  assert.equal(R.maskPhone('01012345678'), '010-****-5678')
  assert.equal(R.maskPhone('010-1234-5678'), '010-****-5678')
  assert.equal(R.maskPhone(''), '****')
  // sms: 대체 링크 — 번호 + 인코딩된 본문
  const href = R.smsHref('010-1234-5678', '안녕\n링크 https://x.test/?a=1&b=2')
  assert.ok(href.startsWith('sms:01012345678?body='))
  assert.equal(decodeURIComponent(href.slice('sms:01012345678?body='.length)), '안녕\n링크 https://x.test/?a=1&b=2')
})

test('고객 이름 — 문자에는 가운데를 가린 표시 이름만 (김세종 → 김○종)', () => {
  assert.equal(R.maskName('홍길동'), '홍○동')
  assert.equal(R.maskName('김세종'), '김○종')
  assert.equal(R.maskName('홍길'), '홍○')
  assert.equal(R.maskName('홍'), '홍')
  assert.equal(R.maskName('김○수'), '김○수')
  assert.equal(R.maskName('010-1234-5678'), '')
  assert.equal(R.maskName('  '), '')
  assert.equal(R.maskName('홍길동!@#'), '홍○동')
})

// ── 링크 주소 검증(오픈 릴레이 방지) ───────────────────────────────────────────────

test('보낼 링크 — 우리 사이트(https://sj-invest.pages.dev)의 두 고객 링크 형식만 통과', () => {
  const auth = R.checkHiraLinkUrl(AUTH_URL)
  assert.equal(auth.ok, true)
  assert.equal(auth.kind, 'hyphen_auth')
  assert.equal(auth.origin, 'https://sj-invest.pages.dev')
  assert.equal(auth.requestId, RID)

  const upload = R.checkHiraLinkUrl(UPLOAD_URL)
  assert.equal(upload.ok, true)
  assert.equal(upload.kind, 'pdf_upload')

  // 종류를 함께 주면 주소와 같아야 한다
  assert.equal(R.checkHiraLinkUrl(AUTH_URL, { kind: 'hyphen_auth' }).ok, true)
  const mismatch = R.checkHiraLinkUrl(AUTH_URL, { kind: 'pdf_upload' })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'URL_KIND_MISMATCH')
  const badKind = R.checkHiraLinkUrl(AUTH_URL, { kind: 'phishing' })
  assert.equal(badKind.ok, false)
  assert.equal(badKind.code, 'KIND_INVALID')
})

test('보낼 링크 — 다른 사이트·http·다른 경로·임의 쿼리는 모두 거부(피싱 문자 릴레이 차단)', () => {
  assert.equal(R.checkHiraLinkUrl('').code, 'URL_REQUIRED')
  assert.equal(R.checkHiraLinkUrl('   ').code, 'URL_REQUIRED')
  const rejected = [
    'https://evil.example/?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev.evil.example/?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'https://evil.sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev@evil.example/?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'http://sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev/other?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=' + TOKEN + '#evil',
    'https://sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=' + TOKEN + '&next=https://evil.example',
    'https://sj-invest.pages.dev/?hira-auth=0&r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev/?hira-auth=1&hira-upload=1&r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev/?r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev/?hira-auth=1&r=not-a-uuid&t=' + TOKEN,
    'https://sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=short',
    'https://sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=' + TOKEN + '&hira-auth=1',
    'javascript:alert(1)',
    'ftp://sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=' + TOKEN
  ]
  for (const u of rejected) {
    const r = R.checkHiraLinkUrl(u)
    assert.equal(r.ok, false, `거부되어야 한다: ${u}`)
    assert.equal(r.code, 'URL_NOT_ALLOWED', u)
  }
  // 너무 긴 링크
  const long = AUTH_URL + '&x='.padEnd(700, 'a')
  assert.equal(R.checkHiraLinkUrl(long).ok, false)
  // 허용 origin 을 추가로 줄 때 — https origin 만 인정
  assert.deepEqual(R.parseAllowedOrigins('https://jh.example/, http://no.example, https://x.example/path, javascript:alert(1)'), ['https://jh.example'])
  const extraUrl = `https://jh.example/?hira-auth=1&r=${RID}&t=${TOKEN}`
  assert.equal(R.checkHiraLinkUrl(extraUrl).ok, false, '기본 허용 목록에는 없다')
  assert.equal(R.checkHiraLinkUrl(extraUrl, { extraOrigins: ['https://jh.example'] }).ok, true)
})

// ── 문자 문구·솔라피 본문·로그 ───────────────────────────────────────────────────

test('간편인증(문자·카톡) 문구 — 확정 문구 그대로 + 링크(이름·24시간·상병코드 안내 없음), 90바이트 넘으면 LMS', () => {
  const EXPECTED_AUTH = [
    '삼성화재금융서비스 | SJ INVEST',
    '',
    '원활한 상담을 위해 건강보험심사평가원(심평원)',
    '진료기록 확인을 요청드립니다.',
    '',
    '병원 기록을 바탕으로 누락된 보험금이 있는지',
    '점검하여 상세히 설명드리겠습니다.',
    '',
    '아래 보안 페이지에서 본인 확인을 완료해 주세요.',
    AUTH_URL
  ].join('\n')
  const auth = R.buildHiraLinkSmsMessage({ kind: 'hyphen_auth', url: AUTH_URL, customerName: '홍길동', brandName: 'SJ INVEST' })
  assert.equal(auth.type, 'LMS')
  assert.ok(auth.bytes > R.SMS_MAX_BYTES)
  assert.equal(auth.text, EXPECTED_AUTH, '확정 문구를 한 글자도 바꾸지 않고 링크만 채운다')
  assert.equal(R.buildHiraAuthGuideText(AUTH_URL), EXPECTED_AUTH)
  assert.equal(auth.subject, '삼성화재금융서비스 | SJ INVEST 진료기록 확인 안내')
  assert.ok(!auth.text.includes('홍길동') && !auth.text.includes('홍○동'), '이름은 넣지 않는다')
  for (const gone of ['24시간', '상병코드', '카카오톡 [확인]', '1번 인증', '비용 0원', '[SJ INVEST] 홍○동님,']) {
    assert.ok(!auth.text.includes(gone), `이전 문구가 남지 않는다: ${gone}`)
  }
  // 이름·브랜드를 안 주거나 다른 브랜드를 줘도 같은 확정 문구
  assert.equal(R.buildHiraLinkSmsMessage({ kind: 'hyphen_auth', url: AUTH_URL }).text, EXPECTED_AUTH)
  assert.equal(R.buildHiraLinkSmsMessage({ kind: 'hyphen_auth', url: AUTH_URL, brandName: 'JH FLOW' }).text, EXPECTED_AUTH)

  // pdf_upload(0원 PDF 업로드) 문구는 성격이 달라 그대로 둔다
  const upload = R.buildHiraLinkSmsMessage({ kind: 'pdf_upload', url: UPLOAD_URL, customerName: '', brandName: 'JH FLOW' })
  assert.ok(upload.text.includes('[JH FLOW] 심평원 진료정보 PDF를'))
  assert.ok(!upload.text.includes('님,'), '이름이 없으면 이름 자리를 비운다')
  assert.ok(upload.text.includes('0원 · 10초'))
  assert.ok(upload.text.includes(UPLOAD_URL))
  assert.ok(upload.text.includes('24시간 이내 1회용'))
  assert.ok(upload.subject.includes('심평원 PDF 업로드'))

  // 문자 종류 규칙
  assert.equal(R.smsTypeFor('짧은 문자'), 'SMS')
  assert.equal(R.smsTypeFor('가'.repeat(61)), 'LMS')
  assert.equal(R.utf8Bytes('가'), 3)
})

test('솔라피 본문 — to·from 은 숫자만, LMS 만 subject, SMS 엔 subject 없음', () => {
  const lms = R.buildSolapiSmsPayload({ to: '010-1234-5678', from: '02-1234-5678', text: '본문', type: 'LMS', subject: '제목' })
  assert.deepEqual(lms, { message: { to: '01012345678', from: '0212345678', type: 'LMS', text: '본문', subject: '제목' } })
  const sms = R.buildSolapiSmsPayload({ to: '01012345678', from: '0212345678', text: '본문', type: 'SMS', subject: '제목' })
  assert.deepEqual(sms, { message: { to: '01012345678', from: '0212345678', type: 'SMS', text: '본문' } })
  assert.equal('subject' in sms.message, false)
})

test('시크릿 이름 · 로그 마스킹 — 값이 아니라 이름만, 번호는 끝 4자리만', () => {
  assert.deepEqual(R.missingSolapiSecrets({ apiKey: '', apiSecret: '', senderPhone: '' }), ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER_PHONE'])
  assert.deepEqual(R.missingSolapiSecrets({ apiKey: 'k', apiSecret: 's', senderPhone: '0212345678' }), [])
  assert.deepEqual(R.missingSolapiSecrets({ apiKey: 'k', apiSecret: 's', senderPhone: '123' }), ['SOLAPI_SENDER_PHONE'])
  assert.deepEqual(R.SOLAPI_REQUIRED_SECRETS, ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER_PHONE'])

  const meta = R.smsLogMeta({ kind: 'hyphen_auth', toPhone: '01012345678', type: 'LMS', ok: true })
  assert.deepEqual(meta, { kind: 'hyphen_auth', to: '010-****-5678', type: 'LMS', ok: true })
  const logged = JSON.stringify(meta)
  assert.ok(!logged.includes('01012345678') && !logged.includes('1234-5678'), '로그에 번호 원문 금지')

  // 솔라피 오류 문구에 번호가 섞여 와도 가린다
  const err = R.safeProviderError('invalid receiver 01012345678 / 010-1234-5678', '01012345678')
  assert.ok(!err.includes('01012345678') && !err.includes('010-1234-5678'))
  assert.ok(err.includes('010-****-5678'))
  assert.equal(R.safeProviderError('x'.repeat(500), '01012345678').length, 200)

  // 완료 문구 (브리프 문구 그대로)
  assert.equal(R.hiraLinkSmsSentText('hyphen_auth', '010-****-1234'), '✅ 010-****-1234로 발송 완료! 고객님 인증 끝나면 여기로 바로 알림 와요')
  assert.equal(R.hiraLinkSmsSentText('pdf_upload', '010-****-1234'), '✅ 010-****-1234로 발송 완료! 고객님이 PDF 올리면 여기로 바로 알림 와요')
})

// ── 2) 엣지 함수 실제 실행 ──────────────────────────────────────────────────────

const edgeBundle = await build({
  entryPoints: [join(root, 'supabase/functions/send-hira-link-sms/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-edge-supabase',
      setup(b) {
        b.onResolve({ filter: /^jsr:/ }, (a) => ({ path: a.path, namespace: 'edge-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'edge-stub' }, () => ({
          loader: 'js',
          contents: 'export const createClient = (url, key) => globalThis.__edgeCreateClient(url, key)'
        }))
      }
    }
  ]
})
const edgeFile = join(dir, 'edge.mjs')
await writeFile(edgeFile, edgeBundle.outputFiles[0].text, 'utf8')

const BASE_ENV = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  SOLAPI_API_KEY: 'test-key',
  SOLAPI_API_SECRET: 'test-secret',
  SOLAPI_SENDER_PHONE: '02-1234-5678'
}
const EDGE_ENV = { ...BASE_ENV }
let edgeHandler = null
globalThis.Deno = { env: { get: (k) => EDGE_ENV[k] }, serve: (h) => { edgeHandler = h } }
await import(pathToFileURL(edgeFile).href)

/** 인메모리 가짜 Supabase — caller.auth.getUser + admin.from('profiles'). */
function makeBackend(opts = {}) {
  class Query {
    constructor(table) {
      this.table = table
      this.cols = '*'
      this.filters = []
      this.single = false
      this.insertRow = undefined
    }
    insert(row) {
      this.insertRow = row
      return this
    }
    select(cols = '*') {
      this.cols = cols
      return this
    }
    eq(k, v) {
      this.filters.push([k, v])
      return this
    }
    maybeSingle() {
      this.single = true
      return this
    }
    run() {
      if (this.table === 'staff_sms_usage_logs') {
        if (this.insertRow && opts.onUsageInsert) opts.onUsageInsert(this.insertRow)
        return { data: null, error: opts.usageInsertError ?? null }
      }
      if (this.table === 'profiles') {
        if (opts.profileError) return { data: null, error: { message: 'db down' } }
        const raw = opts.profile === undefined ? { role: 'fc', status: 'active' } : opts.profile
        const profile = raw ? { id: opts.callerId ?? 'staff-1', ...raw } : null
        const match = profile && this.filters.every(([k, v]) => profile[k] === v)
        return { data: match ? profile : null, error: null }
      }
      return { data: null, error: null }
    }
    then(resolveFn, rejectFn) {
      try {
        return Promise.resolve(this.run()).then(resolveFn, rejectFn)
      } catch (e) {
        return Promise.reject(e).catch(rejectFn)
      }
    }
  }
  const admin = { from: (t) => new Query(t) }
  const caller = {
    auth: {
      getUser: async () => {
        if (opts.throwAuth) throw new Error('auth down')
        return { data: { user: opts.callerId === null ? null : { id: opts.callerId ?? 'staff-1' } } }
      }
    }
  }
  globalThis.__edgeCreateClient = (_url, key) => (key === 'service-key' ? admin : caller)
}

function edgeRequest(body, headers = { Authorization: 'Bearer staff-jwt' }) {
  return new Request('https://edge.test/send-hira-link-sms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
}

/** 가짜 솔라피 fetch — 외부로 나가지 않는다. */
function installFetch(mode = 'ok') {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null })
    if (mode === 'throw') throw new Error('network down')
    if (mode === '500') return { ok: false, status: 500, json: async () => ({ errorMessage: 'internal error' }) }
    if (mode === '400') return { ok: false, status: 400, json: async () => ({ errorMessage: 'invalid receiver 01012345678 / 010-1234-5678' }) }
    if (mode === 'no-id') return { ok: true, status: 200, json: async () => ({ statusCode: '2000' }) }
    if (mode === 'nonjson') return { ok: true, status: 200, json: async () => { throw new Error('bad json') } }
    return { ok: true, status: 200, json: async () => ({ messageId: 'msg-1', groupId: 'grp-1', statusCode: '2000' }) }
  }
  return calls
}

/** 실행 중 콘솔 출력을 모아 둔다 — 로그에 번호 원문·토큰이 없는지 확인용. */
async function captureLogs(fn) {
  const logs = []
  const origLog = console.log
  const origErr = console.error
  console.log = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  console.error = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  try {
    const result = await fn()
    return { result, logs }
  } finally {
    console.log = origLog
    console.error = origErr
  }
}

function resetEnv() {
  for (const k of Object.keys(EDGE_ENV)) delete EDGE_ENV[k]
  Object.assign(EDGE_ENV, BASE_ENV)
}

test('엣지 — POST 만, OPTIONS 통과', async () => {
  makeBackend()
  const opt = await edgeHandler(new Request('https://edge.test/send-hira-link-sms', { method: 'OPTIONS' }))
  assert.equal(opt.status, 200)
  const get = await edgeHandler(new Request('https://edge.test/send-hira-link-sms', { method: 'GET' }))
  assert.equal(get.status, 405)
})

test('엣지 — 로그인(JWT) 없으면 401, 솔라피를 부르지 않는다', async () => {
  makeBackend({ callerId: null })
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL }))
  assert.equal(res.status, 401)
  assert.equal((await res.json()).code, 'UNAUTHORIZED')
  assert.equal(calls.length, 0)
})

test('엣지 — 활성 직원만: 비활성·차단·프로필 없음 → 403 STAFF_INACTIVE', async () => {
  for (const profile of [{ role: 'fc', status: 'inactive' }, { role: 'fc', status: 'blocked' }, { role: 'owner', status: null }, null]) {
    makeBackend({ profile })
    const calls = installFetch('ok')
    const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL }))
    assert.equal(res.status, 403, JSON.stringify(profile))
    assert.equal((await res.json()).code, 'STAFF_INACTIVE')
    assert.equal(calls.length, 0)
  }
  // 프로필 조회 자체가 실패하면 500
  makeBackend({ profileError: true })
  const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL }))
  assert.equal(res.status, 500)
})

test('엣지 — 틀린 번호는 400 PHONE_INVALID (응답에 번호 원문을 되돌려 주지 않는다)', async () => {
  makeBackend()
  for (const bad of ['', '010-1234-567', '02-123-4567', '011-1234-5678', 'abcdefg']) {
    const calls = installFetch('ok')
    const res = await edgeHandler(edgeRequest({ toPhone: bad, url: AUTH_URL }))
    assert.equal(res.status, 400, bad)
    const j = await res.json()
    assert.equal(j.code, 'PHONE_INVALID')
    if (bad) assert.ok(!JSON.stringify(j).includes(bad.replace(/\D/g, '') || bad))
    assert.equal(calls.length, 0)
  }
})

test('엣지 — 허용되지 않은 링크(피싱 릴레이)는 400, 솔라피를 부르지 않는다', async () => {
  makeBackend()
  for (const url of [
    'https://evil.example/?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'http://sj-invest.pages.dev/?hira-auth=1&r=' + RID + '&t=' + TOKEN,
    'https://sj-invest.pages.dev/?next=https://evil.example'
  ]) {
    const calls = installFetch('ok')
    const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url }))
    assert.equal(res.status, 400, url)
    const j = await res.json()
    assert.equal(j.code, 'URL_NOT_ALLOWED')
    assert.equal(calls.length, 0)
  }
  // 링크가 비어 있으면 URL_REQUIRED
  {
    const calls = installFetch('ok')
    const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: '' }))
    assert.equal(res.status, 400)
    assert.equal((await res.json()).code, 'URL_REQUIRED')
    assert.equal(calls.length, 0)
  }
  // 종류가 주소와 다르면 400 URL_KIND_MISMATCH
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL, kind: 'pdf_upload' }))
  assert.equal(res.status, 400)
  assert.equal((await res.json()).code, 'URL_KIND_MISMATCH')
  assert.equal(calls.length, 0)
})

test('엣지 — 정상 발송: 솔라피 HMAC 인증·본문, 마스킹 응답, 로그에 번호·토큰 없음', async () => {
  resetEnv()
  makeBackend()
  const calls = installFetch('ok')
  const { result: res, logs } = await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL, customerName: '홍길동' })))
  assert.equal(res.status, 200)
  const j = await res.json()
  assert.equal(j.ok, true)
  assert.equal(j.kind, 'hyphen_auth')
  assert.equal(j.maskedPhone, '010-****-5678')
  assert.equal(j.messageId, 'msg-1')
  assert.equal(j.type, 'LMS')
  const raw = JSON.stringify(j)
  assert.ok(!raw.includes('01012345678') && !raw.includes('1234-5678'))

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.solapi.com/messages/v4/send')
  assert.equal(calls[0].init.method, 'POST')
  const authHeader = calls[0].init.headers.Authorization
  const m = /^HMAC-SHA256 apiKey=test-key, date=(.+), salt=([0-9a-f]{32}), signature=([0-9a-f]{64})$/.exec(authHeader)
  assert.ok(m, `HMAC 헤더 형식: ${authHeader}`)
  const expectedSig = createHmac('sha256', 'test-secret').update(m[1] + m[2]).digest('hex')
  assert.equal(m[3], expectedSig, '서명은 HMAC-SHA256(secret, date+salt)')
  const body = calls[0].body
  assert.equal(body.message.to, '01012345678')
  assert.equal(body.message.from, '0212345678', '발신번호는 숫자만')
  assert.equal(body.message.type, 'LMS')
  assert.equal(body.message.subject, '삼성화재금융서비스 | SJ INVEST 진료기록 확인 안내')
  assert.equal(body.message.text, R.buildHiraAuthGuideText(AUTH_URL), '엣지가 보내는 문자는 확정 문구 그대로')
  assert.ok(body.message.text.includes(AUTH_URL))
  assert.ok(!body.message.text.includes('홍길동') && !body.message.text.includes('홍○동'), '문구에 이름을 넣지 않는다')
  assert.ok(!body.message.text.includes('24시간') && !body.message.text.includes('상병코드'))

  // 로그에는 마스킹된 번호만 — 원문 번호·토큰·고객 이름 없음
  const logged = logs.join('\n')
  assert.ok(logged.includes('[send-hira-link-sms]'))
  assert.ok(logged.includes('010-****-5678'))
  assert.ok(!logged.includes('01012345678') && !logged.includes('1234-5678'))
  assert.ok(!logged.includes(TOKEN))
  assert.ok(!logged.includes('홍길동'))
})

test('엣지 — pdf_upload 링크는 kind 를 안 보내도 주소로 판별, 이름 없으면 이름 자리 비움', async () => {
  resetEnv()
  makeBackend()
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest({ toPhone: '01012345678', url: UPLOAD_URL, customerName: '' }))
  assert.equal(res.status, 200)
  const j = await res.json()
  assert.equal(j.kind, 'pdf_upload')
  assert.equal(calls[0].body.message.type, 'LMS')
  assert.ok(calls[0].body.message.text.includes('PDF를'))
  assert.ok(!calls[0].body.message.text.includes('님,'))
  assert.ok(calls[0].body.message.text.includes(UPLOAD_URL))
})

test('엣지 — SOLAPI_NOT_CONFIGURED: 시크릿이 없으면 503 + 빠진 키 이름만 (죽지 않는다)', async () => {
  makeBackend()
  const calls = installFetch('ok')

  // 발신번호만 없을 때
  resetEnv()
  delete EDGE_ENV.SOLAPI_SENDER_PHONE
  let res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL }))
  assert.equal(res.status, 503)
  let j = await res.json()
  assert.equal(j.ok, false)
  assert.equal(j.code, 'SOLAPI_NOT_CONFIGURED')
  assert.equal(j.error, '솔라피 문자 발신 설정이 아직 안 돼 있어요.')
  assert.deepEqual(j.missing, ['SOLAPI_SENDER_PHONE'])
  assert.equal(calls.length, 0)

  // 전부 없을 때 — 키 이름 3개만 (값이 아니라 이름)
  resetEnv()
  delete EDGE_ENV.SOLAPI_API_KEY
  delete EDGE_ENV.SOLAPI_API_SECRET
  delete EDGE_ENV.SOLAPI_SENDER_PHONE
  res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL }))
  assert.equal(res.status, 503)
  j = await res.json()
  assert.equal(j.code, 'SOLAPI_NOT_CONFIGURED')
  assert.deepEqual(j.missing, ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER_PHONE'])
  assert.equal(calls.length, 0)

  // 공백만 있는 값도 없는 것으로 본다
  resetEnv()
  EDGE_ENV.SOLAPI_API_KEY = '   '
  res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL }))
  assert.equal(res.status, 503)
  assert.deepEqual((await res.json()).missing, ['SOLAPI_API_KEY'])
  resetEnv()
})

test('엣지 — 솔라피 4xx 오류는 502 SOLAPI_SEND_FAILED, 오류 문구의 번호도 가린다', async () => {
  resetEnv()
  makeBackend()
  installFetch('400')
  const { result: res, logs } = await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL })))
  assert.equal(res.status, 502)
  const j = await res.json()
  assert.equal(j.code, 'SOLAPI_SEND_FAILED')
  assert.equal(j.providerStatus, 400)
  assert.ok(!j.error.includes('01012345678') && !j.error.includes('010-1234-5678'))
  assert.ok(j.error.includes('010-****-5678'))
  assert.ok(!logs.join('\n').includes('01012345678'))
})

test('엣지 — 솔라피 네트워크 오류·500·접수번호 없음 → 502 (결과불명 uncertain)', async () => {
  resetEnv()
  makeBackend()
  for (const mode of ['throw', '500', 'no-id', 'nonjson']) {
    installFetch(mode)
    const res = await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL })))
    assert.equal(res.result.status, 502, mode)
    const j = await res.result.json()
    assert.equal(j.code, 'SOLAPI_SEND_FAILED', mode)
    assert.ok(String(j.error).length > 0)
  }
  // 네트워크 오류·접수번호 없음은 uncertain:true
  installFetch('throw')
  assert.equal((await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL })))).result.status, 502)
  installFetch('no-id')
  const noId = await captureLogs(() => edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: AUTH_URL })))
  assert.equal((await noId.result.json()).uncertain, true)
})

test('엣지 — HIRA_SMS_ALLOWED_ORIGINS 로 다른 브랜드 사이트 origin 을 허용할 수 있다', async () => {
  resetEnv()
  EDGE_ENV.HIRA_SMS_ALLOWED_ORIGINS = 'https://jh.example, http://bad.example'
  makeBackend()
  const calls = installFetch('ok')
  const okUrl = `https://jh.example/?hira-auth=1&r=${RID}&t=${TOKEN}`
  const res = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: okUrl }))
  assert.equal(res.status, 200)
  assert.equal(calls.length, 1)
  // http origin 은 무시된다
  const badRes = await edgeHandler(edgeRequest({ toPhone: '010-1234-5678', url: `http://bad.example/?hira-auth=1&r=${RID}&t=${TOKEN}` }))
  assert.equal(badRes.status, 400)
  resetEnv()
})

// ── 3) 화면 상태 reducer ───────────────────────────────────────────────────────

test('화면 상태 — 번호 확인 → 한 번 더 확인(가린 번호) → 발송 중 → 완료 / 오류', () => {
  let s = U.initialHiraLinkSmsUi()
  assert.equal(s.phase, 'idle')
  // 빈 번호로 누르면 확인 단계 없이 오류
  s = U.hiraLinkSmsUiReducer(s, { type: 'ask' })
  assert.equal(s.phase, 'error')
  assert.equal(s.code, 'PHONE_INVALID')
  assert.match(s.error, /입력/)
  // 번호를 고치면 오류가 지워진다
  s = U.hiraLinkSmsUiReducer(s, { type: 'phone', value: '010-1234-5678' })
  assert.equal(s.phase, 'idle')
  // 누름 → 확인(가린 번호)
  s = U.hiraLinkSmsUiReducer(s, { type: 'ask' })
  assert.equal(s.phase, 'confirm')
  assert.equal(s.maskedPhone, '010-****-5678')
  // 취소 → idle
  assert.equal(U.hiraLinkSmsUiReducer(s, { type: 'cancel' }).phase, 'idle')
  // 발송 시작 → sending (중복 확인·번호 변경 무시)
  s = U.hiraLinkSmsUiReducer(s, { type: 'start' })
  assert.equal(s.phase, 'sending')
  assert.equal(U.hiraLinkSmsUiReducer(s, { type: 'ask' }).phase, 'sending')
  assert.equal(U.hiraLinkSmsUiReducer(s, { type: 'phone', value: '010-9999-8888' }).phone, '010-1234-5678')
  // 완료
  const done = U.hiraLinkSmsUiReducer(s, { type: 'done', maskedPhone: '010-****-5678' })
  assert.equal(done.phase, 'sent')
  assert.equal(done.sentTo, '010-****-5678')
  // 실패(SOLAPI_NOT_CONFIGURED) — 빠진 키 이름 유지
  const fail = U.hiraLinkSmsUiReducer(s, { type: 'fail', error: '솔라피 문자 발신 설정이 아직 안 돼 있어요.', code: 'SOLAPI_NOT_CONFIGURED', missing: ['SOLAPI_SENDER_PHONE'] })
  assert.equal(fail.phase, 'error')
  assert.equal(fail.code, 'SOLAPI_NOT_CONFIGURED')
  assert.deepEqual(fail.missing, ['SOLAPI_SENDER_PHONE'])
  // 다시 번호를 고치면 완료 표시도 지워진다
  const reset = U.hiraLinkSmsUiReducer(done, { type: 'phone', value: '010-2222-3333' })
  assert.equal(reset.phase, 'idle')
  assert.equal(reset.sentTo, '')
})

// ── 컴포넌트 첫 렌더 (정적 렌더, 합성 더미) ─────────────────────────────────────

const uiEntry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import HealthLinkSmsSend from './src/renderer/src/components/health-record/HealthLinkSmsSend'
import HiraQuickSendBar from './src/renderer/src/components/health-record/HiraQuickSendBar'
import HiraManualModePanel from './src/renderer/src/components/health-record/HiraManualModePanel'
export const renderSmsBox = (props) => renderToStaticMarkup(h(HealthLinkSmsSend, props))
export const renderQuickBar = (props) => renderToStaticMarkup(h(HiraQuickSendBar, props))
export const renderManual = (props) => renderToStaticMarkup(h(HiraManualModePanel, props))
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
  loader: { '.ttf': 'text', '.png': 'text', '.jpg': 'text', '.svg': 'text' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
})
const uiFile = join(dir, 'ui.cjs')
await writeFile(uiFile, uiOut.outputFiles[0].text)
const { createRequire } = await import('node:module')
const { renderSmsBox, renderQuickBar, renderManual } = createRequire(import.meta.url)(uiFile)

test('컴포넌트 첫 렌더 — 번호 칸(010-0000-0000) + [⚡ 문자로 바로 발송], 확인 칸은 누르기 전엔 숨김', () => {
  const html = renderSmsBox({ kind: 'hyphen_auth', url: AUTH_URL, customerName: '홍길동', defaultPhone: '01012345678' })
  assert.ok(html.includes('data-testid="hira-sms-send-hyphen_auth"'))
  assert.ok(html.includes('placeholder="010-0000-0000"'))
  assert.ok(html.includes('010-1234-5678'), '고른 고객 번호를 미리 채운다')
  assert.ok(html.includes('⚡ 문자로 바로 발송'))
  assert.ok(!html.includes('문자 보내기'), '확인 칸은 누르기 전에는 없다')
  assert.ok(!html.includes('발송 완료'))
  // 다른 종류도 같은 칸을 쓴다
  const up = renderSmsBox({ kind: 'pdf_upload', url: UPLOAD_URL, customerName: '홍길동' })
  assert.ok(up.includes('data-testid="hira-sms-send-pdf_upload"'))
  assert.ok(up.includes('⚡ 문자로 바로 발송'))
  assert.ok(!up.includes('010-1234-5678'), '번호를 안 주면 비어 있다')
})

test('컴포넌트 첫 렌더 — 맨 위 1줄 바(번호 칸 + [⚡ 문자로 바로 보내기] + [수동 모드]), 수동 모드는 기본 접힘', () => {
  const bar = renderQuickBar({ customerName: '', customerPhone: '', kind: 'medical-history' })
  assert.ok(bar.includes('data-testid="hira-quick-send-bar"'))
  assert.ok(bar.includes('placeholder="010-0000-0000"'))
  assert.ok(bar.includes('⚡ 문자로 바로 보내기'))
  assert.ok(bar.includes('id="hira-manual-toggle"'))
  assert.ok(bar.includes('수동 모드'))
  assert.ok(bar.includes('aria-expanded="false"'))
  assert.ok(!bar.includes('이름 없이 번호만 넣어도'), '중복 2줄 캡션 제거')
  assert.ok(!bar.includes('건당 문자 요금 발생'), '중복 안내 문구 제거')
  assert.ok(!bar.includes('id="hira-manual-panel"'), '수동 모드는 누르기 전에는 접혀 있다')
  assert.ok(!bar.includes('발송 완료'))
  // ①에서 고른 고객이 있으면 번호가 자동으로 쓰인다
  const named = renderQuickBar({ customerName: '홍길동', customerPhone: '01012345678', kind: 'medicine' })
  assert.ok(named.includes('010-1234-5678'), '고른 고객 번호를 미리 채운다')
  assert.ok(!named.includes('이름으로 발송돼요'), '2줄 캡션은 화면에 없다')
  assert.ok(!named.includes('홍길동'), '이름 캡션을 화면에 다시 넣지 않는다')
  assert.ok(!named.includes('id="hira-manual-panel"'))
})

test('컴포넌트 첫 렌더 — [수동 모드] 3종(카톡 복사 · 문자 앱 sms: · 0원 PDF 업로드 링크)', () => {
  // 1줄 발송이 이미 만든 링크가 있으면 새로 만들지 않고 그대로 문자 앱 링크(sms:)를 채운다
  const manual = renderManual({
    phone: '01012345678',
    customerName: '',
    kind: 'medical-history',
    existingHyphenLink: { url: AUTH_URL, shareText: `안내 ${AUTH_URL}` }
  })
  assert.ok(manual.includes('data-testid="hira-manual-panel"'))
  assert.ok(manual.includes('id="hyphen-auth-link-btn"') && manual.includes('카톡 문구 복사'))
  assert.ok(manual.includes('id="hira-upload-link-btn"') && manual.includes('0원 PDF 업로드 링크 만들기 / 복사'))
  assert.ok(manual.includes('id="hira-manual-sms-btn"') && manual.includes('문자 앱으로 열기 (sms:)'))
  assert.ok(manual.includes('href="sms:01012345678?body='), '번호를 채운 sms: 링크')
  assert.ok(manual.includes(encodeURIComponent(AUTH_URL)), '문자 문구에 링크가 미리 채워진다')
  assert.ok(manual.replace(/&amp;/g, '&').includes(`안내 ${AUTH_URL}`), '카톡 문구 상자에 같은 링크')
  assert.ok(!manual.includes('홍길동'), '이름 없이도 링크를 만들 수 있다')

  // 번호·링크가 아직 없으면 sms: 대신 버튼 — 번호가 틀리면 안내하고 링크를 만들지 않는다
  const noLink = renderManual({ phone: '', customerName: '홍길동', kind: 'medicine' })
  assert.ok(noLink.includes('id="hira-manual-sms-btn"'))
  assert.ok(!noLink.includes('href="sms:'), '번호가 없으면 sms: 주소를 만들지 않는다')
  assert.ok(!noLink.includes('hira-upload-link-btn') || noLink.includes('0원 PDF 업로드 링크 만들기 / 복사'))
})

// ── 소스 불변식 ────────────────────────────────────────────────────────────────

test('소스 불변식 — 맨 위 1줄 발송 바 + 수동 모드 3종, ①~③·올린 자료·실시간 알림은 그대로', async () => {
  const panel = await readFile(join(root, 'src/renderer/src/components/health-record/HealthUploadPanel.tsx'), 'utf8')
  assert.ok(panel.includes('<HiraQuickSendBar customerName={customerName} customerId={customerId} customerPhone={customerPhone} kind={kind} />'))
  assert.ok(panel.includes('setCustomerPhone(c.phone ?? \'\')'), '고객을 고르면 번호를 미리 채운다')
  assert.ok(panel.includes("useRealtimeSync(HIRA_UPLOAD_RT_TABLES, () => void reload())"))
  assert.ok(!panel.includes('<HealthLinkSmsSend'), '예전 다단계 링크 상자는 맨 위 1줄 바가 대신한다')
  // 아래쪽 1. 고객 선택 · 2. 자료 종류 · 3. PDF·사진 올리기 · 올린 자료 목록은 그대로 남는다
  assert.ok(panel.includes('1. 고객 선택'))
  assert.ok(panel.includes('2. 자료 종류'))
  assert.ok(panel.includes('3. PDF·사진 올리기'))
  assert.ok(panel.includes('올리고 바로 분석하기'))
  assert.ok(panel.includes('올린 자료'))
  assert.ok(!/console\.log/.test(panel))

  const bar = await readFile(join(root, 'src/renderer/src/components/health-record/HiraQuickSendBar.tsx'), 'utf8')
  assert.ok(bar.includes('id="hira-quick-phone"') && bar.includes('placeholder="010-0000-0000"'))
  assert.ok(bar.includes('id="hira-quick-send-btn"') && bar.includes('⚡ 문자로 바로 보내기'))
  assert.ok(bar.includes('id="hira-manual-toggle"'))
  assert.ok(bar.includes('aria-expanded={manualOpen}'))
  assert.ok(bar.includes('quickSendHyphenLink'))
  assert.ok(bar.includes('createHyphenHealthLink'))
  assert.ok(bar.includes('sendHiraLinkSms'))
  assert.ok(bar.includes('SOLAPI_NOT_CONFIGURED'))
  assert.ok(bar.includes('hiraLinkSmsSentText'))
  assert.ok(bar.includes('setManualOpen(true)'), '문자 발송이 실패하면 수동 모드를 바로 펼친다')
  assert.ok(bar.includes('existingHyphenLink='), '이미 만든 링크를 수동 모드에 넘긴다')
  assert.ok(!/console\.log/.test(bar), '화면에서 번호를 로그로 남기지 않는다')

  const manual = await readFile(join(root, 'src/renderer/src/components/health-record/HiraManualModePanel.tsx'), 'utf8')
  assert.ok(manual.includes('카톡 문구 복사'))
  assert.ok(manual.includes('문자 앱으로 열기 (sms:)'))
  assert.ok(manual.includes('0원 PDF 업로드 링크 만들기 / 복사'))
  assert.ok(manual.includes('id="hyphen-auth-link-btn"'))
  assert.ok(manual.includes('id="hira-manual-sms-btn"'))
  assert.ok(manual.includes('id="hira-upload-link-btn"'))
  assert.ok(manual.includes('quickSmsHref'))
  assert.ok(manual.includes('createHyphenHealthLink'))
  assert.ok(manual.includes('createHiraUploadLink'))
  assert.ok(manual.includes('existingHyphenLink'), '1줄 발송이 만든 링크 재사용')
  assert.ok(manual.includes('quickLinkName'), '이름이 없으면 고객 자리 이름')
  assert.ok(manual.includes('buildHiraUploadShareText'))
  assert.ok(!/console\.log/.test(manual))

  // 기존 문자 발송 칸 컴포넌트(HealthLinkSmsSend)는 그대로 남아 있다 — 다른 화면·테스트가 계속 쓴다
  const box = await readFile(join(root, 'src/renderer/src/components/health-record/HealthLinkSmsSend.tsx'), 'utf8')
  assert.ok(box.includes('⚡ 문자로 바로 발송'))
  assert.ok(box.includes('010-0000-0000'))
  assert.ok(box.includes('SOLAPI_NOT_CONFIGURED'))
  assert.ok(box.includes('문자 앱으로 열기 (sms:)'))
  assert.ok(box.includes('hiraLinkSmsSentText'))
  assert.ok(box.includes('sendHiraLinkSms'))
  assert.ok(!/console\.log/.test(box), '화면에서 번호를 로그로 남기지 않는다')

  const svc = await readFile(join(root, 'src/renderer/src/services/health-record/hiraLinkSmsService.ts'), 'utf8')
  assert.ok(svc.includes('/send-hira-link-sms'))
  assert.ok(svc.includes('checkHiraLinkUrl('), '잘못된 주소는 서버로 보내기 전에 막는다')
  assert.ok(svc.includes('Authorization: `Bearer ${token}`'))
  assert.ok(!/console\.log/.test(svc))

  const fn = await readFile(join(root, 'supabase/functions/send-hira-link-sms/index.ts'), 'utf8')
  assert.ok(fn.includes("code: 'SOLAPI_NOT_CONFIGURED'"))
  assert.ok(fn.includes("error: NOT_CONFIGURED_ERROR"))
  assert.ok(fn.includes("code: 'STAFF_INACTIVE'"))
  assert.ok(fn.includes("code: 'PHONE_INVALID'"))
  assert.ok(fn.includes('SOLAPI_API_KEY') === false || fn.includes('missingSolapiSecrets'), '시크릿 이름은 공용 규칙에서만 온다')
  assert.ok(!/console\.(log|error)\([^\n]*\btoPhone\b(?!:)/.test(fn.replace(/toPhone: toPhone/g, '')), '로그에 번호 원문 금지')
  // 링크 화이트리스트는 공용 규칙(https://sj-invest.pages.dev)을 쓴다
  assert.ok(fn.includes("from '../../../src/shared/insurance/hiraLinkSms.ts'"))
  assert.ok(R.HIRA_SMS_DEFAULT_ORIGINS.includes('https://sj-invest.pages.dev'))
})
