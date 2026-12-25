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
  assert.ok(html.includes('한 화면 상담판'))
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
  assert.ok(html.includes('비용 항목 자료 없음')) // 비용 항목이 없는 기록
  assert.ok(html.includes('확인된 수술'))
  assert.ok(html.includes('자료 없음(원본 미제공)'))
  // 부상병 · 수술코드 · 검사수치 항목이 '자료 없음'으로 명시된다
  const missing = blockAfter(html, 'dm-card-missing')
  assert.ok(missing.includes('부상병') && missing.includes('수술코드') && missing.includes('검사수치'))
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
