/**
 * 엑셀 '텍스트로 저장된 숫자'(초록 세모) 제거 — 순수 숫자 문자열은 진짜 number 로.
 * 실행: node --test test/excelCellValue.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const ExcelJS = require('exceljs')

const out = await build({
  stdin: {
    contents: [
      "export { toExcelCellValue } from './src/renderer/src/services/commercial/excelCell'",
      "export { fillTemplate } from './src/renderer/src/services/commercial/templateFill'",
      "export * from './src/renderer/src/services/commercial/coverageGrid'"
    ].join('\n'),
    resolveDir: resolve('.'),
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'node',
  external: ['exceljs'],
  alias: { '@renderer': resolve('src/renderer/src'), '@shared': resolve('src/shared') },
  logLevel: 'silent'
})
const dir = resolve('node_modules/.cache/sj-test')
await mkdir(dir, { recursive: true })
const file = join(dir, `excelCell-${process.pid}.mjs`)
await writeFile(file, out.outputFiles[0].text, 'utf8')
const m = await import(file)
await rm(file, { force: true })

test('toExcelCellValue: 순수 숫자 글자만 number 로, 혼합 문자열·선행 0 코드는 글자 그대로', () => {
  // 숫자로
  assert.equal(m.toExcelCellValue('30'), 30)
  assert.equal(m.toExcelCellValue('100'), 100)
  assert.equal(m.toExcelCellValue('5'), 5)
  assert.equal(m.toExcelCellValue('5,000'), 5000)
  assert.equal(m.toExcelCellValue(' 1,234,567 '), 1234567)
  assert.equal(m.toExcelCellValue('-1,200'), -1200)
  assert.equal(m.toExcelCellValue('0.5'), 0.5)
  assert.equal(m.toExcelCellValue('0'), 0)
  assert.equal(m.toExcelCellValue(30), 30)
  assert.equal(m.toExcelCellValue(-7), -7)

  // 글자로 남김 — 글자가 섞인 금액·날짜·세대·코드
  for (const s of ['뇌200 심200', '3억', '3세대 2019.03.28 가', '2019.03.28', '2019-03-28', '3세대 · 2019.03.02 가입', '01012345678', '001234', '0123', '가입', '—', '-', '50,000원', '1억 2천만원', '']) {
    assert.equal(m.toExcelCellValue(s), s, s)
  }
  assert.equal(m.toExcelCellValue(null), null)
  assert.equal(m.toExcelCellValue(undefined), null)
})

test('templateFill: 보장분석표 양식에 채운 순수 숫자는 number 셀, 혼합 문자열은 글자 유지', async () => {
  // 실제 고객용 양식과 같은 모양 — '한눈에 보기' + '보장분석표'(회사명 칸 + 담보 줄)
  const twb = new ExcelJS.Workbook()
  twb.addWorksheet('한눈에 보기').getCell('A1').value = '한눈에 보기'
  const tpl = twb.addWorksheet('보장분석표')
  tpl.getCell('B2').value = '회사명'
  tpl.getCell('C2').value = 'DB손해보험'
  tpl.getCell('B3').value = '일반암'
  tpl.getCell('B4').value = '실비'
  tpl.getCell('B5').value = '보험료'
  const templateBuf = await twb.xlsx.writeBuffer()

  const res = await m.fillTemplate({
    template: templateBuf,
    sheetName: '보장분석표',
    summary: [],
    paybackNotes: [],
    summaryLines: [],
    matrix: [
      {
        company: 'DB손해보험',
        premium: 71200,
        cells: {
          일반암: { 상해: '5,000', 질병: '30' },
          실비: { 상해: '가입', 질병: '3억' }
        }
      }
    ]
  })

  const buf = await res.blob.arrayBuffer()
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf)
  const ws = wb.getWorksheet('보장분석표')
  // 상해=왼쪽(C), 질병=오른쪽(D)
  assert.equal(typeof ws.getCell('C3').value, 'number')
  assert.equal(ws.getCell('C3').value, 5000)
  assert.equal(typeof ws.getCell('D3').value, 'number')
  assert.equal(ws.getCell('D3').value, 30)
  // '가입'·'3억' 은 글자 그대로
  assert.equal(ws.getCell('C4').value, '가입')
  assert.equal(ws.getCell('D4').value, '3억')
  assert.equal(ws.getCell('C5').value, 71200)
  // 회사명은 글자
  assert.equal(ws.getCell('C2').value, 'DB손해보험')

  // 파일 안에서도 숫자 타입(t='n')으로 적혔는지 확인
  const XLSX = require('xlsx')
  const read = XLSX.read(Buffer.from(buf), { type: 'buffer' })
  const s = read.Sheets['보장분석표']
  assert.equal(s.C3.t, 'n')
  assert.equal(s.C3.v, 5000)
  assert.equal(s.D3.t, 'n')
  assert.equal(s.D4.t, 's')
})

test('보장분석표 엑셀(coverageGrid): "30"·"5,000" 같은 담보 금액이 number 셀로 — 초록 세모 없음', async () => {
  const cell = (label, amountManwon, insurer, extra = {}) => ({ label, amountText: '', amountManwon, insurer, ...extra })
  const c = {
    hasBefore: true,
    beforePremium: 150000,
    beforeInsurers: ['삼성생명', '현대해상'],
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    plans: [{ id: 'p1', label: 'DB손해보험', insurer: 'DB손해보험', product: '무배당 참좋은', premium: 71200 }],
    rows: [
      {
        category: '암진단',
        before: [cell('일반암진단비', 3000, '삼성생명', { docId: 'b1' }), cell('일반암진단비', 2000, '현대해상', { docId: 'b2' })],
        plans: [[cell('일반암진단비', 5000, 'DB손해보험')]]
      },
      {
        category: '실손의료비',
        before: [cell('실손의료비', 5000, '삼성생명', { docId: 'b1', contractDate: '2019-03-02' })],
        plans: [[cell('실손의료비', 5000, 'DB손해보험')]]
      }
    ]
  }
  const g = m.buildGrid(c)
  const wb = await m.buildGridWorkbook(g, { customerName: '홍길동', date: '2026-01-01' })
  const ws = wb.getWorksheet('보장분석표')

  let row = 0
  ws.eachRow((r, n) => {
    if (r.getCell(8).value === '일반암') row = n
  })
  assert.ok(row > 0)
  // 기존 보험 1(3000) · 2(2000) · 기존 합계(5000) · 이후 합계(5000) · 이후 보험 1(5000) — 모두 number
  for (const [col, expected] of [[1, 3000], [3, 2000], [5, 5000], [9, 5000], [11, 5000]]) {
    const v = ws.getCell(row, col).value
    assert.equal(typeof v, 'number', `${col}열은 숫자여야 한다 (지금 ${typeof v}: ${v})`)
    assert.equal(v, expected)
  }

  let prem = 0
  ws.eachRow((r, n) => {
    if (r.getCell(8).value === '보험료 합계') prem = n
  })
  assert.ok(prem > 0)
  for (const [col, expected] of [[1, 100000], [3, 50000], [5, 150000], [9, 71200], [11, 71200]]) {
    const v = ws.getCell(prem, col).value
    assert.equal(typeof v, 'number', `${col}열 보험료는 숫자`)
    assert.equal(v, expected)
  }

  // 실비는 '3세대 · 2019.03.02 가입' 글자 그대로 (숫자로 바뀌면 안 된다)
  let sil = 0
  ws.eachRow((r, n) => {
    if (r.getCell(8).value === '실비') sil = n
  })
  assert.ok(sil > 0)
  const silTexts = []
  for (let col = 1; col <= 14; col++) silTexts.push(ws.getCell(sil, col).value)
  assert.ok(silTexts.some((v) => typeof v === 'string' && v.includes('2019.03.02')), JSON.stringify(silTexts))

  // 파일 안에서도 숫자가 글자(t="s")로 적히지 않았는지 — 초록 세모는 텍스트 숫자에서만 뜬다
  const buf = await wb.xlsx.writeBuffer()
  const XLSX = require('xlsx')
  const read = XLSX.read(Buffer.from(buf), { type: 'buffer' })
  const sh = read.Sheets['보장분석표']
  let textNumbers = 0
  for (const [addr, cl] of Object.entries(sh)) {
    if (addr.startsWith('!')) continue
    if (cl && cl.t === 's' && typeof cl.v === 'string' && /^-?(?:0|[1-9]\d*)(?:,\d{3})*(?:\.\d+)?$/.test(cl.v.trim())) textNumbers++
  }
  assert.equal(textNumbers, 0, '숫자 글자가 텍스트 셀로 남아 있으면 초록 세모가 뜬다')
})
