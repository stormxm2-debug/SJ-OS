import { useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Loader2, Plus, Send, Trash2, UsersRound, AlertTriangle, Search, Copy, Check, FileText, Wrench } from 'lucide-react'
import { useIsMobile } from '@renderer/navigation/appTarget'
import { createRequest } from '@renderer/services/commercial/devRequestService'
import { AGENTS, agentOf, createRoom, deleteRoom, fetchTeam, listMessages, listRooms, runCommand, runSpec, type AgentKey, type AiRoom, type AiRoomMessage } from '@renderer/services/ai-room/aiRoomService'

/**
 * AI 협업방 — 명령을 넣으면 AI 팀이 역할을 나눠 차례로 처리하고, 대화가 방마다 남는다. (대표 전용)
 * 팀장이 일을 나누고(계획) → 팀원이 차례로 작업 → 팀장이 최종 정리.
 * 이 팀은 글로 답한다 — 앱 화면을 고치거나 문자·팩스를 보내는 실행은 하지 않는다.
 * 흰 카드 + 진한 글자(고정 hex) 대비 규칙 준수.
 */

const EXAMPLES = [
  '다음 달 신입 FC 5명 교육 일정표를 주 단위로 짜줘',
  '유병자 간편보험을 처음 듣는 고객에게 보낼 안내 문자 3가지 버전',
  '갑상선 결절로 추적검사 중인 고객, 가입 전에 확인할 것 정리해줘',
  '우리 앱 보장분석 화면을 더 좋게 만들 아이디어 10개와 우선순위'
]

/** 아주 가벼운 마크다운 표시 — 제목·목록·굵게만. 나머지는 줄바꿈 그대로. */
function renderInline(text: string, key: string): JSX.Element {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return (
    <span key={key}>
      {parts.map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4 ? <b key={i} className="font-extrabold text-[#0e1e3a]">{p.slice(2, -2)}</b> : <span key={i}>{p}</span>))}
    </span>
  )
}
function MessageBody({ text }: { text: string }): JSX.Element {
  const lines = text.replace(/\r/g, '').split('\n')
  // ``` 코드 블록(기획서의 화면 그림)은 칸이 어긋나지 않게 고정폭으로 묶어 보여 준다.
  let inCode = false
  const codeLine: boolean[] = lines.map((l) => {
    if (/^\s*```/.test(l)) {
      inCode = !inCode
      return false
    }
    return inCode
  })
  return (
    <div className="space-y-1 text-[13px] leading-relaxed text-[#334155]">
      {lines.map((raw, i) => {
        if (/^\s*```/.test(raw)) return null
        if (codeLine[i]) return <div key={i} className="!mt-0 overflow-x-auto whitespace-pre bg-[#f1f5f9] px-2 font-mono text-[12px] leading-snug text-[#0e1e3a]">{raw || ' '}</div>
        const line = raw.trimEnd()
        if (!line.trim()) return <div key={i} className="h-1" />
        const h = line.match(/^(#{1,4})\s+(.*)$/)
        if (h) return <div key={i} className="pt-1 text-[14px] font-extrabold text-[#0e1e3a]">{renderInline(h[2], `h${i}`)}</div>
        const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/)
        if (li) {
          const mark = line.trim().match(/^(\d+[.)])/)?.[1] ?? '•'
          return (
            <div key={i} className="flex gap-1.5 pl-1">
              <span className="shrink-0 font-bold text-[#64748b]">{mark}</span>
              <span className="min-w-0 flex-1 break-words">{renderInline(li[1], `l${i}`)}</span>
            </div>
          )
        }
        if (/^\s*\|.*\|\s*$/.test(line)) return <div key={i} className="overflow-x-auto whitespace-pre font-mono text-[12px] text-[#334155]">{line}</div>
        if (/^\s*-{3,}\s*$/.test(line)) return <div key={i} className="my-1 border-t border-[#e2e8f0]" />
        return <p key={i} className="break-words">{renderInline(line, `p${i}`)}</p>
      })}
    </div>
  )
}

