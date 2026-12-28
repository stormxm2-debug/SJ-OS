import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'

/**
 * 로그인한 직원(FC) 프로필의 전화번호 — ③ 보험금 청구 Step 1 '담당자(FC) 연락처' 자동 채움.
 *
 * `public.profiles.phone` 을 세션 id 로 한 건만 읽는다(RLS 로 본인 행만 조회).
 * 데모 모드·오프라인·권한 없음·번호 미등록이면 빈 문자열을 돌려주고 화면은 직접 입력을 그대로 허용한다
 * (실패해도 절대 던지지 않는다 — PolicyCoverPage 의 '내 연락처' 조회와 같은 방식).
 */
type ProfilePhoneClient = {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: string) => {
        maybeSingle: () => Promise<{ data: { phone?: string | null } | null }>
      }
    }
  }
}

export async function fetchMyStaffPhone(staffId: string | null | undefined): Promise<string> {
  const id = String(staffId ?? '').trim()
  if (!id) return ''
  try {
    await initSupabaseClient()
    const client = getSupabaseClient() as unknown as ProfilePhoneClient | null
    if (!client) return ''
    const { data } = await client.from('profiles').select('phone').eq('id', id).maybeSingle()
    return String(data?.phone ?? '').trim()
  } catch {
    return ''
  }
}
