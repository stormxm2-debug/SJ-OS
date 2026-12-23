/**
 * PDF 양식 텍스트 배치 — 개행 정리 · 폭 맞춤 축소 · 말줄임 · 여러 줄 배치 테스트.
 * 실행: node --test test/pdfTextLayout.test.mjs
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
  entryPoints: [resolve(root, 'src/renderer/src/services/files/pdfTextLayout.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-pdf-text-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const { fitClaimText, splitClaimParagraphs, wrapClaimLine } = await import(file)

// 한글은 글자 크기만큼, 그 밖의 문자는 절반 너비로 측정한다고 가정
const measure = (text, size) => [...text].reduce((n, ch) => n + (/[가-힣]/.test(ch) ? size : size * 0.5), 0)

test('개행(\\r\\n·\\r·\\n)을 정리해 빈 줄을 뺀다', () => {
  assert.deepEqual(splitClaimParagraphs('첫 줄\r\n둘째 줄\r셋째 줄\n\n  넷째   줄  '), ['첫 줄', '둘째 줄', '셋째 줄', '넷째 줄'])
  assert.deepEqual(splitClaimParagraphs('   \n\r\n  '), [])
})

test('한 줄 칸: 개행을 공백으로 합쳐 다음 줄(병원명)을 침범하지 않는다', () => {
  const raw = '야외 활동 중 넘어져 우측 손목 통증으로 내원\n물리치료 및 약물치료 3회'
  const fit = fitClaimText(raw, { fontSize: 9, maxWidth: 430, measure })
  assert.equal(fit.lines.length, 1)
  assert.equal(fit.lines[0], '야외 활동 중 넘어져 우측 손목 통증으로 내원 물리치료 및 약물치료 3회')
  assert.ok(!fit.lines[0].includes('\n'))
  assert.equal(fit.truncated, false)
  assert.ok(measure(fit.lines[0], fit.size) <= 430)
})

test('한 줄 칸: 62자 긴 문장은 글자 크기를 줄여 폭 안에 맞춘다', () => {
  const long = '야외 활동 중 넘어져 우측 손목 통증으로 내원하여 방사선 검사 및 물리치료와 약물치료를 3회 받았고 현재도 통증이 지속되어 추가 진료 예정입니다'
  assert.ok([...long].length >= 60)
  const fit = fitClaimText(long, { fontSize: 9, maxWidth: 430, minFontSize: 5, measure })
  assert.equal(fit.lines.length, 1)
  assert.equal(fit.truncated, false)
  assert.equal(fit.shrunk, true)
  assert.ok(fit.size >= 5 && fit.size < 9, `size=${fit.size}`)
  assert.ok(measure(fit.lines[0], fit.size) <= 430, `width=${measure(fit.lines[0], fit.size)}`)
  assert.equal(fit.lines[0], long)
})

test('한 줄 칸: 최소 크기에서도 넘치면 폭 안에 들어오게 끝을 …로 자른다', () => {
  const huge = '가'.repeat(200)
  const fit = fitClaimText(huge, { fontSize: 9, maxWidth: 120, minFontSize: 5, measure })
  assert.equal(fit.lines.length, 1)
  assert.equal(fit.truncated, true)
  assert.ok(fit.lines[0].endsWith('…'))
  assert.ok(measure(fit.lines[0], fit.size) <= 120, `width=${measure(fit.lines[0], fit.size)}`)
})

test('여러 줄 칸(maxLines>=2): 개행을 보존하고 줄 수 안에 맞춘다', () => {
  const fit = fitClaimText('첫 줄\n둘째 줄', { fontSize: 9, maxWidth: 430, maxLines: 3, measure })
  assert.deepEqual(fit.lines, ['첫 줄', '둘째 줄'])
  assert.equal(fit.truncated, false)

  const long = '가'.repeat(80)
  const fit2 = fitClaimText(long, { fontSize: 9, maxWidth: 90, maxLines: 2, minFontSize: 5, measure })
  assert.ok(fit2.lines.length <= 2)
  assert.equal(fit2.truncated || fit2.shrunk, true)
  if (fit2.truncated) assert.ok(fit2.lines[fit2.lines.length - 1].endsWith('…'))
  for (const line of fit2.lines) assert.ok(measure(line, fit2.size) <= 90, `width=${measure(line, fit2.size)}`)
})

test('단어 경계 우선 줄바꿈 — 공백이 있으면 공백에서 나눈다', () => {
  const lines = wrapClaimLine('가나다 라마바 사아자', 60, (t) => measure(t, 9))
  assert.deepEqual(lines, ['가나다 라마바', '사아자'])
})

test('빈 텍스트는 줄 없음', () => {
  const fit = fitClaimText('  \r\n ', { fontSize: 9, maxWidth: 100, measure })
  assert.deepEqual(fit.lines, [])
  assert.equal(fit.truncated, false)
})
