/**
 * SJ CLAIM FINDER — 화면의 사람 확인(조건 검증·증빙·청구 이력) → 엔진 전달 경로 통합 테스트.
 *  - verification.ts 헬퍼로 Verification[]/ClaimHistoryEntry[]/증빙 보정을 만들어 analyzeClaims 에 전달했을 때
 *    실제로 CONFIRMED_CONDITIONS·합계 산정·ALREADY_PAID 에 도달하는지 확인한다.
 *  - 어댑터의 정규화·dedupeGroup 기본 할당이 합계 중복 합산 방지까지 이어지는지 확인한다.
 * 실행: node --test test/claimVerification.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

async function load(src) {
  const r = await build({ entryPoints: [src], bundle: true, format: 'esm', write: false, platform: 'node' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-ver-'))
  const file = join(dir, 'mod.mjs')
  await writeFile(file, r.outputFiles[0].text, 'utf8')
  return import(file)
}

const { analyzeClaims, sumConfirmedAmounts } = await load('src/renderer/src/services/claim-finder/claimRules.ts')
const { treatmentsFromHealthRecordResult, contractsFromVaultPolicies, attachPolicyTerms } = await load(
  'src/renderer/src/services/claim-finder/adapters.ts'
)
const {
  setConditionVerification,
  setClaimHistoryChoice,
  claimHistoryChoiceOf,
  applyEvidence,
  setEvidence
} = await load('src/renderer/src/services/claim-finder/verification.ts')

const basePolicy = (coverages) => ({
  id: 'v1',
  insurer: 'KB손해보험',
  product: 'KB 탑클래스 간편건강보험',
  policyDate: '2024-01-01',
  extracted: { coverages }
})
const baseTerm = (clauses) => ({
  id: 'term-1',
  insurer: 'KB손해보험',
  productName: 'KB 탑클래스 간편건강보험',
  versionNote: '2024판',
  summary: { clauses }
})

test('화면 경로: 진단비 — 사람이 조건 검증을 체크하면 CONFIRMED + 합계 산정에 도달한다', () => {
  const { events } = treatmentsFromHealthRecordResult({
    resDetailTreatList: [{ resTreatStartDate: '20250601', resHospitalName: 'C병원', resTreatType: '외래', resDiseaseName: '대장암' }]
  })
  assert.equal(events.length, 1)
  const tid = events[0].id
  const base = contractsFromVaultPolicies([basePolicy([{ name: '암진단비', amount: 30000000, endDate: '2099-12-31' }])]).contracts
  const withTerms = attachPolicyTerms(base, [baseTerm([{ coverage: '암진단', kind: '진단', waitingDays: 0, payoutRatio: 1 }])])
  assert.equal(withTerms.matched, 1)
  const covId = withTerms.contracts[0].coverages[0].id

  // 확인 전: 후보는 있으나 NEED_DOCUMENTS · 금액 미산정
  const before = analyzeClaims({ treatments: events, contracts: withTerms.contracts, verifications: [], claimHistory: [] })
  assert.equal(before.candidates.length, 1)
  assert.equal(before.candidates[0].status, 'NEED_DOCUMENTS')
  assert.equal(before.candidates[0].estimatedAmount, null)
  const sumBefore = sumConfirmedAmounts(before.candidates)
  assert.equal(sumBefore.countedCandidateIds.length, 0)
  assert.equal(sumBefore.uncomputedCount, 1) // NEED_DOCUMENTS 도 미산정으로 집계

  // 사람이 '약관 대조 확인' 체크(+근거 메모) → Verification 전달
  const verifications = setConditionVerification([], tid, covId, true, '약관 제2조 지급조건 부합 — 진단서 확인')
  const after = analyzeClaims({ treatments: events, contracts: withTerms.contracts, verifications, claimHistory: [] })
  const c = after.candidates[0]
  assert.equal(c.status, 'CONFIRMED_CONDITIONS')
  assert.equal(c.estimatedAmount, 30000000)
  assert.ok(c.reasons.some((r) => r.includes('약관 제2조 지급조건 부합')))
  const sum = sumConfirmedAmounts(after.candidates)
  assert.equal(sum.total, 30000000)
  assert.equal(sum.uncomputedCount, 0)

  // 청구 이력 수기 확인(지급 확인됨) → ALREADY_PAID (합계 제외)
  const paid = setClaimHistoryChoice([], { treatmentEventId: tid, coverageId: covId, date: events[0].date }, 'paid')
  assert.equal(claimHistoryChoiceOf(paid, tid, covId), 'paid')
  const already = analyzeClaims({ treatments: events, contracts: withTerms.contracts, verifications, claimHistory: paid })
  assert.equal(already.candidates[0].status, 'ALREADY_PAID')
  const sumPaid = sumConfirmedAmounts(already.candidates)
  assert.equal(sumPaid.total, 0)
  assert.equal(sumPaid.countedCandidateIds.length, 0)
  assert.equal(sumPaid.uncomputedCount, 0)

  // 부지급 확인 → ALREADY_PAID 아님 + 거절/부지급 사유 표시
  const rejected = setClaimHistoryChoice([], { treatmentEventId: tid, coverageId: covId, date: events[0].date }, 'rejected')
  const rej = analyzeClaims({ treatments: events, contracts: withTerms.contracts, verifications, claimHistory: rejected })
  assert.notEqual(rej.candidates[0].status, 'ALREADY_PAID')
  assert.ok(rej.candidates[0].reasons.some((r) => r.includes('거절') || r.includes('부지급')))
})

test('화면 경로: 수술비 — 가운데점 정규화 매칭 + 수술확인서 증빙 체크 후 CONFIRMED', () => {
  const { events } = treatmentsFromHealthRecordResult({
    resDetailTreatList: [{ resTreatStartDate: '20250601', resHospitalName: 'C병원', resTreatType: '수술', resDiseaseName: '대장암', resOperationName: '결장절제술' }]
  })
  const tid = events[0].id
  const base = contractsFromVaultPolicies([basePolicy([{ name: '질병·상해 수술비', amount: 1000000, endDate: '2099-12-31' }])]).contracts
  assert.equal(base[0].coverages[0].category, 'surgery')
  const withTerms = attachPolicyTerms(base, [baseTerm([{ coverage: '질병수술비', kind: '수술', waitingDays: 0, payoutRatio: 1 }])])
  assert.equal(withTerms.matched, 1) // '질병·상해 수술비' ↔ '질병수술비'
  const covId = withTerms.contracts[0].coverages[0].id
  const verifications = setConditionVerification([], tid, covId, true)

  // 수술 근거 미검증 → NEED_DOCUMENTS
  const noEvidence = analyzeClaims({ treatments: events, contracts: withTerms.contracts, verifications })
  assert.equal(noEvidence.candidates[0].status, 'NEED_DOCUMENTS')
  assert.ok(noEvidence.candidates[0].missingDocs.some((m) => m.code === 'SURGERY_PROOF'))

  // 수술 확인서 체크 → 증빙 보정 적용 → CONFIRMED
  const ev = setEvidence({}, tid, { surgeryVerified: true })
  const withEvidence = applyEvidence(events, ev)
  const ok = analyzeClaims({ treatments: withEvidence, contracts: withTerms.contracts, verifications })
  assert.equal(ok.candidates[0].status, 'CONFIRMED_CONDITIONS')
  assert.equal(ok.candidates[0].estimatedAmount, 1000000)
})

test('화면 경로: 입원일당·간병인 — 증빙 체크 후 CONFIRMED, dedupeGroup 으로 중복 합산 방지', () => {
  const { events } = treatmentsFromHealthRecordResult({
    resDetailTreatList: [{ resTreatStartDate: '20250601', resHospitalName: 'C병원', resTreatType: '입원', resAdmissionDays: '10', resDiseaseName: '폐렴' }]
  })
  const tid = events[0].id
  const base = contractsFromVaultPolicies([
    basePolicy([
      { name: '질병입원일당', amount: 30000, perDay: true, endDate: '2099-12-31' },
      { name: '간병인 사용일당', amount: 50000, perDay: true, endDate: '2099-12-31' }
    ])
  ]).contracts
  const withTerms = attachPolicyTerms(base, [
    baseTerm([
      { coverage: '질병입원일당', kind: '입원일당', waitingDays: 0, limitDays: 120 },
      { coverage: '간병인사용일당', kind: '입원일당', waitingDays: 0, limitDays: 120 }
    ])
  ])
  assert.equal(withTerms.matched, 2)
  const covs = withTerms.contracts[0].coverages
  assert.equal(covs[0].dedupeGroup, 'HOSPITAL_DAILY')
  assert.equal(covs[1].dedupeGroup, 'HOSPITAL_DAILY')
  const verifications = covs.flatMap((c) => setConditionVerification([], tid, c.id, true))

  // 입원 증빙 미검증 → NEED_DOCUMENTS
  const noEvidence = analyzeClaims({ treatments: events, contracts: withTerms.contracts, verifications })
  assert.equal(noEvidence.candidates.length, 2)
  assert.ok(noEvidence.candidates.every((c) => c.status === 'NEED_DOCUMENTS' && c.missingDocs.some((m) => m.code === 'HOSPITAL_PROOF')))

  // 입·퇴원 확인서 체크(입원일수 10일) → 둘 다 CONFIRMED 이지만 같은 그룹 → 합계는 최대 1건
  const ev = setEvidence({}, tid, { inpatientVerified: true, admissionDays: 10 })
  const ok = analyzeClaims({ treatments: applyEvidence(events, ev), contracts: withTerms.contracts, verifications })
  assert.equal(ok.candidates.length, 2)
  assert.ok(ok.candidates.every((c) => c.status === 'CONFIRMED_CONDITIONS'))
  const amounts = ok.candidates.map((c) => c.estimatedAmount).sort((a, b) => a - b)
  assert.deepEqual(amounts, [300000, 500000])
  const sum = sumConfirmedAmounts(ok.candidates)
  assert.equal(sum.total, 500000) // 300,000 + 500,000 = 800,000 (과대) 아님
  assert.equal(sum.countedCandidateIds.length, 1)
  assert.equal(sum.uncomputedCount, 0)
})
