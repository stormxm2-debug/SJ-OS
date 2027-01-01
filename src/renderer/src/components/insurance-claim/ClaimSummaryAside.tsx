import type { ClaimStep } from './ClaimStepBar'

export interface ClaimSummaryAsideProps {
  step: ClaimStep
  insuredName: string
  claimTypeLabel: string
  diagnosis: string
  insurers: string[]
  docCount: number
  className?: string
}

/** 단계마다 '다음 할 일' 한 줄. */
function nextTodo(p: ClaimSummaryAsideProps): string {
  if (!p.insuredName.trim()) return '피보험자 성명을 적어 주세요'
  if (p.step === 1) return '다음: 보험사 고르기'
  if (p.insurers.length === 0) return '청구할 보험사를 골라 주세요'
  if (p.step === 2) return '다음: 서류 올리기 (건너뛰어도 됩니다)'
  if (p.step === 3) return '다음: 동의·서명 후 PDF 만들기'
  return '보험사별 PDF를 저장하고 팩스로 보내세요'
}

/**
 * ③ 보험금 청구 오른쪽 '청구 요약' 칸 (2027-01 새 디자인).
 * 지금까지 넣은 값을 한눈에 보여 주고, 다음에 할 일을 한 줄로 알려 준다. 휴대폰에서는 입력 카드 아래로 내려간다.
 */
export default function ClaimSummaryAside(props: ClaimSummaryAsideProps): JSX.Element {
  const { insuredName, claimTypeLabel, diagnosis, insurers, docCount, className = '' } = props
  const name = insuredName.trim()
  const rows: { label: string; value: string; empty: boolean }[] = [
    { label: '고객', value: name || '아직 안 적음', empty: !name },
    { label: '사고', value: claimTypeLabel || '안 고름', empty: !claimTypeLabel },
    { label: '진단명', value: diagnosis.trim() || '—', empty: !diagnosis.trim() },
    {
      label: '보험사',
      value: insurers.length === 0 ? '아직 안 고름' : insurers.length <= 2 ? insurers.join(', ') : `${insurers[0]} 외 ${insurers.length - 1}곳`,
      empty: insurers.length === 0
    },
    { label: '서류', value: `${docCount}개`, empty: docCount === 0 }
  ]
  return (
    <aside
      className={['rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5', className].join(' ')}
      aria-label="청구 요약"
      data-testid="claim-summary-aside"
    >
      <h2 className="text-[15.5px] font-extrabold text-[#0e1e3a]">청구 요약</h2>
      <dl className="mt-2">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-3 border-b border-[#f1f5f9] py-2.5 text-[13.5px]">
            <dt className="shrink-0 text-[#64748b]">{r.label}</dt>
            <dd
              className={[
                'min-w-0 truncate text-right font-extrabold',
                r.empty ? (r.label === '보험사' || r.label === '고객' ? 'text-[#92400e]' : 'text-[#64748b]') : 'text-[#0e1e3a]'
              ].join(' ')}
              title={r.value}
            >
              {r.value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 rounded-xl bg-[#fef3c7] px-3 py-2.5 text-[13px] font-bold leading-5 text-[#92400e]">
        {nextTodo(props)}
      </div>
    </aside>
  )
}
