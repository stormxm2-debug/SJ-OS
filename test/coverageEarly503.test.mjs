/**
 * 보장분석표 판독 — "키 없음 503은 본문을 다 읽은 뒤" + "504·타임아웃은 재시도하지 않음" 테스트.
 *
 * - 엣지함수(coverage-extract·coverage-compare): ANTHROPIC_API_KEY 가 없어도 요청 본문(req.json())을
 *   먼저 끝까지 읽고 나서 503을 돌려준다. 큰 본문을 남겨둔 채 조기 503을 내면 Supabase 게이트웨이가
 *   응답을 못 흘려보내 150초 뒤 504(빈 본문)가 된다.
 * - 클라이언트(beforeAfterCoverageService.extractCoverage): 504·타임아웃(aborted)은 retryable:false 로
 *   돌려주어, 긴 문서 묶음 실패 시 160초를 한 번 더 기다리는 재시도를 막는다.
 *
 * 실행: node --test test/coverageEarly503.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const ROOT = process.cwd()

async function bundleToFile(entry, opts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sj-cov-'))
  const outfile = path.join(dir, 'mod.mjs')
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'node',
    logLevel: 'silent',
    ...opts
  })
  await writeFile(outfile, result.outputFiles[0].text, 'utf8')
  return outfile
}

// ── 1. 엣지함수: 키 누락 503은 본문을 읽은 뒤 ────────────────────────────────
async function loadEdgeHandler(name, envValues) {
  let handler = null
  globalThis.Deno = {
    serve: (h) => {
      handler = h
    },
    env: { get: (k) => envValues[k] }
  }
  const file = await bundleToFile(path.join(ROOT, `supabase/functions/${name}/index.ts`))
  await import(pathToFileURL(file).href)
  assert.equal(typeof handler, 'function', `${name}: Deno.serve 핸들러를 잡지 못했습니다`)
  return handler
}

const bigPayload = {
  files: [{ name: '보장분석표.pdf', data: 'A'.repeat(200_000), mediaType: 'application/pdf' }],
  chunk: true,
  split: true
}

for (const name of ['coverage-extract', 'coverage-compare']) {
  test(`${name}: ANTHROPIC_API_KEY 없음 → 큰 본문을 끝까지 읽은 뒤 503(ANTHROPIC_API_KEY_MISSING)`, async () => {
    const handler = await loadEdgeHandler(name, {})
    const body = name === 'coverage-extract' ? bigPayload : { before: { premium: 50000, items: [] }, plans: [{ label: '안 1', items: [] }] }
    const req = new Request('https://example.supabase.co/functions/v1/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const res = await handler(req)
    assert.equal(res.status, 503)
    const data = await res.json()
    assert.equal(data.success, false)
    assert.equal(data.code, 'ANTHROPIC_API_KEY_MISSING')
    assert.equal(req.bodyUsed, true, '본문을 읽기 전에 503을 돌려주면 게이트웨이에서 504로 끊긴다')
  })

  test(`${name}: 깨진 JSON 본문 → 400이지만 본문은 소비된 상태`, async () => {
    const handler = await loadEdgeHandler(name, {})
    const req = new Request('https://example.supabase.co/functions/v1/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json'
    })
    const res = await handler(req)
    assert.equal(res.status, 400)
    assert.equal(req.bodyUsed, true)
  })
}

// ── 2. 클라이언트: 504·타임아웃은 재시도하지 않음 ─────────────────────────────
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis
if (typeof globalThis.FileReader === 'undefined') {
  // Node 에는 FileReader 가 없다 — blobToBase64 가 쓰는 부분만 최소로 흉내 낸다
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then(
        (buf) => {
          this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buf).toString('base64')}`
          this.onload?.()
        },
        (err) => {
          this.error = err
          this.onerror?.()
        }
      )
    }
  }
}

const serviceFile = await bundleToFile(path.join(ROOT, 'src/renderer/src/services/commercial/beforeAfterCoverageService.ts'), {
  alias: { '@renderer': path.join(ROOT, 'src/renderer/src') },
  // xlsx(CJS)가 node 내장 모듈을 require 할 수 있게 배너로 require 를 연결
  banner: { js: "import { createRequire as __sjCreateRequire } from 'node:module'; const require = __sjCreateRequire(import.meta.url);" },
  define: {
    'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: 'https://test.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon-test' })
  }
})
const { extractCoverage } = await import(pathToFileURL(serviceFile).href)

async function makePdfFile(pages, name = '보장분석표.pdf') {
  const { PDFDocument } = await import('pdf-lib')
  const pdf = await PDFDocument.create()
  for (let i = 0; i < pages; i += 1) pdf.addPage()
  const bytes = await pdf.save()
  return new File([bytes], name, { type: 'application/pdf' })
}

function makeImageFile() {
  return new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4])], '증권.png', { type: 'image/png' })
}

const okPayload = {
  success: true,
  result: {
    insurer: 'DB손해보험',
    product: '참좋은',
    monthlyPremium: 82000,
    contractDate: '2021-03-01',
    items: [{ category: '암진단', label: '일반암진단비', amountText: '3천만원', amountManwon: 3000, premium: 5000 }]
  }
}

function mockFetch(responder) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return responder(calls.length, url, init)
  }
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    }
  }
}

test('504(빈 본문)은 재시도하지 않고 시간 초과 안내를 돌려준다 — 긴 PDF도 묶음당 1회만 호출', async () => {
  const file = await makePdfFile(14) // 6+6+2 = 3묶음
  const m = mockFetch(() => new Response('', { status: 504 }))
  try {
    const r = await extractCoverage(file, undefined, undefined, { split: true })
    assert.equal(r.ok, false)
    assert.equal(r.retryable, false)
    assert.match(r.error, /판독 서버가 응답하지 않았습니다\(시간 초과\)\. 잠시 후 다시 시도해 주세요\./)
    assert.equal(m.calls.length, 3, '504는 재시도 없이 묶음 수(3)만큼만 호출해야 한다')
  } finally {
    m.restore()
  }
})

test('한 파일(쪽 분할 없음) 504도 재시도 없이 바로 안내하고 retryable:false', async () => {
  const m = mockFetch(() => new Response('', { status: 504 }))
  try {
    const r = await extractCoverage(makeImageFile())
    assert.equal(r.ok, false)
    assert.equal(r.retryable, false)
    assert.equal(r.error, '판독 서버가 응답하지 않았습니다(시간 초과). 잠시 후 다시 시도해 주세요.')
    assert.equal(m.calls.length, 1)
  } finally {
    m.restore()
  }
})

test('타임아웃(aborted)은 재시도하지 않는다 — 긴 PDF도 묶음당 1회만 호출', async () => {
  const file = await makePdfFile(14)
  const m = mockFetch(() => {
    throw new DOMException('The operation was aborted.', 'AbortError')
  })
  try {
    const r = await extractCoverage(file, undefined, undefined, { split: true })
    assert.equal(r.ok, false)
    assert.equal(r.retryable, false)
    assert.match(r.error, /추출 시간이 초과되었습니다/)
    assert.equal(m.calls.length, 3, '타임아웃은 재시도 없이 묶음 수(3)만큼만 호출해야 한다')
  } finally {
    m.restore()
  }
})

test('서버 키 누락 503은 disabled:true 로 돌려주고 재시도하지 않는다', async () => {
  const file = await makePdfFile(14)
  const body = { success: false, code: 'ANTHROPIC_API_KEY_MISSING', error: 'ANTHROPIC_API_KEY 시크릿이 설정되지 않았습니다.' }
  const m = mockFetch(() => new Response(JSON.stringify(body), { status: 503, headers: { 'Content-Type': 'application/json' } }))
  try {
    const r = await extractCoverage(file, undefined, undefined, { split: true })
    assert.equal(r.ok, false)
    assert.equal(r.disabled, true)
    assert.equal(r.error, body.error)
    assert.equal(m.calls.length, 3)
  } finally {
    m.restore()
  }
})

test('일시 오류(502)는 예전처럼 한 번 다시 읽는다 — 재시도 자체는 유지', async () => {
  const file = await makePdfFile(14)
  const fail = () => new Response(JSON.stringify({ success: false, error: '일시 오류' }), { status: 502, headers: { 'Content-Type': 'application/json' } })
  const ok = () => new Response(JSON.stringify(okPayload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  const m = mockFetch((n) => (n === 1 ? fail() : ok()))
  try {
    const r = await extractCoverage(file, undefined, undefined, { split: false })
    assert.equal(r.ok, true)
    assert.equal(r.doc.items.length, 1)
    assert.equal(m.calls.length, 4, '첫 묶음 실패 1회 + 재시도 1회 + 나머지 묶음 2회')
  } finally {
    m.restore()
  }
})
