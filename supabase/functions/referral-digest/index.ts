// SJ INVEST — 소개/갱신 임박 FC 푸시 다이제스트 (referral-digest)
//
// 매일 pg_cron(sj-referral-digest)이 x-cron-secret 과 함께 호출한다.
// 자사 증권의 생애주기(증권전달·면책종료·완납·갱신·가입기념일)에서 오늘~+3일 안에
// 챙길(대기중) 소개/갱신 기회를 FC별로 세어, 그 FC에게 하루 1번 디제스트 푸시를 보낸다.
// 처리됨/보류(referral_actions)는 제외한다. verify_jwt=false + Vault 비밀값으로 보호.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

type Sub = { id: string; endpoint: string; p256dh: string; auth: string }

function kstToday(): string {
  // en-CA → YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}
function dday(due: string, today: string): number {
  return Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000)
}
function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function nextAnniversary(policyDate: string, today: string): string | null {
  const base = new Date(policyDate + 'T00:00:00Z')
  if (Number.isNaN(base.getTime())) return null
  const floor = addDays(today, -1)
  let years = Math.max(1, Number(floor.slice(0, 4)) - base.getUTCFullYear())
  for (let i = 0; i < 120; i++) {
    const cand = new Date(base)
    cand.setUTCFullYear(base.getUTCFullYear() + years)
    const s = cand.toISOString().slice(0, 10)
    if (s >= floor) return s
    years++
  }
  return null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)

  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const pub = Deno.env.get('VAPID_PUBLIC_KEY')
  const priv = Deno.env.get('VAPID_PRIVATE_KEY')
  const subject = Deno.env.get('VAPID_SUBJECT') ?? 'https://sj-invest.pages.dev'
  if (!url || !service) return json({ ok: false, error: 'not configured' }, 500)
  const admin = createClient(url, service, { auth: { persistSession: false } })

  // 크론 비밀값 확인
  const token = req.headers.get('x-cron-secret') ?? ''
  const { data: okAuth } = await admin.rpc('check_cron_secret', { s: token })
  if (okAuth !== true) return json({ ok: false, error: 'unauthorized' }, 401)
  if (!pub || !priv) return json({ ok: false, error: 'PUSH_NOT_CONFIGURED' }, 503)

  const today = kstToday()

  // 자사 증권 + 담당 FC + 날짜
  const { data: pols } = await admin
    .from('customer_policies')
    .select('id, fc_id, policy_date, renewal_date, paidup_date, exemption_end, policy_kind')
    .eq('policy_kind', 'ours')
  const policies = (pols ?? []) as Record<string, any>[]
  if (policies.length === 0) return json({ ok: true, fcs: 0, pushed: 0 })

  // 이미 처리/보류된 기회 제외용
  const { data: acts } = await admin.from('referral_actions').select('policy_id, kind, due_date, status')
  const acted = new Set<string>()
  for (const a of (acts ?? []) as Record<string, any>[]) acted.add(`${a.policy_id}:${a.kind}:${a.due_date}`)

  // FC별 임박(0~3일) 대기 기회 수
  const perFc = new Map<string, number>()
  const bump = (fc: string | null, policyId: string, kind: string, due: string | null): void => {
    if (!fc || !due) return
    const d = dday(due, today)
    if (d < 0 || d > 3) return
    if (acted.has(`${policyId}:${kind}:${due}`)) return
    perFc.set(fc, (perFc.get(fc) ?? 0) + 1)
  }
  for (const p of policies) {
    const fc = (p.fc_id as string | null) ?? null
    if (p.policy_date) bump(fc, p.id, 'delivery', addDays(p.policy_date, 3))
    if (p.exemption_end) bump(fc, p.id, 'exemption_done', p.exemption_end)
    if (p.paidup_date) bump(fc, p.id, 'paidup', p.paidup_date)
    if (p.renewal_date) bump(fc, p.id, 'renewal', p.renewal_date)
    if (p.policy_date) bump(fc, p.id, 'anniversary', nextAnniversary(p.policy_date, today))
  }
  if (perFc.size === 0) return json({ ok: true, fcs: 0, pushed: 0 })

  webpush.setVapidDetails(subject, pub, priv)
  let pushed = 0
  for (const [fc, count] of perFc) {
    const { data: subs } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('user_id', fc)
    const list = (subs ?? []) as Sub[]
    if (list.length === 0) continue
    const payload = JSON.stringify({
      title: `오늘 챙길 소개·갱신 ${count}건 🤝`,
      body: '소개 보드에서 멘트 복사해 바로 연락하세요.',
      url: '/',
      tag: `referral-digest-${today}`
    })
    const gone: string[] = []
    await Promise.all(
      list.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600 })
        } catch (e) {
          const code = (e as { statusCode?: number })?.statusCode
          if (code === 404 || code === 410) gone.push(s.id)
        }
      })
    )
    if (gone.length > 0) await admin.from('push_subscriptions').delete().in('id', gone)
    pushed++
  }
  return json({ ok: true, fcs: perFc.size, pushed })
})
