import {
  getFunctionsBaseUrl,
  getSupabaseAnonKey,
  getSupabaseClient,
  initSupabaseClient
} from '@renderer/services/commercial/supabaseClient'
import type { ClaimExpertResult } from './claimExpertService'
import { normalizeInsurerName } from '@shared/insurance/insurerName'
import {
  CLAIM_FAX_CONFIRM_REQUIRED_MESSAGE,
  CLAIM_FAX_UNKNOWN_ERROR,
  effectiveClaimFaxStatus,
  type ClaimFaxStatus
} from '@shared/insurance/claimFaxStatus'
import { DEFAULT_INSURER_FAX, NO_FIXED_FAX_NOTES } from './claimFaxDefaults'
import {
  MAX_TOTAL_B64,
  checkFaxCapacity,
  estimateBase64Length,
  formatB64Mb
} from '@shared/insurance/faxLimit'

/**
 * 보험서류 자동청구(팩스 접수) 클라이언트.
 *
 * FC가 올린 서류를 최대 3개 보험사에 동시에 팩스로 청구 접수한다. 무거운 인코딩은
 * 전부 이 기기에서 하고 서버(send-claim-fax)에는 base64를 넘겨 그대로 솔라피에
 * 패스스루한다(청구비서 '546' CPU 한도 사건 교훈). 목적지 팩스번호는 서버가
 * insurer_fax 에서 조회하므로 클라이언트는 보내지 않는다.
 *
 * 지능형 라우팅: 청구비서 AI 분석 결과(companies·docs)를 이용해 "수술확인서→한화생명,
 * 진단서→DB손해"처럼 회사별로 보낼 서류를 자동 추천한다(FC가 최종 확인·수정).
 *
 * 설정 전(테이블 미적용/솔라피 키 미등록)에는 조용히 실패하지 않고 명시적으로
 * '설정 전' 상태를 돌려준다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface InsurerFax {
  id: string
  insurer: string
  fax: string
  label?: string
  memo?: string
  updatedAt: string
  /** 공식 홈페이지·공식 청구서에서 확인한 코드 기본값(DB 미등록 보충)인지 */
  isDefault?: boolean
  /** 기본값의 출처 URL·문서명 */
  source?: string
}

export interface FaxTargetStatus {
  id: string
  insurer: string
  fax: string
  filePaths: string[]
  /** 발송 대기·발송 중·발송 요청 완료·발송 실패·결과불명(unknown) — 문구는 CLAIM_FAX_STATUS_LABEL */
  status: ClaimFaxStatus
  error?: string
  sentAt?: string
  pageCount?: number
  /** 결과불명일 때 총무가 수신 여부를 확인하고 체크한 시각(ISO). 있으면 재발송을 허용한다 */
  receiptConfirmedAt?: string
  /** 이 대상을 마지막으로 점유한 발송 요청의 idempotency 키 */
  requestId?: string
}

/** 내 팩스 접수 이력 1건(제출 + 회사별 상태). */
export interface FaxSubmissionSummary {
  id: string
  customerName?: string
  createdAt: string
  analysisId?: string
  note?: string
  documents: { path: string; name: string; docType?: string }[]
  targets: FaxTargetStatus[]
}

/** 발송 전 용량 사전 측정 결과(파일별 base64 길이). */
export interface FaxFileMeasurement {
  index: number
  name: string
  b64: number
  error?: string
}

/** 회사별 서류 라우팅 추천 1건. */
export interface RoutingSuggestion {
  insurer: string
  /** files 배열 기준 인덱스 — 이 회사에 보낼 서류들. */
  fileIndexes: number[]
  /** 이 회사가 필요로 하는 서류 종류(설명용). */
  neededDocTypes: string[]
}

export interface RoutingPlan {
  /** files[i] 의 추정 서류종류(AI 분류 우선, 없으면 파일명 추정). */
  fileDocTypes: string[]
  /** 팩스로 보낼 수 있는 서류 인덱스(증권·약관 제외). */
  faxableIndexes: number[]
  perCompany: RoutingSuggestion[]
}

// ── Supabase helpers ─────────────────────────────────────────────────────────

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

async function uid(client: any): Promise<string | null> {
  try {
    const { data } = await client.auth.getSession()
    return data?.session?.user?.id ?? null
  } catch {
    return null
  }
}

/** 테이블 미적용(42P01) 등 '설정 전' 신호인지. */
function isMissingSetup(err: any): boolean {
  const code = String(err?.code ?? '')
  const msg = String(err?.message ?? '')
  return code === '42P01' || /relation .* does not exist|could not find the table/i.test(msg)
}

// ── 보험사 청구 팩스번호 (관리자) ─────────────────────────────────────────────

function mapFax(r: Record<string, any>): InsurerFax {
  return {
    id: String(r.id),
    insurer: String(r.insurer ?? ''),
    fax: String(r.fax ?? ''),
    label: (r.label as string | null) ?? undefined,
    memo: (r.memo as string | null) ?? undefined,
    updatedAt: String(r.updated_at ?? '')
  }
}

