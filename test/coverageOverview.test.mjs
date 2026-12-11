import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function load(src) {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-overview-')), file = join(dir, 'module.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}
const mod = await load('src/renderer/src/services/commercial/coverageOverview.ts')
const it = (category, label, amountManwon) => ({ category, label, amountText: `${amountManwon}만원`, amountManwon, premium: null })
const doc = (id, insurer, items) => ({ id, insurer, items })
const ORDER = ['사망', '후유장해', '암진단', '유사암', '항암치료', '뇌혈관진단', '심장진단', '입원비', '수술비', '암수술입원', '상해골절', '실손의료비', '배상책임', '운전자', '치아', '적립연금', '기타']
// buildComparison 과 같은 모양(카테고리 행 × 회사안 칸)을 손으로 만든다.
const comparison = (docs) => ({
  rows: ORDER.filter((c) => docs.some((d) => d.items.some((x) => x.category === c))).map((category) => ({
    category,
    before: [],
    plans: docs.map((d) => d.items.filter((x) => x.category === category).map((x) => ({ label: x.label, amountText: x.amountText, amountManwon: x.amountManwon, insurer: d.insurer })))
  })),
  beforePremium: 0,
  beforeInsurers: [],
  hasBefore: false,
  plans: docs.map((d) => ({ id: d.id, label: d.insurer, insurer: d.insurer, product: null, premium: 50000 }))
})

test('종합 제안서: 진단비·수술비는 회사별 합계, 가장 큰 안에 최고 표시', () => {
  const cmp = comparison([
    doc('a', '가상화재', [it('암진단', '일반암', 3000), it('암진단', '고액암', 2000), it('뇌혈관진단', '뇌혈관', 1000), it('수술비', '질병수술', 50)]),
    doc('b', '가상손보', [it('암진단', '일반암', 3000), it('뇌혈관진단', '뇌혈관', 2000), it('수술비', '질병수술', 50)])
  ])
  const o = mod.buildCoverageOverview(cmp)
  const row = (c) => o.rows.find((r) => r.category === c)
  assert.deepEqual(row('암진단').plans.map((p) => p.sum), [5000, 3000])
  assert.deepEqual(row('암진단').best, [0])
  assert.deepEqual(row('뇌혈관진단').best, [1])
  assert.deepEqual(row('수술비').best, [], '금액이 같으면 최고 표시 없음')
  assert.deepEqual(o.plans.map((p) => p.bestCount), [1, 1])
})

test('한 회사에만 없는 보장은 그 회사의 빠진 보장으로 잡힌다', () => {
  const cmp = comparison([doc('a', '가상화재', [it('암진단', '일반암', 3000), it('심장진단', '허혈성', 1000)]), doc('b', '가상손보', [it('암진단', '일반암', 3000)])])
  const o = mod.buildCoverageOverview(cmp)
  assert.deepEqual(o.plans[1].missing, ['심장진단'])
  assert.deepEqual(o.plans[0].missing, [])
})

test('실손·입원비처럼 더하면 뜻이 없는 담보는 개수만 센다', () => {
  const cmp = comparison([doc('a', '가상화재', [it('실손의료비', '급여', 5000), it('실손의료비', '비급여', 5000), it('입원비', '질병입원일당', 3)]), doc('b', '가상손보', [it('실손의료비', '급여', 5000)])])
  const o = mod.buildCoverageOverview(cmp)
  const r = o.rows.find((x) => x.category === '실손의료비')
  assert.equal(r.mode, 'count')
  assert.deepEqual(r.plans.map((p) => [p.sum, p.count]), [[0, 2], [0, 1]])
  assert.deepEqual(r.best, [])
  assert.equal(o.rows.find((x) => x.category === '입원비').mode, 'count')
})
