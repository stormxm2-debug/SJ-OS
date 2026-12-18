import { useEffect, useMemo, useRef, useState } from 'react'
import { MessagesSquare, Brain, Settings2, Loader2, Upload, Send, RotateCcw, Check, Eye, Trash2, Plus, Sparkles, Gift } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole } from '@renderer/navigation/roleAccess'
import {
  loadObjections,
  saveObjections,
  extractObjections,
  rpTurn,
  loadPractice,
  recordPractice,
  itemKey,
  type ObjectionItem,
  type Practice,
  type RpLine,
  type RpTurn
} from '@renderer/services/commercial/objectionService'

/**
 * 거절 대응 RP — 증권분석 상담 때 고객 거절 멘트를 자연스럽게 외워 소개까지 끌어오는 연습 (2026-12-08).
 *  ① 외우기: 거절 멘트 카드 → 답을 떠올린 뒤 [답 보기] → [외웠어요] (AI 비용 없음)
 *  ② RP 연습: AI가 고객 역할로 거절 → FC가 답하면 점수·고칠 점 → 거절 3개 넘기면 소개 요청까지
 *  ③ 멘트 관리(대표·관리자): 거절 멘트 자료를 올리면 AI가 목록으로 정리 → 확인·수정 → 저장
 */
type Tab = 'memorize' | 'rp' | 'manage'

