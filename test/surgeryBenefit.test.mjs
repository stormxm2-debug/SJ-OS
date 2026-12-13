import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/commercial/surgeryBenefit.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-sg-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)
const it = (label, amountManwon) => ({ label, amountManwon })

test('수술비 담보명을 종류별로 분류한다 (DB·KB 실제 담보명)', () => {
  assert.equal(m.classifySurgery('(건강고지)상해1-5종수술비Ⅱ(1종)(동일사고당1회지급)(갱신형)').label, '상해 1종 수술비')
  assert.equal(m.classifySurgery('(건강고지)상해1-5종수술비Ⅱ(5종)(동일사고당1회지급)(갱신형)').label, '상해 5종 수술비')
  assert.equal(m.classifySurgery('상해1~5종수술비(매회지급)(맞춤고지)(갱신형)_3종').label, '상해 3종 수술비')
  assert.equal(m.classifySurgery('(건강고지)질병통합치료비(실속형)(4종수술)(동일질병당1회지급)(갱신형)').label, '질병 4종 수술비')
  assert.equal(m.classifySurgery('116대질병수술비Ⅲ(감액없음)(맞춤고지)(갱신형)').label, '116대 질병수술비 Ⅲ')
  assert.equal(m.classifySurgery('(건강고지)질병수술비(매회지급)(갱신형)').label, '질병수술비')
  assert.equal(m.classifySurgery('질병수술비(맞춤고지)(갱신형)').key, m.classifySurgery('(건강고지)질병수술비(매회지급)(갱신형)').key)
  assert.equal(m.classifySurgery('(건강고지)상해수술비(상급종합병원)(동일사고당1회지급)(갱신형)').label, '상해수술비 (상급종합병원 추가)')
  // 범위 표기(3-5종)는 종으로 읽지 않는다
  assert.equal(m.classifySurgery('(건강고지)순환계질환(3-5종)주요치료비Ⅱ(수술시)(매회지급)(갱신형)').label, '순환계질환(3-5종)주요치료비Ⅱ(수술시)')
  // "5대혈관" 은 N대 수술비가 아니다
  assert.equal(m.classifySurgery('(건강고지)주요심,뇌,5대혈관및양성뇌종양수술비(갱신형)').label, '주요심,뇌,5대혈관및양성뇌종양수술비')
  assert.equal(m.classifySurgery('골절수술비(맞춤고지)(갱신형)').cause, '상해')
})

test('종류별로만 묶고 서로 다른 종류는 더하지 않는다', () => {
  const db = [it('(건강고지)질병수술비(매회지급)(갱신형)', 30), it('(건강고지)상해1-5종수술비Ⅱ(1종)(동일사고당1회지급)(갱신형)', 20), it('(건강고지)상해1-5종수술비Ⅱ(5종)(동일사고당1회지급)(갱신형)', 1000), it('(건강고지)상해수술비(동일사고당1회지급)(갱신형)', 50)]
  const kb = [it('질병수술비(맞춤고지)(갱신형)', 30), it('116대질병수술비Ⅰ(감액없음)(맞춤고지)(갱신형)', 500), it('116대질병수술비Ⅵ(감액없음)(맞춤고지)(갱신형)', 30), it('상해1~5종수술비(매회지급)(맞춤고지)(갱신형)_1종', 20), it('상해1~5종수술비(매회지급)(맞춤고지)(갱신형)_5종', 1000), it('상해수술비(맞춤고지)(갱신형)', 100)]
  const rows = m.buildSurgeryRows([db, kb])
  const by = Object.fromEntries(rows.map((r) => [r.label, r.values]))
  assert.deepEqual(by['질병수술비'], [30, 30])
  assert.deepEqual(by['116대 질병수술비 Ⅰ'], [0, 500])
  assert.deepEqual(by['116대 질병수술비 Ⅵ'], [0, 30])
  assert.deepEqual(by['상해수술비'], [50, 100])
  assert.deepEqual(by['상해 1종 수술비'], [20, 20])
  assert.deepEqual(by['상해 5종 수술비'], [1000, 1000])
  // 순서: 질병 → 상해, 그 안에서 일반 → 종 → N대
  const labels = rows.map((r) => r.label)
  assert.ok(labels.indexOf('질병수술비') < labels.indexOf('116대 질병수술비 Ⅰ'))
  assert.ok(labels.indexOf('116대 질병수술비 Ⅵ') < labels.indexOf('상해수술비'))
  assert.ok(labels.indexOf('상해수술비') < labels.indexOf('상해 1종 수술비'))
  assert.ok(labels.indexOf('상해 1종 수술비') < labels.indexOf('상해 5종 수술비'))
})
