import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import AiLane from '@renderer/components/company-board/AiLane'
import JobPanel from '@renderer/components/company-board/JobPanel'
import OperationCard from '@renderer/components/company-board/OperationCard'
import ReplayBar, { type DayPick } from '@renderer/components/company-board/ReplayBar'
import StaffLane from '@renderer/components/company-board/StaffLane'
import { BTN_MAIN, BTN_SUB, FIELD, FOCUS, STAGE_TONE } from '@renderer/components/company-board/ui'
import { useIsMobile } from '@renderer/navigation/appTarget'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { canAccessRoute } from '@renderer/navigation/roleAccess'
import { useSession } from '@renderer/navigation/SessionContext'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { activityBins, agoText, aiBoardAt, eventsByJob, kstDate, kstDay, playWindow, staffBoardAt, type StaffColumn } from '@renderer/services/company-board/boardModel'
import { BOARD_RT_TABLES, createJob, loadBoard, type BoardData } from '@renderer/services/company-board/companyBoardService'

/**
 * 회사 상황판 — 명령이 역질문·계획서·결재를 거쳐 완료까지 가는 길(AI 팀)과
 * 직원 업무(DB 배정 → 계약)를 한 화면에서 실시간으로 보고, 지난 흐름을 되돌려 본다.
 * 대표·관리자만 연다(roleAccess + RLS). 고객 이름은 서버가 가려서 보낸다.
 */

const PANEL = 'rounded-[22px] border border-[#e2e8f0] bg-white p-5 text-[#0e1e3a]'
const PLAY_MS = 24_000

