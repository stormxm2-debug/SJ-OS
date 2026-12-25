/**
 * 건강체 vs 간편(3.x.5) 자동 분류기 테스트 — AI 설계매니저 PR 1 + 2026-12-25 고도화.
 * 실행: node --test test/healthClassClassifier.test.mjs
 *
 * ★ 3.N.5 기준: 세 문항(3개월 / N년 입원·수술 / 5년 중대질환)에 모두 "아니오"여야 통과.
 *   → 통과 가능한 유형 중 가운데 숫자가 가장 큰 유형을 추천하고, 기간 경계는 양 끝 포함(금감원).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function load(src) {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-uwclass-'))
  const file = join(dir, 'module.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}
const mod = await load('src/shared/insurance/healthClassClassifier.ts')
const plans = await load('src/shared/insurance/designPlans.ts')
const disclosure = await load('src/renderer/src/services/health-record/disclosureCheck.ts')

const today = new Date(2026, 11, 10) // 2026-12-10
const hit = (o) => ({ date: '20261001', status: 'need', reason: '입원 3일', disease: '폐렴', hospital: '가상병원', ...o })
const q = (id, status = 'none', hits = []) => ({ id, title: id, detail: '', status, hits })
const report = (over = {}) => ({
  questions: [q('q3m', 'none', []), q('q1y', 'none', []), q('q5y', 'none', []), q('q5yMajor', 'none', [])],
  undatedCount: 0,
  totalRecords: 0,
  ...over
})
const classify = (input) => mod.classifyUnderwriting({ today, ...input })

/** q5y 입원·수술 hit 하나만 있는 리포트(표준심사 불가 → 간편 단계 확인용). */
const hipReport = (date, extra = {}) =>
  report({
    totalRecords: 1,
    ...extra,
    questions: [q('q3m'), q('q1y'), q('q5y', 'need', [hit({ key: 'q5y-adm:1', date, reason: '입원 4일', disease: '맹장염' })]), q('q5yMajor')]
  })

test('입력이 전혀 없으면 판정 보류(insufficient)', () => {
  const r = classify({})
  assert.equal(r.grade, 'insufficient')
  assert.equal(r.recommendedPlan, 'unknown')
  assert.equal(r.caution, mod.UW_CLASS_CAUTION)
})

test('진료내역 0건인 빈 리포트는 건강체로 단정하지 않는다(판정 보류)', () => {
  const r = classify({ disclosure: report({ totalRecords: 0 }) })
  assert.equal(r.grade, 'insufficient')
  assert.equal(r.recommendedPlan, 'unknown')
  assert.match(r.reasons.join(' '), /0건/)
})

test('병력 메모만 있고 자동으로 읽을 항목이 없으면 판정 보류', () => {
  const r = classify({ medicalHistoryText: '2021년 맹장 수술함' })
  assert.equal(r.grade, 'insufficient')
  assert.equal(r.recommendedPlan, 'unknown')
})

test('모든 고지 문항 해당 없음 → 건강체(표준체)', () => {
  const r = classify({ disclosure: report({ totalRecords: 5, questions: report().questions }) })
  assert.equal(r.grade, 'standard')
  assert.equal(r.gradeLabel, '건강체(표준체)')
  assert.equal(r.recommendedPlan, 'standard')
  assert.equal(r.simplifiedCode, null)
  assert.match(r.reasons.join(' '), /해당하는.*없습니다/)
})

test('최근 3개월 입원·수술·투약(need) → 사전심사·확인 필요', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m', 'need', [hit({ date: '20261101' })]), q('q1y'), q('q5y'), q('q5yMajor')] }) })
  assert.equal(r.grade, 'referral')
  assert.equal(r.recommendedPlan, 'referral')
  assert.match(r.reasons.join(' '), /3개월/)
})

test('최근 3개월 단순 통원(check)도 확인 필요로 단정하지 않는다', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m', 'check', [hit({ date: '20261120', status: 'check', reason: '진찰·치료(통원)', disease: '감기' })]), q('q1y'), q('q5y'), q('q5yMajor')] }) })
  assert.equal(r.grade, 'referral')
  assert.match(r.reasons.join(' '), /통원|확인/)
})

test('날짜 미확인 기록이 있으면 직접 확인 필요', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, undatedCount: 1 }) })
  assert.equal(r.grade, 'referral')
  assert.match(r.reasons.join(' '), /날짜/)
})

