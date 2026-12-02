import { useCallback, useEffect, useMemo, useState } from 'react'
import { Building2, Loader2, RefreshCw, Send, Square, ArrowLeft, FileText, Inbox, PlayCircle, ListChecks } from 'lucide-react'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import {
  SJ_TABLES, getStatus, listCommands, listCompanies, pcOnline, readDoc, sendCommand,
  type SjAsk, type SjCommand, type SjCompany, type SjStatus
} from '@renderer/services/commercial/sjMarketingAdapter'

/**
 * SJ마케팅 (owner/admin only). 가상 회사를 만들고 팀 회의로 결과물을 만드는 도구.
 * 실행은 대표 PC의 SJ마케팅 서버가 하고, 이 화면은 Supabase로 기록을 보고 명령을 넣는다.
 * 문서 내용은 글자 그대로 보여 준다(HTML로 넣지 않음).
 */

type Tab = 'companies' | 'inbox' | 'command' | 'progress'
const TABS: { key: Tab; label: string; icon: typeof Building2 }[] = [
  { key: 'companies', label: '회사', icon: Building2 },
  { key: 'inbox', label: '결재함', icon: Inbox },
  { key: 'command', label: '명령', icon: PlayCircle },
  { key: 'progress', label: '진행', icon: ListChecks }
]
const STATUS_LABEL: Record<string, string> = { queued: 'PC 대기', taken: 'PC가 받음', running: '실행 중', done: '끝', error: '실패', stopped: '멈춤' }
const KIND_LABEL: Record<string, string> = { company: '회사 만들기', meeting: '회의', work: '할 일 실행', apply: '대표 답 반영', digest: '자료 정리', answer: '결재 답', stop: '멈추기' }
const TASK_LABEL: Record<string, string> = { todo: '할 일', doing: '하는 중', review: '검토', done: '끝', blocked: '막힘' }

