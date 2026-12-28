import { useState } from 'react'
import type { Question } from '@renderer/services/company-board/companyBoardService'
import { BTN_MAIN, BTN_SUB, FIELD, FOCUS } from './ui'

/** 역질문 답하기 — 골라 답하거나, 직접 쓰거나, 전부 추천대로. */
export default function QuestionForm({ questions, round, busy, onSend, onRecommended }: {
  questions: Question[]
  round: number
  busy: boolean
  onSend: (answers: string[], note: string) => void
  onRecommended: () => void
}): JSX.Element {
  const [picked, setPicked] = useState<Record<number, string>>({})
  const [typed, setTyped] = useState<Record<number, string>>({})
  const [note, setNote] = useState('')
  const answers = questions.map((_, i) => (typed[i]?.trim() ? typed[i].trim() : picked[i] ?? ''))
  const left = answers.filter((a) => !a).length
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSend(answers, note.trim()) }} className="space-y-5">
      <p className="text-[14.5px] text-[#334155]">{round > 1 ? '한 번만 더 여쭙니다. ' : ''}답을 주시면 계획서를 써서 올립니다. 고르지 않은 것은 추천대로 합니다.</p>
      {questions.map((q, i) => (
        <fieldset key={i} className="min-w-0">
          <legend className="text-[15px] font-extrabold leading-snug text-[#0e1e3a]">{i + 1}. {q.q}</legend>
          {q.why ? <p className="mt-0.5 text-[13.5px] text-[#64748b]">{q.why}</p> : null}
          <div className="mt-2 flex flex-wrap gap-2">
            {q.options.map((o, k) => {
              const on = picked[i] === o && !typed[i]?.trim()
              return (
                <button
                  key={k} type="button" aria-pressed={on}
                  onClick={() => { setPicked((p) => ({ ...p, [i]: on ? '' : o })); setTyped((t) => ({ ...t, [i]: '' })) }}
                  className={`min-h-[40px] rounded-xl border px-3 py-1.5 text-left text-[14.5px] font-semibold transition-colors ${FOCUS} ${on ? 'border-[#2272eb] bg-[#2272eb] text-white' : 'border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f1f5f9]'}`}
                >
                  {o}{k === q.recommend ? <span className={`ml-1.5 text-[12.5px] font-extrabold ${on ? 'text-white' : 'text-[#1b64da]'}`}>추천</span> : null}
                </button>
              )
            })}
          </div>
          <input value={typed[i] ?? ''} onChange={(e) => setTyped((t) => ({ ...t, [i]: e.target.value }))} maxLength={1000} aria-label={`${i + 1}번 직접 쓰기`} placeholder="직접 쓰기" className={`${FIELD} mt-2 w-full`} />
        </fieldset>
      ))}
      <label className="block text-[14px] font-bold text-[#475569]">
        덧붙일 말 (없으면 비워 두세요)
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} className={`${FIELD} mt-1.5 block w-full font-normal`} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || left === questions.length} className={BTN_MAIN}>{busy ? '보내는 중' : '답 보내기'}</button>
        <button type="button" disabled={busy} onClick={onRecommended} className={BTN_SUB}>전부 추천대로</button>
        {left && left < questions.length ? <span className="text-[13.5px] text-[#64748b]">{left}개는 추천대로 합니다</span> : null}
      </div>
    </form>
  )
}
