/**
 * 회사 상황판의 일 진행 — 명령 → 역질문 → 계획서 → 대표 결재 → 진행 → 완료.
 *
 * 화면을 닫아도 계속되도록 서버가 한 단계씩 진행한다.
 *  · 대표가 누르는 것(명령·답·결재·멈춤·설정)은 handleJobAction 이 받는다.
 *  · AI 가 할 일은 processJobs 가 company_job_claim() 으로 한 건씩 빌려서 한다.
 *    (빌린 표시 run_token 이 바뀌면 — 대표가 멈춤을 누른 경우 — 결과를 버린다)
 *
 * 비용: AI 를 부를 때마다 company_job_events 에 금액을 적고, 부르기 전에 오늘 합계가
 * 하루 한도를 넘었는지 본다. 넘으면 한국 시간 자정까지 멈춘다.
 *
 * AI 호출·푸시는 index.ts 가 넘겨준다(여기서는 외부 서비스를 직접 부르지 않는다 → 시험하기 쉽게).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export const MAX_ASK_ROUNDS = 2
export const MAX_QUESTIONS = 5
export const MAX_JOB_STEPS = 4
export const MAX_ATTEMPTS = 3

export interface AiResult {
  ok: boolean
  text?: string
  error?: string
  provider?: string
  costUsd?: number
  estimated?: boolean
}

export interface JobDeps {
  /** service_role 클라이언트 */
  admin: any
  agents: Record<string, { name: string; system: string; search?: boolean }>
  /** 모든 팀원에게 주는 공통 설명 */
  common: () => string
  askClaude: (system: string, user: string, opts: { maxTokens?: number }) => Promise<AiResult>
  askAgent: (agentKey: string, system: string, user: string) => Promise<AiResult>
  push: (title: string, body: string, tag: string) => Promise<void>
  now?: () => number
}

export interface Question { q: string; why?: string; options: string[]; recommend: number }
export interface QaItem { round: number; kind: 'ask' | 'revise'; q: string; a: string; recommended?: boolean }
export interface Step { agent: string; instruction: string; output?: string; provider?: string; at?: string }

export interface Job {
  id: string
  owner_id: string
  source: 'ceo' | 'morning' | 'evening'
  command: string
  title: string
  kind: 'make' | 'answer' | 'report'
  stage: string
  track: 'team' | 'dev' | null
  questions: Question[]
  qa: QaItem[]
  ask_round: number
  plan: string | null
  plan_version: number
  steps: Step[]
  result: string | null
  failed_stage: string | null
  attempts: number
  run_token: string | null
}

// ── 순수 계산 ────────────────────────────────────────────────────────────────

export function parseJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  const end = text.lastIndexOf('}')
  try {
    return JSON.parse(text.slice(start, end > start ? end + 1 : undefined)) as Record<string, unknown>
  } catch {
    return null
  }
}

/** 100만 토큰당 달러 [입력, 출력, 캐시 읽기] — 2026-12 공식 가격표 */
const PRICES: [string, [number, number, number]][] = [
  ['claude-sonnet-5', [2, 10, 0.2]],
  ['claude-opus-5-5', [4, 20, 0.2]],
  ['claude-opus-5-6', [4, 20, 0.2]],
  ['claude-haiku-5-5', [0.5, 2.5, 0.05]]
]
const WEB_SEARCH_USD = 0.01

/** Claude 한 번 부른 값. 가격표에 없는 모델은 비싼 쪽으로 어림잡는다. */
export function claudeCostUsd(model: string, usage: any): { costUsd: number; estimated: boolean } {
  const known = PRICES.find(([k]) => model.startsWith(k))?.[1]
  const [inUsd, outUsd, readUsd] = known ?? [10, 50, 1]
  const n = (v: unknown): number => Number(v ?? 0) || 0
  const tokens = n(usage?.input_tokens) * inUsd + n(usage?.cache_creation_input_tokens) * inUsd * 2 + n(usage?.cache_read_input_tokens) * readUsd + n(usage?.output_tokens) * outUsd
  return { costUsd: tokens / 1_000_000 + n(usage?.server_tool_use?.web_search_requests) * WEB_SEARCH_USD, estimated: !known }
}

