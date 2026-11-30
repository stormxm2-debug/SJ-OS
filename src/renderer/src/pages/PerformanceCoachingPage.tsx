import { useCallback, useEffect, useState } from 'react'
import { Target, ChevronLeft, ChevronRight, Loader2, AlertTriangle, MessageSquarePlus, Trash2, Save, TrendingDown } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import {
  currentMonth,
  shiftMonth,
  getMonthlyTarget,
  setMonthlyTarget,
  listStaffPerformance,
  listNotes,
  addNote,
  deleteNote,
  won,
  type StaffPerf,
  type CoachingNote
} from '@renderer/services/commercial/performanceCoachingService'

/**
 * 실적 미달자 관리(코칭·면담) — 대표·관리자 전용.
 * 월 공통 목표금액을 설정하면, 이번달 실적 합계가 그 미만인 활성 FC를 미달자로 추려
 * 보여주고, 미달자별로 면담 기록을 남긴다(면담 메모는 직원 본인에게 비공개).
 */
export default function PerformanceCoachingPage(): JSX.Element {
  const [month, setMonth] = useState(currentMonth())
  const [target, setTarget] = useState<number | null>(null)
  const [targetInput, setTargetInput] = useState('')
  const [rows, setRows] = useState<StaffPerf[]>([])
  const [loading, setLoading] = useState(true)
  const [savingTarget, setSavingTarget] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [openStaff, setOpenStaff] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const { target: t, rows: r } = await listStaffPerformance(month)
      setTarget(t)
      setTargetInput(t != null ? String(t) : '')
      setRows(r)
      setError(undefined)
    } catch {
      setError('불러오지 못했습니다.')
    }
    setLoading(false)
  }, [month])

  useEffect(() => {
    void load()
  }, [load])

  const saveTarget = async (): Promise<void> => {
    const amount = Number(targetInput.replace(/[^0-9]/g, ''))
    if (!Number.isFinite(amount) || amount < 0) {
      setError('목표금액을 숫자로 입력해주세요.')
      return
    }
    setSavingTarget(true)
    const res = await setMonthlyTarget(month, amount)
    setSavingTarget(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    await load()
  }

  const underCount = rows.filter((r) => r.under).length
  const monthLabel = month.replace('-', '. ') + '월'

  return (
    <div className="space-y-4">
      <Card
        title="실적 미달자 관리 · 코칭"
        icon={<TrendingDown className="h-4 w-4 text-rose-600" />}
        action={
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setMonth((m) => shiftMonth(m, -1))} className="rounded-lg border border-slate-800 bg-white p-1.5 text-slate-400 hover:bg-slate-950" aria-label="이전 달">
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[72px] text-center text-[12px] font-bold text-slate-200">{monthLabel}</span>
            <button type="button" onClick={() => setMonth((m) => shiftMonth(m, 1))} className="rounded-lg border border-slate-800 bg-white p-1.5 text-slate-400 hover:bg-slate-950" aria-label="다음 달">
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        }
      >
        {/* 목표금액 설정 */}
        <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-bold text-slate-300">
            <Target className="h-3.5 w-3.5 text-indigo-600" /> 이번달 공통 목표금액
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-white px-3">
              <input
                value={targetInput ? Number(targetInput.replace(/[^0-9]/g, '') || '0').toLocaleString('ko-KR') : ''}
                onChange={(e) => setTargetInput(e.target.value.replace(/[^0-9]/g, ''))}
                inputMode="numeric"
                placeholder="예: 3,000,000"
                className="w-36 py-2 text-right text-sm tabular-nums text-slate-100 focus:outline-none"
              />
              <span className="text-[11px] text-slate-500">원</span>
            </div>
            <button
              type="button"
              onClick={() => void saveTarget()}
              disabled={savingTarget}
              className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-3 py-2 text-[12px] font-bold text-white hover:opacity-90 disabled:opacity-60"
            >
              {savingTarget ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} 저장
            </button>
            <span className="text-[11px] text-slate-500">
              {target != null ? `설정됨 · ${won(target)} 미만이면 미달` : '목표 미설정 — 설정해야 미달자가 분류됩니다'}
            </span>
          </div>
        </div>

        {error ? (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </div>
        ) : null}

        <p className="mt-3 text-[12px] text-slate-500">
          활성 FC {rows.length}명 중 <b className="text-rose-600">미달 {underCount}명</b>
          {target == null ? ' — 목표금액을 먼저 설정하세요.' : ''}
        </p>

        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : rows.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-slate-700 py-8 text-center text-[12px] text-slate-500">활성 FC가 없습니다.</div>
        ) : (
          <div className="mt-3 space-y-1.5">
            {rows.map((r) => (
              <StaffRow
                key={r.staffId}
                row={r}
                target={target}
                month={month}
                open={openStaff === r.staffId}
                onToggle={() => setOpenStaff((s) => (s === r.staffId ? null : r.staffId))}
              />
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}

function StaffRow({
  row,
  target,
  month,
  open,
  onToggle
}: {
  row: StaffPerf
  target: number | null
  month: string
  open: boolean
  onToggle: () => void
}): JSX.Element {
  const shortfall = target != null ? Math.max(0, target - row.total) : 0
  return (
    <div className={['rounded-xl border p-3', row.under ? 'border-rose-200 bg-rose-50/40' : 'border-slate-800 bg-white'].join(' ')}>
      <div className="flex flex-wrap items-center gap-2">
        {row.under ? <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700">미달</span> : null}
        <span className="text-sm font-bold text-slate-100">{row.name}</span>
        <span className="text-[12px] text-slate-500">
          이번달 <b className="text-slate-200">{won(row.total)}</b>
          {target != null ? <> / 목표 {won(target)}{row.under ? <span className="text-rose-600"> · 부족 {won(shortfall)}</span> : null}</> : null}
        </span>
        <button
          type="button"
          onClick={onToggle}
          className="ml-auto inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50"
        >
          <MessageSquarePlus className="h-3 w-3" /> 면담 기록
        </button>
      </div>
      {open ? <CoachingPanel staffId={row.staffId} month={month} /> : null}
    </div>
  )
}

function CoachingPanel({ staffId, month }: { staffId: string; month: string }): JSX.Element {
  const [notes, setNotes] = useState<CoachingNote[]>([])
  const [loading, setLoading] = useState(true)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setNotes(await listNotes(staffId))
    setLoading(false)
  }, [staffId])
  useEffect(() => {
    void load()
  }, [load])

  const save = async (): Promise<void> => {
    setBusy(true)
    const res = await addNote(staffId, text, month)
    setBusy(false)
    if (res.ok) {
      setText('')
      void load()
    }
  }
  const remove = async (id: string): Promise<void> => {
    setBusy(true)
    await deleteNote(id)
    setBusy(false)
    void load()
  }

  const fmt = (iso: string): string => {
    const t = Date.parse(iso)
    return Number.isNaN(t) ? '' : new Date(t).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  }

  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5">
      <div className="flex items-start gap-1.5">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
          placeholder="면담 내용 (예: 11/30 면담 — AP 활동 부족, 다음주 하루 3콜 약속)"
          className="min-h-[46px] flex-1 resize-none rounded-md border border-slate-300 bg-white p-2 text-[12.5px] text-slate-100 outline-none focus:border-slate-500"
        />
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || !text.trim()}
          className="inline-flex items-center gap-1 rounded-md bg-[#0e1e3a] px-2.5 py-2 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />} 기록
        </button>
      </div>
      <p className="mt-1 text-[10px] text-slate-400">면담 기록은 대표·관리자만 봅니다 (직원 본인에게는 안 보임).</p>

      {loading ? (
        <div className="py-3 text-center text-[11px] text-slate-400">불러오는 중…</div>
      ) : notes.length === 0 ? (
        <p className="py-3 text-center text-[11px] text-slate-400">아직 면담 기록이 없습니다.</p>
      ) : (
        <div className="mt-2 space-y-1.5">
          {notes.map((n) => (
            <div key={n.id} className="rounded-md border border-slate-200 bg-slate-950 px-2.5 py-1.5">
              <div className="flex items-center gap-2 text-[10px] text-slate-400">
                <span>{fmt(n.createdAt)}</span>
                {n.authorName ? <span>· {n.authorName}</span> : null}
                <button type="button" onClick={() => void remove(n.id)} className="ml-auto text-slate-400 hover:text-rose-600" aria-label="삭제">
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              <p className="mt-0.5 whitespace-pre-wrap text-[12.5px] text-slate-100">{n.note}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
