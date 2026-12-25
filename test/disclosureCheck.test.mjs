import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function load(src) {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-disclosure-')), file = join(dir, 'module.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}
const mod = await load('src/renderer/src/services/health-record/disclosureCheck.ts')
const today = new Date(2026, 11, 10) // 2026-12-10
const rec = (o) => ({ key: JSON.stringify(o), date: '20261201', hospital: '가상의원', disease: '감기', code: 'J00', side: '', kind: '통원', surgery: false, admissionDays: null, medications: [], procedures: [], selfPay: 0, ...o })
const q = (report, id) => report.questions.find((x) => x.id === id)

test('진료내역이 없으면 전 문항 해당 없음', () => {
  const r = mod.buildDisclosureReport([], today)
  assert.deepEqual(r.questions.map((x) => x.status), ['none', 'none', 'none', 'none'])
})

test('3개월 이내 — 단순 통원은 확인 필요, 투약·입원은 고지 필요', () => {
  assert.equal(q(mod.buildDisclosureReport([rec({})], today), 'q3m').status, 'check')
  assert.equal(q(mod.buildDisclosureReport([rec({ medications: [{ name: '약', ingredient: '', days: 3, flu: false }] })], today), 'q3m').status, 'need')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20260801' })], today), 'q3m').status, 'none') // 3개월 밖
})

test('5년 이내 — 입원·수술, 같은 질환 7회 이상, 투약 합계 30일 이상', () => {
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20230105', kind: '입원', admissionDays: 3 })], today), 'q5y').status, 'need')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20230105', surgery: true })], today), 'q5y').status, 'need')
  const seven = Array.from({ length: 7 }, (_, i) => rec({ date: `2024030${i + 1}`, code: 'M54.5', disease: '요통' }))
  assert.equal(q(mod.buildDisclosureReport(seven, today), 'q5y').status, 'need')
  assert.equal(q(mod.buildDisclosureReport(seven.slice(0, 6), today), 'q5y').status, 'none')
  const meds = [0, 1].map((i) => rec({ date: `2024040${i + 1}`, code: 'K21', disease: '역류성식도염', medications: [{ name: '약', ingredient: '', days: 15, flu: false }] }))
  assert.equal(q(mod.buildDisclosureReport(meds, today), 'q5y').status, 'need')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20200101', kind: '입원' })], today), 'q5y').status, 'none') // 5년 밖
})

test('5년 이내 중대질병 — 코드/병명으로 고지 필요', () => {
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20240101', code: 'I10', disease: '본태성 고혈압' })], today), 'q5yMajor').status, 'need')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20240101', code: '', disease: '2형 당뇨병' })], today), 'q5yMajor').status, 'need')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20240101' })], today), 'q5yMajor').status, 'none')
})

test('1년 이내 검사 기록은 확인 필요, 날짜 미확인은 집계에서 빠지고 건수로 알림', () => {
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20260601', procedures: ['복부 초음파'] })], today), 'q1y').status, 'check')
  const r = mod.buildDisclosureReport([rec({ date: '' })], today)
  assert.equal(r.undatedCount, 1)
  assert.deepEqual(r.questions.map((x) => x.status), ['none', 'none', 'none', 'none'])
})

test('경계값: 청약일 기준 3개월·1년·5년 전일(양 끝 포함)은 문항에 들어가고, 하루 전은 빠진다', () => {
  // today = 2026-12-10 → 3개월 전 = 2026-09-10, 1년 전 = 2025-12-10, 5년 전 = 2021-12-10
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20260910' })], today), 'q3m').status, 'check')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20260909' })], today), 'q3m').status, 'none')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20251210', procedures: ['내시경'] })], today), 'q1y').status, 'check')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20251209', procedures: ['내시경'] })], today), 'q1y').status, 'none')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20211210', kind: '입원', admissionDays: 3 })], today), 'q5y').status, 'need')
  assert.equal(q(mod.buildDisclosureReport([rec({ date: '20211209', kind: '입원', admissionDays: 3 })], today), 'q5y').status, 'none')
})

test('같은 질환 묶음의 대표 날짜는 입력 순서와 무관하게 가장 최근 진료일', () => {
  const list = [
    rec({ key: 'a', date: '20230601', code: 'M54.5', disease: '요통' }),
    rec({ key: 'b', date: '20250301', code: 'M54.5', disease: '요통' }),
    rec({ key: 'c', date: '20240101', code: 'M54.5', disease: '요통' }),
    rec({ key: 'd', date: '20230401', code: 'M54.5', disease: '요통' }),
    rec({ key: 'e', date: '20241001', code: 'M54.5', disease: '요통' }),
    rec({ key: 'f', date: '20230501', code: 'M54.5', disease: '요통' }),
    rec({ key: 'g', date: '20230901', code: 'M54.5', disease: '요통' })
  ]
  const hit = q(mod.buildDisclosureReport(list, today), 'q5y').hits[0]
  assert.equal(hit.date, '20250301')
  assert.match(hit.reason, /7회/)
})
