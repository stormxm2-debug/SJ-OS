// SJ INVEST — 보험서류 자동청구 팩스 발송 (send-claim-fax)
//
// POST { submissionId, files:[{path,name,mediaType,data(base64)}], targets:[{insurer,filePaths[]}],
//        requestId, confirmFaxLast4 }
//   - 로그인한 FC 본인(제출 소유자) 또는 owner/admin만 호출.
//   - 최대 3개 보험사에 동시 청구 접수(팩스). 회사별 filePaths = 그 회사에 보낼 서류만.
//   - 목적지 팩스번호는 서버가 정한다(클라이언트가 번호를 보내지 않음): 일반 청구는 insurer_fax,
//     KB 고객등록 동의서 전용 대상은 공식 동의서 번호(0505-136-4943) 고정.
//   - 이미 발송(sent)된 대상은 재발송하지 않는다(중복 청구/이중 과금 차단).
//
// ── 팩스 안전 가드 (2026-12-26 5팀 판정 2순위) ──────────────────────────────────────
//  · 발송 전 팩스번호 재확인(confirmFaxLast4): 서버가 정한 목적지 번호의 끝 4자리를 요청에 함께 받아
//    일치할 때만 발송한다. 목적지 번호 자체는 여전히 서버(화이트리스트·insurer_fax)가 정한다.
//    이미 발송(sent)·결과불명 잠김 대상만 있으면(실제로 보낼 것이 없으면) 확인값을 요구하지 않는다.
//  · idempotency(requestId): 한 번의 발송 요청을 requestId 로 식별해 대상 행 request_id 에 남기고,
//    'sending' 점유는 status 조건부 UPDATE(queued/failed → sending)로 원자적으로 한 요청만 가져간다.
//    같은 요청이 재전송(더블클릭·타임아웃 재시도)돼도 이미 점유된 대상은 다시 보내지 않는다.
//  · 결과불명(unknown): 솔라피 응답을 확인하지 못한 경우(네트워크 오류·시간 초과·5xx·접수번호 없음)는
//    '실패'로 단정하지 않고 '결과불명'으로 기록한다. 결과불명 대상은 총무 수신 여부 확인 완료
//    (receipt_confirmed_at) 전에는 다시 보내지 않는다. 이전 요청이 'sending' 상태에서 끊긴 경우도
//    결과불명으로 바꾸고 잠근다.
//  · 상태 문구 구분: 발송(솔라피 요청 접수) ≠ 수신 확인(총무 체크) ≠ 보험사 접수(보험사 확인)
//    ≠ 결과불명. 문구·판별 규칙은 src/shared/insurance/claimFaxStatus.ts 를 공유한다.
//  · DB 마이그레이션(20261226_claim_fax_safety_guards.sql) 전 호환: 새 컬럼이 없으면(42703/PGRST204)
//    예전 컬럼만으로 갱신하고, 'unknown' CHECK(23514)에 막히면 failed + '[결과불명] ' 표식으로 저장한다.
//
// ⚠ 서버는 파일을 base64 인코딩하지 않는다 — 클라이언트가 보낸 base64를 솔라피에
//    그대로 패스스루한다(청구비서 '546' CPU 한도 사건 교훈). 감사용 원본은 클라이언트가
//    claim-fax 버킷에 별도 저장한다(이 함수는 전송만 담당).
//
// 솔라피(SOLAPI) 팩스 API — 필요한 시크릿:
//   SOLAPI_API_KEY / SOLAPI_API_SECRET   솔라피 콘솔 > API Key (알림톡과 동일 계정)
//   SOLAPI_FAX_SENDER                    팩스 발신번호 (솔라피에 사전등록된 팩스번호)
// 시크릿이 없으면 503 CLAIM_FAX_NOT_CONFIGURED — 앱은 "설정 전" 안내만 표시.
//
// ⚠ 배포 전 확인: 솔라피 팩스 업로드/발송 엔드포인트·파라미터를 현재 솔라피 문서와
//    대조할 것(아래 storage/v1/files + messages/v4/send FAX 옵션 형태 기준으로 작성).

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { normalizeInsurerName } from '../../../src/shared/insurance/insurerName.ts'
import { MAX_TOTAL_B64 } from '../../../src/shared/insurance/faxLimit.ts'
import { registrationConsentFaxDigitsForTarget } from '../../../src/shared/insurance/registrationConsentFax.ts'
import {
  CLAIM_FAX_CONFIRM_MISMATCH_MESSAGE,
  CLAIM_FAX_CONFIRM_REQUIRED_MESSAGE,
  digitsOnly,
  effectiveClaimFaxStatus,
  faxLast4,
  RESULT_UNKNOWN_PREFIX
} from '../../../src/shared/insurance/claimFaxStatus.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

