/**
 * 보장분석표(이전·이후 격자) — 담보 한 줄 묶기, 이후 합계, 변화 표시, 입력 해석, 엑셀 모양.
 * 실행: node --test test/coverageGrid.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

const out = await build({
  entryPoints: [resolve('src/renderer/src/services/commercial/coverageGrid.ts')],
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'node',
  external: ['exceljs'],
  alias: { '@renderer': resolve('src/renderer/src'), '@shared': resolve('src/shared') },
  logLevel: 'silent'
})
// exceljs 를 프로젝트 node_modules 에서 찾도록 프로젝트 안(무시되는 폴더)에 묶음을 쓴다
const dir = resolve('node_modules/.cache/sj-test')
await mkdir(dir, { recursive: true })
const file = join(dir, `coverageGrid-${process.pid}.mjs`)
await writeFile(file, out.outputFiles[0].text, 'utf8')
const g = await import(file)
await rm(file, { force: true })

const cell = (label, amountManwon, insurer = 'X', amountText = '') => ({ label, amountText, amountManwon, insurer })
const cmp = {
  hasBefore: true,
  beforePremium: 128400,
  beforeInsurers: ['삼성생명', '현대해상'],
  plans: [
    { id: 'p1', label: 'DB손해보험', insurer: 'DB손해보험', product: '무배당 참좋은 건강', premium: 71200 },
    { id: 'p2', label: '한화생명', insurer: '한화생명', product: '정기보험', premium: 25000 }
  ],
  rows: [
    { category: '사망', before: [cell('일반사망', 5000)], plans: [[], [cell('일반사망', 5000)]] },
    { category: '암진단', before: [cell('일반암 진단비', 1000), cell('일반암진단비', 2000)], plans: [[cell('일반암진단비(유사암제외)', 5000)], []] },
    { category: '뇌혈관진단', before: [cell('뇌출혈진단비', 2000)], plans: [[], []] },
    { category: '실손의료비', before: [cell('실손의료비', null, 'X', '가입')], plans: [[], []] },
    { category: '사망', before: [], plans: [[cell('질병사망', 2000)], []] }
  ]
}

test('같은 담보는 띄어쓰기·괄호를 무시하고 한 줄로 묶고, 기존은 합산', () => {
  const grid = g.buildGrid(cmp)
  const cancer = grid.rows.filter((r) => r.category === '암진단')
  assert.equal(cancer.length, 1)
  assert.equal(cancer[0].before, 3000)
  assert.deepEqual(cancer[0].plans, [5000, null])
  assert.equal(grid.plans[0].kind, '손해')
  assert.equal(grid.plans[1].kind, '생명')
  assert.equal(grid.plans[0].product, '참좋은 건강')
})

test('변화: 늘어남(배/%) · 신규 · 빠짐 · 실손 유지 · 그대로', () => {
  const grid = g.buildGrid(cmp)
  const by = (label) => grid.rows.find((r) => r.label.startsWith(label))
  assert.deepEqual(g.changeOf(by('일반암')), { kind: 'up', text: '2,000', tag: '+67%' })
  assert.equal(g.changeOf(by('질병사망')).kind, 'new')
  assert.equal(g.changeOf(by('뇌출혈')).kind, 'gone')
  assert.equal(g.changeOf(by('실손')).kind, 'keep')
  assert.equal(g.changeOf(by('일반사망')).kind, 'same')
})

test('증권 칸을 고치면 이후 합계·변화가 바뀌고, 직접 넣은 증권·줄도 반영', () => {
  const grid = g.buildGrid(cmp)
  const cancerKey = grid.rows.find((r) => r.category === '암진단').key
  const e = { ...g.EMPTY_EDITS, cells: { [`${cancerKey}|p1`]: 1500 }, premiums: { p2: 30000 }, extraPlans: [{ id: 'x1', label: '메리츠', kind: '손해' }], addedRows: [{ key: 'm1', category: '암진단', label: '표적항암' }] }
  const out2 = g.applyEdits(grid, { ...e, cells: { ...e.cells, [`${cancerKey}|x1`]: 2000, ['m1|x1']: 1000 } })
  const cancer = out2.rows.find((r) => r.key === cancerKey)
  assert.equal(g.afterValue(cancer), 3500)
  assert.equal(g.changeOf(cancer).text, '500')
  assert.equal(out2.plans.length, 3)
  assert.equal(g.gridPremiumAfter(out2), 71200 + 30000)
  // 직접 넣은 줄은 같은 분야(암진단) 바로 뒤에
  const idx = out2.rows.findIndex((r) => r.key === 'm1')
  assert.equal(out2.rows[idx - 1].key, cancerKey)
  assert.equal(g.changeOf(out2.rows[idx]).kind, 'new')
})

test('입력 해석: 1억 · 1억2천 · 5,000 · 3천만 · 가입 · 빈칸', () => {
  assert.equal(g.parseGridInput('1억'), 10000)
  assert.equal(g.parseGridInput('1억 2천'), 12000)
  assert.equal(g.parseGridInput('5,000'), 5000)
  assert.equal(g.parseGridInput('3천만'), 3000)
  assert.equal(g.parseGridInput('가입'), '가입')
  assert.equal(g.parseGridInput(''), null)
  assert.equal(g.fmtGrid(12000), '1억2,000')
  assert.equal(g.fmtGrid(10000), '1억')
})

test('엑셀: 화면과 같은 칸 순서·없음 표시·증권 수만큼 칸', async () => {
  const grid = g.buildGrid(cmp)
  const wb = await g.buildGridWorkbook(grid, { customerName: '홍길동', date: '2026-12-13' })
  const ws = wb.getWorksheet('보장분석표')
  assert.equal(ws.getCell(1, 1).value, '보 장 분 석 표')
  assert.deepEqual([3, 4, 5].map((c) => ws.getCell(3, c).value), ['기존 보험\n합계', '이후 보험\n합계', '변화'])
  assert.equal(ws.getCell(3, 6).value, '내가 넣은 증권 (2건)')
  assert.match(String(ws.getCell(4, 7).value), /한화생명\n생명 정기보험/)
  const rows = []
  ws.eachRow((r, n) => n >= 5 && rows.push(r.values.slice(1)))
  const sick = rows.find((v) => v[1] === '질병사망')
  assert.equal(sick[2], '없음')
  assert.match(String(sick[4]), /신규/)
  assert.equal(ws.getColumn(3).width, ws.getColumn(4).width)
  const last = rows[rows.length - 1]
  assert.equal(last[0], '월 보험료')
})

test('이전·이후 특약 이름이 달라도 표준 이름으로 한 줄 (일반암 = [갱신형]암진단비…)', () => {
  const c2 = {
    ...cmp,
    rows: [
      { category: '암진단', before: [cell('일반암', 4500)], plans: [[cell('[갱신형]암진단비(유사암제외)(통합간편가입형)(갱신형_20년)', 5000)], []] },
      { category: '수술비', before: [], plans: [[cell('질병1~5종수술비Ⅱ(매회지급)(간편가입)(갱신형)_5종', 1000), cell('질병1~5종수술비Ⅱ(매회지급)(간편가입)(갱신형)_1종', 20), cell('(1-30 )( )', 20)], []] }
    ]
  }
  const grid = g.buildGrid(c2)
  const cancer = grid.rows.filter((r) => r.category === '암진단')
  assert.equal(cancer.length, 1)
  assert.equal(cancer[0].label, '일반암 진단')
  assert.equal(cancer[0].before, 4500)
  assert.deepEqual(cancer[0].plans, [5000, null])
  assert.deepEqual(grid.rows.filter((r) => r.category === '수술비').map((r) => r.label), ['질병수술 1종', '질병수술 5종'])
})

test('입원 일당: 한 증권의 기간별 금액은 더하지 않고, 실손 의료비는 입원 일당에 섞이지 않음', () => {
  const c3 = {
    ...cmp,
    rows: [
      { category: '입원비', before: [cell('질병입원일당(1-3일)', 2, '삼성'), cell('질병입원일당(4-180일)', 3, '삼성'), cell('질병입원일당', 1, '현대'), cell('질병입원의료비(실손)', 5000, '현대')], plans: [[], []] }
    ]
  }
  const grid = g.buildGrid(c3)
  const daily = grid.rows.find((r) => r.label === '질병입원 일당')
  assert.equal(daily.before, 4)
  const sil = grid.rows.find((r) => r.category === '실손의료비')
  assert.equal(sil.before, '가입')
})