/** 코드 기본값(공식 홈페이지·청구서 확인 번호)을 InsurerFax 목록으로 만든다. */
export function defaultInsurerFaxList(): InsurerFax[] {
  return DEFAULT_INSURER_FAX.map((d) => ({
    id: `default:${d.insurer}`,
    insurer: d.insurer,
    fax: d.fax,
    label: d.label,
    memo: d.memo,
    source: d.source,
    isDefault: true,
    updatedAt: d.verifiedAt
  }))
}

/**
 * DB 등록분(관리자가 저장한 insurer_fax)이 기본값보다 우선한다.
 * 같은 보험사(정규화 키)가 DB에 있으면 기본값은 빼고, DB에 없는 곳만 기본값으로 보충한다.
 */
export function mergeInsurerFaxWithDefaults(dbList: InsurerFax[]): InsurerFax[] {
  const dbKeys = new Set(dbList.map((f) => normalizeInsurerName(f.insurer)).filter(Boolean))
  const defaults = defaultInsurerFaxList().filter((d) => !dbKeys.has(normalizeInsurerName(d.insurer)))
  return [...dbList, ...defaults].sort((a, b) => a.insurer.localeCompare(b.insurer, 'ko'))
}

/** 고정 청구 FAX 가 없어 미등록 안내 대신 보여 줄 문구(보험사 정규화 키로 일치). */
export function noFixedFaxNote(insurer: string | null | undefined): string | undefined {
  const key = normalizeInsurerName(insurer ?? '')
  if (!key) return undefined
  return NO_FIXED_FAX_NOTES.find((n) => normalizeInsurerName(n.insurer) === key)?.note
}

export async function listInsurerFax(): Promise<{ items: InsurerFax[]; configured: boolean }> {
  const client = await getClient()
  const defaults = defaultInsurerFaxList()
  if (!client) return { items: defaults, configured: false }
  const { data, error } = await client.from('insurer_fax').select('*').order('insurer', { ascending: true })
  if (error) {
    if (isMissingSetup(error)) return { items: defaults, configured: false }
    return { items: defaults, configured: true }
  }
  const rows = ((data ?? []) as Record<string, any>[]).map(mapFax)
  return { items: mergeInsurerFaxWithDefaults(rows), configured: true }
}

export async function upsertInsurerFax(input: {
  id?: string
  insurer: string
  fax: string
  label?: string
  memo?: string
}): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const userId = await uid(client)
  const row = {
    insurer: input.insurer.trim(),
    fax: input.fax.replace(/[^\d-]/g, '').trim(),
    label: input.label?.trim() || null,
    memo: input.memo?.trim() || null,
    updated_by: userId
  }
  if (!row.insurer || !row.fax) return { ok: false, error: '보험사와 팩스번호를 입력해주세요.' }
  const q = input.id
    ? client.from('insurer_fax').update(row).eq('id', input.id)
    : client.from('insurer_fax').upsert(row, { onConflict: 'insurer' })
  const { error } = await q
  if (error) return { ok: false, error: error.message ?? '저장에 실패했습니다.' }
  return { ok: true }
}

export async function deleteInsurerFax(id: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const { error } = await client.from('insurer_fax').delete().eq('id', id)
  if (error) return { ok: false, error: error.message ?? '삭제에 실패했습니다.' }
  return { ok: true }
}

/** 보험사명 정규화 키 → 등록 팩스 맵(공백·법인표기·해상/화재/생명·NH/KB/DB 별칭 통일). */
export function buildInsurerFaxMap(list: InsurerFax[]): Map<string, InsurerFax> {
  const m = new Map<string, InsurerFax>()
  for (const f of list) {
    const key = normalizeInsurerName(f.insurer)
    if (key && !m.has(key)) m.set(key, f)
  }
  return m
}

/** 정규화 키로 등록 팩스 찾기 — "삼성화재해상보험(주)"로 "삼성화재" 등록을 찾는다. */
export function findInsurerFax(map: Map<string, InsurerFax>, insurer: string): InsurerFax | undefined {
  const key = normalizeInsurerName(insurer)
  if (!key) return undefined
  return map.get(key)
}

// ── 지능형 라우팅 (순수 함수) ─────────────────────────────────────────────────

/** 보험사에 팩스로 보내지 않는 서류(우리 보관용/참고용). */
const NEVER_FAX = ['증권', '약관', '보장분석', '가입내역']

/** 담보 키워드 → 필요한 서류 종류. 위에서부터 매칭(첫 매칭만). */
const COVERAGE_DOC_RULES: { re: RegExp; docs: string[] }[] = [
  { re: /수술/, docs: ['수술확인서', '진단서'] },
  { re: /사망/, docs: ['사망진단서'] },
  { re: /장해|후유/, docs: ['장해진단서', '진단서'] },
  // 실손(의료비)을 입원보다 먼저 본다 — "질병입원의료비"가 입원일당으로 잡혀 영수증이 빠지던 문제
  { re: /실손|의료비|실비/, docs: ['진료비영수증', '진료비세부내역서', '진단서'] },
  { re: /입원|일당/, docs: ['입퇴원확인서', '진단서'] },
  { re: /통원|외래|약제|처방/, docs: ['진료비영수증', '진료비세부내역서', '진단서'] },
  { re: /암|뇌|심장|심근|졸중|출혈|진단/, docs: ['진단서'] },
  { re: /골절|화상|깁스|상해/, docs: ['진단서'] }
]

