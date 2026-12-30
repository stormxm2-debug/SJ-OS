/**
 * 청구비서 '판례까지 정밀 대조' — 재판정 결과 합치기.
 * 실행: node --test test/claimDeepReview.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const out = await build({ entryPoints: ['src/renderer/src/services/insurance-claim/claimDeepReview.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-review-'))
const file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(pathToFileURL(file).href)

const base = () => ({
  companies: [
    { name: 'DB손해보험', subtotal: 0, items: [
      { coverage: '질병입원일당', amount: 150000, basis: '약관', basisSource: 'clause-confirmed', tier: 'sure' },
      { coverage: '유사암진단비', amount: 2000000, basis: '증권', basisSource: 'policy-stated', tier: 'arguable', argument: '전이 소견' }
    ] }
  ],
  grandTotal: 2150000,
  excluded: [{ coverage: '암진단비 (DB손해보험)', reason: '유사암 분류' }, { coverage: '하지정맥류 수술비 (현대해상)', reason: '시술' }],
  docs: [{ medicalFacts: [{ date: '2026-11-01', fact: '갑상선암 림프절 전이' }] }]
})

test('다시 볼 담보는 청구해 볼 만함 먼저, 그다음 어려움 — 확실은 보내지 않는다', () => {
  const t = m.reviewTargets(base())
  assert.deepEqual(t.map((x) => [x.coverage, x.tier]), [['유사암진단비', 'arguable'], ['암진단비', 'hard'], ['하지정맥류 수술비', 'hard']])
  assert.equal(t[1].company, 'DB손해보험')
  assert.deepEqual(m.reviewFacts(base()), [{ date: '2026-11-01', fact: '갑상선암 림프절 전이' }])
})

test('어려움 → 청구해 볼 만함이면 회사 카드로 옮기고, 청구해 볼 만함 → 어려움이면 빼고, 합계를 다시 더한다', () => {
  const r = base()
  const o = m.applyReview(r, {
    reviews: [
      { company: 'DB손해보험', coverage: '암진단비', tier: 'arguable', amount: 30000000, argument: '대법원 2023다250746 취지상 설명의무 위반 시 일반암 기준' },
      { company: 'DB손해보험', coverage: '유사암진단비', tier: 'hard', argument: '이미 받은 금액과 중복' },
      { company: '현대해상', coverage: '하지정맥류 수술비', tier: 'sure', amount: null, argument: '대법원 2010다28208 취지' },
      { company: 'DB손해보험', coverage: '없는 담보', tier: 'sure', amount: 1 }
    ],
    citations: [
      { title: '갑상선암 설명의무', holding: '일반암 기준 지급', caseNo: '대법원 2023다250746', sourceUrl: 'https://example.com/a', favorable: true, keywords: ['갑상선암'] },
      { title: '', holding: '버림' },
      { title: '주소 이상', holding: '지급', sourceUrl: 'javascript:alert(1)' }
    ]
  })
  assert.equal(o.upgraded, 2)
  assert.equal(o.downgraded, 1)
  const db = r.companies.find((c) => c.name === 'DB손해보험')
  assert.deepEqual(db.items.map((x) => [x.coverage, x.tier]), [['질병입원일당', 'sure'], ['암진단비', 'arguable']])
  assert.equal(db.subtotal, 30150000)
  const hd = r.companies.find((c) => c.name === '현대해상')
  assert.equal(hd.items[0].tier, 'sure')
  assert.equal(hd.items[0].amount, 0)
  assert.ok(hd.items[0].calc.includes('확정'))
  assert.equal(r.grandTotal, 30150000)
  assert.deepEqual(r.excluded.map((e) => e.coverage), ['유사암진단비 (DB손해보험)'])
  assert.equal(o.citations.length, 2)
  assert.equal(o.citations[1].sourceUrl, null, 'http(s) 주소만 남긴다')
})
