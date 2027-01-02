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
      export * from './src/renderer/src/services/insurance-claim/registrationPreConsent.ts'
      export * from './src/renderer/src/services/commercial/otpRelayService.ts'
      export * from './src/shared/insurance/registrationFaxNote.ts'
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
  latestLiveCode,
  latestLiveCodeForInsurer,
  otpMatchesInsurer,
  filterOtpsByInsurer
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

test('고객등록 공식 FAX — KB손해보험 0505-136-4943, 공식 동의서 하단 인쇄값만 유지', () => {
  const kb = REGISTRATION_FAX_DEFAULTS['KB손해보험']
  assert.equal(kb.fax, '0505-136-4943')
  assert.equal(kb.issuer, '김세종(4611801)')
  // 타 사업단 시트 번호·문구는 남기지 않는다 — 공식 동의서 하단 인쇄값만.
  assert.doesNotMatch(kb.memo, /원플러스|0505-045-2387|02-6916-5077/)
  assert.match(kb.memo, /0505-136-4943/)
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

// ── 보험사별 OTP 필터 (SJ 인증번호 스트립) ──

test('otpMatchesInsurer — 보험사 별칭 매칭 · KB라이프/KB생명/타 보험사는 제외', () => {
  // normalizeInsurerName 별칭 — 모두 'kb손해'
  for (const name of ['KB손해보험', 'KB손보', 'KB', '케이비손해보험', '(주)KB손해보험', 'kb손해보험 ']) {
    assert.equal(otpMatchesInsurer({ insurer: name, sender: '1588-1560' }, 'KB손해보험'), true, name)
    assert.equal(otpMatchesInsurer({ insurer: null, sender: name }, 'KB손해보험'), true, `sender ${name}`)
    assert.equal(otpMatchesInsurer({ insurer: 'KB손해보험' }, name), true, `filter ${name}`)
  }
  // 다른 보험사·KB 생명 계열은 절대 통과하지 않는다
  for (const other of ['DB손해보험', '삼성화재', '한화손해보험', '현대해상', 'KB라이프', 'KB라이프생명', 'KB생명', '메리츠화재']) {
    assert.equal(otpMatchesInsurer({ insurer: other, sender: other }, 'KB손해보험'), false, other)
  }
  // 보험사를 알 수 없는 행(insurer null · sender 일반값)은 제외 — 다른 번호로 폴백하지 않는다
  assert.equal(otpMatchesInsurer({ insurer: null, sender: '문자' }, 'KB손해보험'), false)
  assert.equal(otpMatchesInsurer({ insurer: null, sender: null }, 'KB손해보험'), false)
  assert.equal(otpMatchesInsurer(null, 'KB손해보험'), false)
  // 대상 보험사가 비면 매칭하지 않는다
  assert.equal(otpMatchesInsurer({ insurer: 'KB손해보험' }, ''), false)
})

test('SJ 인증번호 스트립 — DB손해보험 OTP만 있을 때 KB 카드 스트립은 빈 상태(노출 0건)', () => {
  const base = Date.parse('2026-12-24T00:00:00.000Z')
  const row = (id, code, insurer, createdOffsetSec) => ({
    id,
    staff_id: 'staff-1',
    insurer,
    code,
    sender: '문자',
    created_at: new Date(base + createdOffsetSec * 1000).toISOString(),
    expires_at: new Date(base + 120_000).toISOString(),
    staffName: '김직원'
  })
  const onlyDb = [row('db-1', '285632', 'DB손해보험', -5)]
  assert.equal(latestLiveCodeForInsurer(onlyDb, 'KB손해보험', base), null)
  assert.deepEqual(filterOtpsByInsurer(onlyDb, 'KB손해보험'), [])
  // 같은 행을 DB 카드(KB 아님)가 아니라 일반 latestLiveCode 로 보면 그대로 보인다(기존 동작 불변)
  assert.equal(latestLiveCode(onlyDb, base)?.code, '285632')
})

test('SJ 인증번호 스트립 — DB·KB OTP가 섞여 있을 때 KB 카드 스트립은 KB 최신 1건만', () => {
  const base = Date.parse('2026-12-24T00:00:00.000Z')
  const row = (id, code, insurer, createdOffsetSec, expiresOffsetSec = 120) => ({
    id,
    staff_id: 'staff-1',
    insurer,
    code,
    sender: '문자',
    created_at: new Date(base + createdOffsetSec * 1000).toISOString(),
    expires_at: new Date(base + expiresOffsetSec * 1000).toISOString(),
    staffName: '김직원'
  })
  const mixed = [
    row('db-newest', '285632', 'DB손해보험', -3), // 더 최근이지만 DB → KB 스트립에서 제외
    row('kb-newest', '111222', 'KB손해보험', -10),
    row('kb-older', '333444', 'KB손보', -60),
    row('kb-life', '555666', 'KB라이프', -1), // KB 생명 계열 → 제외
    row('kb-null-sender', '777888', null, -2, 120)
  ]
  const picked = latestLiveCodeForInsurer(mixed, 'KB손해보험', base)
  assert.equal(picked?.id, 'kb-newest')
  assert.equal(picked?.code, '111222')
  // DB 최신이 만료되면 KB 최신은 그대로 유지
  assert.equal(latestLiveCodeForInsurer(mixed, 'KB손해보험', base + 115_000)?.id, 'kb-newest')
  // 보험사 필터를 안 주면 기존처럼 전체 최신(latestLiveCode)을 본다 — 다른 호출부 동작 불변
  assert.equal(latestLiveCode(mixed, base)?.id, 'kb-life')
  assert.equal(latestLiveCodeForInsurer(mixed, 'DB손해보험', base)?.code, '285632')
  assert.equal(latestLiveCodeForInsurer(mixed, '삼성화재', base), null)
})

test('OtpLiveStrip — insurer prop 과 대기 문구 · KB 고객등록 카드가 보험사를 넘긴다(소스 불변식)', async () => {
  const { readFile } = await import('node:fs/promises')
  const strip = await readFile(resolve(root, 'src/renderer/src/components/customer/OtpLiveStrip.tsx'), 'utf8')
  assert.ok(strip.includes('insurer?: string'), 'OtpLiveStrip insurer prop')
  assert.ok(strip.includes('latestLiveCodeForInsurer'), '보험사 필터 적용')
  assert.ok(strip.includes('인증번호 대기 중'), '빈 상태 대기 문구')
  const panel = await readFile(resolve(root, 'src/renderer/src/components/customer/KbRegistrationConsentPanel.tsx'), 'utf8')
  assert.ok(panel.includes('<OtpLiveStrip insurer={insurerLabel} />'), '패널이 선택한 보험사명을 그대로 넘김')
  assert.ok(panel.includes('registrationConsentInsurersFor'), '카드 보험사별 슬롯 세트를 자동 선택')
})

// ── 고객 서명 (직원 휴대폰의 SJ 앱에서 받은 서명·동의 항목) ──

const { slotsForAgreedItems, isSameSigner, checkPreConsentRow, KB_CONSENT_CHECKS, KB_CONSENT_ITEM_COUNT } = mod

const ROW = {
  registration_id: 'reg-1',
  signer_name: '홍 길동',
  agreed_items: [3, 1, 2],
  signature_png: DUMMY_SIG,
  signed_at: '2026-12-23T05:00:00Z'
}

test('동의함 번호표 — 9곳, 쪽별 순서대로', () => {
  assert.equal(KB_CONSENT_ITEM_COUNT, 9)
  assert.deepEqual(KB_CONSENT_CHECKS.map((c) => c.no), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(
    KB_CONSENT_CHECKS.map((c) => c.label),
    ['1쪽 1번째', '1쪽 2번째', '1쪽 3번째', '2쪽 1번째', '2쪽 2번째', '2쪽 3번째', '2쪽 4번째', '3쪽 1번째', '3쪽 2번째']
  )
})

test('동의한 항목만 V체크 — 번호는 1쪽 위에서 3쪽 아래 순서, 다른 칸은 그대로', () => {
  const slots = slotsForAgreedItems(REGISTRATION_CONSENT_SLOTS, [1, 4, 9])
  const checks = slots.filter((s) => s.kind === 'check')
  const all = REGISTRATION_CONSENT_SLOTS.filter((s) => s.kind === 'check')
  assert.deepEqual(checks, [all[0], all[3], all[8]])
  assert.equal(slots.length, 3 + 4)
  assert.equal(slotsForAgreedItems(REGISTRATION_CONSENT_SLOTS, []).filter((s) => s.kind === 'check').length, 0)
  assert.equal(slotsForAgreedItems(REGISTRATION_CONSENT_SLOTS, null).length, 13)
})

test('buildRegistrationConsentPdf — 동의 항목·서명 날짜를 쓰고, 이름은 이름 칸이 있을 때만 넣는다', async () => {
  const run = async (slots) => {
    let items
    await buildRegistrationConsentPdf(new Uint8Array([1]), {
      date: new Date(2026, 11, 20),
      agreedItems: [2, 5],
      signerName: '홍길동',
      signatureDataUrl: DUMMY_SIG,
      slots,
      fill: async (_o, i) => ((items = i), new Uint8Array([1]))
    })
    return items
  }
  const items = await run(undefined)
  assert.equal(items.filter((i) => i.kind === 'check').length, 2)
  assert.deepEqual(items.filter((i) => i.kind === 'text').map((i) => i.text), ['26', '12', '20'])
  const named = await run([...REGISTRATION_CONSENT_SLOTS, { fieldKey: 'signerName', page: 2, kind: 'text', xf: 0.2, yf: 0.7 }])
  assert.deepEqual(named.filter((i) => i.kind === 'text').map((i) => i.text), ['26', '12', '20', '홍길동'])
})

test('저장된 서명 검사 — 고객 이름·항목·서명이 어긋나면 쓰지 않는다', () => {
  const ok = checkPreConsentRow(ROW, '홍길동')
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.consent.agreedItems, [1, 2, 3])
  const bad = (patch, name = '홍길동') => checkPreConsentRow({ ...ROW, ...patch }, name)
  assert.match(bad({}, '김철수').reason, /이름/)
  assert.match(bad({ agreed_items: [] }).reason, /항목/)
  assert.match(bad({ agreed_items: [0, 10] }).reason, /항목/)
  assert.match(bad({ signature_png: 'data:image/svg+xml;base64,AA' }).reason, /서명/)
  assert.match(bad({ signed_at: '' }).reason, /서명/)
  assert.equal(isSameSigner('', ''), false)
})

// ── 손해보험 11곳 고객등록 동의서 슬롯·작성일 형식·FAX ──

const NONLIFE_EXPECTED = [
  { name: 'NH농협손해보험', key: '농협손해', slug: 'nh', pages: 2, checks: 10, byPage: [6, 4] },
  { name: 'DB손해보험', key: 'db손해', slug: 'db', pages: 2, checks: 11, byPage: [6, 5] },
  { name: '라이나손해보험', key: '라이나손해', slug: 'lina', pages: 2, checks: 9, byPage: [5, 4] },
  { name: '롯데손해보험', key: '롯데손해', slug: 'lotte', pages: 2, checks: 12, byPage: [6, 6] },
  { name: '메리츠화재', key: '메리츠손해', slug: 'meritz', pages: 3, checks: 10, byPage: [3, 4, 3] },
  { name: '삼성화재', key: '삼성손해', slug: 'samsung', pages: 3, checks: 9, byPage: [3, 4, 2] },
  { name: 'KB손해보험', key: 'kb손해', slug: 'kb', pages: 3, checks: 9, byPage: [3, 4, 2] },
  { name: '하나손해보험', key: '하나손해', slug: 'hana', pages: 3, checks: 8, byPage: [3, 3, 2] },
  { name: '한화손해보험', key: '한화손해', slug: 'hanwha', pages: 2, checks: 12, byPage: [5, 7] },
  { name: '현대해상', key: '현대손해', slug: 'hyundai', pages: 2, checks: 10, byPage: [6, 4] },
  { name: '흥국화재', key: '흥국손해', slug: 'heungkuk', pages: 3, checks: 11, byPage: [4, 5, 2] }
]

test('손해보험 11곳 슬롯 — 동의함 개수·페이지 분포·좌표 0~1·작성일·서명', () => {
  const total = NONLIFE_EXPECTED.reduce((n, e) => n + e.checks, 0)
  assert.equal(total, 111, '총 동의함 111개')
  assert.equal(mod.REGISTRATION_CONSENT_INSURERS.length, 11)
  for (const e of NONLIFE_EXPECTED) {
    const spec = mod.registrationConsentInsurerFor(e.name)
    assert.ok(spec, e.name)
    assert.equal(spec.key, e.key, e.name)
    assert.equal(spec.slug, e.slug, e.name)
    assert.equal(spec.pages, e.pages, `${e.name} 쪽수`)
    assert.equal(spec.checkCount, e.checks, `${e.name} 동의함 개수`)
    const slots = spec.slots
    assert.deepEqual(slots, mod.REGISTRATION_CONSENT_SLOTS_BY_INSURER[e.key])
    const checks = slots.filter((s) => s.kind === 'check')
    assert.equal(checks.length, e.checks)
    assert.deepEqual(
      Array.from({ length: e.pages }, (_, p) => checks.filter((s) => s.page === p).length),
      e.byPage,
      `${e.name} 페이지 분포`
    )
    const dates = slots.filter((s) => s.kind === 'text')
    assert.ok(dates.length === 1 || dates.length === 3, `${e.name} 작성일 슬롯`)
    assert.equal(slots.filter((s) => s.kind === 'signature').length, 1, `${e.name} 서명 1곳`)
    for (const s of slots) {
      assert.ok(s.xf > 0 && s.xf < 1, `${e.name} xf ${s.fieldKey}`)
      assert.ok(s.yf > 0 && s.yf < 1, `${e.name} yf ${s.fieldKey}`)
      assert.ok(s.page >= 0 && s.page < e.pages, `${e.name} page ${s.fieldKey}`)
      if (s.kind === 'check') assert.ok(s.sizePt > 5 && s.sizePt < 30, `${e.name} check sizePt`)
      if (s.kind === 'signature') {
        assert.ok(s.widthF > 0 && s.heightF > 0)
        assert.ok(s.xf + s.widthF <= 1 && s.yf + s.heightF <= 1)
      }
    }
  }
  // 생명보험·모르는 보험사는 슬롯 없음
  assert.equal(mod.registrationConsentInsurerFor('KB라이프'), undefined)
  assert.equal(mod.registrationConsentInsurerFor('삼성생명'), undefined)
  assert.equal(mod.registrationConsentInsurerFor('없는보험사'), undefined)
  assert.equal(mod.registrationConsentSlotsFor('KB손보'), mod.REGISTRATION_CONSENT_SLOTS)
  assert.equal(mod.registrationConsentSlotsFor('없는보험사'), undefined)
})

test('작성일 형식 — 4자리 연도(농협·하나·흥국)와 단일 날짜칸(DB·라이나·롯데·현대)', () => {
  const d = new Date(2026, 11, 24)
  const v = (name) => mod.buildRegistrationConsentValuesForSlots(d, mod.registrationConsentSlotsFor(name))
  // 2자리 연도 + 3칸 (KB·메리츠·삼성·한화 — '20' 이 인쇄되어 있음)
  for (const name of ['KB손해보험', '메리츠화재', '삼성화재', '한화손해보험']) {
    assert.deepEqual(v(name), { registrationYYYY: '26', registrationMM: '12', registrationDD: '24' }, name)
  }
  // 4자리 연도 + 3칸 ('20' 없음 / 20XX 형식)
  for (const name of ['NH농협손해보험', '하나손해보험', '흥국화재']) {
    assert.deepEqual(v(name), { registrationYYYY: '2026', registrationMM: '12', registrationDD: '24' }, name)
  }
  // 단일 날짜칸
  assert.equal(v('DB손해보험').registrationDate, '2026-12-24')
  assert.equal(v('라이나손해보험').registrationDate, '2026년 12월 24일')
  assert.equal(v('롯데손해보험').registrationDate, '2026/12/24')
  assert.equal(v('현대해상').registrationDate, '2026년 12월 24일')
  for (const name of ['DB손해보험', '라이나손해보험', '롯데손해보험', '현대해상']) {
    assert.equal(v(name).registrationYYYY, '26', '단일 날짜칸 보험사도 기본 YY/MM/DD 값은 유지')
  }
  assert.equal(mod.formatRegistrationDate('2026-03-09', 'YYYY-MM-DD'), '2026-03-09')
  assert.equal(mod.formatRegistrationDate(new Date(2026, 0, 5), 'YYYY년 MM월 DD일'), '2026년 01월 05일')
  assert.equal(mod.formatRegistrationDate(new Date(2026, 0, 5), 'YY/MM/DD'), '26/01/05')
})

test('보험사 슬롯으로 동의서 채움 — 삼성(체크9)·롯데(체크12·단일 날짜)·농협(체크10·4자리 연도)', async () => {
  let captured
  const fill = async (_o, items) => ((captured = items), new Uint8Array([1]))
  const run = async (name, opts = {}) => {
    await mod.buildRegistrationConsentPdf(new Uint8Array([1]), {
      date: new Date(2026, 11, 24),
      slots: mod.registrationConsentSlotsFor(name),
      signatureDataUrl: DUMMY_SIG,
      fill,
      ...opts
    })
    return captured
  }
  const samsung = await run('삼성화재')
  assert.equal(samsung.filter((i) => i.kind === 'check').length, 9)
  assert.deepEqual(samsung.filter((i) => i.kind === 'text').map((i) => i.text), ['26', '12', '24'])
  assert.equal(samsung.filter((i) => i.kind === 'signature').length, 1)

  const lotte = await run('롯데손해보험')
  assert.equal(lotte.filter((i) => i.kind === 'check').length, 12)
  assert.deepEqual(lotte.filter((i) => i.kind === 'text').map((i) => i.text), ['2026/12/24'])

  const nh = await run('NH농협손해보험', { signatureDataUrl: null })
  assert.equal(nh.filter((i) => i.kind === 'check').length, 10)
  assert.deepEqual(nh.filter((i) => i.kind === 'text').map((i) => i.text), ['2026', '12', '24'])
  assert.equal(nh.filter((i) => i.kind === 'signature').length, 0, '서명 미전달 시 비움')
})

test('공식 FAX 8곳 확인·3곳 미확인 — 화이트리스트는 확인된 8곳만', () => {
  const confirmed = {
    'KB손해보험': ['0505-136-4943', '05051364943'],
    'NH농협손해보험': ['0505-060-5531', '05050605531'],
    'DB손해보험': ['0505-181-6424', '05051816424'],
    '라이나손해보험': ['02-6742-5696', '0267425696'],
    '롯데손해보험': ['0507-333-0507', '05073330507'],
    '삼성화재': ['0505-166-1025', '05051661025'],
    '하나손해보험': ['02-6355-2500', '0263552500'],
    '흥국화재': ['0508-130-5915', '05081305915']
  }
  for (const [name, [fax, digits]] of Object.entries(confirmed)) {
    const spec = mod.registrationConsentInsurerFor(name)
    assert.equal(spec.faxConfirmed, true, name)
    assert.equal(spec.fax, fax, name)
    assert.equal(mod.registrationFaxDefaultFor(name).fax, fax, name)
    assert.equal(mod.registrationConsentFaxForInsurer(name), fax, name)
    assert.equal(mod.registrationConsentFaxDigitsForTarget(spec.target), digits, name)
    assert.equal(mod.registrationConsentFaxDigitsForTarget(name), '', `${name} 이름만으로는 화이트리스트 아님`)
  }
  for (const name of ['메리츠화재', '한화손해보험', '현대해상']) {
    const spec = mod.registrationConsentInsurerFor(name)
    assert.equal(spec.faxConfirmed, false, name)
    assert.equal(spec.fax, '', name)
    assert.equal(mod.registrationConsentFaxForInsurer(name), '', name)
    assert.equal(mod.REGISTRATION_FAX_DEFAULTS[name].confirmed, false, name)
    assert.equal(mod.registrationConsentFaxDigitsForTarget(spec.target), '', name)
    assert.ok(spec.slots.length > 0, `${name} 슬롯은 정상`)
  }
  assert.equal(mod.registrationConsentFaxDigitsForTarget(' 0505-136-4943 '), '')
  assert.equal(mod.registrationConsentFaxDigitsForTarget('KB손해보험 고객등록동의서 변조'), '')
  assert.equal(mod.registrationConsentFaxDigitsForTarget(null), '')
})

test('보험사 선택 — 카드 보험사 중 등록된 손해보험만, 순서 유지·중복 제거', () => {
  assert.equal(mod.hasRegistrationConsentInsurer(['KB라이프']), false)
  assert.equal(mod.hasRegistrationConsentInsurer(['삼성생명']), false)
  assert.equal(mod.hasRegistrationConsentInsurer([]), false)
  assert.equal(mod.hasRegistrationConsentInsurer(['카카오페이손해보험']), false)
  assert.equal(mod.hasRegistrationConsentInsurer(['삼성화재']), true)
  assert.equal(mod.hasRegistrationConsentInsurer(['기타', 'DB손해보험']), true)
  const list = mod.registrationConsentInsurersFor(['DB손해보험', '삼성화재', 'DB손보', 'KB라이프', '삼성생명'])
  assert.deepEqual(list.map((i) => i.name), ['DB손해보험', '삼성화재'])
  assert.deepEqual(mod.registrationConsentInsurersFor(['KB손해보험']).map((i) => i.name), ['KB손해보험'])
})

test('보험사별 동의함 번호표 — 8~12개, 최대 12개까지 서명 동의 허용', () => {
  assert.equal(mod.registrationConsentChecksFor('KB손해보험').length, 9)
  assert.equal(mod.registrationConsentChecksFor('롯데손해보험').length, 12)
  assert.equal(mod.registrationConsentChecksFor('하나손해보험').length, 8)
  assert.equal(mod.registrationConsentChecksFor('없는보험').length, 0)
  assert.equal(mod.KB_CONSENT_CHECKS.length, 9)
  const row = {
    registration_id: 'reg-1',
    signer_name: '홍 길동',
    agreed_items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    signature_png: DUMMY_SIG,
    signed_at: '2026-12-24T05:00:00Z'
  }
  assert.equal(mod.checkPreConsentRow(row, '홍길동', 12).ok, true)
  assert.equal(mod.checkPreConsentRow(row, '홍길동').ok, true, '일괄 서명 공통 상한 12 — KB·롯데 어느 탭에서도 통과')
  assert.equal(mod.checkPreConsentRow({ ...row, agreed_items: [1, 13] }, '홍길동').ok, false, '12 밖의 번호는 거부')
})

test('워커 flows/*.slots.json — 10곳 슬롯 파일이 내장 슬롯 테이블과 일치', async () => {
  const { readFile } = await import('node:fs/promises')
  for (const e of NONLIFE_EXPECTED.filter((x) => x.slug !== 'kb')) {
    const raw = JSON.parse(await readFile(resolve(root, 'workers/kb-automation/flows', `${e.slug}.slots.json`), 'utf8'))
    assert.equal(raw.insurer, e.name)
    assert.equal(raw.key, e.key)
    assert.deepEqual(raw.slots, mod.registrationConsentSlotsFor(e.name), `${e.slug}.slots.json`)
  }
})

test('insurers.config.example.json — 11곳 · 전부 autoFax:false · 슬롯 파일 경로', async () => {
  const { readFile } = await import('node:fs/promises')
  const cfg = JSON.parse(await readFile(resolve(root, 'workers/kb-automation/insurers.config.example.json'), 'utf8'))
  assert.equal(cfg.insurers.length, 11)
  assert.equal(cfg.insurers[0].key, 'kb손해')
  for (const entry of cfg.insurers) {
    assert.equal(entry.autoFax, false, `${entry.key} autoFax`)
    const spec = mod.registrationConsentInsurerFor(entry.key)
    assert.ok(spec, entry.key)
    if (entry.key !== 'kb손해') assert.equal(entry.slotsPath, `./flows/${spec.slug}.slots.json`)
  }
  assert.equal(JSON.stringify(cfg).includes('0505-'), false, '설정 예시에 FAX 번호 없음(화이트리스트는 shared)')
})

// ── 일괄 동의서 서명 1회 → 손해보험 11곳 전체 재사용 ──

test('일괄 서명 1건([1..12]) → 손보 11곳 모두 동의함 전체가 채워지고 서명란 1곳이 들어간다', () => {
  const all = mod.REGISTRATION_CONSENT_INSURERS
  assert.equal(all.length, 11)
  const batch = mod.batchAgreedItemsForCheckCounts(all.map((i) => i.checkCount))
  assert.deepEqual(batch, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  const row = {
    registration_id: 'reg-1',
    signer_name: '홍길동',
    agreed_items: batch,
    signature_png: DUMMY_SIG,
    signed_at: '2026-12-24T05:00:00Z'
  }
  // 저장된 서명 1건이 어느 보험사 탭(=어느 보험사 워커)에서도 같은 상한(12)으로 통과한다
  assert.equal(checkPreConsentRow(row, '홍길동').ok, true)
  assert.equal(checkPreConsentRow({ ...row, agreed_items: [1, 4, 9] }, '홍길동').ok, true, '기존 KB 1~9 일괄 서명도 그대로 호환')
  for (const spec of all) {
    const mapped = mod.agreedItemsForInsurer(batch, spec.checkCount)
    assert.deepEqual(mapped, Array.from({ length: spec.checkCount }, (_, i) => i + 1), `${spec.name} 동의함 전체`)
    assert.equal(mod.isAllAgreedForInsurer(batch, spec.checkCount), true, spec.name)
    const slots = slotsForAgreedItems(spec.slots, mapped)
    assert.equal(slots.filter((s) => s.kind === 'check').length, spec.checkCount, `${spec.name} 체크`)
    assert.equal(slots.filter((s) => s.kind === 'signature').length, 1, `${spec.name} 서명란`)
  }
})

test('일괄 동의 항목은 선택 보험사 최대 동의함 개수까지 — KB·삼성 1~9 · 농협 포함 1~10 · 롯데·한화 포함 1~12', () => {
  const counts = (names) => mod.registrationConsentInsurersFor(names).map((s) => s.checkCount)
  const range = (n) => Array.from({ length: n }, (_, i) => i + 1)
  assert.deepEqual(mod.batchAgreedItemsForCheckCounts(counts(['KB손해보험', '삼성화재'])), range(9))
  assert.deepEqual(mod.batchAgreedItemsForCheckCounts(counts(['KB손해보험', 'NH농협손해보험'])), range(10))
  assert.deepEqual(mod.batchAgreedItemsForCheckCounts(counts(['하나손해보험'])), range(8))
  assert.deepEqual(mod.batchAgreedItemsForCheckCounts(counts(['삼성화재', '롯데손해보험'])), range(12))
  assert.deepEqual(mod.batchAgreedItemsForCheckCounts(counts(['롯데손해보험', '한화손해보험'])), range(12))
  assert.deepEqual(mod.batchAgreedItemsForCheckCounts([]), [])
  // KB 없이 고른 보험사(롯데·하나)도 일괄 서명 대상이 된다
  const only = mod.registrationConsentInsurersFor(['롯데손해보험', '하나손해보험'])
  assert.deepEqual(only.map((s) => s.name), ['롯데손해보험', '하나손해보험'])
  const onlyBatch = mod.batchAgreedItemsForCheckCounts(only.map((s) => s.checkCount))
  for (const spec of only) assert.equal(mod.isAllAgreedForInsurer(onlyBatch, spec.checkCount), true, spec.name)
  // 구 DB 제약(1~9 · 카디널리티 1~9)으로 저장 가능한지 — 10곳 이상 보험사 포함이면 마이그레이션 필요
  assert.equal(mod.fitsLegacyAgreedItems(range(9)), true)
  assert.equal(mod.fitsLegacyAgreedItems([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), false)
  assert.equal(mod.fitsLegacyAgreedItems(range(12)), false)
  assert.equal(mod.fitsLegacyAgreedItems([]), false)
})

test('동의 일부([1,4,9])만 받으면 그 보험사에 있는 번호만 V체크 — 하나(8)는 [1,4]', () => {
  assert.deepEqual(mod.agreedItemsForInsurer([1, 4, 9], 9), [1, 4, 9])
  assert.deepEqual(mod.agreedItemsForInsurer([1, 4, 9], 8), [1, 4])
  assert.deepEqual(mod.agreedItemsForInsurer([1, 4, 9], 12), [1, 4, 9])
  assert.deepEqual(mod.agreedItemsForInsurer(['2', '2', 0, 13, 'x', 3], 12), [2, 3])
  assert.deepEqual(mod.agreedItemsForInsurer(null, 9), [])
  assert.equal(mod.isAllAgreedForInsurer([1, 4, 9], 8), false)
  assert.equal(mod.isAllAgreedForInsurer(Array.from({ length: 12 }, (_, i) => i + 1), 8), true)
  assert.equal(mod.isAllAgreedForInsurer(Array.from({ length: 9 }, (_, i) => i + 1), 12), false)
})

test('KB 없이 선택한 보험사(롯데 12 · 하나 8)도 일괄 서명으로 체크 전체·서명란이 채워진다', async () => {
  let captured
  const fill = async (_o, items) => ((captured = items), new Uint8Array([1]))
  for (const [name, count] of [['롯데손해보험', 12], ['하나손해보험', 8], ['삼성화재', 9]]) {
    const spec = mod.registrationConsentInsurerFor(name)
    const mapped = mod.agreedItemsForInsurer(mod.batchAgreedItemsForCheckCounts([count]), count)
    await mod.buildRegistrationConsentPdf(new Uint8Array([1]), {
      date: new Date(2026, 11, 24),
      slots: spec.slots,
      agreedItems: mapped,
      signerName: '홍길동',
      signatureDataUrl: DUMMY_SIG,
      fill
    })
    assert.equal(captured.filter((i) => i.kind === 'check').length, count, `${name} 체크 전체`)
    assert.equal(captured.filter((i) => i.kind === 'signature').length, 1, `${name} 서명란`)
  }
})

test('일괄 서명 UI — 보험사 전부 전달·KB 전용 문구 제거·공용 서명 매핑·PC/모바일 터치(소스 불변식)', async () => {
  const { readFile } = await import('node:fs/promises')
  const read = (p) => readFile(resolve(root, p), 'utf8')
  const dialog = await read('src/renderer/src/components/customer/KbPreConsentDialog.tsx')
  const status = await read('src/renderer/src/components/customer/KbPreConsentStatus.tsx')
  const panel = await read('src/renderer/src/components/customer/KbRegistrationConsentPanel.tsx')
  const manager = await read('src/renderer/src/components/customer/SupabaseCustomerManager.tsx')
  const desk = await read('src/renderer/src/pages/BackOfficeDeskPage.tsx')
  const pad = await read('src/renderer/src/components/insurance-claim/SignaturePad.tsx')
  const svc = await read('src/renderer/src/services/commercial/registrationPreConsentService.ts')

  // 대화상자: 여러 보험사(insurers[])를 받아 적용 보험사 배지로 보여주고, 일괄 제목·공용 안내
  assert.ok(dialog.includes('insurers?: string[]'))
  assert.ok(dialog.includes('일괄 보험사 동의서 서명'))
  assert.ok(dialog.includes('registrationConsentInsurersFor(inputNames)'))
  assert.ok(dialog.includes('agreedItemsRange(itemCount)'))
  assert.ok(dialog.includes('aria-label="서명이 적용되는 보험사"'))
  assert.ok(dialog.includes('동의하지 않는 항목이 있어요'))
  // 고객관리: 첫 보험사 하나만이 아니라 요청의 손해보험사 전부를 넘긴다
  // 기본값은 이번에 고른 보험사 전부 — 이미 대기 중인 요청의 서명 창을 열 때만 그 요청의 보험사를 넘긴다.
  assert.ok(manager.includes('insurers = regNames()') && manager.includes('registrationConsentInsurersFor(insurers)'))
  assert.ok(manager.includes('insurers: specs.map((s) => s.name)'))
  assert.ok(manager.includes('insurers={consentQueue[0].insurers}'))
  assert.ok(!manager.includes('insurerName: spec.name'))
  // 상태 컴포넌트: 일괄 문구 + 전 보험사 전달
  assert.ok(status.includes('insurers?: string[]'))
  assert.ok(status.includes('일괄 동의서 서명 받기'))
  assert.ok(status.includes('insurers={labels}'))
  assert.ok(status.includes('일괄 서명 적용 보험사'))
  // 패널: 모든 보험사 공용 서명을 매핑해 쓰고, 상태에 보험사 전부를 넘긴다
  assert.ok(panel.includes('agreedItemsForInsurer(preConsent.agreedItems, checkCount)'))
  assert.ok(panel.includes('isAllAgreedForInsurer(preConsent.agreedItems, i.checkCount)'))
  assert.ok(panel.includes('<KbPreConsentStatus reg={reg} insurers={insurerNames}'))
  assert.ok(panel.includes('일괄 보험사 동의서 서명'))
  assert.ok(panel.includes('탭을 바꿔도 모든 보험사 동의서에 이 서명이 자동으로 들어갑니다'))
  assert.ok(panel.includes('이 화면에서 서명 다시 그리기'))
  assert.ok(!panel.includes('loadPreConsent(registrationId, customerName, checkCount)'), '탭의 동의함 개수로 서명을 거부하지 않는다')
  // FC(총무 상황판 읽기 전용)도 요청의 손해보험사 전부를 넘긴다
  assert.ok(desk.includes('insurers={registrationConsentInsurersFor(r.insurers).map((i) => i.name)}'))
  // 서명 패드: PC 마우스(Pointer Events) + 모바일 터치(touch-action: none) + touchcancel
  for (const token of ['onPointerDown', 'onPointerMove', 'onPointerUp', 'touch-none', "touchAction: 'none'", 'onTouchCancel']) {
    assert.ok(pad.includes(token), token)
  }
  // 모바일 390px 대응: 바텀 시트·버튼 줄바꿈·번호표 4열·긴 문구 줄바꿈
  assert.ok(dialog.includes('items-end justify-center') && dialog.includes('sm:items-center'))
  assert.ok(dialog.includes('grid-cols-4 gap-1.5 sm:grid-cols-6'))
  assert.ok(dialog.includes('break-words'))
  // DB 제약(max12 마이그레이션 미적용) 오류는 조용히 삼키지 않고 파일명과 함께 안내한다
  assert.ok(svc.includes("error?.code === '23514'"))
  assert.ok(svc.includes("AGREED_ITEMS_LIMIT"))
  assert.ok(svc.includes('20261224_registration_pre_consents_max12.sql'))
})

test('동의서 팩스 실패 메모 — 워커가 남긴 문구를 미발송/발송 확인 필요로 구분하고, 화면이 재시도 안내를 보여 준다', async () => {
  const { buildRegistrationFaxFailureNote, parseRegistrationFaxFailureNote } = mod
  // 미발송(시간 초과 등) — 다시 보내도 안전한 상태
  const notSent = buildRegistrationFaxFailureNote({
    tag: 'KB자동화',
    senderLabel: '엔팩스',
    fax: '0505-136-4943',
    detail: '사람 확인 대기 시간(10분)이 지나 발송하지 않았습니다. 보내려면 다시 실행해 주세요.'
  })
  assert.match(notSent, /^\[KB자동화\] 동의서 팩스 미발송\(엔팩스\) — PC 워커를 다시 실행/)
  assert.deepEqual(parseRegistrationFaxFailureNote(notSent), {
    kind: 'not_sent',
    detail: 'PC 워커를 다시 실행하거나 직접 팩스(0505-136-4943)로 보내주세요: 사람 확인 대기 시간(10분)이 지나 발송하지 않았습니다. 보내려면 다시 실행해 주세요.'
  })
  // [팩스보내기]까지 눌렀지만 완료를 확인하지 못함 — 먼저 발송결과 확인
  const unconfirmed = buildRegistrationFaxFailureNote({
    tag: 'KB자동화',
    prefix: 'KB손해보험 고객등록은 완료됐지만 ',
    senderLabel: '엔팩스',
    detail: '[팩스보내기]를 눌렀지만 발송 완료를 확인하지 못했습니다.',
    unconfirmed: true
  })
  assert.match(unconfirmed, /동의서 팩스 발송 확인 필요\(엔팩스\) — 엔팩스 발송결과를 먼저 확인/)
  assert.equal(parseRegistrationFaxFailureNote(unconfirmed).kind, 'unconfirmed')
  // 예전 문구(발송 실패)도 미발송으로 읽는다
  const legacy =
    '[KB자동화] 동의서 팩스 발송 실패(엔팩스) — 직접 팩스(0505-136-4943)로 보내주세요: 사람 확인 대기 시간(10분)이 지나 발송하지 않았습니다. 보내려면 다시 실행해 주세요.'
  assert.equal(parseRegistrationFaxFailureNote(legacy).kind, 'not_sent')
  // 워커가 남긴 실패 메모가 아니면 null — 일반 총무 메모·다른 실패는 걸러진다
  assert.equal(parseRegistrationFaxFailureNote(null), null)
  assert.equal(parseRegistrationFaxFailureNote('KB 승인 확인 필요'), null)
  assert.equal(parseRegistrationFaxFailureNote('[KB자동화] 처리 실패 — OTP 시간 초과'), null)

  const { readFile } = await import('node:fs/promises')
  const read = (p) => readFile(resolve(root, p), 'utf8')
  const panel = await read('src/renderer/src/components/customer/KbRegistrationConsentPanel.tsx')
  const status = await read('src/renderer/src/components/customer/KbPreConsentStatus.tsx')
  const admin = await read('src/renderer/src/pages/RegistrationAdminPage.tsx')
  const svc = await read('src/renderer/src/services/commercial/registrationPreConsentService.ts')
  const worker = await read('workers/kb-automation/src/index.ts')
  // 패널: 팩스 접수 전 실패 메모가 있으면 상태 + 재시도 안내, 실시간 목록 갱신 때 저장된 서명 상태도 다시 읽는다
  assert.ok(panel.includes('parseRegistrationFaxFailureNote(reg.note)'))
  assert.ok(panel.includes('동의서 팩스가 아직 나가지 않았습니다'))
  assert.ok(panel.includes('동의서 팩스 발송 확인 필요'))
  assert.ok(panel.includes('PC 워커를 다시 실행하면'))
  assert.ok(panel.includes('[reloadPreConsent, reg]'), '실시간 갱신 시 저장된 서명을 다시 읽는다')
  // 상태 컴포넌트: 부분 완료(KB 등록만 끝) 배지 · 진행 버튼 숨김 · 서명 후 미발송 표시
  assert.ok(status.includes('status.kbRegisteredAt ? ('))
  assert.ok(status.includes('고객등록 완료'))
  assert.ok(status.includes('동의서 팩스 미발송 — PC 워커를 다시 실행해야 합니다'))
  assert.ok(svc.includes('kb_registered_at'))
  // 관리자 페이지: 실패 메모가 목록 카드에 보인다
  assert.ok(admin.includes('최근 메모: {r.note}'))
  // 워커: 문구를 공유 도우미로 만든다(화면 판별과 같은 규칙)
  assert.ok(worker.includes('buildRegistrationFaxFailureNote('))
})

test('미성년 본인 서명 — KB손해보험만 받고, 성인은 선택한 보험사 전부 그대로', () => {
  const specs = mod.registrationConsentInsurersFor(['KB손보', 'DB손해보험', '흥국화재'])
  assert.deepEqual(mod.selfSignInsurers(specs, true).map((s) => s.name), ['KB손해보험'])
  assert.deepEqual(mod.selfSignInsurers(specs, false), specs)
  assert.deepEqual(mod.selfSignInsurers(mod.registrationConsentInsurersFor(['DB손해보험']), true), [])
})

test('만 14세 미만 동의서 — 본인 칸은 비우고 KB 법정대리인 칸에 부모 이름과 서명을 넣는다', async () => {
  const kb = mod.registrationConsentInsurerFor('KB손해보험')
  assert.equal(mod.consentSlotsForCustomer(kb, false), kb.slots)
  const slots = mod.consentSlotsForCustomer(kb, true)
  const sign = slots.filter((s) => s.kind === 'signature')
  assert.equal(sign.length, 1)
  assert.ok(sign[0].xf > 0.469 && sign[0].xf + sign[0].widthF < 0.684, '법정대리인 1번 칸 안')
  assert.ok(sign[0].yf > 0.688 && sign[0].yf + sign[0].heightF < 0.748, '점선 아래 안내문을 가리지 않는다')
  // 자리를 재지 않은 보험사는 서명 칸을 비운다
  assert.equal(mod.consentSlotsForCustomer(mod.registrationConsentInsurerFor('DB손해보험'), true).some((s) => s.kind === 'signature'), false)
  let items = []
  await mod.buildRegistrationConsentPdf(new Uint8Array([1]), { slots, guardianName: '김부모', signatureDataUrl: 'data:image/png;base64,AA', fill: async (_, i) => ((items = i), new Uint8Array()) })
  assert.ok(items.some((i) => i.fieldKey === 'guardianName' && i.text === '김부모'))
  assert.equal(items.filter((i) => i.kind === 'signature').length, 1)
})
