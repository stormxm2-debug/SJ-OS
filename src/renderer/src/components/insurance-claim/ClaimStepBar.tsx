import { Check } from 'lucide-react'

/**
 * 보험금 청구(청구서 작성) 단계(PR-B 기준 4단계 골격).
 *  1 고객·사고 → 2 보험사 → 3 서류 → 4 서명·PDF
 * 단계 버튼을 누르면 그 단계 카드로 바로 이동한다.
 */
export type ClaimStep = 1 | 2 | 3 | 4

export const CLAIM_STEPS: { step: ClaimStep; label: string }[] = [
  { step: 1, label: '고객·사고' },
  { step: 2, label: '보험사' },
  { step: 3, label: '서류' },
  { step: 4, label: '서명·PDF' }
]

export interface ClaimStepBarProps {
  step: ClaimStep
  onStepChange: (step: ClaimStep) => void
  className?: string
}

/**
 * 제목 줄 오른쪽에 붙는 작은 단계 칩 4개 (2027-01 새 디자인).
 * 예전의 '고객 요약' 칩 줄 + 큰 단계 버튼 카드는 없애고, 요약은 오른쪽 '청구 요약' 칸(ClaimSummaryAside)으로 옮겼다.
 */
export default function ClaimStepBar({ step, onStepChange, className = '' }: ClaimStepBarProps): JSX.Element {
  return (
    <ol className={['flex flex-wrap gap-1.5', className].join(' ')} aria-label="보험금 청구 단계">
      {CLAIM_STEPS.map(({ step: s, label }) => {
        const active = s === step
        const done = s < step
        return (
          <li key={s} className="min-w-0">
            <button
              type="button"
              aria-current={active ? 'step' : undefined}
              onClick={() => onStepChange(s)}
              title={`${s} ${label}`}
              className={[
                'inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-extrabold transition sm:text-[13.5px]',
                active
                  ? 'bg-[#2272eb] text-white shadow-[0_2px_8px_rgba(34,114,235,0.22)]'
                  : done
                    ? 'bg-[#d1fae5] text-[#065f46] hover:brightness-95'
                    : 'bg-[#f1f5f9] text-[#475569] hover:bg-[#e2e8f0] hover:text-[#0e1e3a]'
              ].join(' ')}
            >
              <span
                className={[
                  'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-black tabular-nums',
                  active ? 'bg-white text-[#2272eb]' : done ? 'bg-[#059669] text-white' : 'bg-white text-[#64748b]'
                ].join(' ')}
              >
                {done ? <Check className="h-3 w-3" strokeWidth={3} /> : s}
              </span>
              {label}
            </button>
          </li>
        )
      })}
    </ol>
  )
}

/** 단계 카드 공통 머리글 — 번호 배지 + 제목 + 설명. */
export function ClaimStepHeading({
  step,
  title,
  desc
}: {
  step: ClaimStep
  title: string
  desc?: string
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[#2272eb] text-[13.5px] font-black text-white tabular-nums">
        {step}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-[16px] font-extrabold leading-tight text-[#0e1e3a] sm:text-[18px]">{title}</h2>
        {desc ? <p className="mt-0.5 text-[12.5px] leading-5 text-[#64748b] sm:text-[13px]">{desc}</p> : null}
      </div>
    </div>
  )
}
