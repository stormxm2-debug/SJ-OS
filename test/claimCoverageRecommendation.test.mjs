/**
 * 담보별 청구 보험사 추천 — 7버킷 분류 · 보험사명 병합 · 0원/빈 결과 테스트.
 * 실행: node --test test/claimCoverageRecommendation.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  stdin: {
    contents: `
      export * from './src/renderer/src/services/insurance-claim/claimCoverageRecommendation.ts'
      export { normalizeInsurerName } from './src/shared/insurance/insurerName.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  }
})
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-reco-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(file)
const {
  coverageBucketOf,
  buildClaimRecommendations,
  recommendedInsurerNames,
  matchingInsurerNames,
  insurerRecommendationKey,
  formatWonAmount,
  COVERAGE_BUCKET_ORDER
} = mod

const item = (coverage, amount, extra = {}) => ({
  coverage,
  amount,
  basis: '테스트',
  basisSource: 'policy-stated',
  ...extra
})
const company = (name, items) => ({ name, items, subtotal: items.reduce((n, i) => n + i.amount, 0) })
const resultOf = (companies) => ({
  companies,
  grandTotal: 0,
  excluded: [],
  hiddenClaims: [],
  cautions: [],
  customerMessage: '',
  neededDocs: [],
  docs: []
})

test('7버킷 분류표 — 실비(실손)/수술비/입원일당/간병인/통원/진단비/기타', () => {
  const cases = [
    ['실손의료비(급여)', '실비(실손)'],
    ['실비', '실비(실손)'],
    ['비급여 실손의료비', '실비(실손)'],
    ['통원의료비(급여)', '실비(실손)'], // 통원의료비는 실비(실손) 버킷(우선순위)
    ['질병수술비', '수술비'],
    ['상해·질병 수술비', '수술비'],
    ['1-5종수술비', '수술비'],
    ['수술급여금', '수술비'],
    ['질병입원일당', '입원일당'],
    ['상해입원비', '입원일당'],
    ['입원 1일당', '입원일당'],
    ['간병인 사용일당', '간병인'],
    ['간호·간병통합서비스', '간병인'],
    ['1인실 입원일당', '간병인'], // 간병인·1인실 우선
    ['상급종합병원 입원일당', '간병인'],
    ['통원일당', '통원'],
    ['통원 외래', '통원'],
    ['암진단비', '진단비'],
    ['유사암진단비', '진단비'],
    ['뇌출혈진단비', '진단비'],
    ['급성심근경색진단비', '진단비'],
    ['골절진단비', '진단비'],
    ['질병후유장해', '기타'],
    ['사망보험금', '기타'],
    ['', '기타'],
    [null, '기타']
  ]
  for (const [name, expected] of cases) {
    assert.equal(coverageBucketOf(name), expected, `${String(name)} → ${expected}`)
  }
  assert.deepEqual(COVERAGE_BUCKET_ORDER, ['실비(실손)', '수술비', '입원일당', '간병인', '통원', '진단비', '기타'])
})

test('분류 우선순위 — 수술비가 진단비보다 먼저(뇌출혈수술비 → 수술비)', () => {
  assert.equal(coverageBucketOf('뇌출혈수술비'), '수술비')
  assert.equal(coverageBucketOf('심장수술비'), '수술비')
  assert.equal(coverageBucketOf('암수술비'), '수술비')
  assert.equal(coverageBucketOf('질병입원일당'), '입원일당')
  assert.equal(coverageBucketOf('간병인입원일당'), '간병인')
})

test('분석 결과 → 버킷별 묶기 + 보험사명 정규화 병합(삼성화재해상보험(주) ↔ 삼성화재)', () => {
  const result = resultOf([
    company('삼성화재해상보험(주)', [item('실손의료비(급여)', 40000)]),
    company('삼성화재', [item('통원의료비(비급여)', 83000)]),
    company('DB손해보험', [item('실손의료비(급여)', 20000), item('질병수술비', 300000)]),
    company('한화손해보험', [item('질병입원일당', 30000), item('간병인 사용일당', 50000)])
  ])
  const recs = buildClaimRecommendations(result)
  // 버킷 순서: 실비(실손) → 수술비 → 입원일당 → 간병인
  assert.deepEqual(
    recs.map((r) => r.bucket),
    ['실비(실손)', '수술비', '입원일당', '간병인']
  )

  const actualLoss = recs[0]
  // 삼성 두 표기는 한 보험사로 병합(항목 2개, 합계 123,000) — DB(20,000)보다 금액이 커서 먼저
  assert.equal(actualLoss.insurers.length, 2)
  assert.equal(actualLoss.insurers[0].name, '삼성화재해상보험') // 표시명은 법인 표기만 정리
  assert.equal(actualLoss.insurers[0].key, mod.normalizeInsurerName('삼성화재'))
  assert.deepEqual(
    actualLoss.insurers[0].items.map((i) => i.coverage),
    ['실손의료비(급여)', '통원의료비(비급여)']
  )
  assert.equal(actualLoss.insurers[0].subtotal, 123000)
  assert.equal(actualLoss.insurers[1].name, 'DB손해보험')
  assert.equal(actualLoss.insurers[1].subtotal, 20000)
  assert.equal(actualLoss.total, 143000)
  assert.equal(actualLoss.itemCount, 3)

  const surgery = recs[1]
  assert.deepEqual(surgery.insurers.map((i) => i.name), ['DB손해보험'])
  assert.equal(surgery.total, 300000)

  const daily = recs[2]
  assert.deepEqual(daily.insurers.map((i) => i.name), ['한화손해보험'])
  assert.equal(daily.total, 30000)

  const caregiver = recs[3]
  assert.equal(caregiver.total, 50000)
})

test('금액 0 이하 → 확인 필요 표시, 합계 제외', () => {
  const result = resultOf([
    company('KB손해보험', [item('실손의료비(급여)', 0), item('질병수술비', -100), item('질병입원일당', 45000)])
  ])
  const recs = buildClaimRecommendations(result)
  const actualLoss = recs.find((r) => r.bucket === '실비(실손)')
  assert.ok(actualLoss)
  assert.equal(actualLoss.insurers[0].needsCheck, true)
  assert.equal(actualLoss.insurers[0].subtotal, 0)
  assert.equal(actualLoss.insurers[0].items.every((i) => i.needsCheck), true)
  assert.equal(actualLoss.total, 0)
  assert.equal(actualLoss.needsCheckCount, 1)

  const surgery = recs.find((r) => r.bucket === '수술비')
  assert.equal(surgery.total, 0)
  assert.equal(surgery.insurers[0].items[0].needsCheck, true)

  const daily = recs.find((r) => r.bucket === '입원일당')
  assert.equal(daily.total, 45000)
  assert.equal(daily.insurers[0].needsCheck, false)
  assert.equal(daily.needsCheckCount, 0)
})

test('빈 결과·회사만 있고 항목 없음 → 빈 배열', () => {
  assert.deepEqual(buildClaimRecommendations(resultOf([])), [])
  assert.deepEqual(buildClaimRecommendations(resultOf([company('삼성화재', [])])), [])
  assert.deepEqual(buildClaimRecommendations(resultOf([company('', [item('실손의료비(급여)', 1000)])])), [])
  assert.deepEqual(buildClaimRecommendations(null), [])
  assert.deepEqual(buildClaimRecommendations(undefined), [])
})

test('recommendedInsurerNames — 정규화 키로 중복 제거, 처음 나온 순서 유지', () => {
  const result = resultOf([
    company('삼성화재해상보험(주)', [item('실손의료비(급여)', 40000)]),
    company('DB손해보험', [item('질병수술비', 300000)]),
    company('삼성화재', [item('질병수술비', 100000), item('암진단비', 1000000)])
  ])
  const recs = buildClaimRecommendations(result)
  assert.deepEqual(recommendedInsurerNames(recs), ['삼성화재해상보험', 'DB손해보험'])
  assert.deepEqual(recommendedInsurerNames([]), [])
})

test('matchingInsurerNames·insurerRecommendationKey — 표기가 달라도 같은 회사로 매칭', () => {
  const candidates = ['삼성화재해상보험(주)', 'DB손해보험', 'KB손해보험']
  assert.deepEqual(matchingInsurerNames('삼성화재', candidates), ['삼성화재해상보험(주)'])
  assert.deepEqual(matchingInsurerNames('동부화재', candidates), ['DB손해보험'])
  assert.equal(insurerRecommendationKey('삼성화재해상보험(주)'), insurerRecommendationKey('삼성화재'))
  assert.equal(insurerRecommendationKey('삼성화재'), insurerRecommendationKey('삼성화재'))
  assert.notEqual(insurerRecommendationKey('삼성화재'), insurerRecommendationKey('삼성생명'))
  assert.deepEqual(matchingInsurerNames('없는보험사', candidates), [])
})

test('cleanInsurerDisplayName — 법인 표기만 정리, 빈 값은 원문 유지', () => {
  assert.equal(mod.cleanInsurerDisplayName('삼성화재해상보험(주)'), '삼성화재해상보험')
  assert.equal(mod.cleanInsurerDisplayName('(주)DB손해보험'), 'DB손해보험')
  assert.equal(mod.cleanInsurerDisplayName('주식회사 KB손해보험'), 'KB손해보험')
  assert.equal(mod.cleanInsurerDisplayName('  '), '')
})

test('formatWonAmount — 천 단위 콤마', () => {
  assert.equal(formatWonAmount(123000), '123,000원')
  assert.equal(formatWonAmount(0), '0원')
})

test('buildClaimRecommendationsFromCompanies — Step 4 워크스페이스의 analysisCompanies 로 같은 추천을 만든다', () => {
  const companies = [
    { name: '삼성화재', items: [{ coverage: '실손의료비', amount: 120000 }] },
    { name: '현대해상', items: [{ coverage: '골절수술비', amount: '500000' }] }
  ]
  const recs = mod.buildClaimRecommendationsFromCompanies(companies)
  assert.deepEqual(recommendedInsurerNames(recs), ['삼성화재', '현대해상'])
  assert.equal(recs.length, 2)
  assert.equal(mod.buildClaimRecommendationsFromCompanies(null).length, 0)
  assert.equal(mod.buildClaimRecommendationsFromCompanies([]).length, 0)
})
