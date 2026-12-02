import type { CustomerAttachment } from '@shared/commercial/models'
import { getBackendConfig } from './backendConfig'
import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import { supabaseConsultationAdapter, type ConsultationWithCustomer } from './supabaseConsultationAdapter'
import { UPLOAD_KINDS } from '@renderer/services/health-record/healthUploadService'

/**
 * 고객 상세 창의 탭(상담·증권·건강기록)용 — 고객 한 명 기준으로 모아 읽기만 한다.
 * 볼 수 있는 범위는 각 테이블의 RLS 그대로 (담당 FC·총무·대표).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export async function loadCustomerConsultations(customerId: string): Promise<ConsultationWithCustomer[]> {
  if (getBackendConfig().mode !== 'supabase') return []
  const res = await supabaseConsultationAdapter.listConsultationsByCustomer(customerId)
  return res.ok ? res.data : []
}

export interface CustomerHealthItem {
  id: string
  /** 'upload' = 자료 직접 올리기, 'lookup' = 건강보험 조회 */
  source: 'upload' | 'lookup'
  title: string
  status: string
  createdAt: string
  memo?: string
  files: CustomerAttachment[]
}

const STATUS_LABEL: Record<string, string> = {
  draft: '준비',
  awaiting_customer: '고객 입력 대기',
  awaiting_auth: '본인인증 대기',
  consented: '동의 완료',
  fetching: '조회 중',
  completed: '조회 완료',
  failed: '실패'
}

function productLabel(p: string): string {
  if (p.includes('my-medicine')) return '먹는 약 조회 (심평원)'
  if (p.includes('hira')) return '진료기록 조회 (심평원)'
  if (p.includes('nhis')) return '진료이력 조회 (건강보험공단)'
  return '건강기록 조회'
}

export async function loadCustomerHealth(customerId: string): Promise<CustomerHealthItem[]> {
  if (getBackendConfig().mode !== 'supabase') return []
  try {
    await initSupabaseClient()
    const c = getSupabaseClient() as any
    if (!c) return []
    const { data } = await c
      .from('health_record_requests')
      .select('id, product, status, provider, request_meta, created_at')
      .eq('customer_id', customerId)
      .neq('status', 'expired')
      .order('created_at', { ascending: false })
      .limit(30)
    return ((data as any[]) ?? []).map((r) => {
      const upload = r.provider === 'upload'
      const kind = UPLOAD_KINDS.find((k) => k.v === r.request_meta?.kind)
      return {
        id: String(r.id),
        source: upload ? 'upload' : 'lookup',
        title: upload ? (kind?.label ?? '올린 자료') : productLabel(String(r.product ?? '')),
        status: upload ? '자료 업로드' : (STATUS_LABEL[String(r.status)] ?? String(r.status ?? '')),
        createdAt: String(r.created_at ?? ''),
        memo: upload ? (r.request_meta?.memo ?? undefined) : undefined,
        files: upload && Array.isArray(r.request_meta?.files) ? (r.request_meta.files as CustomerAttachment[]) : []
      } as CustomerHealthItem
    })
  } catch {
    return []
  }
}
