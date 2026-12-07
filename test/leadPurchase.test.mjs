import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/commercial/leadPurchaseService.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-lp-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

const lead = (fc, at, vendor) => ({ id: Math.random().toString(), assignedFcId: fc, assignedAt: at, vendor })
test('구매 − 그달 받은 수 = 남은 수 (다른 달·미배정 제외)', () => {
  const purchases = [
    { id: '1', fcId: 'a', month: '2026-12', qty: 30, vendor: '루트디비' },
    { id: '2', fcId: 'a', month: '2026-12', qty: 20, vendor: null },
    { id: '3', fcId: 'a', month: '2026-11', qty: 99, vendor: null },
    { id: '4', fcId: 'b', month: '2026-12', qty: 10, vendor: '루트디비' }
  ]
  const leads = [
    lead('a', '2026-12-02T03:00:00Z', '루트디비'),
    lead('a', '2026-12-03T03:00:00Z', '루트디비'),
    lead('a', '2026-11-20T03:00:00Z', '루트디비'),
    lead(null, '2026-12-02T03:00:00Z', '루트디비'),
    lead('c', '2026-12-05T03:00:00Z', '루트디비')
  ]
  const all = m.purchaseBalances(purchases, leads, '2026-12')
  assert.deepEqual(all.get('a'), { bought: 50, received: 2, remaining: 48 })
  assert.deepEqual(all.get('b'), { bought: 10, received: 0, remaining: 10 })
  assert.deepEqual(all.get('c'), { bought: 0, received: 1, remaining: -1 })
  const rt = m.purchaseBalances(purchases, leads, '2026-12', '루트디비', (l) => l.vendor)
  assert.equal(rt.get('a').bought, 30, '업체 탭에서는 업체 미기재 구매 제외')
})
