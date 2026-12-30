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

const byLabel = (grid, label) => grid.rows.find((r) => r.label === label)

test('대표 양식 줄 순서로 — 값이 없어도 기본 줄은 보이고, 같은 담보는 합산', () => {
  const grid = g.buildGrid(cmp)
  const labels = grid.rows.filter((r) => !r.extra && !r.pairId).map((r) => r.label)
  for (const l of ['일반/재해', '상해3%후유장해', '질병3%후유장해', '일반암', '유사암', '항암방사선치료', '항암약물치료', '표적항암치료', '뇌혈관 진단', '뇌졸중 진단', '뇌출혈진단비', '허혈성 진단', '급성심근경색', '상해 입원비', '질병 입원비', '질병 수술비', '상해 수술비', '뇌+심질병수술비', '암 수술비', '암 입원비', '골절 수술비', '깁스 치료비', '골절 진단비', '화상 진단비', '실비', '일상배상책임', '자동차사고부상(14급)', '비용담보', 'N대수술', '치아보장']) assert.ok(labels.includes(l), l)
  assert.ok(grid.rows.some((r) => r.key === 'carer:질병') && grid.rows.some((r) => r.key === 'carer:상해'), '간병인 사용일당 질병|상해')
  assert.ok(labels.indexOf('일반/재해') < labels.indexOf('일반암'))
  assert.ok(labels.indexOf('뇌혈관 진단') < labels.indexOf('뇌졸중 진단'))
  const cancer = byLabel(grid, '일반암')
  assert.equal(cancer.before, 3000)
  assert.deepEqual(cancer.plans, [5000, null])
  // 일반/재해 = 일반사망 + 상해사망, 질병사망은 값이 있을 때만 따로
  assert.equal(byLabel(grid, '일반/재해').before, 5000)
  assert.deepEqual(byLabel(grid, '질병사망').plans, [2000, null])
  assert.equal(grid.plans[0].kind, '손해')
  assert.equal(grid.plans[1].kind, '생명')
  assert.equal(grid.plans[0].product, '참좋은 건강')
})

test('수술비 1~5종은 질병|상해 두 칸 줄, 1종이 위', () => {
  const c = { ...cmp, rows: [{ category: '수술비', before: [cell('상해1~5종수술비_3종', 200)], plans: [[cell('질병1~5종수술비Ⅱ(갱신형)_1종', 20), cell('질병1~5종수술비Ⅱ(갱신형)_5종', 1000), cell('상해1~5종수술비(갱신형)_1종', 20)], []] }] }
  const grid = g.buildGrid(c)
  const pairs = grid.rows.filter((r) => r.pairId && r.pairId.startsWith('surg'))
  assert.equal(pairs.length, 10)
  assert.equal(pairs[0].label, '1종 수술비')
  assert.equal(pairs[0].side, 0)
  assert.deepEqual(pairs[0].plans, [20, null])
  assert.deepEqual(pairs[1].plans, [20, null])
  const t3inj = grid.rows.find((r) => r.key === 'surg3:상해')
  assert.equal(t3inj.before, 200)
  assert.deepEqual(grid.rows.find((r) => r.key === 'surg5:질병').plans, [1000, null])
})

test('변화 계산: 늘어남(배/%) · 신규 · 빠짐 · 실손 유지 · 그대로', () => {
  const grid = g.buildGrid(cmp)
  assert.deepEqual(g.changeOf(byLabel(grid, '일반암')), { kind: 'up', text: '2,000', tag: '+67%' })
  assert.equal(g.changeOf(byLabel(grid, '질병사망')).kind, 'new')
  assert.equal(g.changeOf(byLabel(grid, '뇌출혈진단비')).kind, 'gone')
  assert.equal(g.changeOf(byLabel(grid, '일반/재해')).kind, 'same')
})

test('증권 칸을 고치면 이후 합계가 바뀌고, 직접 넣은 증권·줄도 반영', () => {
  const grid = g.buildGrid(cmp)
  const e = { ...g.EMPTY_EDITS, cells: { 'cancer|p1': 1500, 'cancer|x1': 2000, 'm1|x1': 1000 }, premiums: { p2: 30000 }, extraPlans: [{ id: 'x1', label: '메리츠', kind: '손해' }], addedRows: [{ key: 'm1', category: '기타', group: '암 진단비', label: '표적항암' }] }
  const out2 = g.applyEdits(grid, e)
  const cancer = out2.rows.find((r) => r.key === 'cancer')
  assert.equal(g.afterValue(cancer), 3500)
  assert.equal(out2.plans.length, 3)
  assert.equal(g.gridPremiumAfter(out2), 71200 + 30000)
  const idx = out2.rows.findIndex((r) => r.key === 'm1')
  assert.equal(g.rowGroup(out2.rows[idx - 1]), '암 진단비')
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

test('엑셀: 대표 양식 칸 순서(기존 합계·보장범위·담보내용·이후 합계·증권별 2칸) — 기존 보험이 없으면 합계가 왼쪽 맨 앞', async () => {
  const grid = g.buildGrid(cmp)
  const wb = await g.buildGridWorkbook(grid, { customerName: '홍길동', date: '2026-12-13' })
  const ws = wb.getWorksheet('보장분석표')
  assert.equal(ws.getCell(1, 1).value, '보 장 분 석 표')
  assert.deepEqual([1, 3, 4, 5].map((c) => ws.getCell(3, c).value), ['기존 합계', '보장범위', '담보내용', '이후 합계'])
  assert.equal(ws.getCell(3, 7).value, 'DB손해보험')
  assert.equal(ws.getCell(3, 9).value, '한화생명')
  assert.equal(ws.getCell(4, 9).value, '생명 정기보험')
  const rows = []
  ws.eachRow((r, n) => n >= 5 && rows.push(r.values.slice(1)))
  const sick = rows.find((v) => v[3] === '질병3%후유장해')
  assert.equal(sick[0], '없음')
  assert.ok(rows.some((v) => v[3] === '질병 / 상해'))
  assert.equal(ws.getColumn(1).width, ws.getColumn(5).width)
  const last = rows[rows.length - 1]
  assert.equal(last[3], '보험료 합계')
})

test('엑셀 — 모든 셀 글자 가운데 정렬 (보장분석표·한눈에 보기 모두, 가로·세로 가운데)', async () => {
  const grid = g.buildGrid(cmp)
  const wb = await g.buildGridWorkbook(grid, { customerName: '홍길동', date: '2026-12-13' })
  for (const ws of wb.worksheets) {
    let checked = 0
    ws.eachRow((row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        // 합친 칸의 자식 칸은 값이 왼쪽 위 칸에만 있으므로 건너뜀
        if (cell.isMerged && cell.master !== cell) return
        assert.equal(cell.alignment?.horizontal, 'center', `${ws.name} ${cell.address} 가로 정렬`)
        assert.equal(cell.alignment?.vertical, 'middle', `${ws.name} ${cell.address} 세로 정렬`)
        checked++
      })
    })
    assert.ok(checked > 10, `${ws.name} 칸을 확인했다`)
  }
})

test('엑셀 — A4 한 장 인쇄: 두 시트 모두 A4·1쪽에 1장, 좁은 여백·가운데 정렬, XML 에 pageSetUpPr fitToPage', async () => {
  const grid = g.buildGrid(cmp)
  const wb = await g.buildGridWorkbook(grid, { customerName: '홍길동', date: '2026-12-13' })
  for (const ws of wb.worksheets) {
    assert.equal(ws.pageSetup.paperSize, 9, ws.name) // A4
    assert.equal(ws.pageSetup.fitToWidth, 1, ws.name)
    assert.equal(ws.pageSetup.fitToHeight, 1, ws.name)
    assert.equal(ws.pageSetup.fitToPage, true, ws.name)
    assert.ok(['portrait', 'landscape'].includes(ws.pageSetup.orientation), ws.name)
    assert.equal(ws.pageSetup.horizontalCentered, true, ws.name)
    assert.ok(ws.pageSetup.margins.left <= 0.3 && ws.pageSetup.margins.top <= 0.3, ws.name)
  }
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await wb.xlsx.writeBuffer())
  for (const f of ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) {
    const xml = await zip.file(f).async('string')
    assert.ok(xml.includes('<pageSetUpPr fitToPage="1"/>'), f)
    assert.ok(/<pageSetup[^>]*paperSize="9"[^>]*fitToWidth="1"[^>]*fitToHeight="1"/.test(xml), f)
    assert.ok(!/<pageSetup[^>]*\bscale="/.test(xml), 'fitToPage 와 scale 을 같이 쓰지 않는다')
  }
})

test('엑셀 — 열 너비는 실제 글자보다 살짝 넓게(+2): 과도한 고정 너비를 쓰지 않는다', async () => {
  const grid = g.buildGrid(cmp)
  const wb = await g.buildGridWorkbook(grid, { customerName: '홍길동', date: '2026-12-13' })
  assert.equal(g.cellTextWidth('가나ab'), 6)
  const ws = wb.getWorksheet('보장분석표')
  const labels = grid.rows.filter((r) => !r.extra).map((r) => g.cellTextWidth(r.label))
  const labelMax = Math.max(...labels)
  assert.ok(ws.getColumn(4).width >= labelMax + 2, '담보내용은 가장 긴 이름보다 넓다')
  assert.ok(ws.getColumn(4).width <= labelMax + 3, '담보내용이 과하게 넓지 않다')
  const groupMax = Math.max(...grid.rows.filter((r) => !r.extra).map((r) => g.cellTextWidth(g.rowGroup(r))))
  assert.ok(ws.getColumn(3).width >= groupMax + 2 && ws.getColumn(3).width <= groupMax + 3)
  const simple = wb.getWorksheet('한눈에 보기')
  // 예전 고정 너비(16·26·26·28·24)보다 실제 글자에 맞춰 좁아진다
  assert.ok(simple.getColumn(2).width < 26)
  assert.ok(simple.getColumn(3).width < 26)
  assert.ok(simple.getColumn(4).width < 28)
})

