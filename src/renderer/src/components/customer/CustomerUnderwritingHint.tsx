import { useEffect, useMemo, useState } from 'react'
import { Stethoscope, ChevronRight, HeartPulse } from 'lucide-react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import {
  listUnderwritingCached,
  matchDiseasesToHistory,
  worstStatusByInsurer,
  UNDERWRITING_INSURERS,
  UNDERWRITING_STATUS_LABEL,
  type UnderwritingDisease,
  type UnderwritingStatus
} from '@renderer/services/underwriting/underwritingService'
import {
  extractTermsFromText,
  listExceptionsCached,
  type ExceptionRule
} from '@renderer/services/underwriting/exceptionDiseaseService'

/**
 * 고객 병력 텍스트를 인수 가이드 질병 목록과 실시간 매칭해 "이 고객을 받아줄 수 있는
 * 보험사" 요약을 보여준다. 유병자 예외질환 표와도 매칭해 간편심사 가능 상품 검색으로
 * 연결한다. 병력이 없거나 두 매칭 모두 없으면 아무것도 렌더링하지 않는다.
 * 여러 병력이 매칭되면 회사별로 가장 제한적인 기준(worst)을 표시한다.
 */

const CHIP: Record<UnderwritingStatus, string> = {
  standard: 'bg-emerald-50 text-emerald-700',
  simplified: 'bg-sky-50 text-sky-700',
  exclusion: 'bg-amber-50 text-amber-700',
  loading: 'bg-orange-50 text-orange-700',
  decline: 'bg-rose-50 text-rose-700',
  unknown: 'border border-slate-800 bg-white text-slate-500'
}

export default function CustomerUnderwritingHint({ medicalHistory }: { medicalHistory: string }): JSX.Element | null {
  const { navigate } = useNavigation()
  const [items, setItems] = useState<UnderwritingDisease[]>([])
  const [exceptionRules, setExceptionRules] = useState<ExceptionRule[]>([])

  useEffect(() => {
    let alive = true
    void listUnderwritingCached().then((res) => {
      if (alive && res.ok) setItems(res.items)
    })
    void listExceptionsCached().then((res) => {
      if (alive && res.ok) setExceptionRules(res.data)
    })
    return () => {
      alive = false
    }
  }, [])

  const matched = useMemo(() => matchDiseasesToHistory(medicalHistory, items), [medicalHistory, items])
  const summary = useMemo(() => worstStatusByInsurer(matched), [matched])
  const exceptionTerms = useMemo(() => extractTermsFromText(exceptionRules, medicalHistory), [exceptionRules, medicalHistory])

  if (matched.length === 0 && exceptionTerms.length === 0) return null

  return (
    <div className="mb-5 rounded-xl bg-[#f5f8fd] p-4 text-[#0e1e3a]">
      {matched.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Stethoscope className="h-4 w-4 shrink-0 text-[#64748b]" />
            <span className="text-[15px] font-bold text-[#0e1e3a]">인수 가이드 매칭</span>
            {matched.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => navigate({ name: 'underwriting', q: d.name })}
                className="inline-flex items-center gap-0.5 rounded-full border border-[#cbd5e1] bg-white px-3 py-1 text-[13px] font-medium text-[#334155]"
              >
                {d.name}
                <ChevronRight className="h-3 w-3" />
              </button>
            ))}
          </div>

          <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4">
            {UNDERWRITING_INSURERS.map((insurer) => {
              const s = summary[insurer]?.status ?? 'unknown'
              return (
                <div key={insurer} className="flex flex-wrap items-center justify-between gap-1 rounded-lg bg-white px-2.5 py-2">
                  <span className="text-[13px] text-[#334155]">{insurer}</span>
                  <span className={['shrink-0 rounded-full px-2 py-0.5 text-[13px] font-medium', CHIP[s]].join(' ')}>
                    {UNDERWRITING_STATUS_LABEL[s]}
                  </span>
                </div>
              )
            })}
          </div>
          <p className="mt-2 text-[13px] leading-5 text-[#475569]">
            매칭된 병력 중 가장 제한적인 기준으로 요약했습니다 · 질병 칩을 누르면 상세 기준으로 이동합니다
          </p>
        </>
      ) : null}

      {/* 유병자 예외질환 매칭 → 간편심사 가능 상품 검색으로 연결 */}
      {exceptionTerms.length > 0 ? (
        <div className={['flex flex-wrap items-center gap-1.5', matched.length > 0 ? 'mt-3 border-t border-[#e2e8f0] pt-2' : ''].join(' ')}>
          <HeartPulse className="h-4 w-4 shrink-0 text-[#64748b]" />
          <span className="text-[15px] font-bold text-[#0e1e3a]">유병자 예외질환 매칭</span>
          {exceptionTerms.map((t) => (
            <span key={t} className="rounded-full border border-[#cbd5e1] bg-white px-3 py-1 text-[13px] font-medium text-[#334155]">
              {t}
            </span>
          ))}
          <button
            type="button"
            onClick={() => navigate({ name: 'disease-exceptions', q: exceptionTerms.join('&') })}
            className="inline-flex items-center gap-0.5 px-3.5 py-2 text-[13px] rounded-xl bg-[#2272eb] font-bold text-white transition hover:bg-[#1b64da]"
          >
            가능 상품 보기
            <ChevronRight className="h-3 w-3" />
          </button>
        </div>
      ) : null}
    </div>
  )
}
