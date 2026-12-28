import { useState } from 'react'
import { saveSettings, type BoardSettings } from '@renderer/services/company-board/companyBoardService'
import { BTN_MAIN, BTN_SUB, FIELD, FOCUS } from './ui'

/** 자동 운영 켜기·끄기, 시각, 하루 AI 비용 한도 */
export default function OperationCard({ settings, spent, onChanged }: { settings: BoardSettings; spent: number; onChanged: () => void }): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ morningAt: '', eveningAt: '', limit: '' })
  const save = async (patch: Partial<BoardSettings>): Promise<void> => {
    setBusy(true)
    setError('')
    const r = await saveSettings(patch)
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setEditing(false)
    onChanged()
  }
  const ratio = settings.dailyLimitUsd > 0 ? Math.min(1, spent / settings.dailyLimitUsd) : 1
  const full = ratio >= 1
  return (
    <div className="text-[14px] text-[#334155]">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[15px] font-extrabold text-[#0e1e3a]">자동 운영</span>
        <button
          type="button" role="switch" aria-checked={settings.autoEnabled} aria-label="자동 운영" disabled={busy}
          onClick={() => void save({ autoEnabled: !settings.autoEnabled })}
          className={`inline-flex min-h-[36px] items-center gap-2 rounded-xl px-2 text-[14px] font-extrabold disabled:opacity-60 ${FOCUS} ${settings.autoEnabled ? 'text-[#1b64da]' : 'text-[#64748b]'}`}
        >
          {settings.autoEnabled ? '켜짐' : '꺼짐'}
          <span aria-hidden className={`inline-flex h-6 w-11 items-center rounded-full p-0.5 transition-colors ${settings.autoEnabled ? 'bg-[#2272eb]' : 'bg-[#94a3b8]'}`}>
            <span className={`h-5 w-5 rounded-full bg-white transition-transform ${settings.autoEnabled ? 'translate-x-5' : ''}`} />
          </span>
        </button>
      </div>
      <p className="mt-1">{settings.autoEnabled ? `매일 ${settings.morningAt} 아침 회의, ${settings.eveningAt} 저녁 보고를 엽니다.` : '아침 회의와 저녁 보고를 쉬고 있습니다.'}</p>
      <div className="mt-3 flex items-baseline justify-between gap-2">
        <span className="font-bold text-[#475569]">오늘 AI 비용</span>
        <span className="tabular-nums"><b className={`text-[15px] font-extrabold ${full ? 'text-[#be123c]' : 'text-[#0e1e3a]'}`}>{spent.toFixed(2)}달러</b> / {settings.dailyLimitUsd}달러</span>
      </div>
      <div role="progressbar" aria-label="오늘 AI 비용" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#e2e8f0]">
        <div className={`h-full origin-left rounded-full ${full ? 'bg-[#be123c]' : 'bg-[#2272eb]'}`} style={{ transform: `scaleX(${ratio})` }} />
      </div>
      {full ? <p className="mt-1.5 font-bold text-[#be123c]">한도를 다 써서 멈췄습니다. 자정이 지나면 이어서 합니다.</p> : null}
      {editing ? (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); void save({ morningAt: form.morningAt, eveningAt: form.eveningAt, dailyLimitUsd: Number(form.limit) }) }}>
          <label className="flex items-center justify-between gap-2 font-bold text-[#475569]">아침 회의<input type="time" required max="21:00" value={form.morningAt} onChange={(e) => setForm({ ...form, morningAt: e.target.value })} className={FIELD} /></label>
          <label className="flex items-center justify-between gap-2 font-bold text-[#475569]">저녁 보고<input type="time" required max="21:00" value={form.eveningAt} onChange={(e) => setForm({ ...form, eveningAt: e.target.value })} className={FIELD} /></label>
          <label className="flex items-center justify-between gap-2 font-bold text-[#475569]">하루 한도(달러)<input type="number" required min={0} max={100} step={0.5} value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} className={`${FIELD} w-28`} /></label>
          <div className="flex gap-2 pt-1"><button type="submit" disabled={busy} className={BTN_MAIN}>{busy ? '저장 중' : '저장'}</button><button type="button" onClick={() => setEditing(false)} className={BTN_SUB}>취소</button></div>
        </form>
      ) : (
        <button type="button" onClick={() => { setForm({ morningAt: settings.morningAt, eveningAt: settings.eveningAt, limit: String(settings.dailyLimitUsd) }); setEditing(true) }} className={`mt-2 rounded-lg px-1.5 py-1 text-[13.5px] font-bold text-[#1b64da] hover:bg-[#f1f5f9] ${FOCUS}`}>시각·한도 바꾸기</button>
      )}
      {error ? <p role="alert" className="mt-2 font-bold text-[#be123c]">{error}</p> : null}
    </div>
  )
}
