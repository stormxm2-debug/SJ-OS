/**
 * 엣지 함수 ai-room 의 회사 상황판 진행 시험 — 명령 → 역질문 → 계획서 → 결재 → 진행 → 완료.
 * 실행: node --test test/companyBoardEdge.test.mjs
 *
 * 실제 Supabase·AI·푸시에 접속하지 않는다(esbuild 번들 + 가짜 createClient·fetch·web-push, 인메모리 표).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-company-board-'))
const bundle = await build({
  entryPoints: [join(root, 'supabase/functions/ai-room/index.ts')],
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  plugins: [{
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /^(jsr|npm):/ }, (a) => ({ path: a.path, namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
        loader: 'js',
        contents: a.path.startsWith('npm:')
          ? 'export default { setVapidDetails() {}, sendNotification: async (s, p) => { globalThis.__pushes.push(JSON.parse(p)) } }'
          : 'export const createClient = (url, key, opts) => globalThis.__client(key, opts)'
      }))
    }
  }]
})
const file = join(dir, 'edge.mjs')
await writeFile(file, bundle.outputFiles[0].text, 'utf8')

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', ANTHROPIC_API_KEY: 'k', VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'q' }
let handler
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handler = h } }
await import(pathToFileURL(file).href)

const OWNER = '44444444-4444-4444-8444-444444444444'
let db, ai, aiCalls, limit

/** supabase-js 의 필요한 만큼만 흉내 낸 인메모리 표 */
function table(name) {
  const st = { op: 'select', filters: [], one: false, returning: false }
  const run = () => {
    const all = db[name]
    if (db.fail?.(name, st)) return { data: null, error: { message: 'fail' } }
    if (st.op === 'insert') {
      const row = { id: crypto.randomUUID(), ...(name === 'company_jobs' ? { stage: 'intake', kind: 'make', source: 'ceo', track: null, questions: [], qa: [], ask_round: 0, plan: null, plan_version: 0, steps: [], result: null, attempts: 0, run_token: null, wait_until: null, title: '' } : {}), ...st.values }
      all.push(row)
      return { data: st.one ? row : [row], error: null }
    }
    const hit = all.filter((r) => st.filters.every((f) => f(r)))
    if (st.op === 'update') hit.forEach((r) => Object.assign(r, structuredClone(st.values)))
    if (st.op === 'delete') db[name] = all.filter((r) => !hit.includes(r))
    return { data: structuredClone(st.one ? hit[0] ?? null : hit), error: null, count: hit.length }
  }
  const q = {
    select() { return q }, insert(v) { st.op = 'insert'; st.values = v; return q }, update(v) { st.op = 'update'; st.values = v; return q }, delete() { st.op = 'delete'; return q },
    eq(k, v) { st.filters.push((r) => r[k] === v); return q }, neq() { return q }, gte() { return q }, in(k, v) { st.filters.push((r) => v.includes(r[k])); return q },
    single() { st.one = true; return q }, maybeSingle() { st.one = true; return q },
    then(ok, no) { return Promise.resolve().then(run).then(ok, no) }
  }
  return q
}
const RPC = {
  check_cron_secret: ({ s }) => s === 'cron-ok',
  company_ai_spend_today: () => db.company_job_events.reduce((a, e) => a + (e.cost_usd ?? 0), 0),
  company_today_snapshot: () => '매출 입력 — 오늘 2건 100000원',
  company_job_claim: () => {
    const j = db.company_jobs.find((x) => (['intake', 'planning'].includes(x.stage) || (x.stage === 'working' && x.track !== 'dev')) && !x.run_token && (!x.wait_until || x.wait_until <= new Date().toISOString()))
    if (!j) return []
    Object.assign(j, { run_token: crypto.randomUUID(), attempts: j.attempts + 1 })
    return [structuredClone(j)]
  }
}
globalThis.__client = (key, opts) => {
  const token = (opts?.global?.headers?.Authorization ?? '').replace('Bearer ', '')
  return { from: table, rpc: async (f, a) => ({ data: RPC[f](a ?? {}), error: null }), auth: { getUser: async () => ({ data: { user: token ? { id: token } : null } }) } }
}
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://api.anthropic.com/v1/messages', '정해진 AI 주소만 부른다')
  const body = JSON.parse(init.body)
  aiCalls.push(body)
  const r = await ai(body, aiCalls.length)
  if (typeof r !== 'string') return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 })
  return new Response(JSON.stringify({ content: [{ type: 'text', text: r }], usage: { input_tokens: 1000, output_tokens: 1000 } }))
}
function reset(answer) {
  globalThis.__pushes = []
  aiCalls = []
  ai = answer
  limit = 3
  db = {
    profiles: [{ id: OWNER, role: 'owner', status: 'active' }, { id: 'fc', role: 'fc', status: 'active' }],
    push_subscriptions: [{ id: 's1', user_id: OWNER, endpoint: 'e', p256dh: 'x', auth: 'y' }],
    company_jobs: [], company_job_events: [], dev_requests: [], ai_room_messages: [],
    company_settings: [{ id: 1, daily_limit_usd: limit, auto_enabled: true }]
  }
}
async function post(body, { user = OWNER, cron } = {}) {
  const r = await handler(new Request('https://x', { method: 'POST', headers: { ...(user ? { Authorization: `Bearer ${user}` } : {}), ...(cron ? { 'x-cron-secret': cron } : {}) }, body: JSON.stringify(body) }))
  return { status: r.status, ...(await r.json()) }
}
const phase = (b) => (b.system.includes('"접수" 단계') ? 'intake' : b.system.includes('"추가 질문" 단계') ? 'more' : b.system.includes('"계획서" 단계') ? 'plan' : b.system.includes('"작업" 단계') ? 'work' : 'final')
const Q = (n) => Array.from({ length: n }, (_, i) => ({ q: `질문${i + 1}`, why: '이유', options: ['가', '나'], recommend: 1 }))
const intake = (o) => JSON.stringify({ kind: 'make', title: '안내문 만들기', track: 'team', questions: Q(2), ...o })
const PLAN = (track, steps) => `${JSON.stringify({ title: '안내문 만들기', track, steps })}\n---\n## 1. 한 줄 요약\n안내문을 만듭니다.`
const STEPS = [{ agent: 'research', instruction: '자료 찾기' }, { agent: 'writer', instruction: '글 쓰기' }]
const script = (map) => (b) => (typeof map[phase(b)] === 'function' ? map[phase(b)](b) : map[phase(b)])
const job = () => db.company_jobs[0]

