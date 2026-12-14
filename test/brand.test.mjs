import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const output = await build({ entryPoints: ['src/renderer/src/brand/brand.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-brand-')), file = join(dir, 'module.mjs')
await writeFile(file, output.outputFiles[0].text)
const mod = await import(pathToFileURL(file).href)

test('아무 설정이 없으면 SJ INVEST 그대로', () => {
  const b = mod.resolveBrand({})
  assert.equal(b.name, 'SJ INVEST')
  assert.equal(b.isDefault, true)
  assert.equal(b.ceoName, '김세종')
  assert.equal(b.tagline, 'WEALTH · INSURANCE · FUTURE')
  assert.equal(b.supabaseUrl, '')
  assert.equal(b.slogan, '', 'SJ 는 시작 화면 없음')
})

test('다른 회사는 이름·서버를 자기 것으로 쓰고 SJ 문구를 물려받지 않는다', () => {
  const b = mod.resolveBrand({ VITE_BRAND_ID: 'acme', VITE_BRAND_NAME: '가상금융', VITE_BRAND_SUPABASE_URL: 'https://example.supabase.co', VITE_BRAND_SUPABASE_ANON_KEY: 'k' })
  assert.equal(b.name, '가상금융')
  assert.equal(b.isDefault, false)
  assert.equal(b.tagline, '')
  assert.equal(b.ceoName, '')
  assert.equal(b.ceoTitle, '대표')
  assert.equal(b.supabaseUrl, 'https://example.supabase.co')
})

test('이름을 안 주면 id 를 이름으로 쓴다 (SJ 이름이 새어 나가지 않게)', () => {
  assert.equal(mod.resolveBrand({ VITE_BRAND_ID: 'acme' }).name, 'acme')
})

test('시작 화면 문구를 주면 그대로 들어간다', () => {
  const b = mod.resolveBrand({ VITE_BRAND_ID: 'acme', VITE_BRAND_NAME: '가상금융', VITE_BRAND_SLOGAN: '한 줄 소개', VITE_BRAND_FOOTER: '아래 글씨' })
  assert.equal(b.slogan, '한 줄 소개')
  assert.equal(b.footer, '아래 글씨')
})

test('사이트 주소 — SJ 는 SJ 주소, 다른 회사는 자기 주소(없으면 지금 열린 주소)이고 SJ 주소로 새지 않는다', () => {
  const sj = mod.resolveBrand({})
  assert.equal(sj.siteUrl, 'https://sj-invest.pages.dev')
  assert.equal(mod.brandSiteUrl(sj, 'file://'), 'https://sj-invest.pages.dev')
  const other = mod.resolveBrand({ VITE_BRAND_ID: 'acme' })
  assert.equal(other.siteUrl, '')
  assert.equal(mod.brandSiteUrl(other, 'https://acme.example'), 'https://acme.example')
  assert.equal(mod.brandSiteUrl(other, ''), '', '주소를 모르면 비운다 — SJ 주소를 쓰지 않는다')
  const fixed = mod.resolveBrand({ VITE_BRAND_ID: 'acme', VITE_BRAND_SITE_URL: 'https://app.acme.example/' })
  assert.equal(mod.brandSiteUrl(fixed, 'https://other.example'), 'https://app.acme.example')
})

test('체험 화면 대표 이름 — 다른 회사 배포에는 SJ 사람 이름이 나오지 않는다', () => {
  assert.equal(mod.demoOwnerName(mod.resolveBrand({})), '김세종')
  assert.equal(mod.demoOwnerName(mod.resolveBrand({ VITE_BRAND_ID: 'acme', VITE_BRAND_CEO_NAME: '홍길동' })), '홍길동')
  assert.equal(mod.demoOwnerName(mod.resolveBrand({ VITE_BRAND_ID: 'acme' })), '대표')
})
