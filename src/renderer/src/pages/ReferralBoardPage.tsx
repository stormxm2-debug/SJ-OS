import { useEffect, useMemo, useState } from 'react'
import { HeartHandshake, Loader2, Copy, Check, CheckCircle2, Clock, RotateCcw, Sparkles } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import {
  listOpportunities,
  setOpportunityStatus,
  clearOpportunityStatus,
  messageFor,
  TOUCH_META,
  type Opportunity
} from '@renderer/services/commercial/policyReferralService'

/**
 * 소개 보드 — 자사 증권 생애주기에서 뽑은 '소개 받을 타이밍'을 FC에게 카드로.
 * 각 카드에 따뜻한 복붙 멘트 + 상태(소개받음/보류). 증권 보관함에 자사 증권을 올리고
 * 가입일·갱신일·완납일을 넣으면 자동으로 채워진다.
 */
function ddayLabel(d: number): string {
  if (d === 0) return '오늘'
  if (d > 0) return `D-${d}`
  return `${-d}일 지남`
}

export default function ReferralBoardPage(): JSX.Element {
  const [items, setItems] = useState<Opportunity[]>([])
  const [loading, setLoading] = useState(true)
  const [onlyPending, setOnlyPending] = useState(true)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [copied, setCopied] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    setLoading(true)
    setItems(await listOpportunities())
    setLoading(false)
  }
  useEffect(() => {
    void load()
  }, [])

  const shown = useMemo(() => (onlyPending ? items.filter((o) => o.status === 'pending') : items), [items, onlyPending])
  const now = useMemo(() => shown.filter((o) => o.dday <= 7), [shown])
  const soon = useMemo(() => shown.filter((o) => o.dday > 7), [shown])
  const pendingCount = items.filter((o) => o.status === 'pending' && o.dday <= 7).length

  const copy = async (o: Opportunity): Promise<void> => {
    const text = drafts[o.key] ?? messageFor(o)
    try {
      await navigator.clipboard.writeText(text)
      setCopied(o.key)
      window.setTimeout(() => setCopied((c) => (c === o.key ? null : c)), 1500)
    } catch {
      /* 클립보드 차단 시 화면 텍스트 직접 복사 */
    }
  }
  const act = async (o: Opportunity, status: 'done' | 'snoozed'): Promise<void> => {
    setBusy(o.key)
    await setOpportunityStatus(o, status)
    setBusy(null)
    void load()
  }
  const undo = async (o: Opportunity): Promise<void> => {
    setBusy(o.key)
    await clearOpportunityStatus(o)
    setBusy(null)
    void load()
  }

  const renderCard = (o: Opportunity): JSX.Element => {
    const meta = TOUCH_META[o.kind]
    const urgent = o.dday <= 3
    const draft = drafts[o.key] ?? messageFor(o)
    return (
      <div key={o.key} className={['rounded-2xl border p-3', o.status !== 'pending' ? 'border-slate-800 bg-slate-950 opacity-80' : urgent ? 'border-[#e6c877] bg-white shadow-sm' : 'border-slate-800 bg-white shadow-sm'].join(' ')}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[15px]">{meta.emoji}</span>
          <span className="text-sm font-extrabold text-slate-100">{o.customerName}</span>
          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-600">{meta.label}{o.kind === 'anniversary' && o.years ? ` ${o.years}주년` : ''}</span>
          <span className={['rounded-full px-2 py-0.5 text-[11px] font-bold', o.dday <= 0 ? 'bg-rose-50 text-rose-600' : urgent ? 'bg-amber-50 text-amber-700' : 'bg-slate-950 text-slate-300'].join(' ')}>
            {ddayLabel(o.dday)} · {o.dueDate.slice(5).replace('-', '/')}
          </span>
          {o.insurer ? <span className="text-[11px] text-slate-500">{o.insurer}</span> : null}
          {o.status === 'done' ? <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700"><CheckCircle2 className="h-3 w-3" /> 소개받음</span> : null}
          {o.status === 'snoozed' ? <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-bold text-slate-400"><Clock className="h-3 w-3" /> 보류</span> : null}
        </div>

        {o.status === 'pending' ? (
          <>
            <textarea
              value={draft}
              onChange={(e) => setDrafts((d) => ({ ...d, [o.key]: e.target.value }))}
              rows={3}
              className="mt-2 w-full resize-none rounded-xl border border-slate-800 bg-white p-2.5 text-[12.5px] leading-5 text-slate-100 outline-none focus:border-indigo-400"
            />
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void copy(o)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-3 py-1.5 text-[12px] font-bold text-white hover:opacity-90"
              >
                {copied === o.key ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied === o.key ? '복사됨 — 카톡/문자에 붙여넣기' : '멘트 복사'}
              </button>
              <button
                type="button"
                onClick={() => void act(o, 'done')}
                disabled={busy === o.key}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-[12px] font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> 소개받음
              </button>
              <button
                type="button"
                onClick={() => void act(o, 'snoozed')}
                disabled={busy === o.key}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-400 hover:text-slate-200 disabled:opacity-50"
              >
                <Clock className="h-3.5 w-3.5" /> 보류
              </button>
            </div>
          </>
        ) : (
          <button type="button" onClick={() => void undo(o)} disabled={busy === o.key} className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:underline disabled:opacity-50">
            <RotateCcw className="h-3 w-3" /> 되돌리기
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <Card
        title="소개 보드"
        icon={<HeartHandshake className="h-4 w-4 text-[#c6982f]" />}
        action={
          <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
            <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} className="h-3.5 w-3.5 accent-indigo-600" />
            대기중만
          </label>
        }
      >
        <p className="text-[12px] text-slate-500">
          자사 증권의 생애주기(증권전달·면책종료·완납·갱신·기념일)에서 <b className="text-slate-300">소개 받을 타이밍</b>을 모았어요. 멘트는 바로 복사해 카톡/문자로 보내세요.
          {pendingCount > 0 ? <> 지금 할 것 <b className="text-[#c6982f]">{pendingCount}건</b>.</> : null}
        </p>

        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : shown.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-slate-700 px-4 py-8 text-center text-[12px] text-slate-500">
            아직 소개 기회가 없습니다.<br />증권 보관함에서 <b className="text-slate-300">자사 증권</b>을 올리고 가입일·갱신일·완납일을 넣으면 자동으로 채워집니다.
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {now.length > 0 ? (
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-bold text-[#c6982f]"><Sparkles className="h-3.5 w-3.5" /> 지금 할 것 ({now.length})</div>
                <div className="space-y-2">{now.map(renderCard)}</div>
              </div>
            ) : null}
            {soon.length > 0 ? (
              <div>
                <div className="mb-1.5 text-[12px] font-bold text-slate-400">다가오는 것 ({soon.length})</div>
                <div className="space-y-2">{soon.map(renderCard)}</div>
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  )
}
