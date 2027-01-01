/**
 * 명함 동적 QR(_redirects) 단위 테스트.
 *
 * 명함에 인쇄하는 QR 주소(https://sj-invest.pages.dev/q/<slug>)는 종이에 박히므로
 * 바뀌면 안 되고, 뒤에서 목적지만 302(임시 이동)로 바꿀 수 있어야 한다.
 * 그래서 아래를 고정한다:
 *   · 12명 slug 전부에 규칙이 있다
 *   · 전부 302 다 (301 이면 손님 폰이 옛 목적지를 영구히 기억한다)
 *   · SPA fallback(/* /index.html 200) 보다 위에 있다 (아래면 앱 화면으로 떨어진다)
 *   · 점검 페이지(/check)는 광고 심의를 마친 뒤에만 연결한다 (src/shared/legal/adReview.ts)
 * 실행: node --test test/dynamicQrLinks.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const redirectsPath = resolve(root, 'src/renderer/public/_redirects')
const raw = readFileSync(redirectsPath, 'utf8')

const bundled = await build({ entryPoints: [resolve(root, 'src/shared/legal/adReview.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const { isAdReviewed } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

// 12명 명함 slug (명함 QR 에 박히는 주소의 마지막 부분 — 바뀌면 안 된다)
const SLUGS = [
  'kimsejong',
  'ohchangyeon',
  'parksangwon',
  'choijaedong',
  'leeminhyeong',
  'kimkwanhun',
  'jeonyoungsoo',
  'shinuijin',
  'choijewoo',
  'janghanyoo',
  'leewoongbeom',
  'yooseonggwang'
]

/** _redirects 를 줄 단위로 읽는다. 빈 줄·# 주석은 건너뛴다. */
function parseRedirects(text) {
  return text
    .split(/\r?\n/)
    .map((line, index) => ({ line: index + 1, text: line.trim() }))
    .filter(({ text }) => text.length > 0 && !text.startsWith('#'))
    .map(({ line, text }) => {
      const [source, destination, code = ''] = text.split(/\s+/)
      return { line, source, destination, code }
    })
}

const rules = parseRedirects(raw)
const qRules = rules.filter((r) => r.source.startsWith('/q/'))
const spaFallback = rules.find((r) => r.source === '/*')

test('SPA fallback(/* /index.html 200) 규칙이 그대로 있다', () => {
  assert.ok(spaFallback, '/* /index.html 200 규칙이 없다')
  assert.equal(spaFallback.destination, '/index.html')
  assert.equal(spaFallback.code, '200')
})

test('12명 slug 전부 /q/<slug> 규칙이 있다', () => {
  const sources = new Set(qRules.map((r) => r.source))
  for (const slug of SLUGS) {
    assert.ok(sources.has(`/q/${slug}`), `/q/${slug} 규칙이 없다`)
  }
  // 모르는 /q/ 주소가 섞여 있지 않다 (오타 slug 방지)
  const expected = new Set(SLUGS.map((slug) => `/q/${slug}`))
  for (const r of qRules) {
    assert.ok(expected.has(r.source), `등록되지 않은 QR 주소: ${r.source} (${r.line}행)`)
  }
  assert.equal(qRules.length, SLUGS.length, '/q/ 규칙은 12명당 1줄씩이어야 한다')
})

test('모든 /q/<slug> 규칙은 302(임시 이동)다 — 301 금지', () => {
  for (const r of qRules) {
    assert.equal(r.code, '302', `${r.source} 이 302 가 아니다 (${r.code || '코드 없음'}) — ${r.line}행`)
  }
  // 301·308 같은 영구 이동은 이 파일 어디에도 두지 않는다
  for (const r of rules) {
    assert.ok(!['301', '308'].includes(r.code), `영구 이동(${r.code}) 규칙이 있다 — ${r.line}행: ${r.text}`)
  }
})

test('모든 /q/<slug> 규칙은 목적지가 비어 있지 않은 한 줄 주소다', () => {
  for (const r of qRules) {
    assert.ok(r.destination, `${r.source} 목적지가 없다 (${r.line}행)`)
    assert.match(
      r.destination,
      /^(https:\/\/|\/)[^\s]*$/,
      `${r.source} 목적지는 https:// 주소이거나 / 로 시작하는 사이트 안 경로여야 한다: ${r.destination}`
    )
    assert.ok(!r.destination.startsWith('/q/'), `${r.source} 목적지가 /q/ 로 되돌아간다: ${r.destination}`)
  }
})

test('12명 전부 본인 owner 로 연결된다 — 심의 전에는 연락처 페이지(/card)만', () => {
  const allowed = isAdReviewed() ? ['card', 'check'] : ['card']
  for (const slug of SLUGS) {
    const rule = qRules.find((r) => r.source === `/q/${slug}`)
    assert.ok(rule, `/q/${slug} 규칙이 없다`)
    assert.ok(
      allowed.some((page) => rule.destination === `https://sj-invest.pages.dev/${page}?owner=${slug}`),
      `/q/${slug} 목적지가 맞지 않는다(심의 전에는 /card, 늘 본인 owner): ${rule.destination}`
    )
  }
})

test('심의 전에는 점검 페이지 주소를 직접 열어도 연락처 페이지로 간다', () => {
  for (const source of ['/check', '/check.html']) {
    const rule = rules.find((r) => r.source === source)
    if (isAdReviewed()) {
      assert.equal(rule, undefined, `심의를 마쳤으면 ${source} 규칙을 지워야 페이지가 열린다`)
      continue
    }
    assert.ok(rule, `${source} 규칙이 없다`)
    assert.equal(rule.destination, '/card')
    assert.equal(rule.code, '302')
    assert.ok(rule.line < spaFallback.line)
  }
})

test('/q/<slug> 규칙은 전부 SPA fallback(/*)보다 위에 있다', () => {
  assert.ok(spaFallback, '/* /index.html 200 규칙이 없다')
  for (const r of qRules) {
    assert.ok(
      r.line < spaFallback.line,
      `${r.source} (${r.line}행) 이 SPA fallback (${spaFallback.line}행) 보다 아래에 있다 — 위로 옮겨야 /q/ 가 산다`
    )
  }
})

test('SPA fallback 은 마지막 규칙이고, 같은 주소가 두 번 나오지 않는다', () => {
  const last = rules[rules.length - 1]
  assert.equal(last.source, '/*', '/* /index.html 200 이 규칙들 중 맨 아래에 있어야 한다')
  const seen = new Map()
  for (const r of rules) {
    assert.ok(!seen.has(r.source), `같은 주소 규칙이 두 번 있다: ${r.source} (${seen.get(r.source)}행, ${r.line}행)`)
    seen.set(r.source, r.line)
  }
})

test('빌드 결과(dist)로 복사되는 public 폴더 안에 있다', () => {
  // Vite 가 src/renderer/public → dist 루트로 그대로 복사한다.
  assert.ok(redirectsPath.endsWith('src/renderer/public/_redirects'))
})
