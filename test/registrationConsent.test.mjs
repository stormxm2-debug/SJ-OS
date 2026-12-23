/**
 * KB 고객등록 3쪽 동의서 자동 채움 · SJ 인증번호 실시간 필터 테스트.
 * 실행: node --test test/registrationConsent.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  stdin: {
    contents: `
      export * from './src/renderer/src/services/insurance-claim/registrationConsentDefaults.ts'
      export * from './src/renderer/src/services/insurance-claim/registrationConsentForm.ts'
      export * from './src/renderer/src/services/commercial/otpRelayService.ts'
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
  },
  define: { __SJ_WEB_BUILD__: 'false', __SJ_OTHER_BRAND_BUILD__: 'false' },
  external: ['@supabase/supabase-js'],
  plugins: [
    {
      name: 'stub-pdffill',
      setup(b) {
        // 실제 fillPdf 는 한글 폰트(?url) 지연 로드 — 테스트에서는 opts.fill 을 주입한다.
        b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'pdfFill-stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const fillPdf = async () => { throw new Error("stub fillPdf should not run") }',
          loader: 'js'
        }))
      }
    }
  ]
})
const dir = await mkdtemp(join(tmpdir(), 'sj-reg-consent-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(file)

const {
  REGISTRATION_CONSENT_SLOTS,
  REGISTRATION_FAX_DEFAULTS,
  REGISTRATION_CONSENT_KB_TARGET,
  registrationFaxDefaultFor,
  registrationConsentFaxDigitsForTarget,
  isKbNonlifeRegistration,
  buildRegistrationConsentValues,
  buildRegistrationConsentItems,
  buildRegistrationConsentPdf,
  latestLiveCode
} = mod

const DUMMY_SIG = 'data:image/png;base64,iVBORw0KGgo='

test('KB 분류 — KB손보/KB손해보험은 O, KB라이프/KB생명은 X', () => {
  assert.equal(isKbNonlifeRegistration(['KB손해보험']), true)
  assert.equal(isKbNonlifeRegistration(['KB손보']), true)
  assert.equal(isKbNonlifeRegistration(['삼성화재', 'KB손해보험']), true)
  assert.equal(isKbNonlifeRegistration(['KB라이프']), false)
  assert.equal(isKbNonlifeRegistration(['KB생명']), false)
  assert.equal(isKbNonlifeRegistration(['삼성화재']), false)
  assert.equal(isKbNonlifeRegistration([]), false)
  assert.equal(isKbNonlifeRegistration(null), false)
})

test('고객등록 공식 FAX — KB손해보험 0505-136-4943, 발급자·보조 메모 포함', () => {
  const kb = REGISTRATION_FAX_DEFAULTS['KB손해보험']
  assert.equal(kb.fax, '0505-136-4943')
  assert.equal(kb.issuer, '김세종(4611801)')
  assert.match(kb.memo, /0505-045-2387/)
  assert.match(kb.memo, /02-6916-5077/)
  assert.equal(registrationFaxDefaultFor('KB손보')?.fax, '0505-136-4943')
  assert.equal(registrationFaxDefaultFor('KB라이프'), undefined)
  // 엣지 함수 화이트리스트 — 고객등록 전용 대상만 공식 번호(숫자만)로 변환
  assert.equal(registrationConsentFaxDigitsForTarget(REGISTRATION_CONSENT_KB_TARGET), '05051364943')
  assert.equal(registrationConsentFaxDigitsForTarget('KB손해보험'), '')
  assert.equal(registrationConsentFaxDigitsForTarget('0505-136-4943'), '')
})

test('3쪽 동의서 슬롯 13개 — 동의함 9(3·4·2쪽) · 작성일 3 · 서명 1', () => {
  assert.equal(REGISTRATION_CONSENT_SLOTS.length, 13)
  const checks = REGISTRATION_CONSENT_SLOTS.filter((s) => s.kind === 'check')
  assert.equal(checks.length, 9)
  assert.deepEqual(
    [0, 1, 2].map((p) => checks.filter((s) => s.page === p).length),
    [3, 4, 2]
  )
  const texts = REGISTRATION_CONSENT_SLOTS.filter((s) => s.kind === 'text')
  assert.deepEqual(
    texts.map((s) => s.fieldKey),
    ['registrationYYYY', 'registrationMM', 'registrationDD']
  )
  assert.ok(texts.every((s) => s.page === 2 && s.sizePt === 10))
  const sigs = REGISTRATION_CONSENT_SLOTS.filter((s) => s.kind === 'signature')
  assert.equal(sigs.length, 1)
  assert.equal(sigs[0].page, 2)
  assert.equal(sigs[0].fieldKey, 'signature')
  assert.ok(sigs[0].widthF > 0 && sigs[0].heightF > 0)
  for (const s of REGISTRATION_CONSENT_SLOTS) {
    assert.ok(s.xf > 0 && s.xf < 1, s.fieldKey)
    assert.ok(s.yf > 0 && s.yf < 1, s.fieldKey)
    if (s.kind === 'check') assert.equal(s.sizePt, 20)
    if (s.kind === 'signature') {
      assert.ok(s.xf + s.widthF <= 1)
      assert.ok(s.yf + s.heightF <= 1)
    }
  }
})

test('작성일은 2자리 0채움 (YY / MM / DD)', () => {
  assert.deepEqual(buildRegistrationConsentValues(new Date(2026, 0, 5)), {
    registrationYYYY: '26',
    registrationMM: '01',
    registrationDD: '05'
  })
  assert.deepEqual(buildRegistrationConsentValues(new Date(2026, 11, 23)), {
    registrationYYYY: '26',
    registrationMM: '12',
    registrationDD: '23'
  })
  assert.deepEqual(buildRegistrationConsentValues('2026-03-09'), {
    registrationYYYY: '26',
    registrationMM: '03',
    registrationDD: '09'
  })
  assert.deepEqual(buildRegistrationConsentValues(new Date(2005, 9, 1)), {
    registrationYYYY: '05',
    registrationMM: '10',
    registrationDD: '01'
  })
})

test('채움 항목 — 기본은 체크 9 + 작성일 3 + 서명 1 = 13개', () => {
  const values = buildRegistrationConsentValues(new Date(2026, 11, 23))
  const items = buildRegistrationConsentItems(REGISTRATION_CONSENT_SLOTS, values, {
    consentChecks: true,
    signatureDataUrl: DUMMY_SIG
  })
  assert.equal(items.length, 13)
  const checks = items.filter((i) => i.kind === 'check')
  assert.equal(checks.length, 9)
  assert.ok(checks.every((i) => i.sizePt === 20))
  assert.deepEqual(
    items.filter((i) => i.kind === 'text').map((i) => i.text),
    ['26', '12', '23']
  )
  const sig = items.find((i) => i.kind === 'signature')
  assert.ok(sig)
  assert.equal(sig.signatureDataUrl, DUMMY_SIG)
  assert.equal(sig.widthF, 0.1623)
  assert.equal(sig.heightF, 0.0852)
})

test('consentChecks:false — 동의 체크 0곳, 서명 미전달 — 서명칸 비움', () => {
  const values = buildRegistrationConsentValues(new Date(2026, 11, 23))
  const noConsent = buildRegistrationConsentItems(REGISTRATION_CONSENT_SLOTS, values, {
    consentChecks: false,
    signatureDataUrl: null
  })
  assert.equal(noConsent.filter((i) => i.kind === 'check').length, 0)
  assert.equal(noConsent.filter((i) => i.kind === 'signature').length, 0)
  assert.deepEqual(
    noConsent.filter((i) => i.kind === 'text').map((i) => i.text),
    ['26', '12', '23']
  )
  // 서명만 없고 체크는 기본 ON
  const noSig = buildRegistrationConsentItems(REGISTRATION_CONSENT_SLOTS, values, { consentChecks: true })
  assert.equal(noSig.filter((i) => i.kind === 'check').length, 9)
  assert.equal(noSig.filter((i) => i.kind === 'signature').length, 0)
  assert.equal(noSig.length, 12)
})

test('buildRegistrationConsentPdf — 원본 바이트와 13개 항목을 fillPdf 에 넘긴다', async () => {
  let captured = null
  const out = await buildRegistrationConsentPdf(new Uint8Array([1, 2, 3]), {
    date: new Date(2026, 11, 23),
    consentChecks: true,
    signatureDataUrl: DUMMY_SIG,
    fill: async (original, items) => {
      captured = { original, items }
      return new Uint8Array([9, 8])
    }
  })
  assert.deepEqual([...out], [9, 8])
  assert.ok(captured)
  assert.deepEqual([...new Uint8Array(captured.original)], [1, 2, 3])
  assert.equal(captured.items.length, 13)
  assert.equal(captured.items.filter((i) => i.kind === 'check').length, 9)
})

test('latestLiveCode — 만료(expires_at <= now)는 거르고 살아 있는 최신 수신 1건', () => {
  const base = Date.parse('2026-12-23T12:00:00.000Z')
  const row = (id, code, createdOffsetSec, expiresOffsetSec) => ({
    id,
    staff_id: 'staff-1',
    insurer: 'KB손해보험',
    code,
    sender: null,
    created_at: new Date(base + createdOffsetSec * 1000).toISOString(),
    expires_at: new Date(base + expiresOffsetSec * 1000).toISOString(),
    staffName: '김직원'
  })
  const rows = [
    row('expired-newest', '000000', -10, 0), // now 와 정확히 같은 만료 시각 = 이미 만료
    row('live-new', '222222', -20, 170),
    row('live-old', '111111', -90, 40),
    row('still-live-but-older', '333333', -150, 1000)
  ]
  const picked = latestLiveCode(rows, base)
  assert.equal(picked?.id, 'live-new')
  assert.equal(picked?.code, '222222')
  assert.equal(picked?.staffName, '김직원')
  // live-new 가 만료되는 경계에서는 그 이전에 수신된 still-live-but-older 가 남는다
  assert.equal(latestLiveCode(rows, base + 170_000)?.id, 'still-live-but-older')
  // 전부 만료되면 null
  assert.equal(latestLiveCode(rows, base + 1000 * 1000), null)
  assert.equal(latestLiveCode([], base), null)
  assert.equal(
    latestLiveCode([{ ...row('bad-exp', '444444', -5, 100), expires_at: 'not-a-date' }], base),
    null
  )
})