test('이전·이후 특약 이름이 달라도 한 줄 (일반암 = [갱신형]암진단비…)', () => {
  const c2 = { ...cmp, rows: [{ category: '암진단', before: [cell('일반암', 4500)], plans: [[cell('[갱신형]암진단비(유사암제외)(통합간편가입형)(갱신형_20년)', 5000)], []] }] }
  const r = byLabel(g.buildGrid(c2), '일반암')
  assert.equal(r.before, 4500)
  assert.deepEqual(r.plans, [5000, null])
})

test('입원 일당: 한 증권의 기간별 금액은 더하지 않고, 실손 의료비는 실비로', () => {
  const c3 = { ...cmp, rows: [{ category: '입원비', before: [cell('질병입원일당(1-3일)', 2, '삼성'), cell('질병입원일당(4-180일)', 3, '삼성'), cell('질병입원일당', 1, '현대'), cell('질병입원의료비(실손 4세대)', 5000, '현대')], plans: [[], []] }] }
  const grid = g.buildGrid(c3)
  assert.equal(byLabel(grid, '질병 입원비').before, 4)
  assert.equal(byLabel(grid, '실비').before, '4세대')
})

test('운전자: 자동차사고부상은 14급 기준 · 비용담보, 양식에 없는 담보는 기타로', () => {
  const c4 = { ...cmp, rows: [{ category: '운전자', before: [cell('자동차사고부상치료비(1-14급)', 3000, 'X', '14급 30만원(1급 3,000만원)'), cell('교통사고처리지원금', 20000)], plans: [[cell('자동차사고부상치료비(14급)', 20)], [cell('스쿨존사고위로금', 100)]] }] }
  const grid = g.buildGrid(c4)
  assert.equal(byLabel(grid, '자동차사고부상(14급)').before, 30)
  assert.deepEqual(byLabel(grid, '자동차사고부상(14급)').plans, [20, null])
  assert.equal(byLabel(grid, '비용담보').before, '가입')
  assert.ok(grid.rows.some((r) => r.extra))
})

test('한눈에 보기: 빈 줄은 빼고 쉬운 이름·금액·변화, 엑셀 첫 시트도 같은 표', async () => {
  const grid = g.buildGrid(cmp)
  const rows = g.buildSimpleRows(grid)
  assert.ok(rows.every((r) => r.before || r.after))
  const cancer = rows.find((r) => r.label === '일반암 진단')
  assert.equal(cancer.change.kind, 'up')
  assert.equal(g.fmtWonWords(21000), '2억 1,000만원')
  assert.equal(g.fmtWonWords(5000), '5,000만원')
  assert.equal(g.fmtWonWords(10000), '1억원')
  assert.equal(g.CHANGE_LABEL.new.text, '✨ 신규')
  const wb = await g.buildGridWorkbook(grid, { customerName: '홍길동' })
  assert.equal(wb.worksheets[0].name, '한눈에 보기')
  assert.equal(wb.worksheets[1].name, '보장분석표')
  const ws = wb.getWorksheet('한눈에 보기')
  assert.deepEqual([1, 2, 3, 4, 5].map((c) => ws.getCell(4, c).value), ['보장', '담보', '현재', '변경 후', '변화'])
})

test('실비: 지금 가입 · 바꾼 뒤 없으면 기존 유지', () => {
  const c = { ...cmp, rows: [{ category: '실손의료비', before: [cell('실손의료비(4세대)', null, 'X', '가입')], plans: [[], []] }] }
  const grid = g.buildGrid(c)
  const sil = grid.rows.find((r) => r.label === '실비')
  assert.equal(g.changeOf(sil).kind, 'keep')
  assert.equal(g.buildSimpleRows(grid).find((r) => r.label === '실비').change.kind, 'keep')
})

test('한눈에 보기: 수술비 1~5종은 한 줄에 질병 | 상해', () => {
  const c = { ...cmp, rows: [{ category: '수술비', before: [cell('상해1~5종수술비_1종', 10)], plans: [[cell('질병1~5종수술비_1종', 20), cell('상해1~5종수술비_1종', 20)], []] }] }
  const rows = g.buildSimpleRows(g.buildGrid(c))
  const s1 = rows.filter((r) => r.label === '1종 수술비')
  assert.equal(s1.length, 1)
  assert.deepEqual(s1[0].pair.before, [null, 10])
  assert.deepEqual(s1[0].pair.after, [20, 20])
  assert.deepEqual(s1[0].pair.change.map((x) => x.kind), ['new', 'up'])
  assert.ok(!rows.some((r) => r.label === '2종 수술비'))
})

test('실비: 세대(문서 표기 우선, 없으면 계약일) · 가입년도 · 입원/통원 보장금액', () => {
  assert.equal(g.silsonGeneration('', '2008-05-01'), 1)
  assert.equal(g.silsonGeneration('', '2015-01'), 2)
  assert.equal(g.silsonGeneration('', '2019-03-15'), 3)
  assert.equal(g.silsonGeneration('', '2022-02-01'), 4)
  assert.equal(g.silsonGeneration('착한실손 3세대', '2022-02-01'), 3)
  const cells = [
    { label: '질병입원의료비(실손)', amountText: '5천만원', amountManwon: 5000, insurer: 'A', contractDate: '2019-03-15' },
    { label: '질병통원의료비', amountText: '30만원', amountManwon: 30, insurer: 'A', contractDate: '2019-03-15' }
  ]
  assert.equal(g.silsonValue(cells), '3세대 · 2019.03.15 가입')
  assert.equal(g.silsonValue([{ label: '실손의료비', amountText: '가입', amountManwon: null, insurer: 'A' }]), '가입')
})

test('넓은 담보는 좁은 병에도 금액이 들어간다 — 뇌혈관→뇌졸중·뇌출혈, 허혈성→급성심근경색', () => {
  const c = {
    ...cmp,
    rows: [
      { category: '뇌혈관진단', before: [cell('뇌출혈진단비', 2000)], plans: [[cell('뇌혈관질환진단비', 1000)], [cell('뇌졸중진단비', 500)]] },
      { category: '심장진단', before: [cell('급성심근경색진단비', 3000)], plans: [[cell('허혈성심장질환진단비', 1000)], []] }
    ]
  }
  const grid = g.buildGrid(c)
  // 현재: 뇌출혈만 가입 → 넓은 줄에는 안 들어간다
  assert.equal(byLabel(grid, '뇌혈관 진단').before, null)
  assert.equal(byLabel(grid, '뇌졸중 진단').before, null)
  assert.equal(byLabel(grid, '뇌출혈진단비').before, 2000)
  // 1번 회사: 뇌혈관 1000 → 뇌졸중·뇌출혈에도 1000
  assert.equal(byLabel(grid, '뇌혈관 진단').plans[0], 1000)
  assert.equal(byLabel(grid, '뇌졸중 진단').plans[0], 1000)
  assert.equal(byLabel(grid, '뇌출혈진단비').plans[0], 1000)
  // 2번 회사: 뇌졸중 500 → 뇌출혈에도 500, 뇌혈관에는 없음
  assert.equal(byLabel(grid, '뇌혈관 진단').plans[1], null)
  assert.equal(byLabel(grid, '뇌졸중 진단').plans[1], 500)
  assert.equal(byLabel(grid, '뇌출혈진단비').plans[1], 500)
  // 허혈성 1000 → 급성심근경색에도 1000, 반대로는 안 들어간다
  assert.equal(byLabel(grid, '허혈성 진단').before, null)
  assert.equal(byLabel(grid, '급성심근경색').before, 3000)
  assert.equal(byLabel(grid, '허혈성 진단').plans[0], 1000)
  assert.equal(byLabel(grid, '급성심근경색').plans[0], 1000)
})

const carer = (grid, side) => grid.rows.find((r) => r.key === `carer:${side}`)

test('간병인 사용일당 — 질병|상해 두 칸, 구분 없는 담보는 양쪽에', () => {
  const mk = (before, plan) => ({ ...cmp, rows: [{ category: '입원비', before, plans: [plan, []] }] })
  let grid = g.buildGrid(mk([cell('상해간병인사용일당', 15, '삼성'), cell('질병간병인사용일당', 15, '삼성')], [cell('간병인사용일당(요양병원제외)', 15, '현대')]))
  assert.equal(carer(grid, '질병').before, 15)
  assert.equal(carer(grid, '상해').before, 15)
  assert.equal(carer(grid, '질병').plans[0], 15)
  assert.equal(carer(grid, '상해').plans[0], 15)
  assert.equal(carer(grid, '질병').label, '간병인 사용일당')
  // 상해·질병 금액이 다르면 각 칸에
  grid = g.buildGrid(mk([cell('상해간병인사용일당', 15, '삼성'), cell('질병간병인사용일당', 10, '삼성')], []))
  assert.equal(carer(grid, '상해').before, 15)
  assert.equal(carer(grid, '질병').before, 10)
  // 구분 없는 담보 7 + 질병만 10 → 질병 17 · 상해 7
  grid = g.buildGrid(mk([cell('간병인사용일당', 7, '현대'), cell('질병간병인사용일당', 10, '삼성')], []))
  assert.equal(carer(grid, '질병').before, 17)
  assert.equal(carer(grid, '상해').before, 7)
  // 간병인지원(서비스형)은 넣지 않는다
  grid = g.buildGrid(mk([cell('간병인지원 입원일당(질병)', 10, '현대')], []))
  assert.equal(carer(grid, '질병').before, null)
})