const str = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max)
const cleanTitle = (v: unknown): string => String(v ?? '').replace(/["'`\n\r]/g, '').trim().slice(0, 30)

export function cleanQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) return []
  return (raw as Record<string, unknown>[])
    .map((x) => {
      const options = (Array.isArray(x?.options) ? x.options : []).map((o) => str(o, 120)).filter(Boolean).slice(0, 4)
      const n = Number(x?.recommend)
      return { q: str(x?.q, 300), why: str(x?.why, 200), options, recommend: Number.isInteger(n) && n >= 0 && n < options.length ? n : 0 }
    })
    .filter((x) => x.q)
    .slice(0, MAX_QUESTIONS)
}

export function cleanSteps(raw: unknown, agents: JobDeps['agents']): Step[] {
  const seen = new Set<string>()
  return (Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [])
    .map((s) => ({ agent: String(s?.agent ?? ''), instruction: str(s?.instruction, 1500) }))
    .filter((s) => s.agent !== 'lead' && agents[s.agent] && s.instruction && !seen.has(s.agent) && seen.add(s.agent))
    .slice(0, MAX_JOB_STEPS)
}

/** 계획서 답 = 첫 줄 JSON(담당·단계) + '---' 줄 + 계획서 본문 */
export function parsePlan(raw: string, agents: JobDeps['agents']): { title: string; track: 'team' | 'dev' | null; steps: Step[]; plan: string } | null {
  const cut = raw.search(/^\s*---\s*$/m)
  if (cut < 0) return null
  const head = parseJson(raw.slice(0, cut))
  const plan = raw.slice(cut).replace(/^\s*---\s*\n?/, '').trim()
  if (!head || !plan) return null
  const track = head.track === 'team' || head.track === 'dev' ? head.track : null
  return { title: cleanTitle(head.title), track, steps: cleanSteps(head.steps, agents), plan }
}

/** 대표의 답을 질문과 짝지어 기록으로 만든다. 답이 비면 추천값을 쓴다. */
export function answersToQa(questions: Question[], answers: unknown, round: number): QaItem[] {
  const list = Array.isArray(answers) ? answers : []
  return questions.map((q, i) => {
    const given = str(list[i], 1000)
    const rec = q.options[q.recommend] ?? '알아서 정해 주세요'
    return { round, kind: 'ask' as const, q: q.q, a: given || rec, ...(given ? {} : { recommended: true }) }
  })
}

export function qaText(qa: QaItem[]): string {
  if (!qa.length) return ''
  return `\n\n— 대표와 주고받은 질문·답 —\n${qa.map((x) => `Q. ${x.q}\nA. ${x.a}${x.recommended ? ' (추천값)' : ''}`).join('\n')}`
}

/** 한국 시간 다음 자정(UTC ISO) */
export function nextKstMidnight(nowMs: number): string {
  const kst = nowMs + 9 * 3600_000
  return new Date((Math.floor(kst / 86400_000) + 1) * 86400_000 - 9 * 3600_000).toISOString()
}

export function reportSteps(source: string): Step[] {
  return source === 'morning'
    ? [
        { agent: 'analyst', instruction: '어제와 이번 달 숫자를 보고 오늘 회사가 먼저 챙길 것을 뽑으세요. 숫자가 없거나 0이면 그대로 말하고, 원인을 지어내지 마세요. 8줄 이내.' },
        { agent: 'reviewer', instruction: '밀려 있는 일(24시간 넘은 DB, 처리 대기 고객등록, 결재 대기)과 오늘 놓치면 안 되는 것을 짚으세요. 앞 담당과 겹치는 말은 빼고 6줄 이내.' }
      ]
    : [
        { agent: 'analyst', instruction: '오늘 하루 숫자를 어제와 비교해 무엇이 움직였고 무엇이 멈췄는지 정리하세요. 숫자가 없으면 없다고 쓰고, 원인을 지어내지 마세요. 8줄 이내.' },
        { agent: 'reviewer', instruction: '오늘 끝내지 못해 내일로 넘어가는 일과 그중 가장 급한 것을 짚으세요. 앞 담당과 겹치는 말은 빼고 6줄 이내.' }
      ]
}

// ── 프롬프트 ─────────────────────────────────────────────────────────────────

const JSON_ONLY = '아래 JSON 으로만 답하세요. 첫 글자는 반드시 { 이고, 앞뒤에 다른 말을 붙이지 않습니다.'

