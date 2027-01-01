// SJ INVEST — 고객이 링크로 올린 진료 자료의 30일 보관 기간이 지나면 파일을 지운다 (expire-customer-uploads)
//
// 매일 pg_cron(sj-expire-customer-uploads)이 x-cron-secret 과 함께 부른다.
// 저장소 파일은 SQL 로 지울 수 없어 엣지 함수가 Storage API 로 지운다.
// Vault 비밀값(board_cron_secret)으로 보호한다. 로그에는 개수만 남긴다.
// Deploy: main 에 합치면 supabase-deploy.yml 이 올린다.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { expireCustomerUploads } from './expire.ts'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !service) return json({ ok: false, error: 'not configured' }, 500)
  const admin = createClient(url, service, { auth: { persistSession: false } })

  const { data: okAuth } = await admin.rpc('check_cron_secret', { s: req.headers.get('x-cron-secret') ?? '' })
  if (okAuth !== true) return json({ ok: false, error: 'unauthorized' }, 401)

  const result = await expireCustomerUploads(admin, Date.now())
  console.log('[expire-customer-uploads]', result)
  return json(result, result.ok ? 200 : 500)
})
