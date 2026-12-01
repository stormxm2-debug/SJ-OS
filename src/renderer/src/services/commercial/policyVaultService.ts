/**
 * 고객 증권(PDF) 보관함 서비스.
 * - 총무(back-office)·대표·관리자: 고객을 골라 증권 PDF를 업로드/삭제.
 * - 각 FC: '자기 고객'의 증권만 열람(스토리지·테이블 RLS로 강제).
 * - 면책(exemption_*) 필드는 2단계(AI 추출)에서 채운다.
 * supabase 모드에서만 동작. 파일 내용은 로깅하지 않는다.
 */
import { initSupabaseClient, getSupabaseClient } from './supabaseClient'
import { getBackendConfig } from './backendConfig'

/* eslint-disable @typescript-eslint/no-explicit-any */

const BUCKET = 'customer-policies'
const MAX_MB = 15

export interface PolicyDoc {
  id: string
  customerId: string
  customerName: string
  insurer: string | null
  product: string | null
  filePath: string
  fileName: string | null
  policyDate: string | null
  exemptionSummary: string | null
  exemptionEnd: string | null
  createdAt: string
}

async function sb(): Promise<any | null> {
  if (getBackendConfig().mode !== 'supabase') return null
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}
async function uid(c: any): Promise<string | null> {
  const { data } = await c.auth.getSession()
  return data?.session?.user?.id ?? null
}

const COLS =
  'id, customer_id, insurer, product, file_path, file_name, policy_date, exemption_summary, exemption_end, created_at, customer:customers(name, owner_staff_id)'

function map(r: any): PolicyDoc {
  return {
    id: r.id,
    customerId: r.customer_id,
    customerName: r.customer?.name ?? '',
    insurer: r.insurer ?? null,
    product: r.product ?? null,
    filePath: r.file_path,
    fileName: r.file_name ?? null,
    policyDate: r.policy_date ?? null,
    exemptionSummary: r.exemption_summary ?? null,
    exemptionEnd: r.exemption_end ?? null,
    createdAt: r.created_at
  }
}

/** 내가 볼 수 있는 증권 전체(최신순). FC=자기 고객만 / 총무·관리자=전체 (RLS). */
export async function listPolicies(opts?: { customerId?: string }): Promise<PolicyDoc[]> {
  const c = await sb()
  if (!c) return []
  let q = c.from('customer_policies').select(COLS).order('created_at', { ascending: false }).limit(500)
  if (opts?.customerId) q = q.eq('customer_id', opts.customerId)
  const { data, error } = await q
  if (error) return []
  return ((data as any[]) ?? []).map(map)
}

/** 증권 업로드(총무·관리자). PDF만. */
export async function uploadPolicy(
  customerId: string,
  file: File,
  meta: { insurer?: string; product?: string; policyDate?: string }
): Promise<{ ok: boolean; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  const me = await uid(c)
  if (!me) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    return { ok: false, error: '증권은 PDF 파일만 업로드할 수 있습니다.' }
  }
  if (file.size > MAX_MB * 1024 * 1024) return { ok: false, error: `파일은 ${MAX_MB}MB 이하여야 합니다.` }

  // 고객 소유 FC(fc_id) 조회 — 편의 필터용.
  let fcId: string | null = null
  try {
    const { data: cust } = await c.from('customers').select('owner_staff_id').eq('id', customerId).maybeSingle()
    fcId = (cust?.owner_staff_id as string | null) ?? null
  } catch {
    fcId = null
  }

  const rand = (crypto as { randomUUID?: () => string }).randomUUID?.() ?? String(Date.now())
  const path = `${customerId}/${rand}.pdf`
  try {
    const up = await c.storage.from(BUCKET).upload(path, file, { contentType: 'application/pdf', upsert: false })
    if (up.error) return { ok: false, error: '업로드에 실패했습니다.' }
  } catch {
    return { ok: false, error: '업로드 중 오류가 발생했습니다.' }
  }
  const { error } = await c.from('customer_policies').insert({
    customer_id: customerId,
    fc_id: fcId,
    insurer: meta.insurer?.trim() || null,
    product: meta.product?.trim() || null,
    file_path: path,
    file_name: file.name.slice(0, 120),
    policy_date: meta.policyDate || null
  })
  if (error) {
    // 행 생성 실패 시 올린 파일 정리.
    try {
      await c.storage.from(BUCKET).remove([path])
    } catch {
      /* ignore */
    }
    return { ok: false, error: '증권 정보 저장에 실패했습니다.' }
  }
  return { ok: true }
}

/** 열람용 서명 URL(1시간). 접근 권한은 스토리지 정책이 강제한다. */
export async function policyUrl(filePath: string): Promise<string | null> {
  const c = await sb()
  if (!c) return null
  try {
    const { data } = await c.storage.from(BUCKET).createSignedUrl(filePath, 3600)
    return data?.signedUrl ?? null
  } catch {
    return null
  }
}

/** 증권 삭제(총무·관리자). 파일 + 행. */
export async function deletePolicy(id: string, filePath: string): Promise<{ ok: boolean; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  const { error } = await c.from('customer_policies').delete().eq('id', id)
  if (error) return { ok: false, error: '삭제에 실패했습니다.' }
  try {
    await c.storage.from(BUCKET).remove([filePath])
  } catch {
    /* 파일 정리는 실패해도 치명적이지 않음 */
  }
  return { ok: true }
}
