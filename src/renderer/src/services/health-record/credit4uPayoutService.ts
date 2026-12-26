import {
  getFunctionsBaseUrl,
  getSupabaseAnonKey,
  getSupabaseClient,
  initSupabaseClient
} from '@renderer/services/commercial/supabaseClient'
import type { Credit4uPayoutRecord } from './credit4uPayoutMatcher'

/**
 * 실손형 보장 지급 자동 대조 — 엣지 함수 `hyphen-credit4u-payout` 클라이언트.
 *
 * ★ 고객의 내보험다보여 아이디·비밀번호는 이 요청 본문으로만 보내고 어디에도 저장·기록하지 않는다
 *   (브라우저 저장소·콘솔·URL 금지). 호출한 화면(DesignManagerBoard)이 제출 직후 입력값을 비운다.
 */

export interface Credit4uPayoutLookupResult {
  ok: boolean
  payouts?: Credit4uPayoutRecord[]
  entryCount?: number
  detailCount?: number
  /** HYPHEN_USE_TESTBED 시험 모드 응답이면 true — 실제 지급내역이 아니다 */
  testbed?: boolean
  error?: string
  code?: string
  /** 엣지 함수가 아직 배포되지 않음(404) */
  disabled?: boolean
}

async function staffBearer(anon: string): Promise<string> {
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

export async function fetchCredit4uPayout(input: {
  userId: string
  userPw: string
}): Promise<Credit4uPayoutLookupResult> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const token = await staffBearer(anon)
    const res = await fetch(`${base}/hyphen-credit4u-payout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ userId: input.userId, userPw: input.userPw })
    })
    if (res.status === 404) {
      return { ok: false, disabled: true, error: '실손 지급 대조 서버(엣지함수)가 아직 배포되지 않았습니다.' }
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    if (!data.ok) {
      return {
        ok: false,
        code: typeof data.code === 'string' ? data.code : undefined,
        error: typeof data.error === 'string' && data.error ? data.error : '실손 지급내역을 조회하지 못했습니다.'
      }
    }
    return {
      ok: true,
      payouts: Array.isArray(data.payouts) ? (data.payouts as Credit4uPayoutRecord[]) : [],
      entryCount: typeof data.entryCount === 'number' ? data.entryCount : undefined,
      detailCount: typeof data.detailCount === 'number' ? data.detailCount : undefined,
      testbed: data.testbed === true
    }
  } catch {
    return { ok: false, error: '서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 내보험다보여 아이디 찾기(in0017000779) · 비밀번호 찾기(in0017000780)
//  같은 엣지 함수(hyphen-credit4u-payout)에 action:'find_id' | 'find_pw' 로 단계별 요청을 보낸다.
//  단계 사이 값(step_data · proxy · userTrNo)은 화면 메모리에서만 다음 요청으로 이어 보낸다(저장 없음).
//  성명·생년월일·휴대폰번호·비밀번호·보안문자/인증번호는 이 요청 본문으로만 나가고 어디에도 남기지 않는다.
// ─────────────────────────────────────────────────────────────────────────────

export type Credit4uRecoveryAction = 'find_id' | 'find_pw'
export type Credit4uRecoveryStep = 'init' | 'captcha' | 'sms' | 'change'
export type Credit4uRecoveryNext = 'captcha' | 'sms' | 'change' | 'done'

export interface Credit4uRecoveryRequestInput {
  action: Credit4uRecoveryAction
  step: Credit4uRecoveryStep
  userName: string
  birth: string
  gender: string
  mobileCo: string
  authType: 'mobile' | 'app'
  mobileNo?: string
  sendMethod?: 'mobile' | 'email'
  /** 이전 단계 응답의 data.step_data 그대로 */
  step_data?: string
  /** 보안문자 숫자 / 인증번호 */
  step_input?: string
  /** 이전 단계 응답의 data.proxy 그대로 */
  proxy?: string
  /** 이전 단계 응답의 userTrNo(거래고유번호 헤더 재사용) */
  userTrNo?: string
  /** 비밀번호 찾기: 사용자 아이디(sms·change 단계) */
  userId?: string
  /** 비밀번호 찾기: 임시비밀번호(change 단계) */
  tmpPw?: string
  /** 비밀번호 찾기: 새 비밀번호(change 단계) */
  userPw?: string
}

export interface Credit4uRecoveryResult {
  ok: boolean
  action?: Credit4uRecoveryAction
  step?: Credit4uRecoveryStep
  next?: Credit4uRecoveryNext
  stepData?: string
  proxy?: string
  captchaImage?: string
  userTrNo?: string
  /** 아이디 찾기 최종 응답에 아이디가 함께 온 경우(없으면 문자·이메일로 받은 아이디를 입력) */
  foundId?: string
  message?: string
  testbed?: boolean
  error?: string
  code?: string
  errCd?: string
  /** 엣지 함수가 아직 배포되지 않음(404) */
  disabled?: boolean
}

const strOrUndef = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export async function callCredit4uRecovery(input: Credit4uRecoveryRequestInput): Promise<Credit4uRecoveryResult> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const token = await staffBearer(anon)
    const res = await fetch(`${base}/hyphen-credit4u-payout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
      body: JSON.stringify(input)
    })
    if (res.status === 404) {
      return { ok: false, disabled: true, error: '아이디·비밀번호 찾기 서버(엣지함수)가 아직 배포되지 않았습니다.' }
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) return { ok: false, error: `요청 실패 (HTTP ${res.status})` }
    if (!data.ok) {
      return {
        ok: false,
        code: strOrUndef(data.code),
        errCd: strOrUndef(data.errCd),
        error: strOrUndef(data.error) || '요청을 처리하지 못했습니다.',
        // 보안문자 오답 등 — 새 문제가 같이 왔을 때만
        captchaImage: strOrUndef(data.captchaImage),
        stepData: strOrUndef(data.stepData),
        proxy: strOrUndef(data.proxy),
        userTrNo: strOrUndef(data.userTrNo)
      }
    }
    return {
      ok: true,
      action: data.action === 'find_id' || data.action === 'find_pw' ? data.action : undefined,
      step: data.step === 'init' || data.step === 'captcha' || data.step === 'sms' || data.step === 'change' ? data.step : undefined,
      next: data.next === 'captcha' || data.next === 'sms' || data.next === 'change' || data.next === 'done' ? data.next : undefined,
      stepData: strOrUndef(data.stepData),
      proxy: strOrUndef(data.proxy),
      captchaImage: strOrUndef(data.captchaImage),
      userTrNo: strOrUndef(data.userTrNo),
      foundId: strOrUndef(data.foundId),
      message: strOrUndef(data.message),
      testbed: data.testbed === true
    }
  } catch {
    return { ok: false, error: '서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  }
}
