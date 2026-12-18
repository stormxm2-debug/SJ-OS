/**
 * 가입제안서 담보 조건 읽기 — 약관 비교 1단계.
 *
 * 제안서 담보표 한 줄(담보 이름 + 납기·만기 칸)에 이미 적혀 있는 조건만 읽는다.
 * 갱신형/비갱신, 납기·만기, 감액, 지급 횟수, 간편(유병자)형.
 * 담보 이름의 꼬리표는 같은 담보끼리 묶을 때 지워지므로, 묶기 전 원래 이름에서 읽는다.
 *
 * 적혀 있지 않은 조건은 null 로 둔다 — 추측해서 채우지 않는다.
 * 외부로 보내는 것 없이 이 기기 안에서만 계산한다.
 */

export interface CoverageConditions {
  /** 갱신형이면 'renew', 비갱신(세만기 포함)이면 'nonrenew', 적혀 있지 않으면 null */
  renewal: 'renew' | 'nonrenew' | null
  /** 갱신 주기(년) — '20년갱신' → 20 */
  renewYears: number | null
  /** 납입기간 — '20년납', '전기납' */
  payTerm: string | null
  /** 보험기간 — '100세만기', '20년만기' */
  maturity: string | null
  /** 감액 — '1년 50% 감액' */
  reduction: string | null
  /** '감액 없음' 이 적혀 있으면 true */
  noReduction: boolean
  /** 지급 횟수 — '최초 1회', '연 1회', '매회' */
  payout: string | null
  /** 간편(유병자)형인지 */
  simplified: boolean
}

const EMPTY: CoverageConditions = {
  renewal: null,
  renewYears: null,
  payTerm: null,
  maturity: null,
  reduction: null,
  noReduction: false,
  payout: null,
  simplified: false
}

const squash = (s: string): string => s.replace(/\s+/g, '')

