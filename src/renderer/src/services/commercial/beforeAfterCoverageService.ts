import * as XLSX from 'xlsx'
import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from './supabaseClient'

/**
 * 보장분석(이전이후) — 가입제안서/증권 PDF에서 담보·가입금액을 AI로 추출(coverage-extract
 * 엣지함수)하고, 이전(기존)/이후(신규)로 나눠 카테고리별 비교표를 만든다. 서버 저장 없음.
 * 개인정보(이름·파일명)는 요약·로깅하지 않는다.
 */

export const COVERAGE_CATEGORIES = [
  '사망',
  '후유장해',
  '암진단',
  '유사암',
  '항암치료',
  '뇌혈관진단',
  '심장진단',
  '입원비',
  '수술비',
  '암수술입원',
  '상해골절',
  '실손의료비',
  '배상책임',
  '운전자',
  '치아',
  '적립연금',
  '기타'
] as const
export type CoverageCategory = (typeof COVERAGE_CATEGORIES)[number]

export interface CoverageItem {
  category: CoverageCategory
  label: string
  amountText: string
  amountManwon: number | null
  premium: number | null
}
export interface ExtractedDoc {
  insurer: string | null
  product: string | null
  monthlyPremium: number | null
  items: CoverageItem[]
}
/** 화면에서 다루는 문서(추출 결과 + 이전/이후 구분). */
export interface AnalysisDoc extends ExtractedDoc {
  id: string
  fileName: string
  kind: 'before' | 'after'
}

export interface CellItem {
  label: string
  amountText: string
  amountManwon: number | null
  insurer: string | null
}
export interface CategoryRow {
  category: CoverageCategory
  before: CellItem[]
  after: CellItem[]
}
export interface BeforeAfter {
  rows: CategoryRow[]
  beforePremium: number
  afterPremium: number
  beforeInsurers: string[]
  afterInsurers: string[]
}

// ── 금액 한글 표기 (대표 요청: 1억·3천만 식) ──────────────────────────────────
/** 만원 단위 정수 → '3천만원' · '1억 2천만원' · '500만원'. 0/없으면 ''. */
export function fmtManwon(manwon: number | null | undefined): string {
  if (manwon == null || manwon <= 0) return ''
  const eok = Math.floor(manwon / 10000)
  const man = manwon % 10000
  const korMan = (n: number): string => (n % 1000 === 0 && n >= 1000 ? `${n / 1000}천` : n.toLocaleString('ko-KR'))
  const parts: string[] = []
  if (eok) parts.push(`${eok}억`)
  if (man) parts.push(`${korMan(man)}만`)
  return `${parts.join(' ')}원`
}
/** 원 단위 정수 → '4만 2,401원' · '27만 2,774원' · '5만원'. */
export function fmtWon(won: number | null | undefined): string {
  if (won == null || won <= 0) return '0원'
  const man = Math.floor(won / 10000)
  const rest = won % 10000
  if (man && rest) return `${man.toLocaleString('ko-KR')}만 ${rest.toLocaleString('ko-KR')}원`
  if (man) return `${man.toLocaleString('ko-KR')}만원`
  return `${rest.toLocaleString('ko-KR')}원`
}
/** 담보 셀 금액 표시: 한글 금액(만원 환산값) 우선, 없으면 원문(amountText). */
export function cellAmountLabel(c: { amountManwon: number | null; amountText: string }): string {
  return fmtManwon(c.amountManwon) || c.amountText || '—'
}
/** 카테고리 행의 이전/이후 합계(만원). amountManwon 없는 항목은 0으로 본다. */
export function rowSums(row: CategoryRow): { before: number; after: number } {
  const sum = (cells: CellItem[]): number => cells.reduce((s, c) => s + (c.amountManwon ?? 0), 0)
  return { before: sum(row.before), after: sum(row.after) }
}

const MAX_MB = 15

function cat(v: unknown): CoverageCategory {
  return (COVERAGE_CATEGORIES as readonly string[]).includes(String(v)) ? (String(v) as CoverageCategory) : '기타'
}
function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^0-9.]/g, ''))
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null
  }
  return null
}

async function blobToBase64(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => {
      const s = String(r.result ?? '')
      resolve(s.slice(s.indexOf(',') + 1))
    }
    r.onerror = () => reject(new Error('file-read'))
    r.readAsDataURL(blob)
  })
}