test('간병인 사용일당에 요양병원용 일당이 합쳐지지 않는다', () => {
  const c = { ...cmp, rows: [{ category: '입원비', before: [cell('간병인사용일당(요양병원제외)', 15, '삼성'), cell('질병 요양병원 간병인사용일당', 5, '삼성'), cell('간병인사용일당(요양병원)', 5, '현대')], plans: [[], []] }] }
  assert.equal(carer(g.buildGrid(c), '질병').before, 15)
})

test('질병 입원비 줄에 1인실 일당이 합쳐지지 않고, 1인실은 기타에 따로 보인다', () => {
  const c = { ...cmp, rows: [{ category: '입원비', before: [cell('질병입원일당(1-180일)', 3, '삼성'), cell('질병 1인실 입원일당', 10, '삼성')], plans: [[cell('질병 1인실 입원일당', 20, '현대')], []] }] }
  const grid = g.buildGrid(c)
  assert.equal(byLabel(grid, '질병 입원비').before, 3)
  const one = byLabel(grid, '1인실 입원일당')
  assert.ok(one, '1인실은 따로 한 줄')
  assert.equal(one.before, 10)
  assert.equal(one.plans[0], 20)
  assert.equal(one.extra, true)
})

test('실손 세대 — 2026-05-06 부터 5세대', () => {
  assert.equal(g.silsonGeneration('', '2026-05-05'), 4)
  assert.equal(g.silsonGeneration('', '2026-05-06'), 5)
  assert.equal(g.silsonGeneration('', '2026-12'), 5)
  assert.equal(g.silsonGeneration('', '2021-07-01'), 4)
  assert.equal(g.silsonGeneration('실손의료비(2세대)', '2026-12-01'), 2, '문서에 적힌 세대가 우선')
})

test('실비 상세 창 정보 — 세대·계약일·담보 목록', () => {
  const d = g.silsonDetail([{ label: '질병입원의료비', amountText: '', amountManwon: 5000, insurer: 'X', contractDate: '2012-03-02' }, { label: '질병통원의료비', amountText: '', amountManwon: 30, insurer: 'X' }])
  assert.equal(d.gen, 2)
  assert.equal(d.contractDate, '2012-03-02')
  assert.deepEqual(d.items.map((i) => i.amount), ['5,000만원', '30만원'])
})

test('기존 보험도 증권별 칸으로 — 합계는 칸의 합, 칸·보험료를 고치면 기존 합계가 따라 바뀐다', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  const c = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [
      { category: '암진단', before: [d('일반암진단비', 3000, 'b1'), d('일반암진단비', 2000, 'b2')], plans: [[cell('일반암진단비', 5000)], []] },
      { category: '뇌혈관진단', before: [d('뇌혈관질환진단비', 1000, 'b2')], plans: [[], []] }
    ]
  }
  const grid = g.buildGrid(c)
  assert.deepEqual(grid.beforePlans.map((p) => p.id), ['b1', 'b2'])
  assert.deepEqual(byLabel(grid, '일반암').beforeBy, [3000, 2000])
  assert.equal(byLabel(grid, '일반암').before, 5000)
  // 이전 합계는 넓은 담보(뇌혈관)를 좁은 줄(뇌졸중)에 안 적는다 — 실제로 가입한 뇌혈관 줄에만
  assert.equal(byLabel(grid, '뇌혈관 진단').beforeBy[1], 1000)
  assert.deepEqual(byLabel(grid, '뇌졸중 진단').beforeBy, [null, null])

  const e = { ...g.EMPTY_EDITS, cells: { 'cancer|b2': null, 'heart|b1': 500 }, premiums: { b2: 0 }, extraBeforePlans: [{ id: 'xb-1', label: '기존 보험 1', kind: '' }] }
  const out = g.applyEdits(grid, { ...e, cells: { ...e.cells, 'cancer|xb-1': 700 }, premiums: { ...e.premiums, 'xb-1': 30000 } })
  assert.deepEqual(byLabel(out, '일반암').beforeBy, [3000, null, 700])
  assert.equal(byLabel(out, '일반암').before, 3700)
  assert.equal(byLabel(out, '허혈성 진단').before, 500)
  assert.equal(out.beforePremium, 130000)
  assert.equal(byLabel(out, '일반암').plans[0], 5000, '이후 쪽은 그대로')
})

test('증권별 자료가 없는 예전 묶음은 기존 합계를 그대로 두고, 직접 넣은 기존 보험만 더한다', () => {
  const grid = g.buildGrid(cmp)
  assert.equal(grid.beforePlans, undefined)
  assert.equal(g.applyEdits(grid, g.EMPTY_EDITS).rows.find((r) => r.label === '일반암').before, 3000)
  const out = g.applyEdits(grid, { ...g.EMPTY_EDITS, cells: { 'cancer|xb-1': 1000 }, premiums: { 'xb-1': 10000 }, extraBeforePlans: [{ id: 'xb-1', label: '기존 보험 1', kind: '' }] })
  assert.equal(byLabel(out, '일반암').before, 4000)
  assert.equal(out.beforePremium, 138400)
})

test('엑셀 — 기존 보험(이전)과 이후 보험을 한 시트에 좌우 대칭으로: 왼쪽 기존 증권→기존 합계 | 가운데 | 이후 합계→오른쪽 이후 증권', async () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  const c = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [{ category: '암진단', before: [d('일반암진단비', 3000, 'b1'), d('일반암진단비', 2000, 'b2')], plans: [[cell('일반암진단비', 5000)], []] }]
  }
  const wb = await g.buildGridWorkbook(g.applyEdits(g.buildGrid(c), g.EMPTY_EDITS), { customerName: '홍길동', date: '2026-01-01' })
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['한눈에 보기', '보장분석표'])
  assert.equal(wb.getWorksheet('기존 보험 정리'), undefined)
  const ws = wb.getWorksheet('보장분석표')
  // 열 순서: 1-2 기존 보험 1 · 3-4 기존 보험 2 · 5-6 기존 합계 · 7 보장범위 · 8 담보내용 · 9-10 이후 합계 · 11-12 이후 보험 1 · 13-14 이후 보험 2
  assert.deepEqual([5, 7, 8, 9].map((k) => ws.getCell(3, k).value), ['기존 합계', '보장범위', '담보내용', '이후 합계'])
  // 묶음 머리줄 — 왼쪽은 기존 보험(증권 칸 1~4), 오른쪽은 이후 보험(증권 칸 11~14)
  assert.equal(ws.getCell(3, 1).value, '기존 보험 (이전)')
  assert.equal(ws.getCell(3, 11).value, '이후 보험 (신규)')
  assert.equal(ws.getCell(3, 4).value, '기존 보험 (이전)', '기존 보험 묶음은 기존 증권 칸 오른쪽 끝까지')
  assert.equal(ws.getCell(3, 10).value, '이후 합계', '기존 보험 묶음이 합계 칸까지 넘어가지 않는다')
  assert.equal(ws.getCell(4, 1).value, '삼성생명')
  assert.equal(ws.getCell(4, 3).value, '현대해상')
  assert.equal(ws.getCell(4, 11).value, 'DB손해보험')
  let row = 0
  ws.eachRow((r, n) => { if (r.getCell(8).value === '일반암') row = n })
  assert.ok(row > 0)
  // 왼쪽 기존 보험 1·2 → 기존 합계 | 이후 합계 → 오른쪽 이후 보험 1 (순수 숫자는 진짜 숫자 셀 — 초록 세모 없음)
  assert.deepEqual([1, 3, 5, 9, 11].map((k) => ws.getCell(row, k).value), [3000, 2000, 5000, 5000, 5000])
  // 보험료 줄에도 기존·이후 증권별 보험료
  let prem = 0
  ws.eachRow((r, n) => { if (r.getCell(8).value === '보험료 합계') prem = n })
  assert.deepEqual([1, 3, 5, 9, 11].map((k) => ws.getCell(prem, k).value), [100000, 50000, 150000, 96200, 71200])
})

test('이전 보험 / 이후 보험 증권별 표 — 그 쪽에 값이 있는 줄만, 증권 순서대로', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  const c = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [
      { category: '암진단', before: [d('일반암진단비', 3000, 'b1'), d('일반암진단비', 2000, 'b2')], plans: [[cell('일반암진단비', 5000)], []] },
      { category: '사망', before: [], plans: [[], [cell('일반사망', 5000)]] }
    ]
  }
  const grid = g.applyEdits(g.buildGrid(c), g.EMPTY_EDITS)
  const b = g.buildSideTable(grid, 'before')
  assert.deepEqual(b.plans.map((p) => p.id), ['b1', 'b2'])
  assert.deepEqual(b.rows.map((r) => [r.label, r.values, r.total]), [['일반암 진단', [3000, 2000], 5000]])
  assert.equal(b.premium, 150000)
  const a = g.buildSideTable(grid, 'after')
  assert.deepEqual(a.rows.map((r) => r.values), [[null, 5000], [5000, null]])
  assert.equal(a.premium, 96200)
})

test('기존 보험 유지/해지 — 유지는 이후 보험에 같은 값으로 들어가고 보험료도 더해진다', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  const c = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [{ category: '암진단', before: [d('일반암진단비', 3000, 'b1'), d('일반암진단비', 2000, 'b2')], plans: [[cell('일반암진단비', 5000)], []] }]
  }
  const grid = g.buildGrid(c)
  const out = g.applyEdits(grid, { ...g.EMPTY_EDITS, cells: { 'cancer|b1': 2500 }, beforeStatus: { b1: 'keep', b2: 'cancel' } })
  assert.deepEqual(out.beforePlans.map((p) => p.status), ['keep', 'cancel'])
  assert.deepEqual(out.plans.map((p) => [p.id, !!p.kept]), [['p1', false], ['p2', false], ['keep:b1', true]])
  const r = byLabel(out, '일반암')
  assert.deepEqual(r.plans, [5000, null, 2500], '유지한 칸은 고친 기존 값을 따라간다')
  assert.equal(g.afterValue(r), 7500)
  assert.equal(r.before, 4500, '기존 합계는 그대로')
  assert.equal(g.gridPremiumAfter(out), 71200 + 25000 + 100000)
  // 표시가 없으면 예전과 같다
  assert.equal(g.applyEdits(grid, g.EMPTY_EDITS).plans.length, 2)
})

