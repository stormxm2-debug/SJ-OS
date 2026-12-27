/**
 * 건강기록 조회 첫 화면 1→2→3 초심플 카드 + 💬 FC 바로 읽기 + 신규 고객 가입 QR/링크 불변식 (2026-12-28).
 *
 *  - 1번 파란 카드: 수술 N회 · 입원 N회 · 통원 N회(선택 기간의 실제 진료기록 기준) + '여기서 얼마 받으셨어요?'
 *  - 2번 카드: 건강체 OK(초록) / 간편보험 추천해요(노랑) + 쉬운 이유 1줄 — 확정 아님
 *  - 3번 코랄 카드: 3개월/5년 고지 대상 병원만 날짜·병원명·배지, 나머지는 접힘
 *  - FC 바로 읽기: 증상 추정·질문 멘트·종수술비 참고(확정 아님)·보험료 예시(FC 수정·기기 저장)
 *  - 신규·미가입 고객: 고정 주소 QR·링크(고객 정보 없음) + 3줄 안내
 * 실행: node --test test/hira123Cards.test.mjs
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
export { buildDesignManagerBoard } from './src/renderer/src/services/health-record/designManagerBoard'
export {
  CREDIT4U_SIGNUP_GUIDE,
  CREDIT4U_SIGNUP_URL,
  FC_SCRIPT_SAFETY,
  buildDisclosureHospitals,
  buildFcQuote,
  buildFcScript,
  buildSimpleUwCard,
  formatPremiumBand,
  formatShortDateKo
} from './src/renderer/src/services/health-record/designManagerBoard'
export { fcScriptKey, loadFcScriptPrefs, saveFcScriptPrefs } from './src/renderer/src/services/health-record/fcScriptStore'
`
async function load() {
  const output = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: resolve('.') },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    tsconfig: 'tsconfig.web.json',
    jsx: 'automatic',
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-hira123-'))
  const file = join(dir, 'module.cjs')
  await writeFile(file, output.outputFiles[0].text)
  return createRequire(import.meta.url)(file)
}
const B = await load()
const { renderBoard } = B

const today = new Date(2026, 11, 26)

// 가상 더미 — 최근 3개월(2026-09-28 피부과) · 5년(2025-08-30 내과) · 오래된 기록(2020)
const dummy = {
  resBasicTreatList: [
    { resTreatStartDate: '20260928', resHospitalName: '튼튼기쁨한의원', resDepartment: '한방내과', resTreatType: '외래', resDiseaseName: '피부 가려움', resDiseaseCode: 'L29.9', resTotalAmount: 90000, resDeductibleAmt: 27000, resPublicCharge: 63000 },
    { resTreatStartDate: '20260830', resHospitalName: '멘파위비뇨기과', resDepartment: '비뇨의학과', resTreatType: '외래', resDiseaseName: '방광염', resDiseaseCode: 'N30.0', resTotalAmount: 120000, resDeductibleAmt: 36000, resPublicCharge: 84000 },
    { resTreatStartDate: '20260406', resHospitalName: '미르신경외과의원', resDepartment: '신경외과', resTreatType: '입원', resDiseaseName: '추간판장애', resDiseaseCode: 'M51.2', resVisitDays: '3', resTotalAmount: 1480000, resDeductibleAmt: 444000, resPublicCharge: 1036000 },
    { resTreatStartDate: '20250601', resHospitalName: '한빛외과의원', resDepartment: '외과', resTreatType: '입원', resDiseaseName: '급성 충수염', resDiseaseCode: 'K35.8', resVisitDays: '4', resTotalAmount: 1200000, resDeductibleAmt: 300000, resPublicCharge: 900000 },
    { resTreatStartDate: '20200101', resHospitalName: '가온내과의원', resTreatType: '외래', resDiseaseName: '오래된 위염', resDiseaseCode: 'K29.7' }
  ],
  resDetailTreatList: [{ resTreatStartDate: '20250601', resHospitalName: '한빛외과의원', resTreatType: '수술', resCodeName: '충수절제술' }]
}

const blockAfter = (html, testid, size = 2500) => {
  const at = html.indexOf(`data-testid="${testid}"`)
  return at < 0 ? '' : html.slice(Math.max(0, at - 900), at + size)
}

// ─────────────────────────────────────────────────────────────────────────────
// 1) 1→2→3 첫 화면
// ─────────────────────────────────────────────────────────────────────────────

test('첫 화면: [고객명] 건강 체크 머리줄 + 기간 칩 4개 — 개발용 라벨·KPI 4박스는 첫 화면에 없다', () => {
  const html = renderBoard(dummy, today)
  const head = blockAfter(html, 'dm-health-title')
  assert.ok(head.includes('김○수'))
  assert.ok(head.includes('건강 체크'))
  for (const id of ['dm-filter-period-all', 'dm-filter-period-3m', 'dm-filter-period-1y', 'dm-filter-period-5y']) {
    assert.ok(html.includes(`data-testid="${id}"`), `기간 칩 ${id}`)
  }
  assert.ok(!html.includes('C안 · AI 설계매니저 1단계'))
  assert.ok(!html.includes('A + B 하이브리드'))
  // KPI 4박스·검토 후보 상세는 접힌 상세 안으로 내려간다(첫 화면에는 1→2→3만)
  const firstCardAt = html.indexOf('data-testid="dm-card-money"')
  const kpiAt = html.indexOf('data-testid="dm-kpi-total"')
  assert.ok(firstCardAt > 0 && kpiAt > firstCardAt, 'KPI 는 1→2→3 카드 뒤(접힘)에 있다')
  assert.ok(html.indexOf('data-testid="dm-more-details"') < kpiAt, 'KPI 는 접힘 영역 안')
})

test('1번 파란 카드: 수술·입원·통원 칩이 선택 기간의 실제 진료기록 집계와 일치한다', () => {
  const all = renderBoard(dummy, today, { initialPeriod: 'all' })
  assert.ok(all.includes('data-testid="dm-card-money"'))
  assert.ok(all.includes('받을 돈 있나요?'))
  assert.ok(all.includes('여기서 얼마 받으셨어요?'))
  assert.ok(all.includes('실손 확인 · 가입 열기'))
  // 전체: 입원 2회(추간판장애·충수염) · 수술 1회(충수절제술) · 통원 3회
  const allChips = ['dm-chip-surgery', 'dm-chip-inpatient', 'dm-chip-outpatient'].map((id) => blockAfter(all, id, 400))
  assert.match(allChips[0], /수술 1회/)
  assert.match(allChips[1], /입원 2회/)
  assert.match(allChips[2], /통원 3회/)
  // 3개월: 2026-09-28 피부과 1건만 → 통원 1회 · 입원 0회 · 수술 0회 (기간과 수치 모순 없음)
  const m3 = renderBoard(dummy, today, { initialPeriod: '3m' })
  assert.match(blockAfter(m3, 'dm-chip-outpatient', 400), /통원 1회/)
  assert.match(blockAfter(m3, 'dm-chip-inpatient', 400), /입원 0회/)
  assert.match(blockAfter(m3, 'dm-chip-surgery', 400), /수술 0회/)
  const summary = blockAfter(m3, 'dm-period-summary', 600)
  assert.ok(summary.includes('최근 3개월'), '머리줄 기간 표기 = 선택 기간')
  assert.ok(!summary.includes('최근 5년'), '선택 기간과 다른 기간을 말하지 않는다')
})

test('2번 카드: 분류 결과에 따라 건강체 OK(초록) 또는 간편보험 추천해요(노랑) + 쉬운 이유 1줄', () => {
  const html = renderBoard(dummy, today)
  const card = blockAfter(html, 'dm-card-uw')
  assert.ok(card.includes('보험 들 수 있나요?'))
  assert.ok(card.includes('간편보험 추천해요') || card.includes('건강체 OK') || card.includes('사전심사 확인 필요'))
  assert.ok(card.includes('확정 아님'), '확정 표현 금지')
  // 3개월 기록이 있어 사전심사 확인 필요 — 쉬운 말 이유
  assert.ok(card.includes('3개월 안 병원 기록 있음'), card.slice(0, 200))
  assert.ok(!card.includes('3.x.5'))
  assert.ok(!card.includes('인수지침'))
})

test('3번 코랄 카드: 3개월/5년 고지 대상 병원만 날짜·병원명·배지로, 나머지는 접힘 버튼', () => {
  const html = renderBoard(dummy, today, { initialPeriod: 'all' })
  const card = blockAfter(html, 'dm-card-hospitals', 3000)
  assert.ok(card.includes('꼭 말해야 할 병원'))
  assert.ok(card.includes('3개월 안'))
  assert.ok(card.includes('5년 안'))
  // 선택 기간 전체: 3개월 안 = 9월 28일 튼튼기쁨한의원, 5년 안 = 4월 6일 미르신경외과·6월 1일 한빛외과(입원)
  assert.ok(card.includes('9월 28일'))
  assert.ok(card.includes('튼튼기쁨한의원'))
  assert.ok(card.includes('4월 6일'))
  assert.ok(card.includes('미르신경외과의원'))
  assert.ok(card.includes('6월 1일'))
  assert.ok(card.includes('한빛외과의원'))
  assert.ok(!card.includes('가온내과의원'), '5년 밖(2020) 기록은 3번 카드에 넣지 않는다')
  assert.ok(!card.includes('멘파위비뇨기과'), '5년 고지 문항에 걸리지 않는 단순 통원은 넣지 않는다')
  assert.ok(card.indexOf('3개월 안') < card.indexOf('5년 안'), '3개월 안이 먼저')
  // 맨 아래 접힘 — 기본 접힘(details open 없음)
  const more = /<details[^>]*data-testid="dm-more-details"[^>]*>/.exec(html)?.[0] ?? ''
  assert.ok(more, '나머지 병원 더 보기 details')
  assert.ok(!/\sopen(=|\s|>)/.test(more), '기본은 접힘')
  assert.ok(html.includes('나머지 병원') || html.includes('진료 상세 더 보기'))
})

test("'자료 없음' 빈 줄·'상병 정보 없음' 자동 펼침이 첫 화면에서 사라졌다", () => {
  const noise = {
    resBasicTreatList: [{ resTreatStartDate: '20261005', resHospitalName: '가상의원', resTreatType: '외래' }]
  }
  const html = renderBoard(noise, today)
  assert.ok(!html.includes('data-testid="dm-card-missing"'), '자료 없음(원본 미제공) 줄 제거')
  assert.ok(!html.includes('처치 자료 없음'))
  assert.ok(!html.includes('처방약 자료 없음'))
  assert.ok(!html.includes('비용 항목 자료 없음'))
  assert.ok(!html.includes('data-testid="dm-card-timeline"'), '자동 펼침 없음')
  // 진료기록 0건이어도 화면은 깨지지 않고 안내한다
  const empty = renderBoard({}, today)
  assert.ok(empty.includes('조회된 진료기록이 없습니다'))
})

// ─────────────────────────────────────────────────────────────────────────────
// 2) 💬 FC 바로 읽기
// ─────────────────────────────────────────────────────────────────────────────

const fc = B.buildFcScript

test('FC 바로 읽기: 병원 키워드로 증상 추정 + 구어체 질문 멘트', () => {
  const skin = fc({ hospital: '튼튼기쁨한의원', disease: '피부 가려움', procedures: ['진찰료'] })
  assert.equal(skin.question, '혹시 가려움·트러블 때문에 가신 거 아니에요?')
  assert.equal(skin.symptoms, '가려움·트러블')

  const knee = fc({ hospital: '한빛정형외과의원', disease: '무릎 관절증' })
  assert.equal(knee.symptoms, '관절·허리 통증')
  assert.ok(knee.question.includes('무릎·허리·어깨'))

  const ent = fc({ hospital: '가상이비인후과', disease: '급성 비염' })
  assert.ok(ent.question.includes('코막힘·목 통증·귀 불편'))

  // 상병 정보가 없으면 일반 확인 질문 — 병명을 지어내지 않는다
  const none = fc({ hospital: '가상의원', disease: '' })
  assert.equal(none.question, '어디가 어떻게 불편해서 가신 거예요?')
  assert.equal(none.symptoms, '불편한 곳 확인 필요')
  const unknown = fc({ hospital: '가상의원', disease: '상병 정보 없음' })
  assert.equal(unknown.question, '어디가 어떻게 불편해서 가신 거예요?')
})

test('FC 바로 읽기: 종수술비 참고는 수술 기록·키워드가 있을 때만, 항상 "확정 아님"', () => {
  const appendix = fc({ hospital: '한빛외과의원', disease: '급성 충수염', surgeryNames: ['충수절제술'] })
  assert.equal(appendix.surgeryTier, 3)
  assert.ok(appendix.surgeryRef.includes('종수술비 3종 참고'))
  assert.ok(appendix.surgeryRef.includes('확정 아님'))

  const spine = fc({ hospital: '미르신경외과의원', disease: '추간판장애', surgeryNames: ['추간판제거술'] })
  assert.equal(spine.surgeryTier, 4)

  const noSurgery = fc({ hospital: '가온내과의원', disease: '급성 위염', procedures: ['진찰료', '혈액검사'] })
  assert.equal(noSurgery.surgeryTier, null)
  assert.equal(noSurgery.surgeryRef, null)

  // 수술 표기만 있고 수술명이 없는 경우도 참고 표시는 하되 확정 아님
  const marker = fc({ hospital: '가상의원', disease: '가상 질환', surgeryNote: '진료형태에 수술 표기 · 수술명 자료 없음' })
  assert.ok(marker.surgeryTier !== null)

  for (const s of [appendix, spine, marker]) {
    assert.equal(s.safety, '참고 예시 (확정 아님 · 약관/설계서 확인)')
  }
})

test('FC 바로 읽기: 보험료 예시 문구 — "저라면 이렇게 맞춰서 월 OO원대 플랜 제안드릴게요"', () => {
  assert.equal(B.formatPremiumBand(80000), '8만원대')
  assert.equal(B.formatPremiumBand(125000), '12만원대')
  assert.equal(B.formatPremiumBand(5000), '5,000원대')
  assert.equal(B.formatPremiumBand(0), 'OO원대')
  assert.equal(B.buildFcQuote(83000), '저라면 이렇게 맞춰서 월 8만원대 플랜 제안드릴게요')
  assert.ok(B.buildFcQuote(0).includes('OO원대'))
})

test('FC 바로 읽기 저장 키: 병원·날짜 원문을 담지 않는 짧은 해시이고, 같은 입력은 같은 키', () => {
  const a = B.fcScriptKey(['김○수', '20260928', '튼튼기쁨한의원'])
  const b = B.fcScriptKey(['김○수', '20260928', '튼튼기쁨한의원'])
  const c = B.fcScriptKey(['김○수', '20260929', '튼튼기쁨한의원'])
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.ok(a.length <= 12)
  assert.ok(!a.includes('튼튼') && !a.includes('김'))
})

// ─────────────────────────────────────────────────────────────────────────────
// 3) 신규·미가입 고객 가입 QR·링크
// ─────────────────────────────────────────────────────────────────────────────

test('신규·미가입 고객 탭: 고정 주소(credit4u.or.kr) 링크·복사 버튼·3줄 안내 — QR 은 로컬 생성 자리', () => {
  const html = renderBoard(dummy, today, { initialPayoutOpen: true })
  // 기본은 기존 아이디 고객 탭 — 기존 실손 대조 3탭(로그인·아이디 찾기·비밀번호 찾기) 그대로
  assert.ok(html.includes('data-testid="dm-payout-drawer"'))
  assert.ok(html.includes('data-testid="dm-recovery-tab-login"'))
  assert.ok(html.includes('data-testid="dm-recovery-tab-find_id"'))
  assert.ok(html.includes('data-testid="dm-recovery-tab-find_pw"'))

  const signup = renderBoard(dummy, today, { initialPayoutOpen: true, initialPayoutTab: 'signup' })
  const panel = blockAfter(signup, 'dm-signup-panel', 4000)
  assert.ok(panel.includes('신규·미가입 고객'))
  assert.ok(panel.includes('https://www.credit4u.or.kr'))
  const link = /<a[^>]*data-testid="dm-signup-link"[^>]*>/.exec(signup)?.[0] ?? ''
  assert.ok(link.includes('https://www.credit4u.or.kr'))
  assert.ok(link.includes('target="_blank"') && link.includes('rel="noopener noreferrer"'))
  assert.ok(panel.includes('data-testid="dm-signup-copy"'))
  assert.ok(panel.includes('가입 링크 복사'))
  // 3줄 안내
  assert.ok(panel.includes('QR을 찍거나 링크를 여세요'))
  assert.ok(panel.includes('회원가입만 하면 돼요'))
  assert.ok(panel.includes('실손 지급내역을 바로 대조'))
  assert.ok(panel.includes('QR·링크에는 고객 정보가 들어가지 않아요'))
  // QR 은 외부 API 없이 로컬 생성 — 서버 렌더에서는 자리만(브라우저에서 채워진다)
  assert.ok(panel.includes('data-testid="dm-signup-qr-placeholder"') || panel.includes('data-testid="dm-signup-qr"'))
  assert.ok(!signup.includes('api.qrserver') && !signup.includes('chart.googleapis'))
})