test('5년 내 중대질환(암 등 간편 5년 문항 대상) → 간편 통과 불가, 사전심사·확인 필요', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y'), q('q5y'), q('q5yMajor', 'need', [hit({ date: '20240601', reason: '암 — 진료 3건', disease: '위암' })])] }) })
  assert.equal(r.grade, 'referral')
  assert.equal(r.recommendedPlan, 'referral')
  assert.match(r.reasons.join(' '), /중대질환/)
  assert.equal(r.flags.simplifiedMajor5y, true)
})

test('5년 내 고혈압·당뇨만 있으면 간편 문항엔 해당 없음 → 표준 불가, 3.10.5(초경증·장기 간편)', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y'), q('q5y'), q('q5yMajor', 'need', [hit({ date: '20240601', reason: '고혈압 — 진료 3건', disease: '본태성 고혈압' })])] }) })
  assert.equal(r.grade, 'mild')
  assert.equal(r.recommendedPlan, '3.10.5')
  assert.equal(r.flags.simplifiedMajor5y, false)
})

test('체크박스: 최근 3개월 치료 → 사전심사, 중대질환 진단 진행 중 → 사전심사, 5년 내 중대질환 체크 → 사전심사', () => {
  assert.equal(classify({ checklist: { recent3mTreatment: true } }).grade, 'referral')
  assert.equal(classify({ checklist: { pendingDiagnosis: true } }).grade, 'referral')
  assert.match(classify({ checklist: { pendingDiagnosis: true } }).reasons.join(' '), /사전심사|미확정/)
  const major = classify({ checklist: { major5y: true } })
  assert.equal(major.grade, 'referral')
  assert.match(major.reasons.join(' '), /고혈압·당뇨|사전심사/)
})

test('경계값: 정확히 3개월 전(양 끝 포함)은 최근 3개월 문항, 하루 지나면 해당 없음', () => {
  // 2026-12-10 기준 3개월 전 = 2026-09-10 (포함)
  const exactly = classify({
    disclosure: report({
      totalRecords: 2,
      questions: [
        q('q3m', 'check', [hit({ date: '20260910', status: 'check', reason: '진찰·치료(통원)', disease: '감기' })]),
        q('q1y'),
        q('q5y'),
        q('q5yMajor')
      ]
    })
  })
  assert.equal(exactly.grade, 'referral')
  const outside = classify({
    disclosure: report({
      totalRecords: 1,
      questions: [
        q('q3m'),
        q('q1y'),
        q('q5y', 'need', [hit({ key: 'q5y-visit:x', date: '20260909', reason: '같은 질환 치료 7회(7일 이상)', disease: '요통' })]),
        q('q5yMajor')
      ]
    })
  })
  // 3개월 밖 → 3개월 문항은 통과. 7일 이상 치료(입원·수술 아님)만 있으면 간편 문항엔 걸리지 않는다.
  assert.equal(outside.grade, 'mild')
  assert.equal(outside.recommendedPlan, '3.10.5')
  assert.equal(outside.flags.recent3m, false)
})

test('경계값: 정확히 1년 전 입원은 3.1.5 문항 안 → 3.0.5, 하루 지나면 3.1.5', () => {
  const exact1y = classify({ disclosure: hipReport('20251210') }) // 정확히 12개월 전(포함)
  assert.equal(exact1y.grade, 'simplified')
  assert.equal(exact1y.recommendedPlan, '3.0.5')
  assert.equal(exact1y.simplifiedCode, '3.0.5')
  assert.match(exact1y.reasons.join(' '), /1년 이내/)

  const over1y = classify({ disclosure: hipReport('20251209') }) // 1년 전일보다 하루 전 → 1년 밖
  assert.equal(over1y.recommendedPlan, '3.1.5')
  assert.equal(over1y.grade, 'simplified')
})