function intakeSystem(d: JobDeps, job: Job): string {
  const first = job.ask_round === 0
  return [
    d.common(),
    d.agents.lead.system,
    '',
    first
      ? `지금은 "접수" 단계입니다. 대표의 명령을 읽고 ${JSON_ONLY}`
      : `지금은 "추가 질문" 단계입니다. 대표가 이미 답한 것을 읽고 ${JSON_ONLY}`,
    '{"kind":"answer","title":"","answer":"","track":"team","questions":[{"q":"질문","why":"이걸 묻는 이유","options":["선택지1","선택지2"],"recommend":0}]}',
    '',
    '규칙:',
    ...(first
      ? [
          '1) kind 는 셋 중 하나입니다.',
          '   · "answer" — 숫자·사실·의견을 묻는 질문이나 인사. answer 에 바로 완성된 답을 쓰고 questions 는 비웁니다. 회사 숫자는 함께 준 요약에 있는 것만 말하고, 없으면 "요약에 없어 확인이 필요하다"고 씁니다.',
          '   · "research" — 질문이지만 인터넷에서 최신 정보를 찾아야 답할 수 있는 것. answer 와 questions 는 비웁니다.',
          '   · "make" — 무언가를 만들거나 바꾸라는 명령. 결과물을 바로 쓰지 않습니다. answer 는 비우고 questions 에 역질문을 넣습니다.',
          `2) make 일 때 questions 는 1~${MAX_QUESTIONS}개. 답에 따라 결과가 크게 달라지는 것만 묻습니다(누가 쓰나, 어디에 쓰나, 꼭 들어갈 것, 끝났다고 볼 기준 등).`
        ]
      : [
          '1) kind 는 "make" 로 둡니다.',
          `2) 아직 답이 없으면 결과가 크게 어긋날 것만 questions 에 최대 ${MAX_QUESTIONS}개 넣습니다. 이미 답한 것과 스스로 정할 수 있는 것은 묻지 않습니다. 더 물을 것이 없으면 questions 를 빈 배열로 둡니다.`
        ]),
    '3) 질문마다 고르기 쉬운 options 를 2~4개 넣고, 가장 나은 것의 순번(0부터)을 recommend 에 적습니다. 대표는 "추천대로"라고만 답할 수도 있습니다. 쉬운 말로 짧게 씁니다.',
    '4) title 은 일의 주제를 담은 한국어 6~16자 명사구입니다. 따옴표·마침표·이모지 없이.',
    '5) track: 사내 앱(SJ OS)의 화면·기능을 새로 만들거나 고치는 일이면 "dev", 조사·분석·문서·문구처럼 글로 끝나는 일이면 "team".'
  ].join('\n')
}

function planSystem(d: JobDeps, job: Job): string {
  const roster = Object.entries(d.agents)
    .filter(([k]) => k !== 'lead')
    .map(([k, a]) => `- ${k}: ${a.name} — ${a.system.replace(/^역할: [^.]+\.\s*/, '')}`)
    .join('\n')
  return [
    d.common(),
    d.agents.lead.system,
    '',
    '지금은 "계획서" 단계입니다. 대표가 이 계획서를 보고 결재합니다. 결과물 자체는 아직 만들지 않습니다.',
    '',
    '출력 형식(반드시 지킴): 첫 줄에 JSON 한 줄, 둘째 줄에 --- 만, 그 아래에 마크다운 계획서.',
    '{"title":"6~16자 제목","track":"team","steps":[{"agent":"팀원 키","instruction":"그 팀원에게 시킬 일(구체적으로)"}]}',
    '---',
    '## 1. 한 줄 요약',
    '…',
    '',
    `지금 정해진 구분: ${job.track ?? 'team'} (대표의 말과 맞지 않으면 바꿔도 됩니다)`,
    '',
    'track 이 "team"(조사·분석·문서·문구)일 때:',
    `· steps 에 일을 맡길 팀원을 순서대로 1~${MAX_JOB_STEPS}명. 같은 팀원을 두 번 넣지 않습니다. 틀리면 손해가 나는 일은 마지막에 reviewer 를 넣습니다.`,
    '· 계획서 제목: ## 1. 한 줄 요약 / ## 2. 만들 것(결과물이 어떤 모양인지) / ## 3. 진행 순서(누가 무엇을) / ## 4. 완성 기준("- [ ] …") / ## 5. 알아서 정한 것 / ## 6. 이번에 안 하는 것·주의할 점',
    '',
    'track 이 "dev"(사내 앱 화면·기능)일 때:',
    '· steps 는 빈 배열. 이 계획서가 결재되면 개발 요청함에 등록되고, 실제 개발은 개발 담당이 따로 합니다.',
    '· 개발 담당이 다시 묻지 않고 만들 수 있게 씁니다. 계획서 제목: ## 1. 한 줄 요약 / ## 2. 누가, 어디서 쓰나 / ## 3. 화면 구성(예시 숫자를 넣어 글로 그림) / ## 4. 동작 규칙 / ## 5. 예외와 주의 / ## 6. 저장과 권한 / ## 7. 완성 기준("- [ ] …") / ## 8. 알아서 정한 것 / ## 9. 이번에 안 하는 것',
    '· 기존 화면이 어떤지는 볼 수 없으니 아는 척하지 말고 "기존 화면 확인 필요"라고 적습니다.',
    '',
    '규칙: 대표가 답한 것을 빠짐없이 반영합니다. 묻지 않고 정한 것은 "알아서 정한 것"에 적습니다. 대표가 말하지 않은 큰 일을 덧붙이지 않습니다. 초보자도 알아듣는 쉬운 말로 짧게 씁니다.',
    '',
    `맡길 수 있는 팀원:\n${roster}`
  ].join('\n')
}

