// SJ INVEST — OTP 수신 엔드포인트 (otp-ingest)
//
// 폰 포워더 앱(안드로이드) 또는 아이폰 '단축어'가 보험사 인증문자를 여기로 POST 한다.
// 인증: 로그인 JWT 대신 '기기 토큰'(otp_devices.token). verify_jwt=false 로 배포.
//
// 입력: { token, code?, text?/raw?, insurer?, sender? }
//   - code 가 있으면 그대로 사용(안드로이드 앱이 이미 추출한 경우).
//   - code 가 없고 text/raw 가 있으면 서버가 '인증번호' 류에서 추출(아이폰 단축어용).
// 출력: { ok: true, code } | { ok: false, error }
//
// 서버 쓰기는 service_role 로 수행(RLS 우회). 토큰이 유효한 활성 기기여야 저장된다.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-device-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// 안드로이드 앱(Otp.kt)과 동일한 추출 규칙 — '인증번호/인증코드/OTP' 인접 숫자만, 최근·6자리 우선.
const INSURERS = [
  '삼성화재금융서비스', '삼성화재', '현대해상', 'DB손해보험', 'KB손해보험', '메리츠', '흥국',
  '롯데손해보험', '한화손해보험', 'NH농협손해보험', 'NH농협', 'MG손해보험', '하나손해보험',
  'AXA', '캐롯', '삼성생명', '한화생명', '교보생명', '라이나'
]

function extractCode(body: string): string | null {
  // 1) 엄격: '인증번호/인증코드/OTP' 인접 숫자 (화면 전체 오탐 방지용)
  const cands: string[] = []
  const after = /(?:인증\s*번호|인증\s*코드|인증\s*확인\s*번호|OTP|verification(?:\s*code)?)\D{0,8}(\d{4,8})/gi
  const before = /(\d{4,8})[^0-9\n]{0,16}?인증\s*(?:번호|코드)/gi
  let m: RegExpExecArray | null
  while ((m = after.exec(body)) !== null) cands.push(m[1])
  while ((m = before.exec(body)) !== null) cands.push(m[1])
  if (cands.length > 0) {
    const six = cands.filter((x) => x.length === 6)
    return six.length ? six[six.length - 1] : cands[cands.length - 1]
  }
  // 2) 관대(단일 문자 전용): 인증류 단어가 있으면 6자리 우선, 없으면 숫자 중 택1.
  //    아이폰 단축어는 문자 1건만 보내므로 안전. (화면 전체 스캔이 아님)
  if (/인증|otp|코드|보안|승인|본인확인|verification/i.test(body)) {
    const all = body.match(/\d{4,8}/g) ?? []
    const six = all.filter((x) => x.length === 6)
    if (six.length) return six[six.length - 1]
    if (all.length) return all[all.length - 1]
  }
  return null
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !serviceKey) return json({ ok: false, error: 'server not configured' }, 503)

  let body: { token?: unknown; code?: unknown; text?: unknown; insurer?: unknown; sender?: unknown; raw?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'bad request' }, 400)
  }

  // 토큰: 바디 또는 헤더(x-device-token) 허용
  const token = String(body.token ?? req.headers.get('x-device-token') ?? '').trim()
  if (!token) return json({ ok: false, error: 'missing token' }, 401)

  const rawText = body.raw != null ? String(body.raw) : body.text != null ? String(body.text) : ''

  // code 가 오면 그대로, 없으면 원문에서 서버가 추출
  let code = String(body.code ?? '').replace(/\s+/g, '').trim()
  if (!code && rawText) code = extractCode(rawText) ?? ''

  // [진단] 단축어가 실제로 보낸 내용 확인용 (문제 해결 후 제거 예정)
  console.log(`otp-ingest keys=${Object.keys(body).join(',')} textLen=${rawText.length} text="${rawText.slice(0, 120)}" code="${code}"`)

  if (!code || code.length < 4 || code.length > 8 || !/^\d+$/.test(code)) {
    return json({ ok: false, error: 'no code', textLen: rawText.length }, 200)
  }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })

  // 기기 토큰 → FC 식별
  const { data: device } = await admin
    .from('otp_devices')
    .select('id, staff_id, active')
    .eq('token', token)
    .maybeSingle()
  if (!device || !(device as { active?: boolean }).active) return json({ ok: false, error: 'unknown device' }, 403)

  const staffId = (device as { staff_id: string }).staff_id

  const insurer = body.insurer != null
    ? String(body.insurer).slice(0, 40)
    : rawText ? (INSURERS.find((i) => rawText.includes(i)) ?? null) : null
  const sender = body.sender != null ? String(body.sender).slice(0, 40) : (rawText ? '문자' : null)
  const raw = rawText ? rawText.slice(0, 500) : null

  const { error } = await admin.from('otp_codes').insert({
    staff_id: staffId,
    code: code.slice(0, 12),
    insurer,
    sender,
    raw
  })
  if (error) return json({ ok: false, error: 'save failed' }, 502)

  await admin.from('otp_devices').update({ last_used_at: new Date().toISOString() }).eq('id', (device as { id: string }).id)

  return json({ ok: true, code })
})