test('경계값: 2·3·5·10년 경계에서 한 단계씩 정확히 내려간다', () => {
  // 정확히 N년 전(양 끝 포함)은 N년 문항에 걸린다 → 한 단계 낮은 유형.
  assert.equal(classify({ disclosure: hipReport('20241210') }).recommendedPlan, '3.1.5') // 정확히 2년 전 → 3.2.5 불가
  assert.equal(classify({ disclosure: hipReport('20241209') }).recommendedPlan, '3.2.5') // 2년 밖
  assert.equal(classify({ disclosure: hipReport('20231210') }).recommendedPlan, '3.2.5') // 정확히 3년 전 → 3.3.5 불가
  assert.equal(classify({ disclosure: hipReport('20231209') }).recommendedPlan, '3.3.5') // 3년 밖
  assert.equal(classify({ disclosure: hipReport('20211210') }).recommendedPlan, '3.3.5') // 정확히 5년 전 → 3.5.5 불가
  assert.equal(classify({ disclosure: hipReport('20211209') }).recommendedPlan, '3.5.5') // 5년 밖
  assert.equal(classify({ disclosure: hipReport('20161210') }).recommendedPlan, '3.5.5') // 정확히 10년 전 → 3.10.5 불가
  assert.equal(classify({ disclosure: hipReport('20161209') }).recommendedPlan, '3.10.5') // 10년 밖
})

test('정확히 5년 전 입원이 건강체(표준체)로 새지 않는다(회귀)', () => {
  // 2026-12-10 기준 5년 문항 경계(2021-12-10 포함) → 표준심사 불가.
  const r = classify({ disclosure: hipReport('20211210') })
  assert.notEqual(r.grade, 'standard')
  assert.equal(r.recommendedPlan, '3.3.5')
})

test('q5y의 7일 이상 치료·30일 이상 투약(key q5y-visit/q5y-med)은 입원·수술 문항과 무관하다', () => {
  const r = classify({
    disclosure: report({
      totalRecords: 2,
      questions: [
        q('q3m'),
        q('q1y'),
        q('q5y', 'need', [
          hit({ key: 'q5y-visit:1', date: '20250601', reason: '같은 질환 치료 7회(7일 이상)', disease: '요통' }),
          hit({ key: 'q5y-med:2', date: '20241001', reason: '같은 질환 투약 합계 40일(30일 이상)', disease: '역류성식도염' })
        ]),
        q('q5yMajor')
      ]
    })
  })
  assert.equal(r.flags.history5y, true)
  assert.equal(r.recommendedPlan, '3.10.5')
})

test('key 없는 구형 hit은 reason 문구로 입원·수술을 판별한다', () => {
  const hip = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y'), q('q5y', 'need', [hit({ date: '20250601', reason: '입원 4일', disease: '맹장염' })]), q('q5yMajor')] }) })
  assert.equal(hip.recommendedPlan, '3.1.5')
  const med = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y'), q('q5y', 'need', [hit({ date: '20250601', reason: '같은 질환 투약 합계 40일(30일 이상)', disease: '역류성식도염' })]), q('q5yMajor')] }) })
  assert.equal(med.recommendedPlan, '3.10.5')
})

test('최근 1년 이내 추가검사(재검사)만 있으면 표준 불가 → 간편 3.10.5', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y', 'check', [hit({ date: '20260601', status: 'check', reason: '검사 기록: 복부 초음파', disease: '복통' })]), q('q5y'), q('q5yMajor')] }) })
  assert.equal(r.grade, 'mild')
  assert.equal(r.recommendedPlan, '3.10.5')
})

test('체크박스: 1년 내 입원·수술 → 3.0.5, 3년 내 → 3.1.5, 5년 내 → 3.3.5, 1년 내 추가검사 → 3.10.5', () => {
  assert.equal(classify({ checklist: { hospitalization1y: true } }).recommendedPlan, '3.0.5')
  assert.equal(classify({ checklist: { hospitalization3y: true } }).recommendedPlan, '3.1.5')
  assert.equal(classify({ checklist: { history5y: true } }).recommendedPlan, '3.3.5')
  assert.equal(classify({ checklist: { additionalTest1y: true } }).recommendedPlan, '3.10.5')
  // 1년 내 체크가 함께 있으면 가장 최근(3.0.5)으로 보수적으로 판정
  assert.equal(classify({ checklist: { hospitalization1y: true, hospitalization3y: true, history5y: true } }).recommendedPlan, '3.0.5')
})

test('만성질환(체크 또는 병력 문구) → 초경증·장기 간편 3.10.5', () => {
  const byCheck = classify({ checklist: { chronicDisease: true } })
  assert.equal(byCheck.grade, 'mild')
  assert.equal(byCheck.recommendedPlan, '3.10.5')
  const byText = classify({ medicalHistoryText: '2023년부터 고혈압 약 복용 중' })
  assert.equal(byText.recommendedPlan, '3.10.5')
  assert.match(byText.reasons.join(' '), /고혈압/)
})

