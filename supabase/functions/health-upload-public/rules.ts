// SJ INVEST — 고객용 '심평원 PDF 10초 업로드 링크' 공용 규칙 (Deno 엣지 · node 테스트 겸용)
//
// Deno 전역은 쓰지 않는다(Web Crypto 만 사용) — node --test 에서 그대로 불러 검증한다.
//  - 링크 토큰: 24바이트(48 hex) 랜덤 → sha256(`${id}:${token}`) 해시만 DB에 저장
//  - 링크 유효: 24시간 · 1회용(완료 시 잠금)
//  - 올릴 파일: PDF·JPG·PNG·GIF·WEBP · 1회 최대 6개 · 개당 10MB

export const UPLOAD_BUCKET = 'customer-files'
export const HIRA_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_PUBLIC_FILES = 6
export const MAX_SIGN_TOTAL = 30
export const MAX_PUBLIC_FILE_MB = 10
export const MAX_PUBLIC_FILE_BYTES = MAX_PUBLIC_FILE_MB * 1024 * 1024
export const TOKEN_BYTES = 24

export const HIRA_UPLOAD_KINDS = ['medical-history', 'medicine'] as const
export type HiraUploadKind = (typeof HIRA_UPLOAD_KINDS)[number]

/** contentType → 저장 확장자. 허용 목록만. */
const EXT_BY_CONTENT_TYPE: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp'
}
const EXT_BY_NAME: Record<string, string> = {
  pdf: 'pdf',
  jpg: 'jpg',
  jpeg: 'jpg',
  png: 'png',
  gif: 'gif',
  webp: 'webp'
}
const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp'
}

