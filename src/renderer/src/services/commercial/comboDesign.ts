/**
 * 복합 설계 — 여러 보험사 가입제안서에서 같은 특약은 더 싼 회사 것만 남기고, 나머지 회사의
 * 그 특약은 "뺄 특약"으로 표시한다. 뺄 특약은 PDF 이미지 위에 X로 그려 매니저에게 보낸다.
 *
 * 2026-12-18 대표 요청: "현대해상·삼성화재 종합보험 2개를 올리면 회사마다 더 싼 특약만
 * 가입시키고 나머지는 뺀다. PDF 이미지 그대로 뺄 특약에 X를 쳐서 바로 복사해 매니저에게."
 *
 * 어느 쪽이 싼지는 기존 조합 설계안 로직(coverageMix.buildMix)의 가격 비교(가입금액 1,000만원당
 * 보험료)를 그대로 쓴다. 단 **짝 짓기는 담보 이름이 같은 것끼리만** 한다 (2026-12-19 대표 지시:
 * "뇌혈관진단비는 뇌혈관진단비끼리!") — 조합 설계안의 '같은 자리' 묶기(뇌혈관·뇌졸중·뇌출혈,
 * 허혈성·급성심근경색)나 넓은 분류(수술비·질병수술비)로 다른 특약끼리 비교되던 문제를 막는다.
 * 이름은 띄어쓰기·(무)·Ⅱ·특약/보장 같은 꾸밈말만 지우고 비교한다 (strictKey).
 *
 * 규칙 (대표 승인):
 *  - 한 회사에만 있는 특약은 빼지 않는다.
 *  - 주계약(기본계약)과 보험료를 못 읽은 행은 자동으로 빼지 않는다.
 *  - 자동 결과는 화면에서 눌러 바꿀 수 있다(여기서는 계산만 한다).
 *
 * 브라우저 메모리에서만 계산한다 (서버·AI 전송 없음).
 */

import { buildMix, mixKeyOf, parsePremiumWon, type MixResult } from './coverageMix'
import { normalizeCoverageName } from './coveragePlans'
import type { ParsedRow, RowBox } from './proposalParser'

/**
 * 같은 특약인지 가르는 열쇠 — 꾸밈말만 지운 담보 이름.
 * 지우는 것: 앞 번호·띄어쓰기·(무)/무배당/해약환급금 등 상품형 표시·'특약/특별약관/보장/담보'·로마숫자(Ⅱ)·문장부호,
 *           '진단비'→'진단'처럼 끝말 통일.
 * 남기는 것: 갱신 여부·'(유사암제외)' 같은 조건·대상 질병 — 보장 내용이 달라지므로 다른 특약으로 본다.
 */
export function strictKey(name: string): string {
  let s = normalizeCoverageName(name).normalize('NFKC').toLowerCase()
  s = s.replace(/^\d{1,3}[.)]/, '')
  s = s.replace(/[\[(](무|무배당|기본|선택|의무)[\])]/g, '')
  s = s.replace(/무배당|해약환급금미지급형|해약환급금일부지급형|비갱신형/g, '')
  s = s.replace(/특별약관|특약|보장|담보/g, '')
  // 'Ⅱ'는 NFKC로 'ii'가 된다 — 영문 단어 속이 아닌 로마 숫자만 지운다
  s = s.replace(/(?<![a-z])(i{2,3}|iv)(?![a-z])/g, '')
  s = s.replace(/진단비/g, '진단').replace(/수술비/g, '수술').replace(/치료비/g, '치료')
  s = s.replace(/[\s·ㆍ\-_/,.:~()[\]{}<>「」『』]/g, '')
  return s
}

export interface ComboRow {
  /** `${문서순번}-${행순번}` */
  id: string
  doc: number
  company: string
  name: string
  amount: string
  premium: string
  premiumWon: number | null
  pageNum: number
  box?: RowBox
  /** 같은 특약 열쇠 (strictKey) — 같은 열쇠끼리만 회사 간 비교 */
  key: string
  /** 주계약(기본계약) — 자동으로 빼지 않는다 */
  mandatory: boolean
}

/** 주계약·기본계약 — 빼면 계약이 안 되므로 자동으로 빼지 않는다 */
export function isMandatory(name: string, key: string): boolean {
  return key === 'main-contract' || /주계약|기본계약|보통약관/.test(name.replace(/\s/g, ''))
}