test('납입면제는 종류가 여러 개여도 한 줄로 모아 있음/없음만 적는다', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  const c = {
    ...cmp,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [{ category: '기타', before: [d('보험료납입면제(암)', null, 'b1'), d('보험료 납입면제대상보장(12대사유)', 100, 'b1')], plans: [[cell('보험료납입면제(암·뇌·심)', null, 'X', '가입')], []] }]
  }
  const grid = g.buildGrid(c)
  const rows = grid.rows.filter((r) => r.group === '납입면제')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].key, 'waiver')
  assert.equal(rows[0].label, '납입면제')
  assert.equal(rows[0].before, '있음')
  assert.deepEqual(rows[0].beforeBy, ['있음', null])
  assert.deepEqual(rows[0].plans, ['있음', null])
})

test('간병인 일당 — 김세종 계약리스트(2026-12-22): 지원금·181일 이상·요양병원은 빼고, 잘린 "(요양병원 제"는 일반 일당', () => {
  const kb = [
    ['간병인사용 상해입원지원금(요양병원제외)(간병인비용 연간 5백만원 이상)(', 50],
    ['간병인사용 질병입원일당(1일이상)(요양병원)(감액없음)(간편가입)', 5],
    ['간병인사용 질병입원일당Ⅱ(요양병원 제외, 1-180일)(간편가입)', 5],
    ['간병인사용 질병입원일당Ⅱ(요양병원 제외, 1-180일)(감액없음)(간편가입)', 10],
    ['상급종합병원 간병인사용 질병입원일당Ⅱ(1-180일)(간편가입)', 5],
    ['간병인사용 상해입원일당(1일이상)(요양병원)(간편가입)', 5],
    ['간병인사용 상해입원일당Ⅱ(요양병원 제외, 1-180일)(간편가입)', 10],
    ['상급종합병원 간병인사용 상해입원일당Ⅱ(1-180일)(간편가입)', 10],
    ['간병인사용 상해입원일당Ⅱ(요양/정신/한방병원제외, 181일이상)(간편가입)', 10],
    ['간병인사용 상해입원지원금(요양병원제외)(간병인비용 연간 2천만원 이상)(', 200],
    ['간병인사용 질병입원지원금(요양병원제외)(간병인비용 연간 2천만원 이상)(', 200],
    ['간병인사용 질병입원일당Ⅱ(요양/정신/한방병원제외, 181일이상)(간편가입)', 10]
  ].map(([l, n]) => cell(l, n, 'KB손보'))
  const hanwha = [
    ['간병인사용입원생활비(요양병원제외,연간180일한도)(간편)', 10],
    ['간병인사용입원생활비(요양병원제외,연간180일한도)(간편)', 10],
    ['간병인사용입원생활비(요양,정신,한방병원제외,연간181일이상)(간편)', 10],
    ['간병인사용입원생활비(요양병원,연간180일한도)(간편)', 6]
  ].map(([l, n]) => cell(l, n, '한화손보'))
  const samsung = [
    ['[건강](체증형)질병 입원 간병인 사용일당(1일이상(8시간이상))(요양병원 제', 10],
    ['[건강](체증형)상해 입원 간병인 사용일당(1일이상(8시간이상))(요양병원 제', 10],
    ['[건강]상해 입원 간병인 사용일당(181일이상(8시간이상))(요양/정신/한방제외', 15]
  ].map(([l, n]) => cell(l, n, '삼성화재'))
  const hana = [
    ['간편고지(3.N.5) 간병인사용 질병입원일당(요양병원)(1일이상180일한도)', 5],
    ['간편고지(3.N.5) 간병인사용 질병입원일당(요양병원제외)(1일이상180일한도)', 15],
    ['간편고지(3.N.5) 간병인사용 상해입원일당(요양병원)(1일이상180일한도)', 5],
    ['간편고지(3.N.5) 간병인사용 상해입원일당(요양병원제외)(1일이상180일한도)', 10],
    ['간편고지(3.N.5) 간병인사용상해입원일당(요양,정신,한방병원제외)(181일이상', 20]
  ].map(([l, n]) => cell(l, n, '하나손보'))
  const one = (cells) => g.buildGrid({ ...cmp, rows: [{ category: '입원비', before: cells, plans: [[], []] }] })
  const both = (cells) => [carer(one(cells), '상해').before, carer(one(cells), '질병').before]
  assert.deepEqual(both(kb), [10, 15])
  assert.deepEqual(both(hanwha), [10, 10])
  assert.deepEqual(both(samsung), [10, 10])
  assert.deepEqual(both(hana), [10, 15])
  // 상급종합병원 추가는 표 줄이 아니라 설명 창용(기타)으로 남는다
  assert.equal(byLabel(one(kb), '간병인사용 일당(상급종합병원 추가·상해)').before, 10)
  // 네 회사 합계: 상해 10+10+10+10, 질병 15+10+10+15
  assert.deepEqual(both([...kb, ...hanwha, ...samsung, ...hana]), [40, 50])
})

test('26.12 김세종.pdf — 간병인 사용일당 40/50 · 상급종합 추가 +10/+5 · 통합간호간병 20/24 (181일+ 분리)', () => {
  const kb = [
    ['간병인사용 질병입원일당Ⅱ(요양병원 제외, 1-180일)(간편가입)', 5],
    ['간병인사용 질병입원일당Ⅱ(요양병원 제외, 1-180일)(감액없음)(간편가입)', 10],
    ['간병인사용 상해입원일당Ⅱ(요양병원 제외, 1-180일)(간편가입)', 10],
    ['상급종합병원 간병인사용 질병입원일당Ⅱ(1-180일)(감액없음)(간편가입)', 5],
    ['상급종합병원 간병인사용 상해입원일당Ⅱ(1-180일)(간편가입)', 10],
    ['간호간병통합서비스 질병입원일당(1-180일)(간편가입)', 7],
    ['간호간병통합서비스 상해입원일당(1-180일)(간편가입)', 7],
    ['간호간병통합서비스 상해입원일당(요양/정신/한방병원제외,181일이상)(간편', 7],
    ['간호간병통합서비스 질병입원일당(요양/정신/한방병원제외,181일이상)(간편', 7],
    ['간병인사용 질병입원일당(1일이상)(요양병원)(감액없음)(간편가입)', 5],
    ['간병인사용 상해입원일당(1일이상)(요양병원)(간편가입)', 5],
    ['간병인사용 상해입원일당Ⅱ(요양/정신/한방병원제외, 181일이상)(간편가입)', 10],
    ['간병인사용 질병입원일당Ⅱ(요양/정신/한방병원제외, 181일이상)(간편가입)', 10],
    ['간병인사용 상해입원지원금(요양병원제외)(간병인비용 연간 2천만원 이상)(', 200],
    ['간병인사용 질병입원지원금(요양병원제외)(간병인비용 연간 3천만원 이상)(', 200]
  ].map(([l, n]) => cell(l, n, 'KB손보'))
  const hanwha = [
    ['간병인사용입원생활비(요양병원제외,연간180일한도)(간편)', 10],
    ['간병인사용입원생활비(요양병원제외,연간180일한도)(간편)', 10],
    ['간호간병통합서비스입원생활비(요양병원제외,연간180일한도)(간편)', 7],
    ['간호간병통합서비스입원생활비(요양병원제외,연간180일한도)(간편)', 7],
    ['간병인사용입원생활비(요양,정신,한방병원제외,연간181일이상)(간편)', 10],
    ['간병인사용입원생활비(요양병원,연간180일한도)(간편)', 6],
    ['간병인사용입원생활비(요양병원,연간181일이상)(간편)', 3],
    ['간호간병통합서비스입원생활비(요양,정신,한방병원제외,연간181일이상)(간', 7]
  ].map(([l, n]) => cell(l, n, '한화손보'))
  const samsung = [
    ['[건강](체증형)질병 입원 간병인 사용일당(1일이상(8시간이상))(요양병원 제', 10],
    ['[건강](체증형)상해 입원 간병인 사용일당(1일이상(8시간이상))(요양병원 제', 10],
    ['[건강](체증형)질병 입원 간호·간병통합서비스 사용일당(1일이상)', 3],
    ['[건강](체증형)상해 입원 간호·간병통합서비스 사용일당(1일이상)', 3],
    ['[건강]상해입원간호간병통합서비스사용일당(181일이상,요양/정신/한방제외)', 7],
    ['[건강]질병입원간호간병통합서비스사용일당(181일이상,요양/정신/한방제외)', 7],
    ['[건강]상해 입원 간병인 사용일당(181일이상(8시간이상))(요양/정신/한방제외', 15],
    ['[건강]질병 입원 간병인 사용일당(181일이상(8시간이상))(요양/정신/한방제외', 15]
  ].map(([l, n]) => cell(l, n, '삼성화재'))
  const hana = [
    ['간편고지(3.N.5) 간병인사용 질병입원일당(요양병원)(1일이상180일한도)', 5],
    ['간편고지(3.N.5) 간병인사용 질병입원일당(요양병원제외)(1일이상180일한도)', 15],
    ['간편고지(3.N.5) 간병인사용 상해입원일당(요양병원)(1일이상180일한도)', 5],
    ['간편고지(3.N.5) 간병인사용 상해입원일당(요양병원제외)(1일이상180일한도)', 10],
    ['간편고지(3.N.5) 간호간병통합서비스사용 질병입원일당(1일이상180일한도)(요', 7],
    ['간편고지(3.N.5) 간호간병통합서비스사용 상해입원일당(요양병원제외)(1일이', 3],
    ['간편고지(3.N.5) 간병인사용상해입원일당(요양,정신,한방병원제외)(181일이상', 20],
    ['간편고지(3.N.5) 간병인사용질병입원일당(요양,정신,한방병원제외)(181일이상', 20]
  ].map(([l, n]) => cell(l, n, '하나손보'))
  const grid = g.buildGrid({ ...cmp, rows: [{ category: '입원비', before: [...kb, ...hanwha, ...samsung, ...hana], plans: [[], []] }] })

  // 일반 간병인 사용일당(1~180일, 일반 병원) — 상해 40 / 질병 50 유지
  assert.equal(carer(grid, '상해').before, 40)
  assert.equal(carer(grid, '질병').before, 50)
  // 한화 간병인사용입원생활비: 같은 이름 두 줄 → 한 번만 세어 양쪽 각 10
  const hw = g.buildGrid({ ...cmp, rows: [{ category: '입원비', before: hanwha, plans: [[], []] }] })
  assert.equal(carer(hw, '상해').before, 10)
  assert.equal(carer(hw, '질병').before, 10)

  // KB 상급종합병원 추가분(본줄 미포함) 상해 +10 / 질병 +5 → 상급종합 50 / 55
  assert.equal(byLabel(grid, '간병인사용 일당(상급종합병원 추가·상해)').before, 10)
  assert.equal(byLabel(grid, '간병인사용 일당(상급종합병원 추가·질병)').before, 5)
  assert.equal(byLabel(grid, '간병인사용 일당(상급종합병원 추가·상해)').extra, true)
  assert.equal(carer(grid, '상해').before + byLabel(grid, '간병인사용 일당(상급종합병원 추가·상해)').before, 50)
  assert.equal(carer(grid, '질병').before + byLabel(grid, '간병인사용 일당(상급종합병원 추가·질병)').before, 55)

  // 통합간호간병 1~180일 — 상해 20 / 질병 24 (181일+ 7만은 분리)
  const nursingSick = grid.rows.find((r) => r.key === 'nursing:질병')
  const nursingInj = grid.rows.find((r) => r.key === 'nursing:상해')
  assert.equal(nursingSick.before, 24)
  assert.equal(nursingInj.before, 20)
  assert.equal(nursingSick.label, '통합간호간병')
  assert.equal(nursingSick.pairId, 'nursing')
  const onlyLate = g.buildGrid({ ...cmp, rows: [{ category: '입원비', before: [...kb, ...hanwha, ...samsung].filter((x) => /181일/.test(x.label) && /간호간병통합서비스/.test(x.label)), plans: [[], []] }] })
  assert.equal(onlyLate.rows.find((r) => r.key === 'nursing:질병'), undefined)
  assert.equal(onlyLate.rows.find((r) => r.key === 'nursing:상해'), undefined)

  // 삼성 '간호·간병통합서비스' 가운데점 — 일반 입원일당으로 새지 않는다
  const ss = g.buildGrid({ ...cmp, rows: [{ category: '입원비', before: samsung, plans: [[], []] }] })
  assert.equal(byLabel(ss, '질병 입원비').before, null)
  assert.equal(byLabel(ss, '상해 입원비').before, null)
  assert.equal(ss.rows.find((r) => r.key === 'nursing:질병').before, 3)
  assert.equal(ss.rows.find((r) => r.key === 'nursing:상해').before, 3)

  // 한눈에 보기: 통합간호간병도 질병 | 상해 한 줄로
  const nrow = g.buildSimpleRows(grid).find((r) => r.key === 'nursing:질병')
  assert.ok(nrow && nrow.pair)
  assert.equal(nrow.label, '통합간호간병')
  assert.deepEqual(nrow.pair.before, [24, 20])
})

