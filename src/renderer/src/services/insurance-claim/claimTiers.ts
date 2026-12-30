/**
 * 청구비서 '최대한 받기' — 담보를 세 단계로 나눠 보는 도구 (화면·고객 안내문·테스트 공용, 서버 호출 없음).
 *  - sure(확실): 약관 지급사유에 그대로 해당
 *  - arguable(청구해 볼 만함): 해석이 갈리지만 근거가 있어 받을 여지가 있음
 *  - 어려움: excluded (이유 + 받을 수 있는 조건 hint)
 * 예전 결과(tier 없음)는 모두 '확실'로 본다.
 */
export type ClaimTier = 'sure' | 'arguable'

export interface TierItemLike {
  amount: number
  tier?: ClaimTier
}

export interface RiskCheck {
  kind: '면책' | '감액' | '고지의무'
  company?: string
  coverage?: string
  detail: string
}

export const tierOf = (it: { tier?: ClaimTier }): ClaimTier => (it.tier === 'arguable' ? 'arguable' : 'sure')

export function parseTier(v: unknown): ClaimTier {
  return v === 'arguable' ? 'arguable' : 'sure'
}

/** 확실한 금액과, 청구해 볼 만한 것까지 더한 최대 금액 */
export function tierTotals(companies: { items: TierItemLike[] }[]): { sure: number; arguable: number; max: number } {
  let sure = 0
  let arguable = 0
  for (const c of companies) {
    for (const it of c.items) {
      const a = Number.isFinite(it.amount) && it.amount > 0 ? it.amount : 0
      if (tierOf(it) === 'arguable') arguable += a
      else sure += a
    }
  }
  return { sure, arguable, max: sure + arguable }
}

export function parseRiskChecks(raw: unknown): RiskCheck[] {
  if (!Array.isArray(raw)) return []
  const out: RiskCheck[] = []
  for (const r of raw as Record<string, unknown>[]) {
    const kind = String(r?.kind ?? '')
    const detail = String(r?.detail ?? '').trim()
    if (!detail || !(kind === '면책' || kind === '감액' || kind === '고지의무')) continue
    out.push({
      kind,
      ...(r.company ? { company: String(r.company) } : {}),
      ...(r.coverage ? { coverage: String(r.coverage) } : {}),
      detail: detail.slice(0, 160)
    })
  }
  return out
}

export function parseStrings(raw: unknown, max = 5): string[] {
  return Array.isArray(raw) ? (raw as unknown[]).map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, max) : []
}
