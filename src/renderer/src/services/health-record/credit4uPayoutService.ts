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