test('명령 → 역질문 → 추가 질문 → 계획서 → 결재 → 진행 → 완료 (결재 전에는 일을 시작하지 않는다)', async () => {
  reset(script({ intake: intake(), more: intake({ questions: Q(1) }), plan: PLAN('team', STEPS), work: '팀원 결과', final: '최종 결과' }))
  const made = await post({ mode: 'job-create', command: '고객 안내문 만들어 줘' })
  assert.equal(made.status, 200)
  assert.equal(job().stage, 'asking')
  assert.equal(job().questions.length, 2)

  await post({ mode: 'job-answer', id: made.id, answers: ['직접 쓴 답', ''] })
  assert.equal(job().stage, 'asking'); assert.equal(job().ask_round, 2)
  assert.deepEqual(job().qa.map((x) => [x.a, !!x.recommended]), [['직접 쓴 답', false], ['나', true]])

  await post({ mode: 'job-answer', id: made.id, answers: ['가'] })
  assert.equal(job().stage, 'approval', '질문은 두 번까지만 하고 계획서로 간다')
  assert.equal(job().plan_version, 1)
  assert.ok(!aiCalls.some((c) => phase(c) === 'work'), '결재 전에는 팀원을 부르지 않는다')
  assert.equal(__pushes.at(-1).title, '결재할 계획서가 있습니다')

  await post({ mode: 'job-decide', id: made.id, decision: 'approve', planVersion: 1 })
  assert.equal(job().stage, 'done')
  assert.equal(job().result, '최종 결과')
  assert.deepEqual(job().steps.map((s) => s.output), ['팀원 결과', '팀원 결과'])
  assert.equal(__pushes.at(-1).title, '일이 끝났습니다')
  assert.equal(aiCalls.filter((c) => phase(c) === 'work' && c.tools).length, 1, '조사 담당만 웹 검색을 쓴다')
  const cost = db.company_job_events.reduce((a, e) => a + e.cost_usd, 0)
  assert.ok(Math.abs(cost - aiCalls.length * 0.012) < 1e-9, '부른 횟수만큼 비용이 적힌다')
})

