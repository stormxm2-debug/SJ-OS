/**
 * AI 설계매니저 1단계 한 화면 상담판 — 정적 렌더 회귀 테스트(합성 더미 데이터, 네트워크 없음).
 * 실행: node --test test/designManagerBoardUi.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const entry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import DesignManagerBoard from './src/renderer/src/components/health-record/DesignManagerBoard'
import { buildCareRecords } from './src/renderer/src/services/health-record/careWorkspace'
import { buildDisclosureReport } from './src/renderer/src/services/health-record/disclosureCheck'
export const renderBoard = (result, today, props = {}) => {
  const records = buildCareRecords(result)
  const disclosure = buildDisclosureReport(records, today)
  return renderToStaticMarkup(h(DesignManagerBoard, { records, disclosure, today, customerName: '김○수', resetKey: 't1', onOpenClaimFinder: () => {}, onOpenUploadFallback: () => {}, ...props }))
}
`
async function load() {
  const output = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: resolve('.') },
    bundle: true, format: 'cjs', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-dm-ui-')), file = join(dir, 'module.cjs')
  await writeFile(file, output.outputFiles[0].text)
  return createRequire(import.meta.url)(file)
}
const { renderBoard } = await load()

const today = new Date(2026, 11, 26)
// 후보(검토 후보 3.1.5) 상태가 되는 합성 더미 — 5년 안 입원·수술, 최근 3개월 기록 없음
const candidate = {
  resBasicTreatList: [
    { resTreatStartDate: '20250601', resHospitalName: '가상외과의원', resTreatType: '입원', resDiseaseName: '급성 충수염', resDiseaseCode: 'K35.8', resVisitDays: '4', resTotalAmount: 1200000, resDeductibleAmt: 300000, resPublicCharge: 900000 }
  ],
  resDetailTreatList: [{ resTreatStartDate: '20250601', resHospitalName: '가상외과의원', resTreatType: '수술', resCodeName: '충수절제술' }]
}
// 확인 필요 상태 + 코드/비용 자료 없음 카드 포함
const mixed = {
  resBasicTreatList: [
    { resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resTreatType: '외래', resDiseaseName: '무릎 관절증', resDiseaseCode: 'M17.9', resTotalAmount: 350000, resDeductibleAmt: 120000, resPublicCharge: 230000 },
    { resTreatStartDate: '20261001', resHospitalName: '가상내과', resTreatType: '외래', resDiseaseName: '상병코드 없는 기록' }
  ],
  resPrescribeDrugList: [{ resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resDrugName: '가상진통정', resTotalDosingdays: 5 }]
}

const attrOf = (html, testid) => html.match(new RegExp(`<button[^>]*data-testid="${testid}"[^>]*>`))?.[0] ?? ''
const blockAfter = (html, testid) => {
  const start = html.indexOf(`data-testid="${testid}"`)
  if (start < 0) return ''
  return html.slice(start, start + 4000)
}

test('상단 3단 요약과 검토 후보 표시 — 가입 가능 확정 표현 없음', () => {
  const html = renderBoard(candidate, today)
  assert.ok(html.includes('data-testid="dm-board"'))
  // 2026-12-28: 내부 개발용 라벨('C안 · AI 설계매니저 1단계'·'A + B 하이브리드') 제거 — 첫 화면은 '[고객명] 건강 체크'
  assert.ok(html.includes('건강 체크'))
  assert.ok(!html.includes('C안 · AI 설계매니저 1단계'))
  assert.ok(!html.includes('A + B 하이브리드'))
  assert.ok(!html.includes('한 화면 상담판'))
  assert.ok(html.includes('고지 후보') && html.includes('필수 확인'))
  assert.ok(html.includes('검토 후보'))
  assert.ok(html.includes('건강체·간편(3.x.5) 검토 후보') || html.includes('간편 3.1.5'))
  assert.ok(html.includes('확정 아님'))
  assert.ok(html.includes('청약서 고지의무를 대신하지 않습니다'))
  assert.ok(!/가입\s*가능/.test(html), '가입 가능 확정 표현 금지')
})

test('질환별 카드: 날짜·병원·치료·확인된 수술·약·비용 항목명 + 원본에 없는 항목 자료 없음', () => {
  const html = renderBoard(mixed, today)
  assert.ok(html.includes('무릎 관절증'))
  assert.ok(html.includes('상병코드 M17.9'))
  assert.ok(html.includes('상병코드 자료 없음')) // 코드 없는 기록은 '자료 없음'
  assert.ok(html.includes('2026.11.10') && html.includes('가상정형외과') && html.includes('통원'))
  assert.ok(html.includes('가상진통정 5일'))
  assert.ok(html.includes('본인부담금 120,000원'))
  assert.ok(html.includes('총진료비 350,000원'))
  assert.ok(html.includes('공단부담금 230,000원'))
  // 2026-12-28: '자료 없음' 빈 줄 도배 제거 — 원본에 없는 항목은 줄을 만들지 않는다
  assert.ok(!html.includes('비용 항목 자료 없음'))
  assert.ok(!html.includes('data-testid="dm-card-missing"'))
  assert.ok(!html.includes('자료 없음(원본 미제공)'))
  assert.ok(!html.includes('확인된 수술'), '수술 기록이 없는 카드에는 빈 수술 줄을 만들지 않는다')
})

test('차단: 초기에는 카톡 요약·확인값 복사가 잠기고, 고지 영향 항목만 체크박스로 노출된다', () => {
  const html = renderBoard(candidate, today)
  assert.match(attrOf(html, 'dm-copy-kakao'), /\bdisabled\b/)
  assert.match(attrOf(html, 'dm-copy-handoff'), /\bdisabled\b/)
  assert.ok(!attrOf(html, 'dm-open-claim-finder').includes('disabled')) // ① 보험금 발굴 이동은 항상 열림
  assert.ok(blockAfter(html, 'dm-gate-banner').includes('잠갔습니다'))
  assert.ok(html.includes('data-testid="dm-confirm-noncovered"'))
  assert.ok(html.includes('data-testid="dm-confirm-checkup"'))
  assert.ok(html.includes('data-testid="dm-confirm-recent-opinion"'))
  assert.ok(html.includes('고지 영향 · 차단'))
  assert.ok(html.includes('참고 · 차단 아님')) // 참고 항목은 차단하지 않음
  assert.ok(html.includes('비급여'))
  assert.ok(html.includes('건강검진'))
})

test('카톡 3줄 요약 미리보기: 3줄이고 병명·약명·병원명·상병코드가 없다', () => {
  const html = renderBoard(mixed, today)
  const preview = blockAfter(html, 'dm-kakao-preview')
  const ol = preview.slice(0, preview.indexOf('</ol>'))
  assert.equal((ol.match(/<li/g) ?? []).length, 3)
  assert.ok(ol.includes('청약서 고지의무를 대신하지 않습니다'))
  for (const secret of ['무릎', '관절증', '가상진통정', '가상정형외과', 'M17']) {
    assert.ok(!ol.includes(secret), `미리보기에 민감 상세가 들어가면 안 됨: ${secret}`)
  }
})

test('하단: 원본 펼치기·조회 실패 대안(0원 PDF 업로드·문답)·① 보험금 발굴 연결 버튼', () => {
  const html = renderBoard(candidate, today)
  assert.ok(html.includes('data-testid="dm-source"') && html.includes('원본 펼치기'))
  assert.ok(html.includes('data-testid="dm-fallback"'))
  assert.ok(html.includes('0원 심평원 PDF 업로드'))
  assert.ok(html.includes('문답으로 상담 이어가기'))
  assert.ok(html.includes('data-testid="dm-open-upload"'))
  assert.ok(html.includes('data-testid="dm-open-qa"'))
  assert.ok(html.includes('① 보험금 발굴·청구 검토'))
})

test('기록이 없어도 화면이 깨지지 않고 자료 없음·조회 대안을 안내한다', () => {
  const html = renderBoard({}, today)
  assert.ok(html.includes('조회된 진료기록이 없습니다'))
  assert.ok(html.includes('검토 전'))
  assert.ok(html.includes('0원 심평원 PDF 업로드'))
  assert.ok(!/가입\s*가능/.test(html))
})

// ─────────────────────────────────────────────────────────────────────────────
// C안(하이브리드) — 히어로 KPI·빠른 필터·보기 전환·FC 진료표
// ─────────────────────────────────────────────────────────────────────────────

test('C안 히어로: KPI 4칸(총 진료/질환·본인부담 합계·고지 후보·필수 확인) + 검토 후보 상태 필·진행 바', () => {
  const html = renderBoard(mixed, today)
  for (const id of ['dm-kpi-total', 'dm-kpi-cost', 'dm-top-disclosure', 'dm-top-confirm', 'dm-top-review', 'dm-total-deductible']) {
    assert.ok(html.includes(`data-testid="${id}"`), `히어로 요소 누락: ${id}`)
  }
  assert.ok(html.includes('총 진료/질환'))
  assert.ok(html.includes('본인부담 합계'))
  assert.ok(html.includes('건강체·간편(3.x.5) 검토 후보'))
  assert.ok(html.includes('role="progressbar"'))
  assert.ok(html.includes('120,000원')) // mixed 본인부담 합계
  // 기간 머리줄이 실제 집계와 같은 기간을 말한다 (2026-12-28 기간 표기 모순 수정)
  const periodLine = blockAfter(html, 'dm-period-summary')
  assert.ok(periodLine.includes('전체 · 진료'), `기간 머리줄: ${periodLine.slice(0, 60)}`)
  assert.ok(periodLine.includes('2'))
})

test('C안 빠른 필터: 전체/3개월/1년/5년 + 입원·수술 + 고지 후보 칩이 한 줄에 있고 기본은 전체', () => {
  const html = renderBoard(candidate, today)
  const filter = blockAfter(html, 'dm-quick-filter')
  for (const id of ['dm-filter-period-all', 'dm-filter-period-3m', 'dm-filter-period-1y', 'dm-filter-period-5y', 'dm-filter-admission', 'dm-filter-disclosure']) {
    assert.ok(html.includes(`data-testid="${id}"`), `필터 칩 누락: ${id}`)
  }
  const allTag = filter.slice(Math.max(0, filter.indexOf('data-testid="dm-filter-period-all"') - 160), filter.indexOf('data-testid="dm-filter-period-all"') + 60)
  assert.ok(allTag.includes('aria-pressed="true"'), '기본 필터는 전체여야 함')
  assert.ok(html.includes('입원·수술'))
  assert.ok(html.includes('overflow-x-auto')) // 모바일 가로 스크롤
})

test('C안 보기 전환: 기본은 질환 카드(추천) — 모든 카드는 접힘(자동 펼침 없음), 전체 진료표는 기본 비표시', () => {
  const html = renderBoard(candidate, today)
  assert.ok(html.includes('질환 카드 (추천)') && html.includes('전체 진료표 (FC용)'))
  const cardTab = html.slice(Math.max(0, html.indexOf('data-testid="dm-view-cards"') - 160), html.indexOf('data-testid="dm-view-cards"') + 60)
  assert.ok(cardTab.includes('aria-selected="true"'), '기본 보기는 질환 카드')
  assert.ok(html.includes('data-testid="dm-cards"'))
  assert.ok(!html.includes('data-testid="dm-table"'))
  // 2026-12-28: '상병 정보음' 카드 자동 펼침 제거 — 기본은 전부 접힘
  assert.ok(!html.includes('data-testid="dm-card-timeline"'))
  assert.ok(html.includes('dm-card-toggle'))
  assert.ok(!html.includes('data-testid="dm-visit"'))
  // 펼치는 길은 남아 있다(테스트·미리보기용 초기 펼침)
  const opened = renderBoard(candidate, today, { initialExpandedCardIds: ['dm-card-0'] })
  assert.ok(opened.includes('data-testid="dm-card-timeline"'))
  assert.ok(opened.includes('data-testid="dm-visit"'))
})

test('C안 전체 진료표(FC용): 12열 머리글·정렬 버튼·CSV 다운로드·가로 스크롤 컨테이너, 없는 값은 —', () => {
  const html = renderBoard(mixed, today, { initialView: 'table' })
  assert.ok(html.includes('data-testid="dm-table"'))
  const tableTab = html.slice(Math.max(0, html.indexOf('data-testid="dm-view-table"') - 160), html.indexOf('data-testid="dm-view-table"') + 60)
  assert.ok(tableTab.includes('aria-selected="true"'), '진료표 보기 탭이 활성화되어야 함')
  const table = blockAfter(html, 'dm-table-wrap')
  for (const label of ['진료일', '병원', '진료과', '구분', '병명', '처치/수술', '처방일수', '총진료비', '본인부담금', '공단부담금', '고지상태', '실손지급']) {
    assert.ok(table.includes(label), `진료표 열 누락: ${label}`)
  }
  for (const key of ['date', 'hospital', 'department', 'kind', 'disease', 'procedures', 'medicationDays', 'total', 'deductible', 'publicCharge', 'disclosure', 'payout']) {
    assert.ok(html.includes(`data-testid="dm-sort-${key}"`), `정렬 버튼 누락: ${key}`)
  }
  assert.ok(html.includes('data-testid="dm-table-csv"'))
  assert.ok(html.includes('CSV 다운로드'))
  // 390px에서도 페이지가 넘치지 않도록 표 전용 가로 스크롤 컨테이너 안에 표를 둔다
  const scroll = html.slice(html.indexOf('data-testid="dm-table-scroll"') - 200, html.indexOf('data-testid="dm-table-scroll"') + 100)
  assert.ok(scroll.includes('overflow-x-auto'))
  assert.ok(html.includes('min-w-[1080px]'))
  assert.ok(html.includes('data-testid="dm-table-row"'))
  assert.ok(html.includes('무릎 관절증'))
  assert.ok(html.includes('>—<')) // 진료과 등 원본에 없는 값
  assert.ok(!/가입\s*가능/.test(html))
})

// ─────────────────────────────────────────────────────────────────────────────
// 실손형 보장 지급 자동 대조 — 버튼·입력 패널·카드/표 배지·안전 문구 (합성 더미)
// ─────────────────────────────────────────────────────────────────────────────

const payoutForKnee = [
  {
    rows: 'r1',
    coNm: '가상생명',
    goodsNm: '가상 실손의료비보장보험',
    polNo: 'POL-DUMMY-001',
    orgnAccdOccrDtm: '20261110',
    pmntAmt: '350,000',
    dtlPmntList: [
      { rows: 'd1', pmntDt: '20261112', pmntClass: '실손', pmntResnNm: '통원', pmntJgmnRstNm: '정상', pmntAmt: '120,000' }
    ]
  }
]
// 입원·수술(정액형 별도 확인 대상) 카드 — 2025-06-01 진료와 2일 차이 나는 지급일 → 근처 날짜 매칭
const payoutNearSurgery = [
  {
    rows: 'r2',
    coNm: '가상손해보험',
    goodsNm: '가상 실손의료비보장보험',
    polNo: 'POL-DUMMY-002',
    orgnAccdOccrDtm: '20250603',
    pmntAmt: '900,000',
    dtlPmntList: [
      { rows: 'd2', pmntDt: '20250603', pmntClass: '실손', pmntResnNm: '입원', pmntJgmnRstNm: '정상', pmntAmt: '900,000' }
    ]
  }
]

test('실손 대조: 1번 파란 카드에 [실손 확인 · 가입 열기] 버튼과 실손형 한정 안내가 있고, 대조 전 카드·표는 미대조', () => {
  const html = renderBoard(mixed, today)
  const btn = html.match(/<button[^>]*data-testid="dm-payout-open"[^>]*>/)?.[0] ?? ''
  assert.ok(btn.length > 0)
  assert.ok(html.includes('실손 확인 · 가입 열기'))
  assert.ok(html.includes('data-testid="dm-card-money"'))
  assert.ok(html.includes('여기서 얼마 받으셨어요?'))
  assert.ok(html.includes('실손형 보장 지급내역만 대조되며, 수술비·진단비·일당 등 정액형은 별도 확인이 필요합니다.'))
  assert.ok(html.includes('data-testid="dm-card-payout"'))
  assert.ok(html.includes('실손 지급 미대조'))
  assert.ok(!html.includes('data-testid="dm-payout-drawer"')) // 기본은 닫힘
})

test('실손 대조 입력 패널: 비밀번호 type=password·autoComplete=off·저장 안 함 안내·실손형 한정 안내', () => {
  const html = renderBoard(mixed, today, { initialPayoutOpen: true })
  const drawer = blockAfter(html, 'dm-payout-drawer')
  assert.ok(drawer.includes('data-testid="dm-payout-id"'))
  const pwInput = html.match(/<input[^>]*data-testid="dm-payout-pw"[^>]*>/)?.[0] ?? ''
  assert.match(pwInput, /type="password"/)
  assert.match(pwInput, /autoComplete="off"/i)
  assert.ok(drawer.includes('비밀번호는 저장되지 않고 조회 즉시 폐기됩니다'))
  assert.ok(drawer.includes('실손형 보장 지급내역만 대조되며, 수술비·진단비·일당 등 정액형은 별도 확인이 필요합니다.'))
  assert.ok(drawer.includes('조회해서 대조'))
})

test('실손 대조 결과: 카드 배지 — ✅ 실손 지급 확인·🔍 지급기록 없음·근처 날짜 매칭·정액 별도 확인', () => {
  const paid = renderBoard(mixed, today, { initialPayoutRecords: payoutForKnee, initialExpandedCardIds: ['dm-card-0'] })
  assert.ok(paid.includes('data-testid="dm-payout-summary"'))
  assert.ok(paid.includes('실손 지급 대조 결과'))
  assert.ok(paid.includes('지급 확인 1건'))
  assert.ok(paid.includes('지급기록 없음 1건'))
  assert.ok(paid.includes('실손 지급 확인 · 120,000원'))
  assert.ok(paid.includes('지급기록 없음 · 청구 확인 필요'))
  assert.ok(paid.includes('2026.11.12 지급'))
  assert.ok(paid.includes('심사결과 정상'))
  assert.ok(!paid.includes('실손 지급 미대조'))

  // 수술·입원 카드: 근처 날짜 매칭은 확인 필요로 정직하게, 정액형은 별도 확인
  const near = renderBoard(candidate, today, { initialPayoutRecords: payoutNearSurgery, initialExpandedCardIds: ['dm-card-0'] })
  assert.ok(near.includes('근처 날짜 매칭 — 확인 필요'))
  assert.ok(near.includes('2일 차이'))
  assert.ok(near.includes('data-testid="dm-card-fixed-benefit"'))
  assert.ok(near.includes('정액 별도 확인'))
  assert.ok(near.includes('수술비·진단비·입원일당 등 정액형은 별도 확인이 필요합니다'))
})

test('실손 대조 안전 고지 — 지급 확정 아님 문구가 결과 요약과 입력 패널 모두에 보인다', () => {
  const paid = renderBoard(mixed, today, { initialPayoutRecords: payoutForKnee })
  assert.ok(paid.includes('data-testid="dm-payout-disclaimer"'))
  assert.ok(paid.includes('지급 여부는 보험사 심사 기준이며 매칭 결과는 지급 확정이 아닙니다'))
  const drawer = renderBoard(mixed, today, { initialPayoutOpen: true })
  const panel = blockAfter(drawer, 'dm-payout-drawer')
  assert.ok(panel.includes('data-testid="dm-payout-disclaimer-drawer"'))
  assert.ok(panel.includes('지급 여부는 보험사 심사 기준이며 매칭 결과는 지급 확정이 아닙니다'))
})

test('실손 대조 결과: FC 진료표 실손지급 열과 CSV에 그대로 들어간다', () => {
  const html = renderBoard(mixed, today, { initialView: 'table', initialPayoutRecords: payoutForKnee })
  assert.ok(html.includes('data-testid="dm-table-payout"'))
  assert.ok(html.includes('실손 지급 확인 · 120,000원'))
  assert.ok(html.includes('지급기록 없음 · 청구 확인 필요'))
  assert.ok(html.includes('12열 표'))
})

test('실손 대조 결과가 있어도 카톡 3줄 요약·인계 확인값에는 민감 정보가 들어가지 않는다', () => {
  const html = renderBoard(mixed, today, { initialPayoutRecords: payoutForKnee })
  const preview = blockAfter(html, 'dm-kakao-preview')
  const ol = preview.slice(0, preview.indexOf('</ol>'))
  for (const secret of ['무릎', '관절증', '가상생명', '가상정형외과', 'POL-DUMMY', '120,000']) {
    assert.ok(!ol.includes(secret), `카톡 요약에 들어가면 안 됨: ${secret}`)
  }
  assert.ok(!/가입\s*가능/.test(html))
})

// ─────────────────────────────────────────────────────────────────────────────
// 내보험다보여 아이디 찾기 · 비밀번호 찾기 — 탭·단계 화면 (합성 더미)
// ─────────────────────────────────────────────────────────────────────────────

const CAPTCHA_IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const recBlock = (html) => {
  const start = html.indexOf('data-testid="dm-recovery"')
  return start < 0 ? '' : html.slice(start)
}

test('내보험다보여 찾기 탭: 로그인 폼 아래에 아이디 찾기·비밀번호 찾기 탭이 있고 기본은 로그인 탭', () => {
  const html = renderBoard(mixed, today, { initialPayoutOpen: true })
  const tabs = blockAfter(html, 'dm-recovery-tabs')
  assert.ok(tabs.includes('data-testid="dm-recovery-tab-login"'))
  assert.ok(tabs.includes('data-testid="dm-recovery-tab-find_id"'))
  assert.ok(tabs.includes('data-testid="dm-recovery-tab-find_pw"'))
  assert.ok(tabs.includes('아이디 찾기'))
  assert.ok(tabs.includes('비밀번호 찾기'))
  assert.ok(!html.includes('data-testid="dm-recovery"'), '기본은 로그인 탭')
  assert.ok(html.includes('data-testid="dm-payout-id"'))
})

test('아이디 찾기 1단계(정보 입력): 성명·생년월일·성별·통신사(문서 코드)·휴대폰·문자 SMS/PASS — 아이디 입력칸은 없다', () => {
  const html = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'form' }
  })
  const rec = recBlock(html)
  assert.ok(rec.includes('data-testid="dm-rec-name"'))
  assert.ok(rec.includes('data-testid="dm-rec-birth"'))
  assert.ok(rec.includes('data-testid="dm-rec-gender"'))
  assert.ok(rec.includes('data-testid="dm-rec-mobileco"'))
  assert.ok(rec.includes('data-testid="dm-rec-mobileno"'))
  assert.ok(rec.includes('data-testid="dm-rec-authtype-mobile"'))
  assert.ok(rec.includes('data-testid="dm-rec-authtype-app"'))
  assert.ok(rec.includes('문자 SMS') && rec.includes('PASS 앱'))
  for (const code of ['SKT', 'KTF', 'LGT', 'SKM', 'KTM', 'LGM']) assert.ok(rec.includes(`value="${code}"`), `통신사 코드 ${code}`)
  assert.ok(rec.includes('보안문자 받기'))
  assert.ok(rec.includes('입력한 정보는 저장되지 않고 요청에만 사용됩니다'))
  assert.ok(!rec.includes('data-testid="dm-rec-userid"'), '아이디 찾기에는 아이디 입력이 없다')
  assert.ok(!html.includes('data-testid="dm-payout-id"'), '찾기 탭에서는 로그인 입력폼을 숨긴다')
})

test('비밀번호 찾기 1단계: 내보험다보여 아이디 입력칸이 함께 있다', () => {
  const html = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_pw', stage: 'form' }
  })
  const rec = recBlock(html)
  assert.ok(rec.includes('data-testid="dm-rec-userid"'))
  assert.ok(rec.includes('비밀번호 찾기'))
  // 단계 표시: 1 정보 입력 → 2 보안문자 → 3 인증번호 → 4 새 비밀번호 → 5 완료
  assert.ok(rec.includes('data-testid="dm-rec-step-change"'))
  assert.ok(rec.includes('4 새 비밀번호'))
})

test('보안문자 단계: captcha_img(data URL) 를 img 로 그리고 숫자 입력→확인 버튼', () => {
  const html = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'captcha', captchaImage: CAPTCHA_IMG }
  })
  const rec = recBlock(html)
  const img = rec.match(/<img[^>]*data-testid="dm-rec-captcha-img"[^>]*>/)?.[0] ?? ''
  assert.ok(img.length > 0)
  assert.ok(img.includes(`src="${CAPTCHA_IMG}"`))
  assert.ok(rec.includes('data-testid="dm-rec-captcha-input"'))
  assert.ok(rec.includes('data-testid="dm-rec-captcha-submit"'))
  assert.ok(rec.includes('확인하고 인증번호 받기'))
  // PASS 선택 시 버튼 문구가 바뀐다
  const app = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'captcha', authType: 'app', captchaImage: CAPTCHA_IMG }
  })
  assert.ok(app.includes('확인하고 PASS 인증 요청'))
  // 이미지가 없으면 안내 문구
  const noImg = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'captcha' }
  })
  assert.ok(noImg.includes('보안문자 이미지를 불러오지 못했습니다. 다시 요청해 주세요.'))
})

test('인증번호 단계: 인증번호 입력 + 받을 곳(휴대폰 문자/이메일) — 비밀번호 찾기는 아이디·임시비밀번호 안내', () => {
  const html = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_pw', stage: 'sms', userId: 'gildong01', mobileNo: '01012345678' }
  })
  const rec = recBlock(html)
  assert.ok(rec.includes('data-testid="dm-rec-sms-input"'))
  assert.ok(rec.includes('data-testid="dm-rec-sendmethod"'))
  assert.ok(rec.includes('value="mobile"') && rec.includes('value="email"'))
  assert.ok(rec.includes('인증 확인 · 임시비밀번호 받기'))
  assert.ok(rec.includes('gildong01'))
  assert.ok(rec.includes('010****5678'), '휴대폰번호는 가려서 안내')
  assert.ok(!rec.includes('01012345678'), '휴대폰번호 전체를 화면 안내에 쓰지 않는다')
  const idFind = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'sms', mobileNo: '01012345678' }
  })
  assert.ok(idFind.includes('인증 확인 · 아이디 받기'))
  // PASS 는 인증번호 입력칸 없이 안내
  const pass = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'sms', authType: 'app' }
  })
  assert.ok(pass.includes('PASS 앱에서 인증을 완료한 뒤'))
  assert.ok(!pass.includes('data-testid="dm-rec-sms-input"'))
})

test('새 비밀번호 단계(비밀번호 찾기): 임시·새·확인 모두 type=password·autoComplete=off, 건너뛰기 가능', () => {
  const html = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_pw', stage: 'change', userId: 'gildong01' }
  })
  const rec = recBlock(html)
  for (const id of ['dm-rec-tmp-pw', 'dm-rec-new-pw', 'dm-rec-new-pw2']) {
    const chunk = rec.slice(0, rec.indexOf(`data-testid="${id}"`))
    const input = rec.slice(rec.indexOf(`data-testid="${id}"`) - 400, rec.indexOf(`data-testid="${id}"`))
    assert.ok(chunk.length > 0)
    assert.ok(input.includes('type="password"'), `${id} type=password`)
    assert.ok(input.includes('autoComplete="off"'), `${id} autoComplete=off`)
  }
  assert.ok(rec.includes('data-testid="dm-rec-change-submit"'))
  assert.ok(rec.includes('비밀번호 변경'))
  assert.ok(rec.includes('data-testid="dm-rec-skip"'))
  assert.ok(rec.includes('건너뛰고 로그인으로'))
})

test('완료 단계: 아이디 찾기 — 받은 아이디 입력(또는 응답에 오면 표시) + 1탭 로그인 칸 채우기', () => {
  const typed = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'done', guide: '가입된 아이디를 휴대폰 문자로 보냈습니다.' }
  })
  assert.ok(typed.includes('data-testid="dm-rec-done"'))
  assert.ok(typed.includes('data-testid="dm-rec-received-id"'))
  assert.ok(typed.includes('로그인 화면으로 채우기'))
  assert.ok(typed.includes('가입된 아이디를 휴대폰 문자로 보냈습니다.'))
  const found = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: { action: 'find_id', stage: 'done', foundId: 'gildong01' }
  })
  assert.ok(found.includes('data-testid="dm-rec-found-id"'))
  assert.ok(found.includes('gildong01'))
  assert.ok(!found.includes('data-testid="dm-rec-received-id"'))
})

test('오류 안내: 찾기 단계 오류는 role=alert 로 보이고, 색·문구가 로그인 오류와 분리된다', () => {
  const html = renderBoard(mixed, today, {
    initialPayoutOpen: true,
    initialRecovery: {
      action: 'find_id',
      stage: 'captcha',
      captchaImage: CAPTCHA_IMG,
      error: '아이디 찾기에 실패했습니다. [C002] 보안문자가 일치하지 않습니다.'
    }
  })
  assert.ok(html.includes('role="alert"'))
  assert.ok(html.includes('data-testid="dm-rec-error"'))
  assert.ok(html.includes('보안문자가 일치하지 않습니다'))
  assert.ok(!html.includes('data-testid="dm-payout-error"'), '찾기 오류를 로그인 오류 칸에 섞지 않는다')
})
