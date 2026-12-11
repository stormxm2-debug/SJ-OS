/**
 * 엑셀 가입제안서 읽기 — 셀을 PDF 같은 글자 위치로 바꿔 기존 담보표 해석기로 읽는다.
 * 실행: node --test test/proposalXlsx.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

const stubPdfLoader = {
  name: 'stub-pdf-loader',
  setup(b) {
    b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'stub-pdffill', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const loadPdfjs = async () => { throw new Error("unused") }', loader: 'js' }))
  }
}

const out = await build({
  stdin: {
    contents: "export * from './src/renderer/src/services/commercial/proposalXlsx'; export { parseCoverageTable } from './src/renderer/src/services/commercial/proposalParser'; export * as XLSX from 'xlsx'",
    resolveDir: resolve('.'),
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'node',
  alias: { '@renderer': resolve('src/renderer/src'), '@shared': resolve('src/shared') },
  plugins: [stubPdfLoader],
  // xlsx 가 node 내장 모듈을 require 하므로 ESM 묶음에 require 를 만들어 준다
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-xlsx-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, out.outputFiles[0].text, 'utf8')
const m = await import(file)

const book = (rows) => {
  const wb = m.XLSX.utils.book_new()
  m.XLSX.utils.book_append_sheet(wb, m.XLSX.utils.aoa_to_sheet(rows), '가입설계')
  return wb
}

test('엑셀 제안서의 담보표를 PDF와 같은 방식으로 읽는다', () => {
  const wb = book([
    ['무배당 OO건강보험 가입설계서'],
    [],
    ['담보명', '가입금액', '납입기간', '보험기간', '보험료(원)'],
    ['질병입원일당(1-180일)', '3만원', '20년', '100세', 4520],
    ['상해입원일당(1-180일)', '3만원', '20년', '100세', 1210],
    ['간병인사용일당(요양병원 제외)', '10만원', '20년', '100세', 8730]
  ])
  const pages = m.workbookToPages(wb)
  assert.equal(pages.length, 1)
  const { rows } = m.parseCoverageTable(pages)
  const names = rows.map((r) => r.coverageName)
  assert.ok(names.some((n) => n.includes('질병입원일당')), names.join(','))
  assert.ok(names.some((n) => n.includes('간병인사용일당')), names.join(','))
  const sick = rows.find((r) => r.coverageName.includes('질병입원일당'))
  assert.equal(sick.amount.replace(/\s/g, ''), '3만원')
  assert.equal(sick.premium.replace(/[^\d]/g, ''), '4520')
})

test('빈 시트는 쪽으로 만들지 않는다', () => {
  const wb = m.XLSX.utils.book_new()
  m.XLSX.utils.book_append_sheet(wb, m.XLSX.utils.aoa_to_sheet([]), '빈시트')
  assert.equal(m.workbookToPages(wb).length, 0)
})
