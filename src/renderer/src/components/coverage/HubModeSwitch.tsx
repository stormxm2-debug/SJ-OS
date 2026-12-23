import { useNavigation } from '@renderer/navigation/NavigationContext'
import type { View, ViewName } from '@renderer/navigation/types'

/**
 * 한 탭 안에 합쳐진 화면의 상단 모드 전환 (2026-12-24 PR A).
 *  - 복합설계·담보 비교: [최저가 복합설계 | 담보 합산·입원금 표]
 *  - 인수기준·예외질환:  [질병별 인수 기준 | 유병자 예외질환]
 * 각 모드는 기존 라우트(combo-design ↔ hospital-coverage, underwriting ↔ disease-exceptions)를
 * 그대로 쓴다 — 화면·직접 진입·저장본이 하나도 바뀌지 않는다.
 */
export interface HubModeOption {
  key: ViewName
  label: string
  hint?: string
}

export default function HubModeSwitch({
  active,
  options,
  label = '모드 전환'
}: {
  active: ViewName
  options: HubModeOption[]
  label?: string
}): JSX.Element {
  const { navigate } = useNavigation()
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 rounded-2xl border border-[#e2e8f0] bg-[#f1f5f9] p-1">
      {options.map((o) => {
        const on = o.key === active
        return (
          <button
            key={o.key}
            type="button"
            role="tab"
            aria-selected={on}
            data-testid={`mode-${o.key}`}
            onClick={() => {
              if (!on) navigate({ name: o.key } as View)
            }}
            title={o.hint}
            className={[
              'flex-1 whitespace-nowrap rounded-xl px-3 py-2 text-[13px] font-bold transition',
              on
                ? 'bg-white text-[#2272eb] shadow-[0_1px_3px_rgba(15,23,42,0.08)]'
                : 'text-[#64748b] hover:text-[#0e1e3a]'
            ].join(' ')}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** 복합설계·담보 비교 탭의 두 모드 */
export const COMBO_MODE_OPTIONS: HubModeOption[] = [
  { key: 'combo-design', label: '최저가 복합설계', hint: '같은 특약은 더 싼 회사만 남기고 PDF에 X 표시' },
  { key: 'hospital-coverage', label: '담보 합산·입원금 표', hint: '여러 제안서 담보 합산과 1일 입원금 표·엑셀' }
]

/** 인수기준·예외질환 탭의 두 모드 */
export const UNDERWRITING_MODE_OPTIONS: HubModeOption[] = [
  { key: 'underwriting', label: '질병별 인수 기준', hint: '질병을 검색하면 보험사별 인수 가능 여부' },
  { key: 'disease-exceptions', label: '유병자 예외질환', hint: '병력 있는 고객의 간편심사 예외질환 검색' }
]
