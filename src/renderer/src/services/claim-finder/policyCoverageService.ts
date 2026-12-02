import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { policyUrl } from '@renderer/services/commercial/policyVaultService'

/**
 * 증권 보관함 → 보험금 발굴 '가입 담보' 출처.
 * 고객의 보관 증권 목록(담보 판독 여부 포함)을 읽고, 아직 안 읽은 증권은 policy-coverages 로
 * 담보명·가입금액을 한 번 판독해 set_policy_coverages RPC 로 증권에 저장한다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PolicyCoverageItem {
  name: string
  amount: number | null
  endDate?: string | null
  renewal?: boolean
  perDay?: boolean
}

export interface ExtractedPolicyCoverages {
  insurer?: string | null
  productName?: string | null
  contractDate?: string | null
  coverages: PolicyCoverageItem[]
  notes?: string
}

export interface VaultPolicy {
  id: string
  insurer: string | null
  product: string | null
  policyDate: string | null
  filePath: string
  fileName: string | null
  policyKind: 'ours' | 'existing'
  extracted: ExtractedPolicyCoverages | null
}

async function client(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

export async function listVaultPolicies(customerId: string): Promise<VaultPolicy[]> {
  const c = await client()
  if (!c) return []
  const { data, error } = await c
    .from('customer_policies')
    .select('id, insurer, product, policy_date, file_path, file_name, policy_kind, coverages')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false })
    .limit(30)
  if (error) return []
  return ((data as any[]) ?? []).map((r) => ({
    id: String(r.id),
    insurer: r.insurer ?? null,
    product: r.product ?? null,
    policyDate: r.policy_date ?? null,
    filePath: String(r.file_path ?? ''),
    fileName: r.file_name ?? null,
    policyKind: r.policy_kind === 'existing' ? 'existing' : 'ours',
    extracted: r.coverages && Array.isArray(r.coverages.coverages) ? (r.coverages as ExtractedPolicyCoverages) : null
  }))
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result ?? '').replace(/^data:[^,]*,/, ''))
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(blob)
  })
}

/** 증권 1건의 담보를 AI로 읽고 저장. 성공 시 담보 수와 결과. */
export async function extractVaultPolicy(p: VaultPolicy): Promise<{ ok: boolean; extracted?: ExtractedPolicyCoverages; error?: string }> {
  const c = await client()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const url = await policyUrl(p.filePath)
  if (!url) return { ok: false, error: '증권 파일을 열 수 없습니다.' }
  const blob = await fetch(url).then((r) => (r.ok ? r.blob() : null)).catch(() => null)
  if (!blob) return { ok: false, error: '증권 파일을 내려받지 못했습니다.' }
  if (blob.size > 9 * 1024 * 1024) return { ok: false, error: '증권 파일이 큽니다(9MB 초과).' }
  const mediaType = /\.pdf$/i.test(p.filePath) || blob.type === 'application/pdf' ? 'application/pdf' : blob.type || 'image/jpeg'

  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { data: sess } = await c.auth.getSession()
  const token = sess?.session?.access_token ?? anon
  let extracted: ExtractedPolicyCoverages
  try {
    const res = await fetch(`${base}/policy-coverages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ files: [{ name: p.fileName || 'policy.pdf', mediaType, data: await blobToBase64(blob) }] })
    })
    const data = (await res.json().catch(() => null)) as { success?: boolean; result?: ExtractedPolicyCoverages; error?: string } | null
    if (!res.ok || !data?.success || !data.result) return { ok: false, error: data?.error ?? `담보 판독 실패 (HTTP ${res.status})` }
    extracted = data.result
  } catch {
    return { ok: false, error: '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' }
  }
  if (!extracted.coverages?.length) return { ok: false, error: '증권에서 담보를 찾지 못했습니다.' }

  const { error } = await c.rpc('set_policy_coverages', { p_policy_id: p.id, p_coverages: extracted })
  if (error) return { ok: false, error: '판독 결과 저장에 실패했습니다.' }
  return { ok: true, extracted }
}