/** 파일명 기반 서류종류 추정(AI 분류가 없을 때 폴백). */
function guessDocTypeFromName(name: string): string {
  const n = name.toLowerCase()
  // 보장분석표·가입내역은 보험사에 보내지 않는다 — '내역'이 진료비세부내역서로 잡히기 전에 먼저 본다
  if (/보장\s*분석|가입\s*내역/.test(name)) return '보장분석'
  if (/수술/.test(name)) return '수술확인서'
  if (/진단/.test(name)) return '진단서'
  if (/입원|퇴원/.test(name)) return '입퇴원확인서'
  if (/영수증|receipt/.test(n)) return '진료비영수증'
  if (/세부|내역/.test(name)) return '진료비세부내역서'
  if (/처방/.test(name)) return '처방전'
  if (/증권|policy/.test(n)) return '증권'
  if (/약관/.test(name)) return '약관'
  return '기타'
}

function neededDocsForCompany(coverages: string[]): string[] {
  const out = new Set<string>()
  for (const cov of coverages) {
    for (const rule of COVERAGE_DOC_RULES) {
      if (rule.re.test(cov)) {
        rule.docs.forEach((d) => out.add(d))
        break
      }
    }
  }
  if (out.size === 0) out.add('진단서')
  return [...out]
}

function docMatches(fileDocType: string, needed: string[]): boolean {
  return needed.some((n) => fileDocType.includes(n) || n.includes(fileDocType))
}

/**
 * AI 분석 결과 + 업로드 파일 → 회사별 서류 라우팅 추천.
 * fileNames 는 files 배열과 같은 순서의 원본 파일명.
 */
export function suggestRouting(result: ClaimExpertResult, fileNames: string[]): RoutingPlan {
  const byName = new Map<string, string>()
  for (const d of result.docs ?? []) {
    if (d.fileName) byName.set(d.fileName, d.docType || '기타')
  }
  const fileDocTypes = fileNames.map((nm) => byName.get(nm) ?? guessDocTypeFromName(nm))
  const faxableIndexes = fileDocTypes
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => !NEVER_FAX.some((x) => t.includes(x)))
    .map(({ i }) => i)

  const perCompany: RoutingSuggestion[] = (result.companies ?? []).map((c) => {
    const covs = c.items.map((it) => `${it.coverage} ${it.calc ?? ''}`)
    const needed = neededDocsForCompany(covs)
    let idx = faxableIndexes.filter((i) => docMatches(fileDocTypes[i], needed))
    // 매칭되는 서류가 없으면 팩스 가능한 서류 전부(누락 방지) — FC가 걷어내면 됨.
    if (idx.length === 0) idx = [...faxableIndexes]
    return { insurer: c.name, fileIndexes: idx, neededDocTypes: needed }
  })

  return { fileDocTypes, faxableIndexes, perCompany }
}

// ── 파일 준비 (압축 + base64) ─────────────────────────────────────────────────

const IMG_MAX_DIM = 2200
const IMG_QUALITY = 0.82
const COMPRESS_SKIP_BYTES = 500 * 1024
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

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

async function reencodeToJpeg(file: File): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(file)
    try {
      const scale = Math.min(1, IMG_MAX_DIM / Math.max(bmp.width, bmp.height))
      const w = Math.max(1, Math.round(bmp.width * scale))
      const h = Math.max(1, Math.round(bmp.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(bmp, 0, 0, w, h)
      return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', IMG_QUALITY))
    } finally {
      bmp.close()
    }
  } catch {
    return null
  }
}

interface PreparedFile {
  blob: Blob
  name: string
  mediaType: string
  ext: string
  data: string
}

async function prepareOne(file: File): Promise<PreparedFile | { error: string }> {
  if (file.type === 'application/pdf') {
    const data = await blobToBase64(file)
    if (!data) return { error: `"${file.name}" 파일이 비어 있습니다.` }
    return { blob: file, name: file.name, mediaType: 'application/pdf', ext: 'pdf', data }
  }
  const isSupported = SUPPORTED_IMAGE_TYPES.has(file.type)
  let blob: Blob = file
  let mediaType = file.type
  if (!(isSupported && file.size <= COMPRESS_SKIP_BYTES)) {
    const jpeg = await reencodeToJpeg(file)
    if (jpeg && !(isSupported && jpeg.size >= file.size)) {
      blob = jpeg
      mediaType = 'image/jpeg'
    } else if (!isSupported) {
      return { error: `"${file.name}" 형식(${file.type || '알 수 없음'})은 지원되지 않습니다. JPG로 저장해 다시 올려주세요.` }
    }
  }
  const data = await blobToBase64(blob)
  if (!data) return { error: `"${file.name}" 파일이 비어 있습니다.` }
  const ext = mediaType === 'image/png' ? 'png' : mediaType === 'image/gif' ? 'gif' : mediaType === 'image/webp' ? 'webp' : 'jpg'
  return { blob, name: file.name, mediaType, ext, data }
}

