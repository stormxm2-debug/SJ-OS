/**
 * 보장분석 엑셀 수식(SUMIFS·SUM·차액) — 실제 xlsx 로 써서 다시 읽어 검증한다.
 * 실행: node --test test/coverageXlsxFormulas.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const XLSX = require('xlsx')

const out = await build({
  entryPoints: [resolve('src/renderer/src/services/commercial/coverageXlsx.ts')],
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'node',
  external: ['xlsx'],
  alias: { '@renderer': resolve('src/renderer/src'), '@shared': resolve('src/shared') },
  logLevel: 'silent'
})
// xlsx 를 프로젝트 node_modules 에서 찾도록 프로젝트 안(무시되는 폴더)에 묶음을 쓴다
const dir = resolve('node_modules/.cache/sj-test')
await mkdir(dir, { recursive: true })
const file = join(dir, `coverageXlsx-${process.pid}.mjs`)
await writeFile(file, out.outputFiles[0].text, 'utf8')
const m = await import(file)
await rm(file, { force: true })

/** 메모리에서 xlsx 로 썼다가 다시 읽는다 (실제 파일에 적히는 내용 그대로 검증). */
function roundTrip(wb) {
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  return XLSX.read(buf, { type: 'buffer', cellFormula: true, cellNF: true })
}

const cell = (label, amountManwon, insurer = 'X', amountText = '') => ({ label, amountText, amountManwon, insurer })

const ba = {
  beforePremium: 128400,
  afterPremium: 95500,
  beforeInsurers: ['삼성생명', '현대해상'],
  afterInsurers: ['DB손해보험'],
  rows: [
    { category: '사망', before: [cell('일반사망', 5000, '삼성생명')], after: [cell('일반사망', 5000, 'DB손해보험')] },
    {
      category: '암진단',
      before: [cell('일반암', 1000, '삼성생명'), cell('일반암', 2000, '현대해상')],
      after: [cell('일반암', 5000, 'DB손해보험')]
    },
    {
      category: '실손의료비',
      before: [cell('실손의료비', 5000, '삼성생명', '입원 5,000 / 통원 30')],
      after: [cell('실손의료비', 5000, 'DB손해보험', '4세대')]
    },
    { category: '수술비', before: [cell('질병수술비', 30, '삼성생명', '30만원')], after: [] },
    { category: '기타', before: [cell('만기환급', null, '삼성생명', '3억')], after: [] }
  ]
}

test('이전→이후 워크북: 시트 요약·담보 상세, 월 보험료 차액 =C3-B3 수식 + 캐시 값', () => {
  const wb = roundTrip(m.buildBeforeAfterWorkbook(ba, '홍길동'))
  assert.deepEqual(wb.SheetNames, ['요약', '담보 상세'])

  const s = wb.Sheets['요약']
  assert.equal(s.B3.t, 'n')
  assert.equal(s.B3.v, 128400)
  assert.equal(s.C3.v, 95500)
  assert.equal(s.D3.f, 'C3-B3')
  assert.equal(s.D3.v, -32900)
  assert.equal(s.D3.z, '#,##0')

  const d = wb.Sheets['담보 상세']
  const last = Number(d['!ref'].split(':')[1].replace(/^[A-Z]+/, ''))
  assert.equal(last, 10) // 머리 1 + 담보 9줄

  // 카테고리 합계 = SUMIFS('담보 상세'!$E…, 카테고리, 구분)
  assert.equal(s.B6.f, `SUMIFS('담보 상세'!$E$2:$E$10,'담보 상세'!$A$2:$A$10,$A6,'담보 상세'!$B$2:$B$10,"이전")`)
  assert.equal(s.B6.v, 5000)
  assert.equal(s.B6.z, '#,##0')
  assert.equal(s.C6.f, `SUMIFS('담보 상세'!$E$2:$E$10,'담보 상세'!$A$2:$A$10,$A6,'담보 상세'!$B$2:$B$10,"이후")`)
  assert.equal(s.C6.v, 5000)
  assert.equal(s.D6.f, 'C6-B6')
  assert.equal(s.D6.v, 0)

  // 암진단 — 이전 1000+2000=3000, 이후 5000, 증감 2000
  assert.equal(s.A7.v, '암진단')
  assert.equal(s.B7.v, 3000)
  assert.equal(s.C7.v, 5000)
  assert.equal(s.D7.f, 'C7-B7')
  assert.equal(s.D7.v, 2000)

  // 실손의료비 — 합산하지 않는다(SUMIFS 아님). 가장 큰 한도 하나 = SUMPRODUCT(MAX(…)), 값은 기존 정책과 같다
  assert.equal(s.A8.v, '실손의료비')
  assert.ok(!String(s.B8.f ?? '').startsWith('SUMIFS'), '실손의료비는 SUMIFS 로 합산하면 안 된다')
  assert.ok(String(s.B8.f).startsWith('SUMPRODUCT(MAX('), s.B8.f)
  assert.equal(s.B8.v, 5000)
  assert.equal(s.C8.v, 5000)
  assert.equal(s.D8.f, 'C8-B8')
  assert.equal(s.D8.v, 0)

  // 수술비 30만원
  assert.equal(s.B9.v, 30)
  assert.equal(s.C9.v, 0)
  assert.equal(s.D9.v, -30)

  // 총합계 = SUM(...) — 실손의료비 줄(8행)은 빠진다 (기타 줄 10행은 금액 0)
  assert.equal(s.A11.v, '총합계')
  assert.equal(s.B11.f, 'SUM(B6:B7,B9:B10)')
  assert.equal(s.B11.v, 8030)
  assert.equal(s.C11.f, 'SUM(C6:C7,C9:C10)')
  assert.equal(s.C11.v, 10000)
  assert.equal(s.D11.f, 'C11-B11')
  assert.equal(s.D11.v, 1970)
})

