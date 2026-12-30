import { useEffect, useState } from 'react'
import { getAppSetting, setAppSetting } from '@renderer/services/commercial/appDistributionService'
import { kbJobSettingKey, normalizeJob, parseKbJobCandidates } from '@shared/insurance/kbRegisterInfo'

/**
 * SJ 직업 → KB 직업 이름. 한 번 골라 두면 같은 직업의 다음 고객부터 PC 워커가 그대로 쓴다.
 * 후보 단추는 워커가 KB 직업 창에서 읽어 메모에 남긴 이름이다. 저장은 대표·관리자만 된다(app_settings 권한).
 */
export default function KbJobNameBox({ job, note, canEdit }: { job: string; note?: string; canEdit: boolean }): JSX.Element | null {
  const name = normalizeJob(job)
  const key = name ? kbJobSettingKey(name) : ''
  const [saved, setSaved] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    setSaved(null)
    setDraft('')
    setMsg(null)
    if (!key) return
    let active = true
    // 직업을 적는 동안 글자마다 묻지 않게 잠깐 기다린다.
    const timer = setTimeout(() => {
      void getAppSetting(key).then((r) => {
        if (active && r.ok) setSaved(normalizeJob(r.value))
      })
    }, 400)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [key])

  if (!name) return null
  const candidates = parseKbJobCandidates(note)
  const save = async (value: string): Promise<void> => {
    const next = normalizeJob(value)
    if (!next || busy) return
    setBusy(true)
    setMsg(null)
    const res = await setAppSetting(key, next)
    setBusy(false)
    if (!res.ok) {
      setMsg({ ok: false, text: '저장하지 못했습니다. 대표·관리자 계정인지 확인해 주세요.' })
      return
    }
    setSaved(next)
    setDraft('')
    setMsg({ ok: true, text: `저장했습니다. 다음부터 '${name}'은(는) KB에 '${next}'(으)로 넣습니다.` })
  }

  return (
    <div data-testid="kb-job-name" className="basis-full rounded-xl border border-[#cbd5e1] bg-[#f8fafc] p-3 text-[13px] text-[#0e1e3a]">
      <div className="break-words font-bold">
        KB 직업 이름: {name} → {saved || <span className="text-[#92400e]">아직 없음</span>}
      </div>
      {!saved ? <p className="mt-0.5 text-[#475569]">KB에 똑같은 이름이 있으면 그대로 넣습니다. 이름이 다르면 한 번만 골라 두세요.</p> : null}
      {canEdit ? (
        <>
          {candidates.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5" aria-label="KB 직업 후보">
              {candidates.map((c) => (
                <button
                  key={c}
                  type="button"
                  disabled={busy}
                  onClick={() => void save(c)}
                  className="rounded-lg border border-[#93c5fd] bg-white px-3 py-2 font-bold text-[#1b64da] hover:bg-[#e8f3ff] disabled:opacity-60"
                >
                  {c}
                </button>
              ))}
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={40}
              aria-label="KB 직업 이름"
              placeholder="KB 직업 이름 직접 적기"
              className="min-w-0 flex-1 rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none"
            />
            <button
              type="button"
              disabled={busy || !draft.trim()}
              onClick={() => void save(draft)}
              className="rounded-lg bg-[#1b64da] px-3 py-2 font-bold text-white hover:bg-[#1557c0] disabled:opacity-50"
            >
              {busy ? '저장 중…' : '저장'}
            </button>
          </div>
        </>
      ) : !saved ? (
        <p className="mt-1 text-[#475569]">고르는 일은 대표·관리자가 합니다.</p>
      ) : null}
      {msg ? (
        <p role="status" className={`mt-1.5 font-semibold ${msg.ok ? 'text-[#065f46]' : 'text-[#be123c]'}`}>
          {msg.text}
        </p>
      ) : null}
    </div>
  )
}