test('납입완료 보험은 기존 월 보험료 합계에서 빠지고, 화면에서 켜고 끌 수 있다', async () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  const c = {
    ...cmp,
    beforePremium: 54868,
    beforeDocs: [
      { id: 'b1', label: '한화손해보험', insurer: '한화손해보험', product: null, premium: 17801 },
      { id: 'b2', label: 'DB손해보험', insurer: 'DB손해보험', product: null, premium: 37067 },
      { id: 'b3', label: '신한라이프생명', insurer: '신한라이프생명', product: null, premium: 0, paidUp: true }
    ],
    rows: [{ category: '암진단', before: [d('일반암진단비', 3000, 'b1'), d('일반암진단비', 2000, 'b3')], plans: [[cell('일반암진단비', 5000)], []] }]
  }
  const grid = g.buildGrid(c)
  const out = g.applyEdits(grid, g.EMPTY_EDITS)
  assert.equal(out.beforePremium, 17801 + 37067, '납입완료 25,100원은 합계에 안 들어간다')
  assert.deepEqual(out.beforePlans.map((p) => !!p.paidUp), [false, false, true])
  assert.equal(byLabel(out, '일반암').before, 5000, '보장은 그대로 합계에 들어간다')
  // AI가 놓친 보험을 직접 납입완료로 · 잘못 읽은 걸 다시 끄기
  const fixed = g.applyEdits(grid, { ...g.EMPTY_EDITS, paidUp: { b1: true, b3: false }, premiums: { b3: 25100 } })
  assert.equal(fixed.beforePremium, 37067 + 25100)
  assert.equal(fixed.beforePlans[0].premium, 0)
  // 엑셀 보험료 칸에는 '납입완료'
  const wb = await g.buildGridWorkbook(out, { customerName: '홍길동', date: '2026-01-01' })
  const texts = []
  for (const ws of wb.worksheets) ws.eachRow((row) => row.eachCell((cl) => texts.push(String(cl.value ?? ''))))
  assert.ok(texts.includes('납입완료'))
})

test('질병수술비 20 + 부인과질병수술비 50 — 일반 질병수술비 칸에는 20만, 세부 특약은 따로 보존 (2026-12-28 오창연 지점장 피드백)', async () => {
  const c = {
    ...cmp,
    rows: [
      {
        category: '수술비',
        before: [
          cell('질병수술비(매회지급)(갱신형)', 20, 'KB'),
          cell('부인과질병수술비', 50, 'KB'),
          cell('여성특정질병수술비', 10, 'KB'),
          cell('특정질병수술비', 5, 'KB'),
          cell('질병종수술비(1~5종)', 30, 'KB'),
          cell('116대질병수술비Ⅲ(감액없음)(맞춤고지)(갱신형)', 500, 'KB')
        ],
        plans: [[cell('질병수술비(갱신형)', 30, 'DB'), cell('부인과질병수술비', 50, 'DB')]]
      }
    ]
  }
  const grid = g.buildGrid(c)
  const sick = byLabel(grid, '질병 수술비')
  assert.equal(sick.before, 20, '일반 질병수술비 20만만 — 부인과 50·여성특정 10·특정 5·질병종수술 30·116대 500 이 섞이지 않는다')
  assert.deepEqual(sick.plans, [30, null], '이후 합계에도 일반 질병수술비만')
  assert.equal(g.afterValue(sick), 30)

  // 세부 특약은 사라지지 않고 기타 담보로 자기 이름·금액 그대로 남는다
  const extra = Object.fromEntries(grid.rows.filter((r) => r.extra).map((r) => [r.label, r]))
  assert.equal(extra['부인과질병수술비'].before, 50)
  assert.deepEqual(extra['부인과질병수술비'].plans, [50, null])
  assert.equal(extra['여성특정질병수술비'].before, 10)
  assert.equal(extra['특정질병수술비'].before, 5)
  assert.equal(extra['질병수술(1~5종)'].before, 30)
  // N대 질병수술비는 원래대로 N대수술 줄 (일반 질병수술비와 섞이지 않는다)
  assert.equal(byLabel(grid, 'N대수술').before, 500)

  // 한눈에 보기(기본 표)에도 일반 질병수술비 20 → 30
  const simple = g.buildSimpleRows(grid).find((r) => r.label === '질병 수술비')
  assert.equal(simple.before, 20)
  assert.equal(simple.after, 30)

  // 엑셀 보장분석표: 질병 수술비 줄 '기존 합계' 칸이 20 (기존 보험 증권이 없으면 1열이 기존 합계·4열이 담보내용)
  const wb = await g.buildGridWorkbook(grid, { customerName: '홍길동', date: '2026-12-28' })
  const ws = wb.getWorksheet('보장분석표')
  let row = 0
  ws.eachRow((r, n) => { if (r.getCell(4).value === '질병 수술비') row = n })
  assert.ok(row > 0)
  assert.equal(ws.getCell(row, 1).value, 20)
  assert.equal(ws.getCell(row, 5).value, 30)
})