test('만성질환 + 입원·수술 이력이 함께 있으면 입원·수술 시점 기준 단계(예: 3년 내 체크 → 3.1.5)로 내려간다', () => {
  const r = classify({ checklist: { chronicDisease: true, hospitalization3y: true } })
  assert.equal(r.recommendedPlan, '3.1.5')
  assert.equal(r.grade, 'simplified')
  assert.match(r.reasons.join(' '), /표준심사 문항 해당/)
})

test('실제 고지의무 리포트(disclosureCheck) 연동 — 경계·상병코드·계속치료 구분', () => {
  const rec = (o) => ({ key: JSON.stringify(o), date: '20261201', hospital: '가상의원', disease: '감기', code: 'J00', side: '', kind: '통원', surgery: false, admissionDays: null, medications: [], procedures: [], selfPay: 0, ...o })
  const fromRecords = (records) => classify({ disclosure: disclosure.buildDisclosureReport(records, today) })

  // 정확히 3개월 전 통원(2026-09-10) → 3개월 문항 포함 → 사전심사
  assert.equal(fromRecords([rec({ date: '20260910', code: 'J00' })]).grade, 'referral')
  // 하루 지난 통원(2026-09-09) → 문항 해당 없음 → 표준체
  assert.equal(fromRecords([rec({ date: '20260909', code: 'J00' })]).grade, 'standard')

  // 정확히 5년 전 입원(2021-12-10, 5년 문항 포함) → 표준체 아님 + 3.5.5 문항에도 걸림 → 3.3.5
  assert.equal(fromRecords([rec({ date: '20211210', kind: '입원', admissionDays: 3, code: 'K35' })]).recommendedPlan, '3.3.5')
  // 하루 지난 입원(2021-12-09) → 5년 문항 밖 → 표준체
  assert.equal(fromRecords([rec({ date: '20211209', kind: '입원', admissionDays: 3, code: 'K35' })]).recommendedPlan, 'standard')

  // 7일 이상 치료(같은 질환 7회, 3개월 밖) vs 6회(단발성)
  const visits = (n) => Array.from({ length: n }, (_, i) => rec({ date: `2024030${i + 1}`, code: 'M54.5', disease: '요통' }))
  assert.equal(fromRecords(visits(7)).recommendedPlan, '3.10.5')
  assert.equal(fromRecords(visits(6)).recommendedPlan, 'standard')

  // 투약 합계 30일 vs 29일
  assert.equal(fromRecords([rec({ date: '20240401', code: 'K21', disease: '역류성식도염', medications: [{ name: '약', ingredient: '', days: 30, flu: false }] })]).recommendedPlan, '3.10.5')
  assert.equal(fromRecords([rec({ date: '20240401', code: 'K21', disease: '역류성식도염', medications: [{ name: '약', ingredient: '', days: 29, flu: false }] })]).recommendedPlan, 'standard')

  // 상병코드: 위암(C16) → 간편 5년 중대질환 문항 대상 → 사전심사 / 고혈압(I10) → 3.10.5
  assert.equal(fromRecords([rec({ date: '20240101', code: 'C16', disease: '위암' })]).recommendedPlan, 'referral')
  assert.equal(fromRecords([rec({ date: '20240101', code: 'I10', disease: '본태성 고혈압' })]).recommendedPlan, '3.10.5')
})

test('워커 JSON — 정규화 필드·요청 플랜·주의 문구·PII 없음', () => {
  const r = classify({ checklist: { hospitalization3y: true } })
  const payload = mod.toUwClassWorkerPayload(r, { today, requestedPlans: ['운전자', 'surgery', 'bogus'] })
  assert.equal(payload.schema, 'sj-os.underwriting-class.v1')
  assert.equal(payload.underwritingType, 'simplified')
  assert.equal(payload.simplifiedCode, '3.1.5')
  assert.equal(payload.lookback.historyYears, 1)
  assert.equal(payload.lookback.recentMonths, 3)
  assert.deepEqual(payload.requestedPlans, ['driver', 'surgery'])
  assert.equal(payload.caution, mod.UW_CLASS_CAUTION)
  assert.equal(JSON.stringify(payload).includes('김세종'), false)
  const parsed = JSON.parse(mod.toUwClassWorkerJson(r, { today, requestedPlans: ['driver'] }))
  assert.deepEqual(parsed.requestedPlans, ['driver'])
  assert.equal(parsed.generatedAt, today.toISOString())
})

