import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/commercial/hospitalDailyBenefit.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-hd-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)
const it = (label, amountManwon) => ({ label, amountManwon, amountText: `${amountManwon}만원` })

test('담보명에서 병원·원인·종류를 읽는다', () => {
  const a = m.parseDailyItem(it('(건강고지)질병입원일당(상급종합병원)(1인실)(특실포함)(1일이상30일한도)', 10))
  assert.deepEqual(a.hospitals, ['상급종합병원']); assert.deepEqual(a.causes, ['질병']); assert.equal(a.kind, 'room1')
  const b = m.parseDailyItem(it('(건강고지)상해입원일당(종합병원)(2,3인실)(1일이상30일한도)', 5))
  assert.deepEqual(b.hospitals, ['종합병원', '상급종합병원']); assert.equal(b.kind, 'room23'); assert.deepEqual(b.causes, ['상해'])
  const c = m.parseDailyItem(it('(건강고지)간병인사용질병입원일당(요양병원제외)(1일당8시간이상)(1일이상180일한도)', 20))
  assert.equal(c.kind, 'caregiver'); assert.ok(!c.hospitals.includes('요양병원')); assert.ok(c.hospitals.includes('한방병원')); assert.equal(c.late, false)
  const d = m.parseDailyItem(it('간병인사용 상해입원일당Ⅲ(요양/정신/한방병원제외, 1일이상365일한도, 6시간이상)(맞춤고지)', 15))
  assert.deepEqual(d.hospitals, ['일반 병·의원', '종합병원', '상급종합병원'])
  const e = m.parseDailyItem(it('(건강고지)간병인사용상해입원일당(요양병원)(1일이상180일한도)', 5))
  assert.deepEqual(e.hospitals, ['요양병원'])
  const f = m.parseDailyItem(it('간호간병통합서비스 상해질병입원일당(요양/정신/한방병원제외,181일이상)(맞춤고지)', 7))
  assert.equal(f.kind, 'integrated'); assert.equal(f.late, true); assert.deepEqual(f.causes, ['질병', '상해'])
  assert.equal(m.parseDailyItem(it('종합병원질병입원일당(상급병실(1인실),1일이상30일한도)(맞춤고지)', 10)).kind, 'room1')
  assert.equal(m.parseDailyItem(it('상해중환자실입원일당(1일이상180일한도)', 10)).kind, 'icu')
  assert.equal(m.parseDailyItem({ label: '입원위로금', amountManwon: 100, amountText: '100만원' }), null)
})

test('병원별 하루 금액 — 한꺼번에 더하지 않는다', () => {
  const t = m.buildDailyTable([
    it('질병입원일당(1일이상180일한도)', 2),
    it('질병입원일당(종합병원)(1인실)', 10),
    it('질병입원일당(상급종합병원)(1인실)', 10),
    it('질병입원일당(종합병원)(2,3인실)', 5),
    it('질병입원일당(상급종합병원)(2,3인실)', 2),
    it('간병인사용질병입원일당(요양병원)', 5),
    it('간병인사용질병입원일당(요양병원제외)', 20),
    it('간호간병통합서비스사용질병입원일당', 7),
    it('간병인사용질병입원일당(요양,정신및한방병원제외)(181일이상)', 10),
    it('상해입원일당', 3)
  ])
  const d = t['질병']
  assert.equal(d['일반 병·의원'].base, 2); assert.equal(d['일반 병·의원'].room1, 0); assert.equal(d['일반 병·의원'].caregiver, 20)
  assert.equal(d['종합병원'].room1, 10); assert.equal(d['종합병원'].room23, 5)
  assert.equal(d['상급종합병원'].room1, 20); assert.equal(d['상급종합병원'].room23, 7)
  assert.equal(d['상급종합병원'].max, 2 + 20 + 20)
  assert.equal(d['요양병원'].caregiver, 5); assert.equal(d['요양병원'].max, 2 + 7)
  assert.equal(d['한방병원'].caregiver, 20); assert.equal(d['한방병원'].late, 0)
  assert.equal(d['종합병원'].late, 10)
  assert.equal(t['상해']['종합병원'].base, 3); assert.equal(t['상해']['종합병원'].room1, 0)
  assert.equal(m.hasDailyData(t), true); assert.equal(m.hasDailyData(m.buildDailyTable([])), false)
})

test('생명보험사 표기(일당 글자 없음)도 읽고, 일시금은 뺀다', () => {
  const a = m.parseDailyItem(it('(무)간병인사용입원특약(요양병원제외)', 15))
  assert.equal(a.kind, 'caregiver'); assert.deepEqual(a.causes, ['질병', '상해']); assert.ok(!a.hospitals.includes('요양병원'))
  assert.equal(m.parseDailyItem(it('질병입원급여금', 3)).kind, 'base')
  assert.equal(m.parseDailyItem(it('입원위로금', 50)), null)
  assert.equal(m.parseDailyItem(it('입원수술비', 30)), null)
  assert.equal(m.unparsedDailyItems([it('입원위로금', 50), it('질병입원일당', 2)]).length, 1)
})

test('선택한 회사 합계 — 칸별로 더한다', () => {
  const a = m.buildDailyTable([it('질병입원일당', 2), it('질병입원일당(종합병원)(1인실)', 10)])
  const b = m.buildDailyTable([it('질병입원일당', 3), it('간병인사용질병입원일당', 15)])
  const t = m.sumDailyTables([a, b])
  assert.equal(t['질병']['종합병원'].base, 5); assert.equal(t['질병']['종합병원'].room1, 10); assert.equal(t['질병']['종합병원'].caregiver, 15)
  assert.equal(t['질병']['종합병원'].max, 30); assert.equal(t['질병']['요양병원'].base, 5)
})

test('자동차·교통사고 한정 입원일당은 일반 입원 표에서 뺀다', () => {
  assert.equal(m.parseDailyItem(it('자동차사고입원일당(1-14급,1일이상180일한도)', 7)), null)
  assert.equal(m.unparsedDailyItems([it('자동차사고입원일당(1-14급,1일이상180일한도)', 7)]).length, 1)
  assert.equal(m.parseDailyItem(it('상해입원일당(1일이상180일한도)', 3)).kind, 'base')
})
