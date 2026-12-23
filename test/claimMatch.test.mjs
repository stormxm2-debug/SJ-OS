// 보험금 청구비서 — 감사 정정·약관 짝짓기가 엉뚱한 담보·상품에 붙지 않게 (2026-12-23 점검)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const out = await build({ entryPoints: ['src/renderer/src/services/insurance-claim/claimMatch.ts'], bundle: true, format: 'esm', write: false, platform: 'node' })
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)

test('정정: 이름이 같으면 그 담보, "암진단비"가 "유사암진단비"를 덮지 않는다', () => {
  const items = ['유사암진단비', '암진단비(유사암제외)', '질병입원일당(1일이상)']
  assert.equal(m.findCoverageIndex(items, '유사암진단비'), 0)
  assert.equal(m.findCoverageIndex(['유사암진단비'], '암진단비'), -1)
  assert.equal(m.findCoverageIndex(items, '질병입원일당'), 2)
  // 갱신형은 다른 담보로 본다, 둘 다 맞으면 고르지 않는다
  assert.equal(m.findCoverageIndex(['질병수술비', '질병수술비 (갱신)'], '질병수술'), 0)
  assert.equal(m.findCoverageIndex(['질병수술비', '질병수술비용'], '질병수술'), -1)
  assert.equal(m.findCoverageIndex(items, ''), -1)
})

test('정정 금액: 빈 값·문자는 쓰지 않는다 (0원으로 바뀌던 문제)', () => {
  assert.equal(m.correctionAmount(undefined), null)
  assert.equal(m.correctionAmount(''), null)
  assert.equal(m.correctionAmount('확인 필요'), null)
  assert.equal(m.correctionAmount('1,000,000원'), 1000000)
  assert.equal(m.correctionAmount(0), 0)
  assert.equal(m.correctionAmount(300000), 300000)
})

test('약관: 같은 회사라도 다른 상품 약관은 쓰지 않고, 웹 자동 수집은 빼고, 직접 등록한 것을 앞에', () => {
  const terms = [
    { id: 'w', insurer: '삼성화재', summary: { productName: '무배당 삼성화재 건강보험 New내돈내삼', source: 'web' }, filePath: 'https://x' },
    { id: 'a', insurer: '삼성화재', summary: { productName: '무배당 삼성화재 건강보험 New내돈내삼', structured: true } },
    { id: 'b', insurer: '삼성화재', summary: { productName: '삼성화재 다이렉트 운전자보험' } },
    { id: 'c', insurer: 'KB손해보험', summary: { productName: '' } },
    { id: 'd', insurer: '현대해상', summary: { productName: '굿앤굿어린이' } }
  ]
  const docs = [{ insurer: '삼성화재', productName: '무배당 삼성화재 건강보험 New내돈내삼1640(2603.8)' }, { insurer: 'KB손해보험', productName: 'KB 슬기로운 간편건강보험' }]
  assert.deepEqual(m.matchTerms(terms, docs).map((t) => t.id), ['a', 'c'])
  // 직접 고른 것은 웹이라도 쓰고 맨 앞
  assert.deepEqual(m.matchTerms(terms, docs, ['w']).map((t) => t.id), ['w', 'a', 'c'])
  // 상품명을 모르면 보험사만 맞으면 쓴다
  assert.deepEqual(m.matchTerms(terms, [{ insurer: '삼성화재', productName: '' }]).map((t) => t.id), ['a', 'b'])
})
