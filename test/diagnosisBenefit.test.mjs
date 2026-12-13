import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/commercial/diagnosisBenefit.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-dx-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)
const L = (label, c) => m.classifyDiagnosis(label, c).label
const it = (category, label, amountManwon) => ({ category, label, amountManwon })

test('진단비·항암치료 담보명을 종류별로 분류한다 (실제 담보명)', () => {
  assert.equal(L('암진단비(유사암 제외)(감액없음)(맞춤고지)(갱신형)', '암진단'), '암 진단비 (유사암 제외)')
  assert.equal(L('(건강고지)일반암진단비(갱신형)', '암진단'), '암 진단비 (유사암 제외)')
  assert.equal(L('고액암진단비(갱신형)', '암진단'), '고액암 진단비')
  assert.equal(L('유방암진단비(갱신형)', '암진단'), '유방암진단비')
  assert.equal(L('유사암진단비(감액없음)(맞춤고지)(갱신형)', '유사암'), '유사암 진단비')
  assert.equal(L('[건강]유사암진단 납입지원', '유사암'), '유사암진단 납입지원')
  assert.equal(L('갑상선암및기타피부암직접치료보장특약ⅡAC(무배당)', '유사암'), '갑상선암및기타피부암직접치료보장특약ⅡAC')
  assert.equal(L('(건강고지)뇌혈관질환진단비(갱신형)', '뇌혈관진단'), '뇌혈관질환 진단비')
  assert.equal(L('뇌졸중진단비(갱신형)', '뇌혈관진단'), '뇌졸중 진단비')
  assert.equal(L('뇌출혈진단비', '뇌혈관진단'), '뇌출혈 진단비')
  // 치료비·조건부 담보는 대표 줄에 넣지 않는다
  assert.equal(L('(건강고지)순환계질환(3-5종)주요치료비Ⅱ(혈전용해치료시)(뇌혈관질환)(연간1회한)(갱신형)', '뇌혈관진단'), '순환계질환(3-5종)주요치료비Ⅱ(혈전용해치료시)(뇌혈관질환)')
  assert.equal(L('(건강고지)허혈심장질환진단비(갱신형)', '심장진단'), '허혈성심장질환 진단비')
  assert.equal(L('급성심근경색증진단비(갱신형)', '심장진단'), '급성심근경색 진단비')
  assert.equal(L('부정맥질환(Ⅰ49)진단비(감액없음)(맞춤고지)(갱신형)', '심장진단'), '부정맥 진단비')
  assert.equal(L('심혈관질환(특정Ⅰ)진단비(갱신형)', '심장진단'), '심혈관질환(특정Ⅰ)진단비')
  assert.equal(L('표적항암약물허가치료비(최초1회한)Ⅱ(맞춤고지)(갱신형)', '항암치료'), '표적항암약물 치료비')
  assert.equal(L('비급여 표적항암약물허가치료비(최초1회한)Ⅱ(맞춤고지)(갱신형)', '항암치료'), '표적항암약물 치료비 (비급여)')
  assert.equal(L('표적항암방사선치료비(항암양성자방사선)(최초1회한)Ⅱ(맞춤고지)(갱신형)', '항암치료'), '항암 양성자방사선 치료비')
  assert.equal(L('표적항암방사선치료비(항암세기조절방사선)(최초1회한)Ⅱ(맞춤고지)(갱신형)', '항암치료'), '항암 세기조절방사선 치료비')
  assert.equal(L('항암중입자방사선치료비(최초1회한)(감액없음)(맞춤고지)(갱신형)', '항암치료'), '항암 중입자방사선 치료비')
  assert.equal(L('항암방사선치료비(맞춤고지)(갱신형)', '항암치료'), '항암방사선 치료비')
  assert.equal(L('항암약물치료비(맞춤고지)(갱신형)', '항암치료'), '항암약물 치료비')
  assert.equal(L('카티(CAR-T)항암약물허가치료비(연간1회한)(감액없음)(맞춤고지)(갱신형)', '항암치료'), '카티(CAR-T) 항암치료비')
  // 부위 한정 항암방사선은 일반 항암방사선과 다른 줄
  assert.notEqual(L('항암방사선치료비(여성생식기관련(자궁,난소,외음,질,태반)암)(맞춤고지)(갱신형)', '항암치료'), '항암방사선 치료비')
})

test('종류별로만 묶는다 — 뇌혈관질환 4천 + 혈전용해 1천을 더하지 않는다', () => {
  const db = [it('뇌혈관진단', '(건강고지)뇌혈관질환진단비(갱신형)', 4000), it('뇌혈관진단', '(건강고지)순환계질환(3-5종)주요치료비Ⅱ(혈전용해치료시)(뇌혈관질환)(연간1회한)(갱신형)', 1000), it('심장진단', '(건강고지)허혈심장질환진단비(갱신형)', 4000)]
  const kb = [it('암진단', '암진단비(유사암 제외)(감액없음)(맞춤고지)(갱신형)', 7000), it('유사암', '유사암진단비(감액없음)(맞춤고지)(갱신형)', 1400), it('뇌혈관진단', '뇌혈관질환진단비(맞춤고지)(갱신형)', 2000), it('심장진단', '부정맥질환(Ⅰ49)진단비(감액없음)(맞춤고지)(갱신형)', 1500)]
  const rows = m.buildDiagnosisRows([db, kb])
  const by = Object.fromEntries(rows.map((r) => [r.label, r.values]))
  assert.deepEqual(by['뇌혈관질환 진단비'], [4000, 2000])
  assert.deepEqual(by['암 진단비 (유사암 제외)'], [0, 7000])
  assert.deepEqual(by['허혈성심장질환 진단비'], [4000, 0])
  assert.deepEqual(by['부정맥 진단비'], [0, 1500])
  const labels = rows.map((r) => r.label)
  assert.ok(labels.indexOf('암 진단비 (유사암 제외)') < labels.indexOf('유사암 진단비'))
  assert.ok(labels.indexOf('유사암 진단비') < labels.indexOf('뇌혈관질환 진단비'))
  assert.ok(labels.indexOf('뇌혈관질환 진단비') < labels.indexOf('허혈성심장질환 진단비'))
})
