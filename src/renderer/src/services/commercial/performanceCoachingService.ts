/**
 * 실적 미달자 관리(코칭·면담) 서비스.
 *
 * - 미달 기준: 월 '공통 목표금액'(monthly_sales_targets). 이번달 실적 합계가 그 미만인
 *   활성 FC(role='fc', status='active') = 미달자.
 * - 목표금액 설정: 대표·관리자(RLS). 열람: 모든 로그인(본인 자기상태용).
 * - 면담(코칭) 기록: coaching_notes — 대표·관리자 전용(직원 본인에게도 비공개, RLS).
 * - supabase 모드에서만 동작. 데모(local)에서는 안전한 빈 값/no-op.
 */
import { initSupabaseClient, getSupabaseClient } from './supabaseClient'
import { getBackendConfig } from './backendConfig'

/* eslint-disable @typescript-eslint/no-explicit-any */

export function currentMonth(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map((n) => parseInt(n, 10))
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

async function sb(): Promise<any | null> {
  if (getBackendConfig().mode !== 'supabase') return null
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}
async function uid(client: any): Promise<string | null> {
  const { data } = await client.auth.getSession()
  return data?.session?.user?.id ?? null
}

export interface StaffPerf {
  staffId: string
  name: string
  teamId: string | null
  total: number
  under: boolean
}

export interface MyStatus {
  total: number
  target: number | null
  shortfall: number
  under: boolean
  hasTarget: boolean
}

export interface CoachingNote {
  id: string
  staffId: string
  month: string | null
  note: string
  authorName: string
  createdAt: string
}

/** 월 목표금액 조회 (없으면 null). */
export async function getMonthlyTarget(month: string): Promise<number | null> {
  const c = await sb()
  if (!c) return null
  const { data } = await c.from('monthly_sales_targets').select('amount').eq('month', month).maybeSingle()
  return data?.amount != null ? Number(data.amount) : null
}

/** 월 목표금액 설정 (대표·관리자). */
export async function setMonthlyTarget(month: string, amount: number): Promise<{ ok: boolean; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  const me = await uid(c)
  const { error } = await c
    .from('monthly_sales_targets')
    .upsert({ month, amount, updated_by: me, updated_at: new Date().toISOString() }, { onConflict: 'month' })
  if (error) return { ok: false, error: '목표금액 저장에 실패했습니다.' }
  return { ok: true }
}

/**
 * 해당 월 활성 FC별 실적 합계 + 미달 여부. (대표·관리자용 — RLS가 전체 열람 허용)
 * 실적 0건 FC도 포함한다. target이 null이면 under는 모두 false.
 */
export async function listStaffPerformance(
  month: string
): Promise<{ target: number | null; rows: StaffPerf[] }> {
  const c = await sb()
  if (!c) return { target: null, rows: [] }
  const target = await getMonthlyTarget(month)
  const { data: fcs, error: e1 } = await c
    .from('profiles')
    .select('id, name, team_id')
    .eq('role', 'fc')
    .eq('status', 'active')
  if (e1) return { target, rows: [] }
  const { data: entries, error: e2 } = await c.from('performance_entries').select('staff_id, amount').eq('month', month)
  if (e2) return { target, rows: [] }
  const sum = new Map<string, number>()
  for (const r of (entries as any[]) ?? []) {
    sum.set(r.staff_id, (sum.get(r.staff_id) ?? 0) + Number(r.amount ?? 0))
  }
  const rows: StaffPerf[] = ((fcs as any[]) ?? []).map((p) => {
    const total = sum.get(p.id) ?? 0
    return { staffId: p.id, name: p.name ?? '(이름없음)', teamId: p.team_id ?? null, total, under: target != null && total < target }
  })
  // 실적 낮은 순 → 미달자가 위로.
  rows.sort((a, b) => a.total - b.total)
  return { target, rows }
}

/** 본인(FC)의 이번달 자기 상태. 면담 메모는 포함하지 않는다. */
export async function myStatus(month: string): Promise<MyStatus | null> {
  const c = await sb()
  if (!c) return null
  const me = await uid(c)
  if (!me) return null
  const target = await getMonthlyTarget(month)
  const { data: entries } = await c.from('performance_entries').select('amount').eq('staff_id', me).eq('month', month)
  const total = ((entries as any[]) ?? []).reduce((a, r) => a + Number(r.amount ?? 0), 0)
  const hasTarget = target != null
  const shortfall = hasTarget ? Math.max(0, (target as number) - total) : 0
  return { total, target, shortfall, under: hasTarget && total < (target as number), hasTarget }
}

/** 한 직원의 면담 기록 (최신순). 대표·관리자만 조회된다(RLS). */
export async function listNotes(staffId: string): Promise<CoachingNote[]> {
  const c = await sb()
  if (!c) return []
  const { data, error } = await c
    .from('coaching_notes')
    .select('id, staff_id, month, note, created_at, author:profiles!coaching_notes_author_id_fkey(name)')
    .eq('staff_id', staffId)
    .order('created_at', { ascending: false })
  if (error) return []
  return ((data as any[]) ?? []).map((r) => ({
    id: r.id,
    staffId: r.staff_id,
    month: r.month ?? null,
    note: r.note ?? '',
    authorName: r.author?.name ?? '',
    createdAt: r.created_at
  }))
}

export async function addNote(staffId: string, note: string, month: string): Promise<{ ok: boolean; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  const text = note.trim()
  if (!text) return { ok: false, error: '면담 내용을 입력해주세요.' }
  const { error } = await c.from('coaching_notes').insert({ staff_id: staffId, note: text, month })
  if (error) return { ok: false, error: '면담 기록 저장에 실패했습니다.' }
  return { ok: true }
}

export async function updateNote(id: string, note: string): Promise<{ ok: boolean; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  const text = note.trim()
  if (!text) return { ok: false, error: '면담 내용을 입력해주세요.' }
  const { error } = await c.from('coaching_notes').update({ note: text, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) return { ok: false, error: '면담 기록 수정에 실패했습니다.' }
  return { ok: true }
}

export async function deleteNote(id: string): Promise<{ ok: boolean; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  const { error } = await c.from('coaching_notes').delete().eq('id', id)
  if (error) return { ok: false, error: '면담 기록 삭제에 실패했습니다.' }
  return { ok: true }
}

/** 원화 표기 (만원 단위가 아니라 원 단위 그대로, 천단위 콤마). */
export function won(n: number): string {
  return `${Math.round(n).toLocaleString('ko-KR')}원`
}
