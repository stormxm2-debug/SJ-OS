import { Check } from 'lucide-react'

/**
 * 보험금 청구(청구서 작성) 단계(PR-B 기준 4단계 골격).
 *  1 정보 → 2 보험사 → 3 서류·분석 → 4 동의·서명·PDF
 * 단계 버튼을 누르면 그 단계 카드로 바로 이동한다.
 */
export type ClaimStep = 1 | 2 | 3 | 4

export const CLAIM_STEPS: { step: ClaimStep; label: string }[] = [
  { step: 1, label: '정보' },
  { step: 2, label: '보험사' },
  { step: 3, label: '서류·분석' },
  { step: 4, label: '동의·서명·PDF' }
]

export interface ClaimStepBarProps {
  step: ClaimStep
  onStepChange: (step: ClaimStep) => void
  /** 상단 고객 요약 칩 — 피보험자 성명 */
  customerName?: string
  /** 상단 고객 요약 칩 — 선택한 보험사 수 */
  insurerCount?: number
  className?: string
}

/** 상단 진행 바 + 고객 요약 칩 (③ 보험금 청구서 맨 위). */
export default function ClaimStepBar({
  step,
  onStepChange,
  customerName,
  insurerCount = 0,
  className = ''
}: ClaimStepBarProps): JSX.Element {
  const name = (customerName ?? '').trim()
  return (
    <div className={['rounded-[22px] border border-[#e2e8f0] bg-white px-3 py-3 text-[#0e1e3a] sm:px-5', className].join(' ')}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12.5px] font-bold text-[#64748b]">고객 요약</span>
        <span
          className={[
            'inline-flex min-h-[28px] items-center rounded-full border px-2.5 py-0.5 text-[12.5px] font-extrabold',
            name ? 'border-[#b3d4ff] bg-[#e8f3ff] text-[#1957c2]' : 'border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]'
          ].join(' ')}
        >
          {name || '고객 미입력'}
        </span>
        <span
          className={[
            'inline-flex min-h-[28px] items-center rounded-full border px-2.5 py-0.5 text-[12.5px] font-extrabold tabular-nums',
            insurerCount > 0
              ? 'border-[#b3d4ff] bg-[#e8f3ff] text-[#1957c2]'
              : 'border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]'
          ].join(' ')}
        >
          보험사 {insurerCount}곳 선택
        </span>
      </div>

      <ol className="mt-2.5 grid grid-cols-4 gap-1 sm:gap-1.5" aria-label="보험금 청구 단계">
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
                  'flex min-h-[56px] w-full items-center justify-center gap-1 rounded-xl border px-1 py-1.5 text-center transition sm:min-h-[48px]',
                  active
                    ? 'border-[#2272eb] bg-[#2272eb] text-white shadow-[0_2px_8px_rgba(34,114,235,0.22)]'
                    : done
                      ? 'border-[#b3d4ff] bg-[#e8f3ff] text-[#1957c2] hover:border-[#2272eb]'
                      : 'border-[#e2e8f0] bg-white text-[#64748b] hover:border-[#93c5fd] hover:text-[#0e1e3a]'
                ].join(' ')}
              >
                <span
                  className={[
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11.5px] font-black tabular-nums',
                    active ? 'bg-white text-[#2272eb]' : done ? 'bg-[#2272eb] text-white' : 'bg-[#f1f5f9] text-[#64748b]'
                  ].join(' ')}
                >
                  {done ? <Check className="h-3 w-3" strokeWidth={3} /> : s}
                </span>
                <span className="text-[11px] font-extrabold leading-tight break-keep sm:text-[13.5px]">{label}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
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