test('추천대로: 더 묻지 않고 바로 계획서로 간다 · 고치기는 계획서를 다시 쓴다 · 옛 계획서는 결재할 수 없다', async () => {
  reset(script({ intake: intake(), plan: PLAN('team', STEPS) }))
  const { id } = await post({ mode: 'job-create', command: '만들어 줘' })
  await post({ mode: 'job-answer', id, useRecommended: true })
  assert.equal(job().stage, 'approval')
  assert.ok(job().qa.every((x) => x.recommended && x.a === '나'))
  assert.equal((await post({ mode: 'job-decide', id, decision: 'revise', planVersion: 1, note: ' ' })).status, 400)
  await post({ mode: 'job-decide', id, decision: 'revise', planVersion: 1, note: '더 짧게' })
  assert.equal(job().plan_version, 2)
  assert.match(aiCalls.at(-1).messages[0].content, /더 짧게[\s\S]*앞서 올린 계획서/)
  assert.equal((await post({ mode: 'job-decide', id, decision: 'approve', planVersion: 1 })).status, 409)
  await post({ mode: 'job-decide', id, decision: 'reject', planVersion: 2 })
  assert.equal(job().stage, 'stopped')
})

test('질문은 바로 답한다 · 최신 정보가 필요하면 조사 담당이 찾아 답한다', async () => {
  reset(script({ intake: JSON.stringify({ kind: 'answer', title: '오늘 매출', answer: '오늘은 2건입니다.' }) }))
  await post({ mode: 'job-create', command: '오늘 매출 얼마야?' })
  assert.equal(job().stage, 'done'); assert.equal(job().result, '오늘은 2건입니다.')
  assert.match(aiCalls[0].messages[0].content, /오늘 2건 100000원/)
  assert.equal(__pushes.length, 0, '바로 답한 질문은 알림을 보내지 않는다')

  reset(script({ intake: JSON.stringify({ kind: 'research', title: '새 제도' }), work: '찾은 답' }))
  await post({ mode: 'job-create', command: '새 제도 언제부터야?' })
  assert.equal(job().stage, 'done'); assert.equal(job().result, '찾은 답'); assert.equal(aiCalls.length, 2)
})

test('앱 개발은 개발 요청함에 등록까지만 하고 기다린다 · 등록이 안 되면 결재 전으로 되돌린다', async () => {
  reset(script({ intake: intake({ track: 'dev' }), plan: PLAN('dev', []) }))
  const { id } = await post({ mode: 'job-create', command: '화면 만들어 줘' })
  await post({ mode: 'job-answer', id, useRecommended: true })
  db.fail = (t, s) => t === 'dev_requests' && s.op === 'insert'
  assert.equal((await post({ mode: 'job-decide', id, decision: 'approve', planVersion: 1 })).status, 502)
  assert.equal(job().stage, 'approval')
  db.fail = null
  const calls = aiCalls.length
  await post({ mode: 'job-decide', id, decision: 'approve', planVersion: 1 })
  assert.equal(job().stage, 'working')
  assert.equal(db.dev_requests.length, 1)
  assert.equal(job().dev_request_id, db.dev_requests[0].id)
  assert.equal(aiCalls.length, calls, '개발은 AI 팀이 하지 않는다')
})

