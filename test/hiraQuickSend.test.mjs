/**
 * 건강기록 조회 — '번호만 넣고 1줄 발송'([⚡ 문자로 바로 보내기]) + [수동 모드] 규칙 테스트.
 * 실행: node --test test/hiraQuickSend.test.mjs
 *
 * 검증 범위:
 *  1) 순수 규칙(src/renderer/src/services/health-record/hiraQuickSend.ts):
 *     - 이름이 비어도 링크 행에는 '고객'(서버 invite 빈 이름 400 통과), 문자 문구에는 이름 자리를 비움('고○님' 방지)
 *     - 한 번 누르면 링크 발급 → 솔라피 문자 발송(순서·인자·정리된 번호)
 *     - 번호가 틀리면 아무것도 부르지 않음 / 링크 실패 시 문자를 부르지 않음 / 문자 실패 시 링크·문구를 수동 모드로 넘김
 *     - 수동 모드 문자 앱(sms:) 주소에 번호·문구·링크가 미리 채워짐
 *  2) 백엔드 호환(새 SQL·새 시크릿 없음):
 *     - hyphen-health-public · health-upload-public invite 의 normalizeName 이 '고객'을 통과시키고 빈 이름은 거부(400)한다
 *     - 결과 행은 링크 행의 customer_name('고객')을 그대로 쓴다 — 이름을 따로 저장하지 않는다(동의문과 일치)
 *     - 담당 설계사 알림 문구가 '고객'으로도 자연스럽게 만들어진다
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-hira-quick-send-'))

const bundled = await build({
  stdin: {
    contents: `
      export * as quick from './src/renderer/src/services/health-record/hiraQuickSend.ts'
      export * as sms from './src/shared/insurance/hiraLinkSms.ts'
      export * as hyphen from './src/shared/insurance/hyphenHealthLink.ts'
      export * as hyphenEdge from './supabase/functions/hyphen-health-public/rules.ts'
      export * as uploadEdge from './supabase/functions/health-upload-public/rules.ts'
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
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const { quick: Q, sms: S, hyphen: H, hyphenEdge: HE, uploadEdge: UE } = await import(pathToFileURL(file).href)

const RID = '11111111-2222-4333-8444-555555555555'
const TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4'
const AUTH_URL = `https://sj-invest.pages.dev/?hira-auth=1&r=${RID}&t=${TOKEN}`
const ORIGIN = 'https://sj-invest.pages.dev'

/** 가짜 링크 발급·문자 발송 — 호출 기록을 남기고 정해 둔 결과를 돌려준다. */
function fakeDeps(over = {}) {
  const calls = { createLink: [], sendSms: [] }
  const deps = {
    async createLink(input) {
      calls.createLink.push(input)
      if (over.createLink) return over.createLink(input)
      return { ok: true, url: AUTH_URL }
    },
    async sendSms(input) {
      calls.sendSms.push(input)
      if (over.sendSms) return over.sendSms(input)
      return { ok: true, maskedPhone: '010-****-5678' }
    }
  }
  return { calls, deps }
}
const INPUT = { phone: '010-1234-5678', customerName: '', appOrigin: ORIGIN, brandName: 'SJ INVEST' }

// ── 1) 순수 규칙 ────────────────────────────────────────────────────────────────

test('이름 자리 — 링크 행은 "고객", 문자 문구는 빈 이름 (숫자·번호 조각을 이름에 넣지 않는다)', () => {
  assert.equal(Q.QUICK_SEND_PLACEHOLDER_NAME, '고객')
  assert.equal(Q.quickLinkName(''), '고객')
  assert.equal(Q.quickLinkName('   '), '고객')
  assert.equal(Q.quickLinkName(undefined), '고객')
  assert.equal(Q.quickLinkName(' 홍길동 '), '홍길동')
  assert.equal(Q.quickSmsName(''), '')
  assert.equal(Q.quickSmsName('  '), '')
  assert.equal(Q.quickSmsName(' 홍길동 '), '홍길동')
  // 이름 없이 보낸 번호의 뒷4자리 등이 이름 자리에 섞이지 않는다
  assert.ok(!/\d/.test(Q.quickLinkName('')))
})

