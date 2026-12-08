// SJ INVEST — AI 교육자료 분석 (training-analyze)
// 입력: { source:'video', storagePath, title? } | { source:'youtube', url, transcript } | { source:'text', text, title? }
// 처리: (영상) Whisper 전사 → gpt-4o 세밀 분석 → FC 교육자료 JSON
// 출력: { success, transcript, analysis }

import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

const MAX_VIDEO_BYTES = 25 * 1024 * 1024 // Whisper 업로드 한도
const MAX_TRANSCRIPT = 24000

const SYSTEM_PROMPT = [
  '당신은 대한민국 보험 영업(FC) 교육 담당 베테랑입니다.',
  '주어진 영상 전사(또는 대본)를 "전체를 빠짐없이, 세밀하게" 분석해, 신입·경력 FC가 쉽게 이해하는 교육자료로 만듭니다.',
  '반드시 아래 JSON 형식으로만 답하세요(다른 텍스트 금지):',
  '{',
  '"title":"교육자료 제목(간결)",',
  '"oneLine":"이 영상이 말하는 핵심 한 줄",',
  '"summary":["핵심 요점 3~6개"],',
  '"detailed":[{"heading":"소주제","body":"그 소주제의 상세 분석(쉬운 말로, 2~5문장). 내용을 빠짐없이."}],',
  '"terms":[{"term":"어려운 용어/표현","easy":"초보도 아는 쉬운 설명"}],',
  '"fieldUse":["FC가 현장에서 실제로 어떻게 써먹는지 구체적 포인트"],',
  '"scripts":["고객에게 바로 쓸 수 있는 응대 멘트 예시(따옴표 안 대사)"],',
  '"cautions":["주의할 점·과장/불완전판매 리스크·사실확인 필요한 부분"],',
  '"quiz":[{"q":"이해도 점검 질문","a":"정답과 짧은 해설"}]',
  '}',
  '규칙:',
  '1) 전사에 있는 내용만 근거로. 지어내기 금지. 사실확인이 필요하면 cautions에 명시.',
  '2) detailed는 영상 흐름을 따라 빠짐없이 — 중요한 디테일을 생략하지 말 것(최대 10개 소주제).',
  '3) 보험 용어·숫자·조건은 terms나 detailed에서 쉬운 말로 꼭 풀어줄 것.',
  '4) scripts는 실제 대사체로, 과장·단정 표현은 피하고 규정에 맞게.',
  '5) 모두 한국어, 정중하고 구체적으로. quiz는 2~4개.'
].join('\n')

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ success: false, error: 'POST 요청만 지원합니다.' }, 405)

  const su = Deno.env.get('SUPABASE_URL') ?? ''
  const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const apiKey = Deno.env.get('OPENAI_API_KEY') ?? ''

  // 호출자 인증 — 로그인 직원만 (AI 무단 사용 차단)
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const caller = su && anon ? createClient(su, anon, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${bearer}` } } }) : null
  const uid = caller ? (await caller.auth.getUser()).data?.user?.id : null
  if (!uid) return json({ success: false, error: '로그인 후 사용할 수 있습니다.' }, 401)
  if (!apiKey) return json({ success: false, code: 'OPENAI_API_KEY_MISSING', error: 'OPENAI_API_KEY 시크릿이 없습니다.' }, 503)

  let body: { source?: string; storagePath?: string; url?: string; transcript?: string; text?: string; title?: string }
  try {
    body = await req.json()
  } catch {
    return json({ success: false, error: '요청 형식이 올바르지 않습니다.' }, 400)
  }

  const source = String(body.source ?? '')
  let transcript = ''
  let segments: { start: number; text: string }[] = []

  // ── 1) 전사/원문 확보 ──
  if (source === 'video') {
    const path = String(body.storagePath ?? '').trim()
    if (!path) return json({ success: false, error: '영상 경로가 없습니다.' }, 400)
    const admin = su && serviceKey ? createClient(su, serviceKey, { auth: { persistSession: false } }) : null
    if (!admin) return json({ success: false, error: '서버 설정 오류.' }, 503)
    const dl = await admin.storage.from('training-videos').download(path)
    if (dl.error || !dl.data) return json({ success: false, error: '업로드한 영상을 불러오지 못했습니다.' }, 502)
    const blob = dl.data
    if (blob.size > MAX_VIDEO_BYTES) {
      return json({ success: false, code: 'TOO_LARGE', error: '영상이 25MB를 넘어 전사할 수 없습니다. 더 짧은 구간(또는 압축본)으로 올려주세요.' }, 413)
    }
    const fd = new FormData()
    fd.append('file', blob, 'clip.mp4')
    fd.append('model', 'whisper-1')
    fd.append('response_format', 'verbose_json')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 110000)
    try {
      const tr = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: fd,
        signal: controller.signal
      })
      const td = await tr.json().catch(() => ({}))
      if (!tr.ok) return json({ success: false, error: td?.error?.message || `전사 오류 (HTTP ${tr.status}).` }, 502)
      transcript = String(td?.text ?? '').trim()
      if (Array.isArray(td?.segments)) {
        segments = td.segments.map((s: { start?: number; text?: string }) => ({ start: Number(s.start ?? 0), text: String(s.text ?? '').trim() }))
      }
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === 'AbortError'
      return json({ success: false, error: aborted ? '전사 시간 초과. 더 짧은 영상으로 시도해 주세요.' : '전사 중 오류가 발생했습니다.' }, aborted ? 504 : 502)
    } finally {
      clearTimeout(timer)
    }
  } else if (source === 'youtube') {
    transcript = String(body.transcript ?? '').trim()
    if (!transcript) {
      return json({ success: false, code: 'NEED_TRANSCRIPT', error: '유튜브는 대본(자막)을 붙여넣어 주세요. 또는 영상 파일을 업로드하면 자동 전사됩니다.' }, 400)
    }
  } else if (source === 'text') {
    transcript = String(body.text ?? '').trim()
  } else {
    return json({ success: false, error: '지원하지 않는 입력입니다.' }, 400)
  }

  if (!transcript) return json({ success: false, error: '분석할 내용(전사/대본)이 없습니다.' }, 400)

  // ── 2) 세밀 분석 (gpt-4o) ──
  const timeline = segments.length
    ? '\n\n--- 구간 타임스탬프(초·요약) ---\n' +
      segments.slice(0, 120).map((s) => `${Math.floor(s.start / 60)}:${String(Math.floor(s.start % 60)).padStart(2, '0')} ${s.text}`.slice(0, 200)).join('\n')
    : ''
  const userMsg = [
    body.title ? `제목 힌트: ${String(body.title).slice(0, 120)}` : '',
    source === 'youtube' && body.url ? `출처(유튜브): ${String(body.url).slice(0, 300)}` : '',
    '--- 전사/대본 (전체를 세밀하게 분석) ---',
    transcript.slice(0, MAX_TRANSCRIPT),
    timeline.slice(0, 6000)
  ]
    .filter(Boolean)
    .join('\n')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90000)
  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: Deno.env.get('TRAINING_ANALYZE_MODEL') || 'gpt-4o',
        temperature: 0.3,
        max_tokens: 4000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userMsg }
        ]
      }),
      signal: controller.signal
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) return json({ success: false, error: data?.error?.message || `분석 오류 (HTTP ${r.status}).` }, 502)
    let analysis: Record<string, unknown> = {}
    try {
      analysis = JSON.parse(String(data?.choices?.[0]?.message?.content ?? '{}'))
    } catch {
      return json({ success: false, error: '분석 결과 형식 오류.' }, 502)
    }
    // 타임라인은 서버 세그먼트로 보강(모델이 시간 지어내지 않게)
    const tl = segments.length
      ? segments
          .filter((_, i) => i % Math.max(1, Math.ceil(segments.length / 12)) === 0)
          .slice(0, 12)
          .map((s) => ({ time: `${Math.floor(s.start / 60)}:${String(Math.floor(s.start % 60)).padStart(2, '0')}`, point: s.text.slice(0, 120) }))
      : []
    ;(analysis as Record<string, unknown>).timeline = tl
    return json({ success: true, transcript: transcript.slice(0, MAX_TRANSCRIPT), analysis })
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === 'AbortError'
    return json({ success: false, error: aborted ? '분석 시간 초과. 다시 시도해 주세요.' : '분석 중 오류가 발생했습니다.' }, aborted ? 504 : 502)
  } finally {
    clearTimeout(timer)
  }
})