const REPORT_FORM: Record<string, string> = {
  morning: '제목은 이 순서로: ## 오늘 한 줄 / ## 숫자로 보기 / ## 오늘 먼저 할 일(3가지) / ## 대표님이 정할 것(없으면 "없음")',
  evening: '제목은 이 순서로: ## 오늘 한 줄 / ## 오늘 움직인 것 / ## 막힌 곳 / ## 내일 먼저 할 일(3가지)'
}

// ── 저장 ─────────────────────────────────────────────────────────────────────

/** 빌린 표시가 그대로일 때만 저장한다. 그 사이 대표가 멈췄으면 false. */
async function saveIfMine(d: JobDeps, job: Job, patch: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await d.admin.from('company_jobs').update(patch).eq('id', job.id).eq('run_token', job.run_token).select('id')
  if (error) throw new Error(`저장 실패: ${error.message}`)
  return (data?.length ?? 0) > 0
}

const RELEASE = { run_token: null, lease_until: null, wait_until: null, attempts: 0, current_agent: null, current_note: null }
const finishTurn = (d: JobDeps, job: Job, patch: Record<string, unknown>): Promise<boolean> => saveIfMine(d, job, { ...RELEASE, ...patch })

async function logAi(d: JobDeps, job: Job, kind: 'work' | 'ai', agent: string, note: string, r: AiResult): Promise<void> {
  const { error } = await d.admin.from('company_job_events').insert({
    job_id: job.id, kind, stage: job.stage, agent, note: note.slice(0, 300),
    provider: r.provider ?? null, cost_usd: r.costUsd ?? 0, estimated: r.estimated === true
  })
  // 비용을 못 적으면 하루 한도가 무너지므로 여기서 멈춘다.
  if (error) throw new Error(`기록 실패: ${error.message}`)
}

async function askLead(d: JobDeps, job: Job, note: string, system: string, user: string, maxTokens: number): Promise<string> {
  const r = await d.askClaude(system, user, { maxTokens })
  await logAi(d, job, 'ai', 'lead', note, r)
  if (!r.ok || !r.text) throw new Error(r.error || 'AI 가 답하지 않았습니다.')
  return r.text
}

async function snapshot(d: JobDeps): Promise<string> {
  const { data, error } = await d.admin.rpc('company_today_snapshot')
  return error || !data ? '회사 숫자 요약을 읽지 못했습니다.' : String(data)
}

// ── 단계별 진행 ──────────────────────────────────────────────────────────────

/** 대표가 그 사이 멈춘 일 — 조용히 그만둔다(AI 를 더 부르지 않는다). */
class Gone extends Error {}

async function showNow(d: JobDeps, job: Job, agent: string, note: string): Promise<void> {
  if (!(await saveIfMine(d, job, { current_agent: agent, current_note: note }))) throw new Gone()
}

