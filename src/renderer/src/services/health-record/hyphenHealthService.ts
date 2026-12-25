import {
  getFunctionsBaseUrl,
  getSupabaseAnonKey,
  getSupabaseClient,
  initSupabaseClient
} from '@renderer/services/commercial/supabaseClient'

/**
 * 하이픈(Hyphen) TR슬림 간편인증 — 고객 공개 링크 `hyphen-health-public` 엣지 함수 클라이언트.
 *
 * 설계사(로그인): createHyphenHealthLink → 24시간 1회용 링크 발급.
 * 고객(비로그인 · anon): hyphenInfo → hyphenConsent → hyphenStart → hyphenConfirm.
 * 공개 호출은 이 기기의 데모 모드(sj_demo_mode)와 무관하게 { ignoreDemo: true } 로 실서버를 찾는다.
 * 성명·주민번호·휴대폰은 이 함수를 거쳐 서버로 가는 것 외에 어디에도 저장하지 않는다(브라우저 메모리만).
 */

export interface CreateHyphenLinkResult {
  ok: boolean
  requestId?: string
  url?: string
  expiresAt?: string
  periodMonths?: number
  error?: string
  disabled?: boolean
}

export interface HyphenInfoResult {
  ok: boolean
  customerName?: string
  periodMonths?: number
  expiresAt?: string
  configured?: boolean
  error?: string
  code?: string
}

export interface HyphenConsentResult {
  ok: boolean
  consentAt?: string
  alreadyConsented?: boolean
  customerName?: string
  error?: string
  code?: string
}

export interface HyphenStartInput {
  r: string
  t: string
  name: string
  ssn1: string
  ssn2: string
  mobileNo: string
  step: string
}

export interface HyphenStartResult {
  ok: boolean
  /** true 면 1차 응답에 진료내역이 바로 와서 저장까지 끝났다(확인 단계 불필요). */
  done?: boolean
  count?: number
  dxCount?: number
  stepData?: string
  error?: string
  code?: string
}

export interface HyphenConfirmResult {
  ok: boolean
  requestId?: string
  count?: number
  dxCount?: number
  error?: string
  code?: string
}