test('1줄 발송 — 이름 없이 번호만: 링크(고객) 발급 → 솔라피 문자(이름 자리 비움)를 한 번에 부른다', async () => {
  const { calls, deps } = fakeDeps()
  const out = await Q.quickSendHyphenLink(deps, INPUT)
  assert.equal(out.ok, true)
  assert.equal(out.suggestManual, false)
  assert.equal(out.maskedPhone, '010-****-5678')
  assert.equal(out.linkUrl, AUTH_URL)
  assert.equal(calls.createLink.length, 1)
  assert.deepEqual(calls.createLink[0], { customerId: undefined, customerName: '고객', appOrigin: ORIGIN })
  assert.equal(calls.sendSms.length, 1)
  assert.deepEqual(calls.sendSms[0], { toPhone: '01012345678', url: AUTH_URL, customerName: '', kind: 'hyphen_auth' })
  // 수동 모드로 넘길 안내 문구 — 확정 문구 + 링크(이름 없음)
  assert.ok(out.shareText.includes(AUTH_URL))
  assert.equal(out.shareText, S.buildHiraAuthGuideText(AUTH_URL))
  assert.ok(!out.shareText.includes('님,') && !out.shareText.includes('고객님'))
  // 화면·반환값에 번호 원문이 남지 않는다
  assert.ok(!JSON.stringify(out).includes('01012345678') && !JSON.stringify(out).includes('010-1234-5678'))
  // 문자 문구에도 '고○님'이 생기지 않는다 — 확정 문구 그대로
  const msg = S.buildHiraLinkSmsMessage({ kind: 'hyphen_auth', url: AUTH_URL, customerName: calls.sendSms[0].customerName, brandName: 'SJ INVEST' })
  assert.equal(msg.text, S.buildHiraAuthGuideText(AUTH_URL))
  assert.ok(msg.text.startsWith('삼성화재금융서비스 | SJ INVEST\n'))
  assert.ok(!msg.text.includes('님,'))
})

test('1줄 발송 — ①에서 고른 고객이 있으면 그 이름·ID로 링크를 만들고, 문자·카톡 문구는 확정 문구 그대로', async () => {
  const { calls, deps } = fakeDeps()
  const out = await Q.quickSendHyphenLink(deps, { ...INPUT, customerName: ' 홍길동 ', customerId: 'cust-1' })
  assert.equal(out.ok, true)
  assert.deepEqual(calls.createLink[0], { customerId: 'cust-1', customerName: '홍길동', appOrigin: ORIGIN })
  assert.equal(calls.sendSms[0].customerName, '홍길동')
  assert.equal(out.shareText, S.buildHiraAuthGuideText(AUTH_URL))
  assert.ok(!out.shareText.includes('홍길동'), '확정 문구에는 고객 이름을 넣지 않는다')
  const msg = S.buildHiraLinkSmsMessage({ kind: 'hyphen_auth', url: AUTH_URL, customerName: '홍길동', brandName: 'SJ INVEST' })
  assert.equal(msg.text, S.buildHiraAuthGuideText(AUTH_URL))
  assert.ok(!msg.text.includes('홍길동') && !msg.text.includes('홍○동'))
})

test('1줄 발송 — 틀린 번호면 링크도 문자도 부르지 않고 PHONE_INVALID (수동 모드 자동 펼침 없음)', async () => {
  for (const phone of ['', '010-1234-567', '011-1234-5678', 'abc']) {
    const { calls, deps } = fakeDeps()
    const out = await Q.quickSendHyphenLink(deps, { ...INPUT, phone })
    assert.equal(out.ok, false)
    assert.equal(out.code, 'PHONE_INVALID')
    assert.equal(out.suggestManual, false)
    assert.ok(out.error && out.error.length > 0)
    assert.equal(calls.createLink.length, 0)
    assert.equal(calls.sendSms.length, 0)
  }
})

