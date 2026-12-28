import { categoryAmount } from './silsonTerms'
import * as XLSX from 'xlsx'
import { CHUNK_OVER_PAGES, CHUNK_PARALLEL, chunkRanges, mergeDocs, mergePolicyChunks, rangeLabel } from './coverageChunks'
import { protectedPdfMessage } from '@renderer/services/files/pdfProtection'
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
/** 지금 매달 내는 보험료 — 납입완료(완납)면 0. */
export const payingPremium = (d: { monthlyPremium: number | null; paidUp?: boolean }): number => (d.paidUp ? 0 : d.monthlyPremium ?? 0)
export interface ExtractedDoc {
  insurer: string | null
  product: string | null
  monthlyPremium: number | null
  /** 납입완료(완납)·납입면제 상태 — 더 낼 보험료가 없어 월 보험료 합계에서 뺀다 */
  paidUp?: boolean
  /** 계약일(가입일) 'YYYY-MM-DD' 또는 'YYYY-MM' — 실손 세대 판단용, 모르면 없음 */
  contractDate?: string | null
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
  /** 이 담보가 들어 있던 증권의 계약일 (실손 세대·가입년도 표시용) */
  contractDate?: string | null
  /** 이 담보가 들어 있던 증권(문서) id — 기존 보험을 증권별로 나눌 때 쓴다 */
  docId?: string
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
export { categoryAmount }

export function rowSums(row: CategoryRow): { before: number; after: number } {
  return { before: categoryAmount(row.category, row.before), after: categoryAmount(row.category, row.after) }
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
/** cancel 신호를 주면 판독 도중에 멈출 수 있다(잘못 올린 파일). 멈추면 { ok:false, cancelled:true }. */
type ExtractResult = {
  ok: boolean
  doc?: ExtractedDoc
  /** split 모드 — 한 파일 안의 증권(계약)별 결과. 계약이 하나면 1개. */
  docs?: ExtractedDoc[]
  error?: string
  disabled?: boolean
  cancelled?: boolean
  /** false 면 묶음 자동 재시도(한 번 더 읽기)를 하지 않는다 — 504(빈 본문)·타임아웃처럼 다시 걸어도 같은 결과일 때 */
  retryable?: boolean
}

/**
 * 긴 PDF(보장분석 보고서·여러 증권 묶음)는 몇 쪽씩 나눠 따로 읽고 합친다.
 * 서버 판독이 150초에서 끊기기 때문 — 통째로 보내면 긴 문서는 끝까지 못 읽는다.
 * onProgress 로 "3/7 묶음" 같은 진행 상황을 알려 준다.
 */
export async function extractCoverage(
  file: File,
  cancel?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
  /** split=true: KB 보장분석표처럼 여러 증권이 한 파일에 있으면 증권별로 나눠 돌려준다(docs). */
  opts?: { split?: boolean }
): Promise<ExtractResult> {
  const split = opts?.split === true
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  if (!isPdf || file.size > MAX_MB * 1024 * 1024) return extractOne(file, cancel, false, split)

  let parts: { file: File; label: string }[] = []
  try {
    const { PDFDocument } = await import('pdf-lib')
    const src = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true })
    const total = src.getPageCount()
    if (total <= CHUNK_OVER_PAGES) return extractOne(file, cancel, false, split)
    // 보안 PDF를 쪽별로 나누면 빈 쪽이 나가 담보가 없는 것처럼 읽힌다
    if (src.isEncrypted) return { ok: false, error: protectedPdfMessage(file.name) }
    for (const pages of chunkRanges(total)) {
      const out = await PDFDocument.create()
      ;(await out.copyPages(src, pages)).forEach((pg) => out.addPage(pg))
      const bytes = await out.save()
      parts.push({ file: new File([bytes as BlobPart], file.name, { type: 'application/pdf' }), label: rangeLabel(pages) })
    }
  } catch {
    // 쪽을 나눌 수 없는 PDF(손상 등)는 예전처럼 통째로 읽어 본다
    parts = []
  }
  if (parts.length === 0) return extractOne(file, cancel, false, split)