test('워커 JSON — 3.0.5는 historyYears 0, 표준체·사전심사는 simplifiedCode/lookback 이 비는 값으로 구분된다', () => {
  const minimal = mod.toUwClassWorkerPayload(classify({ checklist: { hospitalization1y: true } }), { today })
  assert.equal(minimal.simplifiedCode, '3.0.5')
  assert.equal(minimal.lookback.historyYears, 0)
  assert.equal(minimal.underwritingType, 'simplified')

  const std = mod.toUwClassWorkerPayload(classify({ disclosure: report({ totalRecords: 2 }) }), { today })
  assert.equal(std.underwritingType, 'standard')
  assert.equal(std.simplifiedCode, null)
  assert.equal(std.lookback.historyYears, null)
  const ref = mod.toUwClassWorkerPayload(classify({ checklist: { pendingDiagnosis: true } }), { today })
  assert.equal(ref.underwritingType, 'referral')
  assert.equal(ref.lookback, null)
})

test('고객 설명용 쉬운 요약 문구 — 이름·추천·근거·주의 포함, 복사 그대로 쓸 수 있는 평문', () => {
  const r = classify({ disclosure: hipReport('20250601'), medicalHistoryText: '' })
  const text = mod.buildUwClassSummaryText(r, { customerName: '홍길동' })
  assert.match(text, /\[건강체·간편 자동 분류\] 홍길동 고객님/)
  assert.match(text, /▶ 추천: 간편 3\.1\.5 \(3개월 \/ 1년 \/ 5년\)/)
  assert.ok(text.includes(r.reasons[0]))
  assert.ok(text.includes(mod.UW_CLASS_CAUTION))
  const none = mod.buildUwClassSummaryText(classify({}))
  assert.match(none, /판정 보류/)
  assert.match(none, /심평원 진료내역을 불러오거나/)
})

test('3.N.5 라벨·기간 표가 3.0.5까지 일관된다', () => {
  assert.equal(mod.UW_SIMPLIFIED_LOOKBACK_YEARS['3.0.5'], 0)
  assert.equal(mod.UW_SIMPLIFIED_LOOKBACK_YEARS['3.10.5'], 10)
  assert.deepEqual([...mod.UW_SIMPLIFIED_ORDER], ['3.10.5', '3.5.5', '3.3.5', '3.2.5', '3.1.5', '3.0.5'])
  assert.match(mod.UW_PLAN_LABEL['3.0.5'], /입원·수술 문항 없음/)
  assert.match(mod.UW_PLAN_LABEL['3.1.5'], /1년/)
})

test('설계 플랜 — 정규화·토글·태그 폴백 왕복', () => {
  assert.deepEqual(plans.normalizeDesignPlans(['운전자', 'surgery', 'plan:dental', 'nope', 'driver']), ['driver', 'surgery', 'dental'])
  assert.deepEqual(plans.toggleDesignPlan(['driver'], 'nursing'), ['driver', 'nursing'])
  assert.deepEqual(plans.toggleDesignPlan(['driver', 'nursing'], 'driver'), ['nursing'])
  const tags = plans.withPlanTags(['VIP', 'plan:driver'], ['comprehensive', 'dental'])
  assert.deepEqual(tags, ['VIP', 'plan:comprehensive', 'plan:dental'])
  assert.deepEqual(plans.resolveStoredPlans([], tags), ['comprehensive', 'dental'])
  assert.deepEqual(plans.resolveStoredPlans(['nursing'], tags), ['nursing'])
  assert.deepEqual(plans.encodePlanTags(['driver']), ['plan:driver'])
  assert.deepEqual(
    plans.designPlanWorkerList(['comprehensive', 'driver']).map((p) => p.code),
    ['driver', 'comprehensive']
  )
})

test('requested_plans 컬럼 없음 에러만 폴백 트리거로 인식한다', () => {
  assert.equal(plans.isMissingRequestedPlansColumnError({ code: '42703', message: "column customers.requested_plans does not exist" }), true)
  assert.equal(plans.isMissingRequestedPlansColumnError({ code: 'PGRST204', message: "Could not find the 'requested_plans' column of 'customers' in the schema cache" }), true)
  assert.equal(plans.isMissingRequestedPlansColumnError({ code: '42703', message: 'column customers.foo does not exist' }), false)
  assert.equal(plans.isMissingRequestedPlansColumnError({ code: '23505', message: 'duplicate key' }), false)
  assert.equal(plans.isMissingRequestedPlansColumnError(null), false)
})
