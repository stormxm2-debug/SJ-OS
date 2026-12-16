import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const outDir = path.resolve('node_modules/.cache/sj-test')
mkdirSync(outDir, { recursive: true })
const outfile = path.join(outDir, 'coverageChunks.mjs')
await build({ entryPoints: ['src/renderer/src/services/commercial/coverageChunks.ts'], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' })
const { chunkRanges, rangeLabel, mergeDocs } = await import(pathToFileURL(outfile).href)

test('쪽 묶음: 14쪽을 6쪽씩', () => {
  const r = chunkRanges(14, 6)
  assert.deepEqual(r.map((x) => x.length), [6, 6, 2])
  assert.equal(r[2][0], 12)
  assert.equal(rangeLabel(r[1]), '7~12쪽')
  assert.equal(rangeLabel([4]), '5쪽')
  assert.deepEqual(chunkRanges(0), [])
})

test('합치기: 앞 값 우선, 겹친 담보는 한 번만', () => {
  const a = { insurer: null, product: null, monthlyPremium: null, contractDate: null, items: [{ category: '암진단', label: '일반암 진단비', amountText: '3천만원', amountManwon: 3000 }] }
  const b = {
    insurer: 'DB손해보험',
    product: '참좋은',
    monthlyPremium: 82000,
    contractDate: '2021-03',
    items: [
      { category: '암진단', label: '일반암진단비', amountText: '3천만원', amountManwon: 3000 },
      { category: '암진단', label: '일반암 진단비', amountText: '2천만원', amountManwon: 2000 },
      { category: '수술비', label: '질병수술비', amountText: '30만원', amountManwon: 30 }
    ]
  }
  const m = mergeDocs([a, b])
  assert.equal(m.insurer, 'DB손해보험')
  assert.equal(m.monthlyPremium, 82000)
  assert.equal(m.contractDate, '2021-03')
  assert.equal(m.items.length, 3) // 같은 3천만원 한 번 + 2천만원(다른 증권) + 수술비
})
