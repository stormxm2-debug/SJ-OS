// SJ INVEST — 고객용 '0원 · 10초 심평원 PDF 업로드' 공개 링크 (health-upload-public)
//
// 설계사가 링크를 만들어(?hira-upload=1&r=<id>&t=<token>) 카톡으로 보내면, 로그인 없는 고객이
// 심평원에서 받은 '내 진료정보 열람' PDF/사진을 직접 올린다. 고객이 올린 자료는 링크를 만든
// 설계사의 「올린 자료」(provider='upload')에 나타나고, 기존 AI 판독(health-upload-extract)으로 읽는다.
//
// modes:
//  - invite   (설계사 로그인 필요): { customerId?, customerName, kind, appOrigin }
//             → health_record_requests 에 provider='upload-link' 행 생성 + 24시간 랜덤 토큰(해시만 저장) → { url }
//  - info     (공개): { r, t } → { customerName, kind, expiresAt }
//  - consent  (공개): { r, t } → STEP 1 동의 체크 즉시 status='consented'·consent_at 기록 + 담당 설계사 실시간 알림(멱등: 1회만)
//  - sign     (공개): { r, t, files:[{name,size,contentType}] } → 파일마다 저장소 서명 업로드 URL 발급
//  - complete (공개): { r, t, consent:true, files:[{path,name}] } → 실제 저장 확인 후 provider='upload' 행 생성 + 링크 1회 잠금 + 업로드 완료 알림
//
// 보안:
//  - 토큰은 24바이트 랜덤, DB에는 sha256(`${id}:${token}`) 해시만. 24시간 만료 · 성공 시 1회 잠금.
//  - 고객이 파일을 올릴 수 있는 경로는 이 링크 주인(설계사) 폴더의 랜덤 uuid 파일명뿐(isValidUploadPath).
//  - complete 는 consent===true 필수. 생년월일(브라우저에서만 PDF 잠금 해제에 사용)은 서버로 오지 않는다.
//  - 로그에 토큰·파일 경로·고객명 등 개인정보를 남기지 않는다.
// Deploy: supabase functions deploy health-upload-public   (새 SQL 마이그레이션 없음 — 기존 컬럼·상태 재사용)

import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'
import {
  HIRA_UPLOAD_TTL_MS,
  MAX_PUBLIC_FILES,
  MAX_SIGN_TOTAL,
  UPLOAD_BUCKET,
  canClaimLink,
  consentDecision,
  hiraNotifyMessage,
  isUuid,
  isValidUploadPath,
  issueLinkToken,
  kindOfPath,
  normalizeKind,
  normalizeName,
  sanitizeOrigin,
  sha256Hex,
  signedPathsOf,
  validatePublicFiles
} from './rules.ts'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// ── 담당 설계사 알림(기존 웹 푸시 인프라 재사용) ────────────────────────────────
// VAPID 시크릿·구독이 없으면 조용히 스킵한다. 어떤 실패도 고객 흐름을 막지 않는다(최대 1.5초).
// 고객(D일 때)에게는 전혀 영향을 주지 않고, 링크 주인(staff_id)에게만 보낸다.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminClient = any
async function pushToStaff(admin: AdminClient, staffId: string, kind: 'consent' | 'upload', customerName: string): Promise<void> {
  try {
    const pub = Deno.env.get('VAPID_PUBLIC_KEY') ?? ''
    const priv = Deno.env.get('VAPID_PRIVATE_KEY') ?? ''
    if (!pub || !priv || !staffId) return
    const { data } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('user_id', staffId)
    const subs = (data ?? []) as { id: string; endpoint: string; p256dh: string; auth: string }[]
    if (subs.length === 0) return
    const subject = Deno.env.get('VAPID_SUBJECT') ?? 'https://sj-invest.pages.dev'
    webpush.setVapidDetails(subject, pub, priv)
    const msg = hiraNotifyMessage(kind, customerName)
    const payload = JSON.stringify({ ...msg, url: '/', tag: `hira-${kind}-${Date.now()}` })
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600 })
        } catch (e) {
          const code = (e as { statusCode?: number })?.statusCode
          if (code === 404 || code === 410) await admin.from('push_subscriptions').delete().eq('id', s.id)
        }
      })
    )
  } catch {
    console.error('[hira-upload] push skipped')
  }
}
async function notifyStaffSafe(admin: AdminClient, staffId: string, kind: 'consent' | 'upload', customerName: string): Promise<void> {
  try {
    await Promise.race([pushToStaff(admin, staffId, kind, customerName), new Promise<void>((resolve) => setTimeout(resolve, 1500))])
  } catch {
    /* 알림 실패는 무시 — 고객 흐름은 계속 진행 */
  }
}

