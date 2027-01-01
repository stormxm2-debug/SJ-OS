import { findCoverageIndex, correctionAmount, matchTerms } from './claimMatch'
import { parseRiskChecks, parseStrings, parseTier, tierTotals, type ClaimTier, type RiskCheck } from './claimTiers'
import { claimFileKey, coveragePoliciesToClaimDocs, guessClaimFileKind } from './claimCoverageDocs'
import { precedentsForClaim, savePendingPrecedents } from './claimPrecedentService'
import { applyReview, reviewFacts, reviewTargets, type ReviewOutcome } from './claimDeepReview'
import { precedentForPrompt } from './claimPrecedentMatch'
import {
  getFunctionsBaseUrl,
  getSupabaseAnonKey,
  getSupabaseClient,
  initSupabaseClient
} from '@renderer/services/commercial/supabaseClient'

/**
 * 보험금 청구 보상전문가 (claim-expert edge function) 클라이언트.
 *
 * 서류 수 무제한. 무거운 작업(이미지 압축 + base64 인코딩)은 전부 이 기기에서
 * 수행하고, 서버에는 인코딩 완료된 JSON만 보낸다 — Supabase 엣지 함수의 CPU
 * 2초 한도(오류 546)를 피하기 위한 핵심 설계. 배치(≤4개, base64 ≤6MB)로 나눠
 * 순차 판독(extract)한 뒤 전체를 종합(synthesize)한다. 합계는 모델을 믿지 않고
 * 클라이언트에서 재검산한다. Anthropic 키는 서버 시크릿에만 존재하며 서류는
 * 저장되지 않는다.
 */

// ── 타입 ─────────────────────────────────────────────────────────────────────

export interface ExtractedDoc {
  index: number
  docType: string
  insurer?: string | null
  /** 증권에 기재된 상품명 (약관 웹 리서치의 검색 키). */
  productName?: string | null
  policyNo?: string | null
  coverages: { name: string; amount?: number | string; payRule?: string; clause?: string }[]
  medicalFacts: { date?: string; fact: string; cost?: string | number }[]
  notes?: string
  /** 클라이언트가 붙이는 원본 파일명 (배치 오프셋 매핑). */
  fileName?: string
}

export type BasisSource = 'clause-confirmed' | 'web-confirmed' | 'policy-stated' | 'standard-estimate'

export interface ClaimItem {
  coverage: string
  amount: number
  calc?: string
  basis: string
  basisSource: BasisSource
  /** 확실(sure) · 청구해 볼 만함(arguable). 예전 결과는 없음 → 확실 */
  tier?: ClaimTier
  /** 청구해 볼 만한 이유 (arguable) */
  argument?: string
  /** 더 내면 지급 가능성이 높아지는 서류 */
  strengthen?: string[]
}

export interface ClaimCompany {
  name: string
  items: ClaimItem[]
  subtotal: number
}

/** 병원서류만 있을 때의 청구 가능성 가이드 (증권 없이도 "어떻게 받는지" 안내). */
export interface ClaimGuide {
  possibleClaims: { type: string; how: string; check: string }[]
  howToFind: string[]
  nextStep: string
}

export interface ClaimExpertResult {
  companies: ClaimCompany[]
  grandTotal: number
  /** 검토했지만 이번 건에 지급되지 않는 담보 — 사유와 함께 (전 담보 전수 검토). */
  excluded: { coverage: string; reason: string; hint?: string }[]
  /** 면책·감액·고지의무 점검 — 설계사 참고용 (고객 안내문에는 넣지 않는다) */
  riskChecks?: RiskCheck[]
  /** 이번 계산에 참고로 넘긴 승인 판례·분쟁조정 */
  precedentsUsed?: { title: string; caseNo: string | null; sourceUrl: string | null; issue: string }[]
  /** '판례까지 정밀 대조'를 마쳤는지 */
  reviewed?: boolean
  /** 정밀 대조에서 찾은 판례·분쟁조정 (원문 확인 전 — 승인 대기로 저장됨) */
  reviewCitations?: { title: string; caseNo: string | null; sourceUrl: string | null; issue: string; favorable: boolean }[]
  hiddenClaims: { desc: string; amount?: number | null }[]
  cautions: string[]
  customerMessage: string
  neededDocs: string[]
  /** 판독된 문서 요약 (분류 칩 표시용). */
  docs: ExtractedDoc[]
  /** 병원서류만 모드의 청구 가능성 가이드 (증권 있으면 null). */
  claimGuide?: ClaimGuide | null
  /** 2차 감사 패스 통과 여부 (누락 재검사 완료). */
  audited?: boolean
}

export interface ClaimAppeal {
  appealLetter: string
  keyPoints: string[]
}

export interface ClaimProgress {
  stage: 'prepare' | 'extract' | 'coverage' | 'research' | 'synthesize' | 'audit'
  /** prepare: 파일/전체, extract: 배치/전체, coverage: 묶음/전체(보장분석 나눠 읽기), research: 보험사/전체, synthesize·audit: 0/0. */
  batch: number
  totalBatches: number
  /** 처리 중인 파일명/보험사명들 (진행 표시용). */
  fileNames?: string[]
}

export interface SavedClaimAnalysis {
  id: string
  customerId: string | null
  createdAt: string
  result: ClaimExpertResult
}

// ── 공통 ─────────────────────────────────────────────────────────────────────

/**
 * 판독 한 번의 기다림 — 서버 함수는 시작 후 약 76초에 꺼지고(그 뒤 게이트웨이가 160초에 504), 서버는 60초에 먼저 끊어 답한다.
 * 그래서 90초만 기다린다. (2026-12-30: 4장 묶음 판독이 매번 504 → 재시도로 10분 넘게 '분석중 15%'에 멈춰 있었다)
 */
const EXTRACT_TIMEOUT_MS = 90000
/** 한 번에 보내는 서류 수 — 한 장씩 보내야 답이 짧아 시간 한도 안에 끝난다(동시에 3장씩 읽는다). */
const MAX_BATCH_FILES = 1
/** 배치당 base64 문자 수 한도 (~2.2MB 원본). */
const MAX_BATCH_CHARS = 3_000_000
/** PDF는 압축이 불가능하므로 파일당 8MB 제한 (base64 ~10.7MB, 단독 배치로 전송). */
export const MAX_PDF_BYTES = 8 * 1024 * 1024
/** 이미지는 자동 압축되므로 원본 25MB까지 허용 (캔버스 메모리 보호선). */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024

/** 파일 크기 문제를 사람이 읽을 메시지로. 문제 없으면 null. */
export function fileSizeIssue(f: File): string | null {
  if (f.type === 'application/pdf' && f.size > MAX_PDF_BYTES) {
    return `"${f.name}" PDF가 너무 큽니다 (최대 8MB). 페이지를 나눠 다시 올려주세요.`
  }
  if (f.type !== 'application/pdf' && f.size > MAX_IMAGE_BYTES) {
    return `"${f.name}" 이미지가 너무 큽니다 (최대 25MB).`
  }
  return null
}

async function bearer(): Promise<string | undefined> {
  const anon = getSupabaseAnonKey()
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as {
      auth?: { getSession: () => Promise<{ data?: { session?: { access_token?: string } } }> }
    } | null
    const { data } = (await client?.auth?.getSession()) ?? {}
    return data?.session?.access_token ?? anon
  } catch {
    return anon
  }
}

function endpoint(): { url: string; anon: string } | null {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return null
  return { url: `${base}/claim-expert`, anon }
}

