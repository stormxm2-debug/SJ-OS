import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/health-record/identityCheck.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-hid-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

test('주민번호: 정상 번호는 통과(체크섬 미사용 — 2020년 이후 번호 대비)', () => {
  assert.equal(m.rrnProblem('900101-1234567'), null)
  assert.equal(m.rrnProblem('0501013000000'), null)
})
test('주민번호: 자리수·성별자리·생년월일 오류를 잡는다', () => {
  assert.match(m.rrnProblem('900101-123456'), /13자리/)
  assert.match(m.rrnProblem('900101-9234567'), /성별/)
  assert.match(m.rrnProblem('901301-1234567'), /생년월일/)
  assert.match(m.rrnProblem('900230-1234567'), /생년월일/)
  assert.match(m.rrnProblem('990101-3234567'), /생년월일/) // 2099년 = 미래
})
test('생년월일 8자리 검사', () => {
  assert.equal(m.birthProblem('19800101'), null)
  assert.match(m.birthProblem('1980011'), /8자리/)
  assert.match(m.birthProblem('19801301'), /올바르지/)
})
test('조회기간 자동 맞춤', () => {
  assert.deepEqual(m.clampPeriod('20240101', '20261201', '20250101', '20261001'), { start: '20250101', end: '20261001', changed: true })
  assert.deepEqual(m.clampPeriod('20250601', '20260601', '20250101', '20261001'), { start: '20250601', end: '20260601', changed: false })
  assert.deepEqual(m.clampPeriod('20260901', '20250301', '20250101', '20261001'), { start: '20250101', end: '20261001', changed: true })
})