/** 직원이 넘긴 링크 origin — http(s) + 호스트만 허용(경로·따옴표 등 주입 차단). */
export function sanitizeOrigin(o: string): string {
  const s = (o ?? '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[A-Za-z0-9.\-:]+$/.test(s) ? s : ''
}

export function normalizeKind(v: unknown): HiraUploadKind {
  const s = String(v ?? '').trim()
  return (HIRA_UPLOAD_KINDS as readonly string[]).includes(s) ? (s as HiraUploadKind) : 'medical-history'
}

/** 'application/pdf; charset=utf-8' → 'application/pdf' */
export function normalizeContentType(v: unknown): string {
  return String(v ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
}

export function normalizeName(v: unknown, fallback = '진료정보'): string {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return (s || fallback).slice(0, 80)
}

/** 파일 이름의 확장자(소문자) — 없으면 '' */
export function nameExt(name: string): string {
  const m = String(name ?? '').match(/\.([A-Za-z0-9]{1,5})$/)
  return (m?.[1] ?? '').toLowerCase()
}

/** 허용된 contentType 이면 확장자, 아니면 ''(비었거나 octet-stream 이면 파일 이름 확장자로 보조 판정). */
export function extForContentType(contentType: string, name = ''): string {
  const ct = normalizeContentType(contentType)
  if (ct && EXT_BY_CONTENT_TYPE[ct]) return EXT_BY_CONTENT_TYPE[ct]
  if (!ct || ct === 'application/octet-stream') {
    const byName = EXT_BY_NAME[nameExt(name)]
    if (byName) return byName
  }
  return ''
}

export function contentTypeForExt(ext: string): string {
  return CONTENT_TYPE_BY_EXT[ext] ?? 'application/octet-stream'
}

export interface PublicFileInput {
  name: string
  size?: number
  contentType: string
  ext: string
  kind: 'pdf' | 'image'
}

export type PublicFilesResult = { ok: true; files: PublicFileInput[] } | { ok: false; error: string }

/** 공개 업로드 파일 목록 검증 — 이름·형식·개수·용량. */
export function validatePublicFiles(raw: unknown, opts: { requireSize?: boolean } = {}): PublicFilesResult {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: '올릴 파일을 골라 주세요.' }
  if (raw.length > MAX_PUBLIC_FILES) return { ok: false, error: `한 번에 ${MAX_PUBLIC_FILES}개까지 올릴 수 있어요.` }
  const files: PublicFileInput[] = []
  for (const item of raw) {
    const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const name = normalizeName(r.name, '진료정보')
    const ctRaw = normalizeContentType(r.contentType ?? r.type)
    const ext = extForContentType(ctRaw, name)
    if (!ext) return { ok: false, error: 'PDF 또는 JPG·PNG 사진만 올릴 수 있어요.' }
    const size = typeof r.size === 'number' && Number.isFinite(r.size) ? r.size : undefined
    if (size !== undefined && size > MAX_PUBLIC_FILE_BYTES) {
      return { ok: false, error: `파일은 한 개당 ${MAX_PUBLIC_FILE_MB}MB 이하여야 해요.` }
    }
    if (opts.requireSize && (size === undefined || size <= 0)) {
      return { ok: false, error: '빈 파일은 올릴 수 없어요.' }
    }
    files.push({
      name,
      size,
      contentType: ctRaw && EXT_BY_CONTENT_TYPE[ctRaw] ? ctRaw : contentTypeForExt(ext),
      ext,
      kind: ext === 'pdf' ? 'pdf' : 'image'
    })
  }
  return { ok: true, files }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(v: unknown): boolean {
  return typeof v === 'string' && UUID_RE.test(v)
}

/** 완료(complete)가 참조하는 저장 경로가 이 링크 발급 직원 폴더의 랜덤 파일인지 검증. */
export function isValidUploadPath(path: unknown, staffId: string): boolean {
  if (typeof path !== 'string' || !isUuid(staffId)) return false
  const re = new RegExp(`^${staffId.toLowerCase()}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(pdf|jpg|png|gif|webp)$`, 'i')
  return re.test(path)
}

/** 이 링크로 발급한 저장 경로 목록(request_meta.signedPaths). */
export function signedPathsOf(meta: Record<string, unknown> | null | undefined): string[] {
  return Array.isArray(meta?.signedPaths) ? meta.signedPaths.filter((p): p is string => typeof p === 'string') : []
}

export function kindOfPath(path: string): 'pdf' | 'image' {
  return /\.pdf$/i.test(path) ? 'pdf' : 'image'
}

/** 링크 상태·만료·사용 여부 판정. */
export function canClaimLink(
  status: string | null | undefined,
  linkUsedAt: string | null | undefined,
  expiresAt: string | null | undefined,
  nowMs: number
): { ok: true } | { ok: false; code: 'LINK_USED' | 'LINK_INVALID'; error: string } {
  if (status === 'completed' || linkUsedAt) {
    return { ok: false, code: 'LINK_USED', error: '이미 자료가 제출된 링크입니다.' }
  }
  if (status === 'expired' || !expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= nowMs) {
    return { ok: false, code: 'LINK_INVALID', error: '링크가 유효하지 않거나 만료되었습니다. 담당 설계사에게 새 링크를 요청해 주세요.' }
  }
  return { ok: true }
}

export type ConsentDecision =
  | { ok: true; already: boolean; consentAt: string }
  | { ok: false; code: 'LINK_USED' | 'LINK_INVALID'; error: string }

/**
 * 고객 STEP 1 동의 기록 판정(멱등).
 *  - 아직 동의 전(awaiting_customer)이면 이번 호출에서 1회만 기록(already:false)
 *  - 이미 동의가 기록된 링크(consented / consent_at 있음)는 새 기록 없이 already:true → 알림 중복 발송 금지
 *  - 이미 제출(completed)됐거나 만료된 링크는 거절
 */
export function consentDecision(
  row: { status?: string | null; link_used_at?: string | null; link_expires_at?: string | null; consent_at?: string | null },
  nowMs: number
): ConsentDecision {
  const claim = canClaimLink(row.status, row.link_used_at, row.link_expires_at, nowMs)
  if (!claim.ok) return claim
  if (row.status === 'consented' || (typeof row.consent_at === 'string' && Number.isFinite(Date.parse(row.consent_at)))) {
    const at = typeof row.consent_at === 'string' && Number.isFinite(Date.parse(row.consent_at)) ? row.consent_at : new Date(nowMs).toISOString()
    return { ok: true, already: true, consentAt: at }
  }
  return { ok: true, already: false, consentAt: new Date(nowMs).toISOString() }
}

/** 담당 설계사 알림 문구(공개 업로드 → 설계사 웹 푸시). 고객명 외 개인정보를 넣지 않는다. */
export function hiraNotifyMessage(kind: 'consent' | 'upload', customerName: string): { title: string; body: string } {
  const name = normalizeName(customerName, '고객')
  if (kind === 'consent') {
    return {
      title: `🔔 ${name}님 심평원 동의 완료!`,
      body: `${name}님이 심평원 자료 동의를 완료했습니다. PDF를 올리면 바로 알려 드립니다.`
    }
  }
  return {
    title: `📤 ${name}님 업로드 완료 — 바로 AI 분석 가능`,
    body: `${name}님이 심평원 PDF를 올렸습니다. 건강기록에서 AI 분석을 시작하세요.`
  }
}

/** 예측 불가 랜덤 토큰(기본 24바이트 = 48 hex). */
export function randomToken(byteLength: number = TOKEN_BYTES): string {
  const b = new Uint8Array(byteLength)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 링크 id 에 묶인 토큰과 그 해시 — DB에는 해시만 저장한다. */
export async function issueLinkToken(id: string, byteLength: number = TOKEN_BYTES): Promise<{ token: string; tokenHash: string }> {
  const token = randomToken(byteLength)
  return { token, tokenHash: await sha256Hex(`${id}:${token}`) }
}

export async function tokenMatches(id: string, token: string, storedHash: string | null | undefined): Promise<boolean> {
  if (!storedHash || !token) return false
  return (await sha256Hex(`${id}:${token}`)) === storedHash
}
