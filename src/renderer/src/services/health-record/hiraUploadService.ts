import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import type { HiraUploadKind } from './hiraUploadLink'

/**
 * 고객용 '0원 · 10초 심평원 PDF 업로드 링크' — health-upload-public 엣지 함수 클라이언트.
 *
 * 설계사(로그인): createHiraUploadLink → 24시간 1회용 링크 발급.
 * 고객(비로그인 · anon): hiraUploadInfo → hiraUploadSign(서명 업로드 경로) → uploadHiraFileToSignedUrl → hiraUploadComplete.
 * 파일 내용·생년월일은 이 모듈을 거쳐 서버로 가지 않는다(파일은 서명된 저장소 경로로만 올라간다).
 */

export interface CreateHiraUploadLinkResult {
  ok: boolean
  requestId?: string
  url?: string
  expiresAt?: string
  error?: string
  disabled?: boolean
}

export interface HiraUploadInfoResult {
  ok: boolean
  customerName?: string
  kind?: HiraUploadKind
  expiresAt?: string
  error?: string
  code?: string
}

export interface HiraSignUpload {
  path: string
  token: string
  name: string
  contentType: string
}

async function staffBearer(): Promise<string | undefined> {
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

/** 설계사: 고객용 업로드 링크 발급(24시간 1회용). */
export async function createHiraUploadLink(input: {
  customerId?: string
  customerName: string
  kind: HiraUploadKind
  appOrigin: string
}): Promise<CreateHiraUploadLinkResult> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const token = (await staffBearer()) ?? anon
    const res = await fetch(`${base}/health-upload-public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ mode: 'invite', ...input })
    })
    if (res.status === 404) {
      return { ok: false, disabled: true, error: '고객 업로드 서버(엣지함수)가 아직 배포되지 않았습니다.' }
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    return {
      ok: Boolean(data.ok),
      requestId: data.requestId as string | undefined,
      url: data.url as string | undefined,
      expiresAt: data.expiresAt as string | undefined,
      error: data.error as string | undefined
    }
  } catch {
    return { ok: false, error: '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' }
  }
}

async function publicCall(payload: Record<string, unknown>): Promise<Record<string, unknown> & { ok: boolean }> {
  // 고객 공개 링크는 이 기기의 데모 모드(sj_demo_mode)와 무관하게 실제 서버로 보낸다.
  const base = getFunctionsBaseUrl({ ignoreDemo: true })
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '연결 설정이 없습니다.' }
  try {
    const res = await fetch(`${base}/health-upload-public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
      body: JSON.stringify(payload)
    })
    if (res.status === 404) return { ok: false, error: '업로드 서버(엣지함수)가 아직 배포되지 않았습니다. 담당 설계사에게 문의해 주세요.' }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    return { ...data, ok: Boolean(data.ok) }
  } catch {
    return { ok: false, error: '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' }
  }
}

/** 고객: 링크 유효 확인 + 고객명·자료 종류. */
export async function hiraUploadInfo(r: string, t: string): Promise<HiraUploadInfoResult> {
  const data = await publicCall({ mode: 'info', r, t })
  return {
    ok: data.ok,
    customerName: data.customerName as string | undefined,
    kind: data.kind as HiraUploadKind | undefined,
    expiresAt: data.expiresAt as string | undefined,
    error: data.error as string | undefined,
    code: data.code as string | undefined
  }
}

export interface HiraConsentResult {
  ok: boolean
  consentAt?: string
  alreadyConsented?: boolean
  customerName?: string
  error?: string
  code?: string
}

/** 고객: STEP 1 동의 체크 즉시 서버에 기록(멱등) → 링크 주인 설계사에게 실시간 알림. */
export async function hiraUploadConsent(r: string, t: string): Promise<HiraConsentResult> {
  const data = await publicCall({ mode: 'consent', r, t })
  return {
    ok: data.ok,
    consentAt: data.consentAt as string | undefined,
    alreadyConsented: Boolean(data.alreadyConsented),
    customerName: data.customerName as string | undefined,
    error: data.error as string | undefined,
    code: data.code as string | undefined
  }
}

/** 고객: 파일마다 서명 업로드 경로·토큰 발급. */
export async function hiraUploadSign(
  r: string,
  t: string,
  files: { name: string; size: number; contentType: string }[]
): Promise<{ ok: boolean; uploads?: HiraSignUpload[]; error?: string; code?: string }> {
  const data = await publicCall({ mode: 'sign', r, t, files })
  const raw = Array.isArray(data.uploads) ? (data.uploads as Record<string, unknown>[]) : null
  const uploads = raw?.map((u) => ({
    path: String(u.path ?? ''),
    token: String(u.token ?? ''),
    name: String(u.name ?? ''),
    contentType: String(u.contentType ?? '')
  }))
  return { ok: data.ok && Boolean(uploads && uploads.length === files.length), uploads: uploads ?? undefined, error: data.error as string | undefined, code: data.code as string | undefined }
}

/** 고객: 서명된 경로로 파일 하나 올리기(브라우저 → 저장소 직접). */
export async function uploadHiraFileToSignedUrl(path: string, token: string, file: File, contentType: string): Promise<{ ok: boolean; error?: string }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = (await initSupabaseClient({ ignoreDemo: true })) as any
  if (!client?.storage) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const body = file.type === contentType ? file : new File([file], file.name, { type: contentType })
    const { error } = await client.storage.from('customer-files').uploadToSignedUrl(path, token, body, { contentType, upsert: false })
    if (error) return { ok: false, error: '파일을 올리지 못했어요. 잠시 후 다시 시도해 주세요.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '파일을 올리지 못했어요. 잠시 후 다시 시도해 주세요.' }
  }
}

/** 고객: 업로드 완료 알림 → 설계사 「올린 자료」로 저장(동의 기록 포함). */
export async function hiraUploadComplete(
  r: string,
  t: string,
  files: { path: string; name: string }[]
): Promise<{ ok: boolean; files?: number; error?: string; code?: string }> {
  const data = await publicCall({ mode: 'complete', r, t, consent: true, files })
  return { ok: data.ok, files: typeof data.files === 'number' ? data.files : undefined, error: data.error as string | undefined, code: data.code as string | undefined }
}