  const results: (ExtractResult | undefined)[] = new Array(parts.length).fill(undefined)
  let next = 0
  let done = 0
  let stop: ExtractResult | null = null
  onProgress?.(0, parts.length)
  const worker = async (): Promise<void> => {
    while (!stop && next < parts.length) {
      const i = next
      next += 1
      let r = await extractOne(parts[i].file, cancel, true, split)
      // 한 묶음이 잠깐 실패하면 한 번만 다시 읽는다 (504·타임아웃처럼 재시도해도 같은 실패는 건너뛴다)
      if (!r.ok && !r.cancelled && !r.disabled && r.retryable !== false) r = await extractOne(parts[i].file, cancel, true, split)
      if (r.cancelled || r.disabled) {
        stop = r
        return
      }
      if (!r.ok) {
        // 일부만 읽은 결과는 보장이 빠진 것처럼 보여 위험하므로 전체를 실패로 알린다
        stop = { ok: false, retryable: r.retryable, error: `${parts[i].label}을 읽지 못했습니다 — ${r.error ?? '다시 시도해 주세요.'}` }
        return
      }
      results[i] = r
      done += 1
      onProgress?.(done, parts.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHUNK_PARALLEL, parts.length) }, () => worker()))
  if (stop) return stop
  if (split) {
    // 묶음마다 읽은 증권을 증권별로 다시 모은다(같은 증권이 여러 묶음에 걸쳐 있어도 한 칸)
    const docs = mergePolicyChunks(results.map((r) => r!.docs ?? (r!.doc ? [r!.doc] : []))).map((d) => ({ ...d, items: d.items as CoverageItem[] }))
    return { ok: true, doc: docs[0], docs }
  }
  const merged = mergeDocs(results.map((r) => r!.doc!))
  return { ok: true, doc: { ...merged, items: merged.items as CoverageItem[] } }
}