test('1줄 발송 — 링크 발급 실패: 문자를 부르지 않고 바로 수동 모드를 권한다', async () => {
  const { calls, deps } = fakeDeps({ createLink: () => ({ ok: false, error: '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' }) })
  const out = await Q.quickSendHyphenLink(deps, INPUT)
  assert.equal(out.ok, false)
  assert.equal(out.code, 'LINK_FAILED')
  assert.equal(out.suggestManual, true)
  assert.equal(out.linkUrl, undefined)
  assert.equal(out.maskedPhone, '010-****-5678')
  assert.equal(calls.sendSms.length, 0)
  // 예외가 던져져도 죽지 않고 같은 안내
  const thrown = { createLink: async () => { throw new Error('boom') }, sendSms: async () => ({ ok: true }) }
  const out2 = await Q.quickSendHyphenLink(thrown, INPUT)
  assert.equal(out2.ok, false)
  assert.equal(out2.suggestManual, true)
})

test('1줄 발송 — 솔라피 실패(SOLAPI_NOT_CONFIGURED·오류·예외): 링크와 문구는 살려 수동 모드가 재사용한다', async () => {
  const { calls, deps } = fakeDeps({
    sendSms: () => ({ ok: false, code: 'SOLAPI_NOT_CONFIGURED', error: '솔라피 문자 발신 설정이 아직 안 돼 있어요.', missing: ['SOLAPI_SENDER_PHONE'] })
  })
  const out = await Q.quickSendHyphenLink(deps, INPUT)
  assert.equal(out.ok, false)
  assert.equal(out.code, 'SOLAPI_NOT_CONFIGURED')
  assert.deepEqual(out.missing, ['SOLAPI_SENDER_PHONE'])
  assert.equal(out.suggestManual, true)
  assert.equal(out.linkUrl, AUTH_URL, '이미 만든 링크를 수동 모드가 그대로 쓴다')
  assert.ok(out.shareText.includes(AUTH_URL))
  assert.equal(calls.sendSms.length, 1)

  // 일반 솔라피 오류
  const { deps: d2 } = fakeDeps({ sendSms: () => ({ ok: false, code: 'SOLAPI_SEND_FAILED', error: '차단된 번호예요.' }) })
  const out2 = await Q.quickSendHyphenLink(d2, INPUT)
  assert.equal(out2.ok, false)
  assert.equal(out2.code, 'SOLAPI_SEND_FAILED')
  assert.equal(out2.suggestManual, true)
  assert.equal(out2.linkUrl, AUTH_URL)

  // 예외가 던져져도 링크는 남는다
  const thrown = { createLink: async () => ({ ok: true, url: AUTH_URL }), sendSms: async () => { throw new TypeError('Failed to fetch') } }
  const out3 = await Q.quickSendHyphenLink(thrown, INPUT)
  assert.equal(out3.ok, false)
  assert.equal(out3.suggestManual, true)
  assert.equal(out3.linkUrl, AUTH_URL)
})

test('수동 모드 문자 앱(sms:) — 번호 + 같은 링크 + 확정 안내 문구를 미리 채운다', () => {
  const href = Q.quickSmsHref({ phone: '010-1234-5678', url: AUTH_URL, customerName: '', brandName: 'SJ INVEST' })
  assert.ok(href.startsWith('sms:01012345678?body='))
  const body = decodeURIComponent(href.slice('sms:01012345678?body='.length))
  assert.equal(body, S.buildHiraAuthGuideText(AUTH_URL), '서버 문자와 같은 확정 문구')
  assert.ok(body.includes(AUTH_URL))
  assert.ok(body.startsWith('삼성화재금융서비스 | SJ INVEST\n'))
  assert.ok(!body.includes('님,'))
  assert.ok(!body.includes('24시간') && !body.includes('상병코드'))
  // 이름이 있어도 확정 문구 그대로 — 이름을 넣지 않는다
  const named = decodeURIComponent(Q.quickSmsHref({ phone: '010-1234-5678', url: AUTH_URL, customerName: '홍길동', brandName: 'SJ INVEST' }).split('?body=')[1])
  assert.equal(named, S.buildHiraAuthGuideText(AUTH_URL))
  assert.ok(!named.includes('홍길동') && !named.includes('홍○동'))
})

