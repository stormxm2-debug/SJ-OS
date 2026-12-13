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

test('종합 제안서: 사망·후유장해처럼 더할 수 있는 담보만 회사별 합계, 가장 큰 안에 최고 표시', () => {
  const cmp = comparison([
    doc('a', '가상화재', [it('사망', '상해사망', 3000), it('사망', '질병사망', 2000), it('후유장해', '상해후유장해', 1000), it('치아', '임플란트', 50)]),
    doc('b', '가상손보', [it('사망', '상해사망', 3000), it('후유장해', '상해후유장해', 2000), it('치아', '임플란트', 50)])
  ])
  const o = mod.buildCoverageOverview(cmp)
  const row = (c) => o.rows.find((r) => r.category === c)
  assert.deepEqual(row('사망').plans.map((p) => p.sum), [5000, 3000])
  assert.deepEqual(row('사망').best, [0])
  assert.deepEqual(row('후유장해').best, [1])
  assert.deepEqual(row('치아').best, [], '금액이 같으면 최고 표시 없음')
  assert.deepEqual(o.plans.map((p) => p.bestCount), [1, 1])
})

test('진단비·항암치료·수술비·골절은 합계를 내지 않고 개수만 센다 (종류별 탭에서 금액 확인)', () => {
  const cmp = comparison([
    doc('a', '가상화재', [it('암진단', '일반암', 3000), it('암진단', '고액암', 2000), it('뇌혈관진단', '뇌혈관', 1000), it('수술비', '질병수술', 50), it('항암치료', '표적항암', 3000)]),
    doc('b', '가상손보', [it('암진단', '일반암', 3000), it('뇌혈관진단', '뇌혈관', 2000), it('심장진단', '허혈성', 1000), it('유사암', '유사암', 500), it('상해골절', '골절진단', 50)])
  ])
  const o = mod.buildCoverageOverview(cmp)
  const row = (c) => o.rows.find((r) => r.category === c)
  for (const c of ['암진단', '유사암', '항암치료', '뇌혈관진단', '심장진단', '수술비', '상해골절']) {
    assert.equal(row(c).mode, 'count', c)
    assert.deepEqual(row(c).best, [], c)
    assert.ok(row(c).plans.every((p) => p.sum === 0), c)
  }
  assert.deepEqual(row('암진단').plans.map((p) => p.count), [2, 1])
  assert.deepEqual(row('심장진단').missing, [0], '없는 보장은 그대로 잡힌다')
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