/** 같은 회사 제안서를 두 개 올려도 서로 비교되도록 이름이 겹치면 번호를 붙인다 */
export function uniqueCompanies(names: string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((raw) => {
    const name = raw.trim() || '회사 미확인'
    const n = (seen.get(name) ?? 0) + 1
    seen.set(name, n)
    return n === 1 ? name : `${name} (${n})`
  })
}

export function comboRowsOf(doc: number, company: string, rows: ParsedRow[]): ComboRow[] {
  return rows
    .filter((r) => r.coverageName.trim())
    .map((r, i) => {
      return {
        id: `${doc}-${i}`,
        doc,
        company,
        name: r.coverageName,
        amount: r.amount,
        premium: r.premium,
        premiumWon: parsePremiumWon(r.premium),
        pageNum: r.pageNum,
        box: r.box,
        key: strictKey(r.coverageName),
        mandatory: isMandatory(r.coverageName, mixKeyOf(r.coverageName).key)
      }
    })
}

export interface ComboDecision {
  mix: MixResult
  /** 자동으로 뺄 행 id */
  removed: Set<string>
}

export function decideCombo(rows: ComboRow[]): ComboDecision {
  // pairKey 로 넘기면 buildMix 가 자기 분류 대신 이 열쇠로만 묶는다 → 이름이 같은 특약끼리만 비교
  const mix = buildMix(
    rows.map((r) => ({
      company: r.company,
      coverageName: r.name,
      amount: r.amount,
      premium: r.premium,
      plan: 'comprehensive',
      groupKey: null,
      pairKey: r.key ? `k:${r.key}` : null
    }))
  )
  const byKey = new Map(mix.rows.map((m) => [m.key, m]))
  const removed = new Set<string>()
  for (const r of rows) {
    if (!r.key || r.mandatory || r.premiumWon === null) continue
    const m = byKey.get(`k:${r.key}`)
    if (!m || m.soleOffer || !m.best) continue
    if (m.best.company !== r.company) removed.add(r.id)
  }
  return { mix, removed }
}

/** 회사별 보험료 합계: 전체 / 뺀 것 / 남긴 것 */
export function docTotals(rows: ComboRow[], removed: Set<string>, docCount: number): { all: number; removed: number; kept: number; removedCount: number }[] {
  const out = Array.from({ length: docCount }, () => ({ all: 0, removed: 0, kept: 0, removedCount: 0 }))
  for (const r of rows) {
    const t = out[r.doc]
    if (!t) continue
    if (removed.has(r.id)) t.removedCount++
    if (r.premiumWon === null) continue
    t.all += r.premiumWon
    if (removed.has(r.id)) t.removed += r.premiumWon
    else t.kept += r.premiumWon
  }
  return out
}

/** 비교표 한 줄 — 같은 자리 담보를 회사별로 */
export interface ComboLine {
  key: string
  label: string
  /** 회사(문서) 순번별 그 회사의 행들 */
  byDoc: ComboRow[][]
  /** 두 회사 이상이 가진 담보인지 */
  compared: boolean
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function comboLines(rows: ComboRow[], _mix: MixResult, docCount: number): ComboLine[] {
  const map = new Map<string, ComboLine>()
  for (const r of rows) {
    const key = r.key || `raw:${r.name}`
    const line = map.get(key) ?? { key, label: r.name.trim(), byDoc: Array.from({ length: docCount }, () => [] as ComboRow[]), compared: false }
    line.byDoc[r.doc].push(r)
    // 이름표는 회사 표기 중 가장 짧은 것 (꾸밈말이 적은 쪽)
    if (r.name.trim().length < line.label.length) line.label = r.name.trim()
    map.set(key, line)
  }
  const lines = [...map.values()].map((l) => ({ ...l, compared: l.byDoc.filter((d) => d.length > 0).length >= 2 }))
  // 비교된 담보 먼저, 그 안에서는 보험료 큰 순
  const weight = (l: ComboLine): number => Math.max(0, ...l.byDoc.flat().map((r) => r.premiumWon ?? 0))
  return lines.sort((a, b) => Number(b.compared) - Number(a.compared) || weight(b) - weight(a))
}
