import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function load(entry) {
  const out = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-silson-'))
  const file = join(dir, 'm.mjs')
  await writeFile(file, out.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}
const t = await load('src/renderer/src/services/commercial/silsonTerms.ts')

test('실손 약관 요약 — 1~5세대 모두 보장·면책·자기부담·한도가 채워져 있다', () => {
  for (const gen of [1, 2, 3, 4, 5]) {
    const x = t.SILSON_TERMS[gen]
    assert.equal(x.gen, gen)
    for (const k of ['selfPay', 'limits', 'renewal', 'covered', 'excluded', 'notes']) assert.ok(x[k].length > 0, `${gen}세대 ${k}`)
    assert.ok(x.name && x.period && x.summary)
  }
  assert.ok(t.SILSON_COMMON_EXCLUDED.length >= 5)
  assert.ok(t.SILSON_DISCLAIMER.includes('약관'))
})

test('2세대는 계약일로 자기부담 구간을 짚어 준다', () => {
  assert.match(t.silsonPeriodNote(2, '2012-03-02'), /자기부담 10%/)
  assert.match(t.silsonPeriodNote(2, '2014-01'), /선택형 10% 또는 표준형 20%/)
  assert.match(t.silsonPeriodNote(2, '2016-05-01'), /급여 10%·비급여 20%/)
  assert.equal(t.silsonPeriodNote(2, null), '')
  assert.equal(t.silsonPeriodNote(4, '2022-01-01'), '')
  assert.equal(t.isSilsonGen(5), true)
  assert.equal(t.isSilsonGen(0), false)
})

test('실손은 입원 한도와 통원 한도를 더하지 않는다 — 5,030만이 아니라 5,000만', () => {
  const cells = [{ amountManwon: 5000 }, { amountManwon: 25 }, { amountManwon: 5 }]
  assert.equal(t.categoryAmount('실손의료비', cells), 5000)
  assert.equal(t.categoryAmount('사망', cells), 5030)
  assert.equal(t.categoryAmount('실손의료비', []), 0)
})
