/**
 * 보장분석표에서 담보 칸을 눌렀을 때 뜨는 설명 — 바꾼 뒤(이후 보험)의 좋아지는 점을 크게,
 * 단점은 꼭 알려야 하는 것만 짧게(최대 2줄). 화면과 분리된 순수 함수라 테스트에서 직접 쓴다.
 *
 * 실비 세대 비교는 silsonTerms.ts 의 표준약관 요약을 근거로 한다(지어낸 숫자 없음).
 */

export type ExplainValue = number | string | null

export interface ExplainPro {
  icon: string
  title: string
  desc: string
}
export interface Explain {
  /** up: 늘어남 · new: 새로 생김 · down: 줄어듦 · same: 그대로 · gone: 없어짐 · silson: 실비 세대 비교 · info: 그 밖 */
  kind: 'up' | 'new' | 'down' | 'same' | 'gone' | 'silson' | 'info'
  /** 맨 위 한 줄 결론 */
  headline: string
  /** 크게 보여 줄 숫자 (예: '+5,000만원') */
  big?: string
  /** 큰 숫자 옆 설명 (예: '더 받습니다 (2.7배)') */
  bigNote?: string
  pros: ExplainPro[]
  /** 꼭 알려야 하는 단점 — 최대 2줄 */
  cons: string[]
}

const fmtMan = (n: number): string => {
  const eok = Math.floor(n / 10000)
  const rest = Math.round(n % 10000)
  if (!eok) return `${rest.toLocaleString('ko-KR')}만원`
  return rest ? `${eok}억 ${rest.toLocaleString('ko-KR')}만원` : `${eok}억원`
}
const has = (v: ExplainValue): boolean => (typeof v === 'number' ? v > 0 : typeof v === 'string' ? v.trim() !== '' : false)

/** 분야별로 '이 돈이 어떤 돈인지' — 장점 카드에 쓴다. */
const GROUP_MEANING: Record<string, ExplainPro> = {
  사망: { icon: '🕊️', title: '가족에게 남기는 돈', desc: '만일의 경우 가족의 생활비·대출 상환에 쓰입니다.' },
  후유장해: { icon: '🦽', title: '장해가 남으면 받는 돈', desc: '다치거나 병으로 장해가 남으면 장해 정도에 따라 받습니다.' },
  '암 진단비': { icon: '🎗️', title: '어디에 써도 되는 돈', desc: '진단받으면 한 번에 받아 치료비·생활비·소득 공백 어디에든 쓸 수 있습니다.' },
  '뇌 진단비': { icon: '🧠', title: '어디에 써도 되는 돈', desc: '진단받으면 한 번에 받아 치료비·재활·생활비에 쓸 수 있습니다.' },
  심장: { icon: '❤️', title: '어디에 써도 되는 돈', desc: '진단받으면 한 번에 받아 치료비·생활비에 쓸 수 있습니다.' },
  입원비: { icon: '🏥', title: '입원하면 날마다', desc: '입원한 날 수만큼 받습니다. 입원이 길수록 차이가 커집니다.' },
  수술비: { icon: '🩺', title: '수술할 때마다', desc: '수술 종류에 맞춰 수술할 때마다 받습니다.' },
  화재사: { icon: '🩺', title: '수술할 때마다', desc: '수술할 때마다 받습니다.' },
  '암 수술비': { icon: '🎗️', title: '암 수술할 때마다', desc: '암 수술을 받을 때마다 받습니다.' },
  '암 입원비': { icon: '🎗️', title: '암으로 입원하면 날마다', desc: '암 치료로 입원한 날 수만큼 받습니다.' },
  상해: { icon: '🩹', title: '다쳤을 때 바로', desc: '골절·화상 등 다쳤을 때 진단·수술에 맞춰 받습니다.' },
  일배책: { icon: '🤝', title: '남에게 피해를 줬을 때', desc: '일상생활 중 남의 몸이나 물건에 피해를 줬을 때 배상해 줍니다.' },
  운전자: { icon: '🚗', title: '운전 중 사고 대비', desc: '교통사고 처리·벌금·변호사 비용 등을 대비합니다.' }
}

