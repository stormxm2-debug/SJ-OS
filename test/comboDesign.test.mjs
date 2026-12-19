/**
 * 복합 설계 — 기존 조합 설계안(coverageMix) 결과로 "뺄 특약 줄"을 고르는지.
 * 실행: node --test test/comboDesign.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const outDir = path.resolve('node_modules/.cache/sj-test')
mkdirSync(outDir, { recursive: true })
const outfile = path.join(outDir, 'comboDesign.mjs')
const stubPdf = {
  name: 'stub-pdf',
  setup(b) {
    b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'stub', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const loadPdfjs = async () => { throw new Error("x") }', loader: 'js' }))
  }
}
await build({
  entryPoints: ['src/renderer/src/services/commercial/comboDesign.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
  plugins: [stubPdf],
  alias: { '@renderer': path.resolve('src/renderer/src'), '@shared': path.resolve('src/shared') }
})
const m = await import(pathToFileURL(outfile).href)

const parsed = (name, amount, premium) => ({ coverageName: name, amount, term: '20년/100세', premium, pageNum: 1, columnAmbiguous: false, box: { top: 0, bottom: 10, left: 0, right: 100 } })

test('같은 특약은 더 싼 회사 것만 남기고, 한 회사에만 있는 특약·주계약은 그대로', () => {
  const a = m.comboRowsOf(0, '현대해상', [
    parsed('기본계약(상해사망)', '1,000만원', '700'),
    parsed('암진단비(유사암제외)', '3,000만원', '12,300'),
    parsed('뇌혈관질환진단비', '1,000만원', '4,100'),
    parsed('골절진단비(치아파절제외)', '10만원', '900')
  ])
  const b = m.comboRowsOf(1, '삼성화재', [
    parsed('기본계약(상해사망)', '1,000만원', '650'),
    parsed('암 진단비(유사암 제외)', '3,000만원', '9,800'),
    parsed('뇌혈관질환 진단비', '1,000만원', '5,200')
  ])
  const rows = [...a, ...b]
  const { removed } = m.decideCombo(rows)
  assert.ok(removed.has('0-1'), '현대 암진단 (더 비쌈) 빼기')
  assert.ok(!removed.has('1-1'))
  assert.ok(removed.has('1-2'), '삼성 뇌혈관 (더 비쌈) 빼기')
  assert.ok(!removed.has('0-2'))
  assert.ok(!removed.has('0-0') && !removed.has('1-0'), '주계약은 빼지 않음')
  assert.ok(!removed.has('0-3'), '한 회사에만 있는 특약은 그대로')
  const t = m.docTotals(rows, removed, 2)
  assert.equal(t[0].removed, 12300)
  assert.equal(t[1].removed, 5200)
  assert.equal(t[0].removedCount + t[1].removedCount, 2)
})

test('가입금액이 다르면 1천만원당 보험료로 비교', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('암진단비(유사암제외)', '3,000만원', '12,000')]),
    ...m.comboRowsOf(1, 'B', [parsed('암진단비(유사암제외)', '2,000만원', '9,000')])
  ]
  // A: 4,000원/천만원, B: 4,500원/천만원 → A가 더 쌈
  const { removed } = m.decideCombo(rows)
  assert.ok(removed.has('1-0'))
  assert.ok(!removed.has('0-0'))
})

test('보험료를 못 읽은 행은 자동으로 빼지 않는다', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('암진단비(유사암제외)', '3,000만원', '확인 필요')]),
    ...m.comboRowsOf(1, 'B', [parsed('암진단비(유사암제외)', '3,000만원', '9,000')])
  ]
  assert.ok(!m.decideCombo(rows).removed.has('0-0'))
})

test('같은 회사 이름이 겹치면 번호를 붙인다', () => {
  assert.deepEqual(m.uniqueCompanies(['현대해상', '현대해상', '']), ['현대해상', '현대해상 (2)', '회사 미확인'])
})

test('비교표: 두 회사 이상 가진 담보가 먼저', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('골절진단비', '10만원', '900'), parsed('암진단비(유사암제외)', '3,000만원', '12,000')]),
    ...m.comboRowsOf(1, 'B', [parsed('암진단비(유사암제외)', '3,000만원', '9,000')])
  ]
  const { mix } = m.decideCombo(rows)
  const lines = m.comboLines(rows, mix, 2)
  assert.equal(lines[0].compared, true)
  assert.equal(lines[0].byDoc[1].length, 1)
  assert.equal(lines.at(-1).compared, false)
})

test('같은 특약끼리만 짝: 뇌혈관은 뇌혈관끼리 (2026-12-19 대표 지시)', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [
      parsed('뇌혈관질환진단비', '1,000만원', '4,100'),
      parsed('허혈성심장질환진단비', '1,000만원', '3,900'),
      parsed('질병수술비', '30만원', '2,450'),
      parsed('암진단비(유사암제외)', '3,000만원', '12,000')
    ]),
    ...m.comboRowsOf(1, 'B', [
      parsed('뇌졸중진단비', '1,000만원', '2,000'),
      parsed('급성심근경색증진단비', '1,000만원', '1,000'),
      parsed('질병1~5종수술비', '30만원', '1,500'),
      parsed('고액암진단비', '3,000만원', '5,000')
    ])
  ]
  const { removed } = m.decideCombo(rows)
  assert.equal(removed.size, 0, '이름이 다른 특약끼리는 비교하지 않는다')
  assert.ok(m.comboLines(rows, m.decideCombo(rows).mix, 2).every((l) => !l.compared))
})

test('꾸밈말만 다른 같은 특약은 짝이 된다', () => {
  assert.equal(m.strictKey('(무)뇌혈관질환 진단비Ⅱ'), m.strictKey('뇌혈관질환진단비'))
  assert.equal(m.strictKey('3. 뇌혈관질환진단특약'), m.strictKey('뇌혈관질환진단비'))
  assert.equal(m.strictKey('암 진단비(유사암 제외)'), m.strictKey('암진단비(유사암제외)'))
  assert.notEqual(m.strictKey('암진단비'), m.strictKey('암진단비(유사암제외)'))
  assert.notEqual(m.strictKey('뇌혈관질환진단비(갱신형)'), m.strictKey('뇌혈관질환진단비'))
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('(무)뇌혈관질환 진단비Ⅱ', '1,000만원', '4,100')]),
    ...m.comboRowsOf(1, 'B', [parsed('뇌혈관질환진단비', '1,000만원', '5,200')])
  ]
  assert.ok(m.decideCombo(rows).removed.has('1-0'))
})
