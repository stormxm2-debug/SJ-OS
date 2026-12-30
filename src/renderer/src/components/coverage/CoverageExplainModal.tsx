import { Fragment, useEffect } from 'react'
import { X } from 'lucide-react'
import type { Explain } from '@renderer/services/commercial/coverageExplain'

/**
 * 담보 칸을 누르면 뜨는 설명 창 — 좋아지는 점은 큰 초록 머리글·카드로 최대한 크게,
 * 꼭 알려야 할 점은 아래 노란 칸에 짧게. 흰 카드 + 진한 글자(대비 규칙).
 */
export interface ExplainCompany {
  name: string
  value: string
  side: 'before' | 'after'
  /** 이 금액을 이루는 원본 특약 — 원문 이름 그대로 + 개별 금액 (합계 아래에 줄줄이). off = 금액에 더하지 않은 특약 */
  items?: { label: string; amount: string; off?: boolean }[]
  /** 특약 금액의 합과 회사 금액이 다른 까닭 */
  note?: string
}
/** '3억 5,000만원'보다 긴 금액 글자(실비 한도 등)는 이름 옆에 두면 휴대폰에서 이름이 세로로 밀린다 → 아래 줄로 */
const LONG_AMOUNT = 12
interface Props {
  title: string
  explain: Explain
  beforeText: string
  afterText: string
  companies: ExplainCompany[]
  /** 병원에 따라 더 받는 돈 — 예: 종합병원에 입원하면 추가 */
  extras?: { label: string; before: string; after: string }[]
  onTerms?: () => void
  onClose: () => void
}