export async function postJson(
  body: unknown,
  timeoutMs: number
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string; disabled?: boolean; timedOut?: boolean }> {
  const ep = endpoint()
  if (!ep) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const token = (await bearer()) ?? ep.anon
    // ?ka=1: 서버가 답을 기다리는 동안 10초마다 공백을 보내 연결을 유지한다(오래 걸리는 판독·감사에서 504 방지).
    // 서버가 이 기능을 모르면 그냥 무시하므로 언제 배포해도 안전하다.
    const res = await fetch(`${ep.url}?ka=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ep.anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok || !data?.success) {
      const disabled = data?.code === 'ANTHROPIC_API_KEY_MISSING'
      // 시간 초과 — 서버가 먼저 끊었거나(EXTRACT_TIMEOUT) 게이트웨이가 504/546 으로 끊은 것
      const timedOut = data?.code === 'EXTRACT_TIMEOUT' || res.status === 504 || res.status === 546
      return { ok: false, error: String(data?.error ?? `분석 요청 실패 (HTTP ${res.status})`), disabled, timedOut }
    }
    return { ok: true, data }
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '분석 시간이 초과되었습니다. 다시 시도해 주세요.' : '서버에 연결할 수 없습니다.', timedOut: aborted }
  } finally {
    window.clearTimeout(timer)
  }
}

/**
 * 종합(synthesize) 스트리밍 호출 — 서버가 NDJSON으로 진행 상태를 흘려보내면
 * onStatus로 전달하고, 마지막 result 이벤트를 postJson과 동일한 형태로 반환한다.
 * 구버전 서버(스트림 미지원)가 일반 JSON을 돌려주면 자동으로 그대로 처리한다.
 */
async function postSynthesizeStream(
  body: unknown,
  timeoutMs: number,
  onStatus: (text: string) => void
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string; disabled?: boolean }> {
  const ep = endpoint()
  if (!ep) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const controller = new AbortController()
  let timer = window.setTimeout(() => controller.abort(), timeoutMs)
  // 스트림이 살아 있는 동안은 청크마다 타이머를 연장한다. 웹 약관 열람(큰 PDF) 중에는
  // 이벤트 간격이 길어질 수 있어 침묵 허용치를 넉넉히 둔다.
  const touch = (): void => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => controller.abort(), 180000)
  }
  const asResult = (
    data: Record<string, unknown> | null,
    status: number
  ): { ok: boolean; data?: Record<string, unknown>; error?: string; disabled?: boolean } => {
    if (!data?.success) {
      const disabled = data?.code === 'ANTHROPIC_API_KEY_MISSING'
      return { ok: false, error: String(data?.error ?? `분석 요청 실패 (HTTP ${status})`), disabled }
    }
    return { ok: true, data }
  }
  try {
    const token = (await bearer()) ?? ep.anon
    const res = await fetch(ep.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ep.anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const ct = res.headers.get('content-type') ?? ''
    if (!res.body || !ct.includes('ndjson')) {
      // 구버전 함수 또는 즉시 오류 — 일반 JSON 경로
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
      return asResult(data, res.status)
    }
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let final: Record<string, unknown> | null = null
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      touch()
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let ev: Record<string, unknown>
        try {
          ev = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        if (ev.type === 'status' && typeof ev.text === 'string') onStatus(ev.text)
        else if (ev.type === 'result') final = ev
      }
    }
    if (buf.trim() && !final) {
      try {
        const ev = JSON.parse(buf) as Record<string, unknown>
        if (ev.type === 'result') final = ev
      } catch {
        /* ignore */
      }
    }
    return asResult(final, res.status)
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return { ok: false, error: aborted ? '분석 시간이 초과되었습니다. 다시 시도해 주세요.' : '서버에 연결할 수 없습니다.' }
  } finally {
    window.clearTimeout(timer)
  }
}

// ── 1) prepare: 압축 + 인코딩 (전부 클라이언트에서) ──────────────────────────

/** 인코딩 완료된 서류 한 건 — 서버에 그대로 전달되는 형태. */
export interface PreparedDoc {
  name: string
  mediaType: string
  /** base64 본문 (data URL prefix 제거됨). */
  data: string
}

/**
 * 사진 한 장의 목표 크기 — 이보다 크면 해상도·화질을 단계적으로 낮춘다.
 * (2026-12-30 로그: 본문 530KB 이하 판독은 5~7초에 성공, 600KB 이상은 전부 멈춤 → base64 로 늘어나도 약 500KB 안쪽이 되게)
 */
const IMG_TARGET_BYTES = 370 * 1024
/** [긴 변 px, JPEG 화질] — 앞에서부터 시도해 목표 크기 안에 처음 드는 것을 쓴다. 1300px 도 영수증 글자는 읽힌다. */
const IMG_STEPS: [number, number][] = [
  [2200, 0.82],
  [1800, 0.75],
  [1500, 0.7],
  [1300, 0.65]
]
/** Anthropic이 받는 이미지 형식. 그 외(HEIC/TIFF/BMP 등)는 반드시 JPEG로 변환해야 한다. */
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
/** 이미지 1장당 base64 한도 (Anthropic 10MB) — 여유를 둔 하드캡. */
const MAX_IMAGE_B64_CHARS = 9_500_000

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

/** 캔버스로 JPEG 재인코딩. 디코딩 실패 시 null. */
async function reencodeToJpeg(file: File, maxDim: number, quality: number): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(file)
    try {
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height))
      const w = Math.max(1, Math.round(bmp.width * scale))
      const h = Math.max(1, Math.round(bmp.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(bmp, 0, 0, w, h)
      return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    } finally {
      bmp.close()
    }
  } catch {
    return null
  }
}

/**
 * 촬영 사진 준비: 지원 형식(JPG/PNG/GIF/WebP)은 크면 축소, 작으면 그대로.
 * 비지원 형식(HEIC/TIFF/BMP 등)은 크기와 무관하게 반드시 JPEG로 변환 —
 * 변환 불가면 파일명을 지목한 오류 반환 (그대로 보내면 AI가 400으로 거부).
 */
async function prepareImage(file: File): Promise<{ ok: true; blob: Blob; mediaType: string } | { ok: false; error: string }> {
  const isSupported = SUPPORTED_IMAGE_TYPES.has(file.type)
  if (isSupported && file.size <= IMG_TARGET_BYTES) return { ok: true, blob: file, mediaType: file.type }
  // 목표 크기 안에 들 때까지 해상도·화질을 낮춘다. 끝까지 크면 가장 작은 것을 쓴다.
  let best: Blob | null = null
  for (const [dim, q] of IMG_STEPS) {
    const jpeg = await reencodeToJpeg(file, dim, q)
    if (!jpeg) break
    if (!best || jpeg.size < best.size) best = jpeg
    if (jpeg.size <= IMG_TARGET_BYTES) break
  }
  if (best) {
    // 지원 형식인데 재인코딩이 오히려 크면 원본 유지. 비지원 형식은 무조건 변환본 사용.
    if (isSupported && best.size >= file.size) return { ok: true, blob: file, mediaType: file.type }
    return { ok: true, blob: best, mediaType: 'image/jpeg' }
  }
  if (isSupported) return { ok: true, blob: file, mediaType: file.type }
  return {
    ok: false,
    error: `"${file.name}" 사진 형식(${file.type || '알 수 없음'})은 지원되지 않습니다. 갤러리에서 JPG로 저장하거나 스크린샷으로 다시 올려주세요.`
  }
}

/** 보관함 원본 약관(storage) 내려받아 classify용 PreparedDoc으로. 실패 시 null (조용히 생략). */
async function downloadTermsOriginal(filePath: string): Promise<PreparedDoc | null> {
  try {
    await initSupabaseClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = getSupabaseClient() as any
    if (!client) return null
    const { data, error } = await client.storage.from('policy-terms').download(filePath)
    if (error || !data) return null
    const blob = data as Blob
    if (blob.size === 0 || blob.size > 8 * 1024 * 1024) return null
    const b64 = await blobToBase64(blob)
    const ext = (filePath.split('.').pop() ?? '').toLowerCase()
    const mediaType = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg'
    return { name: filePath.split('/').pop() ?? '약관', mediaType, data: b64 }
  } catch {
    return null
  }
}

/** 파일 전체를 순차 준비 (압축→인코딩→검증). 진행 콜백 제공. 면책 증권 판독 등 다른 판독 플로우도 재사용. */
export async function prepareFiles(
  files: File[],
  onProgress?: (p: ClaimProgress) => void
): Promise<{ ok: true; docs: PreparedDoc[] } | { ok: false; error: string }> {
  const prepared: PreparedDoc[] = []
  for (let i = 0; i < files.length; i += 1) {
    const f = files[i]
    onProgress?.({ stage: 'prepare', batch: i + 1, totalBatches: files.length, fileNames: [f.name] })
    let doc: PreparedDoc
    if (f.type === 'application/pdf') {
      doc = { name: f.name, mediaType: 'application/pdf', data: await blobToBase64(f) }
    } else {
      const img = await prepareImage(f)
      if (!img.ok) return { ok: false, error: img.error }
      doc = { name: f.name, mediaType: img.mediaType, data: await blobToBase64(img.blob) }
    }
    if (!doc.data) {
      return { ok: false, error: `"${f.name}" 파일이 비어 있습니다 (0바이트). 클라우드에서 원본을 내려받은 뒤 다시 올려주세요.` }
    }
    if (doc.mediaType !== 'application/pdf' && doc.data.length > MAX_IMAGE_B64_CHARS) {
      return { ok: false, error: `"${f.name}" 사진이 압축 후에도 너무 큽니다. 문서 부분만 잘라 다시 촬영해 올려주세요.` }
    }
    prepared.push(doc)
  }
  return { ok: true, docs: prepared }
}

// ── 2) extract: 배치 판독 (JSON — 서버는 조립만) ─────────────────────────────

/** 준비된 서류를 개수·base64 용량 기준으로 배치 분할. 순서 보존. */
export function splitBatches(docs: PreparedDoc[]): PreparedDoc[][] {
  const batches: PreparedDoc[][] = []
  let cur: PreparedDoc[] = []
  let curChars = 0
  for (const d of docs) {
    if (cur.length > 0 && (cur.length >= MAX_BATCH_FILES || curChars + d.data.length > MAX_BATCH_CHARS)) {
      batches.push(cur)
      cur = []
      curChars = 0
    }
    cur.push(d)
    curChars += d.data.length
  }
  if (cur.length > 0) batches.push(cur)
  return batches
}

async function extractBatch(batch: PreparedDoc[], fast = false): Promise<{ ok: boolean; docs?: ExtractedDoc[]; error?: string; disabled?: boolean; truncated?: boolean; timedOut?: boolean }> {
  // routeCoverage: 보장분석표는 옮겨 적지 말고 '보장분석'이라고만 알려 달라는 뜻 — 담보는 전용 판독(readCoverageFile)이 따로 읽는다.
  const res = await postJson({ mode: 'extract', files: batch, routeCoverage: true, ...(fast ? { fast: true } : {}) }, EXTRACT_TIMEOUT_MS)
  if (!res.ok) return { ok: false, error: res.error, disabled: res.disabled, timedOut: res.timedOut }
  const truncated = res.data?.truncated === true
  const raw = res.data?.docs
  if (!Array.isArray(raw)) return { ok: false, error: '서류 판독 결과가 비어 있습니다. 다시 시도해 주세요.' }
  // 모델이 문서 수를 다르게 반환하면 index→파일명 대응을 신뢰할 수 없다 — 그때는 파일명 생략.
  const names = raw.length === batch.length ? batch.map((b) => b.name) : []
  const docs = (raw as Record<string, unknown>[]).map((d, i) => normalizeDoc(d, i, names))
  return { ok: true, docs, truncated }
}

/**
 * 한 묶음 판독 — 실패하거나 답이 잘리면(서류가 많아 담보가 빠짐) 파일 하나씩 다시 읽는다.
 * 끝내 못 읽은 파일은 failed 로 돌려주고, 나머지 서류로 분석을 계속한다(2026-12-23: 한 파일 때문에 전체가 실패하던 문제).
 */
async function extractBatchSafe(batch: PreparedDoc[]): Promise<{ docs: ExtractedDoc[]; failed: string[]; truncated: string[]; disabled?: boolean; error?: string }> {
  let res = await extractBatch(batch)
  // 시간 초과는 같은 방식으로 다시 보내도 또 초과한다 — 한 장이면 빠른 모델로 한 번만 더, 여러 장이면 바로 한 장씩 나눠 읽는다
  if (!res.ok && !res.disabled && res.timedOut && batch.length === 1) {
    res = await extractBatch(batch, true)
  } else if (!res.ok && !res.disabled && !res.timedOut) {
    await new Promise((r) => setTimeout(r, 3000))
    res = await extractBatch(batch)
  }
  if (res.disabled) return { docs: [], failed: batch.map((b) => b.name), truncated: [], disabled: true, error: res.error }
  if (res.ok && !res.truncated) return { docs: res.docs ?? [], failed: [], truncated: [] }
  if (batch.length === 1) {
    if (res.ok) return { docs: res.docs ?? [], failed: [], truncated: [batch[0].name] }
    const error = res.timedOut ? `"${batch[0].name}" 판독이 너무 오래 걸려 건너뛰었습니다. 사진을 잘라 다시 올리거나 다른 서류만으로 분석하세요.` : res.error
    return { docs: [], failed: [batch[0].name], truncated: [], error }
  }
  // 여러 파일 묶음이 실패·잘림 → 하나씩
  const out = { docs: [] as ExtractedDoc[], failed: [] as string[], truncated: [] as string[], error: res.error }
  for (const one of batch) {
    const r = await extractBatchSafe([one])
    out.docs.push(...r.docs)
    out.failed.push(...r.failed)
    out.truncated.push(...r.truncated)
    if (r.disabled) return { ...out, disabled: true, error: r.error }
    if (r.error) out.error = r.error
  }
  return out
}

function normalizeDoc(d: Record<string, unknown>, i: number, names: string[]): ExtractedDoc {
  const idx = typeof d.index === 'number' ? d.index : i + 1
  return {
    index: idx,
    docType: String(d.docType ?? '기타'),
    insurer: d.insurer ? String(d.insurer) : null,
    productName: d.productName ? String(d.productName) : null,
    policyNo: d.policyNo ? String(d.policyNo) : null,
    coverages: Array.isArray(d.coverages)
      ? (d.coverages as Record<string, unknown>[]).map((c) => ({
          name: String(c.name ?? ''),
          amount: typeof c.amount === 'number' ? c.amount : c.amount ? String(c.amount) : undefined,
          payRule: c.payRule ? String(c.payRule) : undefined,
          clause: c.clause ? String(c.clause) : undefined
        }))
      : [],
    medicalFacts: Array.isArray(d.medicalFacts)
      ? (d.medicalFacts as Record<string, unknown>[]).map((m) => ({
          date: m.date ? String(m.date) : undefined,
          fact: String(m.fact ?? ''),
          cost: typeof m.cost === 'number' ? m.cost : m.cost ? String(m.cost) : undefined
        }))
      : [],
    notes: d.notes ? String(d.notes) : undefined,
    fileName: names[idx - 1] ?? names[i]
  }
}

// ── 2-1) 보장분석표·증권(가입 내역) 전용 판독 ────────────────────────────────

/** 보장분석 이름이 붙은 파일 — 병원 서류용 판독을 거치지 않고 바로 전용 판독으로 보낸다 */
const ANALYSIS_NAME_RE = /보장\s*분석|가입\s*내역|가입\s*현황|계약\s*현황|보유\s*계약/
/** 이 쪽수를 넘는 가입 내역 PDF 는 병원 서류용 판독(1분 한도)으로는 끝까지 못 읽는다 */
const LONG_POLICY_PDF_PAGES = 4
/** 담보표 사진은 글자가 작다 — 병원 서류보다 크게 보낸다 */
const COVERAGE_IMG_SKIP_BYTES = 1500 * 1024

async function pdfPageCount(file: File): Promise<number> {
  try {
    const { PDFDocument } = await import('pdf-lib')
    const doc = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true })
    return doc.getPageCount()
  } catch {
    return 0
  }
}

/** 전용 판독에 보낼 파일 — 큰 사진·지원하지 않는 사진 형식만 JPEG 로 바꾼다(글자가 읽히게 크게). */
async function prepareCoverageFile(file: File): Promise<File> {
  if (file.type === 'application/pdf') return file
  if (SUPPORTED_IMAGE_TYPES.has(file.type) && file.size <= COVERAGE_IMG_SKIP_BYTES) return file
  const jpeg = await reencodeToJpeg(file, 2600, 0.85)
  if (!jpeg) return file
  return new File([jpeg], file.name, { type: 'image/jpeg' })
}

/**
 * 가입 내역 파일 하나를 보장분석 전용 판독(coverage-extract, 회사별로 나눠 읽기)으로 읽어
 * 계약마다 '증권' 한 건으로 돌려준다. 실패해도 throw 하지 않는다.
 */
async function readCoverageFile(
  file: File,
  onProgress?: (done: number, total: number) => void
): Promise<{ ok: boolean; docs: ExtractedDoc[]; error?: string; disabled?: boolean }> {
  try {
    const { extractCoverage } = await import('@renderer/services/commercial/beforeAfterCoverageService')
    const src = await prepareCoverageFile(file)
    const r = await extractCoverage(src, undefined, onProgress, { split: true })
    if (!r.ok) return { ok: false, docs: [], error: r.error, disabled: r.disabled }
    const docs = coveragePoliciesToClaimDocs(r.docs ?? (r.doc ? [r.doc] : []), file.name)
    if (docs.length === 0) return { ok: false, docs: [], error: '담보(가입금액) 표를 찾지 못했습니다.' }
    return { ok: true, docs }
  } catch {
    return { ok: false, docs: [], error: '판독 중 오류가 발생했습니다.' }
  }
}

// ── 2) synthesize: 종합 + 재검산 ─────────────────────────────────────────────

function toNumber(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^0-9.-]/g, ''))
    return Number.isFinite(n) ? Math.round(n) : 0
  }
  return 0
}

/** 모델 산수는 믿지 않는다 — 소계·총계를 items에서 다시 계산. */
function reconcile(companies: ClaimCompany[]): { companies: ClaimCompany[]; grandTotal: number } {
  let grand = 0
  const fixed = companies.map((c) => {
    const subtotal = c.items.reduce((s, it) => s + (Number.isFinite(it.amount) ? it.amount : 0), 0)
    grand += subtotal
    return { ...c, subtotal }
  })
  return { companies: fixed, grandTotal: grand }
}

function normalizeResult(raw: Record<string, unknown>, docs: ExtractedDoc[]): ClaimExpertResult {
  const companies: ClaimCompany[] = Array.isArray(raw.companies)
    ? (raw.companies as Record<string, unknown>[]).map((c) => ({
        name: String(c.name ?? '보험사'),
        subtotal: toNumber(c.subtotal),
        items: Array.isArray(c.items)
          ? (c.items as Record<string, unknown>[]).map((it) => ({
              coverage: String(it.coverage ?? ''),
              amount: toNumber(it.amount),
              calc: it.calc ? String(it.calc) : undefined,
              basis: String(it.basis ?? ''),
              basisSource:
                it.basisSource === 'clause-confirmed'
                  ? 'clause-confirmed'
                  : it.basisSource === 'web-confirmed'
                    ? 'web-confirmed'
                    : it.basisSource === 'policy-stated'
                      ? 'policy-stated'
                      : 'standard-estimate',
              tier: parseTier(it.tier),
              ...(it.argument ? { argument: String(it.argument).slice(0, 200) } : {}),
              ...(Array.isArray(it.strengthen) ? { strengthen: parseStrings(it.strengthen) } : {})
            }))
          : []
      }))
    : []
  const { companies: fixed, grandTotal } = reconcile(companies)
  return {
    companies: fixed,
    grandTotal,
    excluded: Array.isArray(raw.excluded)
      ? (raw.excluded as Record<string, unknown>[]).map((e) => ({
          coverage: String(e.coverage ?? ''),
          reason: String(e.reason ?? ''),
          ...(e.hint ? { hint: String(e.hint).slice(0, 160) } : {})
        }))
      : [],
    riskChecks: parseRiskChecks((raw as { riskChecks?: unknown }).riskChecks),
    hiddenClaims: Array.isArray(raw.hiddenClaims)
      ? (raw.hiddenClaims as Record<string, unknown>[]).map((h) => ({
          desc: String(h.desc ?? ''),
          amount: h.amount == null ? null : toNumber(h.amount)
        }))
      : [],
    cautions: Array.isArray(raw.cautions) ? (raw.cautions as unknown[]).map(String) : [],
    customerMessage: String(raw.customerMessage ?? ''),
    neededDocs: Array.isArray(raw.neededDocs) ? (raw.neededDocs as unknown[]).map(String) : [],
    docs,
    claimGuide: normalizeGuide((raw as { claimGuide?: unknown }).claimGuide),
    audited: false
  }
}

const BASIS_SOURCES = new Set<BasisSource>(['clause-confirmed', 'web-confirmed', 'policy-stated', 'standard-estimate'])

/**
 * 2차 감사 결과를 1차 결과에 병합 — 추가 지급(additions), 금액 정정(corrections),
 * 추가 제외/숨은청구/주의. 병합 후 소계·총계는 재검산한다. 감사로 추가된 항목은
 * basis에 표식을 남겨 화면에서 근거를 추적할 수 있게 한다.
 */
function applyAudit(result: ClaimExpertResult, audit: Record<string, unknown>): void {
  const norm = (s: string): string => s.replace(/\s/g, '').toLowerCase()
  const additions = Array.isArray(audit.additions) ? (audit.additions as Record<string, unknown>[]) : []
  for (const a of additions) {
    const companyName = String(a.company ?? '보험사')
    const coverage = String(a.coverage ?? '').trim()
    if (!coverage) continue
    let company = result.companies.find((c) => norm(c.name) === norm(companyName) || norm(c.name).includes(norm(companyName)) || norm(companyName).includes(norm(c.name)))
    if (!company) {
      company = { name: companyName, items: [], subtotal: 0 }
      result.companies.push(company)
    }
    if (company.items.some((it) => norm(it.coverage) === norm(coverage))) continue // 중복 추가 방지
    const src = String(a.basisSource ?? 'standard-estimate') as BasisSource
    company.items.push({
      coverage,
      amount: toNumber(a.amount),
      calc: a.calc ? String(a.calc) : undefined,
      basis: `${String(a.basis ?? '')} (2차 감사에서 추가 발견)`,
      basisSource: BASIS_SOURCES.has(src) ? src : 'standard-estimate',
      tier: parseTier(a.tier),
      ...(a.argument ? { argument: String(a.argument).slice(0, 200) } : {})
    })
    // 감사에서 지급으로 재판정된 담보는 제외 목록에서 걷어낸다 (이름이 같은 것만 — 비슷한 이름까지 지우지 않는다)
    const ex = findCoverageIndex(result.excluded.map((e) => e.coverage), coverage)
    if (ex >= 0) result.excluded.splice(ex, 1)
  }
  const corrections = Array.isArray(audit.corrections) ? (audit.corrections as Record<string, unknown>[]) : []
  for (const c of corrections) {
    const coverage = norm(String(c.coverage ?? ''))
    if (!coverage) continue
    for (const company of result.companies) {
      if (c.company && !(norm(company.name).includes(norm(String(c.company))) || norm(String(c.company)).includes(norm(company.name)))) continue
      // 이름이 정확히 같거나 꾸밈말 없이 하나만 맞을 때만 — "암진단비" 정정이 "유사암진단비"를 덮지 않게
      const idx = findCoverageIndex(company.items.map((it) => it.coverage), String(c.coverage ?? ''))
      const item = idx >= 0 ? company.items[idx] : undefined
      const amount = correctionAmount(c.amount)
      if (item && amount != null) {
        item.amount = amount
        if (c.calc) item.calc = String(c.calc)
        if (c.reason) item.basis = `${item.basis} · 감사 정정: ${String(c.reason)}`
      }
    }
  }
  const newExclusions = Array.isArray(audit.newExclusions) ? (audit.newExclusions as Record<string, unknown>[]) : []
  for (const e of newExclusions) {
    const coverage = String(e.coverage ?? '').trim()
    if (!coverage || result.excluded.some((x) => norm(x.coverage) === norm(coverage))) continue
    result.excluded.push({ coverage, reason: String(e.reason ?? '') })
  }
  const hidden = Array.isArray(audit.additionalHidden) ? (audit.additionalHidden as Record<string, unknown>[]) : []
  for (const h of hidden) {
    const desc = String(h.desc ?? '').trim()
    if (desc) result.hiddenClaims.push({ desc, amount: h.amount == null ? null : toNumber(h.amount) })
  }
  const cautions = Array.isArray(audit.additionalCautions) ? (audit.additionalCautions as unknown[]).map(String) : []
  result.cautions.push(...cautions.filter((c) => c.trim()))
  // 병합 후 재검산 — 모델 산수는 끝까지 믿지 않는다
  const fixed = reconcile(result.companies)
  result.companies = fixed.companies
  result.grandTotal = fixed.grandTotal
}

/**
 * 회사별로 나눠 종합한 결과들을 하나로 합친다 (보험사 3곳 이상일 때).
 * 금액은 reconcile로 다시 검산하고, 고객 안내문은 합쳐진 총액 기준으로 새로 조립한다
 * (부분 안내문은 자기 회사 총액만 알기 때문).
 */
function mergeResults(parts: ClaimExpertResult[]): ClaimExpertResult {
  const dedupe = (xs: string[]): string[] => [...new Set(xs.filter(Boolean))]
  const { companies, grandTotal } = reconcile(parts.flatMap((p) => p.companies))
  const seenHidden = new Set<string>()
  const hiddenClaims = parts
    .flatMap((p) => p.hiddenClaims)
    .filter((h) => (seenHidden.has(h.desc) ? false : (seenHidden.add(h.desc), true)))
  const perCompany = companies.map((c) => `${c.name} ${won(c.subtotal)}`).join(', ')
  const t = tierTotals(companies)
  const customerMessage = [
    t.arguable > 0
      ? `안녕하세요, 보험금 청구 검토 결과를 안내드립니다. 확실히 받으실 수 있는 보험금은 ${won(t.sure)}이고, 추가로 청구해 볼 수 있는 보험금이 최대 ${won(t.arguable)} 있습니다(보험사 심사에 따라 달라질 수 있습니다).`
      : `안녕하세요, 보험금 청구 검토 결과를 안내드립니다. 예상 보험금은 총 ${won(grandTotal)}입니다.`,
    companies.length > 1 ? `회사별로는 ${perCompany} 입니다.` : '',
    hiddenClaims.length > 0 ? '아직 청구되지 않은 것으로 보이는 건도 함께 확인해 드리겠습니다.' : '',
    '청구에 필요한 서류와 절차는 제가 도와드릴게요. 궁금한 점은 편하게 문의 주세요!'
  ]
    .filter(Boolean)
    .join(' ')
  return {
    companies,
    grandTotal,
    excluded: parts.flatMap((p) => p.excluded),
    riskChecks: parts.flatMap((p) => p.riskChecks ?? []),
    hiddenClaims,
    cautions: dedupe(parts.flatMap((p) => p.cautions)),
    customerMessage,
    neededDocs: dedupe(parts.flatMap((p) => p.neededDocs)),
    docs: parts[0]?.docs ?? [],
    // 병원서류만 모드 가이드는 회사 분할과 무관 — 첫 조각의 값을 그대로 잇는다.
    claimGuide: parts.find((x) => x.claimGuide)?.claimGuide ?? null
  }
}

/** 병원서류만 모드의 청구 가능성 가이드 정규화. 형식이 아니면 null. */
function normalizeGuide(raw: unknown): ClaimGuide | null {
  const g = raw as Record<string, unknown> | null | undefined
  if (!g || !Array.isArray(g.possibleClaims)) return null
  return {
    possibleClaims: (g.possibleClaims as Record<string, unknown>[]).map((p) => ({
      type: String(p.type ?? ''),
      how: String(p.how ?? ''),
      check: String(p.check ?? '')
    })),
    howToFind: Array.isArray(g.howToFind) ? (g.howToFind as unknown[]).map(String) : [],
    nextStep: String(g.nextStep ?? '')
  }
}

// ── 공개 API ─────────────────────────────────────────────────────────────────

/**
 * 전체 파이프라인: 준비(압축·인코딩) → 배치 판독(순차) → 종합.
 * onProgress로 단계/진행을 알린다. 실패해도 throw하지 않는다.
 */
export async function analyzeClaimExpert(args: {
  files: File[]
  customerName?: string
  onProgress?: (p: ClaimProgress) => void
  /** 보관함 약관 요약들 — 판독 후 보험사 매칭용 (페이지가 전체 목록을 넘긴다). filePath는 수술분류표 정밀 조회용 원본 위치. */
  policyTerms?: { id: string; insurer: string; summary: unknown; filePath?: string }[]
  /** 수동으로 강제 포함할 보관함 약관 id들. */
  forcedTermIds?: string[]
  /** 가입 내역(보장분석표·증권)으로 표시한 파일들의 키(claimFileKey). 안 주면 파일 이름으로 짐작한다. */
  coverageFileKeys?: string[]
}): Promise<{ ok: boolean; result?: ClaimExpertResult; error?: string; disabled?: boolean; usedTerms?: string[]; webTerms?: unknown[] }> {
  const allFiles = args.files.filter(Boolean)
  if (allFiles.length === 0) return { ok: false, error: '분석할 서류를 먼저 올려주세요.' }
  for (const f of allFiles) {
    const issue = fileSizeIssue(f)
    if (issue) return { ok: false, error: issue }
  }

  // 가입 내역(보장분석표·증권) 구분 — 보장분석 이름이 붙었거나 쪽수가 많은 것은 바로 전용 판독으로,
  // 나머지는 평소대로 읽은 뒤 "보장분석"으로 판명되거나 담보가 안 읽힌 것만 전용 판독으로 다시 읽는다.
  const coverageKeys = new Set(
    args.coverageFileKeys ?? allFiles.filter((f) => guessClaimFileKind(f.name) === 'coverage').map((f) => claimFileKey(f))
  )
  const directCoverage: File[] = []
  const files: File[] = []
  for (const f of allFiles) {
    const tagged = coverageKeys.has(claimFileKey(f))
    const direct =
      tagged && (ANALYSIS_NAME_RE.test(f.name.normalize('NFC')) || (f.type === 'application/pdf' && (await pdfPageCount(f)) > LONG_POLICY_PDF_PAGES))
    if (direct) directCoverage.push(f)
    else files.push(f)
  }

  let preparedRes: Awaited<ReturnType<typeof prepareFiles>>
  try {
    preparedRes = await prepareFiles(files, args.onProgress)
  } catch {
    return { ok: false, error: '서류를 준비하는 중 오류가 발생했습니다. 다시 시도해 주세요.' }
  }
  if (!preparedRes.ok) return { ok: false, error: preparedRes.error }

  const batches = splitBatches(preparedRes.docs)
  // 병렬 판독 (동시 3개) — 순차 대비 서류가 많을수록 크게 빨라진다.
  // 결과는 배치 순서대로 재조립하고, 일시 혼잡(429 등)은 배치별 1회 재시도로 흡수.
  const CONCURRENCY = 3
  const batchResults: (ExtractedDoc[] | null)[] = new Array(batches.length).fill(null)
  let nextIdx = 0
  let done = 0
  let firstError: { error?: string; disabled?: boolean; at: number } | null = null
  const failedFiles: string[] = []
  const truncatedFiles: string[] = []
  let lastError: string | null = null
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = nextIdx
      nextIdx += 1
      if (i >= batches.length || firstError) return
      args.onProgress?.({ stage: 'extract', batch: Math.min(done + 1, batches.length), totalBatches: batches.length, fileNames: batches[i].map((f) => f.name) })
      const res = await extractBatchSafe(batches[i])
      if (res.disabled) {
        if (!firstError) firstError = { error: res.error, disabled: true, at: i }
        return
      }
      failedFiles.push(...res.failed)
      truncatedFiles.push(...res.truncated)
      if (res.failed.length && !lastError) lastError = res.error ?? null
      batchResults[i] = res.docs
      done += 1
      args.onProgress?.({ stage: 'extract', batch: Math.min(done + 1, batches.length), totalBatches: batches.length, fileNames: batches[Math.min(nextIdx, batches.length - 1)]?.map((f) => f.name) })
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, () => worker()))
  if (firstError) {
    const fe = firstError as { error?: string; disabled?: boolean; at: number }
    const at = batches.length > 1 ? ` (배치 ${fe.at + 1}/${batches.length})` : ''
    return { ok: false, error: `${fe.error}${at}`, disabled: fe.disabled }
  }
  let allDocs: ExtractedDoc[] = []
  for (const docs of batchResults) {
    for (const d of docs ?? []) allDocs.push({ ...d, index: allDocs.length + 1 })
  }

  // ── 가입 내역(보장분석표·증권) 전용 판독 ──
  // 평소 판독에서 "보장분석"으로 판명됐거나, 가입 내역이라고 표시했는데 담보가 안 읽힌 파일을 다시 읽는다.
  const coverageNotes: string[] = []
  const reroute = files.filter((f) => {
    const own = allDocs.filter((d) => d.fileName === f.name)
    const saysAnalysis = own.some((d) => /보장분석|가입내역/.test(d.docType))
    const unread = failedFiles.includes(f.name) || truncatedFiles.includes(f.name) || own.every((d) => d.coverages.length === 0)
    return saysAnalysis || (coverageKeys.has(claimFileKey(f)) && unread)
  })
  const coverageFiles = [...directCoverage, ...reroute]
  for (let i = 0; i < coverageFiles.length; i += 1) {
    const f = coverageFiles[i]
    args.onProgress?.({ stage: 'coverage', batch: 0, totalBatches: 0, fileNames: [f.name] })
    const r = await readCoverageFile(f, (done, total) =>
      args.onProgress?.({ stage: 'coverage', batch: done, totalBatches: total, fileNames: [f.name] })
    )
    if (r.disabled) return { ok: false, error: r.error, disabled: true }
    if (r.ok) {
      // 같은 파일을 평소 판독으로 읽은 것(담보 없음)은 버리고 전용 판독 결과로 바꾼다
      allDocs = [...allDocs.filter((d) => d.fileName !== f.name), ...r.docs]
      for (const list of [failedFiles, truncatedFiles]) {
        for (let k = list.length - 1; k >= 0; k -= 1) if (list[k] === f.name) list.splice(k, 1)
      }
    } else {
      coverageNotes.push(`⚠ 보장분석·증권 "${f.name}" 을(를) 읽지 못했습니다 — ${r.error ?? '다시 시도해 주세요.'} 이 파일의 가입 담보는 결과에 빠져 있습니다.`)
    }
  }
  allDocs = allDocs.map((d, i) => ({ ...d, index: i + 1 }))

  if (allDocs.length === 0) {
    const why = coverageNotes[0] ?? (failedFiles.length ? `서류를 읽지 못했습니다 — ${lastError ?? '다시 시도해 주세요.'}` : '')
    return { ok: false, error: why || '서류에서 내용을 읽지 못했습니다. 선명한 사본으로 다시 시도해 주세요.' }
  }
  // 못 읽은·일부만 읽은 서류는 결과 맨 위 주의 문구로 알린다 (조용히 빠지지 않게)
  const extractNotes: string[] = [...coverageNotes]
  if (failedFiles.length) extractNotes.push(`⚠ 읽지 못한 서류 ${failedFiles.length}개: ${failedFiles.slice(0, 5).join(', ')}${failedFiles.length > 5 ? ' 외' : ''} — 이 서류의 담보·진료는 결과에 빠져 있습니다. 선명한 사본으로 따로 다시 분석해 주세요.`)
  if (truncatedFiles.length) extractNotes.push(`⚠ 내용이 많아 일부만 읽힌 서류: ${truncatedFiles.slice(0, 5).join(', ')} — 담보가 빠졌을 수 있으니 서류를 나눠 다시 분석해 주세요.`)

  // 보관함 약관 매칭: 증권의 보험사명 ↔ 보관함 보험사명 (수동 강제 포함 병합)
  const normName = (s: string): string => s.replace(/\s/g, '').toLowerCase()
  // 보험사 + 상품명이 맞는 약관만 (같은 회사 다른 상품 약관을 '약관 확인'으로 쓰지 않는다), 웹 자동 수집 요약은 제외
  const matched = matchTerms(args.policyTerms ?? [], allDocs, args.forcedTermIds ?? [])

  // 증권(가입 담보) 존재 여부 — 없으면 병원서류만 모드(청구 가능성 가이드)
  const hasPolicy = allDocs.some((d) => d.docType === '증권' || d.coverages.length > 0)
  // 전수 검토 체크리스트 — 추출된 모든 담보 (누락 방지의 기준선)
  const coverageChecklist = allDocs
    .flatMap((d) => d.coverages.map((c) => ({ insurer: d.insurer ?? '', coverage: c.name })))
    .filter((c) => c.coverage.trim())
    .slice(0, 200)

  // ── 정밀 리서치: 보관함 약관이 없는 보험사는 웹에서 공식 약관을 찾아 대조 ──
  // (시간이 걸려도 정확하게 — 백그라운드 큐에서 도는 작업이라 기다릴 필요 없음)
  const researchedTerms: unknown[] = []
  const researchedWebTerms: unknown[] = []
  if (hasPolicy) {
    const coveredInsurers = new Set(matched.map((t) => normName(t.insurer)))
    const targets = new Map<string, { insurer: string; productName: string; coverages: string[] }>()
    for (const d of allDocs) {
      const ins = String(d.insurer ?? '').trim()
      if (!ins || d.coverages.length === 0) continue
      const key = normName(ins)
      if ([...coveredInsurers].some((c) => c && (c.includes(key) || key.includes(c)))) continue
      const t = targets.get(key) ?? { insurer: ins, productName: String(d.productName ?? ''), coverages: [] }
      if (!t.productName && d.productName) t.productName = String(d.productName)
      for (const c of d.coverages) if (c.name.trim() && !t.coverages.includes(c.name)) t.coverages.push(c.name)
      targets.set(key, t)
    }
    const list = [...targets.values()].slice(0, 3)
    // 2027-01-01: 회사별로 하나씩 기다리면 한 곳에 4분씩 걸려 "멈춘 것 같다"는 지적 →
    // 회사들을 동시에 확인하고, 한 곳당 최대 3분 20초에서 끊는다(서버는 3분에 먼저 끊는다).
    let done = 0
    const names = list.map((t) => t.insurer)
    args.onProgress?.({ stage: 'research', batch: 0, totalBatches: list.length, fileNames: names })
    const results = await Promise.all(
      list.map(async (t) => {
        const res = await postJson({ mode: 'research', insurer: t.insurer, productName: t.productName, coverages: t.coverages.slice(0, 30) }, 200000)
        done += 1
        args.onProgress?.({ stage: 'research', batch: done, totalBatches: list.length, fileNames: names })
        return res.ok ? ((res.data?.research ?? null) as Record<string, unknown> | null) : null
      })
    )
    for (const r of results) {
      if (r && Array.isArray(r.clauses) && (r.clauses as unknown[]).length > 0) {
        researchedTerms.push(r)
        // webTerms 형태와 호환 — 완료 후 보관함 자동 저장돼 다음 분석부터 재사용
        researchedWebTerms.push(r)
      }
      // 리서치 실패는 치명적이지 않다 — 종합 단계가 증권 기재/표준약관 위계로 폴백
    }
  }

  // 종별 수술비 감지 시 — 약관 "원본"을 다시 열어 수술분류표에서 해당 수술의 종을 직접 확정.
  // 약관 소스: ① 이번 분석에 함께 올린 약관 문서 ② 보관함 매칭분의 원본 PDF(storage).
  const CLASS_RE = /[1-9]\s*종/
  const hasClassCoverage = allDocs.some((d) => d.coverages.some((c) => CLASS_RE.test(c.name) || CLASS_RE.test(String(c.payRule ?? ''))))
  const surgeries = allDocs
    .flatMap((d) => d.medicalFacts.filter((m) => /수술|절제|절개|정복|고정술|성형술/.test(m.fact)).map((m) => m.fact))
    .slice(0, 10)
  let surgeryClasses: unknown[] = []
  if (hasClassCoverage && surgeries.length > 0) {
    let src: PreparedDoc | null = null
    const termsDoc = allDocs.find((d) => d.docType === '약관')
    if (termsDoc?.fileName) src = preparedRes.docs.find((p) => p.name === termsDoc.fileName) ?? null
    if (!src) {
      const withFile = matched.find((t) => t.filePath && !/^https?:/.test(t.filePath) && t.filePath !== 'web')
      if (withFile?.filePath) src = await downloadTermsOriginal(withFile.filePath)
    }
    if (src) {
      args.onProgress?.({ stage: 'synthesize', batch: 0, totalBatches: 0, fileNames: ['수술분류표에서 종 확인 중'] })
      const cls = await postJson({ mode: 'classify', file: src, surgeries }, 390000)
      if (cls.ok && Array.isArray(cls.data?.classifications)) surgeryClasses = cls.data.classifications as unknown[]
    }
  }

  args.onProgress?.({ stage: 'synthesize', batch: 0, totalBatches: 0 })
  const termsForSynth = [...matched.map((t) => t.summary), ...researchedTerms]

  // 서버가 흘려보내는 실시간 상태(웹 검색·작성량)를 진행 패널로 전달.
  let statusCount = 0
  const onStatus = (text: string): void => {
    statusCount += 1
    args.onProgress?.({ stage: 'synthesize', batch: statusCount, totalBatches: 0, fileNames: [text] })
  }

  // 잘림 원천 차단 — 증권상 보험사가 많으면(3곳 이상) 회사별로 나눠 종합한다.
  // 한 번의 거대한 JSON 생성이 max_tokens에 잘려 마지막 회사가 유실되는 것을 막고,
  // 합계·안내문은 클라이언트가 합치며 재검산한다. 보험사 표기가 없는 의료 서류는
  // 어느 회사 계산에도 필요하므로 모든 그룹에 포함한다.
  const insurerOf = (d: ExtractedDoc): string => normName(String(d.insurer ?? ''))
  const policyInsurers = [...new Set(allDocs.filter((d) => d.docType === '증권' && insurerOf(d)).map(insurerOf))]
  const groups: { label: string; docs: ExtractedDoc[] }[] =
    policyInsurers.length >= 3
      ? policyInsurers.map((ins, i) => ({
          label: `회사 ${i + 1}/${policyInsurers.length}`,
          docs: allDocs.filter((d) => !insurerOf(d) || insurerOf(d) === ins)
        }))
      : [{ label: '', docs: allDocs }]

  const parts: ClaimExpertResult[] = []
  let totalDropped = 0
  let anyTruncated = false
  const synthWebTerms: unknown[] = []
  // 대표·관리자가 승인한 판례·분쟁조정 중 이번 청구(진단·담보·의료사실)와 키워드가 맞는 것만 — '청구해 볼 만함'의 근거
  const precedentTexts = allDocs.flatMap((d) => [d.docType, ...d.coverages.map((c) => c.name), ...d.medicalFacts.map((m) => m.fact)])
  const usedPrecedents = hasPolicy ? await precedentsForClaim(precedentTexts).catch(() => []) : []
  for (const g of groups) {
    const prefix = g.label ? `${g.label} — ` : ''
    const groupStatus = (text: string): void => onStatus(`${prefix}${text}`)
    if (g.label) groupStatus('보험금 계산 시작')
    // 체크리스트도 그룹 문서 기준으로 좁힌다 — 다른 회사 담보가 '누락'으로 잡히지 않게.
    const groupChecklist =
      groups.length === 1
        ? coverageChecklist
        : g.docs
            .flatMap((d) => d.coverages.map((c) => ({ insurer: d.insurer ?? '', coverage: c.name })))
            .filter((c) => c.coverage.trim())
            .slice(0, 200)
    const synthBody = {
      mode: 'synthesize',
      stream: true,
      docs: g.docs.map(({ fileName: _fileName, ...rest }) => rest),
      customerName: args.customerName ?? '',
      termsSummaries: termsForSynth,
      surgeryClasses,
      coverageChecklist: groupChecklist,
      hasPolicy,
      precedents: usedPrecedents.map(precedentForPrompt),
      // 리서치 단계가 웹 확인을 이미 수행 — 종합은 웹 없이 빠르고 한도 안전하게.
      // 약관 근거가 하나도 없을 때만(리서치 전멸) 종합 안에서 웹 폴백을 켠다.
      useWeb: termsForSynth.length === 0 && hasPolicy
    }
    let synth = await postSynthesizeStream(synthBody, 390000, groupStatus)
    if (!synth.ok && !synth.disabled) {
      // 종합만 자동 1회 재시도 — 판독(배치) 결과는 재사용하므로 처음부터 다시 할 필요 없음.
      synth = await postSynthesizeStream(synthBody, 390000, groupStatus)
    }
    if (!synth.ok) {
      return { ok: false, error: g.label ? `${synth.error} (${g.label})` : synth.error, disabled: synth.disabled }
    }
    const raw = (synth.data?.result ?? null) as Record<string, unknown> | null
    if (!raw) return { ok: false, error: '종합 결과가 비어 있습니다. 다시 시도해 주세요.' }
    parts.push(normalizeResult(raw, allDocs))
    totalDropped += Number((synth.data as { droppedDocs?: unknown })?.droppedDocs ?? 0)
    anyTruncated = anyTruncated || Boolean((synth.data as { truncated?: unknown })?.truncated)
    if (Array.isArray((raw as { webTerms?: unknown }).webTerms)) {
      synthWebTerms.push(...(raw as { webTerms: unknown[] }).webTerms)
    }
  }
  const result = parts.length === 1 ? parts[0] : mergeResults(parts)
  if (usedPrecedents.length) result.precedentsUsed = usedPrecedents.map((p) => ({ title: p.title, caseNo: p.caseNo, sourceUrl: p.sourceUrl, issue: p.issue }))

  // ── 2차 감사 패스: 빠뜨린 보험금·계산 오류 재검사 (증권이 있을 때만) ────────
  if (hasPolicy && result.companies.length > 0) {
    args.onProgress?.({ stage: 'audit', batch: 0, totalBatches: 0 })
    const auditRes = await postJson(
      {
        mode: 'audit',
        docs: allDocs.map(({ fileName: _f, ...rest }) => rest),
        result: { companies: result.companies, grandTotal: result.grandTotal, excluded: result.excluded, hiddenClaims: result.hiddenClaims },
        coverageChecklist,
        termsSummaries: termsForSynth
      },
      390000
    )
    if (auditRes.ok && auditRes.data?.audit) {
      applyAudit(result, auditRes.data.audit as Record<string, unknown>)
      result.audited = true
    } else {
      result.cautions = ['⚠ 2차 감사(누락 재검사)에 실패해 1차 분석만 표시됩니다. 재분석을 권장합니다.', ...result.cautions]
    }
  }

  // ── 기계적 누락 검산: 체크리스트의 모든 담보가 지급/제외 어느 쪽에든 있는지 ──
  if (coverageChecklist.length > 0) {
    const seen = [
      ...result.companies.flatMap((c) => c.items.map((it) => normName(it.coverage))),
      ...result.excluded.map((e) => normName(e.coverage))
    ].filter(Boolean) // 빈 이름이 있으면 모든 담보가 '본 것'으로 처리돼 누락 검산이 꺼졌다
    const missing = coverageChecklist.filter((c) => {
      const k = normName(c.coverage)
      return k && !seen.some((s) => s.includes(k) || k.includes(s))
    })
    if (missing.length > 0) {
      const names = missing.slice(0, 8).map((m) => m.coverage).join(', ')
      result.cautions = [
        `⚠ 검토 누락 가능 담보 ${missing.length}건: ${names}${missing.length > 8 ? ' 외' : ''} — 해당 담보는 재분석으로 확인해 주세요.`,
        ...result.cautions
      ]
    }
  }
  // 서버가 용량 한도로 뒤쪽 문서를 계산에서 제외했다면 반드시 겉으로 알린다.
  const dropped = totalDropped
  if (dropped > 0) {
    result.cautions = [
      `⚠️ 서류가 너무 많아 마지막 ${dropped}건은 이번 금액 계산에 포함되지 못했습니다. 남은 서류는 나눠서 한 번 더 분석해 주세요.`,
      ...result.cautions
    ]
  }
  // AI 응답이 길이 한도에 걸려 복구된 경우 — 마지막 일부 항목이 빠졌을 수 있음을 알린다.
  if (anyTruncated) {
    result.cautions = ['⚠️ 결과가 매우 길어 마지막 일부 항목이 생략됐을 수 있습니다. 서류를 나눠 다시 분석하면 전체를 확인할 수 있습니다.', ...result.cautions]
  }
  // 웹에서 확인한 약관 조항(리서치 단계 + 종합 폴백) — 보관함에 자동 저장돼 다음 분석부터 재사용
  if (extractNotes.length) result.cautions = [...extractNotes, ...result.cautions]
  return { ok: true, result, usedTerms: matched.map((t) => t.id), webTerms: [...researchedWebTerms, ...synthWebTerms] }
}

/**
 * 부지급/삭감 통보 → 약관 조항 근거 재검토 요청서 생성.
 * 거절 사유가 특정 서류 내용을 다투는 경우(예: "수술 정의에 해당하지 않음") 관련 원본
 * 서류를 files로 재첨부하면 AI가 원본을 직접 재판독해 인용을 강화한다 (선택).
 */
export async function generateAppeal(args: {
  result: ClaimExpertResult
  rejection: string
  files?: File[]
}): Promise<{ ok: boolean; appeal?: ClaimAppeal; error?: string }> {
  if (!args.rejection.trim()) return { ok: false, error: '보상팀의 거절/삭감 사유를 입력해 주세요.' }
  const analysis = { companies: args.result.companies, grandTotal: args.result.grandTotal, docs: args.result.docs.map(({ fileName: _f, ...rest }) => rest) }
  // 재첨부 원본 준비 (압축·인코딩 — 분석 업로드와 동일 파이프라인, 최대 4개)
  let attach: PreparedDoc[] = []
  const files = (args.files ?? []).slice(0, 4)
  if (files.length > 0) {
    for (const f of files) {
      const issue = fileSizeIssue(f)
      if (issue) return { ok: false, error: issue }
    }
    const prep = await prepareFiles(files)
    if (!prep.ok) return { ok: false, error: prep.error }
    attach = prep.docs
  }
  const timeout = attach.length > 0 ? 390000 : 240000
  const body = { mode: 'appeal', analysis, rejection: args.rejection, files: attach }
  let res = await postJson(body, timeout)
  if (!res.ok && !res.disabled) res = await postJson(body, timeout) // 자동 1회 재시도
  if (!res.ok) return { ok: false, error: res.error }
  const raw = (res.data?.appeal ?? null) as { appealLetter?: unknown; keyPoints?: unknown } | null
  if (!raw?.appealLetter) return { ok: false, error: '요청서 생성에 실패했습니다. 다시 시도해 주세요.' }
  return {
    ok: true,
    appeal: {
      appealLetter: String(raw.appealLetter),
      keyPoints: Array.isArray(raw.keyPoints) ? raw.keyPoints.map(String) : []
    }
  }
}

// ── 저장/조회 (claim_analyses) ───────────────────────────────────────────────

type Db = {
  auth: { getUser: () => Promise<{ data?: { user?: { id?: string } } }> }
  from: (t: string) => {
    insert: (v: Record<string, unknown>) => { select: (c: string) => { single: () => Promise<{ data: unknown; error: { message: string } | null }> } }
    select: (c: string) => {
      eq: (k: string, v: string) => { order: (k: string, o: { ascending: boolean }) => { limit: (n: number) => Promise<{ data: unknown; error: { message: string } | null }> } }
    }
  }
}

/** 고객이 선택된 분석 결과를 고객 기록(claim_analyses)에 저장. */
export async function saveClaimAnalysis(
  customerId: string,
  result: ClaimExpertResult
): Promise<{ ok: boolean; error?: string; id?: string }> {
  try {
    await initSupabaseClient()
    const db = getSupabaseClient() as Db | null
    if (!db) return { ok: false, error: '서버 연결 후 저장할 수 있습니다.' }
    const { data: u } = await db.auth.getUser()
    const uid = u?.user?.id
    if (!uid) return { ok: false, error: '로그인 후 저장할 수 있습니다.' }
    const stored = { ...result, docs: result.docs.map(({ fileName: _f, ...rest }) => rest) }
    const { data: row, error } = await db
      .from('claim_analyses')
      .insert({ customer_id: customerId, staff_id: uid, result: stored })
      .select('id')
      .single()
    if (error) return { ok: false, error: error.message }
    return { ok: true, id: (row as { id?: string } | null)?.id }
  } catch {
    return { ok: false, error: '저장 중 오류가 발생했습니다.' }
  }
}

/** 특정 고객의 지난 분석 목록 (최신순 10건). */
export async function listClaimAnalyses(customerId: string): Promise<{ ok: boolean; items: SavedClaimAnalysis[]; error?: string }> {
  try {
    await initSupabaseClient()
    const db = getSupabaseClient() as Db | null
    if (!db) return { ok: false, items: [] }
    const { data, error } = await db.from('claim_analyses').select('id, customer_id, created_at, result').eq('customer_id', customerId).order('created_at', { ascending: false }).limit(10)
    if (error) return { ok: false, items: [], error: error.message }
    const rows = (data as { id: string; customer_id: string | null; created_at: string; result: unknown }[]) ?? []
    return {
      ok: true,
      items: rows.map((r) => ({
        id: r.id,
        customerId: r.customer_id,
        createdAt: r.created_at,
        result: r.result as ClaimExpertResult
      }))
    }
  } catch {
    return { ok: false, items: [] }
  }
}

/** 원화 표기: 1,234,567원 (만원 단위 병기). */
export function won(n: number): string {
  return `${n.toLocaleString('ko-KR')}원`
}


/**
 * '판례까지 정밀 대조' — 청구해 볼 만함·어려움 담보만 판례·분쟁조정과 다시 대조한다.
 * 결과는 새 객체로 돌려주고(원본은 그대로), 새로 찾은 사례는 '승인 대기'로 저장한다.
 */
export async function deepReviewClaim(
  result: ClaimExpertResult
): Promise<{ ok: boolean; result?: ClaimExpertResult; outcome?: ReviewOutcome; saved?: number; error?: string; disabled?: boolean }> {
  const next = JSON.parse(JSON.stringify(result)) as ClaimExpertResult
  const items = reviewTargets(next)
  if (items.length === 0) return { ok: false, error: '다시 대조할 담보(청구해 볼 만함·어려움)가 없습니다.' }
  const facts = reviewFacts(next)
  const texts = [...items.map((x) => String(x.coverage ?? '')), ...facts.map((f) => f.fact)]
  const approved = await precedentsForClaim(texts, 8).catch(() => [])
  const res = await postJson({ mode: 'precedent-review', items, facts, precedents: approved.map(precedentForPrompt) }, 150000)
  if (!res.ok) return { ok: false, error: res.timedOut ? '판례 대조가 시간 안에 끝나지 않았습니다. 잠시 후 다시 시도해 주세요.' : res.error, disabled: res.disabled }
  const review = (res.data?.review ?? null) as Record<string, unknown> | null
  if (!review) return { ok: false, error: '판례 대조 결과가 비어 있습니다.' }
  const outcome = applyReview(next, review)
  next.reviewed = true
  // 이미 승인 목록에 있는 사건번호는 다시 저장하지 않는다
  const known = new Set(approved.map((p) => (p.caseNo ?? '').replace(/\s/g, '')).filter(Boolean))
  const fresh = outcome.citations.filter((c) => !c.caseNo || !known.has(c.caseNo.replace(/\s/g, '')))
  const saved = await savePendingPrecedents(fresh).catch(() => 0)
  next.reviewCitations = outcome.citations.map((c) => ({ title: c.title, caseNo: c.caseNo, sourceUrl: c.sourceUrl, issue: c.issue, favorable: c.favorable }))
  return { ok: true, result: next, outcome, saved }
}
