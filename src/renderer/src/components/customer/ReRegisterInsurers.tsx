import { lastRegisteredAt, findOpenRequest, isSameInsurerName, type RegistrationHistoryItem } from '@shared/insurance/reRegistration'

const day = (iso?: string): string => {
  const t = Date.parse(iso ?? '')
  return Number.isNaN(t)
    ? ''
    : new Date(t).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\.$/, '').replace(/\. /g, '.')
}

/**
 * 이미 등록된 보험사 — 등록일을 보여 주고, 유효기간이 지난 곳은 [재등록]을 체크해 다시 요청하게 한다.
 * 등록일 기록이 없는 곳(앱에 요청 기록이 생기기 전)은 날짜 없이 보여 준다.
 */
export default function ReRegisterInsurers({
  registered,
  history,
  picked,
  onToggle
}: {
  registered: string[]
  history: readonly RegistrationHistoryItem[]
  picked: string[]
  onToggle: (insurer: string) => void
}): JSX.Element | null {
  if (registered.length === 0) return null
  return (
    <div className="mb-3 rounded-xl border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a]">
      <div className="text-[14px] font-bold text-[#0e1e3a]">이미 등록된 보험사</div>
      <p className="mt-0.5 text-[13px] text-[#475569]">
        유효기간이 지나 고객정보가 안 보이면 [재등록]을 체크하세요. 동의서 서명부터 새로 진행합니다.
      </p>
      <div className="mt-2 space-y-1.5">
        {registered.map((ins) => {
          const at = day(lastRegisteredAt(history, ins))
          const waiting = Boolean(findOpenRequest(history, [ins]))
          const checked = picked.some((p) => isSameInsurerName(p, ins))
          return (
            <label
              key={ins}
              className={[
                'flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2',
                checked ? 'border-[#2272eb] bg-[#e8f3ff]' : 'border-[#e2e8f0] bg-white'
              ].join(' ')}
            >
              <span className="text-[14px] font-semibold text-[#0e1e3a]">{ins}</span>
              <span className="rounded-full bg-[#d1fae5] px-2 py-0.5 text-[12.5px] font-medium text-[#065f46]">
                ✓ {at ? `${at} 등록` : '등록됨'}
              </span>
              {waiting ? (
                <span className="rounded-full bg-[#fef3c7] px-2 py-0.5 text-[12.5px] font-medium text-[#92400e]">처리 대기 중</span>
              ) : null}
              <span className="ml-auto inline-flex items-center gap-1.5 text-[14px] font-bold text-[#1b64da]">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(ins)}
                  aria-label={`${ins} 재등록`}
                  className="h-5 w-5 accent-[#2272eb]"
                />
                재등록
              </span>
            </label>
          )
        })}
      </div>
    </div>
  )
}
