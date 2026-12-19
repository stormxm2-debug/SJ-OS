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

import { buildMix, mixKeyOf, parseAmountManwon, parsePremiumWon, type MixResult } from './coverageMix'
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

/**
 * 간병·입원일당 특약 열쇠 (2026-12-19 간병인 제안서 4개 실사용 피드백).
 * 생명보험 간병 특약은 회사마다 이름이 완전히 달라("간병인사용입원S(요양병원제외)" vs
 * "입원간병인사용(180일한도,요양병원제외)특약AC") 이름이 같을 때만 묶으면 하나도 비교되지 않는다.
 * 보장 내용을 정하는 네 가지 — 무엇(간병인사용·간병인지원·간호간병통합·병실), 요양병원 포함/제외,
 * 181일 이상 연장 여부, 상급종합/종합병원 — 가 모두 같을 때만 같은 특약으로 본다.
 * 간병·입원 특약이 아니면 null (이름 열쇠 strictKey 를 쓴다).
 */
export function careKey(name: string): string | null {
  const n = normalizeCoverageName(name).normalize('NFKC').replace(/\s/g, '')
  const ext = /181일이상|181일~|181-\d/.test(n) ? '-181' : ''
  const exYoyang = /요양[^)]*제외/.test(n)
  const yoyang = !exYoyang && /요양병원/.test(n)
  if (/간호[·ㆍ.]?간병/.test(n)) return `care:nursing${ext}`
  if (/간병/.test(n) && /지원/.test(n)) return `care:support${ext}`
  if (/간병인|간병사용/.test(n)) return `care:use${yoyang ? '-yoyang' : ''}${ext}`
  const room = /1인실/.test(n) ? '1' : /2[-~]?3인실/.test(n) ? '23' : /4[-~]?5인실/.test(n) ? '45' : ''
  if (room) return `room:${/상급종합/.test(n) ? 's' : /종합병원/.test(n) ? 'g' : ''}${room}${ext}`
  if (/중환자실/.test(n)) return `care:icu${ext}`
  return null
}

/** 간병·입원 열쇠의 화면 이름 — 회사별 긴 특약명 대신 */
export function careLabel(key: string): string | null {
  const ext = key.endsWith('-181') ? ' 181일 이상' : ''
  const base = key.replace(/-181$/, '')
  const fixed: Record<string, string> = {
    'care:use': '간병인사용 (요양병원 제외)',
    'care:use-yoyang': '간병인사용 (요양병원)',
    'care:nursing': '간호간병통합',
    'care:support': '간병인 지원금',
    'care:icu': '중환자실 입원'
  }
  if (fixed[base]) return fixed[base] + ext
  const room = base.match(/^room:([sg]?)(1|23|45)$/)
  if (room) {
    const lvl = room[1] === 's' ? '상급종합병원 ' : room[1] === 'g' ? '종합병원 ' : ''
    const kind = room[2] === '1' ? '1인실' : room[2] === '23' ? '2~3인실' : '4~5인실'
    return `${lvl}${kind}${ext}`
  }
  return null
}

/** 특약명에서 상품형 꼬리(_DW 해약미지급형…, (무배당,…)·'특약AC' 뒤)를 떼어 짧게 */
export function shortName(name: string): string {
  let s = normalizeCoverageName(name).replace(/^\d{1,4}(?=[가-힣(])/, '')
  s = s.replace(/_.*$/, '').replace(/\((?:무|무배당)[^)]*\)/g, '')
  const cut = s.search(/특약|특별약관/)
  if (cut >= 2) s = s.slice(0, cut)
  return s || name.trim()
}

const compact = (t: string): string => t.normalize('NFKC').replace(/\s/g, '')

/**
 * 가입금액이 '750만원'처럼 기준금액으로 적힌 일당 특약(농협생명 등)은 보장내용 설명의
 * "사용일수 1일당 15만원"을 읽어 하루 금액(만원)으로 바꾼다. 못 찾으면 null.
 * '1일당 7만원 미만/이상' 같은 조건 금액은 빼고, 하루 50만원이 넘는 값(연간 지원금 등)도 뺀다.
 */
