import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/commercial/leadService.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-lm-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

test('DB 메모를 항목별로 나눈다 (값 안의 / 는 유지)', () => {
  const rows = m.parseLeadMemo('날짜: 12월 02일 / 상품: 고령 / 시/도: 전남 / 구군/동읍면: 화순군 / 나이: 1957-01-27 / 성별: 여 / 메모: 한천면 가천길105 / 본인점검/보험료:20만원')
  const byLabel = Object.fromEntries(rows.map((r) => [r.label, r.value]))
  assert.equal(byLabel['날짜'], '12월 02일')
  assert.equal(byLabel['시/도'], '전남')
  assert.equal(byLabel['구군/동읍면'], '화순군')
  assert.equal(byLabel['메모'], '한천면 가천길105')
  assert.equal(byLabel['본인점검/보험료'], '20만원')
})

test('형식이 아닌 메모는 한 덩어리', () => {
  assert.deepEqual(m.parseLeadMemo('서울 강남구 역삼동'), [{ label: null, value: '서울 강남구 역삼동' }])
  assert.deepEqual(m.parseLeadMemo(''), [])
})
