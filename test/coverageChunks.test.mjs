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

test('증권별로 다시 모으기: 같은 증권은 합치고, 이어진 표는 앞 증권에 붙이기', async () => {
  const { mergePolicyChunks } = await import(pathToFileURL(outfile).href)
  const it = (label, m) => ({ category: '암진단', label, amountText: `${m}만원`, amountManwon: m })
  const chunks = [
    [
      { insurer: '삼성생명', product: '건강보험', monthlyPremium: 50000, contractDate: '2019-03-02', items: [it('일반암', 3000)] },
      { insurer: '한화생명', product: '종신보험', monthlyPremium: 120000, contractDate: '2015-05-01', items: [it('사망', 10000)] }
    ],
    [
      // 앞 묶음에서 이어진 표(보험사·상품이 안 보임) → 한화생명 종신보험에 붙는다
      { insurer: null, product: null, monthlyPremium: null, contractDate: null, items: [it('뇌출혈', 2000)] },
      // 같은 증권이 다시 나옴(계약일만 없음) → 삼성생명 건강보험에 합쳐진다
      { insurer: '삼성생명', product: '건강 보험', monthlyPremium: null, contractDate: null, items: [it('일반암', 3000), it('유사암', 600)] },
      { insurer: 'DB손해보험', product: '운전자', monthlyPremium: 9000, contractDate: '2024-01-10', items: [it('벌금', 2000)] }
    ]
  ]
  const r = mergePolicyChunks(chunks)
  assert.deepEqual(r.map((d) => d.insurer), ['삼성생명', '한화생명', 'DB손해보험'])
  assert.equal(r[0].items.length, 2) // 일반암 한 번 + 유사암
  assert.equal(r[0].monthlyPremium, 50000)
  assert.equal(r[1].items.length, 2) // 사망 + 이어진 뇌출혈
})