/**
 * 패널의 발송 전 용량 검사용 — 발송 때와 같은 방식(압축 포함)으로 준비해 실제 base64 길이를 잰다.
 * 패널 표시용이라 결과 데이터는 버린다(발송 시 createAndSendFax 가 다시 준비).
 */
export async function measureFaxFiles(files: File[]): Promise<FaxFileMeasurement[]> {
  const out: FaxFileMeasurement[] = []
  for (let i = 0; i < files.length; i += 1) {
    const f = files[i]
    try {
      const p = await prepareOne(f)
      if ('error' in p) out.push({ index: i, name: f.name, b64: 0, error: p.error })
      else out.push({ index: i, name: f.name, b64: p.data.length })
    } catch {
      out.push({ index: i, name: f.name, b64: 0, error: `"${f.name}" 파일을 읽을 수 없습니다.` })
    }
  }
  return out
}

/**
 * 압축 전에 확실한 파일(PDF, 500KB 이하 지원 이미지)의 base64 길이.
 * 큰 이미지는 발송 시 재압축되므로 null(측정 전 준비 단계에서 다시 확인).
 */
export function estimateUncompressedFaxB64(file: { type?: string; size?: number }): number | null {
  const size = Number(file?.size ?? 0)
  if (!Number.isFinite(size) || size <= 0) return 0
  const type = String(file?.type ?? '')
  if (type === 'application/pdf') return estimateBase64Length(size)
  if (SUPPORTED_IMAGE_TYPES.has(type) && size <= COMPRESS_SKIP_BYTES) return estimateBase64Length(size)
  return null
}

function faxOverLimitMessage(totalB64: number, largest: { name: string; b64: number }[]): string {
  const big = largest
    .slice(0, 3)
    .map((x) => `${x.name}(${formatB64Mb(x.b64)})`)
    .join(', ')
  return `발송 서류 용량이 큽니다 (${formatB64Mb(totalB64)} / 최대 ${formatB64Mb(MAX_TOTAL_B64)}). 큰 서류: ${big}. 서류를 빼고 다시 시도해주세요.`
}

// ── 제출 + 발송 ───────────────────────────────────────────────────────────────

export interface SendFaxInput {
  files: File[]
  /** 발송 대상: 회사명 + files 인덱스(그 회사에 보낼 서류). */
  targets: { insurer: string; fileIndexes: number[] }[]
  customerId?: string | null
  customerName?: string | null
  analysisId?: string | null
  consent: boolean
  note?: string
  /** files[i] 서류종류(감사 기록용) — suggestRouting 의 fileDocTypes. */
  fileDocTypes?: string[]
  /** idempotency 키 — 같은 발송 시도의 재호출이면 같은 값을 넘긴다(없으면 새로 만든다). */
  requestId?: string
  /**
   * 발송 전 팩스번호 재확인 — 화면에 보여 준 받는 번호의 끝 4자리(직원이 입력).
   * 목적지 번호 자체는 여전히 서버가 정하고, 서버가 정한 번호의 끝 4자리와 일치할 때만 발송한다.
   */
  confirmFaxLast4?: string
}

export interface SendFaxResult {
  ok: boolean
  code?: 'NOT_CONFIGURED' | 'NO_FAX_NUMBER' | 'FAX_CONFIRM_REQUIRED' | 'RESULT_UNKNOWN'
  error?: string
  submissionId?: string
  /** 이번 발송 요청의 idempotency 키(서버가 그대로 돌려준다) */
  requestId?: string
  results?: { insurer: string; ok: boolean; status?: ClaimFaxStatus; code?: string; error?: string }[]
  /** 발송은 됐지만 감사 원본 보관 등 부가 작업이 실패했을 때의 경고. */
  warnings?: string[]
  /** 클라이언트 사전 용량 검사에서 초과로 막힌 경우. */
  overLimit?: boolean
  /**
   * 결과불명 — 발송 요청이 서버에 닿았는지 / 팩스가 나갔는지 확인하지 못했다(네트워크·시간초과·모호한 응답).
   * 이 상태에서는 총무 수신 여부 확인 완료 전까지 재발송·PDF 대체 발송을 막는다.
   */
  uncertain?: boolean
}

/**
 * 서류 준비 → claim-fax 버킷 업로드(감사용) → 제출/대상 insert → send-claim-fax 호출.
 * 설정 전이면 code:'NOT_CONFIGURED' 로 조용히 안내.
 */