export default function AiRoomPage(): JSX.Element {
  const isMobile = useIsMobile()
  const [rooms, setRooms] = useState<AiRoom[]>([])
  const [roomId, setRoomId] = useState<string | null>(null)
  const [messages, setMessages] = useState<AiRoomMessage[]>([])
  const [loading, setLoading] = useState(true)
  const [note, setNote] = useState<string | undefined>()
  const [input, setInput] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [working, setWorking] = useState<{ agent: AgentKey; note?: string } | null>(null)
  const [planned, setPlanned] = useState<AgentKey[]>([])
  const [done, setDone] = useState<AgentKey[]>([])
  const [busy, setBusy] = useState(false)
  /** 입력 방식 — 일반 명령 / 기획서 만들기 */
  const [specMode, setSpecMode] = useState(false)
  /** 개발 요청함으로 보낸 기획서(메시지 id) */
  const [sentIds, setSentIds] = useState<string[]>([])
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  /** 팀원별 담당 AI(서버 기준). 비어 있으면 Claude 로 표시. */
  const [team, setTeam] = useState<Record<string, string>>({})

  const reloadRooms = async (pick?: string): Promise<void> => {
    const r = await listRooms()
    if (!r.ok) setNote(r.error)
    setRooms(r.rooms)
    setLoading(false)
    if (pick) setRoomId(pick)
    else setRoomId((cur) => cur ?? r.rooms[0]?.id ?? null)
  }
  useEffect(() => {
    void reloadRooms()
    void fetchTeam().then(setTeam)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!roomId) {
      setMessages([])
      return
    }
    let active = true
    void listMessages(roomId).then((r) => {
      if (!active) return
      if (!r.ok) setNote(r.error)
      setMessages(r.messages)
    })
    return () => {
      active = false
    }
  }, [roomId])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, working])

  const room = useMemo(() => rooms.find((r) => r.id === roomId) ?? null, [rooms, roomId])

  const addRoom = async (titleArg?: string): Promise<string | null> => {
    const r = await createRoom(titleArg ?? newTitle)
    if (!r.ok || !r.room) {
      setNote(r.error)
      return null
    }
    setNewTitle('')
    setNote(undefined)
    await reloadRooms(r.room.id)
    return r.room.id
  }

  const removeRoom = async (r: AiRoom): Promise<void> => {
    if (busy) return
    if (!window.confirm(`'${r.title}' 방과 그 안의 대화를 모두 삭제할까요? 되돌릴 수 없습니다.`)) return
    const ok = await deleteRoom(r.id)
    if (!ok) return setNote('방을 삭제하지 못했습니다.')
    if (roomId === r.id) setRoomId(null)
    await reloadRooms()
  }

  const send = async (textArg?: string): Promise<void> => {
    const text = (textArg ?? input).trim()
    if (!text || busy) return
    setBusy(true)
    setNote(undefined)
    setPlanned([])
    setDone([])
    let id = roomId
    let history = messages
    if (!id) {
      id = await addRoom(text.slice(0, 24))
      history = []
      if (!id) {
        setBusy(false)
        return
      }
    }
    setInput('')
    // 방 이름이 "첫 명령 앞부분 그대로"(자동으로 붙은 이름)면 이번에 주제 이름으로 바꾼다. 직접 지은 이름은 건드리지 않는다.
    const firstText = history.find((m) => m.author === 'user')?.content ?? text
    const currentTitle = rooms.find((r) => r.id === id)?.title ?? firstText.slice(0, 24).trim()
    const autoTitle = currentTitle === firstText.slice(0, 24).trim()
    const res = await (specMode ? runSpec : runCommand)(id, text, history, {
      onMessage: (m) => {
        setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))
        if (m.author !== 'user' && m.author !== 'lead') setDone((prev) => [...prev, m.author as AgentKey])
      },
      onWorking: (agent, n) => setWorking(agent ? { agent, note: n } : null),
      onPlan: (steps) => setPlanned(steps.map((s) => s.agent))
    }, { autoTitle })
    if (!res.ok) setNote(res.error ?? '진행 중 오류가 발생했습니다.')
    setBusy(false)
    void reloadRooms(id)
  }

  /** 완성된 기획서를 개발 요청함에 넣는다 — 개발 담당(Claude Code)이 거기서 읽어 끝까지 만든다. */
  const sendToDev = async (m: AiRoomMessage): Promise<void> => {
    if (sentIds.includes(m.id)) return
    const title = String(m.meta?.title ?? '').trim() || room?.title || 'AI 협업방 기획서'
    try {
      await createRequest({ title: `[기획서] ${title}`, detail: m.content, source: 'ai-room', sourceRef: m.id })
      setSentIds((prev) => [...prev, m.id])
      setNote(undefined)
    } catch (e) {
      setNote(`개발 요청함에 넣지 못했습니다: ${e instanceof Error ? e.message : '알 수 없는 오류'}`)
    }
  }

  const copy = async (m: AiRoomMessage): Promise<void> => {
    try {
      await navigator.clipboard.writeText(m.content)
      setCopiedId(m.id)
      window.setTimeout(() => setCopiedId((cur) => (cur === m.id ? null : cur)), 1500)
    } catch {
      setNote('복사하지 못했습니다. 글을 길게 눌러 직접 복사해 주세요.')
    }
  }

  const statusOf = (key: AgentKey): { text: string; cls: string } => {
    if (working?.agent === key) return { text: '작업 중', cls: 'bg-[#fef3c7] text-[#92400e]' }
    if (done.includes(key)) return { text: '완료', cls: 'bg-[#d1fae5] text-[#065f46]' }
    if (planned.includes(key)) return { text: '차례 대기', cls: 'bg-[#e0f2fe] text-[#075985]' }
    return { text: '대기', cls: 'bg-[#f1f5f9] text-[#64748b]' }
  }

  const teamPanel = (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a]">
      <div className="mb-2 flex items-center gap-1.5 text-[12px] font-extrabold text-[#0e1e3a]">
        <UsersRound className="h-4 w-4 text-[#4f46e5]" /> AI 팀 ({AGENTS.length})
      </div>
      <div className={isMobile ? 'flex flex-wrap gap-1.5' : 'space-y-1.5'}>
        {AGENTS.map((a) => {
          const st = statusOf(a.key)
          return (
            <div key={a.key} className={['rounded-xl border border-[#e2e8f0] bg-white px-2.5 py-2', isMobile ? 'flex items-center gap-1.5' : ''].join(' ')}>
              <div className="flex items-center gap-1.5">
                <span className="rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ backgroundColor: a.bg, color: a.color }}>{a.name}</span>
                <span className={['rounded-full px-1.5 py-0.5 text-[10px] font-bold', st.cls].join(' ')}>{st.text}</span>
                <span className={['whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-bold', (team[a.key] ?? 'Claude') === 'Claude' ? 'bg-[#f1f5f9] text-[#475569]' : 'bg-[#0e1e3a] text-[#e6c877]'].join(' ')}>{team[a.key] ?? 'Claude'}</span>
              </div>
              {!isMobile ? <div className="mt-1 text-[11px] font-medium text-[#64748b]">{a.role}</div> : null}
            </div>
          )
        })}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-[#64748b]">
        키를 등록하면 조사는 퍼플렉시티, 분석은 제미나이, 검토는 GPT가 맡습니다. 등록 전이거나 호출이 실패하면 Claude가 대신합니다.
      </p>
    </div>
  )

  const roomsPanel = (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a]">
      <div className="mb-2 text-[12px] font-extrabold text-[#0e1e3a]">작업방</div>
      <div className="flex gap-1.5">
        <input
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void addRoom()
          }}
          placeholder="새 방 이름"
          className="min-w-0 flex-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[13px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#4f46e5]"
        />
        <button type="button" onClick={() => void addRoom()} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[12px] font-bold text-white hover:brightness-125">
          <Plus className="h-3.5 w-3.5" /> 만들기
        </button>
      </div>
      <div className="mt-2 max-h-[260px] space-y-1 overflow-y-auto">
        {loading ? (
          <p className="text-[12px] text-[#64748b]">불러오는 중…</p>
        ) : rooms.length === 0 ? (
          <p className="text-[12px] text-[#64748b]">아직 방이 없습니다. 아래에 명령을 넣으면 방이 자동으로 만들어집니다.</p>
        ) : (
          rooms.map((r) => (
            <div key={r.id} className={['flex items-center gap-1 rounded-lg border px-2 py-1.5', roomId === r.id ? 'border-[#4f46e5] bg-[#eef2ff]' : 'border-[#e2e8f0] bg-white'].join(' ')}>
              <button type="button" onClick={() => !busy && setRoomId(r.id)} className="min-w-0 flex-1 truncate text-left text-[13px] font-bold text-[#0e1e3a]">
                {r.title || '이름 없는 방'}
              </button>
              <button type="button" onClick={() => void removeRoom(r)} aria-label="방 삭제" className="shrink-0 rounded p-1 text-[#94a3b8] hover:text-[#be123c]">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )

  return (
    <div className={isMobile ? 'space-y-3' : 'grid grid-cols-[270px_minmax(0,1fr)] gap-4'}>
      <div className="space-y-3">
        {roomsPanel}
        {teamPanel}
      </div>

      <div className="flex min-h-[520px] flex-col rounded-2xl border border-[#e2e8f0] bg-white text-[#0e1e3a]">
        <div className="flex items-center gap-2 border-b border-[#e2e8f0] px-4 py-3">
          <Bot className="h-4 w-4 text-[#4f46e5]" />
          <span className="min-w-0 flex-1 truncate text-[15px] font-extrabold text-[#0e1e3a]">{room?.title || 'AI 협업방'}</span>
          <span className="shrink-0 text-[11px] font-semibold text-[#64748b]">명령 → 팀장이 나눔 → 팀원 작업 → 정리</span>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {messages.length === 0 && !busy ? (
            <div className="space-y-2 rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8fafc] p-4">
              <p className="text-[13px] font-bold text-[#0e1e3a]">무엇이든 시켜 보세요. 팀장이 일을 나누고 팀원들이 차례로 처리합니다.</p>
              <p className="text-[12px] leading-relaxed text-[#64748b]">
                이 팀은 조사·분석·문서 작성·검토를 글로 해 드립니다. 앱 화면을 직접 고치거나 문자·팩스를 보내는 실행은 하지 않습니다(초안과 계획까지).
              </p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {EXAMPLES.map((ex) => (
                  <button key={ex} type="button" onClick={() => setInput(ex)} className="rounded-full border border-[#c7d2fe] bg-[#eef2ff] px-3 py-1.5 text-left text-[12px] font-semibold text-[#4338ca] hover:brightness-95">
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {messages.map((m) => {
            if (m.author === 'user') {
              return (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[#0e1e3a] px-3.5 py-2.5 text-[13px] leading-relaxed text-white">
                    <div className="mb-0.5 text-[10px] font-bold text-[#e6c877]">대표</div>
                    <div className="whitespace-pre-wrap break-words">{m.content}</div>
                  </div>
                </div>
              )
            }
            const a = agentOf(m.author)
            const kind = String(m.meta?.kind ?? '')
            const steps = Array.isArray(m.meta?.steps) ? (m.meta?.steps as { agent: string; instruction: string }[]) : []
            return (
              <div key={m.id} className="flex justify-start">
                <div className={['max-w-[92%] rounded-2xl rounded-bl-md border bg-white px-3.5 py-2.5', kind === 'final' || kind === 'answer' || kind === 'spec' ? 'border-[#e6c877] ring-1 ring-[#e6c877]' : 'border-[#e2e8f0]'].join(' ')}>
                  <div className="mb-1 flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ backgroundColor: a?.bg ?? '#f1f5f9', color: a?.color ?? '#334155' }}>{a?.name ?? m.author}</span>
                    {kind === 'final' ? <span className="rounded-full bg-[#0e1e3a] px-2 py-0.5 text-[10px] font-extrabold text-[#e6c877]">최종 정리</span> : null}
                    {kind === 'spec' ? <span className="rounded-full bg-[#0e1e3a] px-2 py-0.5 text-[10px] font-extrabold text-[#e6c877]">기획서</span> : null}
                    {kind === 'spec-ask' ? <span className="rounded-full bg-[#fef3c7] px-2 py-0.5 text-[10px] font-extrabold text-[#92400e]">기획서 질문</span> : null}
                    {kind === 'plan' ? <span className="rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[10px] font-bold text-[#475569]">진행 계획</span> : null}
                    {typeof m.meta?.provider === 'string' && m.meta.provider !== 'Claude' ? (
                      <span className="rounded-full bg-[#0e1e3a] px-2 py-0.5 text-[10px] font-extrabold text-[#e6c877]">{m.meta.provider}</span>
                    ) : null}
                    {m.meta?.searched ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-[#e0f2fe] px-2 py-0.5 text-[10px] font-bold text-[#075985]">
                        <Search className="h-3 w-3" /> 웹 검색 사용
                      </span>
                    ) : null}
                    <button type="button" onClick={() => void copy(m)} aria-label="복사" className="ml-auto inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-bold text-[#64748b] hover:text-[#0e1e3a]">
                      {copiedId === m.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {copiedId === m.id ? '복사됨' : '복사'}
                    </button>
                  </div>
                  <MessageBody text={m.content} />
                  {kind === 'spec' ? (
                    <div className="mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
                      <div className="text-[12px] font-semibold leading-relaxed text-[#334155]">
                        고칠 곳이 있으면 아래에 적어 보내세요(기획서 만들기 상태 그대로). 맞으면 개발 요청함으로 보내고, 개발 담당에게 "개발 요청함 기획서 진행해줘"라고 하면 됩니다.
                      </div>
                      <button
                        type="button"
                        onClick={() => void sendToDev(m)}
                        disabled={sentIds.includes(m.id)}
                        className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#0e1e3a] px-3 py-1.5 text-[12px] font-extrabold text-white hover:brightness-125 disabled:bg-[#d1fae5] disabled:text-[#065f46]"
                      >
                        {sentIds.includes(m.id) ? <Check className="h-3.5 w-3.5" /> : <Wrench className="h-3.5 w-3.5" />}
                        {sentIds.includes(m.id) ? '개발 요청함에 넣었습니다' : '개발 요청함으로 보내기'}
                      </button>
                    </div>
                  ) : null}
                  {typeof m.meta?.fallback === 'string' && m.meta.fallback ? (
                    <div className="mt-2 rounded-lg border border-[#fcd34d] bg-[#fef3c7] px-2 py-1 text-[11px] font-semibold text-[#92400e]">{m.meta.fallback}</div>
                  ) : null}
                  {steps.length > 0 ? (
                    <div className="mt-2 space-y-1 rounded-xl bg-[#f8fafc] p-2">
                      {steps.map((s, i) => (
                        <div key={i} className="flex gap-1.5 text-[12px] text-[#334155]">
                          <span className="shrink-0 self-start whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-extrabold" style={{ backgroundColor: agentOf(s.agent)?.bg ?? '#f1f5f9', color: agentOf(s.agent)?.color ?? '#334155' }}>
                            {i + 1}. {agentOf(s.agent)?.name ?? s.agent}
                          </span>
                          <span className="min-w-0 flex-1 break-words">{s.instruction}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}

          {working ? (
            <div className="flex items-center gap-2 text-[12px] font-semibold text-[#475569]">
              <Loader2 className="h-4 w-4 animate-spin text-[#4f46e5]" />
              <span className="rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ backgroundColor: agentOf(working.agent)?.bg, color: agentOf(working.agent)?.color }}>{agentOf(working.agent)?.name}</span>
              <span className="min-w-0 flex-1 truncate">{working.note ?? '작업 중'}…</span>
            </div>
          ) : null}
          <div ref={endRef} />
        </div>

        {note ? (
          <div className="mx-4 mb-2 flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-[#92400e]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {note}
          </div>
        ) : null}

        <div className="border-t border-[#e2e8f0] p-3">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {([[false, '일반 명령', Send], [true, '기획서 만들기', FileText]] as const).map(([v, label, Icon]) => (
              <button
                key={label}
                type="button"
                onClick={() => setSpecMode(v)}
                disabled={busy}
                className={['inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-extrabold', specMode === v ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : 'border-[#cbd5e1] bg-white text-[#475569]'].join(' ')}
              >
                <Icon className="h-3.5 w-3.5" /> {label}
              </button>
            ))}
            {specMode ? <span className="text-[11px] font-semibold text-[#475569]">만들고 싶은 기능을 적으면 팀장이 한 번에 묻고 개발용 기획서를 씁니다.</span> : null}
          </div>
          <div className="flex items-end gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  void send()
                }
              }}
              rows={isMobile ? 2 : 3}
              disabled={busy}
              placeholder={specMode ? '만들고 싶은 기능을 적으세요. 예: 고객별 보험료 납입 현황을 한눈에 보는 화면' : 'AI 팀에게 시킬 일을 적으세요. (Ctrl+Enter 로 보내기)'}
              className="min-w-0 flex-1 resize-none rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[14px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#4f46e5] disabled:opacity-60"
            />
            <button
              type="button"
              onClick={() => void send()}
              disabled={busy || !input.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#4f46e5] px-4 py-2.5 text-[14px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} {busy ? '진행 중' : '보내기'}
            </button>
          </div>
          <p className="mt-1.5 text-[11px] font-medium text-[#94a3b8]">팀원이 차례로 일하므로 한 번에 1~3분 걸릴 수 있습니다. 고객 주민번호 같은 민감한 정보는 넣지 마세요. 약관·지급·법규 내용은 원문으로 확인하세요.</p>
        </div>
      </div>
    </div>
  )
}