function Skeleton({ vertical }: { vertical: boolean }): JSX.Element {
  return (
    <div role="status" aria-label="불러오는 중" className={vertical ? 'space-y-3' : 'grid grid-cols-6 gap-3'}>
      {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-24 rounded-xl bg-[#f1f5f9]" />)}
    </div>
  )
}

export default function CompanyBoardPage(): JSX.Element {
  const isMobile = useIsMobile()
  const { navigate } = useNavigation()
  const { session } = useSession()
  const [day, setDay] = useState<DayPick>('today')
  const [now, setNow] = useState(() => Date.now())
  const [data, setData] = useState<{ from: number; board: BoardData } | null>(null)
  const [error, setError] = useState('')
  /** 되돌려 보는 시각. null 이면 지금(오늘) 또는 그날의 끝 */
  const [cursor, setCursor] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [openStaff, setOpenStaff] = useState<StaffColumn | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [command, setCommand] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')

  const today = kstDay(now).from
  const range = useMemo(() => (day === 'today' ? kstDay(today) : day === 'yesterday' ? kstDay(today, -1) : kstDate(day) ?? kstDay(today)), [day, today])
  const isToday = range.from === today

  const wanted = useRef(range.from)
  wanted.current = range.from
  const load = useCallback(async (): Promise<void> => {
    const r = await loadBoard(range.from, range.to)
    if (wanted.current !== range.from) return // 그 사이 다른 날을 골랐다
    setNow(Date.now())
    if (!r.ok) return setError(r.error)
    setError('')
    setData({ from: range.from, board: r.data })
  }, [range.from, range.to])
  useEffect(() => { void load() }, [load])
  useRealtimeSync(BOARD_RT_TABLES, () => void load())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 20_000)
    return () => window.clearInterval(t)
  }, [])

  const board = data?.from === range.from ? data.board : null
  const end = isToday ? now : range.to
  const live = isToday && cursor === null
  const at = cursor ?? end
  const byJob = useMemo(() => eventsByJob(board?.events ?? []), [board])
  const ai = useMemo(() => aiBoardAt(board?.jobs ?? [], byJob, at), [board, byJob, at])
  const staff = useMemo(() => staffBoardAt(board?.staff ?? [], at), [board, at])
  const bins = useMemo(() => activityBins(board?.events ?? [], board?.staff ?? [], range.from, range.to), [board, range.from, range.to])
  const span = useMemo(() => (board ? playWindow(board.events, board.staff, range.from, end) : null), [board, range.from, end])

  const spanRef = useRef(span)
  spanRef.current = span
  useEffect(() => {
    if (!playing) return
    const t = window.setInterval(() => {
      const s = spanRef.current
      if (!s) return setPlaying(false)
      setCursor((c) => Math.min(s.stop, (c ?? s.start) + ((s.stop - s.start) / PLAY_MS) * 120))
    }, 120)
    return () => window.clearInterval(t)
  }, [playing])
  useEffect(() => {
    if (playing && span && cursor !== null && cursor >= span.stop) {
      setPlaying(false)
      setCursor(null) // 끝까지 보면 오늘은 지금으로, 지난날은 그날의 끝으로
    }
  }, [playing, span, cursor])

  const pickDay = (d: DayPick): void => { setDay(d); setCursor(null); setPlaying(false); setOpenStaff(null); setShowAll(false) }
  const play = (): void => {
    if (playing) return setPlaying(false)
    if (!span) return
    setCursor((c) => (c === null || c >= span.stop ? span.start : c))
    setPlaying(true)
  }

  const send = async (): Promise<void> => {
    const text = command.trim()
    if (!text || sending) return
    setSending(true)
    setSendError('')
    const r = await createJob(text)
    setSending(false)
    if (!r.ok) return setSendError(r.error)
    setCommand('')
    pickDay('today')
    await load()
    if (r.data.id) setSelected(r.data.id)
  }

  const jobs = board?.jobs ?? []
  const mine = isToday ? jobs.filter((j) => ['asking', 'approval', 'failed'].includes(j.stage)).reverse() : []
  const picked = jobs.find((j) => j.id === selected) ?? null
  const staffTotal = Object.values(staff).reduce((a, c) => a + c.passed.length + c.upcoming.length, 0)

  return (
    <div className="mx-auto max-w-[1400px] space-y-4 text-[#0e1e3a]">
      <div className={isMobile ? 'space-y-4' : 'grid grid-cols-[minmax(0,1fr)_300px] gap-4'}>
        <form className={PANEL} onSubmit={(e) => { e.preventDefault(); void send() }}>
          <label htmlFor="company-command" className="text-[18px] font-extrabold">무엇을 시킬까요?</label>
          <textarea
            id="company-command" value={command} onChange={(e) => setCommand(e.target.value)} rows={isMobile ? 3 : 2} maxLength={6000}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send() } }}
            placeholder="예: 신입 설계사 첫 주 교육 일정표 만들어 줘" className={`${FIELD} mt-2 block w-full text-[15.5px] leading-relaxed`}
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="submit" disabled={sending || !command.trim()} className={BTN_MAIN}>{sending ? '넣는 중' : '명령 넣기'}</button>
            <p className="min-w-0 flex-1 text-[14px] text-[#475569]">먼저 되묻고 계획서를 올립니다. 결재하시기 전에는 시작하지 않습니다. 간단한 질문에는 바로 답합니다.</p>
          </div>
          {sendError ? <p role="alert" className="mt-2 text-[14px] font-bold text-[#be123c]">{sendError}</p> : null}
        </form>
        <div className={PANEL}>{board ? <OperationCard settings={board.settings} spent={board.spentTodayUsd} onChanged={() => void load()} /> : error ? <p className="text-[14px] text-[#475569]">연결되면 자동 운영과 AI 비용이 여기에 보입니다.</p> : <div className="h-28 rounded-xl bg-[#f1f5f9]" />}</div>
      </div>

      {error ? (
        <div role="alert" className={`${PANEL} flex flex-wrap items-center justify-between gap-3`}>
          <p className="text-[14.5px] font-bold text-[#be123c]">{error}</p>
          <button type="button" onClick={() => void load()} className={BTN_SUB}>다시 불러오기</button>
        </div>
      ) : null}

      {mine.length ? (
        <section className={PANEL}>
          <h2 className="text-[16px] font-extrabold">대표님을 기다리는 일 {mine.length}건</h2>
          <ul className="mt-1 divide-y divide-[#e2e8f0]">
            {mine.map((j) => (
              <li key={j.id}>
                <button type="button" onClick={() => setSelected(j.id)} className={`flex min-h-[48px] w-full items-center gap-3 rounded-lg px-1 text-left hover:bg-[#f1f5f9] ${FOCUS}`}>
                  <span className={`shrink-0 rounded-lg px-2 py-0.5 text-[13px] font-extrabold ${STAGE_TONE[j.stage]}`}>{j.stage === 'asking' ? '답 필요' : j.stage === 'approval' ? '결재 필요' : '확인 필요'}</span>
                  <span className="min-w-0 flex-1 truncate text-[15px] font-bold text-[#0e1e3a]">{j.title || j.command}</span>
                  <span className="shrink-0 text-[13.5px] text-[#64748b]">{agoText(new Date((byJob.get(j.id) ?? []).filter((e) => e.kind === 'stage').at(-1)?.at ?? j.createdAt).getTime(), now)}{' '}기다림</span>
                  <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[#64748b]" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {error && !board ? null : <section className={PANEL} aria-label="보는 시각">
        <ReplayBar
          day={day} onDay={pickDay} now={now} from={range.from} end={end} at={at} live={live} playing={playing} canPlay={span !== null} bins={bins}
          onSeek={(t) => { setPlaying(false); setCursor(isToday && t >= now - 60_000 ? null : t) }} onPlay={play} onLive={() => { setPlaying(false); setCursor(null) }}
        />
      </section>}

      {error && !board ? null : <section className={PANEL}>
        <h2 className="mb-4 text-[16px] font-extrabold">AI 팀 흐름</h2>
        {board ? (
          <>
            <AiLane board={ai} now={at} live={live} vertical={isMobile} selectedId={selected} onSelect={(id) => setSelected((c) => (c === id ? null : id))} showAll={showAll} onShowAll={() => setShowAll(true)} />
            {jobs.length ? null : <p className="mt-4 text-[14.5px] text-[#475569]">{isToday ? '아직 넣은 명령이 없습니다. 맨 위 칸에 시킬 일을 적으면 여기서 움직이기 시작합니다.' : '이 날은 AI 팀이 한 일이 없습니다.'}</p>}
          </>
        ) : <Skeleton vertical={isMobile} />}
      </section>}

      {picked ? (
        <JobPanel
          job={picked} events={byJob.get(picked.id) ?? []} canOpenDevRequests={canAccessRoute(session.role, 'dev-requests')} onOpenDevRequests={() => navigate({ name: 'dev-requests' })}
          onClose={() => setSelected(null)} onChanged={() => void load()}
        />
      ) : null}

      {error && !board ? null : <section className={PANEL}>
        <h2 className="mb-4 text-[16px] font-extrabold">직원 업무 흐름</h2>
        {board ? (
          <>
            <StaffLane board={staff} stuck={live ? board.stuck : []} now={at} vertical={isMobile} open={openStaff} onOpen={setOpenStaff} />
            <p className="mt-4 text-[13.5px] text-[#64748b]">{staffTotal ? '' : '이 날은 아직 직원 기록이 없습니다. '}직원이 앱에 입력한 시각 기준입니다. 고객 이름은 가려서 보여 줍니다.</p>
          </>
        ) : <Skeleton vertical={isMobile} />}
      </section>}
    </div>
  )
}