const card = 'rounded-2xl border border-slate-800 bg-white p-4 shadow-sm'
const input = 'w-full rounded-lg border border-slate-800 px-3 py-2 text-sm text-slate-200 focus:outline-none'
const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60'
/** 대표 PC의 Claude Code 로그인 만료일 (PC가 sj_marketing_status.info.loginExpiresAt 로 올림) */
function loginInfo(s: SjStatus | null): { date: string; days: number } | null {
  const at = s?.info.loginExpiresAt
  if (!at) return null
  const t = new Date(at).getTime()
  if (!Number.isFinite(t)) return null
  return { date: new Date(t).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }), days: Math.ceil((t - Date.now()) / 86_400_000) }
}
const fmt = (s?: string | null): string => (s ? new Date(s).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-')

export default function SjMarketingPage(): JSX.Element {
  const [tab, setTab] = useState<Tab>('companies')
  const [companies, setCompanies] = useState<SjCompany[]>([])
  const [commands, setCommands] = useState<SjCommand[]>([])
  const [status, setStatus] = useState<SjStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [openId, setOpenId] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    const [co, cm, st] = await Promise.all([listCompanies(), listCommands(), getStatus()])
    if (co.ok) setCompanies(co.data)
    if (cm.ok) setCommands(cm.data)
    if (st.ok) setStatus(st.data)
    const bad = [co, cm, st].find((r) => !r.ok)
    setError(bad && !bad.ok ? bad.message : undefined)
    setLoading(false)
  }, [])
  useEffect(() => { void load() }, [load])
  useRealtimeSync(SJ_TABLES, () => { void load() })

  const online = pcOnline(status)
  const asks = useMemo(() => companies.flatMap((c) => (c.data.asks ?? []).filter((a) => a.status === '대기').map((a) => ({ co: c, a }))), [companies])
  const sentAsks = useMemo(() => new Set(commands.filter((c) => c.kind === 'answer' && ['queued', 'taken', 'running'].includes(c.status)).map((c) => `${String(c.payload.company)}#${String(c.payload.ask)}`)), [commands])

  const run = async (kind: Parameters<typeof sendCommand>[0], payload: Record<string, unknown>, done: string): Promise<boolean> => {
    const r = await sendCommand(kind, payload)
    if (!r.ok) { setError(r.message); return false }
    setError(undefined); setNotice(online ? done : done + ' (PC가 꺼져 있어 켜지면 실행합니다)'); void load()
    return true
  }

  const open = companies.find((c) => c.id === openId) ?? null
  const login = loginInfo(status)

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Building2 className="h-6 w-6 text-indigo-500" />
        <h1 className="text-xl font-bold text-slate-100">SJ마케팅</h1>
        <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-600">관리자 전용</span>
        <span className={['rounded-full border px-2 py-0.5 text-[10px] font-bold', online ? 'border-emerald-200 bg-emerald-50 text-emerald-600' : 'border-rose-200 bg-rose-50 text-rose-600'].join(' ')}>
          {online ? `대표 PC 연결됨${status?.info.loggedIn === false ? ' · Claude 로그인 필요' : ''}` : `대표 PC 꺼짐 (마지막 신호 ${fmt(status?.heartbeat)})`}
        </span>
        {login && status?.info.loggedIn !== false ? (
          <span title={`대표 PC의 Claude Code 로그인 만료: ${login.date}`} className={['rounded-full border px-2 py-0.5 text-[10px] font-bold', login.days <= 3 ? 'border-amber-200 bg-amber-50 text-amber-600' : 'border-slate-700 bg-slate-900 text-slate-500'].join(' ')}>
            Claude 로그인 {login.date}까지 ({login.days <= 0 ? '오늘 만료' : `${login.days}일 남음`})
          </span>
        ) : null}
        <button type="button" onClick={() => void load()} className="ml-auto inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-950"><RefreshCw className="h-3 w-3" /> 새로고침</button>
      </div>
      {status?.info.current ? <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12px] text-indigo-700">지금 실행 중: {status.info.current.title} (시작 {fmt(status.info.current.started)}){status.info.queue?.length ? ` · 대기 ${status.info.queue.length}건` : ''}</div> : null}
      {online && status?.info.loggedIn === false ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-600">
          대표 PC의 Claude Code 로그인이 필요합니다{status.info.authWhy ? ` (${status.info.authWhy})` : ''}. 보낸 명령은 실행되지 않으니, 대표 PC에서 다시 로그인한 뒤 보내 주세요.
        </div>
      ) : login && login.days <= 3 ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-700">
          대표 PC의 Claude Code 로그인이 {login.date}에 만료됩니다{login.days <= 0 ? '' : ` (${login.days}일 남음)`}. 만료되면 명령이 실행되지 않으니 미리 대표 PC에서 다시 로그인해 주세요.
        </div>
      ) : null}
      {error ? <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-600">{error}</div> : null}
      {notice ? <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-700">{notice}</div> : null}

      <div className="flex flex-wrap gap-1.5" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => { setTab(t.key); setNotice(undefined) }}
            className={['inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-semibold', tab === t.key ? 'border-indigo-500 bg-indigo-600 text-white' : 'border-slate-700 bg-white text-slate-300'].join(' ')}>
            <t.icon className="h-4 w-4" /> {t.label}{t.key === 'inbox' && asks.length ? ` ${asks.length}` : ''}
          </button>
        ))}
      </div>

      {loading ? <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…</div>
        : tab === 'companies' ? (open ? <CompanyDetail co={open} back={() => setOpenId(null)} /> : <CompanyList companies={companies} openIt={setOpenId} />)
        : tab === 'inbox' ? <InboxTab items={asks} sent={sentAsks} run={run} />
        : tab === 'command' ? <CommandTab companies={companies} status={status} run={run} />
        : <ProgressTab commands={commands} run={run} />}
    </div>
  )
}

