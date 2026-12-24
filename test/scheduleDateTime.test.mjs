import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 서머타임(하루 23/25시간) 지역에서도 addDays 가 자정을 유지하는지 검사하기 위해
// 이 테스트 프로세스의 시간대를 DST 가 있는 지역으로 둔다. (테스트 파일별 별도 프로세스)
process.env.TZ = 'America/New_York'

async function load(src) {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-sched-dt-')), file = join(dir, 'm.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(file)
}
const dt = await load('src/renderer/src/services/schedule/scheduleDateTime.ts')

const SRC = 'src/renderer/src/components/schedule/SupabaseScheduleManager.tsx'

// --- 12시간제 시간 라벨 ------------------------------------------------------

test('formatTime12h: 오전/오후와 12시간제 시각 (오후 13:00 같은 표기 없음)', () => {
  assert.equal(dt.formatTime12h('09:00'), '오전 9:00')
  assert.equal(dt.formatTime12h('07:00'), '오전 7:00')
  assert.equal(dt.formatTime12h('10:30'), '오전 10:30')
  assert.equal(dt.formatTime12h('12:00'), '오후 12:00')
  assert.equal(dt.formatTime12h('12:30'), '오후 12:30')
  assert.equal(dt.formatTime12h('13:00'), '오후 1:00')
  assert.equal(dt.formatTime12h('21:00'), '오후 9:00')
  assert.equal(dt.formatTime12h('21:30'), '오후 9:30')
  assert.equal(dt.formatTime12h('23:30'), '오후 11:30')
  assert.equal(dt.formatTime12h('00:00'), '오전 12:00')
})

test('formatTime12h: 07:00~21:30 TIME_CHIPS 전체가 12시간제로 유효', () => {
  for (let h = 7; h <= 21; h++) {
    for (const mm of ['00', '30']) {
      const t = `${String(h).padStart(2, '0')}:${mm}`
      const label = dt.formatTime12h(t)
      const m = /^(오전|오후) (\d{1,2}):(\d{2})$/.exec(label)
      assert.ok(m, `${t} → ${label}`)
      const h12 = Number(m[2])
      assert.ok(h12 >= 1 && h12 <= 12, `${t} → ${label}`)
      assert.equal(mm, m[3])
      const expectedH12 = h % 12 === 0 ? 12 : h % 12
      assert.equal(h12, expectedH12, `${t} → ${label}`)
      assert.equal(m[1], h < 12 ? '오전' : '오후', `${t} → ${label}`)
      if (h > 12) assert.ok(!label.includes(` ${h}:`), `${t} → ${label}`)
    }
  }
})

test('formatTime12h: 형식이 어긋나면 원문 유지', () => {
  assert.equal(dt.formatTime12h(''), '')
  assert.equal(dt.formatTime12h('bad'), 'bad')
  assert.equal(dt.formatTime12h('25:00'), '25:00')
})

// --- addDays / sameDay / ymd 경계 --------------------------------------------

test('addDays: 월말·연말·윤년 경계', () => {
  assert.equal(dt.ymd(dt.addDays(new Date(2026, 0, 31), 1)), '2026-02-01')
  assert.equal(dt.ymd(dt.addDays(new Date(2026, 11, 31), 1)), '2027-01-01')
  assert.equal(dt.ymd(dt.addDays(new Date(2027, 0, 1), -1)), '2026-12-31')
  assert.equal(dt.ymd(dt.addDays(new Date(2024, 1, 28), 1)), '2024-02-29')
  assert.equal(dt.ymd(dt.addDays(new Date(2024, 1, 29), 1)), '2024-03-01')
  assert.equal(dt.ymd(dt.addDays(new Date(2026, 1, 28), 1)), '2026-03-01')
})

test('addDays: 서머타임 전환일에도 자정(00:00) 유지', () => {
  // 2026-03-08 은 미국 동부 DST 시작일(하루 23시간)
  const next = dt.addDays(new Date(2026, 2, 8), 1)
  assert.equal(dt.ymd(next), '2026-03-09')
  assert.equal(next.getHours(), 0)
  assert.equal(next.getMinutes(), 0)
  assert.equal(dt.ymd(dt.addDays(next, -1)), '2026-03-08')
})