export async function createAndSendFax(input: SendFaxInput): Promise<SendFaxResult> {
  if (!input.consent) return { ok: false, error: '고객 청구 위임 확인에 체크해주세요.' }
  const maxFiles = input.files.length
  const targets = input.targets
    .map((t) => ({
      insurer: t.insurer,
      fileIndexes: [...new Set(t.fileIndexes)].filter((i) => Number.isInteger(i) && i >= 0 && i < maxFiles)
    }))
    .filter((t) => t.insurer && t.fileIndexes.length > 0)
    .slice(0, 3)
  if (targets.length === 0) return { ok: false, error: '보낼 보험사와 서류를 1개 이상 선택해주세요.' }

  const usedIndexes = [...new Set(targets.flatMap((t) => t.fileIndexes))].sort((a, b) => a - b)

  // 0) 발송 전 용량 사전 검사(확실히 계산되는 파일만 — 큰 이미지는 준비 후 다시 검사)
  const earlyItems = usedIndexes
    .map((i) => ({ index: i, name: input.files[i].name, b64: estimateUncompressedFaxB64(input.files[i]) }))
    .filter((x): x is { index: number; name: string; b64: number } => x.b64 !== null)
  const earlyCap = checkFaxCapacity(earlyItems)
  if (earlyCap.overLimit) {
    return { ok: false, overLimit: true, error: faxOverLimitMessage(earlyCap.totalB64, earlyCap.largest) }
  }

  // 0.5) 발송 전 팩스번호 재확인 — 화면에서 입력한 받는 번호 끝 4자리(서버가 정한 번호와 대조한다)
  const confirmLast4 = String(input.confirmFaxLast4 ?? '').replace(/\D/g, '').slice(-4)
  if (confirmLast4.length !== 4) {
    return { ok: false, code: 'FAX_CONFIRM_REQUIRED', error: CLAIM_FAX_CONFIRM_REQUIRED_MESSAGE }
  }
  // idempotency 키 — 한 번의 발송 시도에 하나. 없으면 새로 만든다.
  const requestId = String(input.requestId ?? '').trim() || crypto.randomUUID()

  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const userId = await uid(client)
  if (!userId) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }

  // 1) 파일 준비(압축·인코딩)
  const prepared: PreparedFile[] = []
  for (const f of input.files) {
    const p = await prepareOne(f)
    if ('error' in p) return { ok: false, error: p.error }
    prepared.push(p)
  }

  // 1.5) 실제 base64 합계로 용량 재검사 — 발송 대상에 실제로 쓰는 파일만 계산
  const preparedCap = checkFaxCapacity(
    usedIndexes.map((i) => ({ index: i, name: prepared[i].name, b64: prepared[i].data.length }))
  )
  if (preparedCap.overLimit) {
    return { ok: false, overLimit: true, error: faxOverLimitMessage(preparedCap.totalB64, preparedCap.largest) }
  }

  // 2) 감사용 버킷 업로드 + documents 경로 구성 (best-effort — 버킷 미적용 시 진행)
  const groupId = crypto.randomUUID()
  const paths: string[] = []
  const documents: { path: string; name: string; docType: string }[] = []
  const uploadWarnings: string[] = []
  for (let i = 0; i < prepared.length; i += 1) {
    const p = prepared[i]
    const path = `${userId}/${groupId}/${crypto.randomUUID()}.${p.ext}`
    paths.push(path)
    documents.push({ path, name: p.name, docType: input.fileDocTypes?.[i] ?? '기타' })
    try {
      const up = await client.storage.from('claim-fax').upload(path, p.blob, { contentType: p.mediaType, upsert: false })
      const upErr = (up as { error?: { message?: string } | null } | null)?.error
      if (upErr) uploadWarnings.push(`${p.name}: ${upErr.message ?? '업로드 실패'}`)
    } catch (e) {
      uploadWarnings.push(`${p.name}: ${e instanceof Error ? e.message : '업로드 오류'}`)
    }
  }
  const withWarnings = (res: SendFaxResult): SendFaxResult =>
    uploadWarnings.length > 0
      ? { ...res, warnings: [...(res.warnings ?? []), ...uploadWarnings.map((w) => `접수 원본 보관 실패 — ${w}`)] }
      : res

  // 3) 제출 insert
  const { data: subRow, error: subErr } = await client
    .from('claim_fax_submissions')
    .insert({
      staff_id: userId,
      customer_id: input.customerId ?? null,
      customer_name: input.customerName ?? null,
      analysis_id: input.analysisId ?? null,
      documents,
      consent: input.consent,
      note: input.note ?? null
    })
    .select('id')
    .single()
  if (subErr || !subRow) {
    if (isMissingSetup(subErr)) return { ok: false, code: 'NOT_CONFIGURED', error: '자동청구 설정 전입니다 (테이블 미적용).' }
    return { ok: false, error: subErr?.message ?? '청구 접수 저장에 실패했습니다.' }
  }
  const submissionId = String((subRow as { id: string }).id)

  // 4) 대상 insert (queued) — request_id 는 idempotency 키. 아직 컬럼이 없는 DB 면 그것 없이 넣는다.
  const targetRows = targets.map((t) => ({
    submission_id: submissionId,
    insurer: t.insurer,
    fax: '', // 서버가 insurer_fax 에서 채운다
    file_paths: t.fileIndexes.map((i) => paths[i]).filter(Boolean),
    status: 'queued' as const,
    request_id: requestId
  }))
  let tgtErr = (await client.from('claim_fax_targets').insert(targetRows)).error
  if (tgtErr && /request_id|column .* does not exist|could not find the '.*' column/i.test(`${tgtErr.message ?? ''} ${tgtErr.code ?? ''}`)) {
    // 20261226_claim_fax_safety_guards.sql 미적용 — request_id 컬럼 없이 넣는다(서버는 본문 requestId 로 점유).
    const legacyRows = targetRows.map(({ request_id: _req, ...rest }) => rest)
    tgtErr = (await client.from('claim_fax_targets').insert(legacyRows)).error
  }
  if (tgtErr) return withWarnings({ ok: false, submissionId, requestId, error: tgtErr.message ?? '발송 대상 저장에 실패했습니다.' })

  // 5) 엣지 함수 호출 — 발송 대상에 실제로 쓰는 파일만 base64 로 넘긴다(용량 절약)
  const filesPayload = usedIndexes.map((i) => ({
    path: paths[i],
    name: prepared[i].name,
    mediaType: prepared[i].mediaType,
    data: prepared[i].data
  }))
  const targetsPayload = targets.map((t) => ({
    insurer: t.insurer,
    filePaths: t.fileIndexes.map((i) => paths[i]).filter(Boolean)
  }))
  const res = await invokeSendClaimFax(client, submissionId, filesPayload, targetsPayload, {
    requestId,
    confirmFaxLast4: confirmLast4
  })
  return withWarnings(res)
}