interface LinkRow {
  id: string
  staff_id: string
  customer_id: string | null
  customer_name: string | null
  provider: string | null
  status: string
  request_meta: Record<string, unknown> | null
  consent_at: string | null
  link_token_hash: string | null
  link_expires_at: string | null
  link_used_at: string | null
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST 요청만 지원합니다.' }, 405)

  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!su || !anonKey || !serviceKey) return json({ ok: false, error: '서버 설정 오류.' }, 500)
  const admin = createClient(su, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object') throw new Error('bad')
    body = parsed as Record<string, unknown>
  } catch {
    return json({ ok: false, error: '요청 형식이 올바르지 않습니다.' }, 400)
  }
  const mode = String(body.mode ?? '')

  // ── 1) 설계사: 고객용 업로드 링크 발급 ────────────────────────────────────────
  if (mode === 'invite') {
    const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const caller = createClient(su, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } })
    const uid = (await caller.auth.getUser()).data?.user?.id
    if (!uid) return json({ ok: false, error: '로그인 후 사용할 수 있습니다.' }, 401)

    const customerName = normalizeName(body.customerName, '')
    if (!customerName) return json({ ok: false, error: '고객 이름을 먼저 입력해 주세요.' }, 400)
    const kind = normalizeKind(body.kind)
    const origin = sanitizeOrigin(String(body.appOrigin ?? ''))
    if (!origin) return json({ ok: false, error: '링크 주소를 만들 수 없습니다.' }, 400)
    const customerId = isUuid(body.customerId) ? String(body.customerId) : null
    const expiresAt = new Date(Date.now() + HIRA_UPLOAD_TTL_MS).toISOString()

    const ins = await admin
      .from('health_record_requests')
      .insert({
        staff_id: uid,
        customer_id: customerId,
        customer_name: customerName,
        provider: 'upload-link',
        product: `upload-link:${kind}`,
        status: 'awaiting_customer',
        request_meta: { kind, source: 'customer-link', files: [] },
        link_expires_at: expiresAt
      })
      .select('id')
      .single()
    const linkId = (ins.data as { id?: string } | null)?.id
    if (ins.error || !linkId) {
      console.error('[hira-upload] invite insert failed', { code: ins.error?.code ?? '' })
      return json({ ok: false, error: '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    const { token, tokenHash } = await issueLinkToken(linkId)
    const upd = await admin.from('health_record_requests').update({ link_token_hash: tokenHash }).eq('id', linkId)
    if (upd.error) {
      await admin.from('health_record_requests').delete().eq('id', linkId)
      return json({ ok: false, error: '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    console.log('[hira-upload] link issued', { kind })
    return json({ ok: true, requestId: linkId, url: `${origin}/?hira-upload=1&r=${linkId}&t=${token}`, expiresAt, customerName, kind })
  }

  // ── 공개 모드: 링크 토큰 검증 ────────────────────────────────────────────────
  const id = String(body.r ?? '')
  const token = String(body.t ?? '')
  if (!isUuid(id) || !token) return json({ ok: false, code: 'LINK_INVALID', error: '링크가 유효하지 않거나 만료되었습니다.' }, 400)

  const { data } = await admin
    .from('health_record_requests')
    .select('id, staff_id, customer_id, customer_name, provider, status, request_meta, consent_at, link_token_hash, link_expires_at, link_used_at')
    .eq('id', id)
    .maybeSingle()
  const row = data as LinkRow | null
  const INVALID = json({ ok: false, code: 'LINK_INVALID', error: '링크가 유효하지 않거나 만료되었습니다. 담당 설계사에게 새 링크를 요청해 주세요.' }, 400)
  // 이 함수로 만든 링크(provider='upload-link')만 — 다른 요청(CODEF 조회 링크 등)의 토큰을 재사용하지 못한다.
  if (!row || !row.staff_id || !row.link_token_hash || row.provider !== 'upload-link') return INVALID
  if ((await sha256Hex(`${id}:${token}`)) !== row.link_token_hash) return INVALID

  const claim = canClaimLink(row.status, row.link_used_at, row.link_expires_at, Date.now())
  if (!claim.ok) return json({ ok: false, code: claim.code, error: claim.error }, claim.code === 'LINK_USED' ? 409 : 400)

  const meta = (row.request_meta ?? {}) as Record<string, unknown>
  const kind = normalizeKind(meta.kind)

  if (mode === 'info') {
    return json({ ok: true, customerName: row.customer_name ?? '', kind, expiresAt: row.link_expires_at })
  }

  // ── 1.5) 고객: STEP 1 민감정보 동의 체크 → 즉시 기록 + 담당 설계사 실시간 알림 ──
  if (mode === 'consent') {
    const decision = consentDecision(row, Date.now())
    if (!decision.ok) return json({ ok: false, code: decision.code, error: decision.error }, decision.code === 'LINK_USED' ? 409 : 400)
    if (decision.already) {
      return json({ ok: true, alreadyConsented: true, consentAt: decision.consentAt, customerName: row.customer_name ?? '' })
    }
    const consentAt = decision.consentAt
    const upd = await admin
      .from('health_record_requests')
      .update({
        status: 'consented',
        consent_at: consentAt,
        request_meta: { ...meta, kind, consent: true, consentAt }
      })
      .eq('id', id)
      .eq('status', 'awaiting_customer')
      .select('id')
    if (upd.error) {
      console.error('[hira-upload] consent update failed', { code: upd.error.code ?? '' })
      return json({ ok: false, error: '동의 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    if (!Array.isArray(upd.data) || upd.data.length === 0) {
      // 동시 호출로 다른 요청이 먼저 기록했는지 확인 — 이미 기록됐으면 중복 알림을 보내지 않는다.
      const { data: fresh } = await admin.from('health_record_requests').select('status, consent_at').eq('id', id).maybeSingle()
      const freshRow = fresh as { status?: string | null; consent_at?: string | null } | null
      if (freshRow && (freshRow.status === 'consented' || freshRow.status === 'completed')) {
        return json({ ok: true, alreadyConsented: true, consentAt: freshRow.consent_at ?? consentAt, customerName: row.customer_name ?? '' })
      }
      return json({ ok: false, code: 'LINK_USED', error: '이미 자료가 제출된 링크입니다.' }, 409)
    }
    await notifyStaffSafe(admin, row.staff_id, 'consent', row.customer_name ?? '')
    console.log('[hira-upload] consented', { kind })
    return json({ ok: true, consentAt, customerName: row.customer_name ?? '' })
  }

  // ── 2) 고객: 서명 업로드 URL 발급 ──────────────────────────────────────────
  if (mode === 'sign') {
    const signedCount = Number(meta.signedCount ?? 0)
    const v = validatePublicFiles(body.files, { requireSize: true })
    if (!v.ok) return json({ ok: false, error: v.error }, 400)
    if (signedCount + v.files.length > MAX_SIGN_TOTAL) {
      return json({ ok: false, code: 'TOO_MANY', error: '업로드 시도가 많습니다. 담당 설계사에게 새 링크를 요청해 주세요.' }, 429)
    }
    const uploads: { path: string; token: string; name: string; contentType: string }[] = []
    for (const f of v.files) {
      const path = `${row.staff_id}/${crypto.randomUUID()}.${f.ext}`
      const signed = await admin.storage.from(UPLOAD_BUCKET).createSignedUploadUrl(path)
      const sdata = signed.data as { token?: string } | null
      if (signed.error || !sdata?.token) {
        console.error('[hira-upload] sign failed', { code: String(signed.error?.message ?? '').slice(0, 80) })
        return json({ ok: false, error: '업로드 준비에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
      }
      uploads.push({ path, token: sdata.token, name: f.name, contentType: f.contentType })
    }
    // 올리다 그만둔 파일도 지울 수 있게 발급한 경로를 적어 둔다 (expire-customer-uploads 가 정리).
    const signedPaths = [...signedPathsOf(meta), ...uploads.map((u) => u.path)]
    const noted = await admin
      .from('health_record_requests')
      .update({ request_meta: { ...meta, signedCount: signedCount + v.files.length, signedPaths } })
      .eq('id', id)
    if (noted.error) {
      console.error('[hira-upload] sign record failed', { code: noted.error.code ?? '' })
      return json({ ok: false, error: '업로드 준비에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    console.log('[hira-upload] signed', { files: uploads.length })
    return json({ ok: true, uploads })
  }

  // ── 3) 고객: 업로드 완료 → 설계사 「올린 자료」로 저장 ─────────────────────────
  if (mode === 'complete') {
    if (body.consent !== true) return json({ ok: false, error: '민감정보 수집·이용 동의가 필요합니다.' }, 400)
    const rawFiles = Array.isArray(body.files) ? (body.files as Record<string, unknown>[]) : []
    if (rawFiles.length === 0 || rawFiles.length > MAX_PUBLIC_FILES) return json({ ok: false, error: '올린 파일을 확인해 주세요.' }, 400)

    const nowIso = new Date().toISOString()
    const attachments: { path: string; name: string; kind: 'pdf' | 'image'; uploadedAt: string }[] = []
    const seen = new Set<string>()
    for (const rf of rawFiles) {
      const path = String((rf as Record<string, unknown>)?.path ?? '')
      if (!isValidUploadPath(path, row.staff_id) || seen.has(path)) {
        return json({ ok: false, error: '올린 파일을 확인할 수 없습니다. 다시 시도해 주세요.' }, 400)
      }
      seen.add(path)
      // 실제로 저장소에 올라온 파일인지 확인 — 경로만 지어낸 요청을 막는다.
      const exists = await admin.storage.from(UPLOAD_BUCKET).createSignedUrl(path, 60)
      if (exists.error || !exists.data?.signedUrl) {
        return json({ ok: false, error: '올린 파일을 찾지 못했습니다. 다시 올려 주세요.' }, 400)
      }
      const fileKind = kindOfPath(path)
      const fallback = fileKind === 'pdf' ? '심평원 진료정보.pdf' : '진료정보 사진.jpg'
      attachments.push({ path, name: normalizeName(rf.name, fallback), kind: fileKind, uploadedAt: nowIso })
    }

    // 링크 1회 잠금 — 먼저 잠그고(동시 제출 차단), 저장이 실패하면 되돌린다.
    // 고객이 STEP 1 동의를 먼저 기록했으면 status='consented' 이므로 둘 다 받는다.
    const prevStatus = row.status === 'consented' ? 'consented' : 'awaiting_customer'
    const lock = await admin
      .from('health_record_requests')
      .update({ status: 'completed', link_used_at: nowIso, request_meta: { ...meta, uploadedAt: nowIso } })
      .eq('id', id)
      .in('status', ['awaiting_customer', 'consented'])
      .select('id')
    if (lock.error) return json({ ok: false, error: '자료 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    if (!Array.isArray(lock.data) || lock.data.length === 0) {
      return json({ ok: false, code: 'LINK_USED', error: '이미 자료가 제출된 링크입니다.' }, 409)
    }

    const ins = await admin
      .from('health_record_requests')
      .insert({
        staff_id: row.staff_id,
        customer_id: row.customer_id,
        customer_name: row.customer_name ?? '',
        provider: 'upload',
        product: `upload:${kind}`,
        status: 'completed',
        consent_at: row.consent_at ?? nowIso,
        request_meta: { kind, files: attachments, source: 'customer-link', consent: true, consentAt: row.consent_at ?? nowIso, linkRequestId: id }
      })
      .select('id')
      .single()
    const uploadId = (ins.data as { id?: string } | null)?.id
    if (ins.error || !uploadId) {
      await admin.from('health_record_requests').update({ status: prevStatus, link_used_at: null, request_meta: meta }).eq('id', id)
      console.error('[hira-upload] upload insert failed', { code: ins.error?.code ?? '' })
      return json({ ok: false, error: '자료 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, 500)
    }
    await admin.from('health_record_requests').update({ request_meta: { ...meta, uploadedAt: nowIso, uploadedRequestId: String(uploadId), signedPaths: signedPathsOf(meta).filter((p) => !seen.has(p)) } }).eq('id', id)
    await notifyStaffSafe(admin, row.staff_id, 'upload', row.customer_name ?? '')
    console.log('[hira-upload] completed', { files: attachments.length })
    return json({ ok: true, files: attachments.length })
  }

  return json({ ok: false, error: '잘못된 요청입니다.' }, 400)
})