async function doIntake(d: JobDeps, job: Job): Promise<void> {
  const first = job.ask_round === 0
  await showNow(d, job, 'lead', first ? '명령을 읽고 있습니다' : '더 물을 것이 있는지 보고 있습니다')
  const user = first
    ? `대표의 명령:\n${job.command}\n\n— 회사 숫자 요약(합계만) —\n${await snapshot(d)}`
    : `대표의 명령:\n${job.command}${qaText(job.qa)}`
  const raw = await askLead(d, job, first ? '명령 접수' : '추가 질문 확인', intakeSystem(d, job), user, 6000)
  const p = parseJson(raw)
  if (!p) throw new Error('답 형식이 맞지 않습니다.')
  const title = cleanTitle(p.title) || job.title || job.command.replace(/\s+/g, ' ').slice(0, 20)

  if (first && p.kind === 'answer') {
    const answer = str(p.answer, 12000)
    if (!answer) throw new Error('답이 비어 있습니다.')
    await finishTurn(d, job, { stage: 'done', kind: 'answer', title, result: answer })
    return
  }
  if (first && p.kind === 'research') {
    await finishTurn(d, job, { stage: 'working', kind: 'answer', track: 'team', title, steps: [{ agent: 'research', instruction: `다음 질문에 웹에서 찾은 최신 정보로 답하세요. 결론을 먼저 쓰고 출처를 붙이세요.\n${job.command.slice(0, 1200)}` }] })
    return
  }
  const questions = cleanQuestions(p.questions)
  const track = p.track === 'dev' ? 'dev' : p.track === 'team' ? 'team' : (job.track ?? 'team')
  if (questions.length && job.ask_round < MAX_ASK_ROUNDS) {
    await finishTurn(d, job, { stage: 'asking', kind: 'make', title, track, questions, ask_round: job.ask_round + 1 })
  } else {
    await finishTurn(d, job, { stage: 'planning', kind: 'make', title, track, questions: [] })
  }
}

async function doPlanning(d: JobDeps, job: Job): Promise<void> {
  await showNow(d, job, 'lead', job.plan ? '계획서를 고치고 있습니다' : '계획서를 쓰고 있습니다')
  const before = job.plan ? `\n\n— 앞서 올린 계획서(대표가 고치라고 한 부분을 반영해 전체를 다시 씁니다) —\n${job.plan.slice(0, 12000)}` : ''
  const raw = await askLead(d, job, job.plan ? '계획서 수정' : '계획서 작성', planSystem(d, job), `대표의 명령:\n${job.command}${qaText(job.qa)}${before}`, 9000)
  const p = parsePlan(raw, d.agents)
  if (!p) throw new Error('계획서 형식이 맞지 않습니다.')
  const track = p.track ?? job.track ?? 'team'
  if (track === 'team' && !p.steps.length) throw new Error('계획서에 맡길 팀원이 없습니다.')
  const title = p.title || job.title
  const saved = await finishTurn(d, job, {
    stage: 'approval', title, track, plan: p.plan.slice(0, 20000), plan_version: job.plan_version + 1, steps: track === 'team' ? p.steps : []
  })
  if (saved) await d.push('결재할 계획서가 있습니다', title, `company-${job.id}`)
}