/** 발송 요청 제한시간 — 응답이 없으면 중단하고 '결과불명'으로 처리한다(무한 대기 금지). */
const SEND_CLAIM_FAX_TIMEOUT_MS = 120_000

/**
 * send-claim-fax 엣지 함수 호출(최초 발송·재시도 공용).
 *  - requestId: idempotency 키(같은 발송 시도의 재호출이면 같은 값 → 서버가 두 번 보내지 않는다).
 *  - confirmFaxLast4: 발송 전 재확인한 받는 번호 끝 4자리.
 *  - 응답을 받지 못하거나(네트워크·시간초과) 서버가 결과불명을 돌려주면 uncertain=true 로 표시한다.
 */
async function invokeSendClaimFax(
  client: any,
  submissionId: string,
  filesPayload: { path: string; name: string; mediaType: string; data: string }[],
  targetsPayload: { insurer: string; filePaths: string[] }[],
  opts?: { requestId?: string; confirmFaxLast4?: string }
): Promise<SendFaxResult> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, submissionId, error: '서버 연결 후 사용할 수 있습니다.' }
  let token = anon
  try {
    const { data } = await client.auth.getSession()
    token = data?.session?.access_token ?? anon
  } catch {
    /* keep anon */
  }
  const requestId = opts?.requestId
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), SEND_CLAIM_FAX_TIMEOUT_MS) : null
  try {
    const res = await fetch(`${base}/send-claim-fax`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        submissionId,
        files: filesPayload,
        targets: targetsPayload,
        ...(requestId ? { requestId } : {}),
        ...(opts?.confirmFaxLast4 ? { confirmFaxLast4: opts.confirmFaxLast4 } : {})
      }),
      ...(controller ? { signal: controller.signal } : {})
    })
    const data = (await res.json().catch(() => null)) as
      | {
          success?: boolean
          code?: string
          error?: string
          requestId?: string
          results?: { insurer: string; ok: boolean; status?: ClaimFaxStatus; code?: string; error?: string }[]
        }
      | null
    if (res.status === 503 && data?.code === 'CLAIM_FAX_NOT_CONFIGURED') {
      return { ok: false, code: 'NOT_CONFIGURED', submissionId, requestId, error: data.error ?? '자동청구(팩스) 설정 전입니다.' }
    }
    const results = data?.results
    const uncertain =
      data?.code === 'RESULT_UNKNOWN' ||
      (Array.isArray(results) && results.some((r) => r.status === 'unknown' || r.code === 'RESULT_UNKNOWN'))
    if (!res.ok || !data?.success) {
      const detail = (results ?? [])
        .filter((r) => !r.ok)
        .map((r) => `${r.insurer}: ${r.error ?? '실패'}`)
        .join(' / ')
      let error = String(data?.error ?? (detail || `팩스 발송 실패 (HTTP ${res.status})`))
      if (data?.code === 'FAX_CONFIRM_REQUIRED' || data?.code === 'FAX_CONFIRM_MISMATCH') {
        return { ok: false, code: 'FAX_CONFIRM_REQUIRED', submissionId, requestId, error, results }
      }
      if (uncertain && !error.includes('결과불명')) error = `${CLAIM_FAX_UNKNOWN_ERROR} (${error})`
      return {
        ok: false,
        submissionId,
        requestId: data?.requestId ?? requestId,
        error,
        results,
        ...(uncertain ? { uncertain: true, code: 'RESULT_UNKNOWN' as const } : {})
      }
    }
    return { ok: true, submissionId, requestId: data.requestId ?? requestId, results, ...(uncertain ? { uncertain: true } : {}) }
  } catch {
    // 네트워크 오류·시간초과 — 서버에 닿았는지 알 수 없다. '실패'로 단정하지 않고 결과불명으로 표시한다.
    return { ok: false, submissionId, requestId, uncertain: true, code: 'RESULT_UNKNOWN', error: CLAIM_FAX_UNKNOWN_ERROR }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function fetchFaxTargets(client: any, submissionId: string): Promise<FaxTargetStatus[]> {
  const { data, error } = await client.from('claim_fax_targets').select('*').eq('submission_id', submissionId)
  if (error) return []
  return ((data ?? []) as Record<string, any>[]).map((r) => ({
    id: String(r.id),
    insurer: String(r.insurer ?? ''),
    fax: String(r.fax ?? ''),
    filePaths: (r.file_paths as string[] | null) ?? [],
    // 마이그레이션 전에는 결과불명이 failed + '[결과불명]' 표식이므로 effective 로 읽는다.
    status: effectiveClaimFaxStatus(r.status, r.error as string | null),
    error: (r.error as string | null) ?? undefined,
    sentAt: (r.sent_at as string | null) ?? undefined,
    pageCount: typeof r.page_count === 'number' ? r.page_count : undefined,
    receiptConfirmedAt: (r.receipt_confirmed_at as string | null) ?? undefined,
    requestId: (r.request_id as string | null) ?? undefined
  }))
}

/** 발송 상태 조회(상태 칩 갱신·이력·재시도용). */
export async function getFaxTargets(submissionId: string): Promise<FaxTargetStatus[]> {
  const client = await getClient()
  if (!client) return []
  return fetchFaxTargets(client, submissionId)
}

/** 내(로그인 직원) 최근 팩스 접수 이력 — 제출 + 회사별 상태(targets). */
export async function listMyFaxSubmissions(
  limit = 5
): Promise<{ items: FaxSubmissionSummary[]; configured: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { items: [], configured: false }
  const userId = await uid(client)
  if (!userId) return { items: [], configured: true }
  const { data, error } = await client
    .from('claim_fax_submissions')
    .select('id, customer_name, created_at, analysis_id, note, documents')
    .eq('staff_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) {
    if (isMissingSetup(error)) return { items: [], configured: false }
    return { items: [], configured: true, error: error.message ?? '접수 이력을 불러오지 못했습니다.' }
  }
  const rows = (data ?? []) as Record<string, any>[]
  const items: FaxSubmissionSummary[] = []
  for (const r of rows) {
    const docs = Array.isArray(r.documents) ? (r.documents as Record<string, unknown>[]) : []
    items.push({
      id: String(r.id),
      customerName: (r.customer_name as string | null) ?? undefined,
      createdAt: String(r.created_at ?? ''),
      analysisId: (r.analysis_id as string | null) ?? undefined,
      note: (r.note as string | null) ?? undefined,
      documents: docs.map((d) => ({
        path: String(d.path ?? ''),
        name: String(d.name ?? ''),
        docType: typeof d.docType === 'string' ? d.docType : undefined
      })),
      targets: await fetchFaxTargets(client, String(r.id))
    })
  }
  return { items, configured: true }
}

function mediaTypeFromPath(path: string, fallback?: string): string {
  const clean = String(fallback ?? '').split(';')[0].trim()
  if (clean) return clean
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'png') return 'image/png'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  return 'image/jpeg'
}