test('이전(기존) 합계는 뇌졸중 → 뇌출혈로 적지 않는다 — 이후 합계는 그대로 롤업 (2026-12-28 오창연 지점장 피드백)', () => {
  // 기존 보험은 뇌졸중 2,000만만 — 뇌졸중 칸에만 2,000, 뇌출혈 칸은 비어 있다
  const c = {
    ...cmp,
    rows: [{ category: '뇌혈관진단', before: [cell('뇌졸중진단비', 2000)], plans: [[cell('뇌졸중진단비', 2000)]] }]
  }
  const grid = g.buildGrid(c)
  assert.equal(byLabel(grid, '뇌졸중 진단').before, 2000)
  assert.equal(byLabel(grid, '뇌출혈진단비').before, null, '이전 합계의 뇌출혈 칸에는 뇌졸중을 적지 않는다')
  // 이후 합계는 기존 로직 그대로 — 뇌졸중 2,000이 뇌출혈 칸에도 2,000
  assert.equal(byLabel(grid, '뇌졸중 진단').plans[0], 2000)
  assert.equal(byLabel(grid, '뇌출혈진단비').plans[0], 2000)
  assert.equal(g.afterValue(byLabel(grid, '뇌출혈진단비')), 2000)
  // 실제 뇌출혈 담보는 이전 합계에도 그대로
  const c2 = { ...cmp, rows: [{ category: '뇌혈관진단', before: [cell('뇌졸중진단비', 2000), cell('뇌출혈진단비', 500)], plans: [[], []] }] }
  const g2 = g.buildGrid(c2)
  assert.equal(byLabel(g2, '뇌졸중 진단').before, 2000)
  assert.equal(byLabel(g2, '뇌출혈진단비').before, 500, '이전 합계 뇌출혈 = 실제 뇌출혈 가입금액만')
  // 뇌혈관질환 → 뇌졸중·뇌출혈도 이전 합계에는 안 적는다 — 뇌혈관 줄에만 (2026-12-28 추가 피드백)
  const c3 = { ...cmp, rows: [{ category: '뇌혈관진단', before: [cell('뇌혈관질환진단비', 1000)], plans: [[], []] }] }
  const g3 = g.buildGrid(c3)
  assert.equal(byLabel(g3, '뇌혈관 진단').before, 1000)
  assert.equal(byLabel(g3, '뇌졸중 진단').before, null, '이전 합계의 뇌졸중 칸에는 뇌혈관을 적지 않는다')
  assert.equal(byLabel(g3, '뇌출혈진단비').before, null, '이전 합계의 뇌출혈 칸에는 뇌혈관을 적지 않는다')

  // 기존 보험을 증권별로 나눈 경우 — 증권 칸(beforeBy)에서도 뇌졸중을 뇌출혈 칸에 안 적는다
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  const c4 = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [{ category: '뇌혈관진단', before: [d('뇌졸중진단비', 2000, 'b1'), d('뇌출혈진단비', 1000, 'b2')], plans: [[cell('뇌졸중진단비', 3000)], []] }]
  }
  const g4 = g.buildGrid(c4)
  assert.deepEqual(byLabel(g4, '뇌졸중 진단').beforeBy, [2000, null])
  assert.deepEqual(byLabel(g4, '뇌출혈진단비').beforeBy, [null, 1000])
  assert.equal(byLabel(g4, '뇌출혈진단비').before, 1000)
  // '유지'로 이후 보험에 들어온 기존 증권은 이후 쪽 규칙대로 뇌졸중을 뇌출혈 칸에 더한다
  const out = g.applyEdits(g4, { ...g.EMPTY_EDITS, beforeStatus: { b1: 'keep' } })
  assert.deepEqual(byLabel(out, '뇌출혈진단비').beforeBy, [null, 1000], '이전 칸은 그대로')
  assert.equal(byLabel(out, '뇌출혈진단비').plans[2], 2000, '유지 칸(이후 쪽)은 뇌졸중 2,000을 뇌출혈에도 적는다')
  assert.equal(g.afterValue(byLabel(out, '뇌출혈진단비')), 3000 + 2000)
})

test('이전 합계 뇌혈관 1,000 + 뇌졸중 1,000 → 뇌혈관 1,000 / 뇌졸중 1,000 / 뇌출혈 빈칸 — 이후 합계·유지는 롤업 유지 (2026-12-28)', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt), docId })
  // 합계만 있는 경우
  const c = {
    ...cmp,
    rows: [{ category: '뇌혈관진단', before: [cell('뇌혈관질환진단비', 1000), cell('뇌졸중진단비', 1000)], plans: [[cell('뇌혈관질환진단비', 1000), cell('뇌졸중진단비', 1000)], []] }]
  }
  const grid = g.buildGrid(c)
  assert.equal(byLabel(grid, '뇌혈관 진단').before, 1000)
  assert.equal(byLabel(grid, '뇌졸중 진단').before, 1000, '이전 합계 뇌졸중 = 실제 뇌졸중 가입금액만')
  assert.equal(byLabel(grid, '뇌출혈진단비').before, null, '이전 합계 뇌출혈 칸은 빈칸')
  // 이후 합계는 기존 포함 롤업 그대로 — 뇌혈관 1,000 / 뇌졸중 2,000 / 뇌출혈 2,000
  assert.equal(byLabel(grid, '뇌혈관 진단').plans[0], 1000)
  assert.equal(byLabel(grid, '뇌졸중 진단').plans[0], 2000)
  assert.equal(byLabel(grid, '뇌출혈진단비').plans[0], 2000)
  assert.equal(byLabel(grid, '뇌혈관 진단').plans[1], null)
  assert.equal(byLabel(grid, '뇌졸중 진단').plans[1], null)
  assert.equal(byLabel(grid, '뇌출혈진단비').plans[1], null)

  // 증권별(beforeBy) — 증권 칸에서도 이전 합계에는 넓은 담보를 안 적는다
  const c2 = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [{ category: '뇌혈관진단', before: [d('뇌혈관질환진단비', 1000, 'b1'), d('뇌졸중진단비', 1000, 'b2')], plans: [[cell('뇌혈관질환진단비', 1000), cell('뇌졸중진단비', 1000)], []] }]
  }
  const g2 = g.buildGrid(c2)
  assert.deepEqual(byLabel(g2, '뇌혈관 진단').beforeBy, [1000, null])
  assert.deepEqual(byLabel(g2, '뇌졸중 진단').beforeBy, [null, 1000])
  assert.deepEqual(byLabel(g2, '뇌출혈진단비').beforeBy, [null, null])
  assert.equal(byLabel(g2, '뇌출혈진단비').before, null)

  // 유지(keep) — 이후 쪽 규칙대로 롤업: 뇌혈관 1,000 / 뇌졸중 2,000 / 뇌출혈 2,000
  const out = g.applyEdits(g2, { ...g.EMPTY_EDITS, beforeStatus: { b1: 'keep', b2: 'keep' } })
  assert.deepEqual(byLabel(out, '뇌혈관 진단').beforeBy, [1000, null], '이전 칸은 그대로')
  assert.deepEqual(byLabel(out, '뇌졸중 진단').beforeBy, [null, 1000], '이전 칸은 그대로')
  assert.deepEqual(byLabel(out, '뇌출혈진단비').beforeBy, [null, null], '이전 칸은 그대로')
  const keptStroke = byLabel(out, '뇌졸중 진단').plans.slice(2)
  const keptBleed = byLabel(out, '뇌출혈진단비').plans.slice(2)
  assert.equal(keptStroke.reduce((a, v) => a + (v || 0), 0), 1000 + 1000, '유지 칸: 뇌혈관 1,000이 뇌졸중에 롤업 + 뇌졸중 1,000')
  assert.equal(keptBleed.reduce((a, v) => a + (v || 0), 0), 1000 + 1000, '유지 칸: 뇌혈관·뇌졸중이 뇌출혈에 롤업')
  assert.equal(g.afterValue(byLabel(out, '뇌혈관 진단')), 1000 + 1000)
  assert.equal(g.afterValue(byLabel(out, '뇌졸중 진단')), 2000 + 2000)
  assert.equal(g.afterValue(byLabel(out, '뇌출혈진단비')), 2000 + 2000)
})

test('KB 보장분석 — 묶음 이름과 세부 담보를 두 번 더하지 않고, 상해사망후유장해는 양쪽에 한 번씩', () => {
  const doc = (docId, label, amountManwon) => ({ label, amountText: '', amountManwon, insurer: '현대해상', docId })
  const col = (id) => ({ id, label: id, insurer: '현대해상', product: null, premium: 0 })
  const make = (rows) => g.buildGrid({ hasBefore: true, beforePremium: 0, beforeInsurers: [], plans: [], beforeDocs: [col('a'), col('b')], rows: rows.map(([category, before]) => ({ category, before, plans: [] })) })
  const grid = make([
    ['사망', [doc('a', '기본계약(상해사망후유장해)', 10000), doc('b', '상해사망', 10000), doc('b', '기본계약(상해사망후유장해)담보 상해사망', 10000)]],
    ['후유장해', [doc('a', '기본계약(상해사망후유장해)', 10000), doc('b', '상해80%미만후유장해', 10000), doc('b', '기본계약(상해사망후유장해)담보 상해후유장해', 10000)]],
    ['수술비', [doc('b', '질병수술비', 40), doc('b', '질병수술담보', 20), doc('b', '질병수술(경증질병제외)담보', 10), doc('b', '질병수술(백내장제외)담보', 10)]]
  ])
  assert.deepEqual(byLabel(grid, '일반/재해').beforeBy, [10000, 10000])
  assert.deepEqual(byLabel(grid, '상해3%후유장해').beforeBy, [10000, 10000])
  assert.equal(byLabel(grid, '질병 수술비').before, 40)
  // 금액이 합과 다르거나 회사 담보명이 아니면 실제로 따로 가입한 담보 — 그대로 더한다
  assert.equal(byLabel(make([['수술비', [doc('a', '질병수술비', 50), doc('a', '질병수술담보', 20)]]]), '질병 수술비').before, 70)
  assert.equal(byLabel(make([['사망', [doc('a', '상해사망', 10000), doc('a', '일반상해사망(기본)', 10000)]]]), '일반/재해').before, 20000)
  // 한쪽 분야로만 읽혔어도 사망·후유장해 둘 다 보인다
  const one = make([['사망', [doc('a', '기본계약(상해사망후유장해)', 10000)]]])
  assert.equal(byLabel(one, '일반/재해').before, 10000)
  assert.equal(byLabel(one, '상해3%후유장해').before, 10000)
})

