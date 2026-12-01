/**
 * 소개 엔진 — 자사 증권의 생애주기에서 '소개 받을 타이밍'을 계산한다.
 *
 * - 기회(Opportunity)는 증권 날짜에서 동적으로 계산: 증권전달·면책종료·완납·갱신·가입기념일.
 * - 처리 상태(소개받음/보류)만 referral_actions에 저장해 합친다.
 * - 각 기회마다 따뜻한 복붙 멘트를 제공(FC가 편집 후 카톡/문자로 발송).
 * - FC는 자기 고객만(listPolicies RLS), 총무·관리자는 전체.
 */
import { initSupabaseClient, getSupabaseClient } from './supabaseClient'
import { getBackendConfig } from './backendConfig'
import { listPolicies, type PolicyDoc } from './policyVaultService'

/* eslint-disable @typescript-eslint/no-explicit-any */

export type TouchKind = 'delivery' | 'exemption_done' | 'paidup' | 'renewal' | 'anniversary'

export interface Opportunity {
  key: string
  policyId: string
  customerId: string
  customerName: string
  insurer: string | null
  kind: TouchKind
  dueDate: string
  dday: number
  years?: number
  status: 'pending' | 'done' | 'snoozed'
}

export const TOUCH_META: Record<TouchKind, { label: string; emoji: string }> = {
  delivery: { label: '증권 전달', emoji: '📩' },
  exemption_done: { label: '면책 종료(보장 시작)', emoji: '🛡️' },
  paidup: { label: '완납 축하', emoji: '🎉' },
  renewal: { label: '갱신 시작', emoji: '🔄' },
  anniversary: { label: '가입 기념일', emoji: '🎂' }
}

/** 과거 N일 ~ 미래 M일 안의 기회만 보여준다. */
const PAST_DAYS = 21
const FUTURE_DAYS = 45

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function parse(d: string): Date {
  return new Date(d + 'T00:00:00')
}
function fmt(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function addDays(iso: string, n: number): string {
  const d = parse(iso)
  d.setDate(d.getDate() + n)
  return fmt(d)
}
function ddayOf(due: string): number {
  const ms = parse(due).getTime() - parse(todayStr()).getTime()
  return Math.round(ms / 86400000)
}

/** 오늘(−14일 이후) 기준 '다음 가입기념일'. */
function nextAnniversary(policyDate: string): { date: string; years: number } | null {
  const base = parse(policyDate)
  if (Number.isNaN(base.getTime())) return null
  const floor = addDays(todayStr(), -14)
  let years = Math.max(1, parse(floor).getFullYear() - base.getFullYear())
  for (let i = 0; i < 120; i++) {
    const cand = new Date(base)
    cand.setFullYear(base.getFullYear() + years)
    if (fmt(cand) >= floor) return { date: fmt(cand), years }
    years++
  }
  return null
}

/** 한 증권 → 후보 타이밍들(날짜 있는 것만). */
function candidatesFor(p: PolicyDoc): { kind: TouchKind; dueDate: string; years?: number }[] {
  const out: { kind: TouchKind; dueDate: string; years?: number }[] = []
  if (p.policyDate) out.push({ kind: 'delivery', dueDate: addDays(p.policyDate, 3) })
  if (p.exemptionEnd) out.push({ kind: 'exemption_done', dueDate: p.exemptionEnd })
  if (p.paidupDate) out.push({ kind: 'paidup', dueDate: p.paidupDate })
  if (p.renewalDate) out.push({ kind: 'renewal', dueDate: p.renewalDate })
  if (p.policyDate) {
    const a = nextAnniversary(p.policyDate)
    if (a) out.push({ kind: 'anniversary', dueDate: a.date, years: a.years })
  }
  return out
}

async function sb(): Promise<any | null> {
  if (getBackendConfig().mode !== 'supabase') return null
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

/** 다가오는/최근 소개 기회 목록 (가까운 순). */
export async function listOpportunities(): Promise<Opportunity[]> {
  const pols = (await listPolicies()).filter((p) => p.policyKind === 'ours')
  if (pols.length === 0) return []
  // 처리 상태 불러오기
  const actions = new Map<string, 'done' | 'snoozed'>()
  const c = await sb()
  if (c) {
    try {
      const { data } = await c.from('referral_actions').select('policy_id, kind, due_date, status')
      for (const a of (data as any[]) ?? []) actions.set(`${a.policy_id}:${a.kind}:${a.due_date}`, a.status)
    } catch {
      /* 상태 없으면 전부 pending */
    }
  }
  const out: Opportunity[] = []
  for (const p of pols) {
    for (const cand of candidatesFor(p)) {
      const dday = ddayOf(cand.dueDate)
      if (dday < -PAST_DAYS || dday > FUTURE_DAYS) continue
      const key = `${p.id}:${cand.kind}:${cand.dueDate}`
      out.push({
        key,
        policyId: p.id,
        customerId: p.customerId,
        customerName: p.customerName || '(고객)',
        insurer: p.insurer,
        kind: cand.kind,
        dueDate: cand.dueDate,
        dday,
        years: cand.years,
        status: actions.get(key) ?? 'pending'
      })
    }
  }
  out.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0))
  return out
}

