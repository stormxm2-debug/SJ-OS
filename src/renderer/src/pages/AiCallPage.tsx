import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Mic, MicOff, PhoneCall, PhoneOff, Send, Volume2, VolumeX } from 'lucide-react'
import { BRAND } from '@renderer/brand/brand'
import { useSession } from '@renderer/navigation/SessionContext'
import { listMyLeads, type Lead } from '@renderer/services/commercial/leadService'
import { loadObjections } from '@renderer/services/commercial/objectionService'
import {
  initialCall,
  nextTurn,
  openingLine,
  whenLabel,
  OUTCOME_LABEL,
  type CallContext,
  type CallOutcome,
  type CallState
} from '@renderer/services/commercial/aiCallScript'

/**
 * AI 전화로 상담 일정 잡기 — 연습 통화 (2026-12-21 대표 지시).
 * 1차 DB 고객이 접수 후 "안 한다"고 할 때 AI가 한 번만 다시 권해 상담 약속을 잡는다.
 * 실제 전화(전화 회사 계약·발신번호 등록) 전이라, 직원이 고객 역할로 글자를 입력해 본다.
 * 연습이라 일정표·DB에는 아무것도 저장하지 않는다.
 */

interface Person {
  id: string
  name: string
  phone: string
  note: string
}

interface Line {
  who: 'ai' | 'customer'
  text: string
}

interface Result {
  person: Person
  outcome: CallOutcome
  when?: string
}

/** 서버 없이(데모) 볼 때 예시 고객 */
const SAMPLE: Person[] = [
  { id: 's1', name: '김민준', phone: '010-1234-1234', note: '상담 신청' },
  { id: 's2', name: '이서연', phone: '010-5678-5678', note: '상담 신청' },
  { id: 's3', name: '박도현', phone: '010-9012-9012', note: '상담 신청' },
  { id: 's4', name: '최지우', phone: '010-3456-3456', note: '상담 신청' }
]

/** 약속이 이미 잡혔거나 끝난 DB는 빼고 보여 준다 */
const SKIP = new Set(['appointment', 'consulting', 'contracted', 'invalid'])

const maskPhone = (p: string): string => {
  const d = p.replace(/\D/g, '')
  if (d.length < 8) return p || '번호 없음'
  return `${d.slice(0, 3)}-****-${d.slice(-4)}`
}

const QUICK = ['목요일 오후 2시요', '내일이요', '네, 좋아요', '보험 많아서 안 할래요', '그냥 눌러본 거예요', '보험료 얼마예요?', '그래도 안 해요', '전화하지 마세요']

/* eslint-disable @typescript-eslint/no-explicit-any */
// 브라우저 음성 — AI 말하기(speechSynthesis) + 말로 대답하기(SpeechRecognition, 크롬·엣지)
const SR_CLASS: any = typeof window !== 'undefined' ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : undefined
const CAN_SPEAK = typeof window !== 'undefined' && 'speechSynthesis' in window
const VOICE_KEY = 'sj_ai_call_voice'
const loadVoice = (): boolean => {
  try {
    return localStorage.getItem(VOICE_KEY) !== '0'
  } catch {
    return true
  }
}
const koVoice = (): SpeechSynthesisVoice | null => {
  try {
    const vs = window.speechSynthesis.getVoices()
    return vs.find((v) => v.lang?.toLowerCase().startsWith('ko')) ?? null
  } catch {
    return null
  }
}

const OUTCOME_STYLE: Record<CallOutcome, string> = {
  booked: 'border-[#a7f3d0] bg-[#ecfdf5] text-[#065f46]',
  recall: 'border-[#fde68a] bg-[#fffbeb] text-[#92400e]',
  refused: 'border-[#e2e8f0] bg-[#f1f5f9] text-[#334155]',
  'do-not-call': 'border-[#fecdd3] bg-[#fff1f2] text-[#be123c]'
}

