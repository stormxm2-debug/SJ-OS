/**
 * 청구비서 '최대한 받기' — 확실/청구해 볼 만함 합계와 면책·감액·고지의무 점검 파싱.
 * 실행: node --test test/claimTiers.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const out = await build({ entryPoints: ['src/renderer/src/services/insurance-claim/claimTiers.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-tiers-'))
const file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const t = await import(pathToFileURL(file).href)

test('확실과 청구해 볼 만함을 나눠 더한다 — 예전 결과(tier 없음)는 확실', () => {
  const companies = [
    { items: [{ amount: 300000, tier: 'sure' }, { amount: 1000000, tier: 'arguable' }, { amount: 50000 }] },
    { items: [{ amount: 0, tier: 'arguable' }, { amount: -5, tier: 'sure' }] }
  ]
  assert.deepEqual(t.tierTotals(companies), { sure: 350000, arguable: 1000000, max: 1350000 })
  assert.equal(t.tierOf({}), 'sure')
  assert.equal(t.parseTier('arguable'), 'arguable')
  assert.equal(t.parseTier('maybe'), 'sure')
})

test('면책·감액·고지의무 점검만 받고, 종류가 다르거나 내용이 없으면 버린다', () => {
  const rc = t.parseRiskChecks([
    { kind: '면책', company: 'DB손해보험', coverage: '암진단비', detail: '계약 2026-10-01 · 진단 2026-12-01 → 90일 안' },
    { kind: '감액', detail: '가입 1년 안 — 50% 감액' },
    { kind: '기타', detail: '무시' },
    { kind: '고지의무', detail: '' }
  ])
  assert.equal(rc.length, 2)
  assert.equal(rc[0].company, 'DB손해보험')
  assert.equal(rc[1].kind, '감액')
  assert.deepEqual(t.parseRiskChecks(null), [])
  assert.deepEqual(t.parseStrings(['수술확인서', '', '조직검사 결과지']), ['수술확인서', '조직검사 결과지'])
})