test('담보 상세: 가입금액(만원) E열은 진짜 숫자(t=n), 혼합 문자열은 글자 그대로', () => {
  const wb = roundTrip(m.buildBeforeAfterWorkbook(ba, '홍길동'))
  const d = wb.Sheets['담보 상세']
  assert.deepEqual(
    ['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1'].map((a) => d[a].v),
    ['카테고리', '구분', '담보', '가입금액(표시)', '가입금액(만원)', '가입금액(원문)', '보험사']
  )
  // 첫 줄: 사망 / 이전 / 일반사망 / 5,000만원 / 5000(숫자)
  assert.equal(d.A2.v, '사망')
  assert.equal(d.B2.v, '이전')
  assert.equal(d.D2.v, '5천만원')
  assert.equal(d.E2.t, 'n')
  assert.equal(d.E2.v, 5000)
  assert.equal(d.E2.z, '#,##0')

  // 암진단 이전 두 번째 줄(현대해상 2000)
  let row = 0
  for (let r = 2; r <= 10; r++) if (d[`G${r}`]?.v === '현대해상') row = r
  assert.ok(row > 0)
  assert.equal(d[`E${row}`].t, 'n')
  assert.equal(d[`E${row}`].v, 2000)

  // '3억' — 금액이 숫자로 안 떨어지는 줄: E 는 비고(또는 빈칸), 원문은 글자 유지
  let textRow = 0
  for (let r = 2; r <= 10; r++) if (d[`C${r}`]?.v === '만기환급') textRow = r
  assert.ok(textRow > 0)
  assert.equal(d[`D${textRow}`].v, '3억')
  assert.equal(d[`D${textRow}`].t, 's')
  assert.equal(d[`F${textRow}`].v, '3억')
  assert.ok(!d[`E${textRow}`] || d[`E${textRow}`].t !== 'n' || d[`E${textRow}`].v === 0, '금액 없는 줄의 E는 숫자가 아니다')
})

