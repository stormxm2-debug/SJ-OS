import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const bundle = async (entry) => {
  const out = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-fx-')), file = join(dir, 'm.mjs')
  await writeFile(file, out.outputFiles[0].text)
  return import(file)
}
const f = await bundle('src/renderer/src/services/commercial/fractureBenefit.ts')
const s = await bundle('src/renderer/src/services/commercial/surgeryBenefit.ts')
const it = (label, amountManwon) => ({ label, amountManwon })

test('상해골절 담보명을 종류별로 분류한다 (DB·KB 실제 담보명)', () => {
  assert.equal(f.classifyFracture('(건강고지)골절진단비(치아포함)(갱신형)').label, '골절 진단비')
  assert.equal(f.classifyFracture('골절진단비Ⅱ(치아파절제외)(맞춤고지)(갱신형)').key, f.classifyFracture('(건강고지)골절진단비(치아포함)(갱신형)').key)
  assert.equal(f.classifyFracture('(건강고지)5대골절진단비(갱신형)').label, '5대 골절 진단비')
  assert.equal(f.classifyFracture('(건강고지)골절수술비(동일사고당1회지급)(갱신형)').label, '골절 수술비')
  assert.equal(f.classifyFracture('(건강고지)골절철심제거수술비(연간1회한)(갱신형)').label, '골절 철심제거 수술비')
  assert.equal(f.classifyFracture('(건강고지)깁스치료비(상해,질병)(갱신형)').label, '깁스치료비')
  assert.equal(f.classifyFracture('(건강고지)화상치료비(화상진단)(갱신형)').label, '화상 진단비')
  assert.equal(f.classifyFracture('화상진단비(맞춤고지)(갱신형)').key, f.classifyFracture('(건강고지)화상치료비(화상진단)(갱신형)').key)
  assert.equal(f.classifyFracture('(건강고지)화상치료비(화상수술)(동일사고당1회지급)(갱신형)').label, '화상 수술비')
  assert.equal(f.classifyFracture('(건강고지)화상치료비(중대한화상및부식진단)(갱신형)').label, '중대한 화상·부식 진단비')
  assert.equal(f.classifyFracture('(건강고지)창상봉합술치료비(안면부)(1일1회한,연간3회한)(갱신형)').label, '창상봉합술 (안면부)')
  assert.equal(f.classifyFracture('(건강고지)창상봉합술치료비(1일1회한,연간3회한)(갱신형)').label, '창상봉합술')
})

test('종류별로만 묶는다 — 골절진단 50 + 중대한화상 2000 을 더하지 않는다', () => {
  const db = [it('(건강고지)골절진단비(치아포함)(갱신형)', 50), it('(건강고지)5대골절진단비(갱신형)', 100), it('(건강고지)화상치료비(중대한화상및부식진단)(갱신형)', 2000), it('(건강고지)화상치료비(화상진단)(갱신형)', 50), it('(건강고지)깁스치료비(상해,질병)(갱신형)', 50)]
  const kb = [it('골절진단비Ⅱ(치아파절제외)(맞춤고지)(갱신형)', 50), it('5대골절진단비(맞춤고지)(갱신형)', 100), it('화상진단비(맞춤고지)(갱신형)', 50), it('깁스치료비(갱신형)', 50)]
  const rows = s.buildSplitRows([db, kb], f.classifyFracture)
  const by = Object.fromEntries(rows.map((r) => [r.label, r.values]))
  assert.deepEqual(by['골절 진단비'], [50, 50])
  assert.deepEqual(by['5대 골절 진단비'], [100, 100])
  assert.deepEqual(by['중대한 화상·부식 진단비'], [2000, 0])
  assert.deepEqual(by['화상 진단비'], [50, 50])
  const labels = rows.map((r) => r.label)
  assert.ok(labels.indexOf('골절 진단비') < labels.indexOf('5대 골절 진단비'))
  assert.ok(labels.indexOf('깁스치료비') < labels.indexOf('화상 진단비'))
})