/** 파일 하나(또는 긴 PDF의 한 묶음)를 서버에 보내 읽는다. chunk=true 면 서버가 '빈 쪽' 재판독을 건너뛴다. */
async function extractOne(file: File, cancel?: AbortSignal, chunk = false, split = false): Promise<ExtractResult> {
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

  if (cancel?.aborted) return { ok: false, cancelled: true, error: '취소했습니다.' }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 170000)
  const onCancel = (): void => controller.abort()
  cancel?.addEventListener('abort', onCancel)
  try {
    const token = (await bearer()) ?? anon
    const res = await fetch(`${base}/coverage-extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ files: [{ name: file.name, data, mediaType }], ...(chunk ? { chunk: true } : {}), ...(split ? { split: true } : {}) }),
      signal: controller.signal
    })
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok || !payload?.success) {
      // 504는 게이트웨이 시간 초과(빈 본문) — 같은 묶음을 다시 보내도 160초를 또 기다리게 된다
      if (res.status === 504) {
        return { ok: false, retryable: false, error: '판독 서버가 응답하지 않았습니다(시간 초과). 잠시 후 다시 시도해 주세요.' }
      }
      const disabled = payload?.code === 'ANTHROPIC_API_KEY_MISSING' || res.status === 404
      return { ok: false, error: String(payload?.error ?? `담보 추출 실패 (HTTP ${res.status})`), disabled }
    }
    const toDoc = (raw: Record<string, unknown>): ExtractedDoc => ({
      insurer: raw.insurer ? String(raw.insurer).trim().slice(0, 40) : null,
      product: raw.product ? String(raw.product).trim().slice(0, 80) : null,
      monthlyPremium: num(raw.monthlyPremium),
      paidUp: raw.paidUp === true,
      contractDate: typeof raw.contractDate === 'string' && /^\d{4}(-\d{2})?(-\d{2})?$/.test(raw.contractDate.trim()) ? raw.contractDate.trim() : null,
      items: (Array.isArray(raw.items) ? (raw.items as Record<string, unknown>[]) : [])
        .map((it) => ({
          category: cat(it.category),
          label: String(it.label ?? '').trim().slice(0, 60),
          amountText: String(it.amountText ?? '').trim().slice(0, 40),
          amountManwon: num(it.amountManwon),
          premium: num(it.premium)
        }))
        .filter((it) => it.label)
    })
    const doc = toDoc((payload.result ?? {}) as Record<string, unknown>)
    // 증권별 모드 — 서버가 policies 를 주면 그대로, 예전 서버(policies 없음)면 한 증권으로 본다
    const docs = split && Array.isArray(payload.policies) ? (payload.policies as Record<string, unknown>[]).map(toDoc) : split ? [doc] : undefined
    return { ok: true, doc, docs }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    if (aborted && cancel?.aborted) return { ok: false, cancelled: true, error: '취소했습니다.' }
    if (aborted) return { ok: false, retryable: false, error: '추출 시간이 초과되었습니다. 다시 시도해 주세요.' }
    return { ok: false, error: '판독이 중간에 끊겼습니다. 문서가 길면 담보표가 있는 쪽만 따로 저장해서(또는 사진으로) 올려 주세요.' }
  } finally {
    cancel?.removeEventListener('abort', onCancel)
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
  const sumPrem = (list: AnalysisDoc[]): number => list.reduce((s, d) => s + payingPremium(d), 0)
  return {
    rows,
    beforePremium: sumPrem(before),
    afterPremium: sumPrem(after),
    beforeInsurers: uniq(before.map((d) => d.insurer)),
    afterInsurers: uniq(after.map((d) => d.insurer))
  }
}

// ── 회사별 설계안 비교 (이후 파일 = 각각 별도 안, 합치지 않는다) ───────────────
export interface PlanCol {
  id: string
  /** 화면 표시명 — 보험사명(중복이면 번호), 없으면 파일명. */
  label: string
  insurer: string | null
  product: string | null
  premium: number
  /** 납입완료 — premium은 0으로 두고 화면에는 '납입완료'로 보인다 */
  paidUp?: boolean
}
export interface CompareRow {
  category: CoverageCategory
  before: CellItem[]
  /** plans[i] = Comparison.plans[i] 의 해당 카테고리 담보. */
  plans: CellItem[][]
}
export interface Comparison {
  rows: CompareRow[]
  beforePremium: number
  beforeInsurers: string[]
  hasBefore: boolean
  plans: PlanCol[]
  /** 기존 보험 증권 목록 — 회사별로 따로 정리·수정할 때 쓴다 (before 칸의 docId와 짝). */
  beforeDocs?: PlanCol[]
}

export function cellsSum(cells: CellItem[], category?: string): number {
  return categoryAmount(category, cells)
}

/** 이전(기존 보험)은 합산, 이후는 파일마다 별도 안으로 나눠 카테고리별 비교표를 만든다. */
export function buildComparison(docs: AnalysisDoc[]): Comparison {
  const before = docs.filter((d) => d.kind === 'before')
  const after = docs.filter((d) => d.kind === 'after')
  const toCells = (d: AnalysisDoc, category: CoverageCategory): CellItem[] =>
    d.items.filter((it) => it.category === category).map((it) => ({ label: it.label, amountText: it.amountText, amountManwon: it.amountManwon, insurer: d.insurer, contractDate: d.contractDate ?? null, docId: d.id }))

  // 같은 보험사 설계안이 여러 개면 상품명을 붙여 구분한다 (예: 'DB손해보험 · 참좋은운전자상해').
  const shortProduct = (p: string | null): string =>
    (p ?? '')
      .replace(/무배당|\(무\)|프로미라이프|\d{4}$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 14)
  const cols = (list: AnalysisDoc[]): PlanCol[] => {
    const cnt = new Map<string, number>()
    for (const d of list) {
      const k = (d.insurer ?? '').trim()
      if (k) cnt.set(k, (cnt.get(k) ?? 0) + 1)
    }
    const used = new Map<string, number>()
    return list.map((d, i) => {
      const ins = (d.insurer ?? '').trim()
      const sp = shortProduct(d.product)
      const baseName = (ins && (cnt.get(ins) ?? 0) > 1 && sp ? `${ins} · ${sp}` : ins) || d.fileName.replace(/\.[^.]+$/, '') || `안 ${i + 1}`
      const n = (used.get(baseName) ?? 0) + 1
      used.set(baseName, n)
      return { id: d.id, label: n > 1 ? `${baseName} (${n})` : baseName, insurer: d.insurer, product: d.product, premium: payingPremium(d), ...(d.paidUp ? { paidUp: true } : {}) }
    })
  }
  const plans = cols(after)

  const rows: CompareRow[] = []
  for (const category of COVERAGE_CATEGORIES) {
    const b = before.flatMap((d) => toCells(d, category))
    const p = after.map((d) => toCells(d, category))
    if (b.length || p.some((cells) => cells.length)) rows.push({ category, before: b, plans: p })
  }
  return {
    rows,
    beforePremium: before.reduce((s, d) => s + payingPremium(d), 0),
    beforeInsurers: uniq(before.map((d) => d.insurer)),
    hasBefore: before.length > 0,
    plans,
    beforeDocs: cols(before)
  }
}

export interface CompareVerdict {
  summary: string
  cheapest: string
  bestCoverage: string
  recommendation: string
  plans: { label: string; pros: string[]; cons: string[] }[]
  cautions: string[]
}

/** AI 총평 — 추출된 담보·금액만 보낸다(파일·고객 이름은 보내지 않는다). */
export async function comparePlans(docs: AnalysisDoc[]): Promise<{ ok: boolean; verdict?: CompareVerdict; error?: string; disabled?: boolean }> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const cmp = buildComparison(docs)
  if (cmp.plans.length === 0) return { ok: false, error: '비교할 이후(신규) 설계안이 없습니다.' }
  const slim = (d: AnalysisDoc): { category: string; label: string; amountManwon: number | null; amountText: string }[] =>
    d.items.map((it) => ({ category: it.category, label: it.label, amountManwon: it.amountManwon, amountText: it.amountText }))
  const beforeDocs = docs.filter((d) => d.kind === 'before')
  const body = {
    before: beforeDocs.length ? { premium: cmp.beforePremium || null, items: beforeDocs.flatMap(slim) } : null,
    plans: docs
      .filter((d) => d.kind === 'after')
      .map((d, i) => ({ label: cmp.plans[i].label, insurer: d.insurer, product: d.product, premium: d.paidUp ? null : d.monthlyPremium, items: slim(d) }))
  }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 120000)
  try {
    const token = (await bearer()) ?? anon
    const res = await fetch(`${base}/coverage-compare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok || !payload?.success) {
      const disabled = payload?.code === 'ANTHROPIC_API_KEY_MISSING' || res.status === 404
      return { ok: false, error: String(payload?.error ?? `총평 실패 (HTTP ${res.status})`), disabled }
    }
    const r = (payload.result ?? {}) as Record<string, unknown>
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((s) => String(s ?? '').trim()).filter(Boolean) : [])
    return {
      ok: true,
      verdict: {
        summary: String(r.summary ?? ''),
        cheapest: String(r.cheapest ?? ''),
        bestCoverage: String(r.bestCoverage ?? ''),
        recommendation: String(r.recommendation ?? ''),
        plans: (Array.isArray(r.plans) ? (r.plans as Record<string, unknown>[]) : []).map((p) => ({ label: String(p.label ?? ''), pros: list(p.pros), cons: list(p.cons) })),
        cautions: list(r.cautions)
      }
    }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '총평 시간이 초과되었습니다. 다시 시도해 주세요.' : '총평 중 오류가 발생했습니다.' }
  } finally {
    window.clearTimeout(timer)
  }
}

