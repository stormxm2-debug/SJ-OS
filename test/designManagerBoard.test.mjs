/**
 * AI 설계매니저 1단계 한 화면 상담판 — 순수 로직 테스트.
 * 실행: node --test test/designManagerBoard.test.mjs
 *
 * ★ 합성 더미 데이터만 사용(실고객 정보 없음).
 * ★ 확인: 상단 검토 후보(확정 아님)·질환별 카드(원본에 없는 항목 자료 없음)·인라인 확인 질문·
 *   고지 영향 미확인 항목만 차단·카톡 3줄 요약(병명·약명 제외)·확인값(2단계 인계) 최소 요약.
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
  const dir = await mkdtemp(join(tmpdir(), 'sj-dm-board-'))
  const file = join(dir, 'module.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}
const board = await load('src/renderer/src/services/health-record/designManagerBoard.ts')
const care = await load('src/renderer/src/services/health-record/careWorkspace.ts')

const today = new Date(2026, 11, 26) // 2026-12-26 (금요일 아님, 고정 기준일)

// 합성 더미 진료내역 — 하이픈·PDF 정규화 필드 그대로(resBasicTreatList/resDetailTreatList/resPrescribeDrugList).
const dummy = {
  resBasicTreatList: [
    {
      resTreatStartDate: '20250601', resHospitalName: '가상외과의원', resDepartment: '외과', resTreatType: '입원',
      resDiseaseName: '급성 충수염', resDiseaseCode: 'K35.8', resVisitDays: '4',
      resTotalAmount: 1200000, resDeductibleAmt: 300000, resPublicCharge: 900000
    },
    {
      resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resTreatType: '외래',
      resDiseaseName: '무릎 관절증', resDiseaseCode: 'M17.9',
      resTotalAmount: 350000, resDeductibleAmt: 120000, resPublicCharge: 230000
    }
  ],
  resDetailTreatList: [
    { resTreatStartDate: '20250601', resHospitalName: '가상외과의원', resTreatType: '수술', resCodeName: '충수절제술' },
    { resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resTreatType: '처치', resCodeName: '물리치료' }
  ],
  resPrescribeDrugList: [
    { resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resDrugName: '가상진통정', resIngredients: '아세트아미노펜', resTotalDosingdays: 5 }
  ]
}
// 3개월 이내 기록이 없고 1년 밖 5년 안 입원·수술만 있는 경우 → '검토 후보' (3.1.5)
const candidateRecords = care.buildCareRecords({
  resBasicTreatList: [dummy.resBasicTreatList[0]],
  resDetailTreatList: [dummy.resDetailTreatList[0]]
})

test('원본 비용 필드(총진료비·공단부담금)를 보존하고 없으면 null(자료 없음)', () => {
  const recs = care.buildCareRecords(dummy)
  const op = recs.find((r) => r.disease === '급성 충수염')
  assert.equal(op.selfPay, 300000)
  assert.equal(op.totalAmount, 1200000)
  assert.equal(op.publicCharge, 900000)
  const medOnly = care.buildCareRecords({ resPrescribeDrugList: [{ resTreatStartDate: '20261110', resHospitalName: '가상약국', resDrugName: '가상약', resTotalDosingdays: 3 }] })[0]
  assert.equal(medOnly.totalAmount, null)
  assert.equal(medOnly.publicCharge, null)
})

test('상단 요약: 고지 후보·확인 필요 건수와 질환별 카드(날짜·치료·약·확인된 수술·비용 항목명)', () => {
  const b = board.buildDesignManagerBoard(care.buildCareRecords(dummy), { today })
  assert.ok(b.summary.totalRecords >= 2)
  assert.ok(b.summary.disclosureNeedCount >= 2)
  assert.ok(b.summary.questions.some((q) => q.id === 'q3m' && q.status === 'need'))
  assert.ok(b.summary.questions.some((q) => q.id === 'q5y' && q.status === 'need'))

  const knee = b.cards.find((c) => c.disease === '무릎 관절증')
  assert.ok(knee)
  assert.equal(knee.code, 'M17.9')
  assert.equal(knee.visits.length, 1)
  assert.equal(knee.visits[0].dateLabel, '2026.11.10')
  assert.equal(knee.visits[0].hospital, '가상정형외과')
  assert.equal(knee.visits[0].kind, '통원')
  assert.deepEqual(knee.medications, [{ name: '가상진통정', days: 5 }])
  assert.deepEqual(knee.surgeryNames, []) // '물리치료'는 수술 아님
  assert.equal(knee.costTotals.deductible, 120000)
  assert.equal(knee.costTotals.total, 350000)
  assert.equal(knee.costTotals.publicCharge, 230000)

  const appendicitis = b.cards.find((c) => c.disease === '급성 충수염')
  assert.ok(appendicitis)
  assert.equal(appendicitis.visits[0].kind, '입원')
  assert.equal(appendicitis.visits[0].admissionDays, 4)
  assert.deepEqual(appendicitis.surgeryNames, ['충수절제술']) // 원본 처치명 그대로
  assert.ok(appendicitis.disclosureTags.includes('최근 5년 이내'))
  assert.equal(appendicitis.costTotals.deductible, 300000)
})

test("원본에 없는 부상병·수술코드·검사수치는 추정하지 않고 '자료 없음' 항목으로 명시", () => {
  const b = board.buildDesignManagerBoard(care.buildCareRecords(dummy), { today })
  for (const card of b.cards) {
    assert.ok(card.missingFields.includes('부상병'))
    assert.ok(card.missingFields.includes('수술코드'))
    assert.ok(card.missingFields.includes('검사수치'))
  }
  // 상병코드가 없는 기록은 '상병코드'도 자료 없음으로 표시
  const noCode = board.buildDesignManagerBoard(
    care.buildCareRecords({ resBasicTreatList: [{ resTreatStartDate: '20261110', resHospitalName: '가상의원', resTreatType: '외래', resDiseaseName: '상병코드 없는 기록' }] }),
    { today }
  )
  assert.equal(noCode.cards[0].code, '')
  assert.ok(noCode.cards[0].missingFields.includes('상병코드'))
  // 비용 항목이 전혀 없는 기록은 hasAny=false → 화면에서 '비용 항목 자료 없음'
  const medOnly = board.buildDesignManagerBoard(
    care.buildCareRecords({ resPrescribeDrugList: [{ resTreatStartDate: '20261110', resHospitalName: '가상약국', resDrugName: '가상약', resTotalDosingdays: 3 }] }),
    { today }
  )
  assert.equal(medOnly.cards[0].costTotals.hasAny, false)
})

test("검토 후보: 건강체·간편(3.x.5)은 '검토 후보'로만 표시하고 가입 가능 확정 표현을 쓰지 않는다", () => {
  const b = board.buildDesignManagerBoard(candidateRecords, { today })
  assert.equal(b.summary.reviewCandidate.badge, '검토 후보')
  assert.equal(b.summary.reviewCandidate.plan, '3.1.5')
  assert.match(b.summary.reviewCandidate.planLabel, /3\.1\.5/)
  assert.ok(!/가입\s*가능/.test(JSON.stringify(b.summary.reviewCandidate)))
  assert.ok(!/가입\s*가능/.test(b.disclaimer))
  assert.match(b.disclaimer, /확정 아님/)
  assert.match(b.disclaimer, /청약서 고지의무를 대신하지 않습니다/)
})

test('입력이 없거나 최근 3개월 기록이 있으면 검토 후보가 아니라 검토 전/확인 필요', () => {
  assert.equal(board.buildDesignManagerBoard([], { today }).summary.reviewCandidate.badge, '검토 전')
  const recent = board.buildDesignManagerBoard(care.buildCareRecords({
    resBasicTreatList: [{ resTreatStartDate: '20261110', resHospitalName: '가상의원', resTreatType: '외래', resDiseaseName: '감기', resDiseaseCode: 'J00' }]
  }), { today })
  assert.equal(recent.summary.reviewCandidate.badge, '확인 필요')
})

test('인라인 확인 항목: 비급여·최근 검사·최근 소견은 항상, 날짜·입원일수·유형 미확인은 해당할 때만', () => {
  const clean = board.buildDesignManagerBoard(candidateRecords, { today })
  const ids = clean.confirmItems.map((i) => i.id)
  assert.ok(ids.includes('noncovered') && ids.includes('checkup') && ids.includes('recent-opinion'))
  assert.ok(!ids.includes('undated') && !ids.includes('admission-days') && !ids.includes('unknown-kind'))
  // 참고 항목(차단 아님)도 함께 안내
  assert.ok(clean.confirmItems.some((i) => i.id === 'cost-check' && i.affectsDisclosure === false))
  assert.ok(clean.confirmItems.some((i) => i.id === 'missing-source' && i.affectsDisclosure === false))

  const gap = board.buildDesignManagerBoard(care.buildCareRecords({
    resBasicTreatList: [
      { resTreatStartDate: '', resHospitalName: '가상의원', resTreatType: '입원', resDiseaseName: '입원일수 미상', resDiseaseCode: 'A00', resVisitDays: '' },
      { resTreatStartDate: '20260110', resHospitalName: '가상의원', resTreatType: '', resDiseaseName: '유형 미기재', resDiseaseCode: 'B00' }
    ]
  }), { today })
  const gapIds = gap.confirmItems.map((i) => i.id)
  assert.ok(gapIds.includes('undated'))
  assert.ok(gapIds.includes('admission-days'))
  assert.ok(gapIds.includes('unknown-kind')) // 진료유형 미기재 또는 확인 필요
})

test('차단: 고지에 영향 주는 미확인 항목만 잠그고, 체크하면 즉시 열린다', () => {
  const b = board.buildDesignManagerBoard(candidateRecords, { today })
  const blocking = b.confirmItems.filter((i) => i.affectsDisclosure)
  const nonBlocking = b.confirmItems.filter((i) => !i.affectsDisclosure)
  assert.ok(blocking.length >= 3 && nonBlocking.length >= 2)

  // 참고 항목만 체크된 상태 → 여전히 차단(고지 영향 항목이 미확인)
  const onlyRef = board.buildSendGate(b.confirmItems, Object.fromEntries(nonBlocking.map((i) => [i.id, true])))
  assert.equal(onlyRef.blocked, true)
  assert.equal(onlyRef.pendingCount, blocking.length)

  // 참고 항목은 하나도 안 체크해도 고지 영향 항목을 다 체크하면 열린다(전체 차단 아님)
  const allBlocking = board.buildSendGate(b.confirmItems, Object.fromEntries(blocking.map((i) => [i.id, true])))
  assert.equal(allBlocking.blocked, false)
  assert.equal(allBlocking.pendingCount, 0)

  // 하나씩 체크하면 pending 이 줄어든다
  const partial = board.buildSendGate(b.confirmItems, { [blocking[0].id]: true })
  assert.equal(partial.pendingCount, blocking.length - 1)
  assert.equal(partial.blocked, true)
  assert.deepEqual(partial.pendingIds, blocking.slice(1).map((i) => i.id))

  // 비차단 항목만 있는 목록은 처음부터 열려 있다
  assert.equal(board.buildSendGate(nonBlocking, {}).blocked, false)
})

test('카톡 3줄 요약: 정확히 3줄, 병명·약명·병원명·상병코드·민감 진료내용 제외', () => {
  const b = board.buildDesignManagerBoard(care.buildCareRecords(dummy), { today })
  const blocking = b.confirmItems.filter((i) => i.affectsDisclosure)
  const gate = board.buildSendGate(b.confirmItems, Object.fromEntries(blocking.map((i) => [i.id, true])))
  const s = board.buildKakaoSummary(b, gate)
  assert.equal(s.lines.length, 3)
  assert.equal(s.text.split('\n').length, 3)
  assert.match(s.text, /고지 후보 \d+건/)
  assert.match(s.text, /확인 필요 0건/)
  assert.match(s.text, /다음 절차/)
  assert.match(s.text, /청약서 고지의무를 대신하지 않습니다/)
  for (const secret of ['충수', '무릎', '관절증', '가상진통정', '아세트아미노펜', '가상병원', '가상외과의원', '가상정형외과', 'K35', 'M17', '수술']) {
    assert.ok(!s.text.includes(secret), `카톡 요약에 민감 상세가 들어가면 안 됨: ${secret}`)
  }
  // 차단 상태(미확인 남음)에서도 3줄 유지, 확인 필요 건수만 안내
  const blocked = board.buildKakaoSummary(b, board.buildSendGate(b.confirmItems, {}))
  assert.equal(blocked.lines.length, 3)
  assert.match(blocked.text, new RegExp(`확인 필요 ${blocking.length}건`))
  assert.ok(!blocked.text.includes('충수'))
})

test('확인값(2단계 인계): 민감 상세 제외 최소 요약 + 게이트 상태 반영', () => {
  const b = board.buildDesignManagerBoard(candidateRecords, { today })
  const blocking = b.confirmItems.filter((i) => i.affectsDisclosure)
  const blockedGate = board.buildSendGate(b.confirmItems, {})
  const locked = board.buildHandoffPayload(b, blockedGate, { customerName: '김○수' })
  assert.equal(locked.schema, 'sj-os.design-manager.stage1-handoff.v1')
  assert.equal(locked.sendable, false)
  assert.equal(locked.checks.pending.length, blocking.length)
  assert.equal(locked.checks.confirmed.length, 0)
  assert.equal(locked.reviewCandidate.recommendedPlan, '3.1.5')
  assert.equal(locked.reviewCandidate.status, '검토 후보')
  const json = JSON.stringify(locked)
  for (const secret of ['급성 충수염', '충수절제술', '가상외과의원', 'K35']) assert.ok(!json.includes(secret))
  assert.ok(!/가입\s*가능/.test(json))

  const openGate = board.buildSendGate(b.confirmItems, Object.fromEntries(blocking.map((i) => [i.id, true])))
  const open = board.buildHandoffPayload(b, openGate, { customerName: '김○수' })
  assert.equal(open.sendable, true)
  assert.equal(open.checks.pending.length, 0)
  assert.equal(open.checks.confirmed.length, blocking.length)
  assert.equal(open.customerName, '김○수')
})

test('조회 실패 대안: 0원 PDF 업로드·문답 안내가 항상 함께 제공된다', () => {
  const b = board.buildDesignManagerBoard([], { today })
  assert.deepEqual(b.fallback.map((f) => f.id), ['pdf', 'qa'])
  assert.match(b.fallback[0].title, /PDF 업로드/)
  assert.match(b.fallback[1].description, /문답|확인 질문/)
  assert.equal(b.cards.length, 0)
})

// ─────────────────────────────────────────────────────────────────────────────
// C안(하이브리드) 화면 도우미 — 히어로 통계 · 기간/조건 필터 · 진료표 행 · 정렬 · CSV
// ─────────────────────────────────────────────────────────────────────────────

const cData = {
  resBasicTreatList: [
    {
      resTreatStartDate: '20250601', resHospitalName: '가상외과의원', resDepartment: '외과', resTreatType: '입원',
      resDiseaseName: '급성 충수염', resDiseaseCode: 'K35.8', resVisitDays: '4',
      resTotalAmount: 1200000, resDeductibleAmt: 300000, resPublicCharge: 900000
    },
    {
      resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resDepartment: '정형외과', resTreatType: '외래',
      resDiseaseName: '무릎 관절증', resDiseaseCode: 'M17.9',
      resTotalAmount: 350000, resDeductibleAmt: 120000, resPublicCharge: 230000
    },
    {
      resTreatStartDate: '20261120', resHospitalName: '가상정형외과', resDepartment: '정형외과', resTreatType: '외래',
      resDiseaseName: '무릎 관절증', resDiseaseCode: 'M17.9',
      resTotalAmount: 90000, resDeductibleAmt: 30000, resPublicCharge: 60000
    },
    {
      resTreatStartDate: '20200101', resHospitalName: '가상내과', resDepartment: '', resTreatType: '외래',
      resDiseaseName: '오래된 위염', resDiseaseCode: 'K29.7'
    }
  ],
  resDetailTreatList: [
    { resTreatStartDate: '20250601', resHospitalName: '가상외과의원', resTreatType: '수술', resCodeName: '충수절제술' },
    { resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resTreatType: '처치', resCodeName: '물리치료' },
    { resTreatStartDate: '20261120', resHospitalName: '가상정형외과', resTreatType: '처치', resCodeName: '물리치료' }
  ],
  resPrescribeDrugList: [
    { resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resDrugName: '가상진통정', resTotalDosingdays: 5 },
    { resTreatStartDate: '20261120', resHospitalName: '가상정형외과', resDrugName: '가상진통정', resTotalDosingdays: 3 }
  ]
}
const cRecords = care.buildCareRecords(cData)
const cBoard = board.buildDesignManagerBoard(cRecords, { today })

test('진료과(resDepartment)를 보존하고, 방문마다 처치 목록·고지 태그를 담는다', () => {
  const knee = cRecords.find((r) => r.date === '20261110')
  assert.equal(knee.department, '정형외과')
  const b = board.buildDesignManagerBoard(cRecords, { today })
  const card = b.cards.find((c) => c.disease === '무릎 관절증')
  const v = card.visits.find((x) => x.date === '20261110')
  assert.equal(v.department, '정형외과')
  assert.ok(v.procedures.includes('물리치료'))
  assert.ok(v.disclosureTags.length > 0)
  assert.ok(v.disclosureTags.includes('최근 3개월 이내'))
})

test('히어로 통계: 진료·질환·병원·입원·수술·처방약·고지대상·본인부담 합계·최근 진료·최다 질환', () => {
  const h = board.buildBoardHeroStats(cBoard.cards)
  assert.equal(h.totalVisits, 4)
  assert.equal(h.diseaseCount, 3)
  assert.equal(h.hospitalCount, 3)
  assert.equal(h.inpatientCount, 1)
  assert.equal(h.inpatientDays, 4)
  assert.equal(h.surgeryCount, 1)
  assert.equal(h.medicationCount, 1)
  assert.ok(h.disclosureDiseaseCount >= 2)
  assert.equal(h.totalDeductible, 300000 + 120000 + 30000)
  assert.equal(h.latestDate, '20261120')
  assert.equal(h.topDisease.disease, '무릎 관절증')
  assert.equal(h.topDisease.visitCount, 2)
  // 빈 카드 목록이면 0/널
  const empty = board.buildBoardHeroStats([])
  assert.equal(empty.totalVisits, 0)
  assert.equal(empty.topDisease, null)
  assert.equal(empty.latestDate, '')
})

test('기간 필터: 3개월 안 방문만 남기고 카드 합계를 다시 계산하며, 날짜 미확인 방문은 빠진다', () => {
  const f3m = board.filterDiseaseCards(cBoard.cards, { period: '3m', admissionSurgery: false, disclosureOnly: false }, today)
  const names = f3m.map((c) => c.disease)
  assert.ok(names.includes('무릎 관절증'))
  assert.ok(!names.includes('급성 충수염'))
  assert.ok(!names.includes('오래된 위염'))
  const knee = f3m.find((c) => c.disease === '무릎 관절증')
  assert.equal(knee.visitCount, 2)
  assert.equal(knee.costTotals.deductible, 150000)
  // 1년 필터에서도 2025-06 입원·수술은 제외
  const f1y = board.filterDiseaseCards(cBoard.cards, { period: '1y', admissionSurgery: false, disclosureOnly: false }, today)
  assert.ok(!f1y.some((c) => c.disease === '급성 충수염'))
  // 전체는 원본 그대로
  const all = board.filterDiseaseCards(cBoard.cards, { period: 'all', admissionSurgery: false, disclosureOnly: false }, today)
  assert.equal(all, cBoard.cards)
  // 날짜 미확인 방문은 기간 필터에서 빠진다
  const undated = board.buildDesignManagerBoard(care.buildCareRecords({
    resBasicTreatList: [{ resTreatStartDate: '', resHospitalName: '가상의원', resTreatType: '외래', resDiseaseName: '날짜 미상' }]
  }), { today })
  assert.equal(board.filterDiseaseCards(undated.cards, { period: '5y', admissionSurgery: false, disclosureOnly: false }, today).length, 0)
  assert.equal(board.filterDiseaseCards(undated.cards, { period: 'all', admissionSurgery: false, disclosureOnly: false }, today).length, 1)
})

test('조건 필터: 입원·수술은 입원/수술 방문만, 고지 후보는 고지 문항에 걸린 방문만', () => {
  const adm = board.filterDiseaseCards(cBoard.cards, { period: 'all', admissionSurgery: true, disclosureOnly: false }, today)
  assert.equal(adm.length, 1)
  assert.equal(adm[0].disease, '급성 충수염')
  assert.equal(adm[0].visits.length, 1)
  assert.deepEqual(adm[0].surgeryNames, ['충수절제술'])

  const disc = board.filterDiseaseCards(cBoard.cards, { period: 'all', admissionSurgery: false, disclosureOnly: true }, today)
  assert.ok(disc.length >= 1)
  assert.ok(disc.every((c) => c.visits.every((v) => v.disclosureTags.length > 0)))
  // 5년 밖(2020) 기록은 고지 문항에 걸리지 않는다
  assert.ok(!disc.some((c) => c.disease === '오래된 위염'))

  // 두 조건을 같이: 3개월 + 고지 후보
  const both = board.filterDiseaseCards(cBoard.cards, { period: '3m', admissionSurgery: false, disclosureOnly: true }, today)
  assert.ok(both.length >= 1 && both.every((c) => c.disease === '무릎 관절증'))
})

test('전체 진료표 행: 12열 값(진료과·처치·처방일수·금액·고지상태·실손지급)과 없는 값 null 유지', () => {
  const rows = board.buildVisitTableRows(cBoard.cards)
  assert.equal(rows.length, 4)
  // 기본은 진료일 최신순
  assert.equal(rows[0].date, '20261120')
  assert.equal(rows[rows.length - 1].date, '20200101')
  const knee11 = rows.find((r) => r.date === '20261110')
  assert.equal(knee11.disease, '무릎 관절증')
  assert.equal(knee11.code, 'M17.9')
  assert.equal(knee11.department, '정형외과')
  assert.equal(knee11.kind, '통원')
  assert.equal(knee11.proceduresText, '물리치료')
  assert.equal(knee11.medicationDays, 5)
  assert.equal(knee11.total, 350000)
  assert.equal(knee11.deductible, 120000)
  assert.equal(knee11.hasCost, true)
  assert.equal(knee11.publicCharge, 230000)
  assert.equal(knee11.disclosureStatus, '고지 후보')
  assert.ok(knee11.disclosureLabel.includes('3개월'))
  // 실손 지급 대조 전에는 미대조(대조 결과를 넘기면 그 결과가 붙는다)
  assert.equal(knee11.payoutStatus, 'not_checked')
  assert.equal(knee11.payoutLabel, '미대조')
  assert.equal(knee11.payoutAmount, null)
  // 원본에 없는 값은 만들어내지 않는다
  const old = rows.find((r) => r.date === '20200101')
  assert.equal(old.department, '')
  assert.equal(old.proceduresText, '')
  assert.equal(old.medicationDays, null)
  assert.equal(old.total, null)
  assert.equal(old.publicCharge, null)
  assert.equal(old.hasCost, false)
  assert.equal(old.disclosureStatus, '—')
})

test('진료표 정렬: 금액·처방일수 정렬에서 null(자료 없음)은 방향과 무관하게 뒤로 간다', () => {
  const rows = board.buildVisitTableRows(cBoard.cards)
  const desc = board.sortVisitTableRows(rows, 'total', 'desc')
  assert.equal(desc[0].total, 1200000)
  assert.equal(desc[1].total, 350000)
  assert.equal(desc[2].total, 90000)
  assert.equal(desc[3].total, null)
  const asc = board.sortVisitTableRows(rows, 'total', 'asc')
  assert.equal(asc[0].total, 90000)
  assert.equal(asc[asc.length - 1].total, null)
  // 처방일수: 5일 → 3일 → null → null
  const med = board.sortVisitTableRows(rows, 'medicationDays', 'desc')
  assert.equal(med[0].medicationDays, 5)
  assert.equal(med[1].medicationDays, 3)
  assert.equal(med[2].medicationDays, null)
  // 날짜 오름차순
  const dateAsc = board.sortVisitTableRows(rows, 'date', 'asc')
  assert.equal(dateAsc[0].date, '20200101')
  // 고지 상태: 고지 후보가 앞, '—'는 뒤
  const disc = board.sortVisitTableRows(rows, 'disclosure', 'desc')
  assert.equal(disc[0].disclosureStatus, '고지 후보')
  assert.equal(disc[disc.length - 1].disclosureStatus, '—')
})

test('진료표 CSV: 12열 헤더·BOM·원본에 없는 값은 빈칸/자료 없음·쉼표/따옴표 이스케이프', () => {
  const rows = board.buildVisitTableRows(cBoard.cards)
  const csv = board.buildVisitTableCsv(rows)
  assert.ok(csv.startsWith('\uFEFF'))
  const lines = csv.slice(1).trimEnd().split('\r\n')
  assert.equal(lines.length, 1 + rows.length)
  assert.equal(lines[0], '진료일,병원,진료과,구분,병명,처치·수술,처방일수,총진료비,본인부담금,공단부담금,고지상태,실손지급')
  const knee = lines.find((l) => l.startsWith('2026.11.10,'))
  assert.ok(knee.includes('가상정형외과,정형외과,통원,무릎 관절증 (M17.9),물리치료,5일,350000,120000,230000,고지 후보'))
  assert.ok(knee.endsWith(',미대조'))
  const old = lines.find((l) => l.startsWith('2020.01.01,'))
  assert.ok(old.includes('가상내과,자료 없음,통원,오래된 위염 (K29.7),자료 없음,,,,,'))
  assert.ok(old.endsWith(',미대조'))
  // 쉼표·따옴표·줄바꿈이 든 병원명은 따옴표로 감싼다
  const tricky = board.buildVisitTableRows(board.buildDesignManagerBoard(care.buildCareRecords({
    resBasicTreatList: [{ resTreatStartDate: '20261110', resHospitalName: '가상"병원", 본관', resTreatType: '외래', resDiseaseName: '감기' }]
  }), { today }).cards)
  const tCsv = board.buildVisitTableCsv(tricky)
  assert.ok(tCsv.includes('"가상""병원"", 본관"'))
})
