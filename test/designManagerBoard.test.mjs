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