/** 회사별 비교표를 엑셀로 — 열: 카테고리 | 이전 | 안1 | 안2 … (칸마다 합계 + 담보 목록). */
export function exportComparisonXlsx(cmp: Comparison, customerName: string): void {
  const cellText = (cells: CellItem[], category?: string): string => {
    if (cells.length === 0) return ''
    const lines = cells.map((c) => `${c.label} ${cellAmountLabel(c)}`)
    const sum = cellsSum(cells, category)
    // 실손은 한도를 더하지 않으므로 '합계' 줄을 넣지 않는다
    return cells.length > 1 && sum > 0 && category !== '실손의료비' ? [`합계 ${fmtManwon(sum)}`, ...lines].join('\n') : lines.join('\n')
  }
  const aoa: (string | number)[][] = []
  aoa.push([`${customerName || '고객'} 보장분석 (회사별 비교)`])
  aoa.push([])
  aoa.push(['구분', ...(cmp.hasBefore ? ['이전(기존)'] : []), ...cmp.plans.map((p) => p.label)])
  aoa.push(['월 보험료', ...(cmp.hasBefore ? [fmtWon(cmp.beforePremium)] : []), ...cmp.plans.map((p) => (p.premium ? fmtWon(p.premium) : '—'))])
  aoa.push(['상품', ...(cmp.hasBefore ? [cmp.beforeInsurers.join(', ')] : []), ...cmp.plans.map((p) => p.product ?? '')])
  for (const row of cmp.rows) aoa.push([row.category, ...(cmp.hasBefore ? [cellText(row.before, row.category)] : []), ...row.plans.map((c) => cellText(c, row.category))])
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = [{ wch: 12 }, ...(cmp.hasBefore ? [{ wch: 34 }] : []), ...cmp.plans.map(() => ({ wch: 34 }))]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, '회사별 비교')
  const day = new Date().toISOString().slice(0, 10)
  XLSX.writeFile(wb, `보장분석_회사비교_${(customerName || '고객').replace(/[\\/?*[\]:]/g, ' ')}_${day}.xlsx`)
}

