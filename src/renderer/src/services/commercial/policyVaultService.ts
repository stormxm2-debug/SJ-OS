/**
 * 고객 증권(PDF) 보관함 서비스.
 * - 총무(back-office)·대표·관리자: 고객을 골라 증권 PDF를 업로드/삭제.
 * - 각 FC: '자기 고객'의 증권만 열람(스토리지·테이블 RLS로 강제).
 * - 면책(exemption_*) 필드는 2단계(AI 추출)에서 채운다.
 * supabase 모드에서만 동작. 파일 내용은 로깅하지 않는다.
 */
import { initSupabaseClient, getSupabaseClient, isDemoMode } from './supabaseClient'
import { demoPolicies } from './demoData'
import { getBackendConfig } from './backendConfig'
import { prepareFiles, fileSizeIssue } from '@renderer/services/insurance-claim/claimExpertService'
import { shrinkPdfForReading } from './policyPdfShrink'
import { fetchAllPages } from './pagedFetch'

/* eslint-disable @typescript-eslint/no-explicit-any */

const BUCKET = 'customer-policies'
/** 보관(저장소)용 원본 한도. AI 판독은 큰 PDF를 앞쪽 페이지로 줄여 보낸다(policyPdfShrink). */
const MAX_MB = 50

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
  policyKind: 'ours' | 'existing'
  renewalDate: string | null
  paidupDate: string | null
  maturityDate: string | null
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
  'id, customer_id, insurer, product, file_path, file_name, policy_date, exemption_summary, exemption_end, policy_kind, renewal_date, paidup_date, maturity_date, created_at, customer:customers(name, owner_staff_id)'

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
    policyKind: r.policy_kind === 'existing' ? 'existing' : 'ours',
    renewalDate: r.renewal_date ?? null,
    paidupDate: r.paidup_date ?? null,
    maturityDate: r.maturity_date ?? null,
    createdAt: r.created_at
  }
}

/** 내가 볼 수 있는 증권 전체(최신순). FC=자기 고객만 / 총무·관리자=전체 (RLS). */
export async function listPolicies(opts?: { customerId?: string }): Promise<PolicyDoc[]> {
  const c = await sb()
  if (!c) {
    if (!isDemoMode()) return []
    return opts?.customerId ? demoPolicies.filter((p) => p.customerId === opts.customerId) : demoPolicies
  }
  // 예전엔 최신 1,000건에서 잘렸다(증권이 1,000건을 넘으면 오래된 증권이 목록에서 사라짐) — 끝까지 페이지로 가져온다.
  // 정렬 키에 id 를 더해 페이지 경계에서 행이 중복·누락되지 않게 한다.
  const { rows, error } = await fetchAllPages<any>(async (from, to) => {
    let q = c.from('customer_policies').select(COLS).order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to)
    if (opts?.customerId) q = q.eq('customer_id', opts.customerId)
    const res = await q
    return { rows: (res.data as any[]) ?? [], error: res.error }
  })
  if (error && rows.length === 0) return []
  return rows.map(map)
}