async function staffBearer(): Promise<string | undefined> {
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

/** 설계사: 고객용 간편인증 링크 발급(24시간 1회용). */
export async function createHyphenHealthLink(input: {
  customerId?: string
  customerName: string
  appOrigin: string
  periodMonths?: number
}): Promise<CreateHyphenLinkResult> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const token = (await staffBearer()) ?? anon
    const res = await fetch(`${base}/hyphen-health-public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ mode: 'invite', ...input })
    })
    if (res.status === 404) {
      return { ok: false, disabled: true, error: '고객 간편인증 서버(엣지함수)가 아직 배포되지 않았습니다.' }
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    return {
      ok: Boolean(data.ok),
      requestId: data.requestId as string | undefined,
      url: data.url as string | undefined,
      expiresAt: data.expiresAt as string | undefined,
      periodMonths: typeof data.periodMonths === 'number' ? data.periodMonths : undefined,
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
    const res = await fetch(`${base}/hyphen-health-public`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
      body: JSON.stringify(payload)
    })
    if (res.status === 404) {
      return { ok: false, error: '간편인증 서버(엣지함수)가 아직 배포되지 않았습니다. 담당 설계사에게 문의해 주세요.' }
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    return { ...data, ok: Boolean(data.ok) }
  } catch {
    return { ok: false, code: 'NETWORK', error: '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' }
  }
}

/** 고객: 링크 유효 확인 + 고객명·조회기간·설정 여부. */
export async function hyphenInfo(r: string, t: string): Promise<HyphenInfoResult> {
  const data = await publicCall({ mode: 'info', r, t })
  return {
    ok: data.ok,
    customerName: data.customerName as string | undefined,
    periodMonths: typeof data.periodMonths === 'number' ? data.periodMonths : undefined,
    expiresAt: data.expiresAt as string | undefined,
    configured: typeof data.configured === 'boolean' ? data.configured : undefined,
    error: data.error as string | undefined,
    code: data.code as string | undefined
  }
}

/** 고객: STEP 1 동의 체크 즉시 서버에 기록(멱등) → 담당 설계사 실시간 알림. */
export async function hyphenConsent(r: string, t: string): Promise<HyphenConsentResult> {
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

/** 고객: STEP 2 [인증 요청] — 하이픈 1차 호출. 고객이 휴대폰에서 승인할 때까지 응답이 오지 않는다. */
export async function hyphenStart(input: HyphenStartInput): Promise<HyphenStartResult> {
  const data = await publicCall({ mode: 'start', ...input })
  return {
    ok: data.ok,
    done: data.done === true,
    count: typeof data.count === 'number' ? data.count : undefined,
    dxCount: typeof data.dxCount === 'number' ? data.dxCount : undefined,
    stepData: typeof data.stepData === 'string' ? data.stepData : undefined,
    error: data.error as string | undefined,
    code: data.code as string | undefined
  }
}

export interface HyphenSmsInput {
  r: string
  t: string
  name: string
  ssn1: string
  ssn2: string
  mobileNo: string
  /** 하이픈 mobileCo 코드 — SK/SM/KT/KM/LG/LM */
  carrier: string
}

export interface HyphenSmsResult {
  ok: boolean
  /** 다음 단계 — 'captcha'(보안문자 입력) 또는 'sms'(문자 인증번호 입력). */
  next?: 'captcha' | 'sms'
  /** 보안문자 이미지(data:image/...;base64) — 화면에만 쓰고 저장하지 않는다. */
  captchaImage?: string
  /** true 면 응답에 진료내역이 바로 와서 저장까지 끝났다. */
  done?: boolean
  requestId?: string
  count?: number
  dxCount?: number
  error?: string
  code?: string
}

function smsInputPayload(input: HyphenSmsInput): Record<string, unknown> {
  return {
    r: input.r,
    t: input.t,
    authMethod: 'sms',
    name: input.name,
    ssn1: input.ssn1,
    ssn2: input.ssn2,
    mobileNo: input.mobileNo,
    mobileCo: input.carrier
  }
}

function smsResultOf(data: Record<string, unknown>): HyphenSmsResult {
  const next = data.next === 'captcha' || data.next === 'sms' ? data.next : undefined
  return {
    ok: Boolean(data.ok),
    next,
    captchaImage: typeof data.captchaImage === 'string' ? data.captchaImage : undefined,
    done: data.done === true,
    requestId: typeof data.requestId === 'string' ? data.requestId : undefined,
    count: typeof data.count === 'number' ? data.count : undefined,
    dxCount: typeof data.dxCount === 'number' ? data.dxCount : undefined,
    error: data.error as string | undefined,
    code: data.code as string | undefined
  }
}

/** 고객: 문자(SMS) 인증 요청 — 하이픈 SMS 1차(step 'captcha'). 보안문자 이미지 또는 'sms'(문자 발송됨)를 돌려준다. */
export async function hyphenSmsStart(input: HyphenSmsInput): Promise<HyphenSmsResult> {
  const data = await publicCall({ mode: 'sms-start', ...smsInputPayload(input) })
  return smsResultOf(data)
}

/** 고객: 문자인증 확인 — 보안문자(phase captcha) 또는 문자 인증번호(phase sms)를 보낸다. */
export async function hyphenSmsConfirm(input: HyphenSmsInput & { input: string }): Promise<HyphenSmsResult> {
  const { input: codeInput, ...rest } = input
  const data = await publicCall({ mode: 'sms-confirm', ...smsInputPayload(rest), input: codeInput })
  return smsResultOf(data)
}

/** 고객: 보안문자 새로고침 — 저장된 보안문자 세션으로 새 이미지를 받는다. */
export async function hyphenSmsRefresh(input: HyphenSmsInput): Promise<HyphenSmsResult> {
  const data = await publicCall({ mode: 'sms-refresh', ...smsInputPayload(input) })
  return smsResultOf(data)
}

/** 고객: STEP 3 [확인했어요] — 하이픈 2차 호출(승인 확인 → 진료내역 정규화·저장). */
export async function hyphenConfirm(input: HyphenStartInput & { stepData?: string }): Promise<HyphenConfirmResult> {
  const { stepData, ...rest } = input
  const data = await publicCall({ mode: 'confirm', ...rest, ...(stepData ? { step_data: stepData } : {}) })
  return {
    ok: data.ok,
    requestId: data.requestId as string | undefined,
    count: typeof data.count === 'number' ? data.count : undefined,
    dxCount: typeof data.dxCount === 'number' ? data.dxCount : undefined,
    error: data.error as string | undefined,
    code: data.code as string | undefined
  }
}