async function bearer(): Promise<string | undefined> {
  const anon = getSupabaseAnonKey()
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as { auth?: { getSession: () => Promise<{ data?: { session?: { access_token?: string } } }> } } | null
    const { data } = (await client?.auth?.getSession()) ?? {}
    return data?.session?.access_token ?? anon
  } catch {
    return anon
  }
}

/** PDF/사진 한 장에서 담보·가입금액 추출. 1분 내외 소요. */
export async function extractCoverage(file: File): Promise<{ ok: boolean; doc?: ExtractedDoc; error?: string; disabled?: boolean }> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  const isImg = /^image\/(jpeg|png|gif|webp)$/.test(file.type)
  if (!isPdf && !isImg) return { ok: false, error: `"${file.name}" 은 PDF 또는 사진(JPG·PNG)만 됩니다.` }
  if (file.size > MAX_MB * 1024 * 1024) return { ok: false, error: `"${file.name}" 파일은 ${MAX_MB}MB 이하여야 합니다.` }

  let data = ''
  try {
    data = await blobToBase64(file)
  } catch {
    return { ok: false, error: `"${file.name}" 파일을 읽지 못했습니다.` }
  }
  if (!data) return { ok: false, error: `"${file.name}" 파일이 비어 있습니다.` }
  const mediaType = isPdf ? 'application/pdf' : file.type

  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 170000)
  try {
    const token = (await bearer()) ?? anon
    const res = await fetch(`${base}/coverage-extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ files: [{ name: file.name, data, mediaType }] }),
      signal: controller.signal
    })
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok || !payload?.success) {
      const disabled = payload?.code === 'ANTHROPIC_API_KEY_MISSING' || res.status === 404
      return { ok: false, error: String(payload?.error ?? `담보 추출 실패 (HTTP ${res.status})`), disabled }
    }
    const raw = (payload.result ?? {}) as Record<string, unknown>
    const items: CoverageItem[] = (Array.isArray(raw.items) ? (raw.items as Record<string, unknown>[]) : [])
      .map((it) => ({
        category: cat(it.category),
        label: String(it.label ?? '').trim().slice(0, 60),
        amountText: String(it.amountText ?? '').trim().slice(0, 40),
        amountManwon: num(it.amountManwon),
        premium: num(it.premium)
      }))
      .filter((it) => it.label)
    return {
      ok: true,
      doc: {
        insurer: raw.insurer ? String(raw.insurer).trim().slice(0, 40) : null,
        product: raw.product ? String(raw.product).trim().slice(0, 80) : null,
        monthlyPremium: num(raw.monthlyPremium),
        items
      }
    }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '추출 시간이 초과되었습니다. 다시 시도해 주세요.' : '추출 중 오류가 발생했습니다.' }
  } finally {
    window.clearTimeout(timer)
  }
}

function uniq(list: (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const v of list) {
    const s = (v ?? '').trim()
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

/** 이전/이후 문서들을 카테고리별 비교표로 집계. */
export function buildBeforeAfter(docs: AnalysisDoc[]): BeforeAfter {
  const before = docs.filter((d) => d.kind === 'before')
  const after = docs.filter((d) => d.kind === 'after')
  const cellsFor = (list: AnalysisDoc[], category: CoverageCategory): CellItem[] =>
    list.flatMap((d) => d.items.filter((it) => it.category === category).map((it) => ({ label: it.label, amountText: it.amountText, amountManwon: it.amountManwon, insurer: d.insurer })))

  const rows: CategoryRow[] = []
  for (const category of COVERAGE_CATEGORIES) {
    const b = cellsFor(before, category)
    const a = cellsFor(after, category)
    if (b.length || a.length) rows.push({ category, before: b, after: a })
  }
  const sumPrem = (list: AnalysisDoc[]): number => list.reduce((s, d) => s + (d.monthlyPremium ?? 0), 0)
  return {
    rows,
    beforePremium: sumPrem(before),
    afterPremium: sumPrem(after),
    beforeInsurers: uniq(before.map((d) => d.insurer)),
    afterInsurers: uniq(after.map((d) => d.insurer))
  }
}

// ── 고객에 저장 · 이력 (coverage_ba_analyses) ────────────────────────────────
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SavedBAAnalysis {
  id: string
  customerId?: string
  customerName: string
  docs: AnalysisDoc[]
  updatedAt: string
}

async function sbClient(): Promise<{ client: any; uid: string } | null> {
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as any
    if (!client) return null
    const { data } = await client.auth.getSession()
    const uid = data?.session?.user?.id
    return uid ? { client, uid } : null
  } catch {
    return null
  }
}

/** 분석을 고객에 저장(또는 갱신). id 를 주면 덮어쓴다. */
export async function saveBAAnalysis(args: { id?: string; customerId?: string; customerName: string; docs: AnalysisDoc[] }): Promise<{ ok: boolean; id?: string; error?: string }> {
  const s = await sbClient()
  if (!s) return { ok: false, error: '로그인(서버 연결) 후 저장할 수 있습니다.' }
  const id = args.id || `ba-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const updatedAt = new Date().toISOString()
  // File 등 비직렬화 값은 저장하지 않는다 (docs 는 이미 직렬화 가능).
  const data = { docs: args.docs, customerName: args.customerName, customerId: args.customerId ?? null, savedAt: updatedAt }
  try {
    const { error } = await s.client.from('coverage_ba_analyses').upsert({
      id,
      owner_staff_id: s.uid,
      customer_id: args.customerId ?? null,
      customer_name: args.customerName.slice(0, 80),
      data,
      updated_at: updatedAt
    })
    if (error) return { ok: false, error: '저장에 실패했습니다.' }
    return { ok: true, id }
  } catch {
    return { ok: false, error: '저장 중 오류가 발생했습니다.' }
  }
}

/** 저장된 분석 목록. customerId 를 주면 그 고객 것만, 없으면 내 최근 것. */
export async function listBAAnalyses(customerId?: string): Promise<{ ok: boolean; items: SavedBAAnalysis[]; error?: string }> {
  const s = await sbClient()
  if (!s) return { ok: false, items: [], error: '로그인 후 사용할 수 있습니다.' }
  try {
    let q = s.client.from('coverage_ba_analyses').select('id, customer_id, customer_name, data, updated_at').order('updated_at', { ascending: false }).limit(50)
    if (customerId) q = q.eq('customer_id', customerId)
    const { data, error } = await q
    if (error) return { ok: false, items: [], error: '목록을 불러오지 못했습니다.' }
    const items: SavedBAAnalysis[] = (Array.isArray(data) ? data : []).map((r: any) => ({
      id: String(r.id),
      customerId: (r.customer_id as string | null) ?? undefined,
      customerName: String(r.customer_name ?? r.data?.customerName ?? ''),
      docs: Array.isArray(r.data?.docs) ? (r.data.docs as AnalysisDoc[]) : [],
      updatedAt: String(r.updated_at ?? '')
    }))
    return { ok: true, items }
  } catch {
    return { ok: false, items: [], error: '목록 조회 중 오류가 발생했습니다.' }
  }
}

export async function deleteBAAnalysis(id: string): Promise<{ ok: boolean; error?: string }> {
  const s = await sbClient()
  if (!s) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  try {
    const { error } = await s.client.from('coverage_ba_analyses').delete().eq('id', id)
    if (error) return { ok: false, error: '삭제에 실패했습니다.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '삭제 중 오류가 발생했습니다.' }
  }
}

/** 이전이후 비교표를 엑셀(.xlsx)로 내려받기. 카테고리별로 이전/이후 담보를 나열한다. */
export function exportBeforeAfterXlsx(ba: BeforeAfter, customerName: string): void {
  const diff = ba.afterPremium - ba.beforePremium
  const aoa: (string | number)[][] = []
  aoa.push([`${customerName || '고객'} 보장분석 (이전 → 이후)`])
  aoa.push([`이전 월보험료 합계: ${fmtWon(ba.beforePremium)}`, `이후 월보험료 합계: ${fmtWon(ba.afterPremium)}`, `차액: ${diff > 0 ? '+' : ''}${fmtWon(Math.abs(diff))}${diff <= 0 ? ' 절감' : ' 증가'}`])
  aoa.push([])
  aoa.push(['카테고리', '구분', '담보', '가입금액', '가입금액(원문)', '보험사'])
  for (const row of ba.rows) {
    for (const c of row.before) aoa.push([row.category, '이전', c.label, cellAmountLabel(c), c.amountText, c.insurer ?? ''])
    for (const c of row.after) aoa.push([row.category, '이후', c.label, cellAmountLabel(c), c.amountText, c.insurer ?? ''])
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = [{ wch: 12 }, { wch: 6 }, { wch: 32 }, { wch: 14 }, { wch: 14 }, { wch: 14 }]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, '보장분석')
  const day = new Date().toISOString().slice(0, 10)
  XLSX.writeFile(wb, `보장분석_${(customerName || '고객').replace(/[\\/?*[\]:]/g, ' ')}_${day}.xlsx`)
}
