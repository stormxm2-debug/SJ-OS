import { Check, ClipboardList } from 'lucide-react'
import { DESIGN_PLANS, designPlanLabel, toggleDesignPlan, type DesignPlanCode } from '@shared/insurance/designPlans'

/**
 * 고객등록 설계 플랜 체크 칩 — AI 설계매니저 PR 1.
 * 1탭 다중 선택 → 정규화 코드(driver/comprehensive/surgery/cancer/nursing/dental)로 저장.
 * PR 2(오마이매니저 자동 조회)가 이 값을 읽어 해당 플랜만 설계한다.
 */
export default function DesignPlanCheckChips({
  value,
  onChange,
  testIdPrefix = 'plan'
}: {
  value: readonly DesignPlanCode[]
  onChange: (next: DesignPlanCode[]) => void
  testIdPrefix?: string
}): JSX.Element {
  return (
    <div data-testid={`${testIdPrefix}-check-wrap`}>
      <div className="flex flex-wrap items-center gap-1.5" data-testid={`${testIdPrefix}-check-chips`}>
        {DESIGN_PLANS.map((p) => {
          const on = value.includes(p.code)
          return (
            <button
              key={p.code}
              type="button"
              title={p.hint}
              aria-pressed={on}
              data-testid={`${testIdPrefix}-chip-${p.code}`}
              onClick={() => onChange(toggleDesignPlan(value, p.code))}
              className={[
                'inline-flex items-center gap-1 rounded-full border px-3.5 py-1.5 text-[12.5px] font-bold transition',
                on
                  ? 'border-[#1d6fe2] bg-[#1d6fe2] text-white shadow-[0_2px_8px_rgba(29,111,226,0.25)]'
                  : 'border-[#cbd5e1] bg-white text-[#475569] hover:border-[#93c5fd] hover:bg-[#f8fbff]'
              ].join(' ')}
            >
              {on ? <Check className="h-3.5 w-3.5" /> : null}
              {p.label}
              {on ? <span className="ml-0.5 rounded bg-white/20 px-1 text-[10px] font-semibold">{p.code}</span> : null}
            </button>
          )
        })}
      </div>
      <p className="mt-1.5 flex items-start gap-1 text-[11.5px] leading-4 text-[#64748b]">
        <ClipboardList className="mt-0.5 h-3 w-3 shrink-0 text-[#1d6fe2]" />
        <span>
          체크한 플랜만 AI 설계매니저가 설계합니다{value.length > 0 ? ` (${value.map(designPlanLabel).join(' · ')})` : ''}. 나중에
          수정에서 바꿀 수 있어요.
        </span>
      </p>
    </div>
  )
}
