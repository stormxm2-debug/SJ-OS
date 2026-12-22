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

test('간병인은 "간병인사용 일당"만 인식한다 (메리츠·롯데 실제 담보명)', () => {
  const d = (label, n, text) => ({ label, amountManwon: n, amountText: text })
  // 일시금 간병인비용지원 — 하루 금액이 아니다
  assert.equal(m.parseDailyItem(d('질병입원간병인비용지원(간병인비용200만원이상)(요양병원제외)', 100, '1백만원')), null)
  assert.equal(m.parseDailyItem(d('일반상해입원간병인비용지원(간병인비용1,000만원이상)(요양병원제외)', 150, '1백50만원')), null)
  assert.equal(m.parseDailyItem(d('(20년갱신)갱신형간병인지원 요양성특정질병입원일당(Ⅰ)(181일이상)(요양병원)', 1, '간병인지원 또는 1만원')), null)
  // 간병인사용 일당
  const a = m.parseDailyItem(d('간병인사용질병입원일당(plus)(1일이상180일한도)(요양병원제외)', 15, '15만원/일'))
  assert.equal(a.kind, 'caregiver'); assert.deepEqual(a.causes, ['질병']); assert.ok(!a.hospitals.includes('요양병원')); assert.equal(a.late, false)
  const b = m.parseDailyItem(d('간병인사용일반상해입원일당(plus)(181일이상)(요양,정신,한방병원제외)', 15, '15만원/일'))
  assert.equal(b.kind, 'caregiver'); assert.equal(b.late, true); assert.deepEqual(b.hospitals, ['일반 병·의원', '종합병원', '상급종합병원'])
  const c = m.parseDailyItem(d('간병인사용 질병입원비Ⅱ(상급종합병원)(1일-180일)', 5, '5만원/일'))
  assert.equal(c.kind, 'caregiver'); assert.deepEqual(c.hospitals, ['상급종합병원'])
  // 간호·간병통합서비스는 그대로 인식 — 가운데점·'통합간호' 표기도 같게 (삼성 '간호·간병통합서비스' 등)
  assert.equal(m.parseDailyItem(d('간호·간병통합서비스사용질병입원일당(1일이상180일한도)', 7, '7만원/일')).kind, 'integrated')
  assert.equal(m.parseDailyItem(d('통합간호간병서비스 질병입원일당(1-180일)', 7, '7만원/일')).kind, 'integrated')
  assert.equal(m.parseDailyItem(d('[건강](체증형)질병 입원 간호·간병통합서비스 사용일당(1일이상)', 3, '3만원/일')).kind, 'integrated')
  // 메리츠 병실 담보
  const r = m.parseDailyItem(d('상급병실(1인실) 상급종합병원질병입원일당(1일이상10일한도)', 11, '11만원/일'))
  assert.equal(r.kind, 'room1'); assert.deepEqual(r.hospitals, ['상급종합병원'])
  assert.equal(m.parseDailyItem(d('2-3인실종합병원일반상해입원일당(1일이상30일한도)', 3, '3만원/일')).kind, 'room23')

  // 메리츠 한 건 전체: 질병으로 일반 병원 입원 + 간병인 = 기본 2 + 간병인사용 15 (비용지원 100은 제외)
  const t = m.buildDailyTable([
    d('질병입원일당(1일이상)(건강가입)', 2, '2만원/일'),
    d('간병인사용질병입원일당(plus)(1일이상180일한도)(요양병원제외)', 15, '15만원/일'),
    d('간병인사용질병입원일당(1일이상180일한도)(요양병원)', 5, '5만원/일'),
    d('질병입원간병인비용지원(간병인비용200만원이상)(요양병원제외)', 100, '1백만원'),
    d('질병입원간병인비용지원(간병인비용500만원이상)(요양병원제외)', 100, '1백만원')
  ])
  assert.equal(t['질병']['일반 병·의원'].base, 2); assert.equal(t['질병']['일반 병·의원'].caregiver, 15)
  assert.equal(t['질병']['요양병원'].caregiver, 5)
})

test('간병인만 따로 보는 표 — 병원별 줄, 같은 금액 병원은 한 줄로, 181일 이후는 무시', () => {
  const d = (label, n) => ({ label, amountManwon: n, amountText: `${n}만원/일` })
  // 메리츠 실제 담보명
  const meritz = m.buildDailyTable([
    d('간병인사용질병입원일당(plus)(1일이상180일한도)(요양병원제외)', 15),
    d('간병인사용질병입원일당(1일이상180일한도)(요양병원)', 5),
    d('간병인사용질병입원일당(plus)(181일이상)(요양,정신,한방병원제외)', 15),
    d('간호·간병통합서비스사용질병입원일당(1일이상180일한도)', 7),
    d('간호·간병통합서비스사용질병입원일당(181일이상)(요양,정신,한방병원제외)', 7),
    d('질병입원간병인비용지원(간병인비용200만원이상)(요양병원제외)', 100)
  ])
  const kb = m.buildDailyTable([d('간병인사용 질병입원일당Ⅱ(요양병원 제외, 1-180일)(맞춤고지)', 10), d('간병인사용질병입원일당(1일이상)(요양병원)(맞춤고지)', 5)])
  const rows = m.buildCareRows([meritz, kb], '질병')
  const by = Object.fromEntries(rows.map((r) => [`${r.cause}|${r.label}`, r.values]))
  assert.deepEqual(by['caregiver|일반·종합·상급종합·한방 병원'], [15, 10])
  assert.deepEqual(by['caregiver|요양병원'], [5, 5])
  assert.deepEqual(by['integrated|모든 병원'], [7, 0])
  // 181일 이후 줄은 만들지 않는다
  assert.ok(rows.every((r) => !r.label.includes('181일')))
  // 일시금 간병인비용지원(100만원)은 어디에도 들어가지 않는다
  assert.ok(rows.every((r) => r.values.every((n) => n < 100)))
  // 상해에는 간병 담보가 없다
  assert.equal(m.buildCareRows([meritz, kb], '상해').length, 0)
  // 필요하면 기간별 줄도 만들 수 있다
  assert.ok(m.buildCareRows([meritz, kb], '질병', true).some((r) => r.label.includes('181일 이후')))
})

test('365일 한도 담보는 181일 이후 구간에도 들어간다', () => {
  const d = (label, n) => ({ label, amountManwon: n, amountText: `${n}만원/일` })
  const kb = m.buildDailyTable([
    d('간병인사용 질병입원일당Ⅱ(요양병원 제외, 1-180일)(맞춤고지)', 10),
    d('간병인사용 질병입원일당Ⅲ(요양/정신/한방병원제외, 1일이상365일한도, 6시간이상)(맞춤고지)', 10)
  ])
  const c = kb['질병']['종합병원']
  assert.equal(c.caregiver, 20); assert.equal(c.lateCaregiver, 10); assert.equal(c.late, 10)
  assert.equal(kb['질병']['한방병원'].caregiver, 10); assert.equal(kb['질병']['한방병원'].lateCaregiver, 0)
  // 180일 한도는 181일 이후에 넣지 않는다
  assert.equal(m.buildDailyTable([d('질병입원일당(1일이상180일한도)', 2)])['질병']['종합병원'].late, 0)
})
