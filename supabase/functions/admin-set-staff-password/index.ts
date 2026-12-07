// SJ INVEST — admin-set-staff-password
//
// 대표·관리자가 직원 비밀번호를 직접 정해 준다 (2026-12-07 대표 지시: 재설정 승인·코드 없이).
//  - 이미 가입한 직원: 그 계정의 비밀번호를 바꾼다 → 직원은 새 비밀번호로 바로 로그인.
//  - 초대만 하고 아직 가입 전인 직원: 계정을 만들어 바로 로그인 가능하게 한다.
//  - 그 번호의 대기/승인된 재설정 요청은 '사용됨'으로 정리한다.
// 입력 POST { loginAccountId?: string, phone?: string, password: string }  (둘 중 하나로 직원 지정)
// 보안: 호출자 JWT 검증 + profiles.role 이 owner/admin 일 때만. 대표·관리자 계정의 비밀번호는 못 바꾼다.
// Secrets: SUPABASE_URL/ANON/SERVICE_ROLE 자동 주입. 이 파일에 비밀 없음.
// deno-lint-ignore-file no-explicit-any
import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

function normalizePhone(input: string): string | null {
  const raw = (input ?? '').replace(/[\s-]/g, '')
  if (!raw) return null
  let n: string
  if (raw.startsWith('+82')) n = '+82' + raw.slice(3).replace(/^0/, '')
  else if (raw.startsWith('82')) n = '+82' + raw.slice(2).replace(/^0/, '')
  else if (raw.startsWith('010')) n = '+82' + raw.slice(1)
  else if (raw.startsWith('10') && (raw.length === 9 || raw.length === 10)) n = '+82' + raw
  else return null
  return /^\+8210\d{7,8}$/.test(n) ? n : null
}

function passwordError(pw: string, phone: string): string | null {
  if (typeof pw !== 'string' || pw.length < 8) return '비밀번호는 8자 이상이어야 합니다.'
  if (pw.length > 72) return '비밀번호는 72자 이하여야 합니다.'
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return '비밀번호에는 영문과 숫자를 함께 넣어 주세요.'
  if (pw.toLowerCase() === `sjos${phone.slice(-4)}`) return '너무 쉬운 비밀번호입니다. 다른 비밀번호를 정해 주세요.'
  return null
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, message: '잘못된 요청입니다.' }, 405)

  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!su || !anonKey || !serviceKey) return json({ ok: false, message: '서버 설정 오류입니다.' }, 500)

  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const caller = createClient(su, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } })
  const uid = (await caller.auth.getUser()).data?.user?.id
  if (!uid) return json({ ok: false, message: '로그인 후 사용할 수 있습니다.' }, 401)

  const admin = createClient(su, serviceKey, { auth: { persistSession: false } })
  const { data: me } = await admin.from('profiles').select('role, status').eq('id', uid).maybeSingle()
  if ((me?.role !== 'owner' && me?.role !== 'admin') || me?.status !== 'active') {
    return json({ ok: false, message: '대표·관리자만 비밀번호를 정할 수 있습니다.' }, 403)
  }

  let body: any
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, message: '잘못된 요청입니다.' }, 400)
  }

  try {
    // 직원 찾기 (명부 id 또는 전화번호)
    let acct: any = null
    if (typeof body?.loginAccountId === 'string' && body.loginAccountId) {
      const { data } = await admin.from('staff_login_accounts').select('*').eq('id', body.loginAccountId).maybeSingle()
      acct = data
    } else {
      const phone = normalizePhone(String(body?.phone ?? ''))
      if (!phone) return json({ ok: false, message: '직원을 찾을 수 없습니다.' }, 400)
      const { data } = await admin.from('staff_login_accounts').select('*').eq('normalized_phone', phone).maybeSingle()
      acct = data
    }
    if (!acct) return json({ ok: false, message: '직원 명부에서 찾을 수 없습니다.' }, 404)
    if (acct.role === 'owner' || acct.role === 'admin') {
      return json({ ok: false, message: '대표·관리자 계정의 비밀번호는 여기서 바꿀 수 없습니다.' }, 403)
    }
    const phone: string = acct.normalized_phone
    const pwErr = passwordError(String(body?.password ?? ''), phone)
    if (pwErr) return json({ ok: false, message: pwErr }, 400)
    const password = String(body.password)
    const now = new Date().toISOString()

    if (acct.profile_id) {
      // 이미 가입한 직원 — 비밀번호만 바꾼다
      const { error } = await admin.auth.admin.updateUserById(acct.profile_id, { password })
      if (error) return json({ ok: false, message: '비밀번호 변경에 실패했습니다.' })
      await admin.from('staff_login_accounts').update({ password_status: 'set', updated_at: now }).eq('id', acct.id)
    } else {
      // 아직 가입 전 — 계정을 만들어 바로 로그인 가능하게
      let userId: string | null = null
      const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
      const bare = phone.replace('+', '')
      const existing = list?.users?.find((u: any) => u.phone === bare || u.phone === phone)
      if (existing) {
        const { error } = await admin.auth.admin.updateUserById(existing.id, { password, phone_confirm: true })
        if (error) return json({ ok: false, message: '비밀번호 설정에 실패했습니다.' })
        userId = existing.id
      } else {
        const { data: created, error } = await admin.auth.admin.createUser({ phone, password, phone_confirm: true })
        if (error || !created?.user?.id) return json({ ok: false, message: '계정 생성에 실패했습니다.' })
        userId = created.user.id
      }
      await admin.from('profiles').upsert({ id: userId, name: acct.name, role: acct.role ?? 'fc', phone, team_id: acct.team_id ?? null, status: acct.status === 'active' ? 'active' : 'inactive' })
      await admin.from('staff_login_accounts').update({ password_status: 'set', profile_id: userId, updated_at: now }).eq('id', acct.id)
    }

    // 이 번호의 남은 재설정 요청 정리
    await admin.from('password_reset_requests').update({ status: 'used' }).eq('normalized_phone', phone).in('status', ['pending', 'approved'])

    return json({ ok: true, name: acct.name, message: `${acct.name}님 비밀번호를 정했습니다. 직원에게 전달해 주세요.` })
  } catch (e) {
    console.error('admin-set-staff-password failed:', (e as Error)?.name ?? 'error')
    return json({ ok: false, message: '처리 중 오류가 발생했습니다.' }, 500)
  }
})
