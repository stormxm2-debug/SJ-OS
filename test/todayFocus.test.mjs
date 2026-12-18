import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function load(src) {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-focus-')), file = join(dir, 'm.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(file)
}
const f = await load('src/renderer/src/services/home/todayFocus.ts')

const now = new Date(2026, 11, 18, 12, 40).getTime()
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const events = [
  { id: 'a', startsAt: at(18, 9, 30), status: 'done' },
  { id: 'b', startsAt: at(18, 10, 30), status: 'done' },
  { id: 'c', startsAt: at(18, 14, 0), status: 'planned' },
  { id: 'd', startsAt: at(18, 15, 0), status: 'planned' },
  { id: 'x', startsAt: at(18, 16, 0), status: 'cancelled' },
  { id: 'e', startsAt: at(19, 10, 0), status: 'planned' }
]

test('todayProgress: 오늘 일정만, 취소 제외', () => {
  assert.deepEqual(f.todayProgress(events, now), { total: 4, done: 2 })
})

test('nextEvent: 지금 이후 가장 가까운 미완료 일정', () => {
  assert.equal(f.nextEvent(events, now).id, 'c')
  // 오늘 것이 다 끝나면 내일 것
  const late = new Date(2026, 11, 18, 20, 0).getTime()
  assert.equal(f.nextEvent(events, late).id, 'e')
  assert.equal(f.nextEvent([{ id: 'a', startsAt: at(18, 9), status: 'done' }], now), null)
})

test('nextEvent: 방금(30분 이내) 시작한 일정은 아직 다음 일정으로 본다', () => {
  const t = new Date(2026, 11, 18, 14, 20).getTime()
  assert.equal(f.nextEvent(events, t).id, 'c')
  const t2 = new Date(2026, 11, 18, 14, 40).getTime()
  assert.equal(f.nextEvent(events, t2).id, 'd')
})

test('untilLabel: 남은 시간 표현', () => {
  assert.equal(f.untilLabel(at(18, 14, 0), now), '1시간 20분 뒤')
  assert.equal(f.untilLabel(at(18, 13, 0), now), '20분 뒤')
  assert.equal(f.untilLabel(at(18, 14, 40), now), '2시간 뒤')
  assert.equal(f.untilLabel(at(18, 12, 45), now), '곧')
  assert.equal(f.untilLabel(at(18, 12, 30), now), '지금')
  assert.equal(f.untilLabel(at(19, 10, 0), now), '내일')
  assert.equal(f.untilLabel(at(20, 10, 0), now), '모레')
  assert.equal(f.untilLabel(at(24, 10, 0), now), '12월 24일')
})

test('headline: 상황별 문장', () => {
  const join = (parts) => parts.map((p) => p.text).join('')
  assert.equal(join(f.headline('대표', { total: 5, done: 2 })), '대표님, 오늘 일정은 5건이고 지금까지 2건 끝냈어요')
  assert.equal(join(f.headline('대표', { total: 0, done: 0 })), '대표님, 오늘 잡힌 일정이 없어요')
  assert.equal(join(f.headline('대표', { total: 3, done: 3 })), '대표님, 오늘 일정 3건을 모두 끝냈어요')
  assert.equal(join(f.headline('', { total: 2, done: 0 })), '오늘 일정은 2건이에요')
})