test('회사별 비교 워크북: 회사별 비교(시각) + 숫자 요약(SUMIFS) + 담보 상세, 월 보험료는 숫자 셀', () => {
  const cmp = {
    hasBefore: true,
    beforePremium: 128400,
    beforeInsurers: ['삼성생명'],
    plans: [
      { id: 'p1', label: 'DB손해보험', insurer: 'DB손해보험', product: '무배당 참좋은', premium: 71200 },
      { id: 'p2', label: '한화생명', insurer: '한화생명', product: '정기보험', premium: 25000 }
    ],
    rows: [
      { category: '사망', before: [cell('일반사망', 5000, '삼성생명')], plans: [[cell('일반사망', 5000, 'DB손해보험')], [cell('일반사망', 3000, '한화생명')]] },
      { category: '암진단', before: [cell('일반암', 1000, '삼성생명')], plans: [[cell('일반암', 5000, 'DB손해보험')], []] },
      { category: '실손의료비', before: [cell('실손', 5000, '삼성생명')], plans: [[], [cell('실손', 3000, '한화생명')]] }
    ]
  }
  const wb = roundTrip(m.buildComparisonWorkbook(cmp, '홍길동'))
  assert.deepEqual(wb.SheetNames, ['회사별 비교', '숫자 요약', '담보 상세'])

  // 시각용 시트 — 월 보험료 줄(4행)이 숫자 셀
  const v = wb.Sheets['회사별 비교']
  assert.equal(v.A4.v, '월 보험료')
  assert.equal(v.B4.t, 'n')
  assert.equal(v.B4.v, 128400)
  assert.equal(v.C4.v, 71200)
  assert.equal(v.D4.v, 25000)
  assert.equal(v.B4.z, '#,##0')

  const s = wb.Sheets['숫자 요약']
  assert.deepEqual(['A3', 'B3', 'C3', 'D3'].map((a) => s[a].v), ['카테고리', '이전(기존)', 'DB손해보험', '한화생명'])
  assert.equal(s.A4.v, '월 보험료(원)')
  assert.equal(s.B4.v, 128400)
  assert.equal(s.C4.v, 71200)
  assert.equal(s.D4.v, 25000)

  // 이전 대비 보험료 차액 = 그 안 − 이전(기존)
  assert.equal(s.A5.v, '이전 대비 보험료 차액(원)')
  assert.equal(s.C5.f, 'C4-$B$4')
  assert.equal(s.C5.v, 71200 - 128400)
  assert.equal(s.D5.f, 'D4-$B$4')
  assert.equal(s.D5.v, 25000 - 128400)

  const detail = wb.Sheets['담보 상세']
  const last = Number(detail['!ref'].split(':')[1].replace(/^[A-Z]+/, ''))

  // 사망 줄(6행): 안별 합계 = SUMIFS(…, $A6, B$3)
  assert.equal(s.A6.v, '사망')
  assert.equal(s.B6.f, `SUMIFS('담보 상세'!$E$2:$E$${last},'담보 상세'!$A$2:$A$${last},$A6,'담보 상세'!$B$2:$B$${last},B$3)`)
  assert.equal(s.B6.v, 5000)
  assert.equal(s.C6.v, 5000)
  assert.equal(s.D6.v, 3000)

  // 암진단 줄(7행)
  assert.equal(s.B7.v, 1000)
  assert.equal(s.C7.v, 5000)
  assert.equal(s.D7.v, 0)

  // 실손 줄(8행) — SUMIFS 아님, 가장 큰 한도 하나
  assert.equal(s.A8.v, '실손의료비')
  assert.ok(String(s.B8.f).startsWith('SUMPRODUCT(MAX('))
  assert.ok(!String(s.C8.f ?? '').startsWith('SUMIFS'))
  assert.equal(s.B8.v, 5000)
  assert.equal(s.C8.v, 0)
  assert.equal(s.D8.v, 3000)

  // 총합계(9행) — 실손 줄 빼고 =SUM(…)
  assert.equal(s.A9.v, '총합계(만원)')
  assert.equal(s.B9.f, 'SUM(B6:B7)')
  assert.equal(s.B9.v, 6000)
  assert.equal(s.C9.f, 'SUM(C6:C7)')
  assert.equal(s.C9.v, 10000)
  assert.equal(s.D9.f, 'SUM(D6:D7)')
  assert.equal(s.D9.v, 3000)

  // 담보 상세 E열은 숫자
  assert.equal(detail.E2.t, 'n')
  assert.equal(detail.E2.v, 5000)
})

test('회사별 비교 — 이전(기존)이 없으면 설계안 열만·차액 줄 없음', () => {
  const cmp = {
    hasBefore: false,
    beforePremium: 0,
    beforeInsurers: [],
    plans: [
      { id: 'p1', label: 'DB손해보험', insurer: 'DB손해보험', product: '무배당 참좋은', premium: 71200 },
      { id: 'p2', label: '한화생명', insurer: '한화생명', product: '정기보험', premium: 25000 }
    ],
    rows: [
      { category: '사망', before: [], plans: [[cell('일반사망', 5000, 'DB손해보험')], [cell('일반사망', 3000, '한화생명')]] },
      { category: '실손의료비', before: [], plans: [[cell('실손', 5000, 'DB손해보험')], []] }
    ]
  }
  const wb = roundTrip(m.buildComparisonWorkbook(cmp, '홍길동'))
  const s = wb.Sheets['숫자 요약']
  assert.deepEqual(['A3', 'B3', 'C3'].map((a) => s[a].v), ['카테고리', 'DB손해보험', '한화생명'])
  assert.equal(s.A4.v, '월 보험료(원)')
  assert.equal(s.B4.v, 71200)
  assert.equal(s.C4.v, 25000)
  // 차액 줄이 없어 카테고리가 5행부터 시작한다
  assert.equal(s.A5.v, '사망')
  assert.equal(s.B5.v, 5000)
  assert.equal(s.C5.v, 3000)
  const detail = wb.Sheets['담보 상세']
  const last = Number(detail['!ref'].split(':')[1].replace(/^[A-Z]+/, ''))
  assert.equal(s.B5.f, `SUMIFS('담보 상세'!$E$2:$E$${last},'담보 상세'!$A$2:$A$${last},$A5,'담보 상세'!$B$2:$B$${last},B$3)`)
  assert.equal(s.A6.v, '실손의료비')
  assert.equal(s.A7.v, '총합계(만원)')
  assert.equal(s.B7.f, 'SUM(B5)')
  assert.equal(s.B7.v, 5000)
})