function CompanyList({ companies, openIt }: { companies: SjCompany[]; openIt: (id: string) => void }): JSX.Element {
  if (!companies.length) return <div className={card}><p className="py-4 text-center text-sm text-slate-500">아직 올라온 회사가 없습니다. 명령 탭에서 회사를 만들거나, 대표 PC의 SJ마케팅 서버가 켜져 있는지 확인해 주세요.</p></div>
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {companies.map((c) => {
        const t = c.data.tasks ?? []
        const wait = (c.data.asks ?? []).filter((a) => a.status === '대기').length
        return (
          <button key={c.id} type="button" onClick={() => openIt(c.id)} className={card + ' text-left hover:border-indigo-300'}>
            <div className="flex items-center gap-2"><span className="font-bold text-slate-100">{c.name}</span>{c.data.test ? <span className="rounded bg-slate-800 px-1.5 text-[10px] text-slate-500">시험용</span> : null}</div>
            <p className="mt-1 text-[12px] text-slate-500">{c.data.oneLine || c.data.kind}</p>
            <p className="mt-2 text-[11px] text-slate-500">팀 {(c.data.teams ?? []).length} · 할 일 {t.filter((x) => x.status === 'done').length}/{t.length} 끝 · 결재 대기 {wait} · {fmt(c.updatedAt)}</p>
          </button>
        )
      })}
    </div>
  )
}

