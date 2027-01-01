/**
 * 사업자 정보 · 개인정보 처리방침 · 광고 심의 표시.
 * 빈칸이 있는 처리방침이나 심의받지 않은 표시가 고객에게 보이지 않는지 확인한다.
 * 실행: node --test test/legalNotices.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  stdin: {
    contents: `
      export * from './src/shared/legal/companyInfo.ts'
      export * from './src/shared/legal/privacyPolicy.ts'
      export * from './src/shared/legal/adReview.ts'
      export * from './src/shared/legal/staticNotices.ts'
      export { default as PrivacyPolicyPage } from './src/renderer/src/pages/PrivacyPolicyPage.tsx'
      export { default as PublicPage } from './src/renderer/src/components/public-page/PublicPage.tsx'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  write: false,
  logLevel: 'silent',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  define: { 'import.meta.env': '{}' },
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') }
})
const dir = await mkdtemp(join(root, 'node_modules/.sj-legal-')).catch(() => mkdtemp(join(tmpdir(), 'sj-legal-')))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const L = await import(pathToFileURL(file))
test.after(async () => {
  const { rm } = await import('node:fs/promises')
  await rm(dir, { recursive: true, force: true })
})

// 시험용 값 — 실제 회사 정보가 아니다.
const FULL = {
  legalName: '시험상사',
  ceoName: '홍시험',
  bizNumber: '000-00-00000',
  address: '서울시 시험구 시험로 1',
  privacyOfficerName: '홍담당',
  privacyOfficerTitle: '실장',
  privacyContact: '02-000-0000',
  residentNumberBasis: '시험법 제1조',
  customerRetention: '상담 종료 후 3년',
  applicantRetention: '신청일부터 1년',
  staffRetention: '퇴사 후 3년',
  effectiveOn: '2027-01-15',
  reviewedOn: '2027-01-10'
}

test('회사 정보 — 하나라도 비거나 모양이 틀리면 게시 준비가 안 된 것으로 본다', () => {
  assert.equal(L.isPrivacyPolicyReady(FULL), true)
  for (const key of Object.keys(FULL)) {
    assert.deepEqual(L.missingCompanyInfo({ ...FULL, [key]: ' ' }), [L.COMPANY_INFO_LABELS[key]], key)
  }
  assert.deepEqual(L.missingCompanyInfo({ ...FULL, address: '[주소]' }), ['사업장 주소'])
  assert.deepEqual(L.missingCompanyInfo({ ...FULL, effectiveOn: '곧' }), ['처리방침 시행일'])
  assert.deepEqual(L.missingCompanyInfo({ ...FULL, bizNumber: '123' }), ['사업자등록번호'])
})

test('지금 저장된 회사 정보는 다 차 있거나, 아니면 고객 화면에 아무것도 보이지 않는다', () => {
  const footer = renderToStaticMarkup(createElement(L.PublicPage, { title: '시험', children: null }))
  assert.equal(footer.includes('개인정보 처리방침'), L.isPrivacyPolicyReady())
  const page = renderToStaticMarkup(createElement(L.PrivacyPolicyPage))
  assert.equal(page.includes('data-testid="privacy-not-ready"'), !L.isPrivacyPolicyReady())
})

test('처리방침 본문 — 회사 정보가 들어가고, 쓰는 외부 회사가 모두 나오며, 빈칸 표시가 없다', () => {
  const html = renderToStaticMarkup(createElement(L.PrivacyPolicyPage, { info: FULL }))
  assert.ok(html.includes('data-testid="privacy-policy"'))
  for (const key of ['legalName', 'privacyOfficerName', 'privacyOfficerTitle', 'privacyContact', 'residentNumberBasis', 'customerRetention', 'applicantRetention', 'staffRetention', 'effectiveOn']) {
    assert.ok(html.includes(FULL[key]), `본문에 빠짐: ${key}`)
  }
  for (const name of ['Supabase', 'Anthropic', 'OpenAI', 'CODEF', 'SOLAPI', '엔팩스', 'Cloudflare', 'OpenStreetMap', '하이픈코퍼레이션']) {
    assert.ok(html.includes(name), `빠진 회사: ${name}`)
  }
  for (const title of ['쓰는 목적', '제공하는 정보', '국외 이전', '보관이 끝난 정보', '고객의 권리', '정보를 지키는 방법', '쿠키', '개인정보 보호책임자']) {
    assert.ok(html.includes(title), `빠진 항목: ${title}`)
  }
  const strings = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [])
  for (const text of strings(L.buildPrivacyPolicy(FULL))) assert.ok(text.trim() && !/[[\]]|undefined/.test(text), `빈칸 표시: ${text}`)
})

test('광고 심의 표시 — 세 칸이 모두 있어야 나온다', () => {
  const ok = { reviewer: '시험사 준법감시인', number: '제2027-0001호', validity: '2027.01.15~2028.01.14' }
  assert.equal(L.adReviewLine(ok), '시험사 준법감시인 심의필 제2027-0001호 (2027.01.15~2028.01.14)')
  for (const key of Object.keys(ok)) assert.equal(L.adReviewLine({ ...ok, [key]: '' }), '')
})

test('정적 페이지 자리표 — 채울 값이 있으면 넣고, 없으면 흔적 없이 지운다', async () => {
  const ok = { reviewer: '시험사', number: '1', validity: '2027' }
  for (const name of ['check.html', 'card.html']) {
    const src = await readFile(join(root, 'src/renderer/public', name), 'utf8')
    const empty = L.fillStaticNotices(src, null, null)
    assert.equal(/company-notice|ad-review/.test(empty), false)
    assert.equal(empty.includes('개인정보 처리방침'), false)
    const full = L.fillStaticNotices(src, { ...FULL, legalName: 'A<b>&"' }, ok)
    assert.ok(full.includes('href="/?privacy=1"'))
    assert.ok(full.includes('A&lt;b&gt;&amp;&quot;'), '회사 정보는 글자로만 들어간다')
    assert.equal(full.includes('심의필'), name === 'check.html')
  }
})
