import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import {
  CARD_CHECK_LEADS_TABLE,
  coerceCardCheckLeadRow,
  isCardCheckLeadsTableMissing,
  normalizeCardCheckStatus,
  type CardCheckLeadRow,
  type CardCheckLeadStatus
} from '@shared/insurance/cardCheckLeads'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 지점장 명함 QR '1분 무료체크' 리드(card_check_leads) 조회·상태/메모 저장.
 *
 * - 재직 직원이면 RLS 가 전 지점장 리드를 돌려준다(submitted_at 최신순, 최대 500건).
 * - 표가 아직 없으면(미적용 SQL · 42P01 / PGRST205) configured:false 를 조용히 돌려준다 — HTTP 400 배너 없음.
 * - 쓰기는 status · memo 두 칸만(DB 컬럼 GRANT). 실패해도 던지지 않고 친절한 error 문자열.
 */

export interface CardCheckLeadsQueryResult {
  configured: boolean
  rows: CardCheckLeadRow[]
  error?: string
}

const SELECT_COLUMNS =
  'id, source_key, form_id, sheet_tab, owner_name, owner_phone, customer_name, customer_phone, answers, yes_count, no_count, status, memo, submitted_at, created_at, updated_at'

export const CARD_CHECK_LEADS_LOAD_ERROR = '명함 리드를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.'
export const CARD_CHECK_LEADS_SAVE_ERROR = '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.'
export const CARD_CHECK_LEADS_FORBIDDEN_ERROR = '권한이 없거나 이미 삭제된 리드입니다.'
export const CARD_CHECK_MEMO_MAX = 2000

export async function listCardCheckLeads(): Promise<CardCheckLeadsQueryResult> {
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as any
    if (!client) return { configured: false, rows: [] }

    const { data, error } = await client
      .from(CARD_CHECK_LEADS_TABLE)
      .select(SELECT_COLUMNS)
      .order('submitted_at', { ascending: false })
      .limit(500)
    if (error) {
      if (isCardCheckLeadsTableMissing(error)) return { configured: false, rows: [] }
      return { configured: true, rows: [], error: CARD_CHECK_LEADS_LOAD_ERROR }
    }
    const rows: CardCheckLeadRow[] = []
    for (const raw of (Array.isArray(data) ? data : []) as unknown[]) {
      const row = coerceCardCheckLeadRow(raw)
      if (row) rows.push(row)
    }
    return { configured: true, rows }
  } catch {
    return { configured: true, rows: [], error: CARD_CHECK_LEADS_LOAD_ERROR }
  }
}

export interface CardCheckLeadSaveResult {
  ok: boolean
  error?: string
}

async function updateLead(id: string, patch: Record<string, unknown>): Promise<CardCheckLeadSaveResult> {
  const leadId = String(id ?? '').trim()
  if (!leadId) return { ok: false, error: CARD_CHECK_LEADS_SAVE_ERROR }
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as any
    if (!client) return { ok: false, error: CARD_CHECK_LEADS_SAVE_ERROR }
    const { data, error } = await client.from(CARD_CHECK_LEADS_TABLE).update(patch).eq('id', leadId).select('id')
    if (error) return { ok: false, error: CARD_CHECK_LEADS_SAVE_ERROR }
    if (!Array.isArray(data) || data.length === 0) return { ok: false, error: CARD_CHECK_LEADS_FORBIDDEN_ERROR }
    return { ok: true }
  } catch {
    return { ok: false, error: CARD_CHECK_LEADS_SAVE_ERROR }
  }
}

/** 상태 1탭 변경 저장 — status 한 칸만. */
export async function updateCardCheckLeadStatus(id: string, status: CardCheckLeadStatus): Promise<CardCheckLeadSaveResult> {
  return updateLead(id, { status: normalizeCardCheckStatus(status) })
}

/** 상담 메모 저장 — 빈 문자열은 null 로 지운다(2000자 제한). */
export async function updateCardCheckLeadMemo(id: string, memo: string): Promise<CardCheckLeadSaveResult> {
  const text = String(memo ?? '').trim().slice(0, CARD_CHECK_MEMO_MAX)
  return updateLead(id, { memo: text || null })
}
