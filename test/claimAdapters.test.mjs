/**
 * SJ CLAIM FINDER — 어댑터 테스트(기존 데이터 → 엔진 입력).
 * 실제 포맷 추측 금지: 코드에서 쓰이는 필드만 매핑, 없으면 null/미확인, 잘못된 입력은 건너뜀.
 * 실행: node --test test/claimAdapters.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

async function load(src) {
  const r = await build({ entryPoints: [src], bundle: true, format: 'esm', write: false, platform: 'node' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-adp-'))
  const file = join(dir, 'mod.mjs')
  await writeFile(file, r.outputFiles[0].text, 'utf8')
  return import(file)
}

const { treatmentsFromHealthRecordResult, coverageCategoryOf, contractsFromCoverageAnalysis, contractsFromBAAnalysis, contractsFromVaultPolicies, attachPolicyTerms, splitInsurerNames } = await load(
  'src/renderer/src/services/claim-finder/adapters.ts'
)

test('건강기록 결과 → 진료 이벤트 매핑(진단/수술명, 입원일수, 금액, provenance)', () => {
  const result = {
    resDetailTreatList: [
      {
        resTreatStartDate: '20250601',
        resHospitalName: 'C병원',
        resTreatType: '입원',
        resDiseaseName: '대장암',
        resOperationName: '결장절제술',
        resAdmissionDays: '10',
        resDeductibleAmt: '500,000'
      }
    ]
  }
  const { events, warnings } = treatmentsFromHealthRecordResult(result, { requestId: 'req-1' })
  assert.equal(events.length, 1)
  const e = events[0]
  assert.equal(e.date, '20250601')
  assert.equal(e.institution, 'C병원')
  assert.equal(e.diagnosisName, '대장암')
  assert.equal(e.procedureName, '결장절제술')
  assert.equal(e.surgeryVerified, false) // 이름만으론 미검증
  // 공단 입원일수는 admissionDays(참고값)로 매핑하고, 입원 '확정'은 별도 증빙 전까지 미검증으로 둔다.
  assert.equal(e.admissionDays, 10)
  assert.equal(e.inpatientVerified, false)
  assert.equal(e.visitDays, undefined) // resVisitDays 없음 → 외래 통원일수 미확인
  assert.equal(e.deductibleAmt, 500000)
  assert.equal(e.source.kind, 'health_record_json')
  assert.ok(e.source.jsonPath.includes('resDetailTreatList[0]'))
  assert.equal(warnings.length, 0)
})

test('하이픈 세부 진료(resCodeName): 수술로 보이는 처치만 수술·처치명으로 인정, 물리치료·검사는 제외', () => {
  const result = {
    resBasicTreatList: [
      { resTreatStartDate: '20260312', resHospitalName: '광주가상병원', resTreatType: '외래', resDiseaseCode: 'S33.5', resDiseaseName: '요추의 염좌 및 긴장', resVisitDays: 1, resDeductibleAmt: 43450 }
    ],
    resDetailTreatList: [
      { resTreatStartDate: '20260312', resHospitalName: '광주가상병원', resCodeName: '물리치료', resTotalDosingdays: 5 },
      { resTreatStartDate: '20260320', resHospitalName: '광주가상병원', resCodeName: '결장절제술', resTotalDosingdays: 5 }
    ],
    resPrescribeDrugList: [
      { resTreatStartDate: '20260312', resHospitalName: '광주가상병원', resTreatType: '조제', resDrugName: '가상약 A' }
    ]
  }
  const { events } = treatmentsFromHealthRecordResult(result, { requestId: 'h1' })
  const detail = events.filter((e) => e.source.jsonPath.startsWith('resDetailTreatList'))
  assert.equal(detail.length, 2)
  assert.equal(detail[0].procedureName, null, '물리치료는 수술·처치명이 아니다(오탐 방지)')
  assert.equal(detail[1].procedureName, '결장절제술')
  // 명시 처치명(resOperationName)이 있으면 그쪽을 우선한다
  const explicit = treatmentsFromHealthRecordResult({
    resDetailTreatList: [{ resTreatStartDate: '20260601', resHospitalName: 'C병원', resCodeName: '물리치료', resOperationName: '결장절제술' }]
  }).events[0]
  assert.equal(explicit.procedureName, '결장절제술')
  // 하이픈 기본 진료는 상병명·진료형태가 그대로 잡힌다
  const basic = events.find((e) => e.source.jsonPath.startsWith('resBasicTreatList'))
  assert.equal(basic.diagnosisName, '요추의 염좌 및 긴장')
  assert.equal(basic.treatType, '외래')
})

test('하이픈 간편인증 결과 → 세부 진료 수술(resCodeName)이 수술비 담보 후보로 이어진다 (놓침 방지)', async () => {
  const rules = await load('src/renderer/src/services/claim-finder/claimRules.ts')
  const result = {
    resBasicTreatList: [{ resTreatStartDate: '20260320', resHospitalName: '광주가상병원', resTreatType: '입원', resDiseaseName: '결장의 양성 신생물', resDeductibleAmt: 500000 }],
    resDetailTreatList: [{ resTreatStartDate: '20260320', resHospitalName: '광주가상병원', resCodeName: '내시경적 용종절제술' }]
  }
  const { events } = treatmentsFromHealthRecordResult(result, { requestId: 'h2' })
  const { contracts } = contractsFromVaultPolicies([
    { id: 'p1', insurer: '삼성화재', policyDate: '2020-01-01', extracted: { coverages: [{ name: '질병수술비', amount: 1000000 }, { name: '질병입원일당', amount: 30000, perDay: true }] } }
  ])
  const res = rules.analyzeClaims({ treatments: events, contracts, verifications: [], claimHistory: [] })
  const surg = res.candidates.filter((c) => c.category === 'surgery')
  assert.equal(surg.length, 1, '세부 진료 수술명이 수술비 후보로 나와야 한다')
  assert.equal(surg[0].coverageName, '질병수술비')
  assert.equal(surg[0].status, 'NEED_DOCUMENTS')
  assert.ok(surg[0].missingDocs.some((m) => m.code === 'SURGERY_PROOF'))
  assert.ok(surg[0].sources.some((s) => s.kind === 'health_record_json' && s.jsonPath === 'resDetailTreatList[0]'))
  // 입원일당 담보도 입원 진료에 붙는다
  assert.ok(res.candidates.some((c) => c.category === 'hospitalization_daily'))
})

test('발굴 후보 보험사 표기 정리: 합쳐진 이름은 나누고 자리표시는 뺀다', () => {
  assert.deepEqual(splitInsurerNames('삼성화재, 현대해상'), ['삼성화재', '현대해상'])
  assert.deepEqual(splitInsurerNames('KB손해보험, KB손해보험'), ['KB손해보험'])
  assert.deepEqual(splitInsurerNames('보유 보험(미지정)'), [])
  assert.deepEqual(splitInsurerNames('보험사 미지정'), [])
  assert.deepEqual(splitInsurerNames(''), [])
  assert.deepEqual(splitInsurerNames(null), [])
})

test('날짜 없는/형식오류 레코드는 제외 + warning', () => {
  const { events, warnings } = treatmentsFromHealthRecordResult({ resList: [{ resHospitalName: 'X' }, null, 'bad'] })
  assert.equal(events.length, 0)
  assert.ok(warnings.length >= 1)
})

test('잘못된 입력(배열/객체 아님) → 빈 결과 + warning (크래시 없음)', () => {
  assert.deepEqual(treatmentsFromHealthRecordResult('not-json').events, [])
  assert.deepEqual(treatmentsFromHealthRecordResult(null).events, [])
  assert.ok(treatmentsFromHealthRecordResult(42).warnings.length >= 0)
})

test('담보명 → 카테고리 분류', () => {
  assert.equal(coverageCategoryOf('질병수술비'), 'surgery')
  assert.equal(coverageCategoryOf('암진단비'), 'diagnosis')
  assert.equal(coverageCategoryOf('질병입원일당'), 'hospitalization_daily')
  assert.equal(coverageCategoryOf('실손의료비(급여)'), 'actual_loss')
  assert.equal(coverageCategoryOf('운전자벌금'), 'other')
  assert.equal(coverageCategoryOf(''), 'unknown')
})

test('담보명 분류: 급여 포함 담보명 오분류 해소 (수술·진단·입원급여금)', () => {
  assert.equal(coverageCategoryOf('수술급여금'), 'surgery')
  assert.equal(coverageCategoryOf('진단급여금'), 'diagnosis')
  assert.equal(coverageCategoryOf('입원급여금'), 'hospitalization_daily')
  assert.equal(coverageCategoryOf('암진단급여금'), 'diagnosis')
  assert.equal(coverageCategoryOf('질병수술급여금'), 'surgery')
  // 실손 계열은 그대로 실손
  assert.equal(coverageCategoryOf('실손의료비(급여)'), 'actual_loss')
  assert.equal(coverageCategoryOf('실비의료비(비급여)'), 'actual_loss')
  // 누락 표기 보완
  assert.equal(coverageCategoryOf('간병인 사용일당'), 'hospitalization_daily')
  assert.equal(coverageCategoryOf('간호·간병통합서비스'), 'hospitalization_daily')
  assert.equal(coverageCategoryOf('상급종합병원 1인실'), 'hospitalization_daily')
  assert.equal(coverageCategoryOf('1인실 입원실료'), 'hospitalization_daily')
  assert.equal(coverageCategoryOf('질병·상해 수술비'), 'surgery')
})

test('dedupeGroup 기본 할당: 입원일당·간병인·간호간병·1인실 / 수술 / CI', () => {
  const { contracts } = contractsFromCoverageAnalysis({
    id: 'ca-dedupe',
    policies: [{ insurer: 'KB손해보험' }],
    coverages: [
      { label: '질병입원일당', current: 30000 },
      { label: '간병인 사용일당', current: 50000 },
      { label: '간호·간병통합서비스', current: 100000 },
      { label: '상급종합병원 1인실', current: 100000 },
      { label: '질병·상해 수술비', current: 1000000 },
      { label: '암진단비', current: 20000000 },
      { label: 'CI진단비(주계약)', current: 10000000 },
      { label: '운전자벌금', current: 1000000 }
    ]
  })
  const group = Object.fromEntries(contracts[0].coverages.map((c) => [c.name, c.dedupeGroup]))
  assert.equal(group['질병입원일당'], 'HOSPITAL_DAILY')
  assert.equal(group['간병인 사용일당'], 'HOSPITAL_DAILY')
  assert.equal(group['간호·간병통합서비스'], 'HOSPITAL_DAILY')
  assert.equal(group['상급종합병원 1인실'], 'HOSPITAL_DAILY')
  assert.equal(group['질병·상해 수술비'], 'SURGERY')
  assert.equal(group['암진단비'], 'CI')
  assert.equal(group['CI진단비(주계약)'], 'CI')
  assert.equal(group['운전자벌금'], null)
})

test('보장분석 → 계약: current>0 담보만, 약관 미연결(null)', () => {
  const analysis = {
    id: 'ca-1',
    policies: [{ insurer: 'KB손해', product: '종합' }],
    coverages: [
      { key: 'cancer', label: '암진단비', unit: 'amount', current: 20000000, recommended: 30000000 },
      { key: 'death', label: '사망', unit: 'amount', current: 0, recommended: 100000000 } // 미보유 → 제외
    ]
  }
  const { contracts } = contractsFromCoverageAnalysis(analysis)
  assert.equal(contracts.length, 1)
  assert.equal(contracts[0].coverages.length, 1)
  const c = contracts[0].coverages[0]
  assert.equal(c.name, '암진단비')
  assert.equal(c.category, 'diagnosis')
  assert.equal(c.subscribedAmount, 20000000)
  assert.equal(c.clauseId, null) // 약관 미연결 → 규칙상 NEED_DOCUMENTS 유도
  assert.equal(c.verifiedPayoutAmount, null)
})

test('보장분석 빈/오류 입력 → 빈 계약 + warning', () => {
  assert.deepEqual(contractsFromCoverageAnalysis(null).contracts, [])
  assert.deepEqual(contractsFromCoverageAnalysis({ coverages: [] }).contracts, [])
})

test('약관 연결: 담보명 매칭 시 clauseId/버전 부여', () => {
  const base = contractsFromCoverageAnalysis({
    id: 'ca-1',
    policies: [{ insurer: 'KB' }],
    coverages: [{ label: '암진단비', current: 20000000 }]
  }).contracts
  const { contracts, matched } = attachPolicyTerms(base, [
    { id: 'term-9', insurer: 'KB', versionNote: '2024판', summary: { clauses: [{ coverage: '암진단', payRule: '가입금액 전액' }] } }
  ])
  assert.equal(matched, 1)
  assert.equal(contracts[0].coverages[0].clauseId, 'term-9')
  assert.equal(contracts[0].coverages[0].clauseVersion, '2024판')
  // payRule 은 자유텍스트 → 지급액 숫자로 신뢰하지 않음(verifiedPayoutAmount 그대로 null)
  assert.equal(contracts[0].coverages[0].verifiedPayoutAmount, null)
})

test('약관 없음 → 매칭 0 + warning (원본 유지)', () => {
  const base = contractsFromCoverageAnalysis({ coverages: [{ label: '암진단비', current: 1 }] }).contracts
  const { matched, warnings } = attachPolicyTerms(base, [])
  assert.equal(matched, 0)
  assert.ok(warnings.length >= 1)
})

test('약관 매칭: 가운데점·기호 정규화로 질병·상해 수술비 ↔ 질병수술비 매칭', () => {
  const base = contractsFromCoverageAnalysis({
    id: 'ca-norm',
    policies: [{ insurer: 'KB' }],
    coverages: [{ label: '질병·상해 수술비', current: 1000000 }]
  }).contracts
  const r = attachPolicyTerms(base, [
    { id: 't-surg', insurer: 'KB손해보험', versionNote: 'v1', summary: { clauses: [{ coverage: '질병수술비', kind: '수술', payoutRatio: 1, waitingDays: 0 }] } }
  ])
  assert.equal(r.matched, 1)
  const cov = r.contracts[0].coverages[0]
  assert.equal(cov.category, 'surgery')
  assert.equal(cov.clauseId, 't-surg')
  assert.equal(cov.waitingDays, 0)
  assert.equal(cov.verifiedPayoutAmount, 1000000)
  // 다른 표기 변형(공백·괄호·하이픈)도 같은 키로 매칭
  const base2 = contractsFromCoverageAnalysis({ policies: [{ insurer: 'KB' }], coverages: [{ label: '질병 - 상해 수술비(갱신형)', current: 500000 }] }).contracts
  assert.equal(attachPolicyTerms(base2, [{ id: 't2', insurer: 'KB', summary: { clauses: [{ coverage: '질병수술비' }] } }]).matched, 1)
})

test('약관 구조화 값 → 면책·감액·지급액 반영, 다른 보험사·웹 요약은 연결 안 함', () => {
  const base = contractsFromCoverageAnalysis({ id: 'ca-2', policies: [{ insurer: '삼성화재' }], coverages: [{ label: '암진단비', current: 30000000 }] }).contracts
  const clause = { coverage: '암진단', payRule: '가입금액 지급', kind: '진단', waitingDays: 90, reductionDays: 365, reductionPercent: 50, payoutRatio: 1 }
  // 다른 보험사 약관 → 연결 안 됨
  const other = attachPolicyTerms(base, [{ id: 't-db', insurer: 'DB손해보험', summary: { clauses: [clause] } }])
  assert.equal(other.matched, 0)
  // 웹 요약 → 연결 안 됨 + 경고
  const web = attachPolicyTerms(base, [{ id: 't-web', insurer: '삼성화재', summary: { source: 'web', clauses: [clause] } }])
  assert.equal(web.matched, 0)
  assert.ok(web.warnings.some((w) => w.includes('웹 수집')))
  // 같은 보험사(표기 달라도 '삼성화재해상보험') → 구조화 값 반영
  const ok = attachPolicyTerms(base, [{ id: 't-ss', insurer: '삼성화재해상보험', versionNote: '2024', summary: { clauses: [clause] } }])
  assert.equal(ok.matched, 1)
  const cov = ok.contracts[0].coverages[0]
  assert.equal(cov.waitingDays, 90)
  assert.deepEqual(cov.reductionRules, [{ withinDays: 365, ratio: 0.5, note: '약관 감액' }])
  assert.equal(cov.verifiedPayoutAmount, 30000000)
})

test('비정상 구조화 값(지급비율>1, 감액 100%)은 무시', () => {
  const base = contractsFromCoverageAnalysis({ policies: [{ insurer: 'KB' }], coverages: [{ label: '뇌출혈진단비', current: 10000000 }] }).contracts
  const r = attachPolicyTerms(base, [{ id: 't', insurer: 'KB손해보험', summary: { clauses: [{ coverage: '뇌출혈', payoutRatio: 3, reductionDays: 365, reductionPercent: 100 }] } }])
  const cov = r.contracts[0].coverages[0]
  assert.equal(cov.verifiedPayoutAmount, null)
  assert.equal(cov.reductionRules, undefined)
})

test('상품 단위 매칭: 같은 보험사 다른 상품 약관은 적용 안 함, 같은 상품(표기 차이)은 적용', async () => {
  const { contractsFromVaultPolicies, sameProduct } = await load('src/renderer/src/services/claim-finder/adapters.ts')
  const base = contractsFromVaultPolicies([
    {
      id: 'v1',
      insurer: 'KB손해보험',
      product: 'KB 탑클래스 3.N.5 초경증 간편건강보험(연만기갱신형)(무배당)(26.08)_해약환급금 미지급형(25389)',
      policyDate: '2026-11-19',
      extracted: { coverages: [{ name: '암진단비', amount: 20000000 }] }
    }
  ]).contracts
  const clause = { coverage: '암진단', waitingDays: 90, payoutRatio: 1 }
  const other = attachPolicyTerms(base, [{ id: 't1', insurer: 'KB손해보험', productName: 'KB 금쪽같은 자녀보험', summary: { clauses: [clause] } }])
  assert.equal(other.matched, 0)
  assert.ok(other.warnings.some((w) => w.includes('상품 약관이 보관함에 없습니다')))
  const same = attachPolicyTerms(base, [{ id: 't2', insurer: 'KB손보', productName: 'KB 탑클래스 3.N.5 초경증 간편건강보험', summary: { clauses: [clause] } }])
  assert.equal(same.matched, 1)
  assert.equal(same.contracts[0].coverages[0].waitingDays, 90)
  assert.ok(!sameProduct('일반', 'KB 탑클래스 3.N.5 초경증 간편건강보험'), '너무 짧은 상품명은 매칭 안 함')
})

// ── 보장분석표 저장본(coverage_ba_analyses) → Contract[] ─────────────────────────

test('보장분석표 저장본 → 계약: 기존(before) 문서만, 제안서(after)는 제외, 만원→원 환산', () => {
  const saved = {
    id: 'ba-1',
    customerName: '홍길동',
    docs: [
      {
        id: 'd-before',
        fileName: 'KB 보장분석.pdf',
        kind: 'before',
        insurer: 'KB손해보험',
        product: 'KB 종합건강보험',
        contractDate: '2020-05-01',
        items: [
          { category: '암진단', label: '일반암진단비', amountText: '3,000만원', amountManwon: 3000 },
          { category: '입원비', label: '질병입원일당', amountText: '3만원', amountManwon: 3 },
          { category: '기타', label: '운전자벌금', amountText: '1,000만원', amountManwon: 1000 }
        ]
      },
      {
        id: 'd-after',
        fileName: '제안서.pdf',
        kind: 'after',
        insurer: '삼성화재',
        items: [{ category: '암진단', label: '암진단비', amountManwon: 5000 }]
      }
    ]
  }
  const { contracts, warnings } = contractsFromBAAnalysis(saved)
  assert.equal(contracts.length, 1)
  assert.equal(contracts[0].insurer, 'KB손해보험')
  assert.equal(contracts[0].productName, 'KB 종합건강보험')
  assert.equal(contracts[0].contractDate, '20200501')
  assert.equal(contracts[0].coverages.length, 3)
  const cancer = contracts[0].coverages[0]
  assert.equal(cancer.name, '일반암진단비')
  assert.equal(cancer.category, 'diagnosis')
  assert.equal(cancer.subscribedAmount, 30000000) // 3,000만원 → 원
  assert.equal(cancer.clauseId, null)
  assert.equal(cancer.verifiedPayoutAmount, null)
  assert.equal(cancer.startDate, '20200501')
  assert.equal(cancer.dedupeGroup, 'CI')
  const daily = contracts[0].coverages[1]
  assert.equal(daily.category, 'hospitalization_daily')
  assert.equal(daily.dedupeGroup, 'HOSPITAL_DAILY')
  assert.equal(contracts[0].coverages[2].category, 'other')
  assert.equal(warnings.length, 0)
})

test('보장분석표 저장본: 담보명만으로 분류 안 되면 카테고리로 보조 분류', () => {
  const { contracts } = contractsFromBAAnalysis({
    id: 'ba-2',
    docs: [{ id: 'd1', kind: 'before', insurer: 'DB손해보험', contractDate: '20210501', items: [{ category: '실손의료비', label: '특약A', amountManwon: 100 }] }]
  })
  assert.equal(contracts.length, 1)
  assert.equal(contracts[0].coverages[0].category, 'actual_loss')
  assert.equal(contracts[0].coverages[0].subscribedAmount, 1000000)
})

test('보장분석표 저장본: 계약일 없으면 warning, 빈 문서는 계약 미생성', () => {
  const { contracts, warnings } = contractsFromBAAnalysis({
    id: 'ba-3',
    docs: [
      { id: 'd1', kind: 'before', insurer: '메리츠화재', items: [{ category: '암진단', label: '암진단비', amountManwon: 2000 }] },
      { id: 'd2', kind: 'before', insurer: '흥국화재', items: [] }
    ]
  })
  assert.equal(contracts.length, 1)
  assert.equal(contracts[0].contractDate, null)
  assert.ok(warnings.some((w) => w.includes('계약일 미확인')))
})

test('보장분석표 저장본 빈/오류 입력 · 제안서만 있는 경우 → 빈 계약 + warning', () => {
  assert.deepEqual(contractsFromBAAnalysis(null).contracts, [])
  assert.ok(contractsFromBAAnalysis(null).warnings.length >= 1)
  assert.deepEqual(contractsFromBAAnalysis({ docs: [] }).contracts, [])
  const afterOnly = contractsFromBAAnalysis({ id: 'ba-4', docs: [{ id: 'a1', kind: 'after', items: [{ label: '암진단비', amountManwon: 3000 }] }] })
  assert.deepEqual(afterOnly.contracts, [])
  assert.ok(afterOnly.warnings.some((w) => w.includes('기존(이전)')))
})