test('ymd / sameDay: 자리수 채움, 같은 날 시각 무시', () => {
  assert.equal(dt.ymd(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(dt.ymd(new Date(2026, 11, 24)), '2026-12-24')
  assert.equal(dt.sameDay(new Date(2026, 11, 24, 0, 1), new Date(2026, 11, 24, 23, 59)), true)
  assert.equal(dt.sameDay(new Date(2026, 11, 24, 23, 59), new Date(2026, 11, 25, 0, 0)), false)
})

test('fromDateStr: YYYY-MM-DD 만 로컬 자정으로', () => {
  const d = dt.fromDateStr('2026-12-29')
  assert.ok(d)
  assert.equal(dt.ymd(d), '2026-12-29')
  assert.equal(d.getHours(), 0)
  assert.equal(dt.fromDateStr('2026-12-29T10:00'), null)
  assert.equal(dt.fromDateStr('2026-1-5'), null)
  assert.equal(dt.fromDateStr(''), null)
})

// --- 오늘 / 내일 / 다른 날 판별 ------------------------------------------------

test('dayPreset: 오늘·내일·다른 날 (수정 폼 열기 → 활성 칩 판정)', () => {
  const today = new Date(2026, 11, 24)
  assert.equal(dt.dayPreset(new Date(2026, 11, 24, 0, 0), today), 'today')
  assert.equal(dt.dayPreset(new Date(2026, 11, 24, 23, 59), today), 'today')
  assert.equal(dt.dayPreset(new Date(2026, 11, 25, 13, 0), today), 'tomorrow')
  assert.equal(dt.dayPreset(new Date(2026, 11, 26), today), 'other')
  assert.equal(dt.dayPreset(new Date(2026, 11, 23), today), 'other')
})

test('dayPreset: 월말·연말 경계', () => {
  assert.equal(dt.dayPreset(new Date(2027, 0, 1), new Date(2026, 11, 31)), 'tomorrow')
  assert.equal(dt.dayPreset(new Date(2026, 11, 31), new Date(2026, 11, 31)), 'today')
  assert.equal(dt.dayPreset(new Date(2026, 2, 1), new Date(2026, 1, 28)), 'tomorrow')
  assert.equal(dt.dayPreset(new Date(2024, 1, 29), new Date(2024, 1, 28)), 'tomorrow')
})

test('formatDayChip: 다른 날 칩 표기 (예: 12/29(화))', () => {
  assert.equal(dt.formatDayChip(new Date(2026, 11, 29)), '12/29(화)')
  assert.equal(dt.formatDayChip(new Date(2027, 0, 3)), '1/3(일)')
})

// --- 소스 불변식 --------------------------------------------------------------

test('소스: [날짜] 는 button + showPicker, 숨은 date 입력은 키보드 차단', async () => {
  const src = await readFile(SRC, 'utf8')
  assert.match(src, /<button[^>]*type="button"[^>]*onClick=\{openDatePicker\}/)
  assert.match(src, /showPicker\(\)/)
  assert.match(src, /tabIndex=\{-1\}/)
  assert.match(src, /if \(!dateFallback\) e\.preventDefault\(\)/)
  assert.match(src, /className=\{\s*dateFallback/)
  // 기존 숨은 입력을 감싸던 label 방식 제거
  assert.doesNotMatch(src, /<label className=\{\['relative', stepChip\(other\)\]/)
  assert.doesNotMatch(src, /absolute inset-0 h-full w-full cursor-pointer opacity-0/)
})

test('소스: 시간 옵션은 formatTime12h, 날짜 판정은 dayPreset 사용', async () => {
  const src = await readFile(SRC, 'utf8')
  assert.match(src, /\{formatTime12h\(t\)\}/)
  assert.doesNotMatch(src, /Number\(t\.slice\(0, 2\)\) < 12 \? '오전' : '오후'/)
  assert.match(src, /dayPreset\(form\.day, today\) === 'other'/)
  assert.match(src, /other \? formatDayChip\(form\.day\) : '날짜'/)
})

test('소스: addDays 는 ms 더하기 대신 연·월·일 필드 계산', async () => {
  const helper = await readFile('src/renderer/src/services/schedule/scheduleDateTime.ts', 'utf8')
  assert.match(helper, /new Date\(d\.getFullYear\(\), d\.getMonth\(\), d\.getDate\(\) \+ n\)/)
  assert.doesNotMatch(helper, /new Date\([^)]*getTime\(\) \+ n \* 86400000\)/)
})
