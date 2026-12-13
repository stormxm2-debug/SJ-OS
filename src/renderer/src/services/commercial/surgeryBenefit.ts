/**
 * 수술비 담보 나누기 — 수술비를 한꺼번에 더하면 의미가 없다.
 * (1종 20만원과 5종 1,000만원, 116대수술비 Ⅰ~Ⅵ 는 서로 다른 수술에 나오는 금액)
 *
 * 담보명에서 원인(질병/상해)과 종류(일반 수술비 · 상급종합병원 추가 · 1~5종 · N대 수술비 등급)를 읽어
 * 같은 종류끼리만 한 줄로 묶는다. 묶을 기준이 없는 특정 수술비는 담보명 그대로 한 줄씩 둔다.
 *
 * 순수 함수 — test/surgeryBenefit.test.mjs 로 검증.
 */

export type SurgeryCause = '질병' | '상해' | '기타'

export interface SurgeryItemInput {
  label: string
  amountManwon: number | null
}

/** 종류별 표의 한 줄 분류(수술비·상해골절 공통). cause 는 묶음 이름(질병/상해/골절/화상 …). */
export interface SplitClass {
  key: string
  label: string
  cause: string
  order: number
}
export interface SplitRow extends SplitClass {
  /** 열(회사)별 금액 합계(만원). 해당 담보가 없으면 0. */
  values: number[]
}

export interface SurgeryClass {
  /** 같은 줄로 묶는 키. */
  key: string
  /** 화면에 보이는 줄 이름. */
  label: string
  cause: SurgeryCause
  /** 정렬 순서(작을수록 위). */
  order: number
}

const ROMAN: Record<string, number> = { Ⅰ: 1, Ⅱ: 2, Ⅲ: 3, Ⅳ: 4, Ⅴ: 5, Ⅵ: 6, Ⅶ: 7, Ⅷ: 8, Ⅸ: 9, Ⅹ: 10 }
const ROMAN_CHARS = 'ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ'

/** 담보명 앞뒤의 꾸밈말을 떼어 낸 이름 — 기타 수술비 줄 이름·묶음 키에 쓴다. */
export function cleanSurgeryLabel(label: string): string {
  let s = label.trim()
  // 앞쪽 "(건강고지)" "(20년갱신)" 같은 머리말
  s = s.replace(/^((\([^)]*\)|\[[^\]]*\])\s*)+/, '')
  // 뒤쪽·중간의 지급 조건·고지 형태 꼬리표
  s = s.replace(/\((?:갱신형|비갱신형|맞춤고지|건강고지|간편고지|감액없음|매회지급|동일사고당1회지급|동일질병당1회지급|연간\d회한|1일1회한,연간\d회한|최초1회한|무배당|무배당,[^)]*)\)/g, '')
  return s.replace(/\s+/g, ' ').trim() || label.trim()
}

/** 담보명 하나를 수술비 줄로 분류. */
export function classifySurgery(label: string): SurgeryClass {
  const l = label.replace(/\s+/g, '')
  const cause: SurgeryCause = /상해|골절|화상|창상|흉터/.test(l) && !/질병/.test(l) ? '상해' : /질병/.test(l) ? '질병' : '기타'
  const base = cause === '질병' ? 100 : cause === '상해' ? 500 : 900

  // N대 수술비 (예: 116대질병수술비Ⅲ) — 등급(Ⅰ~)마다 다른 줄
  const nd = l.match(new RegExp(`(\\d{1,3})대(?:기관)?(질병|상해)?수술비([${ROMAN_CHARS}]|[1-9](?![0-9대종]))?`))
  if (nd) {
    const n = Number(nd[1])
    const tierRaw = nd[3] ?? ''
    const tier = tierRaw ? (ROMAN[tierRaw] ?? Number(tierRaw)) : 0
    const tierLabel = tier ? ` ${ROMAN_CHARS[tier - 1] ?? tier}` : ''
    return { key: `${cause}|nd|${n}|${tier}`, label: `${n}대 ${cause === '기타' ? '' : cause}수술비${tierLabel}`, cause, order: base + 40 + Math.min(n, 300) / 1000 + tier / 100000 }
  }

  // 1~5종 수술 — "1-5종"·"3~5종" 같은 범위 표기는 지우고 남은 한 자리 종을 읽는다
  const single = l.replace(/[1-5][-~·,][1-5]종/g, '').match(/([1-5])종/)
  if (single && /수술/.test(l) && !/주요치료비/.test(l)) {
    const n = Number(single[1])
    return { key: `${cause}|jong|${n}`, label: `${cause === '기타' ? '' : cause + ' '}${n}종 수술비`, cause, order: base + 20 + n }
  }

  // 일반 질병/상해 수술비 (+ 상급종합병원 추가)
  const plain = cleanSurgeryLabel(label).replace(/\s+/g, '')
  if (cause !== '기타' && new RegExp(`^${cause}수술비[${ROMAN_CHARS}]?(\\(|$)`).test(plain)) {
    if (/상급종합/.test(plain)) return { key: `${cause}|plain|top`, label: `${cause}수술비 (상급종합병원 추가)`, cause, order: base + 2 }
    if (/종합병원/.test(plain)) return { key: `${cause}|plain|gen`, label: `${cause}수술비 (종합병원 추가)`, cause, order: base + 1 }
    return { key: `${cause}|plain`, label: `${cause}수술비`, cause, order: base }
  }

  // 그 밖의 특정 수술비 — 담보명 그대로 한 줄
  const name = cleanSurgeryLabel(label)
  return { key: `${cause}|etc|${name.replace(/\s+/g, '')}`, label: name, cause, order: base + 80 }
}

export interface SurgeryRow extends SurgeryClass {
  /** 열(회사)별 금액 합계(만원). 해당 담보가 없으면 0. */
  values: number[]
}

/** 열(이전·회사별)마다의 수술비 담보 목록 → 종류별 줄. */
export function buildSurgeryRows(columns: SurgeryItemInput[][]): SurgeryRow[] {
  return buildSplitRows(columns, classifySurgery) as SurgeryRow[]
}

/** 분류 함수로 열별 담보를 종류별 줄로 묶는다(같은 key 끼리만 더한다). */
export function buildSplitRows(columns: SurgeryItemInput[][], classify: (label: string) => SplitClass): SplitRow[] {
  const map = new Map<string, SplitRow>()
  columns.forEach((items, col) => {
    for (const it of items) {
      const c = classify(it.label)
      let row = map.get(c.key)
      if (!row) {
        row = { ...c, values: columns.map(() => 0) }
        map.set(c.key, row)
      }
      row.values[col] += it.amountManwon ?? 0
    }
  })
  return Array.from(map.values()).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, 'ko'))
}