test('설계심사 피드백(2026-12-29) — 사망 묶음·2종·암수술(갑상선·전립선)·N대 합계, 담보 상세는 표와 같은 기준', () => {
  const doc = (docId, label, amountManwon) => ({ label, amountText: '', amountManwon, insurer: '현대해상', docId })
  const col = (id) => ({ id, label: id, insurer: '현대해상', product: null, premium: 0 })
  const cmp = (rows) => ({ hasBefore: true, beforePremium: 0, beforeInsurers: [], plans: [], beforeDocs: [col('a')], rows: rows.map(([category, before]) => ({ category, before, plans: [] })) })
  const grid = g.buildGrid(
    cmp([
      // KB 묶음 '상해사망 1.5억' = 기본계약 1억 + 교통상해사망 5천(다른 줄) → 묶음 줄은 빼고 일반/재해는 1억
      ['사망', [doc('a', '상해사망', 15000), doc('a', '기본계약(상해사망)담보', 10000), doc('a', '교통상해사망담보', 5000)]],
      // 묶음 '질병2종수술비' + 회사 담보 2종 → 두 번 더하지 않는다
      ['수술비', [doc('a', '질병2종수술비', 50), doc('a', '질병수술(1-5종)(2종)담보', 50), doc('a', '5대장기이식수술담보', 1000),
        doc('a', '120대질병수술Ⅱ(질병수술3(24대질병))담보', 1000), doc('a', '120대질병수술Ⅱ(치핵수술)담보', 20), doc('a', '120대질병수술Ⅱ(질병수술1(26대질병Ⅱ))담보', 20)]],
      // 암수술비(갑상선암·전립선암 제외)만 암 수술비 줄에 — 갑상선암·전립선암 수술은 따로
      ['암수술입원', [doc('a', '암수술비(갑상선암및전립선암제외)담보', 300), doc('a', '갑상선암수술담보', 100), doc('a', '전립선암수술담보', 100)]],
      ['후유장해', [doc('a', '교통상해후유장해(운전자,50%이상)담보', 1000)]]
    ])
  )
  assert.equal(byLabel(grid, '일반/재해').before, 10000)
  const tier2 = grid.rows.find((r) => r.key === 'surg2:질병')
  assert.equal(tier2.before, 50)
  assert.equal(byLabel(grid, '암 수술비').before, 300)
  assert.ok(grid.rows.some((r) => r.extra && r.label.includes('갑상선암수술')))
  assert.ok(grid.rows.some((r) => r.extra && r.label.includes('전립선암수술')))
  // N대: 한 특약의 세부 갈래는 가장 큰 금액만 · 장기이식은 N대가 아니다
  assert.equal(byLabel(grid, 'N대수술').before, 1000)
  assert.ok(grid.rows.some((r) => r.extra && r.label.includes('장기이식')))

  // 담보 상세 — 표에서 빼는 묶음 줄·숨김 담보는 '담보 보기'에 나오지 않는다
  const c = g.canonComparison(cmp([
    ['사망', [doc('a', '상해사망', 15000), doc('a', '기본계약(상해사망)담보', 10000), doc('a', '교통상해사망담보', 5000)]],
    ['후유장해', [doc('a', '교통상해후유장해(운전자,50%이상)담보', 1000)]]
  ]))
  const death = c.rows.find((r) => r.category === '사망')
  assert.deepEqual(death.before.map((x) => x.label), ['기본계약(상해사망)담보', '교통상해사망담보'])
  assert.equal(c.rows.find((r) => r.category === '후유장해'), undefined)
})

test('KB 묶음 줄 — 세부 담보가 다른 분야로 읽혀도 두 번 더하지 않고, 담보 상세도 표와 같다', () => {
  const doc = (docId, label, amountManwon) => ({ label, amountText: '', amountManwon, insurer: '현대해상', docId })
  const col = (id) => ({ id, label: id, insurer: '현대해상', product: null, premium: 0 })
  const cmp = (rows) => ({ hasBefore: true, beforePremium: 0, beforeInsurers: [], plans: [], beforeDocs: [col('a')], rows: rows.map(([category, before]) => ({ category, before, plans: [] })) })
  const both = '기본계약(상해사망후유장해)담보'
  // 상해사망후유장해 담보가 한쪽 분야로만 읽힌 경우 — 어느 쪽이든 사망 1억 · 후유장해 1억
  for (const c of [
    cmp([['사망', [doc('a', '상해사망', 10000)]], ['후유장해', [doc('a', '상해80%미만후유장해', 10000), doc('a', both, 10000)]]]),
    cmp([['사망', [doc('a', '상해사망', 10000), doc('a', both, 10000)]], ['후유장해', [doc('a', '상해80%미만후유장해', 10000)]]])
  ]) {
    const grid = g.buildGrid(c)
    assert.equal(byLabel(grid, '일반/재해').before, 10000)
    assert.equal(byLabel(grid, '상해3%후유장해').before, 10000)
    const detail = Object.fromEntries(g.canonComparison(c).rows.map((r) => [r.category, r.before.map((x) => x.label)]))
    assert.deepEqual(detail, { 사망: [both], 후유장해: [both] }, '담보 상세에도 양쪽에 한 번씩')
  }
  // 세부가 운전자·기타 분야로 읽힌 경우
  const traffic = g.buildGrid(cmp([['사망', [doc('a', '상해사망', 15000), doc('a', '기본계약(상해사망)담보', 10000)]], ['운전자', [doc('a', '교통상해사망담보', 5000)]]]))
  assert.equal(byLabel(traffic, '일반/재해').before, 10000)
  assert.equal(byLabel(g.buildGrid(cmp([['기타', [doc('a', '화재벌금', 2000)]], ['운전자', [doc('a', '화재벌금담보', 2000)]]])), '화재벌금').before, 2000)
  // 같은 담보가 양쪽 분야에 읽힌 것을 두 번 세어 '합이 같다'고 보지 않는다 — 묶음 2억은 1억 담보 하나로 설명되지 않는다
  const kept = g.dropGroupTotals([doc('a', '상해사망', 20000), doc('a', both, 10000), doc('a', both, 10000)])
  assert.ok(kept.some((x) => x.label === '상해사망'))
  // 회사안(이후 보험)에서도 같은 기준
  const plan = g.buildGrid({ hasBefore: false, beforePremium: 0, beforeInsurers: [], plans: [col('p')], rows: [{ category: '사망', before: [], plans: [[doc('p', '상해사망', 10000)]] }, { category: '후유장해', before: [], plans: [[doc('p', both, 10000)]] }] })
  assert.equal(byLabel(plan, '일반/재해').plans[0], 10000)
  assert.equal(byLabel(plan, '상해3%후유장해').plans[0], 10000)
})

test('N대수술 — 한 특약의 갈래·등급은 가장 큰 금액, 이름이 다른 특약은 앞머리가 같아도 더한다', () => {
  const n = (...items) => {
    const before = items.map(([label, amountManwon]) => ({ label, amountText: '', amountManwon, insurer: 'KB손해보험', docId: 'a' }))
    return byLabel(g.buildGrid({ hasBefore: true, beforePremium: 0, beforeInsurers: [], plans: [], beforeDocs: [{ id: 'a', label: 'a', insurer: 'KB손해보험', product: null, premium: 0 }], rows: [{ category: '수술비', before, plans: [] }] }), 'N대수술').before
  }
  const tail = '(감액없음)(맞춤고지)(갱신형)'
  assert.equal(n([`116대질병수술비Ⅰ${tail}`, 500], [`116대질병수술비Ⅲ${tail}`, 100], [`116대질병수술비Ⅵ${tail}`, 20]), 500)
  assert.equal(n(['116대질병수술비I', 500], ['116대질병수술비VI', 20]), 500)
  assert.equal(n(['(무)26대질병수술비특약', 300], ['(무)7대질병수술비특약', 500]), 800)
  assert.equal(n(['[건강보험]26대질병수술비', 300], ['[건강보험]7대질병수술비', 500]), 800)
  assert.equal(n(['2.(건강고지)116대질병수술비Ⅱ', 500], ['3.(건강고지)116대질병수술비Ⅲ', 100], ['4.(건강고지)26대질병수술비', 50]), 550)
})

test('상세 팝업 회사별 — 칸 값에 합쳐진 원본 특약 이름·개별 금액을 원문 그대로 보존한다', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt, '현대해상'), docId })
  const c = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '현대해상', insurer: '현대해상', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [
      { category: '뇌혈관진단', before: [d('뇌혈관질환진단담보', 2000, 'b1'), d('(갱신)뇌혈관질환진단비', 4000, 'b2')], plans: [[cell('뇌혈관질환진단비', 5000)], []] }
    ]
  }
  const grid = g.applyEdits(g.buildGrid(c), g.EMPTY_EDITS)
  const row = byLabel(grid, '뇌혈관 진단')
  assert.deepEqual(row.beforeBy, [2000, 4000])
  assert.deepEqual(row.beforeItems[0].map((i) => [i.label, i.amountManwon]), [['뇌혈관질환진단담보', 2000]])
  assert.deepEqual(row.beforeItems[1].map((i) => [i.label, i.amountManwon]), [['(갱신)뇌혈관질환진단비', 4000]])
  assert.deepEqual(row.planItems[0].map((i) => [i.label, i.amountManwon]), [['뇌혈관질환진단비', 5000]])
  // 팝업 '회사별' 줄 — 합산 금액 + 원문 특약 이름·개별 금액
  const companies = g.explainCompaniesFor(row, grid.beforePlans, grid.plans)
  assert.deepEqual(companies.map((x) => [x.name, x.side, x.value]), [
    ['현대해상', 'before', '2,000만원'],
    ['현대해상', 'before', '4,000만원'],
    ['DB손해보험', 'after', '5,000만원']
  ])
  assert.deepEqual(companies[0].items, [{ label: '뇌혈관질환진단담보', amount: '2,000만원' }])
  assert.deepEqual(companies[1].items, [{ label: '(갱신)뇌혈관질환진단비', amount: '4,000만원' }])
  assert.deepEqual(companies[2].items, [{ label: '뇌혈관질환진단비', amount: '5,000만원' }])
})