/** 처리 상태 저장(소개받음=done / 보류=snoozed). */
export async function setOpportunityStatus(o: Opportunity, status: 'done' | 'snoozed'): Promise<{ ok: boolean }> {
  const c = await sb()
  if (!c) return { ok: false }
  const me = (await c.auth.getSession()).data?.session?.user?.id ?? null
  try {
    await c.from('referral_actions').upsert(
      { policy_id: o.policyId, kind: o.kind, due_date: o.dueDate, status, staff_id: me, updated_at: new Date().toISOString() },
      { onConflict: 'policy_id,kind,due_date' }
    )
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

/** 처리 취소 → 다시 대기(pending). */
export async function clearOpportunityStatus(o: Opportunity): Promise<{ ok: boolean }> {
  const c = await sb()
  if (!c) return { ok: false }
  try {
    await c.from('referral_actions').delete().eq('policy_id', o.policyId).eq('kind', o.kind).eq('due_date', o.dueDate)
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

/** 상황별 따뜻한 복붙 멘트 (FC가 편집해서 발송). */
export function messageFor(o: Opportunity): string {
  const n = o.customerName
  switch (o.kind) {
    case 'delivery':
      return `${n} 고객님, 증권 잘 받으셨어요? 보장 내용 1분만 설명드릴게요 😊\n혹시 주변에 보험 점검이 필요하신 분 계시면 편하게 소개해 주세요 — 제가 끝까지 꼼꼼히 챙겨드리겠습니다.`
    case 'exemption_done':
      return `${n} 고객님, 오늘부터 보장이 정식으로 시작됐어요! 이제 안심하셔도 됩니다 🛡️\n가족이나 지인 중에 보장 점검이 필요하신 분 있으면 소개해 주세요 — 똑같이 성심껏 도와드릴게요 🙏`
    case 'paidup':
      return `${n} 고객님, 드디어 납입이 완료되셨어요 🎉 그동안 꾸준히 이어오신 것 진심으로 축하드립니다!\n주변에 보험 정리·점검이 필요하신 분 계시면 소개 부탁드려요 — 제가 책임지고 챙기겠습니다.`
    case 'renewal':
      return `${n} 고객님, 곧 갱신 시점이 다가와요 🔄 유지 조건·보험료 미리 확인해서 안내드릴게요.\n겸사겸사 지인 중에 보장 점검이 필요하신 분 있으면 소개해 주세요 — 깐깐하게 잘 봐드리겠습니다 😊`
    case 'anniversary':
      return `${n} 고객님, 가입 ${o.years ?? ''}주년이에요! 그동안 잘 지내셨죠? 보장 점검 겸 안부 전해요 🎂\n주변에 저 같은 담당자가 필요하신 분 있으면 소개해 주세요 — 감사한 마음으로 챙기겠습니다 🙏`
    default:
      return `${n} 고객님, 안부 전해요 😊 주변에 보험 점검이 필요하신 분 있으면 편하게 소개해 주세요.`
  }
}
