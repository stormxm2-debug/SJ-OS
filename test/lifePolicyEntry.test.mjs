import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const outDir = path.resolve('node_modules/.cache/sj-test')
mkdirSync(outDir, { recursive: true })
const outfile = path.join(outDir, 'lifePolicyEntry.mjs')
await build({ entryPoints: ['src/renderer/src/services/commercial/lifePolicyEntry.ts'], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' })
const { isLifeInsurer, defaultItemsFor, normalizeStart, endDate, buildRegisterCalls, ALARM_PRESETS } = await import(pathToFileURL(outfile).href)

test('생명보험사 구분', () => {
  for (const n of ['삼성생명', '한화생명', '교보생명', '신한라이프', 'KB라이프생명', '라이나생명', '메트라이프']) assert.equal(isLifeInsurer(n), true, n)
  for (const n of ['삼성화재', 'DB손해보험', 'KB손해보험', '현대해상', '메리츠화재', '']) assert.equal(isLifeInsurer(n), false, n)
})

test('가입일 정리: 연월만 있으면 말일 + 확인 표시', () => {
  assert.deepEqual(normalizeStart('2026.11.03'), { date: '2026-11-03', guessed: false })
  assert.deepEqual(normalizeStart('2026년 2월'), { date: '2026-02-28', guessed: true })
  assert.deepEqual(normalizeStart('모름'), { date: '', guessed: false })
  assert.equal(endDate('2026-11-03', 90), '2027-02-01')
})

test('기본 알람: 암·건강 상품만 암 90일', () => {
  assert.equal(defaultItemsFor('무배당 암보험').length, 1)
  assert.equal(defaultItemsFor('변액연금').length, 0)
})

test('등록 묶음: 지난 알람 제외, 같은 보험사·같은 날은 한 묶음, 빠진 값 안내', () => {
  const cancer = ALARM_PRESETS[0]
  const y1 = ALARM_PRESETS[1]
  const rows = [
    { id: '1', on: true, insurer: '삼성생명', productName: '암보험', startDate: '2026-11-01', items: [cancer, y1] },
    { id: '2', on: true, insurer: '삼성생명', productName: '건강보험', startDate: '2026-11-01', items: [cancer] },
    { id: '3', on: true, insurer: '교보생명', productName: '종신', startDate: '2019-03-31', items: [cancer] },
    { id: '4', on: true, insurer: '한화생명', productName: 'CI', startDate: '', items: [cancer] },
    { id: '5', on: false, insurer: 'DB손해보험', productName: '운전자', startDate: '2026-01-01', items: [] }
  ]
  const r = buildRegisterCalls(rows, '2026-12-18')
  assert.equal(r.calls.length, 1)
  assert.equal(r.calls[0].items.length, 3)
  assert.ok(r.calls[0].items[0].coverage.startsWith('암보험 · '))
  assert.equal(r.skipped, 1)
  assert.equal(r.problems.length, 1)
})