test('한 칸에 같은 줄로 묶인 특약이 2개 이상이면 전부 원문 그대로 — 합산 금액은 그대로', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt, '삼성생명'), docId })
  const c = {
    ...cmp,
    beforeDocs: [{ id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 }],
    rows: [
      {
        category: '암진단',
        before: [d('일반암 진단비', 1000, 'b1'), d('일반암진단비', 2000, 'b1')],
        plans: [[cell('일반암진단비(유사암제외)', 3000), cell('일반암진단비(갱신형)', 2000)], []]
      }
    ]
  }
  const grid = g.applyEdits(g.buildGrid(c), g.EMPTY_EDITS)
  const row = byLabel(grid, '일반암')
  assert.equal(row.beforeBy[0], 3000, '합산 규칙은 그대로')
  assert.equal(row.plans[0], 5000, '합산 규칙은 그대로')
  assert.deepEqual(row.beforeItems[0].map((i) => [i.label, i.amountManwon]), [['일반암 진단비', 1000], ['일반암진단비', 2000]])
  assert.deepEqual(row.planItems[0].map((i) => [i.label, i.amountManwon]), [['일반암진단비(유사암제외)', 3000], ['일반암진단비(갱신형)', 2000]])
  const [company] = g.explainCompaniesFor({ ...row, beforeBy: [null, null], plans: [5000, null] }, [{ id: 'b1', label: '삼성생명', kind: '생명', product: '', premium: 100000 }], [{ id: 'p1', label: 'DB손해보험', kind: '손해', product: '', premium: 0 }])
  assert.deepEqual(company.items, [
    { label: '일반암진단비(유사암제외)', amount: '3,000만원' },
    { label: '일반암진단비(갱신형)', amount: '2,000만원' }
  ])
})

test('고친 칸은 원본 특약 대신 직접 고친 금액을 보이고, 유지 칸은 기존 증권 원본 특약(롤업 포함)을 그대로 가져온다', () => {
  const d = (label, amt, docId) => ({ ...cell(label, amt, docId === 'b1' ? '삼성생명' : '현대해상'), docId })
  const c = {
    ...cmp,
    beforePremium: 150000,
    beforeDocs: [
      { id: 'b1', label: '삼성생명', insurer: '삼성생명', product: null, premium: 100000 },
      { id: 'b2', label: '현대해상', insurer: '현대해상', product: null, premium: 50000 }
    ],
    rows: [{ category: '뇌혈관진단', before: [d('뇌혈관질환진단비', 1000, 'b1'), d('뇌졸중진단비', 1000, 'b2')], plans: [[cell('뇌혈관질환진단비', 1000), cell('뇌졸중진단비', 1000)], []] }]
  }
  const grid = g.buildGrid(c)
  const out = g.applyEdits(grid, { ...g.EMPTY_EDITS, beforeStatus: { b1: 'keep', b2: 'keep' } })
  const bleed = byLabel(out, '뇌출혈진단비')
  assert.deepEqual(bleed.planItems.slice(2).map((l) => l.map((i) => i.label)), [['뇌혈관질환진단비'], ['뇌졸중진단비']], '유지 칸: 이후 규칙 롤업 원본까지 그대로')
  const out2 = g.applyEdits(grid, { ...g.EMPTY_EDITS, cells: { 'brain|b1': 1500 }, extraPlans: [{ id: 'x1', label: '메리츠', kind: '손해' }] })
  const brain = byLabel(out2, '뇌혈관 진단')
  assert.deepEqual(brain.beforeItems[0].map((i) => [i.label, i.amountManwon]), [['직접 고친 금액', 1500]], '손으로 고친 칸')
  assert.deepEqual(brain.beforeItems[1], [])
  assert.deepEqual(byLabel(out2, '뇌졸중 진단').beforeItems[1].map((i) => i.label), ['뇌졸중진단비'])
  assert.deepEqual(brain.planItems[2], [], '직접 넣은 증권 칸은 원본 특약 없음')
})

/** 팝업 '회사별' 줄 — 기존 증권 한 장(b1)과 회사안 하나 */
const popup = (category, before, { plan = [], edits = {}, row } = {}) => {
  const grid = g.applyEdits(
    g.buildGrid({
      ...cmp,
      beforeDocs: [{ id: 'b1', label: 'KB손해보험', insurer: 'KB손해보험', product: null, premium: 0 }],
      rows: [{ category, before: before.map(([label, amt, text]) => ({ ...cell(label, amt, 'KB손해보험'), ...(text ? { amountText: text } : {}), docId: 'b1' })), plans: [plan.map(([label, amt]) => cell(label, amt)), []] }]
    }),
    { ...g.EMPTY_EDITS, ...edits }
  )
  return g.explainCompaniesFor(byLabel(grid, row), grid.beforePlans, grid.plans)
}

test('상세 팝업 — 가장 큰 금액만 세는 담보는 더하지 않은 특약을 구분하고 까닭을 적는다', () => {
  const [n] = popup('수술비', [['116대질병수술비Ⅰ', 500], ['116대질병수술비Ⅲ', 100], ['116대질병수술비Ⅵ', 20]], { row: 'N대수술' })
  assert.equal(n.value, '500만원')
  assert.deepEqual(n.items.map((i) => [i.amount, !!i.off]), [['500만원', false], ['100만원', true], ['20만원', true]])
  assert.equal(n.note, '이 중 가장 큰 금액만 셉니다')
  // 특약이 둘이면 특약마다 하나씩 — 더한 줄만 합치면 회사 금액과 같다
  const [two] = popup('수술비', [['116대질병수술비Ⅰ', 500], ['116대질병수술비Ⅲ', 100], ['(무)26대질병수술비특약', 50]], { row: 'N대수술' })
  assert.equal(two.value, '550만원')
  assert.deepEqual(two.items.filter((i) => !i.off).map((i) => i.amount), ['500만원', '50만원'])
  assert.equal(two.note, '특약마다 가장 큰 금액만 셉니다')
  const [day] = popup('입원비', [['질병입원일당(1-3일)', 2], ['질병입원일당(4-180일)', 3]], { row: '질병 입원비' })
  assert.equal(day.value, '3만원')
  assert.deepEqual(day.items.map((i) => [i.amount, !!i.off]), [['2만원', true], ['3만원', false]])
  // 전부 더하는 담보에는 안내가 없다
  const [all] = popup('수술비', [['(무)26대질병수술비특약', 300], ['(무)7대질병수술비특약', 500]], { row: 'N대수술' })
  assert.equal(all.value, '800만원')
  assert.ok(!all.note && all.items.every((i) => !i.off))
})

test('상세 팝업 — 두 번 읽혀 한 번만 센 특약은 한 줄, 둘 다 더한 특약은 두 줄', () => {
  const [carer] = popup('입원비', [['간병인사용일당', 15], ['간병인 사용일당', 15]], { row: '간병인 사용일당' })
  assert.equal(carer.value, '15만원')
  assert.deepEqual(carer.items, [{ label: '간병인사용일당', amount: '15만원' }])
  assert.ok(!carer.note)
  const [cancer] = popup('암진단', [['일반암진단비', 1000], ['일반암진단비', 1000]], { row: '일반암' })
  assert.equal(cancer.value, '2,000만원')
  assert.equal(cancer.items.length, 2, '금액을 두 번 더했으면 두 줄 다 보인다')
})

test('상세 팝업 — 자동차사고부상은 칸 값과 같은 14급 금액으로 적는다', () => {
  const [car] = popup('운전자', [['자동차사고부상치료비', 3000, '14급 30만원(1급 3,000만원)']], { row: '자동차사고부상(14급)' })
  assert.deepEqual([car.value, car.items[0].amount], ['30만원', '30만원'])
})

test('상세 팝업 — 직접 고친 금액은 그렇다고 적고, 유지 칸의 나머지 특약과 합이 맞는다', () => {
  const brain = [['뇌혈관질환진단비', 1000], ['뇌졸중진단비', 2000]]
  const edits = { beforeStatus: { b1: 'keep' }, cells: { 'stroke|b1': 2500 } }
  const [before, kept] = popup('뇌혈관진단', brain, { row: '뇌졸중 진단', edits })
  assert.deepEqual([before.value, before.items], ['2,500만원', [{ label: '직접 고친 금액', amount: '2,500만원' }]])
  assert.deepEqual([kept.value, kept.items.map((i) => i.amount)], ['3,500만원', ['2,500만원', '1,000만원']])
  // 원래 금액으로 되돌려 적었으면 원본 특약을 그대로 보인다
  const [same] = popup('뇌혈관진단', brain, { row: '뇌졸중 진단', edits: { cells: { 'stroke|b1': 2000 } } })
  assert.deepEqual(same.items.map((i) => i.label), ['뇌졸중진단비'])
  // 직접 넣은 증권
  const added = popup('뇌혈관진단', brain, { row: '뇌혈관 진단', edits: { extraPlans: [{ id: 'x1', label: '메리츠', kind: '손해' }], cells: { 'brain|x1': 700 } } })
  assert.deepEqual(added.at(-1), { name: '메리츠', value: '700만원', side: 'after', items: [{ label: '직접 넣은 금액', amount: '700만원' }] })
})