test('비용 한도를 넘으면 AI 를 부르지 않고 멈춘다 · 한도를 올리면 이어서 한다', async () => {
  reset(script({ intake: intake() }))
  db.company_job_events.push({ cost_usd: 3 })
  await post({ mode: 'job-create', command: '만들어 줘' })
  assert.equal(aiCalls.length, 0)
  assert.equal(job().stage, 'intake'); assert.ok(job().wait_until > new Date().toISOString())
  assert.equal(__pushes.at(-1).title, 'AI 비용 한도에 닿았습니다')
  assert.equal((await post({ mode: 'job-settings', dailyLimitUsd: 500 })).status, 400)
  await post({ mode: 'job-settings', dailyLimitUsd: 5 })
  assert.equal(job().stage, 'asking')
})

test('실패하면 세 번까지 다시 해 보고 멈춘다 · 다시 누르면 멈춘 단계부터 한다', async () => {
  reset(script({ intake: () => null }))
  const { id } = await post({ mode: 'job-create', command: '만들어 줘' })
  for (let i = 0; i < 2; i++) { assert.equal(job().stage, 'intake'); job().wait_until = null; await post({ mode: 'job-tick' }, { user: null, cron: 'cron-ok' }) }
  assert.equal(job().stage, 'failed'); assert.equal(job().failed_stage, 'intake'); assert.equal(aiCalls.length, 3)
  assert.equal(__pushes.at(-1).title, '일이 멈췄습니다')
  ai = script({ intake: intake() })
  await post({ mode: 'job-retry', id })
  assert.equal(job().stage, 'asking')
})

test('진행 중에 멈춤을 누르면 그때 나온 결과는 버린다', async () => {
  reset(script({ intake: intake(), plan: PLAN('team', STEPS), work: async () => { await post({ mode: 'job-stop', id: job().id }); return '늦은 결과' } }))
  const { id } = await post({ mode: 'job-create', command: '만들어 줘' })
  await post({ mode: 'job-answer', id, useRecommended: true })
  await post({ mode: 'job-decide', id, decision: 'approve', planVersion: 1 })
  assert.equal(job().stage, 'stopped')
  assert.ok(job().steps.every((s) => !s.output))
  assert.equal(aiCalls.filter((c) => phase(c) === 'work').length, 1)
})

test('아침 회의: 두 담당과 팀장이 정리하고 알림을 보낸다', async () => {
  reset(script({ work: '담당 의견', final: '## 오늘 한 줄' }))
  db.company_jobs.push({ id: crypto.randomUUID(), source: 'morning', kind: 'report', stage: 'working', track: 'team', command: '아침 회의', title: '아침 회의 2026-12-29', steps: [], qa: [], questions: [], ask_round: 0, plan_version: 0, plan: null, attempts: 0, run_token: null, wait_until: null })
  await post({ mode: 'job-tick' }, { user: null, cron: 'cron-ok' })
  assert.equal(job().stage, 'done'); assert.equal(aiCalls.length, 3)
  assert.equal(__pushes.at(-1).title, '아침 회의가 올라왔습니다')
})

test('문지기: 로그인·역할·예약 비밀값', async () => {
  reset(script({ intake: intake() }))
  assert.equal((await post({ mode: 'job-create', command: 'x' }, { user: null })).status, 401)
  assert.equal((await post({ mode: 'job-create', command: 'x' }, { user: 'fc' })).status, 403)
  assert.equal((await post({ mode: 'job-tick' }, { user: null, cron: 'wrong' })).status, 401)
  assert.equal((await post({ mode: 'job-create', command: '  ' })).status, 400)
  assert.equal((await post({ mode: 'job-stop', id: 'x' })).status, 400)
  assert.equal(aiCalls.length, 0); assert.equal(db.company_jobs.length, 0)
})

test('기존 AI 협업방은 그대로 동작한다 (work · 조사 담당 웹 검색)', async () => {
  reset(script({ work: '조사 결과' }))
  const r = await post({ mode: 'work', agent: 'research', command: '명령', instruction: '찾기', transcript: [] })
  assert.deepEqual(r, { status: 200, success: true, text: '조사 결과', searched: true, provider: 'Claude' })
  assert.equal(aiCalls[0].max_tokens, 3000)
  assert.match(aiCalls[0].system, /AI 협업방/)
  assert.equal(db.company_job_events.length, 0)
})
