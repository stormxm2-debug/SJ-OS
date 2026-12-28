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
                'inline-flex items-center gap-1 rounded-full border px-4 py-2 text-[15px] font-medium transition',
                on
                  ? 'border-[#2272eb] bg-[#2272eb] text-white'
                  : 'border-[#cbd5e1] bg-white text-[#334155] hover:border-[#2272eb]'
              ].join(' ')}
            >
              {on ? <Check className="h-3.5 w-3.5" /> : null}
              {p.label}
              {on ? <span className="ml-0.5 text-[13px] font-medium">{p.code}</span> : null}
            </button>
          )
        })}
      </div>
      <p className="mt-2.5 flex items-start gap-1.5 text-[13px] leading-5 text-[#475569]">
        <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-[#64748b]" />
        <span>
          체크한 플랜만 AI 설계매니저가 설계합니다{value.length > 0 ? ` (${value.map(designPlanLabel).join(' · ')})` : ''}. 나중에
          수정에서 바꿀 수 있어요.
        </span>
      </p>
    </div>
  )
}