/** 담보 이름과 납기·만기 칸에서 조건을 읽는다. */
export function readConditions(coverageName: string, term = ''): CoverageConditions {
  const name = squash(coverageName ?? '')
  const t = squash(term ?? '')
  const all = `${name} ${t}`
  const c: CoverageConditions = { ...EMPTY }

  // 갱신형 / 비갱신 — '비갱신' 을 먼저 본다('갱신' 이 그 안에 들어 있으므로)
  if (/비갱신/.test(all)) c.renewal = 'nonrenew'
  else if (/갱신/.test(all)) c.renewal = 'renew'
  const ry = all.match(/(\d{1,2})년(?:만기)?\(?갱신/) ?? all.match(/갱신\D{0,3}(\d{1,2})년/)
  if (c.renewal === 'renew' && ry) c.renewYears = Number(ry[1])

  // 납기·만기
  const pay = t.match(/(\d{1,3})년납/) ?? name.match(/(\d{1,3})년납/)
  if (pay) c.payTerm = `${pay[1]}년납`
  else if (/전기납/.test(all)) c.payTerm = '전기납'
  else if (/일시납/.test(all)) c.payTerm = '일시납'
  // '100세만기', 또는 납기·만기 칸의 '20년납/100세' 처럼 세 숫자만 있는 경우
  const age = all.match(/(\d{2,3})세만기/) ?? t.match(/(?:^|[/~,])(\d{2,3})세(?=$|[/~,])/)
  const years = all.match(/(\d{1,2})년만기/)
  if (age) c.maturity = `${age[1]}세만기`
  else if (years) c.maturity = `${years[1]}년만기`
  // 갱신 표기가 없고 '○○세만기' 면 비갱신으로 본다(세만기 상품은 갱신하지 않는다)
  if (c.renewal === null && c.maturity?.endsWith('세만기')) c.renewal = 'nonrenew'
  // '20년/20년' 처럼 납기=만기 년수이고 세만기가 아니면 갱신형 표기일 때가 많지만, 추측하지 않는다.

  // 감액
  if (/감액(없음|미적용|無)|무감액|미감액/.test(name)) c.noReduction = true
  const red = name.match(/(\d)년(?:미만)?(\d{2})%(?:감액|지급)?/)
  if (red && !c.noReduction) c.reduction = `${red[1]}년 ${red[2]}% 감액`
  else if (!c.noReduction && /감액/.test(name) && !/감액없/.test(name)) c.reduction = '감액 있음'

  // 지급 횟수
  if (/최초\d?회|최초1회/.test(name)) c.payout = '최초 1회'
  else if (/연간?1회|연1회/.test(name)) c.payout = '연 1회'
  else if (/매회|매년|반복지급|재진단/.test(name)) c.payout = /재진단/.test(name) ? '재진단 지급' : '매회'

  // 간편(유병자)형 — '3.5.5', '3.10.5' 같은 고지 표기도 간편형이다
  if (/간편|유병자|\d\.\d{1,2}\.\d/.test(name)) c.simplified = true

  return c
}

/** 같은 회사에 같은 자리 담보가 여러 줄이면 적혀 있는 쪽을 쓴다. */
export function mergeConditions(a: CoverageConditions | undefined, b: CoverageConditions): CoverageConditions {
  if (!a) return b
  return {
    renewal: a.renewal ?? b.renewal,
    renewYears: a.renewYears ?? b.renewYears,
    payTerm: a.payTerm ?? b.payTerm,
    maturity: a.maturity ?? b.maturity,
    reduction: a.reduction ?? b.reduction,
    noReduction: a.noReduction || b.noReduction,
    payout: a.payout ?? b.payout,
    simplified: a.simplified || b.simplified
  }
}

/** 카드에 붙일 짧은 표시 — 적혀 있는 것만 */
export function conditionChips(c: CoverageConditions | undefined): string[] {
  if (!c) return []
  const chips: string[] = []
  if (c.renewal === 'renew') chips.push(c.renewYears ? `${c.renewYears}년 갱신형` : '갱신형')
  else if (c.renewal === 'nonrenew') chips.push('비갱신')
  if (c.payTerm || c.maturity) chips.push([c.payTerm, c.maturity].filter(Boolean).join(' · '))
  if (c.reduction) chips.push(c.reduction)
  else if (c.noReduction) chips.push('감액 없음')
  if (c.payout) chips.push(c.payout)
  if (c.simplified) chips.push('간편형')
  return chips
}

export interface ConditionDiff {
  /** 설계사에게 보여줄 한 줄 */
  text: string
  /** 보험료만으로 이기고 지는 걸 말하면 안 되는 차이인지(갱신형 vs 비갱신, 만기 차이) */
  blocksSaving: boolean
}

/**
 * 회사끼리 조건이 다른 점. 두 회사 이상에 적혀 있는 조건만 비교한다 —
 * 한쪽에만 적혀 있으면 다른 쪽이 같은지 다른지 알 수 없기 때문이다.
 */
export function conditionDiffs(byCompany: Record<string, CoverageConditions | undefined>): ConditionDiff[] {
  const entries = Object.entries(byCompany).filter((e): e is [string, CoverageConditions] => !!e[1])
  const diffs: ConditionDiff[] = []
  const groupBy = (pick: (c: CoverageConditions) => string | null): Map<string, string[]> => {
    const m = new Map<string, string[]>()
    for (const [company, c] of entries) {
      const v = pick(c)
      if (!v) continue
      m.set(v, [...(m.get(v) ?? []), company])
    }
    return m
  }
  const describe = (m: Map<string, string[]>): string => [...m.entries()].map(([v, cs]) => `${cs.join('·')} ${v}`).join(' / ')

  const renew = groupBy((c) => (c.renewal === 'renew' ? '갱신형' : c.renewal === 'nonrenew' ? '비갱신' : null))
  if (renew.size > 1) {
    diffs.push({ text: `${describe(renew)} — 갱신형은 지금은 싸도 갱신 때 보험료가 오를 수 있습니다`, blocksSaving: true })
  }
  const mat = groupBy((c) => c.maturity)
  if (mat.size > 1) diffs.push({ text: `보장 기간이 다릅니다: ${describe(mat)}`, blocksSaving: true })
  const pay = groupBy((c) => c.payTerm)
  if (pay.size > 1) diffs.push({ text: `납입 기간이 다릅니다: ${describe(pay)}`, blocksSaving: false })
  const red = groupBy((c) => c.reduction ?? (c.noReduction ? '감액 없음' : null))
  if (red.size > 1) diffs.push({ text: `감액 조건이 다릅니다: ${describe(red)}`, blocksSaving: false })
  const pout = groupBy((c) => c.payout)
  if (pout.size > 1) diffs.push({ text: `지급 횟수가 다릅니다: ${describe(pout)}`, blocksSaving: false })
  const simp = entries.filter(([, c]) => c.simplified).map(([company]) => company)
  if (simp.length && simp.length < entries.length) {
    diffs.push({ text: `${simp.join('·')}는 간편(유병자)형 — 일반형보다 보험료가 비싼 게 보통입니다`, blocksSaving: false })
  }
  return diffs
}