export function CoverageExplainModal({ title, explain: e, beforeText, afterText, companies, extras = [], onTerms, onClose }: Props): JSX.Element {
  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const good = e.kind === 'up' || e.kind === 'new' || e.kind === 'silson' || e.kind === 'same' || e.kind === 'info'
  const hero = good ? 'bg-gradient-to-br from-[#065f46] to-[#059669] text-white' : 'bg-[#f1f5f9] text-[#0e1e3a]'
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-[#0e1e3a]/50 p-0 sm:items-center sm:p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={`${title} 설명`}>
      <div className="max-h-[92vh] w-full max-w-[560px] overflow-y-auto rounded-t-2xl bg-white text-[#0e1e3a] shadow-2xl sm:rounded-2xl" onClick={(ev) => ev.stopPropagation()}>
        <div className={`relative px-5 pb-4 pt-4 ${hero}`}>
          <button type="button" onClick={onClose} aria-label="닫기" className={`absolute right-3 top-3 rounded-lg p-1 ${good ? 'text-white/80 hover:bg-white/15' : 'text-[#64748b] hover:bg-white'}`}>
            <X className="h-5 w-5" />
          </button>
          <div className={`pr-8 text-[12.5px] font-bold ${good ? 'text-white/85' : 'text-[#64748b]'}`}>{title}</div>
          {e.big ? (
            <div className="mt-1 flex flex-wrap items-end gap-x-2">
              <span className="text-[38px] font-black leading-none tabular-nums">{e.big}</span>
              {e.bigNote ? <span className="pb-1 text-[15px] font-extrabold">{e.bigNote}</span> : null}
            </div>
          ) : (
            <h2 className="mt-1 break-keep pr-6 text-[21px] font-black leading-snug">{e.headline}</h2>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] font-extrabold">
            <span className={`rounded-lg px-2.5 py-1 ${good ? 'bg-white/20' : 'bg-white text-[#475569]'}`}>지금 {beforeText || '없음'}</span>
            <span className="text-[18px]">→</span>
            <span className={`rounded-lg px-3 py-1 text-[14.5px] ${good ? 'bg-white text-[#065f46]' : 'bg-[#0e1e3a] text-white'}`}>{afterText || '없음'}</span>
          </div>
        </div>

        {e.pros.length ? (
          <div className="grid grid-cols-1 gap-2.5 px-4 pt-4 sm:grid-cols-2">
            {e.pros.map((p) => (
              <div key={p.title} className="rounded-2xl border-[1.5px] border-[#6ee7b7] bg-[#ecfdf5] px-3.5 py-3">
                <div className="text-[22px] leading-none">{p.icon}</div>
                <div className="mt-1.5 break-keep text-[15.5px] font-black leading-snug text-[#065f46]">{p.title}</div>
                <p className="mt-1 break-keep text-[12.5px] font-semibold leading-relaxed text-[#334155]">{p.desc}</p>
              </div>
            ))}
          </div>
        ) : null}

        {e.cons.length ? (
          <div className="mx-4 mt-3 rounded-xl border border-[#fde68a] bg-[#fffbeb] px-3 py-2 text-[12px] font-semibold leading-relaxed text-[#78350f]">
            <b className="text-[#b45309]">⚠ 함께 안내</b> {e.cons.join(' ')}
          </div>
        ) : null}

        {extras.length ? (
          <div className="mx-4 mt-3 rounded-2xl border border-[#bae6fd] bg-[#f0f9ff] px-3.5 py-3">
            <div className="mb-1.5 text-[13px] font-extrabold text-[#075985]">병원에 따라 더 받는 돈</div>
            {extras.map((x) => (
              <div key={x.label} className="flex items-center justify-between gap-2 border-t border-[#e0f2fe] py-1.5 first:border-t-0">
                <span className="text-[13.5px] font-bold text-[#0e1e3a]">{x.label}</span>
                <span className="text-right text-[13.5px] font-extrabold tabular-nums">
                  <span className="text-[#334155]">{x.before ? `+${x.before}` : '없음'}</span>
                  <span className="mx-1.5 text-[#94a3b8]">→</span>
                  <span className="text-[#047857]">{x.after ? `+${x.after}` : '없음'}</span>
                </span>
              </div>
            ))}
            <div className="mt-1 text-[11.5px] font-semibold text-[#64748b]">왼쪽 기존 → 오른쪽 이후 · 위 금액에 더해 받습니다</div>
          </div>
        ) : null}

        {companies.length ? (
          <div className="px-4 pt-3">
            <div className="mb-1 text-[13px] font-extrabold text-[#334155]">회사별</div>
            <table className="w-full border-collapse text-[13px]">
              <tbody>
                {companies.map((c, i) => {
                  const hasItems = !!c.items?.length
                  const nameTone = c.side === 'after' ? 'text-[#047857]' : 'text-[#334155]'
                  const amtTone = c.side === 'after' ? 'text-[#047857]' : 'text-[#0e1e3a]'
                  return (
                    <Fragment key={i}>
                      <tr className={hasItems ? '' : 'border-b border-[#e2e8f0]'}>
                        <td className={`${hasItems ? 'pb-1 pt-2' : 'py-1.5'} font-bold ${nameTone}`}>
                          {c.name} <span className="text-[11.5px] font-semibold text-[#64748b]">({c.side === 'after' ? '이후' : '기존'})</span>
                        </td>
                        <td className={`${hasItems ? 'pb-1 pt-2' : 'py-1.5'} whitespace-nowrap text-right font-bold tabular-nums ${amtTone}`}>{c.value}</td>
                      </tr>
                      {hasItems ? (
                        <tr className="border-b border-[#e2e8f0]">
                          <td colSpan={2} className="pb-2">
                            {c.note ? <p className="mb-1 pl-2.5 text-[12px] font-semibold text-[#64748b]">{c.note}</p> : null}
                            <ul className="space-y-1">
                              {c.items!.map((it, j) => {
                                const below = it.amount.length > LONG_AMOUNT
                                return (
                                  <li key={j} className={`pl-2.5 text-[12px] leading-snug ${below ? '' : 'flex items-start justify-between gap-3'}`}>
                                    <span className={`min-w-0 flex-1 break-words [overflow-wrap:anywhere] ${it.off ? 'font-medium text-[#64748b]' : 'font-semibold text-[#475569]'}`}>
                                      <span className="mr-1 text-[#64748b]">·</span>
                                      {it.label}
                                    </span>
                                    {it.amount ? (
                                      <span className={`tabular-nums ${it.off ? 'font-medium text-[#64748b]' : `font-bold ${amtTone}`} ${below ? 'mt-0.5 block break-keep pl-2' : 'shrink-0 whitespace-nowrap text-right'}`}>
                                        {it.amount}
                                        {it.off ? ' (안 더함)' : ''}
                                      </span>
                                    ) : null}
                                  </li>
                                )
                              })}
                            </ul>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="flex justify-end gap-2 px-4 pb-4 pt-4">
          {onTerms ? (
            <button type="button" onClick={onTerms} className="rounded-xl border border-[#cbd5e1] bg-white px-3.5 py-2 text-[13px] font-bold text-[#0e1e3a]">
              세대별 약관 자세히
            </button>
          ) : null}
          <button type="button" onClick={onClose} className="rounded-xl bg-[#1d6fe2] px-4 py-2 text-[13px] font-bold text-white hover:brightness-110">
            닫기
          </button>
        </div>
      </div>
    </div>
  )
}