export default function AiCallPage(): JSX.Element {
  const { session } = useSession()
  const fcName = session?.name?.trim() || ''

  const [people, setPeople] = useState<Person[]>([])
  const [loading, setLoading] = useState(true)
  const [isSample, setIsSample] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [objections, setObjections] = useState<{ objection: string; answer: string }[]>([])

  const [queue, setQueue] = useState<Person[]>([])
  const [current, setCurrent] = useState<Person | null>(null)
  const [call, setCall] = useState<CallState>(initialCall())
  const [lines, setLines] = useState<Line[]>([])
  const [input, setInput] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [startedAt, setStartedAt] = useState<number>(0)
  const [, setTick] = useState(0)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  // 음성
  const voiceSupported = CAN_SPEAK
  const [voice, setVoiceState] = useState<boolean>(() => CAN_SPEAK && loadVoice())
  const [listening, setListening] = useState(false)
  const [micError, setMicError] = useState('')
  const recRef = useRef<any>(null)
  const spokenRef = useRef(0)
  const sendRef = useRef<(t: string) => void>(() => undefined)
  const liveRef = useRef<{ voice: boolean; active: boolean }>({ voice: false, active: false })
  liveRef.current = { voice, active: Boolean(current) && call.phase !== 'done' }

  const stopListen = (): void => {
    try {
      recRef.current?.abort?.()
    } catch {
      /* ignore */
    }
    recRef.current = null
    setListening(false)
  }

  const startListen = (): void => {
    if (!SR_CLASS || !liveRef.current.active) return
    stopListen()
    setMicError('')
    let rec: any
    try {
      rec = new SR_CLASS()
    } catch {
      setMicError('이 브라우저는 말로 대답하기를 지원하지 않습니다. 크롬·엣지를 써 주세요.')
      return
    }
    rec.lang = 'ko-KR'
    rec.interimResults = true
    rec.continuous = false
    rec.onresult = (e: any) => {
      let text = ''
      let final = false
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        text += e.results[i][0]?.transcript ?? ''
        if (e.results[i].isFinal) final = true
      }
      if (final) {
        setInput('')
        setListening(false)
        sendRef.current(text)
      } else setInput(text)
    }
    rec.onerror = (e: any) => {
      setListening(false)
      if (e?.error === 'not-allowed' || e?.error === 'service-not-allowed') setMicError('마이크 사용을 허용해 주세요 (주소창 왼쪽 자물쇠 → 마이크 허용).')
    }
    rec.onend = () => setListening(false)
    recRef.current = rec
    try {
      rec.start()
      setListening(true)
    } catch {
      setListening(false)
    }
  }

  const speak = (text: string): void => {
    if (!CAN_SPEAK) return
    try {
      const u = new SpeechSynthesisUtterance(text)
      u.lang = 'ko-KR'
      const v = koVoice()
      if (v) u.voice = v
      u.rate = 1.05
      u.onend = () => {
        const ss = window.speechSynthesis
        // AI 말이 다 끝나면 자동으로 마이크를 켠다 (음성 통화 중일 때)
        if (!ss.speaking && !ss.pending && liveRef.current.voice && liveRef.current.active) startListen()
      }
      window.speechSynthesis.speak(u)
    } catch {
      /* 음성 실패는 글자로만 진행 */
    }
  }

  const setVoice = (on: boolean): void => {
    setVoiceState(on)
    try {
      localStorage.setItem(VOICE_KEY, on ? '1' : '0')
    } catch {
      /* ignore */
    }
    if (!on) {
      try {
        window.speechSynthesis.cancel()
      } catch {
        /* ignore */
      }
      stopListen()
    } else {
      spokenRef.current = lines.length
      if (current && call.phase !== 'done') startListen()
    }
  }

  // 새 AI 말은 소리로 읽는다 (차례대로 — 끝인사도 끝까지)
  useEffect(() => {
    if (lines.length < spokenRef.current) spokenRef.current = 0
    if (voice) {
      for (let i = spokenRef.current; i < lines.length; i += 1) {
        const l = lines[i]
        if (l.who === 'ai' && !l.text.startsWith('(')) speak(l.text)
      }
    }
    spokenRef.current = lines.length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines])

  // 화면을 떠나면 소리·마이크를 끈다
  useEffect(
    () => () => {
      try {
        window.speechSynthesis.cancel()
      } catch {
        /* ignore */
      }
      try {
        recRef.current?.abort?.()
      } catch {
        /* ignore */
      }
    },
    []
  )

  useEffect(() => {
    let alive = true
    void (async () => {
      const [leads, obj] = await Promise.all([listMyLeads(), loadObjections()])
      if (!alive) return
      setObjections(obj.items.map((o) => ({ objection: o.objection, answer: o.answer })))
      const list: Person[] = leads.ok
        ? leads.leads
            .filter((l: Lead) => !SKIP.has(l.status))
            .map((l: Lead) => ({ id: l.id, name: l.name || '이름 미상', phone: l.phone ?? '', note: l.dbType || l.source || '1차 DB' }))
        : []
      if (list.length === 0) {
        setPeople(SAMPLE)
        setIsSample(true)
      } else setPeople(list)
      setLoading(false)
    })()
    return () => {
      alive = false
    }
  }, [])

  // 통화 시간 표시
  useEffect(() => {
    if (!current) return
    const id = window.setInterval(() => setTick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [current])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'nearest' })
  }, [lines])

  const ctxFor = (p: Person): CallContext => ({ today: new Date(), customerName: p.name, fcName, brandName: BRAND.name || '저희 회사', objections })

  const startCall = (p: Person): void => {
    setCurrent(p)
    setCall(initialCall())
    setLines([{ who: 'ai', text: openingLine(ctxFor(p)) }])
    setInput('')
    setStartedAt(Date.now())
  }

  const finish = (p: Person, state: CallState): void => {
    const outcome = state.outcome ?? 'recall'
    setResults((r) => [{ person: p, outcome, when: outcome === 'booked' ? whenLabel(state.when) : undefined }, ...r])
    const [next, ...rest] = queue
    setQueue(rest)
    // 다음 고객은 잠깐 뒤에 건다 (끝인사가 보이도록)
    window.setTimeout(() => {
      if (next) startCall(next)
      else {
        setCurrent(null)
        setPicked(new Set())
      }
    }, 1200)
  }

  const send = (raw?: string): void => {
    if (!current || call.phase === 'done') return
    if (raw === undefined || recRef.current) stopListen()
    const text = (raw ?? input).trim()
    if (!text) return
    const step = nextTurn(call, text, ctxFor(current))
    setLines((l) => [...l, { who: 'customer', text }, ...(step.reply ? [{ who: 'ai' as const, text: step.reply }] : [])])
    setCall(step.state)
    setInput('')
    if (step.state.phase === 'done') finish(current, step.state)
  }

  sendRef.current = (t: string) => send(t)

  const hangUp = (): void => {
    if (!current || call.phase === 'done') return
    try {
      window.speechSynthesis.cancel()
    } catch {
      /* ignore */
    }
    stopListen()
    const st: CallState = { ...call, phase: 'done', outcome: 'recall' }
    setLines((l) => [...l, { who: 'ai', text: '(통화 종료 — 부재·끊김으로 다시 전화)' }])
    setCall(st)
    finish(current, st)
  }

  const begin = (): void => {
    const chosen = people.filter((p) => picked.has(p.id))
    if (chosen.length === 0) return
    const [first, ...rest] = chosen
    setQueue(rest)
    startCall(first)
  }

  const toggle = (id: string): void =>
    setPicked((prev) => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  const doneIds = useMemo(() => new Set(results.map((r) => r.person.id)), [results])
  const elapsed = current ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
  const mmss = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`
  const busy = Boolean(current)

  const card = 'rounded-[22px] border border-[#e2e8f0] bg-white p-5 text-[#0e1e3a]'

  return (
    <div className="space-y-4 text-[#0e1e3a]">
      <div className="rounded-[18px] bg-[#fef3c7] px-4 py-3 text-[13.5px] font-semibold leading-relaxed text-[#92400e]">
        연습 통화입니다 — 실제로 전화를 걸지 않고, 일정표·DB에도 저장하지 않습니다. 고객 역할로 말하거나(마이크) 입력해 보세요. [음성 통화]를 켜면 AI가 소리로 말하고, 다 말하면 마이크가 자동으로 켜집니다.
        AI는 첫마디에 AI 안내원·녹음을 밝히고, 거절하면 <b>한 번만</b> 다시 권하고, 상품·보험료 얘기는 하지 않습니다.
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_1.35fr_1fr]">
        {/* ① 전화할 고객 */}
        <div className={card}>
          <div className="flex items-baseline gap-2">
            <h2 className="text-[18px] font-extrabold text-[#0e1e3a]">전화할 고객</h2>
            <span className="text-[13px] font-semibold text-[#64748b]">{people.length}명{isSample ? ' · 예시' : ''}</span>
          </div>
          {loading ? (
            <div className="flex items-center gap-2 py-10 text-[14px] text-[#64748b]">
              <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
            </div>
          ) : (
            <div className="mt-3 max-h-[440px] space-y-2 overflow-y-auto pr-1">
              {people.map((p) => {
                const done = doneIds.has(p.id)
                return (
                  <label
                    key={p.id}
                    className={[
                      'flex cursor-pointer items-center gap-3 rounded-2xl border px-3.5 py-3 transition',
                      picked.has(p.id) ? 'border-[#2272eb] bg-[#eff6ff]' : 'border-[#e2e8f0] bg-white hover:bg-[#f8fafc]',
                      done ? 'opacity-50' : ''
                    ].join(' ')}
                  >
                    <input type="checkbox" checked={picked.has(p.id)} disabled={busy} onChange={() => toggle(p.id)} className="h-4 w-4 accent-[#2272eb]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-extrabold text-[#0e1e3a]">{p.name}</span>
                      <span className="block text-[13px] tabular-nums text-[#64748b]">{maskPhone(p.phone)}</span>
                    </span>
                    <span className="shrink-0 rounded-full bg-[#d1fae5] px-2 py-0.5 text-[11.5px] font-bold text-[#065f46]">{p.note}</span>
                  </label>
                )
              })}
            </div>
          )}
          <button
            type="button"
            onClick={begin}
            disabled={busy || picked.size === 0}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] py-3.5 text-[16px] font-extrabold text-white transition hover:brightness-110 disabled:opacity-50"
          >
            <PhoneCall className="h-5 w-5" /> AI로 일정 잡기 ({picked.size}명)
          </button>
        </div>

        {/* ② 통화 중 */}
        <div className={`${card} flex min-h-[520px] flex-col`}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[18px] font-extrabold text-[#0e1e3a]">통화 중</h2>
            {voiceSupported ? (
              <button
                type="button"
                onClick={() => setVoice(!voice)}
                className={[
                  'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-bold transition',
                  voice ? 'bg-[#2272eb] text-white' : 'bg-[#f1f5f9] text-[#334155]'
                ].join(' ')}
              >
                {voice ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />} 음성 통화 {voice ? '켜짐' : '꺼짐'}
              </button>
            ) : (
              <span className="text-[12px] text-[#64748b]">이 브라우저는 음성을 지원하지 않습니다</span>
            )}
          </div>
          {current ? (
            <>
              <div className="mt-3 flex items-center gap-3 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] px-4 py-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#d1fae5] text-[#065f46]">
                  <PhoneCall className="h-5 w-5" />
                </span>
                <span className="flex-1 text-[15.5px] font-extrabold text-[#0e1e3a]">
                  {current.name}님 연습 통화 · <span className="tabular-nums">{mmss}</span>
                </span>
                <button
                  type="button"
                  onClick={hangUp}
                  disabled={call.phase === 'done'}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#ffe4e6] px-3 py-2 text-[13px] font-bold text-[#be123c] disabled:opacity-50"
                >
                  <PhoneOff className="h-4 w-4" /> 끊기
                </button>
              </div>

              <div className="mt-3 flex-1 space-y-3 overflow-y-auto rounded-2xl border border-[#e2e8f0] p-3">
                {lines.map((l, i) =>
                  l.who === 'ai' ? (
                    <div key={i} className="max-w-[85%]">
                      <div className="mb-0.5 text-[12px] font-bold text-[#2272eb]">AI 안내원</div>
                      <div className="rounded-2xl rounded-tl-md bg-[#eff6ff] px-3.5 py-2.5 text-[14.5px] leading-relaxed text-[#0e1e3a]">{l.text}</div>
                    </div>
                  ) : (
                    <div key={i} className="ml-auto max-w-[80%] text-right">
                      <div className="mb-0.5 text-[12px] font-bold text-[#64748b]">{current.name} (고객)</div>
                      <div className="inline-block rounded-2xl rounded-tr-md bg-[#f1f5f9] px-3.5 py-2.5 text-left text-[14.5px] text-[#0e1e3a]">{l.text}</div>
                    </div>
                  )
                )}
                <div ref={bottomRef} />
              </div>

              {call.phase !== 'done' ? (
                <>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {QUICK.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => send(q)}
                        className="rounded-full border border-[#e2e8f0] bg-white px-2.5 py-1 text-[12.5px] font-semibold text-[#334155] hover:bg-[#f1f5f9]"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                  <form
                    className="mt-2 flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      send()
                    }}
                  >
                    {SR_CLASS ? (
                      <button
                        type="button"
                        onClick={() => (listening ? stopListen() : startListen())}
                        aria-label={listening ? '듣기 멈추기' : '말로 대답하기'}
                        className={[
                          'inline-flex shrink-0 items-center justify-center rounded-xl px-3.5 text-white transition',
                          listening ? 'animate-pulse bg-[#e11d48]' : 'bg-[#0e1e3a]'
                        ].join(' ')}
                      >
                        {listening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
                      </button>
                    ) : null}
                    <input
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      placeholder={listening ? '듣는 중… 고객 역할로 말씀하세요' : '고객 역할로 입력 — 예: 금요일 오후 3시요'}
                      className="min-w-0 flex-1 rounded-xl border border-[#cbd5e1] bg-white px-3.5 py-3 text-[15px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:border-[#2272eb] focus:outline-none"
                    />
                    <button type="submit" className="inline-flex items-center gap-1 rounded-xl bg-[#2272eb] px-4 text-[15px] font-bold text-white">
                      <Send className="h-4 w-4" /> 보내기
                    </button>
                  </form>
                  {listening ? <p className="mt-1.5 text-[12.5px] font-semibold text-[#e11d48]">● 듣는 중 — 말을 마치면 자동으로 보냅니다</p> : null}
                  {micError ? <p className="mt-1.5 text-[12.5px] font-semibold text-[#be123c]">{micError}</p> : null}
                </>
              ) : (
                <div className="mt-3 text-center text-[13.5px] font-semibold text-[#64748b]">통화가 끝났습니다{queue.length ? ' — 다음 고객에게 거는 중…' : ''}</div>
              )}
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-center text-[14.5px] font-semibold leading-relaxed text-[#64748b]">
              왼쪽에서 고객을 고르고
              <br />
              [AI로 일정 잡기]를 눌러 주세요.
            </div>
          )}
        </div>

        {/* ③ 결과 */}
        <div className={card}>
          <div className="flex items-baseline gap-2">
            <h2 className="text-[18px] font-extrabold text-[#0e1e3a]">결과</h2>
            <span className="text-[13px] font-semibold text-[#64748b]">{results.length}건</span>
          </div>
          {results.length === 0 ? (
            <div className="py-10 text-center text-[14px] text-[#64748b]">아직 끝난 통화가 없습니다.</div>
          ) : (
            <div className="mt-3 space-y-2.5">
              {results.map((r, i) => (
                <div key={`${r.person.id}-${i}`} className={`rounded-2xl border px-4 py-3 ${OUTCOME_STYLE[r.outcome]}`}>
                  <div className="text-[15px] font-extrabold">
                    {OUTCOME_LABEL[r.outcome]}
                    {r.when ? ` · ${r.when}` : ''}
                  </div>
                  <div className="mt-0.5 text-[13px] font-semibold opacity-90">
                    {r.person.name} · {maskPhone(r.person.phone)}
                    {r.outcome === 'do-not-call' ? ' · 다시 걸지 않음' : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <p className="text-center text-[12.5px] text-[#64748b]">
        실제 전화로 쓰려면 전화 회사 계약·발신번호 등록과 법무 확인이 먼저 필요합니다. 거절에 대한 답은 [거절 대응 RP] 목록의 문장을 씁니다.
      </p>
    </div>
  )
}
