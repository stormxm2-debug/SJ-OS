/**
 * 건강기록 조회 결과 — AI 상담판 단일 뷰 + 접힌 '다른 상세 보기' 회귀 테스트(정적 렌더, 합성 더미 데이터).
 * 실행: node --test test/hiraResultSingleView.test.mjs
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
import { ResultReport } from './src/renderer/src/pages/HealthRecordPage'
export const renderResult = (result, extra = {}) => renderToStaticMarkup(h(ResultReport, { result, requestId: 'req-test', ...extra }))
`
async function load() {
  const output = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: resolve('.') },
    bundle: true, format: 'cjs', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', jsx: 'automatic', logLevel: 'silent',
    loader: { '.ttf': 'text', '.png': 'text', '.jpg': 'text', '.svg': 'text' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-hira-single-')), file = join(dir, 'module.cjs')
  await writeFile(file, output.outputFiles[0].text)
  return createRequire(import.meta.url)(file)
}
const { renderResult } = await load()
const blockAfterResult = (html, testid) => {
  const at = html.indexOf(`data-testid="${testid}"`)
  if (at < 0) return ''
  return html.slice(Math.max(0, at - 900), at + 1200)
}

// 가상 더미 — 실고객 정보 없음
const dummy = {
  resBasicTreatList: [
    { resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resDepartment: '정형외과', resTreatType: '외래', resDiseaseName: '무릎 관절증', resDiseaseCode: 'M17.9', resTotalAmount: 350000, resDeductibleAmt: 120000, resPublicCharge: 230000 }
  ],
  resDetailTreatList: [{ resTreatStartDate: '20261110', resHospitalName: '가상정형외과', resTreatType: '처치', resCodeName: '물리치료' }]
}

test('조회 결과 첫 화면은 AI 상담판 단일 뷰 — 5개 큰 탭 그리드·중복 설명이 없다', () => {
  const html = renderResult(dummy)
  assert.ok(html.includes('조회 결과'))
  assert.ok(html.includes('data-testid="dm-board"'), 'DesignManagerBoard가 바로 렌더된다')
  assert.ok(!html.includes('aria-label="조회 결과 보기"'), '5탭 그리드는 제거됐다')
  assert.ok(!html.includes('id="hr-tab-board"'))
  // AI 상담판이 안내 문단·기간 필터보다 먼저 온다(히어로 앞 clutter 없음)
  assert.ok(html.indexOf('data-testid="dm-board"') < html.indexOf('data-testid="hr-more-views"'))
})

test('기존 4개 상세 보기는 맨 아래 접힌 "다른 상세 보기"에 그대로 남는다', () => {
  const html = renderResult(dummy)
  const moreTag = /<details[^>]*data-testid="hr-more-views"[^>]*>/.exec(html)?.[0] ?? ''
  assert.ok(moreTag, '다른 상세 보기 details 존재')
  assert.ok(!/\sopen(=|\s|>)/.test(moreTag), '기본은 접힘(open 속성 없음)')
  assert.ok(html.includes('다른 상세 보기'))
  for (const label of ['한눈에 요약', '청구 관리', '건강체·간편', '가입 검토']) {
    assert.ok(html.includes(label), `${label} 보기 유지`)
  }
  // 상세 탭은 작은 pill 버튼(role=tab) 4개, 기간 필터는 상세 패널 안에만 있다
  const detailTabCount = (html.match(/id="hr-detail-tab-/g) ?? []).length
  assert.equal(detailTabCount, 4)
  assert.ok(html.includes('id="hr-period-title"'))
  const boardAt = html.indexOf('data-testid="dm-board"')
  const periodAt = html.indexOf('id="hr-period-title"')
  assert.ok(periodAt > boardAt, '기간 필터는 AI 상담판 뒤 상세 영역에만 있다')
})

test('DesignManagerBoard 모바일 헤더 — [고객명] 건강 체크 + 기간 칩, 개발용 라벨 없음', () => {
  const html = renderResult(dummy)
  const header = html.slice(html.indexOf('data-testid="dm-board"'), html.indexOf('data-testid="dm-board"') + 2600)
  assert.ok(header.includes('건강 체크'))
  assert.ok(/<h3[^>]*data-testid="dm-health-title"/.test(header) || header.includes('data-testid="dm-health-title"'), '제목 줄 존재')
  assert.ok(!header.includes('C안 · AI 설계매니저 1단계'), '내부 개발용 배지 없음')
  assert.ok(!header.includes('A + B 하이브리드'))
  // 기간 선택은 머리줄 바로 아래 한 줄 — 4개 칩
  const filter = blockAfterResult(html, 'dm-quick-filter')
  for (const id of ['dm-filter-period-all', 'dm-filter-period-3m', 'dm-filter-period-1y', 'dm-filter-period-5y']) {
    assert.ok(filter.includes(`data-testid="${id}"`), `기간 칩 누락: ${id}`)
  }
  assert.ok(filter.includes('overflow-x-auto'))
})

// ── 저장된 결과를 다시 열 때 히어로 고객 이름(2026-12-26 수정) ──────────────────────────
//  증상: 기간 필터(기본 3개월) 안에 진료가 없으면 이름이 '고객'으로 떨어졌다.
//  수정: 기간 필터와 무관하게 전체 결과의 resUserNm 을 찾고, 없으면 그 요청의 customerName(저장된 customer_name)을 쓴다.
test('저장된 결과에 최근 3개월 진료가 없어도 resUserNm 이 있으면 히어로에 실제 이름을 보여 준다', () => {
  const oldOnly = {
    resBasicTreatList: [
      {
        resUserNm: '홍길동',
        resTreatStartDate: '20240101',
        resHospitalName: '가상내과',
        resDepartment: '내과',
        resTreatType: '외래',
        resDiseaseName: '위염',
        resDiseaseCode: 'K29.7',
        resTotalAmount: 120000,
        resDeductibleAmt: 40000,
        resPublicCharge: 80000
      }
    ]
  }
  const html = renderResult(oldOnly)
  assert.ok(html.includes('홍길동'), '히어로에 고객 이름')
  assert.ok(!/>\s*고객\s*</.test(html), "'고객' 대체 문구로 떨어지지 않는다")
})

test('결과에 이름이 없으면 그 요청의 customerName(저장된 customer_name)으로 히어로를 채운다', () => {
  const noName = {
    resBasicTreatList: [{ resTreatStartDate: '20240101', resHospitalName: '가상내과', resTreatType: '외래', resDiseaseName: '위염' }]
  }
  const withSaved = renderResult(noName, { customerName: '김○수' })
  assert.ok(withSaved.includes('김○수'), '저장된 고객 이름을 쓴다')
  assert.ok(!/>\s*고객\s*</.test(withSaved))
  // 이름이 정말 없을 때만 '고객' 으로 떨어진다
  const none = renderResult(noName)
  assert.ok(/>\s*고객\s*</.test(none))
})

test('기간 필터(기본 3개월)보다 오래된 기록에도 resUserNm 이 있으면 이름을 보여 준다', () => {
  const mixed = {
    resBasicTreatList: [
      { resUserNm: '홍길동', resTreatStartDate: '20240101', resHospitalName: '가상내과', resTreatType: '외래', resDiseaseName: '위염' }
    ]
  }
  // 상세 보기(기간 필터)는 비어도, 상담판 히어로 이름은 유지된다
  const html = renderResult(mixed, { customerName: '' })
  assert.ok(html.includes('홍길동'))
})
