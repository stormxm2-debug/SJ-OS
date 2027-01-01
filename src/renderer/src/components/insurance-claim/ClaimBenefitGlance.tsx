import type { ComponentType } from 'react'
import { Accessibility, BedDouble, Bone, Building2, CircleHelp, HeartHandshake, Pill, Receipt, Scissors, ShieldAlert, Stethoscope } from 'lucide-react'
import { won, type ClaimExpertResult } from '@renderer/services/insurance-claim/claimExpertService'
import { groupByBenefit, type BenefitKind } from '@renderer/services/insurance-claim/claimBenefitGroups'

/**
 * 보장별 한눈에 — 청구비서 결과 맨 위 표.
 *
 *  입원비   ① DB손해보험  질병입원일당 3만원×5일   150,000원
 *           ② 현대해상    질병입원일당            100,000원      → 3곳에 청구 · 250,000원
 *  수술비   ① DB손해보험  질병수술비 2종          500,000원
 *
 * "입원비는 어디에, 수술비는 어디에, 얼마" 를 표 한 장으로. 서류 묶기는 아래 회사별 카드에서.
 */
const ICON: Record<BenefitKind, ComponentType<{ className?: string }>> = {
  진단비: Stethoscope,
  수술비: Scissors,
  입원비: BedDouble,
  간병: HeartHandshake,
  통원: Building2,
  실손의료비: Receipt,
  치료비: Pill,
  '골절·화상': Bone,
  후유장해: Accessibility,
  사망: ShieldAlert,
  기타: CircleHelp
}

const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']

export default function ClaimBenefitGlance({ result }: { result: ClaimExpertResult }): JSX.Element | null {
  const groups = groupByBenefit(result.companies)
  if (groups.length === 0) return null
  return (
    <section aria-label="보장별 한눈에" className="overflow-hidden rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a]" data-testid="claim-benefit-glance">
      <header className="border-b border-[#e2e8f0] px-4 py-3.5 sm:px-5">
        <h2 className="text-[18px] font-extrabold text-[#0e1e3a]">보장별로 어디에 청구하면 얼마</h2>
        <p className="mt-0.5 text-[12.5px] text-[#64748b]">보장 종류마다 청구할 회사와 받을 금액입니다. ①②③은 청구할 회사 순서입니다.</p>
      </header>
      <div className="divide-y divide-[#e2e8f0]">
        {groups.map((g) => {
          const Icon = ICON[g.kind]
          const order = new Map(g.companies.map((c, i) => [c, i]))
          return (
            <div key={g.kind} className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-2 px-4 py-3.5 sm:grid-cols-[180px_minmax(0,1fr)] sm:px-5">
              {/* 보장 종류 + 합계 */}
              <div className="flex items-start justify-between gap-3 sm:block">
                <div className="flex items-center gap-2">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#e8f3ff]">
                    <Icon className="h-[18px] w-[18px] text-[#2272eb]" />
                  </span>
                  <div>
                    <div className="text-[16px] font-extrabold leading-tight text-[#0e1e3a]">{g.kind}</div>
                    <div className="text-[12px] font-semibold text-[#64748b]">{g.companies.length}곳에 청구</div>
                  </div>
                </div>
                <div className="text-right sm:mt-2 sm:text-left">
                  <div className="text-[18px] font-black tabular-nums text-[#0e1e3a]">{g.sure > 0 ? won(g.sure) : g.arguable > 0 ? '확실 0원' : '금액 확인'}</div>
                  {g.arguable > 0 ? <div className="text-[12px] font-bold text-[#92400e]">+ 청구해 볼 만함 {won(g.arguable)}</div> : null}
                </div>
              </div>
              {/* 회사별 줄 */}
              <ul className="min-w-0 space-y-1.5">
                {g.lines.map((l, i) => {
                  const arg = l.tier === 'arguable'
                  return (
                    <li key={`${l.company}:${l.coverage}:${i}`} className={['flex items-center gap-2.5 rounded-xl px-3 py-2', arg ? 'bg-[#fffbeb]' : 'bg-[#f8fafc]'].join(' ')}>
                      <span className="w-5 shrink-0 text-center text-[16px] font-black text-[#2272eb]">{CIRCLED[order.get(l.company) ?? 0] ?? '·'}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14.5px] font-extrabold text-[#0e1e3a]">{l.company || '보험사 미상'}</div>
                        <div className="truncate text-[12.5px] text-[#475569]">
                          {l.coverage}
                          {l.calc ? <span className="text-[#64748b]"> · {l.calc}</span> : null}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className={['text-[15px] font-black tabular-nums', arg ? 'text-[#92400e]' : l.amount > 0 ? 'text-[#0e1e3a]' : 'text-[#92400e]'].join(' ')}>
                          {l.amount > 0 ? (arg ? `최대 ${won(l.amount)}` : won(l.amount)) : '금액 확인'}
                        </div>
                        {arg ? <div className="text-[11px] font-bold text-[#92400e]">청구해 볼 만함</div> : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })}
      </div>
    </section>
  )
}
