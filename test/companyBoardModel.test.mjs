/**
 * 회사 상황판 계산 시험 — 어떤 시각에 어떤 일이 어느 칸에 있었는지(되돌려 보기), 권한·메뉴 등록.
 * 실행: node --test test/companyBoardModel.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = await mkdtemp(join(tmpdir(), 'sj-board-'))
async function load(src, name) {
  const out = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const file = join(dir, name)
  await writeFile(file, out.outputFiles[0].text)
  return import(file)
}
const m = await load('src/renderer/src/services/company-board/boardModel.ts', 'model.mjs')
const access = await load('src/renderer/src/navigation/roleAccess.ts', 'access.mjs')

const T = (hhmm) => Date.parse(`2026-12-28T${hhmm}:00+09:00`)
const iso = (hhmm) => new Date(T(hhmm)).toISOString()
const job = (id, created, extra = {}) => ({ id, source: 'ceo', title: id, command: id, kind: 'make', stage: 'done', track: 'team', currentAgent: null, currentNote: null, error: null, createdAt: iso(created), finishedAt: null, ...extra })
const st = (jobId, hhmm, stage) => ({ jobId, at: iso(hhmm), kind: 'stage', stage, agent: null, note: null })

const JOBS = [job('a', '09:00'), job('b', '10:00'), job('c', '11:00')]
const EVENTS = [
  st('a', '09:00', 'intake'), st('a', '09:01', 'asking'), st('a', '09:10', 'planning'), st('a', '09:12', 'approval'), st('a', '09:30', 'working'), st('a', '09:40', 'done'),
  { jobId: 'a', at: iso('09:35'), kind: 'work', stage: 'working', agent: 'writer', note: null },
  st('b', '10:00', 'intake'), st('b', '10:01', 'planning'), st('b', '10:03', 'failed'),
  st('c', '11:00', 'intake'), st('c', '11:02', 'asking'), st('c', '11:05', 'stopped')
]
const at = (hhmm) => {
  const b = m.aiBoardAt(JOBS, m.eventsByJob(EVENTS), T(hhmm))
  return Object.fromEntries(Object.entries(b).filter(([, v]) => v.length).map(([k, v]) => [k, v.map((p) => p.job.id)]))
}

test('되돌려 보기: 시각을 옮기면 일이 그때 있던 칸에 보인다', () => {
  assert.deepEqual(at('08:59'), {})
  assert.deepEqual(at('09:05'), { asking: ['a'] })
  assert.deepEqual(at('09:20'), { approval: ['a'] })
  assert.deepEqual(at('09:36'), { working: ['a'] })
  assert.deepEqual(at('10:02'), { planning: ['b'], done: ['a'] })
})
test('실패한 일은 막힌 칸에 남고, 대표가 멈춘 일은 사라진다', () => {
  assert.deepEqual(at('10:30'), { planning: ['b'], done: ['a'] })
  const p = m.placeJob(JOBS[1], m.eventsByJob(EVENTS).get('b'), T('10:30'))
  assert.equal(p.stage, 'failed'); assert.equal(p.since, T('10:03'))
  assert.deepEqual(at('11:03').asking, ['c'])
  assert.equal(at('11:30').asking, undefined)
})
test('직원 줄: 지난 일과 남은 약속을 나누고 금액은 지난 것만 더한다', () => {
  const s = (hhmm, stage, kind, amount = null) => ({ at: iso(hhmm), stage, kind, staff: '김설계', label: '김○수', amount, refId: hhmm + kind })
  const b = m.staffBoardAt([s('09:00', 'db', 'assigned'), s('14:00', 'meet', 'meeting-1'), s('16:00', 'meet', 'ap'), s('10:00', 'contract', 'sale', 50000), s('18:00', 'contract', 'sale', 70000), s('09:00', '없는칸', 'x')], T('15:00'))
  assert.equal(b.db.passed.length, 1)
  assert.deepEqual([b.meet.passed.length, b.meet.upcoming.length], [1, 1])
  assert.equal(b.contract.amount, 50000)
})
test('하루는 한국 시간 자정으로 나눈다', () => {
  const d = m.kstDay(Date.parse('2026-12-28T15:30:00Z')) // 한국 29일 00:30
  assert.equal(m.kstDateText(d.from), '2026-12-29'); assert.equal(m.kstTimeText(d.from), '00:00'); assert.equal(d.to - d.from, 86_400_000)
  assert.equal(m.kstDateText(m.kstDay(T('08:00'), -1).from), '2026-12-27')
  assert.deepEqual(m.kstDate('2026-12-28'), m.kstDay(T('12:00')))
  assert.equal(m.kstDate('엉뚱한값'), null)
})
test('재생 구간은 움직임이 있던 시각만, 없으면 재생할 수 없다', () => {
  const { from } = m.kstDay(T('12:00'))
  assert.deepEqual(m.playWindow(EVENTS, [], from, T('12:00')), { start: T('08:55'), stop: T('11:10') })
  assert.equal(m.playWindow([], [], from, T('12:00')), null)
  const bins = m.activityBins(EVENTS, [], from, from + 86_400_000)
  assert.equal(bins.length, 48)
  assert.deepEqual([bins[18], bins[19], bins[20], bins[22]], [4, 2, 3, 3])
})
test('지난 시간 표시', () => {
  assert.deepEqual([0, 12, 200, 3000].map((n) => m.agoText(0, n * 60_000)), ['방금', '12분', '3시간', '2일'])
})
test('권한: 대표·관리자만 연다', () => {
  assert.deepEqual(['owner', 'admin', 'back-office', 'team-leader', 'fc'].map((r) => access.canAccessRoute(r, 'company-board')), [true, true, false, false, false])
})
