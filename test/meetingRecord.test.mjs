/**
 * 만남 기록 — 기록 여부 판단, 이번 달 요약, DB별 만남 목록, 다음 단계.
 * 실행: node --test test/meetingRecord.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const out = await build({ entryPoints: [resolve('src/renderer/src/services/meeting/meetingRecord.ts')], bundle: true, format: 'esm', write: false, platform: 'node', logLevel: 'silent' })
const dir = resolve('node_modules/.cache/sj-test')
await mkdir(dir, { recursive: true })
const file = join(dir, `meetingRecord-${process.pid}.mjs`)
await writeFile(file, out.outputFiles[0].text, 'utf8')
const m = await import(file)
await rm(file, { force: true })

const NOW = Date.parse('2026-12-16T12:00:00+09:00')
const ev = (o) => ({ id: 'e', type: 'meeting-1', status: 'planned', startsAt: '2026-12-10T10:00:00+09:00', ...o })

test('기록: 새 기록이 우선, 예전 완료 메모도 기록으로 보되 약속 메모는 제외', () => {
  assert.equal(m.recordNoteOf(ev({ status: 'done', resultNote: '보장분석 설명', memo: 'DB 상담 약속 (평일 오후 희망)' })), '보장분석 설명')
  assert.equal(m.recordNoteOf(ev({ status: 'done', memo: '실손만 있어서 암보험 제안' })), '실손만 있어서 암보험 제안')
  assert.equal(m.recordNoteOf(ev({ status: 'done', memo: 'DB 상담 약속 (평일 오후 희망)\n연락처 010' })), '')
  assert.equal(m.recordNoteOf(ev({ status: 'planned', memo: '준비물: 증권' })), '')
})

test('기록 안 쓴 만남: 시간이 지난 만남만, 취소·개인일정·기록한 것은 제외', () => {
  assert.equal(m.needsRecord(ev({}), NOW), true)
  assert.equal(m.needsRecord(ev({ startsAt: '2026-12-20T10:00:00+09:00' }), NOW), false)
  assert.equal(m.needsRecord(ev({ status: 'cancelled' }), NOW), false)
  assert.equal(m.needsRecord(ev({ type: 'personal' }), NOW), false)
  assert.equal(m.needsRecord(ev({ status: 'done', resultNote: '설명함' }), NOW), false)
  assert.equal(m.needsRecord(ev({ status: 'done' }), NOW), true)
  const list = m.unrecorded([ev({ id: 'a', startsAt: '2026-12-01T10:00:00+09:00' }), ev({ id: 'b' }), ev({ id: 'old', startsAt: '2026-06-01T10:00:00+09:00' })], NOW)
  assert.deepEqual(list.map((e) => e.id), ['b', 'a'])
})

test('이번 달 요약: 종류별 건수 · 기록한 건수', () => {
  const s = m.monthSummary(
    [ev({ type: 'ap' }), ev({ type: 'ap', status: 'done', resultNote: 'x' }), ev({}), ev({ type: 'meeting-2', status: 'cancelled' }), ev({ type: 'personal' }), ev({ startsAt: '2026-11-30T10:00:00+09:00' })],
    '2026-12'
  )
  assert.equal(s.total, 3)
  assert.equal(s.recorded, 1)
  assert.equal(s.byType.find((t) => t.type === 'ap').count, 2)
  assert.equal(s.byType.find((t) => t.type === 'meeting-1').count, 1)
  assert.equal(s.byType.find((t) => t.type === 'meeting-2').count, 0)
})

test('DB별 만남 목록은 최근 것부터, 다음 단계는 AP→1차→2차→…', () => {
  const list = m.leadTimeline([ev({ id: 'a', leadId: 'L', startsAt: '2026-12-01T10:00:00+09:00' }), ev({ id: 'b', leadId: 'L' }), ev({ id: 'c', leadId: 'X' }), ev({ id: 'd', leadId: 'L', status: 'cancelled' })], 'L')
  assert.deepEqual(list.map((e) => e.id), ['b', 'a'])
  assert.equal(m.nextMeetingType('ap'), 'meeting-1')
  assert.equal(m.nextMeetingType('meeting-1'), 'meeting-2')
  assert.equal(m.nextMeetingType('delivery'), 'delivery')
  assert.equal(m.toMeetingType('meeting'), 'meeting-1')
  assert.equal(m.appendPhrase('', '증권 수령'), '증권 수령')
  assert.equal(m.appendPhrase('보장분석 설명', '증권 수령'), '보장분석 설명\n증권 수령')
  assert.equal(m.appendPhrase('증권 수령', '증권 수령'), '증권 수령')
})