async function doWorking(d: JobDeps, job: Job): Promise<void> {
  const report = job.kind === 'report'
  const steps = job.steps.length ? job.steps : report ? reportSteps(job.source) : []
  const basis = report
    ? `— 회사 숫자 요약(합계만) —\n${await snapshot(d)}`
    : `대표의 명령:\n${job.command}${qaText(job.qa)}${job.plan ? `\n\n— 결재받은 계획서 —\n${job.plan.slice(0, 12000)}` : ''}`
  const done = steps.filter((s) => s.output)
  const doneText = done.length ? `\n\n— 앞선 팀원의 결과 —\n${done.map((s) => `[${d.agents[s.agent]?.name ?? s.agent}]\n${String(s.output).slice(0, 6000)}`).join('\n\n')}` : ''
  const next = steps.findIndex((s) => !s.output)

  if (next >= 0) {
    const step = steps[next]
    const agent = d.agents[step.agent]
    if (!agent) throw new Error('맡길 팀원을 찾지 못했습니다.')
    await showNow(d, job, step.agent, `${next + 1}/${steps.length} · ${report ? (job.source === 'morning' ? '아침 회의 중' : '저녁 보고 준비 중') : step.instruction.split('\n')[0].slice(0, 80)}`)
    const system = [d.common(), agent.system, '', '지금은 "작업" 단계입니다. 팀장이 맡긴 일만 수행해 결과를 씁니다. 다른 팀원의 일을 대신하지 않습니다. 마크다운 제목·목록을 써도 됩니다.'].join('\n')
    const r = await d.askAgent(step.agent, system, `${basis}\n\n팀장이 나에게 맡긴 일:\n${step.instruction}${doneText}`)
    await logAi(d, job, 'work', step.agent, step.instruction.split('\n')[0], r)
    if (!r.ok || !r.text) throw new Error(r.error || 'AI 가 답하지 않았습니다.')
    const out = steps.map((s, i) => (i === next ? { ...s, output: r.text!.slice(0, 16000), provider: r.provider ?? '', at: new Date().toISOString() } : s))
    // 질문 답(웹 조사)은 정리 단계 없이 바로 끝낸다.
    if (job.kind === 'answer') await finishTurn(d, job, { stage: 'done', steps: out, result: out[next].output })
    else await finishTurn(d, job, { steps: out, current_note: `${next + 1}/${steps.length} 끝 · 다음 차례를 준비합니다` })
    return
  }

  await showNow(d, job, 'lead', '결과를 정리하고 있습니다')
  const system = [
    d.common(),
    d.agents.lead.system,
    '',
    report
      ? `지금은 "${job.source === 'morning' ? '아침 회의' : '저녁 보고'}"를 정리하는 단계입니다. 대표가 1분 안에 읽을 수 있게 짧게 씁니다. ${REPORT_FORM[job.source] ?? ''} 숫자는 요약에 있는 것만 쓰고, 추측은 추측이라고 밝힙니다.`
      : '지금은 "정리" 단계입니다. 결재받은 계획서대로, 대표가 바로 쓸 최종 결과를 씁니다. 맨 위에 결론. 검토 담당이 지적한 것은 반영해 고친 내용으로 씁니다. 팀원 글을 길게 되풀이하지 않습니다. 완성본(문구·표·계획)은 그대로 붙여 쓸 수 있게 넣습니다. 계획서의 완성 기준을 하나씩 확인하고, 못 채운 것과 확인이 필요한 것은 마지막에 따로 적습니다.'
  ].join('\n')
  const result = await askLead(d, job, '최종 정리', system, `${basis}${doneText}`, 9000)
  const saved = await finishTurn(d, job, { stage: 'done', steps, result: result.slice(0, 30000) })
  if (saved) await d.push(report ? `${job.source === 'morning' ? '아침 회의' : '저녁 보고'}가 올라왔습니다` : '일이 끝났습니다', job.title, `company-${job.id}`)
}

async function failJob(d: JobDeps, job: Job, message: string): Promise<void> {
  const saved = await finishTurn(d, job, { stage: 'failed', failed_stage: job.stage, error: message.slice(0, 500) })
  if (saved) await d.push('일이 멈췄습니다', `${job.title || job.command.slice(0, 30)} — 상황판에서 다시 시도할 수 있습니다.`, `company-${job.id}`)
}

async function processOne(d: JobDeps, job: Job): Promise<void> {
  const now = (d.now ?? Date.now)()
  try {
    // 서버가 중간에 꺼져 빌린 표시만 남은 경우도 횟수에 들어간다.
    if (job.attempts > MAX_ATTEMPTS) return await failJob(d, job, '여러 번 시도했지만 끝내지 못했습니다.')

    const [{ data: spent, error: e1 }, { data: conf, error: e2 }] = await Promise.all([
      d.admin.rpc('company_ai_spend_today'),
      d.admin.from('company_settings').select('daily_limit_usd').eq('id', 1).maybeSingle()
    ])
    if (e1 || e2) throw new Error('오늘 쓴 비용을 확인하지 못했습니다.')
    const limit = Number(conf?.daily_limit_usd ?? 3)
    if (Number(spent ?? 0) >= limit) {
      const note = `오늘 AI 비용 한도(${limit}달러)를 다 썼습니다`
      const saved = job.source === 'ceo'
        ? await saveIfMine(d, job, { ...RELEASE, wait_until: nextKstMidnight(now), current_note: `${note}. 자정이 지나면 이어서 합니다.` })
        : await finishTurn(d, job, { stage: 'stopped', error: `${note}. 오늘은 건너뜁니다.` })
      if (saved) await d.push('AI 비용 한도에 닿았습니다', `${note}. 상황판에서 한도를 바꿀 수 있습니다.`, 'company-limit')
      return
    }

    if (job.stage === 'intake') await doIntake(d, job)
    else if (job.stage === 'planning') await doPlanning(d, job)
    else await doWorking(d, job)
  } catch (e) {
    if (e instanceof Gone) return
    const message = e instanceof Error ? e.message : '알 수 없는 오류'
    try {
      if (job.attempts >= MAX_ATTEMPTS) await failJob(d, job, message)
      else await saveIfMine(d, job, { run_token: null, lease_until: null, wait_until: new Date(now + 20_000 * job.attempts).toISOString(), current_note: `잠시 뒤 다시 시도합니다 (${job.attempts}/${MAX_ATTEMPTS})` })
    } catch {
      /* 저장도 안 되면 빌린 시간이 지난 뒤 예약 작업이 다시 가져간다 */
    }
  }
}

