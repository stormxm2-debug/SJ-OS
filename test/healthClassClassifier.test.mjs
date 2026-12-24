/**
 * 건강체 vs 간편(3.x.5) 자동 분류기 테스트 — AI 설계매니저 PR 1.
 * 실행: node --test test/healthClassClassifier.test.mjs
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

test('입력이 전혀 없으면 판정 보류(insufficient)', () => {
  const r = classify({})
  assert.equal(r.grade, 'insufficient')
  assert.equal(r.recommendedPlan, 'unknown')
  assert.equal(r.caution, mod.UW_CLASS_CAUTION)
})

test('모든 고지 문항 해당 없음 → 건강체(표준체)', () => {
  const r = classify({ disclosure: report({ totalRecords: 5, questions: report().questions }) })
  assert.equal(r.grade, 'standard')
  assert.equal(r.gradeLabel, '건강체(표준체)')
  assert.equal(r.recommendedPlan, 'standard')
  assert.equal(r.simplifiedCode, null)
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

test('최근 1년 이내 추가검사(재검사) → 간편 3.1.5', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y', 'check', [hit({ date: '20260601', status: 'check', reason: '검사 기록: 복부 초음파', disease: '복통' })]), q('q5y'), q('q5yMajor')] }) })
  assert.equal(r.grade, 'simplified')
  assert.equal(r.recommendedPlan, '3.1.5')
  assert.equal(r.simplifiedCode, '3.1.5')
})

test('5년 내 경력 시점에 따라 3.2.5 / 3.3.5 / 3.5.5 단계 추천', () => {
  const riv = (date) =>
    classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y'), q('q5y', 'need', [hit({ date, reason: '입원 4일', disease: '맹장염' })]), q('q5yMajor')] }) })
  assert.equal(riv('20250601').recommendedPlan, '3.2.5') // 18개월 전
  assert.equal(riv('20250601').grade, 'simplified')
  assert.equal(riv('20240401').recommendedPlan, '3.3.5') // 32개월 전
  assert.equal(riv('20240401').grade, 'simplified')
  assert.equal(riv('20221201').recommendedPlan, '3.5.5') // 48개월 전
  assert.equal(riv('20221201').grade, 'mild') // 초경증·장기 간편
  assert.equal(riv('20201101').grade, 'standard') // 5년 밖 — 다만 q5y 없음 가정
})

test('5년 이내 중대질환만 있으면 3.5.5 (초경증·장기 간편)', () => {
  const r = classify({ disclosure: report({ totalRecords: 1, questions: [q('q3m'), q('q1y'), q('q5y'), q('q5yMajor', 'need', [hit({ date: '20240601', reason: '고혈압 — 진료 3건', disease: '본태성 고혈압' })])] }) })
  assert.equal(r.grade, 'mild')
  assert.equal(r.recommendedPlan, '3.5.5')
})

test('체크박스: 최근 3개월 치료 진행 중 → 사전심사, 중대질환 진단 진행 중 → 사전심사', () => {
  assert.equal(classify({ checklist: { recent3mTreatment: true } }).grade, 'referral')
  assert.equal(classify({ checklist: { pendingDiagnosis: true } }).grade, 'referral')
  assert.match(classify({ checklist: { pendingDiagnosis: true } }).reasons.join(' '), /사전심사|미확정/)
})

test('체크박스: 1년/3년/5년 경력 → 3.1.5 / 3.3.5 / 3.5.5', () => {
  assert.equal(classify({ checklist: { hospitalization1y: true } }).recommendedPlan, '3.1.5')
  assert.equal(classify({ checklist: { hospitalization3y: true } }).recommendedPlan, '3.3.5')
  assert.equal(classify({ checklist: { history5y: true } }).recommendedPlan, '3.5.5')
  assert.equal(classify({ checklist: { additionalTest1y: true } }).recommendedPlan, '3.1.5')
  assert.equal(classify({ checklist: { major5y: true } }).recommendedPlan, '3.5.5')
})

test('만성질환(체크 또는 병력 문구) → 초경증·장기 간편 3.10.5', () => {
  const byCheck = classify({ checklist: { chronicDisease: true } })
  assert.equal(byCheck.grade, 'mild')
  assert.equal(byCheck.recommendedPlan, '3.10.5')
  const byText = classify({ medicalHistoryText: '2023년부터 고혈압 약 복용 중' })
  assert.equal(byText.recommendedPlan, '3.10.5')
  assert.match(byText.reasons.join(' '), /고혈압/)
})

test('만성질환 + 최근 경력이 함께 있으면 3.10.5로 안내하고 경력도 근거에 남긴다', () => {
  const r = classify({ checklist: { chronicDisease: true, hospitalization3y: true } })
  assert.equal(r.recommendedPlan, '3.10.5')
  assert.equal(r.reasons.length, 2)
  assert.match(r.reasons.join(' '), /3년/)
})

test('워커 JSON — 정규화 필드·요청 플랜·주의 문구·PII 없음', () => {
  const r = classify({ checklist: { hospitalization3y: true } })
  const payload = mod.toUwClassWorkerPayload(r, { today, requestedPlans: ['운전자', 'surgery', 'bogus'] })
  assert.equal(payload.schema, 'sj-os.underwriting-class.v1')
  assert.equal(payload.underwritingType, 'simplified')
  assert.equal(payload.simplifiedCode, '3.3.5')
  assert.equal(payload.lookback.historyYears, 3)
  assert.equal(payload.lookback.recentMonths, 3)
  assert.deepEqual(payload.requestedPlans, ['driver', 'surgery'])
  assert.equal(payload.caution, mod.UW_CLASS_CAUTION)
  assert.equal(JSON.stringify(payload).includes('김세종'), false)
  const parsed = JSON.parse(mod.toUwClassWorkerJson(r, { today, requestedPlans: ['driver'] }))
  assert.deepEqual(parsed.requestedPlans, ['driver'])
  assert.equal(parsed.generatedAt, today.toISOString())
})

test('워커 JSON — 표준체·사전심사는 simplifiedCode/lookback 이 비는 값으로 구분된다', () => {
  const std = mod.toUwClassWorkerPayload(classify({ disclosure: report({ totalRecords: 2 }) }), { today })
  assert.equal(std.underwritingType, 'standard')
  assert.equal(std.simplifiedCode, null)
  assert.equal(std.lookback.historyYears, null)
  const ref = mod.toUwClassWorkerPayload(classify({ checklist: { pendingDiagnosis: true } }), { today })
  assert.equal(ref.underwritingType, 'referral')
  assert.equal(ref.lookback, null)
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
