// SJ INVEST — 증권 보관함 → 면책 등록 브리지 (policy-exemption-register)
//
// 총무·대표·관리자가 증권 보관함에서 [면책 분석]을 누르면, 앱이 claim-expert로
// 판독한 담보별 면책기간을 이 함수에 넘긴다. 함수는 '그 고객의 담당 FC' 앞으로
// policy_exemptions에 등록한다(service_role). 이후 기존 cron(sj-exemption-alerts)이
// D-7/도래 알림을 담당 FC·고객에게 자동 발송한다.
//
// 보안: 로그인 + 역할(owner/admin/back-office)만 허용. staff_id는 서버가 고객의
// owner_staff_id로 강제하므로 호출자가 FC를 임의 지정할 수 없다.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

interface ItemIn {
  coverage?: unknown
  waitingDays?: unknown
  waitingRule?: unknown
  basis?: unknown
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
  const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const authHeader = req.headers.get('Authorization') ?? ''
  if (!SUPABASE_URL || !SERVICE || !authHeader) return json({ ok: false, error: 'not configured' }, 500)

  // 1) 호출자 신원·역할 확인 (anon 클라이언트 + 사용자 JWT)
  const asUser = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: authHeader } } })
  const { data: userData } = await asUser.auth.getUser()
  const uid = userData?.user?.id
  if (!uid) return json({ ok: false, error: '로그인이 필요합니다.' }, 401)

  const admin = createClient(SUPABASE_URL, SERVICE)
  const { data: prof } = await admin.from('profiles').select('role').eq('id', uid).maybeSingle()
  const role = (prof?.role as string | null) ?? ''
  if (!['owner', 'admin', 'back-office'].includes(role)) {
    return json({ ok: false, error: '권한이 없습니다. (총무·관리자만)' }, 403)
  }

  // 2) 입력 파싱
  let body: { customerId?: unknown; startDate?: unknown; insurer?: unknown; productName?: unknown; items?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: '잘못된 요청입니다.' }, 400)
  }
  const customerId = typeof body.customerId === 'string' ? body.customerId : ''
  const startDate = typeof body.startDate === 'string' ? body.startDate : ''
  const insurer = typeof body.insurer === 'string' ? body.insurer : null
  const productName = typeof body.productName === 'string' ? body.productName : null
  const itemsIn = Array.isArray(body.items) ? (body.items as ItemIn[]) : []
  if (!customerId) return json({ ok: false, error: '고객 정보가 없습니다.' }, 400)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return json({ ok: false, error: '보장개시일(YYYY-MM-DD)이 필요합니다.' }, 400)

  const items = itemsIn
    .map((it) => ({
      coverage: String(it.coverage ?? '').trim(),
      waitingDays: Math.max(0, Math.min(3650, Math.round(Number(it.waitingDays) || 0))),
      waitingRule: String(it.waitingRule ?? ''),
      basis: it.basis === 'policy' ? 'policy' : 'standard'
    }))
    .filter((it) => it.coverage && it.waitingDays > 0)
  if (items.length === 0) return json({ ok: false, error: '등록할 면책 담보가 없습니다.' }, 400)

  // 3) 담당 FC 조회 — staff_id는 서버가 강제
  const { data: cust } = await admin.from('customers').select('owner_staff_id, name').eq('id', customerId).maybeSingle()
  const fcId = (cust?.owner_staff_id as string | null) ?? null
  if (!fcId) return json({ ok: false, error: '고객의 담당 FC가 지정되어 있지 않습니다.' }, 400)

  // 4) 같은 고객·보험사·보장개시일의 기존 AI 등록은 지우고 새로 넣는다(재분석 시 중복 방지).
  await admin
    .from('policy_exemptions')
    .delete()
    .eq('customer_id', customerId)
    .eq('staff_id', fcId)
    .eq('start_date', startDate)
    .eq('source', 'ai')
    .eq('insurer', insurer ?? '')

  const rows = items.map((it) => ({
    customer_id: customerId,
    staff_id: fcId,
    insurer: insurer ?? '보험사 미상',
    product_name: productName,
    coverage: it.coverage,
    start_date: startDate,
    waiting_days: it.waitingDays,
    memo: [it.basis === 'policy' ? '증권 기재' : '표준 기준', it.waitingRule].filter(Boolean).join(' — ').slice(0, 300) || null,
    source: 'ai'
  }))
  const { error } = await admin.from('policy_exemptions').insert(rows)
  if (error) return json({ ok: false, error: '면책 등록에 실패했습니다.' }, 500)

  return json({ ok: true, count: rows.length, fcId })
})