function CompanyDetail({ co, back }: { co: SjCompany; back: () => void }): JSX.Element {
  const d = co.data
  const [doc, setDoc] = useState<{ path: string; text: string } | null>(null)
  const [docErr, setDocErr] = useState<string>()
  const show = async (path: string): Promise<void> => {
    const r = await readDoc(co.id, path)
    if (r.ok) { setDoc({ path, text: r.data }); setDocErr(undefined) } else setDocErr(r.message)
  }
  const teamName = (id: string): string => d.teams?.find((t) => t.id === id)?.name ?? id
  return (
    <div className="space-y-3">
      <button type="button" onClick={back} className="inline-flex items-center gap-1 text-[12px] text-slate-400 hover:text-slate-200"><ArrowLeft className="h-3 w-3" /> 회사 목록</button>
      <div className={card}>
        <div className="text-lg font-bold text-slate-100">{co.name}</div>
        <p className="text-[12px] text-slate-500">{d.oneLine || d.kind} · 상태 {d.status ?? '-'} · 팀 {d.teamPick === 'manual' ? '직접 고름' : '알아서 고름'}</p>
      </div>

      <Section title={`팀 ${(d.teams ?? []).length}개`}>
        <div className="space-y-1.5">
          {(d.teams ?? []).map((t) => (
            <div key={t.id} className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[12px]">
              <div className="font-semibold text-slate-200">{t.name}</div>
              <div className="text-slate-300">{t.does}</div>
              {t.why ? <div className="mt-0.5 text-slate-500">고른 이유: {t.why}</div> : null}
            </div>
          ))}
        </div>
      </Section>

      {(d.ideas ?? []).length ? (
        <Section title="아이디어 비교 (모두 제안이며 확인된 사실이 아님)">
          <div className="space-y-1.5">
            {(d.ideas ?? []).map((i) => (
              <div key={i.id} className={['rounded-lg border p-2 text-[12px]', i.status === '고름' ? 'border-indigo-200 bg-indigo-50' : 'border-slate-800 bg-slate-950'].join(' ')}>
                <div className="font-semibold text-slate-200">{i.id} · {i.title} <span className="ml-1 text-[11px] font-bold text-indigo-600">{i.status}</span></div>
                {i.why ? <div className="text-slate-500">{i.why}</div> : null}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title={`할 일 ${(d.tasks ?? []).length}개`}>
        <div className="space-y-1">
          {(d.tasks ?? []).map((t) => (
            <div key={t.id} className="flex flex-wrap items-center gap-2 text-[12px] text-slate-300">
              <span className="rounded bg-slate-800 px-1.5 text-[10px] text-slate-500">{TASK_LABEL[t.status] ?? t.status}</span>
              <span>{t.id}. {t.title}</span><span className="text-slate-400">· {teamName(t.team)}</span>
            </div>
          ))}
        </div>
      </Section>

      {(d.meetings ?? []).length ? (
        <Section title="회의 결정">
          {(d.meetings ?? []).map((m) => (
            <div key={m.id} className="mb-2 text-[12px] text-slate-300">
              <div className="font-semibold text-slate-200">{m.date} {m.title}</div>
              <ul className="list-disc pl-5">{(m.decisions ?? []).map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          ))}
        </Section>
      ) : null}

      <Section title="문서">
        <div className="flex flex-wrap gap-1.5">
          {co.docs.map((p) => (
            <button key={p} type="button" onClick={() => void show(p)} className={['inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]', doc?.path === p ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-800 text-slate-300'].join(' ')}>
              <FileText className="h-3 w-3" /> {p}
            </button>
          ))}
        </div>
        {docErr ? <p className="mt-2 text-[12px] text-rose-600">{docErr}</p> : null}
        {doc ? <pre className="mt-3 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-950 p-3 text-[12px] leading-relaxed text-slate-200">{doc.text}</pre> : null}
      </Section>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }): JSX.Element {
  return <div className={card}><div className="mb-2 text-sm font-semibold text-slate-200">{title}</div>{children}</div>
}

type Run = (kind: Parameters<typeof sendCommand>[0], payload: Record<string, unknown>, done: string) => Promise<boolean>

function InboxTab({ items, sent, run }: { items: { co: SjCompany; a: SjAsk }[]; sent: Set<string>; run: Run }): JSX.Element {
  if (!items.length) return <div className={card}><p className="py-4 text-center text-sm text-slate-500">답을 기다리는 질문이 없습니다.</p></div>
  return <div className="grid gap-3 sm:grid-cols-2">{items.map(({ co, a }) => <AskCard key={co.id + a.id} co={co} a={a} sent={sent.has(`${co.id}#${a.id}`)} run={run} />)}</div>
}

function AskCard({ co, a, sent, run }: { co: SjCompany; a: SjAsk; sent: boolean; run: Run }): JSX.Element {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const answer = async (action: string, value: string): Promise<void> => {
    setBusy(true)
    await run('answer', { company: co.id, ask: a.id, action, answer: value.slice(0, 600) }, '답을 보냈습니다. 대표 PC가 회사 기록에 넣습니다.')
    setBusy(false)
  }
  const isApprove = a.type === '승인'
  return (
    <div className={card + (a.type === '결정' ? ' border-l-4 border-l-amber-400' : ' border-l-4 border-l-blue-500')}>
      <div className="text-[11px] text-slate-500"><span className="mr-1 rounded bg-slate-800 px-1.5 font-bold">{a.type}</span>{co.name}{a.from ? ` · ${a.from}` : ''}</div>
      <div className="mt-1 font-semibold text-slate-100">{a.key}</div>
      <p className="mt-1 text-[13px] text-slate-300">{a.q}</p>
      {a.cand ? <p className="mt-1 text-[12px] text-slate-500">자료에서 찾은 답: {a.cand.v}</p> : null}
      {sent ? <p className="mt-3 text-[12px] font-semibold text-emerald-600">답을 보냄 — 대표 PC가 반영하면 사라집니다.</p> : (
        <div className="mt-3 space-y-2">
          {a.options?.length ? <div className="flex flex-wrap gap-1.5">{a.options.map((o) => <button key={o} type="button" disabled={busy} onClick={() => void answer('answer', o)} className="rounded-full border border-slate-700 px-3 py-1 text-[12px] text-slate-300 hover:bg-slate-950">{o}</button>)}</div> : null}
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={600} placeholder={isApprove ? '메모 (선택)' : '답을 적어 주세요'} className={input} />
          <div className="flex flex-wrap gap-1.5">
            {a.cand ? <button type="button" disabled={busy} onClick={() => void answer('confirm', '')} className={btn + ' bg-slate-100 text-white'}>맞음</button> : null}
            {isApprove
              ? <button type="button" disabled={busy} onClick={() => void answer('approve', text)} className={btn + ' bg-slate-100 text-white'}>승인</button>
              : <button type="button" disabled={busy || !text.trim()} onClick={() => void answer('answer', text)} className={btn + ' bg-slate-100 text-white'}>답하기</button>}
            <button type="button" disabled={busy} onClick={() => void answer('reject', text)} className={btn + ' border border-slate-700 text-slate-300'}>안 하기(반려)</button>
          </div>
        </div>
      )}
    </div>
  )
}

function CommandTab({ companies, status, run }: { companies: SjCompany[]; status: SjStatus | null; run: Run }): JSX.Element {
  const [kind, setKind] = useState<'company' | 'meeting' | 'work' | 'apply'>('company')
  const [text, setText] = useState('')
  const [name, setName] = useState('')
  const [region, setRegion] = useState('')
  const [notes, setNotes] = useState('')
  const [teams, setTeams] = useState('auto')
  const [picked, setPicked] = useState<Set<string>>(new Set(['risk']))
  const [firstWork, setFirstWork] = useState(true)
  const [test, setTest] = useState(true)
  const [co, setCo] = useState('')
  const [cap, setCap] = useState('4')
  const [busy, setBusy] = useState(false)
  const catalog = status?.info.teams ?? []
  const depts = useMemo(() => Array.from(new Set(catalog.map((t) => t.dept))), [catalog])
  const capNum = Number(cap)
  const capOk = capNum >= 0.5 && capNum <= 20
  const needText = kind === 'company' || kind === 'meeting'
  const ok = capOk && (!needText || text.trim()) && (kind === 'company' || co) && (kind !== 'company' || teams !== 'pick' || picked.size > 1)

  const submit = async (): Promise<void> => {
    setBusy(true)
    const base = { cap: capNum }
    const payload = kind === 'company'
      ? { ...base, text: text.trim().slice(0, 1000), facts: { name: name.trim().slice(0, 60), region: region.trim().slice(0, 60), notes: notes.trim().slice(0, 1200) }, options: { maxTeams: teams === 'auto' || teams === 'pick' ? null : Number(teams), firstWork, test }, pick: teams === 'pick' ? Array.from(picked) : null }
      : { ...base, company: co, text: text.trim().slice(0, 1000) }
    const okSent = await run(kind, payload, `${KIND_LABEL[kind]} 명령을 보냈습니다. 진행 탭에서 볼 수 있습니다.`)
    setBusy(false)
    if (okSent) { setText(''); setNotes('') }
  }
  const toggle = (id: string): void => setPicked((p) => { const n = new Set(p); if (id !== 'risk') { if (n.has(id)) n.delete(id); else n.add(id) } return n })

  return (
    <div className={card + ' space-y-3'}>
      <div className="flex flex-wrap gap-1.5">
        {(['company', 'meeting', 'work', 'apply'] as const).map((k) => (
          <button key={k} type="button" onClick={() => setKind(k)} className={['rounded-lg border px-3 py-1.5 text-sm font-semibold', kind === k ? 'border-slate-100 bg-slate-100 text-white' : 'border-slate-700 text-slate-300'].join(' ')}>{KIND_LABEL[k]}</button>
        ))}
      </div>
      {kind !== 'company' ? (
        <label className="block text-[12px] text-slate-500">회사
          <select value={co} onChange={(e) => setCo(e.target.value)} className={input + ' mt-1'}>
            <option value="">회사를 골라 주세요</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      ) : null}
      {kind !== 'apply' ? (
        <label className="block text-[12px] text-slate-500">{kind === 'company' ? '어떤 회사를 만들까요?' : kind === 'meeting' ? '회의 안건' : '할 일 번호나 팀 (비우면 할 일 전부)'}
          <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} rows={2} placeholder={kind === 'company' ? '예: 광주 동네 반려견 산책 대행 회사' : kind === 'meeting' ? '예: 첫 고객 찾기' : '예: 3 5'} className={input + ' mt-1'} />
        </label>
      ) : <p className="text-[12px] text-slate-500">결재함에 답한 사실을 그 회사 결과물에 반영합니다.</p>}
      {kind === 'company' ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="회사 이름 (비우면 가칭)" className={input} />
            <input value={region} onChange={(e) => setRegion(e.target.value)} maxLength={60} placeholder="지역 (예: 광주)" className={input} />
          </div>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1200} rows={2} placeholder="대표가 아는 사실 — 하는 일, 고객, 강점, 예산 등 (모르면 비움, 지어내지 않음)" className={input} />
          <div className="flex flex-wrap items-center gap-3 text-[12px] text-slate-300">
            <label>팀 <select value={teams} onChange={(e) => setTeams(e.target.value)} className="ml-1 rounded-lg border border-slate-800 px-2 py-1 text-slate-200">
              <option value="auto">알아서 고르기 (추천)</option><option value="5">알아서 (최대 5팀)</option><option value="6">알아서 (최대 6팀)</option><option value="7">알아서 (최대 7팀)</option>
              <option value="pick" disabled={!catalog.length}>직접 고르기{catalog.length ? '' : ' (PC 연결 뒤 가능)'}</option>
            </select></label>
            <label className="inline-flex items-center gap-1"><input type="checkbox" checked={firstWork} onChange={(e) => setFirstWork(e.target.checked)} /> 첫 결과물까지 만들기</label>
            <label className="inline-flex items-center gap-1"><input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} /> 시험용 가상 회사</label>
          </div>
          <p className="text-[11px] text-slate-500">{teams === 'pick' ? '고른 팀을 모두 넣고' : '60개 팀 중 이 회사에 꼭 맞는 팀만 이유와 함께 고르고'}, 팀들이 아이디어를 내고 견줘 하나를 고른 뒤 {firstWork ? '첫 결과물까지 만듭니다.' : '할 일까지만 정합니다.'}</p>
          {teams === 'pick' ? (
            <div className="space-y-2 rounded-lg border border-slate-800 p-2">
              <p className="text-[11px] text-slate-500">고른 팀 {picked.size}개 (검토팀은 항상 들어감)</p>
              {depts.map((d) => (
                <details key={d} className="rounded border border-slate-800 p-1.5">
                  <summary className="cursor-pointer text-[12px] font-semibold text-slate-200">{d} {catalog.filter((t) => t.dept === d && picked.has(t.id)).length}/{catalog.filter((t) => t.dept === d).length}</summary>
                  <div className="mt-1 grid gap-1 sm:grid-cols-2">
                    {catalog.filter((t) => t.dept === d).map((t) => (
                      <label key={t.id} className="flex items-start gap-1.5 text-[12px] text-slate-300"><input type="checkbox" checked={picked.has(t.id)} disabled={t.id === 'risk'} onChange={() => toggle(t.id)} /><span><b>{t.name}</b>{t.does ? <span className="block text-[11px] text-slate-400">{t.does}</span> : null}</span></label>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      <label className="block text-[12px] text-slate-500">비용 상한(달러) — 여기에 닿으면 멈춥니다 (조금 넘을 수 있음, 0.5~20)
        <input value={cap} onChange={(e) => setCap(e.target.value)} inputMode="decimal" className={input + ' mt-1 max-w-[10rem]'} />
      </label>
      <button type="button" disabled={busy || !ok} onClick={() => void submit()} className={btn + ' bg-gradient-to-r from-blue-600 to-indigo-600 text-white'}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} 보내기</button>
      <p className="text-[11px] text-slate-500">보내면 대표 PC가 가져가 Claude Code로 실행합니다. AI 비용은 위 상한 안에서 듭니다.</p>
    </div>
  )
}

function ProgressTab({ commands, run }: { commands: SjCommand[]; run: Run }): JSX.Element {
  const list = commands.filter((c) => c.kind !== 'stop')
  if (!list.length) return <div className={card}><p className="py-4 text-center text-sm text-slate-500">보낸 명령이 없습니다.</p></div>
  return (
    <div className={card + ' space-y-2'}>
      {list.map((c) => (
        <div key={c.id} className="rounded-lg border border-slate-800 bg-slate-950 p-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className={['rounded px-1.5 text-[10px] font-bold', c.status === 'done' ? 'bg-emerald-50 text-emerald-700' : c.status === 'error' ? 'bg-rose-50 text-rose-700' : c.status === 'running' ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-800 text-slate-300'].join(' ')}>{STATUS_LABEL[c.status] ?? c.status}</span>
            <span className="font-semibold text-slate-200">{KIND_LABEL[c.kind] ?? c.kind}</span>
            <span className="text-slate-500">{String(c.payload.text ?? c.payload.company ?? '').slice(0, 60)}</span>
            <span className="ml-auto text-slate-400">{fmt(c.createdAt)}{c.cost != null ? ` · $${c.cost.toFixed(2)}` : ''}</span>
            {['queued', 'taken', 'running'].includes(c.status) && c.kind !== 'answer' ? (
              <button type="button" onClick={() => void run('stop', { command: c.id, job: c.jobId }, '멈추기를 보냈습니다.')} className="inline-flex items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-300"><Square className="h-3 w-3" /> 멈추기</button>
            ) : null}
          </div>
          {c.result ? <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] text-slate-300">{c.result}</pre> : null}
        </div>
      ))}
    </div>
  )
}