/**
 * 실패 건 재시도 — 같은 submissionId 로 send-claim-fax 를 다시 호출한다.
 * 원본은 claim-fax 버킷(감사 보관본)에서 내려받아 base64 로 넘긴다.
 * 서버가 sent 대상은 건너뛰므로 이미 접수된 회사는 이중 발송되지 않는다.
 *
 * 결과불명(unknown) 대상은 총무 수신 여부 확인 완료(receiptConfirmedAt) 전에는 재시도하지 않는다.
 * 재시도는 새 발송 시도이므로 새 requestId 를 쓰고, 발송 전 재확인한 팩스번호 끝 4자리를 함께 보낸다.
 */
export async function retryFaxSubmission(
  submissionId: string,
  opts?: { requestId?: string; confirmFaxLast4?: string }
): Promise<SendFaxResult> {
  const client = await getClient()
  if (!client) return { ok: false, submissionId, error: '서버 연결 후 사용할 수 있습니다.' }
  const { data: subRow, error: subErr } = await client
    .from('claim_fax_submissions')
    .select('id, consent, documents')
    .eq('id', submissionId)
    .maybeSingle()
  if (subErr || !subRow) return { ok: false, submissionId, error: '청구 건을 찾을 수 없습니다.' }
  if ((subRow as { consent?: boolean }).consent !== true) {
    return { ok: false, submissionId, error: '고객 청구 위임 동의가 확인되지 않은 청구 건입니다.' }
  }
  const targetsAll = await fetchFaxTargets(client, submissionId)
  if (targetsAll.length === 0) return { ok: false, submissionId, error: '재시도할 접수 대상이 없습니다.' }
  const pending = targetsAll.filter((t) => t.status !== 'sent')
  if (pending.length === 0) {
    return { ok: true, submissionId, results: targetsAll.map((t) => ({ insurer: t.insurer, ok: true, status: 'sent' as const })) }
  }
  // 결과불명 잠김 — 총무 수신 여부 확인 완료 전에는 다시 보내지 않는다.
  const locked = pending.filter((t) => t.status === 'unknown' && !t.receiptConfirmedAt)
  if (locked.length > 0) {
    return {
      ok: false,
      submissionId,
      uncertain: true,
      code: 'RESULT_UNKNOWN',
      error: `결과불명 — ${locked.map((t) => t.insurer).join(', ')} 은(는) 총무 수신 여부 확인 완료 전에는 다시 보낼 수 없습니다.`
    }
  }
  const docs = Array.isArray((subRow as { documents?: unknown }).documents)
    ? ((subRow as { documents: { path?: string; name?: string }[] }).documents)
    : []
  const nameByPath = new Map(docs.filter((d) => d?.path).map((d) => [String(d.path), String(d.name ?? '')]))
  const neededPaths = [...new Set(pending.flatMap((t) => t.filePaths))].filter(Boolean)
  const filesPayload: { path: string; name: string; mediaType: string; data: string }[] = []
  for (const path of neededPaths) {
    try {
      const dl = await client.storage.from('claim-fax').download(path)
      const blob = dl?.data as Blob | null
      if (dl?.error || !blob) {
        return {
          ok: false,
          submissionId,
          error: `접수 원본 서류를 불러오지 못했습니다 (${nameByPath.get(path) || path}).`
        }
      }
      const data = await blobToBase64(blob)
      filesPayload.push({
        path,
        name: nameByPath.get(path) || path.split('/').pop() || 'claim',
        mediaType: mediaTypeFromPath(path, blob.type),
        data
      })
    } catch {
      return {
        ok: false,
        submissionId,
        error: `접수 원본 서류를 불러오지 못했습니다 (${nameByPath.get(path) || path}).`
      }
    }
  }
  const cap = checkFaxCapacity(
    filesPayload.map((f, i) => ({ index: i, name: f.name, b64: f.data.length }))
  )
  if (cap.overLimit) {
    return { ok: false, overLimit: true, submissionId, error: faxOverLimitMessage(cap.totalB64, cap.largest) }
  }
  const targetsPayload = pending.map((t) => ({ insurer: t.insurer, filePaths: t.filePaths }))
  return await invokeSendClaimFax(client, submissionId, filesPayload, targetsPayload, {
    requestId: String(opts?.requestId ?? '').trim() || crypto.randomUUID(),
    confirmFaxLast4: opts?.confirmFaxLast4
  })
}