/** 할 일을 빌려 차례로 진행한다. 서버 실행 시간 제한(150초) 안에 끝나도록, 25초가 지나면 새 일을 시작하지 않는다. */
export async function processJobs(d: JobDeps): Promise<number> {
  const clock = d.now ?? Date.now
  const started = clock()
  let count = 0
  while (count === 0 || clock() - started < 25_000) {
    const { data, error } = await d.admin.rpc('company_job_claim')
    const job = (Array.isArray(data) ? data[0] : data) as Job | undefined
    if (error || !job?.id) break
    await processOne(d, job)
    count++
    if (count >= 20) break
  }
  return count
}

// ── 대표가 누르는 것 ─────────────────────────────────────────────────────────

export interface ActionReply { status: number; body: Record<string, unknown>; kick?: boolean }
const bad = (error: string, status = 400): ActionReply => ({ status, body: { success: false, error } })
const CHANGED = '그 사이 상태가 바뀌었습니다. 화면을 다시 확인해 주세요.'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HHMM = /^([01]\d|20|21):[0-5]\d$/

/** 지금 단계가 맞을 때만 바꾼다. 두 번 누르거나 두 사람이 동시에 눌러도 한 번만 된다. */
async function move(d: JobDeps, id: string, from: string[], patch: Record<string, unknown>, extra?: Record<string, unknown>): Promise<ActionReply> {
  let q = d.admin.from('company_jobs').update({ ...RELEASE, ...patch }).eq('id', id).in('stage', from)
  for (const [k, v] of Object.entries(extra ?? {})) q = q.eq(k, v)
  const { data, error } = await q.select('id')
  if (error) return bad('저장하지 못했습니다. 잠시 뒤 다시 눌러 주세요.', 502)
  if (!data?.length) return bad(CHANGED, 409)
  return { status: 200, body: { success: true, id }, kick: true }
}

