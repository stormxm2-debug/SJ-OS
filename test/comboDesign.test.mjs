/**
 * 복합 설계 — 기존 조합 설계안(coverageMix) 결과로 "뺄 특약 줄"을 고르는지.
 * 실행: node --test test/comboDesign.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const outDir = path.resolve('node_modules/.cache/sj-test')
mkdirSync(outDir, { recursive: true })
const outfile = path.join(outDir, 'comboDesign.mjs')
const stubPdf = {
  name: 'stub-pdf',
  setup(b) {
    b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'stub', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const loadPdfjs = async () => { throw new Error("x") }', loader: 'js' }))
  }
}
await build({
  entryPoints: ['src/renderer/src/services/commercial/comboDesign.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
  plugins: [stubPdf],
  alias: { '@renderer': path.resolve('src/renderer/src'), '@shared': path.resolve('src/shared') }
})
const m = await import(pathToFileURL(outfile).href)

const parsed = (name, amount, premium) => ({ coverageName: name, amount, term: '20년/100세', premium, pageNum: 1, columnAmbiguous: false, box: { top: 0, bottom: 10, left: 0, right: 100 } })

test('같은 특약은 더 싼 회사 것만 남기고, 한 회사에만 있는 특약·주계약은 그대로', () => {
  const a = m.comboRowsOf(0, '현대해상', [
    parsed('기본계약(상해사망)', '1,000만원', '700'),
    parsed('암진단비(유사암제외)', '3,000만원', '12,300'),
    parsed('뇌혈관질환진단비', '1,000만원', '4,100'),
    parsed('골절진단비(치아파절제외)', '10만원', '900')
  ])
  const b = m.comboRowsOf(1, '삼성화재', [
    parsed('기본계약(상해사망)', '1,000만원', '650'),
    parsed('암 진단비(유사암 제외)', '3,000만원', '9,800'),
    parsed('뇌혈관질환 진단비', '1,000만원', '5,200')
  ])
  const rows = [...a, ...b]
  const { removed } = m.decideCombo(rows)
  assert.ok(removed.has('0-1'), '현대 암진단 (더 비쌈) 빼기')
  assert.ok(!removed.has('1-1'))
  assert.ok(removed.has('1-2'), '삼성 뇌혈관 (더 비쌈) 빼기')
  assert.ok(!removed.has('0-2'))
  assert.ok(!removed.has('0-0') && !removed.has('1-0'), '주계약은 빼지 않음')
  assert.ok(!removed.has('0-3'), '한 회사에만 있는 특약은 그대로')
  const t = m.docTotals(rows, removed, 2)
  assert.equal(t[0].removed, 12300)
  assert.equal(t[1].removed, 5200)
  assert.equal(t[0].removedCount + t[1].removedCount, 2)
})

test('가입금액이 다르면 1천만원당 보험료로 비교', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('암진단비(유사암제외)', '3,000만원', '12,000')]),
    ...m.comboRowsOf(1, 'B', [parsed('암진단비(유사암제외)', '2,000만원', '9,000')])
  ]
  // A: 4,000원/천만원, B: 4,500원/천만원 → A가 더 쌈
  const { removed } = m.decideCombo(rows)
  assert.ok(removed.has('1-0'))
  assert.ok(!removed.has('0-0'))
})

test('보험료를 못 읽은 행은 자동으로 빼지 않는다', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('암진단비(유사암제외)', '3,000만원', '확인 필요')]),
    ...m.comboRowsOf(1, 'B', [parsed('암진단비(유사암제외)', '3,000만원', '9,000')])
  ]
  assert.ok(!m.decideCombo(rows).removed.has('0-0'))
})

test('같은 회사 이름이 겹치면 번호를 붙인다', () => {
  assert.deepEqual(m.uniqueCompanies(['현대해상', '현대해상', '']), ['현대해상', '현대해상 (2)', '회사 미확인'])
})

test('비교표: 두 회사 이상 가진 담보가 먼저', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('골절진단비', '10만원', '900'), parsed('암진단비(유사암제외)', '3,000만원', '12,000')]),
    ...m.comboRowsOf(1, 'B', [parsed('암진단비(유사암제외)', '3,000만원', '9,000')])
  ]
  const { mix } = m.decideCombo(rows)
  const lines = m.comboLines(rows, mix, 2)
  assert.equal(lines[0].compared, true)
  assert.equal(lines[0].byDoc[1].length, 1)
  assert.equal(lines.at(-1).compared, false)
})

test('같은 특약끼리만 짝: 뇌혈관은 뇌혈관끼리 (2026-12-19 대표 지시)', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [
      parsed('뇌혈관질환진단비', '1,000만원', '4,100'),
      parsed('허혈성심장질환진단비', '1,000만원', '3,900'),
      parsed('질병수술비', '30만원', '2,450'),
      parsed('암진단비(유사암제외)', '3,000만원', '12,000')
    ]),
    ...m.comboRowsOf(1, 'B', [
      parsed('뇌졸중진단비', '1,000만원', '2,000'),
      parsed('급성심근경색증진단비', '1,000만원', '1,000'),
      parsed('질병1~5종수술비', '30만원', '1,500'),
      parsed('고액암진단비', '3,000만원', '5,000')
    ])
  ]
  const { removed } = m.decideCombo(rows)
  assert.equal(removed.size, 0, '이름이 다른 특약끼리는 비교하지 않는다')
  assert.ok(m.comboLines(rows, m.decideCombo(rows).mix, 2).every((l) => !l.compared))
})

test('꾸밈말만 다른 같은 특약은 짝이 된다', () => {
  assert.equal(m.strictKey('(무)뇌혈관질환 진단비Ⅱ'), m.strictKey('뇌혈관질환진단비'))
  assert.equal(m.strictKey('3. 뇌혈관질환진단특약'), m.strictKey('뇌혈관질환진단비'))
  assert.equal(m.strictKey('암 진단비(유사암 제외)'), m.strictKey('암진단비(유사암제외)'))
  assert.notEqual(m.strictKey('암진단비'), m.strictKey('암진단비(유사암제외)'))
  assert.notEqual(m.strictKey('뇌혈관질환진단비(갱신형)'), m.strictKey('뇌혈관질환진단비'))
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('(무)뇌혈관질환 진단비Ⅱ', '1,000만원', '4,100')]),
    ...m.comboRowsOf(1, 'B', [parsed('뇌혈관질환진단비', '1,000만원', '5,200')])
  ]
  assert.ok(m.decideCombo(rows).removed.has('1-0'))
})

test('간병·입원 특약: 회사마다 이름이 달라도 보장 내용이 같으면 짝 (2026-12-19 간병인 제안서 4개)', () => {
  const k = m.careKey
  // 간병인사용 · 요양병원 제외
  assert.equal(k('(무)질병및재해(치매포함)간병인사용입원S(요양병원제외)(기본형)(사망시적립액미지급형)'), 'care:use')
  assert.equal(k('간병인사용입원(요양병원제외)특약(무)_DW 해약미지급형 2형(간편형Ⅲ)'), 'care:use')
  assert.equal(k('입원간병인사용(180일한도,요양병원제외)특약AC(무배당,무해약환급금형)'), 'care:use')
  // 간병인사용 · 요양병원
  assert.equal(k('(무)질병및재해(치매포함)간병인사용입원S(요양병원)(기본형)'), 'care:use-yoyang')
  assert.equal(k('간병인사용요양병원입원특약(무배당)_DW'), 'care:use-yoyang')
  assert.equal(k('입원간병인사용(180일한도,요양병원)특약AC(무배당)'), 'care:use-yoyang')
  // 181일 이상
  assert.equal(k('(무)질병및재해(치매포함)간병인사용입원(181일이상)S(요양병원제외)'), 'care:use-181')
  assert.equal(k('간병사용입원(181일이상요양정신한방제외)특약(무)_DW'), 'care:use-181')
  assert.equal(k('입원간병인사용(181일이상,요양/정신/한방병원제외)특약A(무배당)'), 'care:use-181')
  // 간호간병통합 · 간병인 지원금은 따로
  assert.equal(k('간호간병사용입원(181일이상요양정신한방제외)특약(무)'), 'care:nursing-181')
  assert.equal(k('입원간호간병통합서비스보장(180일한도,요양병원제외)특약AC'), 'care:nursing')
  assert.equal(k('간병인사용입원지원금특약(무배당)_DW'), 'care:support')
  // 병실: 글자 순서가 달라도 같은 병원 등급·인실끼리
  assert.equal(k('(무)첫날부터상급종합병원1인실입원(1일-30일)S'), 'room:s1')
  assert.equal(k('상급병실(1인실)입원(상급종합병원)특약A(무배당)'), 'room:s1')
  assert.equal(k('(무)첫날부터종합병원2-3인실입원(1일-30일)S'), 'room:g23')
  assert.equal(k('2-3인실입원(종합병원이상)특약AC(무배당)'), 'room:g23')
  assert.equal(k('뇌혈관질환진단비'), null)
})

test('기준금액형 일당 특약(농협)은 보장내용의 1일당 금액으로 비교', () => {
  const lines = [
    '간병인사용입원(요양병원제외)특약(무)_DW 해약미지급형 2형(간편형Ⅲ) 750 90세 30년 16,650',
    '■ 선택특약 보장내용',
    '간병인사용입원(요양병원제외)특약(무)_DW 해약미지급형 2형(간편형Ⅲ)',
    '급부명 지급사유 지급금액',
    '간병인 사용금액이 1일당 7만원 미만인 경우',
    '피보험자가 ... 사용일수 1일당',
    '입원간병인사용급여금 ... 75,000원',
    '(요양병원 제외) 계속하여 입원하여 간병인을 사용하였을 때 간병인 사용금액이 1일당 7만원 이상인 경우',
    '15만원',
    '※ 이 특약의 보험료 납입기간 중 ...'
  ]
  assert.equal(m.dailyFromText('간병인사용입원(요양병원제외)특약(무)_DW 해약미지급형 2형(간편형Ⅲ)', lines), 15)
  const rows = [
    ...m.comboRowsOf(0, '흥국생명', [parsed('간병인사용입원S(요양병원제외)', '15만원', '22,142원')]),
    ...m.comboRowsOf(1, '농협생명', [parsed('간병인사용입원(요양병원제외)특약(무)_DW 해약미지급형 2형(간편형Ⅲ)', '750만원', '16,650')], lines)
  ]
  assert.equal(rows[1].compareAmount, '15만원')
  const { removed } = m.decideCombo(rows)
  assert.ok(removed.has('0-0') && !removed.has('1-0'), '같은 1일당 15만원이면 보험료 싼 농협')
})

test('하루 금액을 못 읽은 기준금액형 특약이 섞이면 그 묶음은 자동으로 빼지 않는다', () => {
  const rows = [
    ...m.comboRowsOf(0, 'A', [parsed('간병인사용입원(요양병원제외)', '15만원', '22,000')]),
    ...m.comboRowsOf(1, 'B', [parsed('간병인사용입원(요양병원제외)특약', '750만원', '9,000')], [])
  ]
  assert.equal(m.decideCombo(rows).removed.size, 0)
})

test('주계약: 특약이 아닌 상품명 줄은 빼지 않는다', () => {
  assert.equal(m.isMandatory('NH올원더풀간병안심요양보험(무) 해약미지급형 2형(간편Ⅲ)', ''), true)
  assert.equal(m.isMandatory('주보험[ 3종2형(간편고지형3.5.5) ]', ''), true)
  assert.equal(m.isMandatory('간병인사용입원특약(무배당)', ''), false)
})

test('비교표 이름: 간병·입원은 짧은 이름, 그 밖은 상품형 꼬리를 뗀 이름', () => {
  assert.equal(m.careLabel('care:use'), '간병인사용 (요양병원 제외)')
  assert.equal(m.careLabel('care:nursing-181'), '간호간병통합 181일 이상')
  assert.equal(m.careLabel('room:s1'), '상급종합병원 1인실')
  assert.equal(m.careLabel('room:g23'), '종합병원 2~3인실')
  assert.equal(m.careLabel('abc'), null)
  assert.equal(m.shortName('첫날부터입원특약(무배당)_DW 해약미지급형 2형(간편Ⅱ)'), '첫날부터입원')
  assert.equal(m.shortName('150 신입원특약AC(무배당,무해약환급금형)_사망시계약자적립액미지급형'), '신입원')
})