export default function ObjectionRpPage(): JSX.Element {
  const { session } = useSession()
  const admin = isAdminRole(session.role)
  const [tab, setTab] = useState<Tab>('memorize')
  const [items, setItems] = useState<ObjectionItem[]>([])
  const [practice, setPractice] = useState<Record<string, Practice>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = async (): Promise<void> => {
    setLoading(true)
    const [r, p] = await Promise.all([loadObjections(), loadPractice()])
    setItems(r.items)
    setPractice(p)
    setError(r.ok ? '' : r.error ?? '')
    setLoading(false)
    if (r.ok && r.items.length === 0 && admin) setTab('manage')
  }
  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const memorized = items.filter((it) => practice[it.key]?.memorized).length

  const tabBtn = (key: Tab, label: string, Icon: typeof Brain): JSX.Element => (
    <button
      key={key}
      type="button"
      onClick={() => setTab(key)}
      className={[
        'inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-bold transition',
        tab === key ? 'bg-[#0e1e3a] text-[#e6c877]' : 'bg-white text-[#475569]'
      ].join(' ')}
    >
      <Icon className="h-4 w-4" /> {label}
    </button>
  )

  return (
    <div className="mx-auto max-w-3xl space-y-3 text-[#0e1e3a]">
      <div className="px-1 text-[#0e1e3a]">
        <div className="flex items-center gap-2 text-[22px] font-extrabold text-[#0e1e3a]">
          <MessagesSquare className="h-5 w-5 text-[#2272eb]" /> 거절 대응 RP
        </div>
        <p className="mt-1 text-[13px] font-semibold leading-5 text-[#64748b]">
          증권분석 상담 때 고객이 하는 거절 멘트를 입에 붙게 외우고, AI 고객과 실전처럼 연습해 <b className="text-[#2272eb]">소개</b>까지 끌어오세요.
        </p>
        {items.length > 0 ? (
          <div className="mt-3">
            <div className="flex justify-between text-[11px] text-[#64748b]">
              <span>외운 멘트</span>
              <span>
                {memorized}/{items.length}
              </span>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-[#e2e8f0]">
              <div className="h-full rounded-full bg-[#e6c877]" style={{ width: `${items.length ? (memorized / items.length) * 100 : 0}%` }} />
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex gap-1 rounded-2xl border border-[#e2e8f0] bg-[#f1f5f9] p-1">
        {tabBtn('memorize', '외우기', Brain)}
        {tabBtn('rp', 'RP 연습', MessagesSquare)}
        {admin ? tabBtn('manage', '멘트 관리', Settings2) : null}
      </div>

      {error ? <div className="rounded-xl border border-[#fecdd3] bg-[#ffe4e6] px-3 py-2 text-[12px] font-semibold text-[#be123c]">{error}</div> : null}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-[#64748b]">
          <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
        </div>
      ) : tab === 'manage' && admin ? (
        <ManagePanel items={items} onSaved={() => void reload()} />
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#cbd5e1] bg-white p-8 text-center text-[13px] text-[#475569]">
          아직 등록된 거절 멘트가 없습니다.{admin ? ' [멘트 관리]에서 자료를 올려 주세요.' : ' 대표님이 등록하면 여기서 연습할 수 있어요.'}
        </div>
      ) : tab === 'memorize' ? (
        <MemorizePanel items={items} practice={practice} onPractice={(k, p) => setPractice((prev) => ({ ...prev, [k]: p }))} />
      ) : (
        <RpPanel items={items} practice={practice} onPractice={(k, p) => setPractice((prev) => ({ ...prev, [k]: p }))} />
      )}
    </div>
  )
}

/* ── ① 외우기 ─────────────────────────────────────────────── */
function MemorizePanel({
  items,
  practice,
  onPractice
}: {
  items: ObjectionItem[]
  practice: Record<string, Practice>
  onPractice: (key: string, p: Practice) => void
}): JSX.Element {
  const [onlyTodo, setOnlyTodo] = useState(true)
  const [cat, setCat] = useState('')
  const cats = useMemo(() => [...new Set(items.map((i) => i.category))], [items])
  const deck = useMemo(
    () => items.filter((it) => (!onlyTodo || !practice[it.key]?.memorized) && (!cat || it.category === cat)),
    [items, practice, onlyTodo, cat]
  )
  const [idx, setIdx] = useState(0)
  const [shown, setShown] = useState(false)
  const card = deck.length ? deck[idx % deck.length] : null

  const next = (): void => {
    setShown(false)
    setIdx((i) => (deck.length ? (i + 1) % deck.length : 0))
  }
  const mark = async (done: boolean): Promise<void> => {
    if (!card) return
    const p = await recordPractice(card.key, { memorized: done }, practice[card.key])
    onPractice(card.key, p)
    setShown(false)
    if (!onlyTodo || !done) setIdx((i) => i + 1)
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOnlyTodo((v) => !v)}
          className={['rounded-full border px-2.5 py-1 text-[11px] font-bold', onlyTodo ? 'border-[#c6982f] bg-[#fdf7ea] text-[#8a6a1e]' : 'border-[#e2e8f0] bg-white text-[#475569]'].join(' ')}
        >
          {onlyTodo ? '안 외운 것만' : '전체 보기'}
        </button>
        <select value={cat} onChange={(e) => { setCat(e.target.value); setIdx(0) }} className="rounded-full border border-[#e2e8f0] bg-white px-2.5 py-1 text-[11px] font-bold text-[#334155]">
          <option value="">모든 종류</option>
          {cats.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <span className="ml-auto text-[11px] text-[#64748b]">{deck.length}장</span>
      </div>

      {!card ? (
        <div className="rounded-2xl border border-[#a7f3d0] bg-[#d1fae5] p-6 text-center text-[14px] font-bold text-[#065f46]">
          🎉 모두 외웠어요! [RP 연습]에서 실전처럼 말해 보세요.
        </div>
      ) : (
        <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
          <span className="rounded-full bg-[#ede9fe] px-2 py-0.5 text-[10px] font-bold text-[#5b21b6]">{card.category}</span>
          <div className="mt-2 text-[11px] font-bold text-[#64748b]">고객이 이렇게 말하면…</div>
          <div className="mt-1 rounded-xl bg-[#f1f5f9] p-3 text-[16px] font-extrabold leading-7 text-[#0e1e3a]">“{card.objection}”</div>
          {shown ? (
            <>
              <div className="mt-3 text-[11px] font-bold text-[#64748b]">이렇게 답하세요</div>
              <div className="mt-1 whitespace-pre-wrap rounded-xl bg-[#fdf7ea] p-3 text-[14px] leading-6 text-[#334155]">{card.answer}</div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => void mark(false)} className="rounded-xl border border-[#e2e8f0] bg-white py-2.5 text-[13px] font-bold text-[#475569]">
                  아직 헷갈려요
                </button>
                <button type="button" onClick={() => void mark(true)} className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#0e1e3a] py-2.5 text-[13px] font-extrabold text-[#e6c877]">
                  <Check className="h-4 w-4" /> 외웠어요
                </button>
              </div>
            </>
          ) : (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={next} className="rounded-xl border border-[#e2e8f0] bg-white py-2.5 text-[13px] font-bold text-[#475569]">
                다음 카드
              </button>
              <button type="button" onClick={() => setShown(true)} className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#0e1e3a] py-2.5 text-[13px] font-extrabold text-[#e6c877]">
                <Eye className="h-4 w-4" /> 소리 내 답한 뒤 답 보기
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ── ② RP 연습 ────────────────────────────────────────────── */
function RpPanel({
  items,
  practice,
  onPractice
}: {
  items: ObjectionItem[]
  practice: Record<string, Practice>
  onPractice: (key: string, p: Practice) => void
}): JSX.Element {
  const [lines, setLines] = useState<RpLine[]>([])
  const [turns, setTurns] = useState<(RpTurn | null)[]>([])
  const [last, setLast] = useState<RpTurn | null>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [target, setTarget] = useState(3)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [lines, busy])

  // 연습 세트: 안 외운 멘트를 우선으로 섞어 최대 12개 (AI가 그중에서 고른다)
  const deck = useMemo(() => {
    const todo = items.filter((i) => !practice[i.key]?.memorized)
    const done = items.filter((i) => practice[i.key]?.memorized)
    const shuffle = <T,>(a: T[]): T[] => [...a].sort(() => Math.random() - 0.5)
    const referral = items.filter((i) => i.category === '소개 거절')
    const pick = [...shuffle(todo), ...shuffle(done)].filter((i) => i.category !== '소개 거절').slice(0, 10)
    return [...pick, ...referral.slice(0, 2)]
    // 대화 시작마다 새로 섞도록 lines가 비었을 때만 의미 있음
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, lines.length === 0])

  const step = async (history: RpLine[]): Promise<void> => {
    setBusy(true)
    setErr('')
    const r = await rpTurn(deck, history, target)
    setBusy(false)
    if (!r.ok || !r.turn) {
      setErr(r.error ?? 'AI 응답 실패')
      return
    }
    const t = r.turn
    // 직전 답변 점수를 그 거절 멘트 기록에 남긴다
    if (t.feedback && last?.itemIndex != null && deck[last.itemIndex]) {
      const it = deck[last.itemIndex]
      onPractice(it.key, await recordPractice(it.key, { score: t.feedback.score }, practice[it.key]))
    }
    setLines([...history, { role: 'customer', text: t.customer }])
    setTurns((prev) => [...prev, t])
    setLast(t)
  }

  const start = (): void => {
    setLines([])
    setTurns([])
    setLast(null)
    void step([])
  }
  const send = (): void => {
    const text = input.trim()
    if (!text || busy) return
    setInput('')
    const h: RpLine[] = [...lines, { role: 'fc', text }]
    setLines(h)
    void step(h)
  }

  const done = last?.phase === 'done'
  let ci = -1

  return (
    <div className="space-y-2">
      {lines.length === 0 && !busy ? (
        <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-center">
          <p className="text-[13px] leading-6 text-[#334155]">
            AI가 <b>증권분석 상담 받는 고객</b> 역할을 합니다. 거절을 받아치고, 마지막엔 <b>소개를 요청</b>해 보세요.
          </p>
          <div className="mt-3 flex items-center justify-center gap-1.5 text-[12px] text-[#475569]">
            거절
            {[2, 3, 4].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setTarget(n)}
                className={['rounded-full border px-2.5 py-0.5 font-bold', target === n ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : 'border-[#e2e8f0] bg-white text-[#334155]'].join(' ')}
              >
                {n}개
              </button>
            ))}
            넘기고 소개 요청
          </div>
          <button type="button" onClick={start} className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[#0e1e3a] px-5 py-2.5 text-[14px] font-extrabold text-[#e6c877]">
            <Sparkles className="h-4 w-4" /> 연습 시작
          </button>
        </div>
      ) : (
        <>
          <div ref={scrollRef} className="max-h-[58vh] space-y-2 overflow-y-auto rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] p-3">
            {lines.map((l, i) => {
              if (l.role === 'customer') ci += 1
              const t = l.role === 'customer' ? turns[ci] : null
              return (
                <div key={i}>
                  {t?.feedback ? <FeedbackCard fb={t.feedback} /> : null}
                  <div className={['flex', l.role === 'fc' ? 'justify-end' : 'justify-start'].join(' ')}>
                    <div
                      className={[
                        'max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-[14px] leading-6',
                        l.role === 'fc' ? 'bg-[#0e1e3a] text-white' : 'border border-[#e2e8f0] bg-white text-[#0e1e3a]'
                      ].join(' ')}
                    >
                      {l.role === 'customer' ? <div className="mb-0.5 text-[10px] font-bold text-[#64748b]">고객</div> : null}
                      {l.text}
                    </div>
                  </div>
                </div>
              )
            })}
            {busy ? (
              <div className="flex items-center gap-1.5 text-[12px] text-[#64748b]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 고객이 생각 중…
              </div>
            ) : null}
          </div>

          {last ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="rounded-full bg-[#e0f2fe] px-2 py-0.5 font-bold text-[#075985]">
                {last.phase === 'objection' ? `거절 ${Math.min(last.handled, target)}/${target} 처리` : last.phase === 'referral' ? '소개 요청 단계' : '소개 성공!'}
              </span>
              {last.tip ? <span className="text-[#475569]">💡 {last.tip}</span> : null}
            </div>
          ) : null}
          {err ? <div className="rounded-xl border border-[#fecdd3] bg-[#ffe4e6] px-3 py-2 text-[12px] font-semibold text-[#be123c]">{err}</div> : null}

          {done ? (
            <div className="rounded-2xl border border-[#a7f3d0] bg-[#d1fae5] p-4 text-center">
              <div className="inline-flex items-center gap-1.5 text-[15px] font-extrabold text-[#065f46]">
                <Gift className="h-5 w-5" /> 소개까지 받아냈어요!
              </div>
              <button type="button" onClick={start} className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0e1e3a] py-2.5 text-[13px] font-extrabold text-[#e6c877]">
                <RotateCcw className="h-4 w-4" /> 새 고객과 다시
              </button>
            </div>
          ) : (
            <div className="flex items-end gap-1.5">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    send()
                  }
                }}
                rows={2}
                placeholder={last?.phase === 'referral' ? '이제 소개를 요청해 보세요…' : '고객에게 답해 보세요 (소리 내 말하듯이)'}
                className="min-w-0 flex-1 resize-none rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[14px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:border-[#c6982f] focus:outline-none"
              />
              <button type="button" disabled={busy || !input.trim()} onClick={send} aria-label="보내기" className="rounded-xl bg-[#0e1e3a] p-3 text-[#e6c877] disabled:opacity-50">
                <Send className="h-4 w-4" />
              </button>
              <button type="button" onClick={start} aria-label="처음부터" className="rounded-xl border border-[#e2e8f0] bg-white p-3 text-[#475569]">
                <RotateCcw className="h-4 w-4" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function FeedbackCard({ fb }: { fb: NonNullable<RpTurn['feedback']> }): JSX.Element {
  const good = fb.score >= 4
  return (
    <div className={['mb-1.5 rounded-xl border p-2.5 text-[12px] leading-5', good ? 'border-[#a7f3d0] bg-[#d1fae5] text-[#065f46]' : 'border-[#fde68a] bg-[#fef3c7] text-[#92400e]'].join(' ')}>
      <div className="font-extrabold">
        코치 {'★'.repeat(fb.score)}
        {'☆'.repeat(5 - fb.score)} {good ? '좋아요!' : '조금 더!'}
      </div>
      {fb.good ? <div>👍 {fb.good}</div> : null}
      {fb.fix ? <div>✏️ {fb.fix}</div> : null}
      {fb.model ? <div className="mt-1 rounded-lg bg-white/70 px-2 py-1 text-[#334155]">💬 {fb.model}</div> : null}
    </div>
  )
}

/* ── ③ 멘트 관리 (대표·관리자) ─────────────────────────────── */
function ManagePanel({ items, onSaved }: { items: ObjectionItem[]; onSaved: () => void }): JSX.Element {
  const [draft, setDraft] = useState<ObjectionItem[]>(items)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<'' | 'extract' | 'save'>('')
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => setDraft(items), [items])

  const extract = async (files: File[]): Promise<void> => {
    if (!files.length && !text.trim()) return
    setBusy('extract')
    setMsg(null)
    const r = await extractObjections({ files, text })
    setBusy('')
    if (!r.ok) return setMsg({ tone: 'err', text: r.error ?? '정리에 실패했습니다.' })
    // 기존 목록에 합치기 (같은 멘트는 새 답변으로)
    const map = new Map(draft.map((d) => [d.key, d]))
    for (const it of r.items) map.set(it.key, it)
    setDraft([...map.values()])
    setText('')
    setMsg({ tone: 'ok', text: `${r.items.length}개를 정리했습니다. 확인·수정한 뒤 [저장]을 눌러 주세요.` })
  }
  const save = async (): Promise<void> => {
    setBusy('save')
    const r = await saveObjections(draft)
    setBusy('')
    if (!r.ok) return setMsg({ tone: 'err', text: r.error ?? '저장 실패' })
    setMsg({ tone: 'ok', text: `저장했습니다. 전 직원이 ${draft.length}개로 연습합니다.` })
    onSaved()
  }
  const edit = (i: number, patch: Partial<ObjectionItem>): void =>
    setDraft((d) => d.map((x, j) => (j === i ? { ...x, ...patch, key: patch.objection != null ? itemKey(patch.objection) : x.key } : x)))

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4">
        <div className="text-[14px] font-extrabold">거절 멘트 자료 올리기</div>
        <p className="mt-0.5 text-[12px] text-[#475569]">증권분석 거절 대응 파일(PDF·사진)을 올리거나 글을 붙여 넣으면 AI가 "거절 멘트 → 모범 답변"으로 정리합니다.</p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          placeholder="(선택) 자료 글을 그대로 붙여 넣어도 됩니다"
          className="mt-2 w-full rounded-xl border border-[#cbd5e1] px-3 py-2 text-[13px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:border-[#c6982f] focus:outline-none"
        />
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!!busy}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0e1e3a] px-3 py-2 text-[13px] font-bold text-[#e6c877] disabled:opacity-50"
          >
            {busy === 'extract' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} 파일 올려 정리
          </button>
          <button
            type="button"
            disabled={!!busy || !text.trim()}
            onClick={() => void extract([])}
            className="rounded-xl border border-[#c6982f] bg-[#fdf7ea] px-3 py-2 text-[13px] font-bold text-[#8a6a1e] disabled:opacity-50"
          >
            붙여 넣은 글 정리
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              const fs = Array.from(e.target.files ?? [])
              e.target.value = ''
              void extract(fs)
            }}
          />
        </div>
        {busy === 'extract' ? <p className="mt-2 text-[12px] text-[#64748b]">AI가 자료를 읽는 중… (30초~1분)</p> : null}
      </div>

      {msg ? (
        <div className={['rounded-xl border px-3 py-2 text-[12px] font-semibold', msg.tone === 'ok' ? 'border-[#a7f3d0] bg-[#d1fae5] text-[#065f46]' : 'border-[#fecdd3] bg-[#ffe4e6] text-[#be123c]'].join(' ')}>{msg.text}</div>
      ) : null}

      <div className="flex items-center justify-between">
        <div className="text-[13px] font-extrabold">멘트 목록 ({draft.length})</div>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => setDraft((d) => [...d, { key: itemKey(`새 멘트 ${Date.now()}`), objection: '', answer: '', friend: '', category: '기타' }])}
            className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px] font-bold text-[#334155]"
          >
            <Plus className="h-3.5 w-3.5" /> 직접 추가
          </button>
          <button
            type="button"
            disabled={busy === 'save'}
            onClick={() => void save()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-3 py-1.5 text-[12px] font-extrabold text-[#e6c877] disabled:opacity-50"
          >
            {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} 저장
          </button>
        </div>
      </div>

      {draft.map((it, i) => (
        <div key={`${it.key}-${i}`} className="rounded-2xl border border-[#e2e8f0] bg-white p-3">
          <div className="flex items-center gap-1.5">
            <input
              value={it.category}
              onChange={(e) => edit(i, { category: e.target.value })}
              className="w-24 rounded-lg border border-[#e2e8f0] px-2 py-1 text-[11px] font-bold text-[#5b21b6]"
            />
            <button type="button" onClick={() => setDraft((d) => d.filter((_, j) => j !== i))} aria-label="삭제" className="ml-auto rounded-lg p-1 text-[#94a3b8] hover:text-[#be123c]">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <textarea
            value={it.objection}
            onChange={(e) => edit(i, { objection: e.target.value })}
            rows={1}
            placeholder="고객 거절 멘트"
            className="mt-1.5 w-full rounded-lg bg-[#f1f5f9] px-2.5 py-1.5 text-[13px] font-bold text-[#0e1e3a] placeholder:text-[#94a3b8] focus:outline-none"
          />
          <textarea
            value={it.answer}
            onChange={(e) => edit(i, { answer: e.target.value })}
            rows={3}
            placeholder="모범 답변"
            className="mt-1 w-full rounded-lg bg-[#fdf7ea] px-2.5 py-1.5 text-[13px] text-[#334155] placeholder:text-[#94a3b8] focus:outline-none"
          />
          <div className="mt-1 text-[10px] font-bold text-[#065f46]">고객이 지인에게 해 줄 말 → 증권 표지 '소개 대화' 페이지에 들어감 ({'{fc}'} = 설계사 이름)</div>
          <textarea
            value={it.friend}
            onChange={(e) => edit(i, { friend: e.target.value })}
            rows={2}
            placeholder="예: 나도 처음엔 그랬는데, 점검받아 보니 빠진 게 있더라. 무료니까 한번 받아 봐."
            className="mt-0.5 w-full rounded-lg bg-[#d1fae5] px-2.5 py-1.5 text-[13px] text-[#065f46] placeholder:text-[#64748b] focus:outline-none"
          />
        </div>
      ))}
    </div>
  )
}