export async function handleJobAction(d: JobDeps, mode: string, body: Record<string, any>, uid: string): Promise<ActionReply> {
  if (mode === 'job-create') {
    const command = String(body.command ?? '').trim()
    if (!command) return bad('명령이 비어 있습니다.')
    if (command.length > 6000) return bad('명령은 6,000자까지 넣을 수 있습니다.')
    const { data, error } = await d.admin.from('company_jobs')
      .insert({ owner_id: uid, source: 'ceo', command, title: command.replace(/\s+/g, ' ').slice(0, 24) }).select('id').single()
    if (error) return bad('명령을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 502)
    return { status: 200, body: { success: true, id: data.id }, kick: true }
  }

  if (mode === 'job-settings') {
    const patch: Record<string, unknown> = {}
    if (typeof body.autoEnabled === 'boolean') patch.auto_enabled = body.autoEnabled
    if (body.dailyLimitUsd !== undefined) {
      const n = Number(body.dailyLimitUsd)
      if (!Number.isFinite(n) || n < 0 || n > 100) return bad('하루 한도는 0~100달러 사이로 넣어 주세요.')
      patch.daily_limit_usd = n
    }
    for (const [k, col] of [['morningAt', 'morning_at'], ['eveningAt', 'evening_at']] as const) {
      if (body[k] === undefined) continue
      if (!HHMM.test(String(body[k])) || String(body[k]) > '21:00') return bad('시각은 00:00~21:00 사이로 넣어 주세요.')
      patch[col] = String(body[k])
    }
    if (!Object.keys(patch).length) return bad('바꿀 내용이 없습니다.')
    const { error } = await d.admin.from('company_settings').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', 1)
    if (error) return bad('설정을 저장하지 못했습니다.', 502)
    // 한도를 올렸으면 멈춰 있던 일을 바로 이어서 한다(아직 모자라면 다시 멈춘다).
    if (patch.daily_limit_usd !== undefined) await d.admin.from('company_jobs').update({ wait_until: null }).in('stage', ['intake', 'planning', 'working'])
    return { status: 200, body: { success: true }, kick: patch.daily_limit_usd !== undefined }
  }

  const id = String(body.id ?? '')
  if (!UUID.test(id)) return bad('어떤 일인지 알 수 없습니다.')
  const { data: job, error } = await d.admin.from('company_jobs').select('*').eq('id', id).maybeSingle()
  if (error) return bad('일을 불러오지 못했습니다.', 502)
  if (!job) return bad('일을 찾을 수 없습니다.', 404)

  if (mode === 'job-answer') {
    if (job.stage !== 'asking') return bad(CHANGED, 409)
    const all = body.useRecommended === true
    const items = answersToQa(job.questions ?? [], all ? [] : body.answers, job.ask_round)
    const note = str(body.note, 2000)
    if (note) items.push({ round: job.ask_round, kind: 'ask', q: '덧붙인 말', a: note })
    // '추천대로'면 더 묻지 않고 바로 계획서로 간다.
    const stage = all || job.ask_round >= MAX_ASK_ROUNDS ? 'planning' : 'intake'
    return move(d, id, ['asking'], { stage, qa: [...(job.qa ?? []), ...items], questions: [] }, { ask_round: job.ask_round })
  }

  if (mode === 'job-decide') {
    const version = { plan_version: Number(body.planVersion) }
    if (job.stage !== 'approval' || job.plan_version !== version.plan_version) return bad(CHANGED, 409)
    if (body.decision === 'reject') return move(d, id, ['approval'], { stage: 'stopped', error: '대표가 반려했습니다.' }, version)
    if (body.decision === 'revise') {
      const note = str(body.note, 2000)
      if (!note) return bad('무엇을 고칠지 적어 주세요.')
      const item: QaItem = { round: job.plan_version, kind: 'revise', q: '계획서에서 고칠 점', a: note }
      return move(d, id, ['approval'], { stage: 'planning', qa: [...(job.qa ?? []), item] }, version)
    }
    if (body.decision !== 'approve') return bad('결재 내용을 알 수 없습니다.')
    if (job.track !== 'dev') return move(d, id, ['approval'], { stage: 'working' }, version)

    // 앱 개발은 여기서 만들지 않는다. 개발 요청함에 등록하고 '진행'에서 기다린다.
    const moved = await move(d, id, ['approval'], { stage: 'working', current_note: '개발 요청함에 등록됨 · 개발 대기' }, version)
    if (moved.status !== 200) return moved
    const { data: dev, error: devError } = await d.admin.from('dev_requests')
      .insert({ created_by: uid, title: job.title.slice(0, 500), detail: job.plan, source: 'company-board', source_ref: id }).select('id').single()
    const link = devError ? { error: devError } : await d.admin.from('company_jobs').update({ dev_request_id: dev.id }).eq('id', id)
    if (link.error) {
      if (dev?.id) await d.admin.from('dev_requests').delete().eq('id', dev.id)
      await d.admin.from('company_jobs').update({ stage: 'approval', current_note: null }).eq('id', id).eq('stage', 'working')
      return bad('개발 요청함에 등록하지 못했습니다. 다시 눌러 주세요.', 502)
    }
    return { status: 200, body: { success: true, id, devRequestId: dev.id } }
  }

  if (mode === 'job-stop') return { ...(await move(d, id, ['intake', 'asking', 'planning', 'approval', 'working'], { stage: 'stopped', error: '대표가 멈췄습니다.' })), kick: false }
  if (mode === 'job-retry') return move(d, id, ['failed'], { stage: job.failed_stage || 'intake', failed_stage: null, error: null })
  return bad('알 수 없는 mode 입니다.')
}