// ── 고객에 저장 · 이력 (coverage_ba_analyses) ────────────────────────────────
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SavedBAAnalysis {
  id: string
  customerId?: string
  customerName: string
  docs: AnalysisDoc[]
  /** 저장 당시 받아 둔 AI 총평(없을 수 있음). */
  verdict?: CompareVerdict
  updatedAt: string
}

/** 저장된 총평 복원 — 형식이 어긋난 값은 버린다. */
function parseVerdict(v: any): CompareVerdict | undefined {
  if (!v || typeof v !== 'object') return undefined
  const list = (x: unknown): string[] => (Array.isArray(x) ? x.map((t) => String(t ?? '').trim()).filter(Boolean) : [])
  const out: CompareVerdict = {
    summary: String(v.summary ?? ''),
    cheapest: String(v.cheapest ?? ''),
    bestCoverage: String(v.bestCoverage ?? ''),
    recommendation: String(v.recommendation ?? ''),
    plans: (Array.isArray(v.plans) ? v.plans : []).map((p: any) => ({ label: String(p?.label ?? ''), pros: list(p?.pros), cons: list(p?.cons) })),
    cautions: list(v.cautions)
  }
  return out.summary || out.recommendation || out.plans.length ? out : undefined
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
export async function saveBAAnalysis(args: { id?: string; customerId?: string; customerName: string; docs: AnalysisDoc[]; verdict?: CompareVerdict }): Promise<{ ok: boolean; id?: string; error?: string }> {
  const s = await sbClient()
  if (!s) return { ok: false, error: '로그인(서버 연결) 후 저장할 수 있습니다.' }
  const id = args.id || `ba-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  const updatedAt = new Date().toISOString()
  // File 등 비직렬화 값은 저장하지 않는다 (docs 는 이미 직렬화 가능).
  const data = { docs: args.docs, customerName: args.customerName, customerId: args.customerId ?? null, verdict: args.verdict ?? null, savedAt: updatedAt }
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
      verdict: parseVerdict(r.data?.verdict),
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