const MAX_TARGETS = 3
// MAX_TOTAL_B64(요청 base64 합계 상한)는 클라이언트와 공유(src/shared/insurance/faxLimit.ts)
// 발송 요청 식별자(requestId) 형식 — 클라이언트가 만든 UUID/짧은 토큰.
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

function faxDigits(s: string): string {
  return (s ?? '').replace(/\D/g, '')
}

/** 솔라피 HMAC-SHA256 인증 헤더. */
async function solapiAuthHeader(apiKey: string, apiSecret: string): Promise<string> {
  const date = new Date().toISOString()
  const salt = crypto.randomUUID().replaceAll('-', '')
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(apiSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(date + salt))
  const signature = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
  return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`
}

/** 솔라피 스토리지에 팩스용 파일 업로드 → fileId. base64는 그대로 전달(서버 인코딩 없음). */
async function solapiUploadFax(auth: string, name: string, base64: string): Promise<{ ok: boolean; fileId?: string; error?: string }> {
  const res = await fetch('https://api.solapi.com/storage/v1/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify({ file: base64, name, type: 'FAX' })
  })
  const data = (await res.json().catch(() => ({}))) as { fileId?: string; errorMessage?: string; message?: string }
  if (!res.ok || !data.fileId) return { ok: false, error: data.errorMessage || data.message || `파일 업로드 실패 (HTTP ${res.status})` }
  return { ok: true, fileId: data.fileId }
}

/** 팩스 장수 — PDF는 페이지 트리 /Count(없으면 /Type /Page 개수), 사진은 1장.
 *  (앱 src/renderer/src/services/insurance-claim/faxPages.ts 와 같은 규칙) */
function faxPagesOf(f: ReqFile | undefined): number {
  if (!f || typeof f.data !== 'string') return 1
  const isPdf = String(f.mediaType ?? '') === 'application/pdf' || /\.pdf$/i.test(String(f.name ?? ''))
  if (!isPdf) return 1
  try {
    const text = atob(f.data)
    let maxCount = 0
    for (const m of text.matchAll(/\d+\s+\d+\s+obj\b([^]*?)\bendobj\b/g)) {
      const body = m[1]
      if (!/\/Type\s*\/Pages\b/.test(body)) continue
      const c = body.match(/\/Count\s+(\d+)/)
      const n = c ? Number(c[1]) : 0
      if (Number.isFinite(n) && n > maxCount) maxCount = n
    }
    if (maxCount > 0) return maxCount
    const pages = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length
    return pages > 0 ? pages : 1
  } catch {
    return 1
  }
}

interface FaxSendResult {
  ok: boolean
  providerId?: string
  /** true = 발송됐을 수도 있음(네트워크 오류·시간 초과·5xx·접수번호 없음) → 결과불명으로 기록 */
  ambiguous?: boolean
  error?: string
}

/**
 * 솔라피 팩스 발송 (한 회사 = 한 건, 여러 fileId = 여러 장).
 * 2xx + 접수번호(messageId/groupId)일 때만 성공으로 본다.
 * 네트워크 오류 · 응답 해석 불가 · 5xx · 408 은 '결과불명(ambiguous)' — 실패로 단정하지 않는다.
 * 4xx(오류 응답)는 발송되지 않은 확정 실패다.
 */
async function solapiSendFax(auth: string, from: string, to: string, fileIds: string[]): Promise<FaxSendResult> {
  let res: Response
  try {
    res = await fetch('https://api.solapi.com/messages/v4/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify({ message: { to, from, type: 'FAX', faxOptions: { fileIds } } })
    })
  } catch {
    return { ok: false, ambiguous: true, error: '솔라피 서버에 연결하지 못해 발송 결과를 확인할 수 없습니다.' }
  }
  const data = (await res.json().catch(() => null)) as {
    groupId?: string
    messageId?: string
    errorMessage?: string
    message?: string
  } | null
  if (!data) {
    return {
      ok: false,
      ambiguous: res.ok || res.status >= 500 || res.status === 408,
      error: `솔라피 응답을 읽지 못했습니다 (HTTP ${res.status})`
    }
  }
  if (res.ok) {
    const providerId = data.messageId ?? data.groupId
    if (!providerId) {
      return { ok: false, ambiguous: true, error: '솔라피 응답에 접수번호가 없어 발송 결과를 확인할 수 없습니다.' }
    }
    return { ok: true, providerId }
  }
  const ambiguous = res.status >= 500 || res.status === 408
  return { ok: false, ambiguous, error: data.errorMessage || data.message || `솔라피 팩스 오류 (HTTP ${res.status})` }
}

interface ReqFile { path: string; name: string; mediaType: string; data: string }
interface ReqTarget { insurer: string; filePaths: string[] }
interface DbTargetRow {
  id: string
  insurer: string
  status: string
  file_paths?: string[] | null
  error?: string | null
  request_id?: string | null
  receipt_confirmed_at?: string | null
}

/** DB 오류 판별 — 새 컬럼 미적용(PostgREST 42703/PGRST204) / status CHECK 위반(23514). */
function isMissingColumnError(err: unknown): boolean {
  const e = (err ?? {}) as { code?: string; message?: string; details?: string }
  const code = String(e.code ?? '')
  const msg = `${e.message ?? ''} ${e.details ?? ''}`
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|could not find the '.*' column/i.test(msg)
}
function isCheckViolation(err: unknown): boolean {
  return String((err as { code?: string } | null)?.code ?? '') === '23514'
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST 요청만 지원합니다.' }, 405)

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  if (!url || !serviceKey) return json({ success: false, error: '서버 설정 오류.' }, 500)

  const apiKey = Deno.env.get('SOLAPI_API_KEY') ?? ''
  const apiSecret = Deno.env.get('SOLAPI_API_SECRET') ?? ''
  const faxFrom = faxDigits(Deno.env.get('SOLAPI_FAX_SENDER') ?? '')
  if (!apiKey || !apiSecret || !faxFrom) {
    return json({ success: false, code: 'CLAIM_FAX_NOT_CONFIGURED', error: '자동청구(팩스) 설정 전입니다 (솔라피 팩스 발신번호·키 미등록).' }, 503)
  }

  let body: { submissionId?: unknown; files?: unknown; targets?: unknown; requestId?: unknown; confirmFaxLast4?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '요청 형식이 올바르지 않습니다.' }, 400)
  }

  const submissionId = String(body.submissionId ?? '').trim()
  const files = Array.isArray(body.files) ? (body.files as ReqFile[]) : []
  const targets = Array.isArray(body.targets) ? (body.targets as ReqTarget[]) : []
  if (!submissionId) return json({ success: false, error: 'submissionId가 필요합니다.' }, 400)
  if (targets.length === 0) return json({ success: false, error: '발송할 보험사를 1개 이상 선택해주세요.' }, 400)
  if (targets.length > MAX_TARGETS) return json({ success: false, error: `한 번에 최대 ${MAX_TARGETS}개 보험사까지 발송할 수 있습니다.` }, 400)

  // idempotency 키 — 클라이언트가 보내면 그 값, 없으면(구버전·워커) 서버가 새로 만든다.
  const rawRequestId = String(body.requestId ?? '').trim()
  if (rawRequestId && !REQUEST_ID_RE.test(rawRequestId)) {
    return json({ success: false, code: 'REQUEST_ID_INVALID', error: '요청 식별자(requestId) 형식이 올바르지 않습니다.' }, 400)
  }
  const requestId = rawRequestId || crypto.randomUUID()
  const confirmFaxLast4Raw = body.confirmFaxLast4

  const totalB64 = files.reduce((n, f) => n + (f && typeof f.data === 'string' ? f.data.length : 0), 0)
  if (totalB64 > MAX_TOTAL_B64) {
    return json({ success: false, error: '서류 용량이 큽니다. 장수를 줄이거나 페이지를 나눠 다시 시도해주세요.' }, 413)
  }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')

  // 호출자 확인
  const caller = createClient(url, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } })
  const { data: userData } = await caller.auth.getUser()
  const callerId = userData?.user?.id
  if (!callerId) return json({ success: false, error: '로그인 후 사용할 수 있습니다.' }, 401)

  // 제출 소유자/관리자 확인
  const { data: sub, error: subErr } = await admin
    .from('claim_fax_submissions')
    .select('id, staff_id, consent, documents')
    .eq('id', submissionId)
    .maybeSingle()
  if (subErr || !sub) return json({ success: false, error: '청구 건을 찾을 수 없습니다.' }, 404)
  const subRow = sub as { id: string; staff_id: string; consent?: boolean; documents?: unknown }
  if (subRow.staff_id !== callerId) {
    const { data: prof } = await admin.from('profiles').select('role').eq('id', callerId).maybeSingle()
    const role = String((prof as { role?: string } | null)?.role ?? '')
    if (role !== 'owner' && role !== 'admin') return json({ success: false, error: '본인이 접수한 청구만 발송할 수 있습니다.' }, 403)
  }

  // 고객 청구 위임 동의 — 클라이언트 체크만이 아니라 저장된 제출 행에서도 검증
  if (subRow.consent !== true) {
    return json(
      { success: false, code: 'CONSENT_REQUIRED', error: '고객 청구 위임 동의가 확인되지 않아 발송할 수 없습니다.' },
      403
    )
  }

  // ── 이미 큐잉된 대상 로드 — 새 컬럼(request_id·receipt_confirmed_at)이 아직 없으면 예전 컬럼만으로 읽는다 ──
  type LoadedTargets = { data?: DbTargetRow[]; error?: unknown }
  const loadTargets = async (): Promise<LoadedTargets> => {
    const full = await admin
      .from('claim_fax_targets')
      .select('id, insurer, status, file_paths, error, request_id, receipt_confirmed_at')
      .eq('submission_id', submissionId)
    if (!full.error) return { data: (full.data ?? []) as DbTargetRow[] }
    if (!isMissingColumnError(full.error)) return { error: full.error }
    const legacy = await admin.from('claim_fax_targets').select('id, insurer, status, file_paths, error').eq('submission_id', submissionId)
    return { data: (legacy.data ?? []) as DbTargetRow[], error: legacy.error }
  }
  const loadedTargets = await loadTargets()
  if (loadedTargets.error) return json({ success: false, error: '접수 대상 정보를 불러오지 못했습니다.' }, 500)
  const rows = loadedTargets.data ?? []
  const existingByKey = new Map<string, DbTargetRow>()
  for (const r of rows) existingByKey.set(normalizeInsurerName(r.insurer), r)

  // 제출 documents 에 기록된 경로만 요청할 수 있다
  const docs = Array.isArray(subRow.documents) ? (subRow.documents as { path?: unknown }[]) : []
  const allowedDocPaths = new Set(
    docs.map((d) => (d && typeof d.path === 'string' ? d.path : '')).filter((p): p is string => Boolean(p))
  )
  for (const f of files) {
    if (!f || typeof f.path !== 'string' || !allowedDocPaths.has(f.path)) {
      return json({ success: false, error: '청구 건에 등록되지 않은 서류 경로가 포함되어 있습니다.' }, 403)
    }
  }
  for (const f of files) {
    if (typeof f.data !== 'string' || f.data.length === 0) {
      return json({ success: false, error: `서류 데이터가 비어 있습니다: ${f.name || f.path}` }, 400)
    }
  }

  // 요청 대상(회사·서류 경로)이 해당 제출 건의 claim_fax_targets 행과 일치해야 한다
  const plan: { row: DbTargetRow; insurer: string; paths: string[] }[] = []
  const seenTargets = new Set<string>()
  for (const t of targets) {
    const insurer = String(t?.insurer ?? '').trim()
    const normKey = normalizeInsurerName(insurer)
    const row = existingByKey.get(normKey)
    if (!row) {
      return json({ success: false, error: '접수 대상 정보가 청구 건과 일치하지 않습니다.' }, 403)
    }
    if (seenTargets.has(normKey)) {
      return json({ success: false, error: '같은 보험사 대상이 중복되었습니다.' }, 400)
    }
    seenTargets.add(normKey)
    const rowPaths = new Set(Array.isArray(row.file_paths) ? row.file_paths : [])
    const reqPaths = Array.isArray(t.filePaths) ? t.filePaths.filter((p): p is string => typeof p === 'string') : []
    if (reqPaths.some((p) => !rowPaths.has(p))) {
      return json({ success: false, error: '이 보험사에 접수 대상이 아닌 서류가 포함되어 있습니다.' }, 403)
    }
    plan.push({ row, insurer: insurer || row.insurer, paths: [...new Set(reqPaths)] })
  }

  // 보험사별 등록 팩스번호 — 정규화 키로 매칭(보험사명 표기 차이 흡수)
  const { data: faxRows, error: faxErr } = await admin.from('insurer_fax').select('insurer, fax')
  if (faxErr) return json({ success: false, error: '보험사 팩스번호를 불러오지 못했습니다.' }, 500)
  const faxByKey = new Map<string, string>()
  for (const r of (faxRows ?? []) as { insurer?: string; fax?: string }[]) {
    const key = normalizeInsurerName(r.insurer)
    const digits = faxDigits(String(r.fax ?? ''))
    if (key && digits && !faxByKey.has(key)) faxByKey.set(key, digits)
  }

  // 목적지 팩스번호 = 서버가 정한다(클라이언트가 보낸 번호 신뢰 금지).
  // 고객등록 동의서 전용 고정 대상은 공식 동의서 번호를, 일반 청구는 insurer_fax 등록번호를 쓴다.
  const toFor = (insurer: string): string =>
    registrationConsentFaxDigitsForTarget(insurer) || faxByKey.get(normalizeInsurerName(insurer)) || ''

  /** 이 요청이 실제로 보낼 대상인지 — 이미 sent 거나 결과불명 잠김(총무 확인 전) 이면 보내지 않는다. */
  const willAttemptSend = (ex: DbTargetRow): boolean => {
    if (ex.status === 'sent') return false
    const eff = effectiveClaimFaxStatus(ex.status, ex.error)
    if (eff === 'unknown' && !ex.receipt_confirmed_at) return false
    if (ex.status === 'sending') return false
    return true
  }

  // ── 발송 전 팩스번호 재확인 — 보낼 대상이 하나라도 있으면 끝 4자리를 받아 서버 번호와 대조한다 ──
  //    (발송을 시작하기 전에 모든 대상을 검사 — 하나라도 다르면 아무것도 보내지 않는다)
  const confirmedLast4Of = (insurer: string): string => {
    const raw = confirmFaxLast4Raw
    if (typeof raw === 'string') return digitsOnly(raw).slice(-4)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>
      const v = rec[insurer] ?? rec[normalizeInsurerName(insurer)] ?? ''
      return digitsOnly(v).slice(-4)
    }
    return ''
  }
  for (const p of plan) {
    const ex = p.row
    if (!willAttemptSend(ex)) continue
    const to = toFor(p.insurer)
    if (!to) continue // 번호 미등록은 아래 발송 루프에서 실패로 기록(기존 동작)
    const given = confirmedLast4Of(p.insurer)
    if (!given) {
      return json({ success: false, code: 'FAX_CONFIRM_REQUIRED', error: CLAIM_FAX_CONFIRM_REQUIRED_MESSAGE }, 400)
    }
    if (given !== faxLast4(to)) {
      return json({ success: false, code: 'FAX_CONFIRM_MISMATCH', error: CLAIM_FAX_CONFIRM_MISMATCH_MESSAGE }, 409)
    }
  }

  const auth = await solapiAuthHeader(apiKey, apiSecret)

  // 파일 경로 → 솔라피 fileId (중복 업로드 방지: 파일은 한 번만 업로드하고 여러 회사가 공유)
  const fileById = new Map<string, ReqFile>()
  for (const f of files) if (f && typeof f.path === 'string') fileById.set(f.path, f)
  const uploadedId = new Map<string, string>()

  async function fileIdFor(path: string): Promise<{ ok: boolean; fileId?: string; error?: string }> {
    const cached = uploadedId.get(path)
    if (cached) return { ok: true, fileId: cached }
    const f = fileById.get(path)
    if (!f || !f.data) return { ok: false, error: `서류 데이터 누락: ${path}` }
    const up = await solapiUploadFax(auth, f.name || 'claim.pdf', f.data)
    if (!up.ok || !up.fileId) return { ok: false, error: up.error }
    uploadedId.set(path, up.fileId)
    return { ok: true, fileId: up.fileId }
  }

  /**
   * 대상 행 갱신 — 새 컬럼(request_id·receipt_confirmed_at 등) 미적용/CHECK 위반이면 예전 컬럼만으로 다시 갱신한다.
   * 'unknown' 이 CHECK 에 막히면 failed + '[결과불명] ' 표식으로 저장한다(화면·서버가 결과불명으로 읽는다).
   */
  async function updateTarget(id: string, patch: Record<string, unknown>): Promise<boolean> {
    const tryUpdate = async (p: Record<string, unknown>): Promise<unknown> => {
      const r = await admin.from('claim_fax_targets').update(p).eq('id', id)
      return r.error ?? null
    }
    let p: Record<string, unknown> = { ...patch }
    let e = await tryUpdate(p)
    if (!e) return true
    if (isCheckViolation(e) && p.status === 'unknown') {
      p = { ...p, status: 'failed', error: `${RESULT_UNKNOWN_PREFIX}${String(p.error ?? '발송 결과를 확인하지 못했습니다.')}` }
      e = await tryUpdate(p)
      if (!e) return true
    }
    if (isMissingColumnError(e)) {
      p = { ...p }
      delete p.request_id
      delete p.receipt_confirmed_at
      delete p.receipt_confirmed_by
      e = await tryUpdate(p)
      if (!e) return true
      if (isMissingColumnError(e) && 'page_count' in p) {
        p = { ...p }
        delete p.page_count
        e = await tryUpdate(p)
        if (!e) return true
      }
      if (isCheckViolation(e) && p.status === 'unknown') {
        p = { ...p, status: 'failed', error: `${RESULT_UNKNOWN_PREFIX}${String(p.error ?? '발송 결과를 확인하지 못했습니다.')}` }
        e = await tryUpdate(p)
        if (!e) return true
      }
    }
    return false
  }

  /**
   * 발송 직전 원자적 점유: status 조건부 UPDATE 로 queued/failed(또는 수신 확인된 unknown) → sending.
   * 같은 대상에 두 요청이 동시에 와도 한 요청만 점유한다(claimed=false → 보내지 않음).
   */
  async function claimForSending(id: string, to: string): Promise<{ claimed: boolean }> {
    const statuses = ['queued', 'failed', 'unknown']
    const first = await admin
      .from('claim_fax_targets')
      .update({ status: 'sending', fax: to, request_id: requestId })
      .eq('id', id)
      .in('status', statuses)
      .select('id')
    if (!first.error) return { claimed: Array.isArray(first.data) ? first.data.length > 0 : true }
    if (isMissingColumnError(first.error)) {
      const second = await admin
        .from('claim_fax_targets')
        .update({ status: 'sending', fax: to })
        .eq('id', id)
        .in('status', statuses)
        .select('id')
      if (!second.error) return { claimed: Array.isArray(second.data) ? second.data.length > 0 : true }
      return { claimed: false }
    }
    return { claimed: false }
  }

  type ResultItem = { insurer: string; ok: boolean; status?: string; code?: string; error?: string }
  const results: ResultItem[] = []

  for (const p of plan) {
    const ex = p.row
    const insurer = p.insurer
    const paths = p.paths
    const eff = effectiveClaimFaxStatus(ex.status, ex.error)

    // 이미 발송 요청 완료면 건너뛴다(중복 차단). 같은 요청의 재전송도 여기서 끝난다.
    if (ex.status === 'sent') {
      results.push({ insurer, ok: true, status: 'sent' })
      continue
    }

    // 결과불명 — 총무 수신 여부 확인 완료(receipt_confirmed_at) 전에는 다시 보내지 않는다.
    if (eff === 'unknown') {
      if (!ex.receipt_confirmed_at) {
        results.push({
          insurer,
          ok: false,
          status: 'unknown',
          code: 'RESULT_UNKNOWN',
          error: '결과불명 — 발송 결과를 확인하지 못했습니다. 총무 수신 여부 확인 완료 전에는 다시 보낼 수 없습니다.'
        })
        continue
      }
      // 수신 확인 완료(도착하지 않은 것을 확인) → 확정 실패로 보고 재시도를 허용한다.
    } else if (ex.status === 'sending') {
      // 이전 요청이 보내던 중 끊겼을 수 있다 — 결과불명으로 바꾸고 잠근다(재발송 금지).
      await updateTarget(ex.id, {
        status: 'unknown',
        request_id: requestId,
        error: `${RESULT_UNKNOWN_PREFIX}이전 발송 요청이 끝나지 않았습니다. 수신 여부 확인이 필요합니다.`
      })
      results.push({
        insurer,
        ok: false,
        status: 'unknown',
        code: 'RESULT_UNKNOWN',
        error: '결과불명 — 이전 발송 요청이 끝나지 않았습니다. 총무 수신 여부 확인 완료 후에 다시 보내세요.'
      })
      continue
    }

    if (paths.length === 0) {
      results.push({ insurer, ok: false, status: 'failed', error: '보낼 서류가 없습니다.' })
      await updateTarget(ex.id, { status: 'failed', error: '보낼 서류 없음' })
      continue
    }

    const to = toFor(insurer)
    if (!to) {
      results.push({ insurer, ok: false, status: 'failed', error: '등록된 청구 팩스번호가 없습니다.' })
      await updateTarget(ex.id, { status: 'failed', error: '팩스번호 미등록' })
      continue
    }

    const claim = await claimForSending(ex.id, to)
    if (!claim.claimed) {
      // 다른 요청이 먼저 점유했다(동시 클릭·재시도 경합) — 보내지 않고 결과불명으로 알린다.
      results.push({
        insurer,
        ok: false,
        status: 'unknown',
        code: 'RESULT_UNKNOWN',
        error: '결과불명 — 같은 대상을 다른 요청이 먼저 발송 중입니다. 수신 여부를 확인해 주세요.'
      })
      continue
    }

    // 이 회사의 서류들 업로드 → fileIds
    const ids: string[] = []
    let uploadErr = ''
    for (const path of paths) {
      const r = await fileIdFor(path)
      if (!r.ok || !r.fileId) {
        uploadErr = r.error ?? '업로드 실패'
        break
      }
      ids.push(r.fileId)
    }
    if (uploadErr) {
      results.push({ insurer, ok: false, status: 'failed', error: uploadErr })
      await updateTarget(ex.id, { status: 'failed', error: uploadErr })
      continue
    }

    const sent = await solapiSendFax(auth, faxFrom, to, ids)
    const pageCount = paths.reduce((n, pth) => n + faxPagesOf(fileById.get(pth)), 0)
    if (sent.ok) {
      results.push({ insurer, ok: true, status: 'sent' })
      // 장수 기록(FC별 팩스 사용료 정산용)
      const done = { status: 'sent', provider_group_id: sent.providerId ?? null, error: null, sent_at: new Date().toISOString() }
      const withPages = await updateTarget(ex.id, { ...done, page_count: pageCount })
      if (!withPages) await updateTarget(ex.id, done) // page_count 컬럼 미적용 대비
    } else if (sent.ambiguous) {
      const err = `${RESULT_UNKNOWN_PREFIX}${sent.error ?? '발송 결과를 확인하지 못했습니다.'}`
      results.push({ insurer, ok: false, status: 'unknown', code: 'RESULT_UNKNOWN', error: err })
      await updateTarget(ex.id, { status: 'unknown', error: err })
    } else {
      results.push({ insurer, ok: false, status: 'failed', error: sent.error })
      await updateTarget(ex.id, { status: 'failed', error: sent.error ?? '발송 실패' })
    }
  }

  const okCount = results.filter((r) => r.ok).length
  console.log('[send-claim-fax]', { submissionId, requestId, total: results.length, ok: okCount })
  return json({ success: okCount > 0, sent: okCount, total: results.length, requestId, results })
})