/** 증권 업로드(총무·관리자). PDF만. */
export async function uploadPolicy(
  customerId: string,
  file: File,
  meta: { insurer?: string; product?: string; policyDate?: string; kind?: 'ours' | 'existing'; renewalDate?: string; paidupDate?: string }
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
    policy_date: meta.policyDate || null,
    policy_kind: meta.kind === 'existing' ? 'existing' : 'ours',
    renewal_date: meta.renewalDate || null,
    paidup_date: meta.paidupDate || null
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

function addDays(iso: string, days: number): string {
  const d = new Date(iso + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function normalizeDate(v: unknown): string | null {
  const s = String(v ?? '').trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}
/** 일수를 '년/개월/일'로 읽기 좋게. */
function waitLabel(days: number): string {
  if (days >= 365 && days % 365 === 0) return `${days / 365}년`
  if (days >= 30 && days % 30 === 0) return `${days / 30}개월`
  return `${days}일`
}

/** 알릴의무 요약(exemption_summary) + 고객명 → 고객에게 보낼 안내문(복붙). */
export function noticeMessageFor(p: PolicyDoc): string {
  const n = p.customerName || '고객'
  const s = p.exemptionSummary || ''
  const lines: string[] = [`${n} 고객님, 가입하신 보험 중요 안내드려요 😊`]
  const seg = s.split('|').map((x) => x.trim())
  const start = seg.find((x) => x.startsWith('보장개시일'))
  const my = seg.find((x) => x.startsWith('면책'))
  const re = seg.find((x) => x.startsWith('감액'))
  const ex = seg.find((x) => x.startsWith('부담보'))
  if (start) lines.push(`• ${start}부터 보장이 시작돼요.`)
  if (my) lines.push(`• ${my} — 이 기간에는 해당 담보 보장이 안 되니 참고해 주세요.`)
  if (re) lines.push(`• ${re} — 초기에는 일부만 지급되는 담보가 있어요.`)
  if (ex) lines.push(`• ${ex} — 이 부위·질병은 해당 기간 동안 보장에서 제외돼요.`)
  lines.push('이 기간이 지나면 정상 보장됩니다. 궁금한 점 있으면 편하게 연락 주세요! 🙏')
  return lines.join('\n')
}

/** AI 판독 결과(검증·정규화 완료). 자동 업로드·면책 분석 공통. */
export interface PolicyExtraction {
  insurer: string | null
  productName: string | null
  startDate: string | null
  renewalDate: string | null
  paidupDate: string | null
  maturityDate: string | null
  insuredName: string | null
  policyholderName: string | null
  birthDate: string | null
  items: { coverage: string; waitingDays: number; waitingRule: string; basis: 'policy' | 'standard' }[]
  reductions: { coverage: string; reductionDays: number; reductionPercent: number }[]
  exclusions: { target: string; exclusionDays: number; wholeTerm: boolean }[]
}

function cleanName(v: unknown): string | null {
  const s = String(v ?? '').trim()
  return s && s.length <= 40 && !s.includes('*') ? s : null
}

function parseExtraction(ex: any): PolicyExtraction {
  const items = (Array.isArray(ex?.items) ? (ex.items as any[]) : [])
    .map((it) => ({
      coverage: String(it.coverage ?? '').trim(),
      waitingDays: Math.max(0, Math.min(3650, Math.round(Number(it.waitingDays) || 0))),
      waitingRule: String(it.waitingRule ?? ''),
      basis: (it.basis === 'policy' ? 'policy' : 'standard') as 'policy' | 'standard'
    }))
    .filter((it) => it.coverage && it.waitingDays > 0)
  const reductions = (Array.isArray(ex?.reductions) ? (ex.reductions as any[]) : [])
    .map((it) => ({
      coverage: String(it.coverage ?? '').trim(),
      reductionDays: Math.max(0, Math.min(3650, Math.round(Number(it.reductionDays) || 0))),
      reductionPercent: Math.max(0, Math.min(100, Math.round(Number(it.reductionPercent) || 0)))
    }))
    .filter((it) => it.coverage && it.reductionDays > 0)
  const exclusions = (Array.isArray(ex?.exclusions) ? (ex.exclusions as any[]) : [])
    .map((it) => ({
      target: String(it.target ?? '').trim(),
      exclusionDays: Math.max(0, Math.min(36500, Math.round(Number(it.exclusionDays) || 0))),
      wholeTerm: it.wholeTerm === true
    }))
    .filter((it) => it.target && (it.wholeTerm || it.exclusionDays > 0))
  return {
    insurer: (typeof ex?.insurer === 'string' && ex.insurer.trim()) || null,
    productName: (typeof ex?.productName === 'string' && ex.productName.trim()) || null,
    startDate: normalizeDate(ex?.startDate),
    renewalDate: normalizeDate(ex?.renewalDate),
    paidupDate: normalizeDate(ex?.paidupDate),
    maturityDate: normalizeDate(ex?.maturityDate),
    insuredName: cleanName(ex?.insuredName),
    policyholderName: cleanName(ex?.policyholderName),
    birthDate: normalizeDate(ex?.birthDate),
    items,
    reductions,
    exclusions
  }
}

/** 알릴의무 요약(보장개시일·면책·감액·부담보) + 면책 종료일(가장 늦은 면책). */
function buildSummary(ex: PolicyExtraction, startDate: string): { summary: string; exemptionEnd: string | null } {
  const myeonchaek = ex.items.map((it) => `${it.coverage} ${waitLabel(it.waitingDays)}`).join(', ')
  const gamaek = ex.reductions.map((it) => `${it.coverage} ${waitLabel(it.reductionDays)}${it.reductionPercent ? ` ${it.reductionPercent}%` : ''}`).join(', ')
  const budambo = ex.exclusions
    .map((it) => (it.wholeTerm ? `${it.target} 전(全)기간` : `${it.target} ${waitLabel(it.exclusionDays)}(~${addDays(startDate, it.exclusionDays)})`))
    .join(', ')
  const parts = [`보장개시일 ${startDate}`]
  if (myeonchaek) parts.push(`면책: ${myeonchaek}`)
  if (gamaek) parts.push(`감액: ${gamaek}`)
  if (budambo) parts.push(`부담보: ${budambo}`)
  const ends = ex.items.map((it) => addDays(startDate, it.waitingDays))
  return { summary: parts.join(' | '), exemptionEnd: ends.sort().slice(-1)[0] ?? null }
}

/**
 * 감액(가입 N년 미만 일부 지급) 종료 = '100% 지급 시작' 시점을 면책 알람으로 함께 등록한다.
 * 기존 면책 cron/알림센터/고객 알림톡이 그대로 D-7·당일 알림을 보내준다(백엔드 변경 불필요).
 */
function reductionAlertItems(ex: PolicyExtraction): PolicyExtraction['items'] {
  return ex.reductions.map((r) => ({
    coverage: `${r.coverage} 감액종료(100% 지급)`,
    waitingDays: r.reductionDays,
    waitingRule: `가입 후 ${waitLabel(r.reductionDays)} 미만 ${r.reductionPercent || 50}% 지급 → 이후 100% 보장`,
    basis: 'policy' as const
  }))
}

/** 면책+감액종료 알람 항목을 합친다(둘 다 같은 cron/알림센터로 나간다). */
function alertItemsFor(ex: PolicyExtraction): PolicyExtraction['items'] {
  return [...ex.items, ...reductionAlertItems(ex)]
}

/** 담당 FC 앞으로 면책(policy_exemptions) 등록 — 항목이 있을 때만(엣지함수, service_role). */
async function registerExemptions(
  c: any,
  customerId: string,
  startDate: string,
  insurer: string | null,
  productName: string | null,
  items: PolicyExtraction['items']
): Promise<{ ok: boolean; error?: string }> {
  if (items.length === 0) return { ok: true }
  try {
    const res = await c.functions.invoke('policy-exemption-register', {
      body: { customerId, startDate, insurer, productName, items }
    })
    if (res.error || !(res.data as any)?.ok) return { ok: false, error: (res.data as any)?.error ?? '면책 등록에 실패했습니다.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '면책 등록 중 오류가 발생했습니다.' }
  }
}

/** customer_policies 행에 요약·면책종료일·생애주기 날짜 반영(표시용, 실패해도 치명적 아님). */
async function saveSummaryToRow(
  c: any,
  policyId: string,
  summary: string,
  exemptionEnd: string | null,
  ex: PolicyExtraction,
  existing: { renewalDate?: string | null; paidupDate?: string | null; maturityDate?: string | null }
): Promise<void> {
  const patch: Record<string, unknown> = { exemption_summary: summary, exemption_end: exemptionEnd, updated_at: new Date().toISOString() }
  if (ex.renewalDate && !existing.renewalDate) patch.renewal_date = ex.renewalDate
  if (ex.paidupDate && !existing.paidupDate) patch.paidup_date = ex.paidupDate
  if (ex.maturityDate && !existing.maturityDate) patch.maturity_date = ex.maturityDate
  try {
    await c.from('customer_policies').update(patch).eq('id', policyId)
  } catch {
    /* 표시용 — 실패해도 면책 등록은 이미 됨 */
  }
}

/** 저장된 요약의 '90일/3개월/1년' 라벨을 일수로 되돌린다(buildSummary 역변환). */
function labelToDays(s: string): number {
  const t = s.trim()
  let m: RegExpMatchArray | null
  if ((m = t.match(/(\d+)\s*년/))) return Number(m[1]) * 365
  if ((m = t.match(/(\d+)\s*개월/))) return Number(m[1]) * 30
  if ((m = t.match(/(\d+)\s*일/))) return Number(m[1])
  return 0
}

/** 저장된 알릴의무 요약(면책·감액)을 알람 항목으로 복원 — AI 재판독 없이 기존 증권 재등록용. */
function itemsFromSummary(summary: string | null, fallbackDate: string | null): { startDate: string; items: PolicyExtraction['items'] } {
  const startFromDate = normalizeDate(fallbackDate) ?? ''
  if (!summary) return { startDate: startFromDate, items: [] }
  const seg = summary.split('|').map((s) => s.trim()).filter(Boolean)
  const startSeg = seg.find((s) => s.startsWith('보장개시일'))
  const startDate = (startSeg ? normalizeDate(startSeg.replace('보장개시일', '').trim()) : null) || startFromDate
  const pickChips = (prefix: string): string[] => {
    const s = seg.find((x) => x.startsWith(prefix))
    if (!s) return []
    return s.slice(prefix.length).replace(/^[:：]\s*/, '').split(',').map((c) => c.trim()).filter(Boolean)
  }
  const items: PolicyExtraction['items'] = []
  for (const chip of pickChips('면책')) {
    const m = chip.match(/^(.*?)\s*(\d+\s*(?:년|개월|일))$/)
    const coverage = (m ? m[1] : chip).trim()
    const days = m ? labelToDays(m[2]) : 0
    if (coverage && days > 0) items.push({ coverage, waitingDays: days, waitingRule: '증권 요약 복원', basis: 'policy' })
  }
  for (const chip of pickChips('감액')) {
    const m = chip.match(/^(.*?)\s*(\d+\s*(?:년|개월|일))(?:\s*(\d+)%)?$/)
    if (!m) continue
    const coverage = m[1].trim()
    const days = labelToDays(m[2])
    const pct = m[3] ? Number(m[3]) : 50
    if (coverage && days > 0) items.push({ coverage: `${coverage} 감액종료(100% 지급)`, waitingDays: days, waitingRule: `가입 후 ${waitLabel(days)} 미만 ${pct}% 지급 → 이후 100% 보장`, basis: 'policy' })
  }
  return { startDate, items }
}

/**
 * 기존 보관 증권들의 알람을 다시 등록(면책 + 감액 100% 지급 시작).
 * AI 재판독 없이 저장된 알릴의무 요약으로 복원하므로 빠르다(요약이 있는 증권만 대상).
 */
export async function reregisterAllAlerts(onProgress?: (done: number, total: number) => void): Promise<{ ok: boolean; total: number; registered: number; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, total: 0, registered: 0, error: '서버 연동이 필요합니다.' }
  const all = await listPolicies()
  const targets = all.filter((p) => p.exemptionSummary)
  let done = 0
  let registered = 0
  for (const p of targets) {
    const { startDate, items } = itemsFromSummary(p.exemptionSummary, p.policyDate)
    if (startDate && items.length > 0) {
      const reg = await registerExemptions(c, p.customerId, startDate, p.insurer, p.product, items)
      if (reg.ok) registered += 1
    }
    done += 1
    onProgress?.(done, targets.length)
  }
  return { ok: true, total: targets.length, registered }
}

/** 서버 함수 오류 본문의 이유를 사람이 읽을 문장으로 (AI 크레딧 부족 등). */
async function functionErrorText(err: unknown, fallback: string): Promise<string> {
  let msg = ''
  try {
    const ctx = (err as { context?: { json?: () => Promise<unknown> } })?.context
    const body = ctx?.json ? ((await ctx.json()) as { error?: unknown }) : null
    msg = typeof body?.error === 'string' ? body.error : ''
  } catch {
    /* 본문 없음 */
  }
  if (/credit balance|billing/i.test(msg)) return `${fallback} — AI(Claude) 이용 크레딧이 부족합니다. 대표님께 충전을 요청해 주세요.`
  if (/rate limit|overloaded/i.test(msg)) return `${fallback} — AI 사용량이 몰렸습니다. 1~2분 뒤 다시 시도해 주세요.`
  return msg ? `${fallback} (${msg.slice(0, 80)})` : fallback
}

/**
 * 증권 PDF를 AI로 판독만(DB 변경 없음). 자동 업로드(누구 증권인지 파악)·면책 분석의 공통 입구.
 * 보험사·상품·날짜·피보험자/계약자명·생년월일·면책·감액·부담보를 한 번에 읽는다.
 */
export async function extractPolicy(
  file: File,
  onProgress?: (msg: string) => void
): Promise<{ ok: true; extraction: PolicyExtraction } | { ok: false; error: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  if (file.size > MAX_MB * 1024 * 1024) return { ok: false, error: `파일은 ${MAX_MB}MB 이하여야 합니다.` }
  onProgress?.('증권 압축·준비 중…')
  let toRead: File[] = [file]
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  if (isPdf) {
    try {
      const shrunk = await shrinkPdfForReading(file)
      toRead = shrunk.files
      if (shrunk.note) onProgress?.(`큰 증권이라 ${shrunk.note} 중…`)
    } catch {
      return { ok: false, error: 'PDF를 열지 못했습니다. 파일이 손상되었거나 암호가 걸려 있는지 확인해 주세요.' }
    }
  } else {
    const issue = fileSizeIssue(file)
    if (issue) return { ok: false, error: issue }
  }
  const prepared = await prepareFiles(toRead)
  if (!prepared.ok) return { ok: false, error: prepared.error ?? '파일 준비 중 오류가 발생했습니다.' }
  onProgress?.('AI가 증권을 읽는 중… (30초~1분)')
  let ex: any = null
  try {
    const res = await c.functions.invoke('policy-extract-plus', { body: { files: prepared.docs } })
    if (res.error) return { ok: false, error: await functionErrorText(res.error, '증권 판독에 실패했습니다.') }
    ex = (res.data as any)?.extraction ?? null
  } catch {
    return { ok: false, error: '증권 판독에 실패했습니다.' }
  }
  if (!ex || !Array.isArray(ex.items)) return { ok: false, error: '증권 판독 결과가 비어 있습니다.' }
  return { ok: true, extraction: parseExtraction(ex) }
}

/**
 * 자동 업로드 — 이미 판독한 extraction으로 '고객에게' 증권을 저장하고
 * 면책 등록·알릴의무 요약까지 완성한다(총무가 FC만 고르고 PDF만 올리면 끝).
 */
export async function commitExtractedPolicy(
  args: { file: File; customerId: string; extraction: PolicyExtraction; kind: 'ours' | 'existing' },
  onProgress?: (msg: string) => void
): Promise<{ ok: boolean; count?: number; summary?: string; error?: string }> {
  const { file, customerId, extraction: ex, kind } = args
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  const me = await uid(c)
  if (!me) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    return { ok: false, error: '증권은 PDF 파일만 업로드할 수 있습니다.' }
  }
  if (file.size > MAX_MB * 1024 * 1024) return { ok: false, error: `파일은 ${MAX_MB}MB 이하여야 합니다.` }

  // 담당 FC(fc_id) — 편의 필터용.
  let fcId: string | null = null
  try {
    const { data: cust } = await c.from('customers').select('owner_staff_id').eq('id', customerId).maybeSingle()
    fcId = (cust?.owner_staff_id as string | null) ?? null
  } catch {
    fcId = null
  }

  const rand = (crypto as { randomUUID?: () => string }).randomUUID?.() ?? String(Date.now())
  const path = `${customerId}/${rand}.pdf`
  onProgress?.('증권 저장 중…')
  try {
    const up = await c.storage.from(BUCKET).upload(path, file, { contentType: 'application/pdf', upsert: false })
    if (up.error) return { ok: false, error: '업로드에 실패했습니다.' }
  } catch {
    return { ok: false, error: '업로드 중 오류가 발생했습니다.' }
  }
  const { data: inserted, error } = await c
    .from('customer_policies')
    .insert({
      customer_id: customerId,
      fc_id: fcId,
      insurer: ex.insurer,
      product: ex.productName,
      file_path: path,
      file_name: file.name.slice(0, 120),
      policy_date: ex.startDate,
      policy_kind: kind === 'existing' ? 'existing' : 'ours',
      renewal_date: ex.renewalDate,
      paidup_date: ex.paidupDate,
      maturity_date: ex.maturityDate
    })
    .select('id')
    .single()
  if (error || !inserted) {
    try {
      await c.storage.from(BUCKET).remove([path])
    } catch {
      /* ignore */
    }
    return { ok: false, error: '증권 정보 저장에 실패했습니다.' }
  }
  const policyId = (inserted as any).id as string

  // 보장개시일이 있을 때만 면책 등록 + 요약(없으면 파일만 보관).
  if (ex.startDate && /^\d{4}-\d{2}-\d{2}$/.test(ex.startDate)) {
    onProgress?.('담당 FC 앞으로 면책 등록 중…')
    const reg = await registerExemptions(c, customerId, ex.startDate, ex.insurer, ex.productName, alertItemsFor(ex))
    const { summary, exemptionEnd } = buildSummary(ex, ex.startDate)
    await saveSummaryToRow(c, policyId, summary, exemptionEnd, ex, {})
    return { ok: true, count: reg.ok ? ex.items.length : 0, summary }
  }
  return { ok: true, count: 0 }
}

/**
 * [면책 분석] — 이미 보관된 증권 행(p)을 AI로 판독해, 그 고객의 '담당 FC' 앞으로
 * 면책(policy_exemptions)을 등록한다(엣지함수 policy-exemption-register, service_role).
 * 등록되면 기존 cron이 D-7/도래 알림을 FC·고객에게 자동 발송한다.
 * 보관함 카드 표시용으로 customer_policies에도 요약·면책종료일을 저장한다.
 */
export async function analyzePolicyExemptions(
  p: PolicyDoc,
  onProgress?: (msg: string) => void
): Promise<{ ok: boolean; count?: number; summary?: string; error?: string }> {
  const c = await sb()
  if (!c) return { ok: false, error: '서버 연동이 필요합니다.' }
  // 1) 파일 내려받아 File로.
  const url = await policyUrl(p.filePath)
  if (!url) return { ok: false, error: '증권 파일을 불러오지 못했습니다.' }
  let file: File
  try {
    onProgress?.('증권 파일 준비 중…')
    const blob = await (await fetch(url)).blob()
    file = new File([blob], p.fileName || '증권.pdf', { type: 'application/pdf' })
  } catch {
    return { ok: false, error: '증권 파일을 불러오지 못했습니다.' }
  }
  // 2) AI 통합 판독.
  const r = await extractPolicy(file, onProgress)
  if (!r.ok) return r
  const ex = r.extraction
  const startDate = ex.startDate || normalizeDate(p.policyDate) || ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    return { ok: false, error: '보장개시일(가입일)을 못 읽었습니다. 보관함에서 가입일을 입력하고 다시 시도해 주세요.' }
  }
  // 3) 면책 등록(있을 때) + 요약 저장.
  onProgress?.('담당 FC 앞으로 면책 등록 중…')
  const reg = await registerExemptions(c, p.customerId, startDate, ex.insurer || p.insurer, ex.productName, alertItemsFor(ex))
  if (!reg.ok) return { ok: false, error: reg.error }
  const { summary, exemptionEnd } = buildSummary(ex, startDate)
  await saveSummaryToRow(c, p.id, summary, exemptionEnd, ex, {
    renewalDate: p.renewalDate,
    paidupDate: p.paidupDate,
    maturityDate: p.maturityDate
  })
  return { ok: true, count: ex.items.length, summary }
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