// ── 2) 백엔드 호환 — 새 SQL·새 시크릿 없음 ─────────────────────────────────────────

test('서버 invite — "고객"은 통과, 빈 이름은 400 (그래서 클라이언트가 자리 이름을 채운다)', async () => {
  // 하이픈 간편인증(공개 링크) · 0원 PDF 업로드 링크 둘 다 같은 규칙
  assert.equal(HE.normalizeName('고객', ''), '고객')
  assert.equal(UE.normalizeName('고객', ''), '고객')
  assert.equal(HE.normalizeName('', ''), '')
  assert.equal(HE.normalizeName('   ', ''), '')
  assert.equal(UE.normalizeName('', ''), '')
  assert.ok(HE.normalizeName('고객', '').length >= 2 && HE.normalizeName('고객', '').length <= 40)

  const hyphenFn = await readFile(join(root, 'supabase/functions/hyphen-health-public/index.ts'), 'utf8')
  assert.ok(hyphenFn.includes("const customerName = normalizeName(body.customerName, '')"))
  assert.ok(hyphenFn.includes("if (!customerName) return json({ ok: false, error: '고객 이름을 먼저 입력해 주세요.' }, 400)"))
  assert.ok(!/customerName.*(length|정규식|invalid)/.test(hyphenFn.split("mode === 'invite'")[1].split('mode === \'info\'')[0]), '이름 형식 추가 검증 없음')
  // 결과 행은 링크 행의 customer_name 을 그대로 쓴다 — 고객이 입력한 실명을 새로 저장하지 않는다(동의문과 일치)
  assert.ok(hyphenFn.includes("customer_name: row.customer_name ?? ''"))
  assert.ok(!/insert\(\s*\{[^}]*\bname\s*:/.test(hyphenFn), '고객이 입력한 성명을 DB 에 저장하지 않는다')

  const uploadFn = await readFile(join(root, 'supabase/functions/health-upload-public/index.ts'), 'utf8')
  assert.ok(uploadFn.includes("const customerName = normalizeName(body.customerName, '')"))
  assert.ok(uploadFn.includes("if (!customerName) return json({ ok: false, error: '고객 이름을 먼저 입력해 주세요.' }, 400)"))
  assert.ok(uploadFn.includes("customer_name: row.customer_name ?? ''"))
})

test('표시 이름 폴백 — 결과·알림·고객 화면이 "고객"을 그대로 받아도 자연스럽고 죽지 않는다', () => {
  assert.equal(HE.hyphenNotifyMessage('consent', '고객').title, '🔔 고객님 심평원 동의 완료!')
  assert.equal(HE.hyphenNotifyMessage('upload', '고객').title, '📤 고객님 심평원 진료내역 도착 — 상병코드 포함')
  assert.ok(HE.hyphenNotifyMessage('upload', '고객').body.includes('고객님의 심평원 진료내역'))
  assert.equal(HE.normalizeName('', '고객'), '고객')
  // 링크 안내 문구(카톡·sms:)는 이름 대신 확정 문구 그대로 — '고객님'이 어색하게 붙지 않는다
  const anonymous = H.buildHyphenShareText({ customerName: Q.quickSmsName(''), brandName: 'SJ INVEST', url: AUTH_URL })
  assert.equal(anonymous, S.buildHiraAuthGuideText(AUTH_URL))
  assert.ok(anonymous.startsWith('삼성화재금융서비스 | SJ INVEST\n'))
  assert.ok(!anonymous.includes('고객님'))
  // 카톡 복사 문구도 문자 문구와 한 글자도 다르지 않다
  assert.equal(H.buildHyphenShareText({ customerName: '홍길동', brandName: 'JH FLOW', url: AUTH_URL }), S.buildHiraAuthGuideText(AUTH_URL))
})