export function dailyFromText(name: string, lines: string[]): number | null {
  const key = compact(name).slice(0, 16)
  if (key.length < 4) return null
  for (let i = 0; i < lines.length; i++) {
    if (!compact(lines[i]).startsWith(key)) continue
    // 보장내용 머리('급부명')가 바로 아래 있는 줄만 — 위쪽 가입 표의 같은 이름 줄은 건너뛴다
    if (!lines.slice(i + 1, i + 3).some((l) => /급부명/.test(l))) continue
    let best: number | null = null
    for (let j = i + 1; j < Math.min(lines.length, i + 14); j++) {
      const l = lines[j]
      if (/^\s*※/.test(l)) break
      if (j > i + 2 && /급부명/.test(l)) break
      const cleaned = l.replace(/\d[\d,.]*\s*(만\s*원|원)\s*(미만|이상|초과|이하|한도)/g, '')
      for (const m of cleaned.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(만\s*원|원)/g)) {
        const v = Number(m[1].replace(/,/g, ''))
        const man = /만/.test(m[2]) ? v : v / 10000
        if (man > 0 && man <= 50 && (best === null || man > best)) best = man
      }
    }
    if (best !== null) return best
  }
  return null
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
  /** 비교에 쓴 가입금액 — 기준금액형 일당 특약은 '1일당 N만원'으로 바꾼 값 */
  compareAmount: string
}

/** 주계약·기본계약 — 빼면 계약이 안 되므로 자동으로 빼지 않는다 (특약이 아닌 '○○보험' 상품명 줄도) */
export function isMandatory(name: string, key: string): boolean {
  const n = name.replace(/\s/g, '')
  return key === 'main-contract' || /주계약|주보험|기본계약|보통약관/.test(n) || (/보험(?!료)/.test(n) && !/특약|특별약관/.test(n))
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

export function comboRowsOf(doc: number, company: string, rows: ParsedRow[], lines: string[] = []): ComboRow[] {
  return rows
    .filter((r) => r.coverageName.trim())
    .map((r, i) => {
      const care = careKey(r.coverageName)
      const amt = parseAmountManwon(r.amount)
      // 일당 특약인데 가입금액이 100만원이 넘으면 기준금액형 → 보장내용의 하루 금액으로 비교
      const daily = care && amt !== null && amt > 100 ? dailyFromText(r.coverageName, lines) : null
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
        key: care ?? strictKey(r.coverageName),
        mandatory: isMandatory(r.coverageName, mixKeyOf(r.coverageName).key),
        compareAmount: daily !== null ? `${daily}만원` : care && amt !== null && amt > 100 ? '' : r.amount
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
      amount: r.compareAmount,
      premium: r.premium,
      plan: 'comprehensive',
      groupKey: null,
      pairKey: r.key ? `k:${r.key}` : null
    }))
  )
  const byKey = new Map(mix.rows.map((m) => [m.key, m]))
  // 하루 금액을 못 읽은 기준금액형 일당 특약이 섞인 묶음은 누가 싼지 알 수 없어 자동으로 빼지 않는다
  const unknown = new Set(rows.filter((r) => r.key && r.compareAmount === '' && r.amount.trim() !== '').map((r) => r.key))
  const removed = new Set<string>()
  for (const r of rows) {
    if (!r.key || r.mandatory || r.premiumWon === null || unknown.has(r.key)) continue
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
    const fixed = careLabel(key)
    const short = shortName(r.name)
    const line = map.get(key) ?? { key, label: fixed ?? short, byDoc: Array.from({ length: docCount }, () => [] as ComboRow[]), compared: false }
    line.byDoc[r.doc].push(r)
    // 이름표는 간병·입원이면 정해 둔 이름, 아니면 회사 표기 중 가장 짧은 것
    if (!fixed && short.length < line.label.length) line.label = short
    map.set(key, line)
  }
  const lines = [...map.values()].map((l) => ({ ...l, compared: l.byDoc.filter((d) => d.length > 0).length >= 2 }))
  // 비교된 담보 먼저, 그 안에서는 보험료 큰 순
  const weight = (l: ComboLine): number => Math.max(0, ...l.byDoc.flat().map((r) => r.premiumWon ?? 0))
  return lines.sort((a, b) => Number(b.compared) - Number(a.compared) || weight(b) - weight(a))
}
