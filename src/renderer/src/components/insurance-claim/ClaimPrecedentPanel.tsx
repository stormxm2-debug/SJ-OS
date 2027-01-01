import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ExternalLink, Loader2, Pencil, Scale, X } from 'lucide-react'
import {
  listPrecedents,
  setPrecedentStatus,
  updatePrecedent,
  type ClaimPrecedent,
  type PrecedentStatus
} from '@renderer/services/insurance-claim/claimPrecedentService'

/**
 * 판례·분쟁조정 자료 — 대표·관리자 승인 화면 (청구비서 안, 접어 둔다).
 * 승인한 것만 청구비서 AI 가 '청구해 볼 만함'의 근거로 쓴다.
 *  [승인] · [고치기] · [빼기]  — 빼면 분석에 쓰지 않고 '뺀 것'에 남는다(다시 승인 가능).
 */
const TABS: { key: PrecedentStatus; label: string }[] = [
  { key: 'pending', label: '승인 대기' },
  { key: 'approved', label: '승인됨' },
  { key: 'rejected', label: '뺀 것' }
]

type Draft = { title: string; summary: string; holding: string; keywords: string; favorable: boolean }

export default function ClaimPrecedentPanel(): JSX.Element {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<ClaimPrecedent[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [tab, setTab] = useState<PrecedentStatus>('pending')
  const [busy, setBusy] = useState<string | null>(null)
  const [editId, setEditId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)

  const load = async (): Promise<void> => {
    const res = await listPrecedents()
    setItems(res.items)
    setErr(res.ok ? null : res.error ?? '불러오지 못했습니다.')
  }
  // 접혀 있어도 건수는 보이게 — 처음에 한 번 불러 둔다
  useEffect(() => {
    if (items === null) void load()
  }, [items])
  void open

  const counts = useMemo(() => {
    const c: Record<PrecedentStatus, number> = { pending: 0, approved: 0, rejected: 0 }
    for (const p of items ?? []) c[p.status] += 1
    return c
  }, [items])
  const shown = (items ?? []).filter((p) => p.status === tab)
  const grouped = useMemo(() => {
    const m = new Map<string, ClaimPrecedent[]>()
    for (const p of shown) m.set(p.issue, [...(m.get(p.issue) ?? []), p])
    return [...m.entries()]
  }, [shown])

  const act = async (id: string, status: PrecedentStatus): Promise<void> => {
    setBusy(id)
    const res = await setPrecedentStatus(id, status)
    setBusy(null)
    if (!res.ok) return setErr(res.error ?? '바꾸지 못했습니다.')
    setItems((xs) => (xs ?? []).map((p) => (p.id === id ? { ...p, status } : p)))
  }
  const startEdit = (p: ClaimPrecedent): void => {
    setEditId(p.id)
    setDraft({ title: p.title, summary: p.summary, holding: p.holding, keywords: p.keywords.join(', '), favorable: p.favorable })
  }
  const saveEdit = async (id: string): Promise<void> => {
    if (!draft) return
    setBusy(id)
    const keywords = draft.keywords.split(/[,\n]/).map((k) => k.trim()).filter(Boolean)
    const res = await updatePrecedent(id, { title: draft.title, summary: draft.summary, holding: draft.holding, favorable: draft.favorable, keywords })
    setBusy(null)
    if (!res.ok) return setErr(res.error ?? '저장하지 못했습니다.')
    setItems((xs) => (xs ?? []).map((p) => (p.id === id ? { ...p, title: draft.title, summary: draft.summary, holding: draft.holding, favorable: draft.favorable, keywords } : p)))
    setEditId(null)
    setDraft(null)
  }

  const input = 'w-full rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12.5px] text-[#0e1e3a] outline-none focus:border-[#2272eb]'

  return (
    <details
      className="group mt-3 overflow-hidden rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a]"
      data-testid="claim-precedent-panel"
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer list-none px-4 py-3.5 [&::-webkit-details-marker]:hidden">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#e8f3ff]">
            <Scale className="h-5 w-5 text-[#2272eb]" />
          </span>
          <div className="min-w-[180px] flex-1">
            <div className="text-[16px] font-extrabold text-[#0e1e3a]">판례·분쟁조정 승인</div>
            <div className="text-[12px] text-[#64748b]">대표·관리자가 승인한 것만 청구비서 AI가 근거로 씁니다</div>
          </div>
          {items ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {counts.pending > 0 ? <span className="rounded-full bg-[#fef3c7] px-2.5 py-1 text-[12px] font-extrabold text-[#92400e]">대기 {counts.pending}건</span> : null}
              <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 text-[12px] font-extrabold text-[#065f46]">승인 {counts.approved}건</span>
            </div>
          ) : null}
          <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b] transition group-open:rotate-180" />
        </div>
        {items && items.length > 0 ? (
          <div className="mt-2.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-[#f1f5f9]">
              <div className="h-full rounded-full bg-[#2272eb]" style={{ width: `${Math.round(((counts.approved + counts.rejected) / items.length) * 100)}%` }} />
            </div>
            <div className="mt-1 text-[11.5px] font-semibold text-[#64748b]">
              검토 {counts.approved + counts.rejected} / {items.length}건
            </div>
          </div>
        ) : null}
      </summary>
      <div className="border-t border-[#e2e8f0] bg-[#f8fafc] px-4 py-4">
        <div className="mb-3 inline-flex rounded-xl bg-[#e2e8f0] p-1 text-[13px] font-bold" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={['rounded-lg px-3.5 py-1.5 transition', tab === t.key ? 'bg-white text-[#2272eb] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'].join(' ')}
            >
              {t.label} {items ? counts[t.key] : ''}
            </button>
          ))}
        </div>
        {err ? <p className="mb-2 text-[12px] font-semibold text-[#be123c]">{err}</p> : null}
        {items === null ? (
          <p className="flex items-center gap-1.5 text-[12.5px] text-[#64748b]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 불러오는 중…
          </p>
        ) : shown.length === 0 ? (
          <p className="rounded-xl bg-white px-3 py-6 text-center text-[13px] text-[#64748b]">
            {tab === 'pending' ? '승인할 자료가 없습니다.' : tab === 'approved' ? '아직 승인한 자료가 없습니다.' : '뺀 자료가 없습니다.'}
          </p>
        ) : (
          <div className="space-y-4">
            {grouped.map(([issue, list]) => (
              <section key={issue}>
                <h4 className="mb-2 text-[14px] font-extrabold text-[#0e1e3a]">
                  {issue || '쟁점 미분류'} <span className="font-semibold text-[#64748b]">{list.length}건</span>
                </h4>
                <ul className="space-y-2">
                  {list.map((p) => {
                    const editing = editId === p.id && draft
                    return (
                      <li key={p.id} className="rounded-2xl border border-[#e2e8f0] bg-white p-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-[#e8f3ff] px-1.5 py-0.5 text-[11px] font-bold text-[#1b64da]">{p.sourceType}</span>
                          <span className={['rounded px-1.5 py-0.5 text-[11px] font-bold', p.favorable ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#ffe4e6] text-[#be123c]'].join(' ')}>
                            {p.favorable ? '고객에게 유리' : '고객에게 불리'}
                          </span>
                          {p.verified ? (
                            <span className="rounded bg-[#f1f5f9] px-1.5 py-0.5 text-[11px] font-bold text-[#475569]">원문 확인됨</span>
                          ) : (
                            <span className="rounded bg-[#fef3c7] px-1.5 py-0.5 text-[11px] font-bold text-[#92400e]">원문 확인 필요</span>
                          )}
                          {p.origin === 'auto' ? <span className="rounded bg-[#ede9fe] px-1.5 py-0.5 text-[11px] font-bold text-[#5b21b6]">분석 중 자동 수집</span> : null}
                        </div>
                        {editing ? (
                          <div className="mt-2 space-y-1.5">
                            <input className={input} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} aria-label="제목" />
                            <textarea className={input} rows={2} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} aria-label="사실관계" />
                            <textarea className={input} rows={3} value={draft.holding} onChange={(e) => setDraft({ ...draft, holding: e.target.value })} aria-label="판단" />
                            <input className={input} value={draft.keywords} onChange={(e) => setDraft({ ...draft, keywords: e.target.value })} aria-label="키워드 (쉼표로 구분)" placeholder="키워드 (쉼표로 구분)" />
                            <label className="flex items-center gap-1.5 text-[12.5px] text-[#334155]">
                              <input type="checkbox" checked={draft.favorable} onChange={(e) => setDraft({ ...draft, favorable: e.target.checked })} className="h-4 w-4 accent-[#2272eb]" />
                              고객에게 유리한 판단
                            </label>
                          </div>
                        ) : (
                          <>
                            <div className="mt-2 text-[15px] font-extrabold leading-snug text-[#0e1e3a]">{p.title || '제목 없음'}</div>
                            <div className="text-[11.5px] text-[#64748b]">
                              {[p.caseNo, p.decidedAt].filter(Boolean).join(' · ') || '사건번호 없음'}
                              {p.sourceUrl ? (
                                <a href={p.sourceUrl} target="_blank" rel="noopener noreferrer" className="ml-1.5 inline-flex items-center gap-0.5 font-semibold text-[#1957c2] underline underline-offset-2">
                                  원문 <ExternalLink className="h-3 w-3" />
                                </a>
                              ) : null}
                            </div>
                            {p.summary ? (
                              <div className="mt-2 rounded-xl bg-[#f8fafc] px-3 py-2">
                                <div className="text-[11.5px] font-bold text-[#64748b]">사실관계</div>
                                <p className="text-[13px] leading-5 text-[#334155]">{p.summary}</p>
                              </div>
                            ) : null}
                            {p.holding ? (
                              <div className={['mt-1.5 rounded-xl px-3 py-2', p.favorable ? 'bg-[#ecfdf5]' : 'bg-[#fff1f2]'].join(' ')}>
                                <div className={['text-[11.5px] font-bold', p.favorable ? 'text-[#065f46]' : 'text-[#be123c]'].join(' ')}>판단</div>
                                <p className="text-[13px] font-semibold leading-5 text-[#0e1e3a]">{p.holding}</p>
                              </div>
                            ) : null}
                            {p.keywords.length ? <p className="mt-1 text-[11.5px] text-[#64748b]">키워드: {p.keywords.join(', ')}</p> : null}
                          </>
                        )}
                        <div className="mt-3 flex flex-wrap gap-2">
                          {editing ? (
                            <>
                              <button type="button" disabled={busy === p.id} onClick={() => void saveEdit(p.id)} className="inline-flex items-center gap-1 rounded-lg bg-[#2272eb] px-3.5 py-2 text-[13px] font-bold text-white hover:bg-[#1b64da] disabled:opacity-60">
                                <Check className="h-3.5 w-3.5" /> 저장
                              </button>
                              <button type="button" onClick={() => (setEditId(null), setDraft(null))} className="rounded-lg border border-[#cbd5e1] bg-white px-3.5 py-2 text-[13px] font-bold text-[#475569]">
                                취소
                              </button>
                            </>
                          ) : (
                            <>
                              {p.status !== 'approved' ? (
                                <button type="button" disabled={busy === p.id} onClick={() => void act(p.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-[#2272eb] px-3.5 py-2 text-[13px] font-bold text-white hover:bg-[#1b64da] disabled:opacity-60">
                                  {busy === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} 승인
                                </button>
                              ) : null}
                              <button type="button" onClick={() => startEdit(p)} className="inline-flex items-center gap-1 rounded-lg border border-[#cfe3ff] bg-white px-3.5 py-2 text-[13px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]">
                                <Pencil className="h-3.5 w-3.5" /> 고치기
                              </button>
                              {p.status !== 'rejected' ? (
                                <button type="button" disabled={busy === p.id} onClick={() => void act(p.id, 'rejected')} className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-3.5 py-2 text-[13px] font-bold text-[#475569] hover:bg-[#f1f5f9] disabled:opacity-60">
                                  <X className="h-3.5 w-3.5" /> 빼기
                                </button>
                              ) : null}
                            </>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </details>
  )
}