/**
 * 총무 수신 여부 확인 완료 체크 — 결과불명(unknown) 대상의 재발송 잠금을 푼다.
 * 서버 RPC confirm_claim_fax_receipt(p_target_id) 를 호출한다(제출 소유자·대표/관리자·총무만 허용).
 * 마이그레이션(20261226_claim_fax_safety_guards.sql) 전에는 RPC 가 없어 실패 안내를 돌려준다.
 */
export async function markFaxReceiptConfirmed(targetId: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await client.rpc('confirm_claim_fax_receipt', { p_target_id: targetId })
    if (error) {
      const code = String(error.code ?? '')
      const msg = String(error.message ?? '')
      if (code === 'PGRST202' || code === '42883' || /Could not find the function|does not exist/i.test(msg)) {
        return { ok: false, error: '수신 확인 저장 기능이 아직 준비되지 않았습니다(20261226_claim_fax_safety_guards.sql 미적용).' }
      }
      return { ok: false, error: msg || '수신 확인을 저장하지 못했습니다.' }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: '수신 확인 저장 중 오류가 발생했습니다.' }
  }
}

// ── FC별 팩스 사용료(정산) ─────────────────────────────────────────────────────

export interface FaxUsageRow {
  staffId: string
  staffName: string
  sends: number
  pages: number
}

/** 월별 FC 팩스 사용량. month = 'YYYY-MM'. 대표·관리자·총무는 전 직원, 그 외는 본인 것만 받는다. */
export async function listFaxUsage(month: string): Promise<{ rows: FaxUsageRow[]; configured: boolean }> {
  const client = await getClient()
  if (!client) return { rows: [], configured: false }
  const { data, error } = await (client as any).rpc('claim_fax_usage', { p_month: `${month}-01` })
  if (error) return { rows: [], configured: !(isMissingSetup(error) || String(error.code ?? '') === 'PGRST202') }
  return {
    configured: true,
    rows: ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      staffId: String(r.staff_id ?? ''),
      staffName: String(r.staff_name ?? ''),
      sends: Number(r.sends ?? 0),
      pages: Number(r.pages ?? 0)
    }))
  }
}