/** 일반 담보 — 이전 합계 → 이후 합계 */
export function explainCoverage(input: { group: string; before: ExplainValue; after: ExplainValue }): Explain {
  const { group, before, after } = input
  const meaning = GROUP_MEANING[group]
  const b = typeof before === 'number' && before > 0 ? before : 0
  const a = typeof after === 'number' && after > 0 ? after : 0
  if (!has(before) && has(after)) {
    return {
      kind: 'new',
      headline: '새로 생기는 보장입니다',
      big: a ? `+${fmtMan(a)}` : '새로 보장',
      bigNote: a ? '새로 받습니다' : undefined,
      pros: [{ icon: '✨', title: '지금은 없던 보장', desc: '바꾸면 이 보장이 새로 생깁니다.' }, ...(meaning ? [meaning] : [])],
      cons: []
    }
  }
  if (has(before) && !has(after)) {
    return { kind: 'gone', headline: '바꾼 뒤에는 이 보장이 없습니다', pros: [], cons: ['이 보장은 이후 보험에 들어 있지 않습니다. 필요하면 기존 보험을 유지하세요.'] }
  }
  if (b && a && a > b) {
    const ratio = Math.round((a / b) * 10) / 10
    return {
      kind: 'up',
      headline: '바꾸면 보장이 커집니다',
      big: `+${fmtMan(a - b)}`,
      bigNote: `더 받습니다${ratio >= 1.1 ? ` (${ratio}배)` : ''}`,
      pros: [{ icon: '📈', title: ratio >= 1.1 ? `보장이 ${ratio}배로` : '보장이 늘어납니다', desc: `같은 일에 받는 돈이 ${fmtMan(b)}에서 ${fmtMan(a)}으로 늘어납니다.` }, ...(meaning ? [meaning] : [])],
      cons: []
    }
  }
  if (b && a && a < b) {
    return { kind: 'down', headline: '이 보장은 조금 줄어듭니다', pros: meaning ? [meaning] : [], cons: [`${fmtMan(b - a)} 줄어듭니다 (${fmtMan(b)} → ${fmtMan(a)}).`] }
  }
  if (b && a) return { kind: 'same', headline: '보장은 그대로 유지됩니다', pros: meaning ? [meaning] : [], cons: [] }
  return { kind: 'info', headline: has(after) ? '바꾼 뒤에도 보장됩니다' : '이 담보 내용', pros: meaning ? [meaning] : [], cons: [] }
}

/** 실비 칸 글자('2세대 · 2015.03.02 가입')에서 세대·가입일 읽기 */
export function readSilson(v: ExplainValue): { gen: number | null; date: string | null } {
  if (typeof v !== 'string') return { gen: null, date: null }
  const gen = Number(v.match(/([1-5])\s*세대/)?.[1] ?? 0) || null
  const d = v.match(/(\d{4})[.-](\d{2})[.-](\d{2})/)
  return { gen, date: d ? `${d[1]}-${d[2]}-${d[3]}` : null }
}

/**
 * 실비 세대를 바꿀 때 — 좋아지는 점은 최대한, 단점은 꼭 필요한 것만(최대 2줄).
 * from: 지금 세대(가입일), to: 바꾼 뒤 세대.
 */
export function explainSilsonSwitch(from: { gen: number | null; date: string | null }, to: { gen: number | null }): Explain {
  const f = from.gen
  const t = to.gen
  if (!f || !t) {
    return { kind: 'silson', headline: '실비 — 가입한 약관을 확인하세요', pros: [], cons: [] }
  }
  if (f === t) {
    return { kind: 'silson', headline: `같은 ${t}세대 실비입니다`, pros: [{ icon: '✅', title: '보장 내용 그대로', desc: '세대가 같아 보장 기준이 같습니다.' }], cons: [] }
  }
  const pros: ExplainPro[] = []
  const cons: string[] = []
  if (t > f && t >= 4) {
    pros.push({ icon: '💰', title: '보험료 부담이 줄어듭니다', desc: `${f}세대는 갱신 때 보험료가 크게 오르는 경우가 많고, ${t}세대는 기본 보험료가 낮은 편입니다.` })
    pros.push({ icon: '🎁', title: '병원 안 가면 보험료 할인', desc: '직전 1년 비급여 보험금을 받지 않았으면 다음 해 비급여 보험료가 할인됩니다.' })
  }
  if (t === 5) {
    pros.push({ icon: '🏥', title: '큰 병 비급여 연 5,000만원', desc: '암·뇌·심장 등 중증 질환의 비급여 치료를 보장하고, 큰 병원 입원 시 내 부담은 연 500만원까지만.' })
    pros.push({ icon: '👶', title: '임신·출산 새로 보장', desc: '임신·출산, 발달장애 관련 급여 의료비를 새로 보장합니다.' })
  }
  if (t === 4 && f <= 3) {
    pros.push({ icon: '➕', title: '급여 보장이 넓어졌습니다', desc: '불임 관련 질환, 선천성 뇌질환, 치료가 필요한 피부질환 등의 급여 의료비를 보장합니다.' })
  }
  // 15년 재가입 계약은 어차피 그때 약관으로 바뀐다 (2세대는 2013.4 이후 가입분, 3세대는 전부)
  if (from.date) {
    const [y, m] = from.date.split('-').map(Number)
    const ym = y * 100 + m
    if ((f === 2 && ym >= 201304) || f === 3) {
      pros.push({ icon: '🔄', title: `${y + 15}년엔 어차피 바뀝니다`, desc: `지금 실비는 15년마다 재가입이라 ${y + 15}년에 그때 판매 중인 약관으로 바뀝니다.` })
    }
  }
  if (t > f && f <= 3) {
    cons.push(t === 5 ? '도수치료·영양주사 등 비중증 비급여는 보장이 줄어듭니다 (내 부담 50%).' : '비급여는 내 부담이 30%로 커지고 도수치료 등은 횟수·한도가 있습니다.')
  }
  cons.push('실비는 하나만 보상돼, 기존 실비를 해지하면 다시 가입할 수 없습니다.')
  return {
    kind: 'silson',
    headline: t > f ? `${t}세대로 바꾸면 보험료 부담이 줄고${t === 5 ? ' 큰 병 보장은 그대로입니다' : ' 급여 보장은 그대로입니다'}` : `${t}세대 실비로 바뀝니다`,
    pros,
    cons: cons.slice(0, 2)
  }
}
