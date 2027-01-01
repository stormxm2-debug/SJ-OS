import { useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, FileDown, FileText, Landmark, Loader2 } from 'lucide-react'
import { won, type ClaimExpertResult, type ClaimItem } from '@renderer/services/insurance-claim/claimExpertService'
import { suggestRouting } from '@renderer/services/insurance-claim/claimFaxService'
import {
  buildClaimPdfFilename,
  mergeClaimDocuments,
  saveClaimPdf
} from '@renderer/services/insurance-claim/claimPdfBundle'
import { cleanInsurerDisplayName } from '@renderer/services/insurance-claim/claimCoverageRecommendation'
import { tierOf, tierTotals } from '@renderer/services/insurance-claim/claimTiers'

/**
 * 회사별 청구 카드 — 청구비서 결과 맨 위.
 *
 *  ┌ 메리츠화재에 청구하세요 ················ 150,000원 ┐
 *  │ 질병입원일당   3만원×5일               150,000원  │
 *  │ 보낼 서류  [진단서] [입퇴원확인서]                 │
 *  │ [메리츠화재 서류 파일 만들기]                      │
 *  └────────────────────────────────────────────────────┘
 *
 * "어느 회사에 · 무엇을 · 얼마 · 어떤 서류로" 를 한 장에 모은다.
 * 버튼을 누르면 그 회사 청구에 필요한 서류만 PDF 한 개로 묶어 저장한다.
 * 보장분석표·증권·약관은 보험사에 보내지 않으므로 묶음에서 자동으로 빠진다.
 * 파일은 이 기기 메모리에서만 만든다(서버 호출 없음).
 */
export interface ClaimCompanyCardsProps {
  result: ClaimExpertResult
  /** 이번 분석에 올린 원본 파일 — 지난 분석을 다시 열면 비어 있다(파일 만들기 버튼이 숨는다). */
  files: File[]
  customerName?: string | null
}

const BASIS_LABEL: Record<ClaimItem['basisSource'], string> = {
  'clause-confirmed': '약관 조항 확인됨',
  'web-confirmed': '인터넷 약관 확인',
  'policy-stated': '가입 내역 기준',
  'standard-estimate': '표준약관 추정'
}

const BASIS_STYLE: Record<ClaimItem['basisSource'], string> = {
  'clause-confirmed': 'bg-[#d1fae5] text-[#065f46]',
  'web-confirmed': 'bg-[#ede9fe] text-[#5b21b6]',
  'policy-stated': 'bg-[#e0f2fe] text-[#075985]',
  'standard-estimate': 'bg-[#fef3c7] text-[#92400e]'
}

interface CompanyPlan {
  name: string
  subtotal: number
  items: ClaimItem[]
  /** 이 회사에 보낼 파일(원본 files 기준 순번)과 그 서류 종류 */
  docs: { index: number; fileName: string; docType: string }[]
  /** 필요한데 올린 서류 중에 없는 종류 */
  missing: string[]
  needed: string[]
}

type SaveState = { status: 'idle' | 'busy' | 'done' | 'error'; message?: string }

export default function ClaimCompanyCards({ result, files, customerName }: ClaimCompanyCardsProps): JSX.Element | null {
  const plans: CompanyPlan[] = useMemo(() => {
    const fileNames = files.map((f) => f.name)
    const routing = suggestRouting(result, fileNames)
    return result.companies.map((c, ci) => {
      const route = routing.perCompany[ci]
      const needed = route?.neededDocTypes ?? []
      const docs = (route?.fileIndexes ?? []).map((i) => ({
        index: i,
        fileName: fileNames[i] || `서류 ${i + 1}`,
        docType: routing.fileDocTypes[i] || '기타'
      }))
      const have = routing.faxableIndexes.map((i) => routing.fileDocTypes[i] || '')
      const missing = needed.filter((n) => !have.some((t) => t && (t.includes(n) || n.includes(t))))
      return { name: cleanInsurerDisplayName(c.name) || '보험사', subtotal: c.subtotal, items: c.items, docs, missing, needed }
    })
  }, [result, files])

  const [save, setSave] = useState<Record<number, SaveState>>({})
  const [allBusy, setAllBusy] = useState(false)

  if (plans.length === 0) return null
  const hasFiles = files.length > 0

  const makeOne = async (ci: number): Promise<boolean> => {
    const plan = plans[ci]
    if (!plan || plan.docs.length === 0) return false
    setSave((s) => ({ ...s, [ci]: { status: 'busy' } }))
    try {
      const inputs = await Promise.all(
        plan.docs.map(async (d) => {
          const f = files[d.index]
          return { name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) }
        })
      )
      const bytes = await mergeClaimDocuments(inputs)
      const filename = buildClaimPdfFilename({ customerName, insurer: plan.name })
      const r = await saveClaimPdf(bytes, filename)
      setSave((s) => ({
        ...s,
        [ci]: r.mode === 'cancelled' ? { status: 'idle' } : { status: 'done', message: `${filename} ${r.mode === 'share' ? '공유함' : '저장함'}` }
      }))
      return r.mode !== 'cancelled'
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : '파일을 만들지 못했습니다. 다시 눌러 주세요.'
      setSave((s) => ({ ...s, [ci]: { status: 'error', message } }))
      return false
    }
  }

  const makeAll = async (): Promise<void> => {
    setAllBusy(true)
    for (let ci = 0; ci < plans.length; ci += 1) {
      if (plans[ci].docs.length === 0) continue
      await makeOne(ci)
      // 브라우저가 연속 내려받기를 막지 않게 잠깐 쉰다
      await new Promise((r) => setTimeout(r, 350))
    }
    setAllBusy(false)
  }

  const makeable = plans.filter((p) => p.docs.length > 0).length

  return (
    <section aria-label="회사별 청구 안내" className="space-y-3" data-testid="claim-company-cards">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[17px] font-extrabold text-[#0e1e3a]">회사별로 서류 보내기</h2>
          <p className="mt-0.5 text-[12.5px] text-[#475569]">보장별 금액은 위 표에서 보세요. 여기서는 회사마다 낼 서류를 확인하고, 버튼으로 그 회사 서류만 한 파일로 묶습니다.</p>
        </div>
        {hasFiles && makeable > 1 ? (
          <button
            type="button"
            onClick={() => void makeAll()}
            disabled={allBusy}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#2272eb] bg-white px-3 py-2 text-[12.5px] font-extrabold text-[#1b64da] hover:bg-[#f0f6ff] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {allBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
            회사별 파일 {makeable}개 한 번에 만들기
          </button>
        ) : null}
      </div>

      {plans.map((p, ci) => {
        const st = save[ci] ?? { status: 'idle' }
        return (
          <article key={`${p.name}:${ci}`} className="overflow-hidden rounded-2xl border border-[#cfe3ff] bg-white text-[#0e1e3a] shadow-[0_1px_6px_rgba(14,30,58,0.06)]">
            {/* 회사 · 합계 */}
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-[#0e1e3a] px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <Landmark className="h-4 w-4 shrink-0 text-[#e6c877]" />
                <h3 className="truncate text-[16px] font-extrabold text-white">
                  {p.name}
                  <span className="ml-1 text-[13px] font-bold text-[#e6c877]">에 청구하세요</span>
                </h3>
              </div>
              {(() => {
                const t = tierTotals([p])
                return (
                  <span className="ml-auto shrink-0 text-right">
                    <span className="block text-[17px] font-black text-white">{t.sure > 0 ? won(t.sure) : t.arguable > 0 ? '확실 0원' : '금액 확인 필요'}</span>
                    {t.arguable > 0 ? <span className="block text-[11.5px] font-bold text-[#e6c877]">+ 청구해 볼 만함 최대 {won(t.arguable)}</span> : null}
                  </span>
                )
              })()}
            </header>

            {/* 담보 · 금액 */}
            <ul className="divide-y divide-[#e2e8f0]">
              {[...p.items].sort((a, b) => Number(tierOf(a) === 'arguable') - Number(tierOf(b) === 'arguable')).map((it, ii) => {
                const arg = tierOf(it) === 'arguable'
                return (
                  <li key={`${it.coverage}:${ii}`} className={['px-4 py-2.5', arg ? 'bg-[#fffbeb]' : ''].join(' ')}>
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="min-w-0">
                        <span className={['mr-1.5 inline-block rounded-full px-1.5 py-0.5 align-middle text-[10.5px] font-extrabold', arg ? 'bg-[#fef3c7] text-[#92400e]' : 'bg-[#d1fae5] text-[#065f46]'].join(' ')}>
                          {arg ? '청구해 볼 만함' : '확실'}
                        </span>
                        <span className="text-[14px] font-bold text-[#0e1e3a]">{it.coverage || '담보 이름 미상'}</span>
                        {it.calc ? <span className="ml-2 text-[12px] text-[#64748b]">{it.calc}</span> : null}
                      </div>
                      <span className={['shrink-0 text-[14px] font-extrabold', it.amount > 0 ? (arg ? 'text-[#92400e]' : 'text-[#0e1e3a]') : 'text-[#92400e]'].join(' ')}>
                        {it.amount > 0 ? (arg ? `최대 ${won(it.amount)}` : won(it.amount)) : '확인 필요'}
                      </span>
                    </div>
                    {arg && it.argument ? <p className="mt-1 text-[12px] leading-5 text-[#334155]">받을 수 있는 이유: {it.argument}</p> : null}
                    {it.strengthen && it.strengthen.length > 0 ? (
                      <p className="mt-0.5 text-[12px] leading-5 text-[#1957c2]">이 서류를 더 내면 유리: {it.strengthen.join(', ')}</p>
                    ) : null}
                  </li>
                )
              })}
              {p.items.length === 0 ? <li className="px-4 py-2.5 text-[12.5px] text-[#64748b]">지급 가능한 담보를 찾지 못했습니다.</li> : null}
            </ul>

            {/* 보낼 서류 */}
            <div className="border-t border-[#e2e8f0] bg-[#f8fafc] px-4 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[12.5px] font-extrabold text-[#334155]">{hasFiles ? `보낼 서류 ${p.docs.length}개` : '필요한 서류'}</span>
                {hasFiles
                  ? p.docs.map((d) => (
                      <span
                        key={d.index}
                        title={d.fileName}
                        className="inline-flex max-w-[220px] items-center gap-1 rounded-full border border-[#cfe3ff] bg-white px-2.5 py-1 text-[11.5px] font-bold text-[#1957c2]"
                      >
                        <FileText className="h-3 w-3 shrink-0" />
                        <span className="truncate">{d.docType === '기타' ? d.fileName : d.docType}</span>
                      </span>
                    ))
                  : p.needed.map((n) => (
                      <span key={n} className="rounded-full border border-[#e2e8f0] bg-white px-2.5 py-1 text-[11.5px] font-bold text-[#334155]">
                        {n}
                      </span>
                    ))}
              </div>
              {hasFiles && p.missing.length > 0 ? (
                <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-[#fef3c7] px-2.5 py-1.5 text-[12px] font-semibold leading-5 text-[#92400e]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    아직 없는 서류: <b>{p.missing.join(', ')}</b> — 병원에서 받아 함께 내야 합니다.
                  </span>
                </p>
              ) : null}

              {hasFiles ? (
                <button
                  type="button"
                  onClick={() => void makeOne(ci)}
                  disabled={st.status === 'busy' || allBusy || p.docs.length === 0}
                  className={[
                    'mt-3 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[14px] font-extrabold transition',
                    p.docs.length > 0 ? 'bg-[#2272eb] text-white hover:brightness-110 disabled:opacity-70' : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
                  ].join(' ')}
                >
                  {st.status === 'busy' ? <Loader2 className="h-4 w-4 animate-spin" /> : st.status === 'done' ? <Check className="h-4 w-4" /> : <FileDown className="h-4 w-4" />}
                  {st.status === 'busy' ? '파일 만드는 중…' : `${p.name} 서류 파일 만들기`}
                </button>
              ) : (
                <p className="mt-2 text-[11.5px] text-[#64748b]">지난 분석이라 서류 원본이 없습니다. 파일을 만들려면 서류를 다시 올려 분석하세요.</p>
              )}
              {st.status === 'done' && st.message ? <p className="mt-1.5 text-[11.5px] font-semibold text-[#065f46]">{st.message}</p> : null}
              {st.status === 'error' && st.message ? <p className="mt-1.5 text-[11.5px] font-semibold text-[#be123c]">{st.message}</p> : null}
            </div>

            {/* 근거 — 접어 둔다 */}
            {p.items.length > 0 ? (
              <details className="group border-t border-[#e2e8f0]">
                <summary className="flex cursor-pointer items-center gap-1 px-4 py-2 text-[12px] font-bold text-[#475569] [&::-webkit-details-marker]:hidden">
                  <ChevronDown className="h-3.5 w-3.5 transition group-open:rotate-180" /> 왜 받을 수 있는지 (근거)
                </summary>
                <ul className="space-y-2 px-4 pb-3">
                  {p.items.map((it, ii) => (
                    <li key={`basis:${ii}`} className="text-[12px] leading-5 text-[#334155]">
                      <b className="text-[#0e1e3a]">{it.coverage}</b>
                      <span className={['ml-1.5 rounded-full px-1.5 py-0.5 text-[10.5px] font-bold', BASIS_STYLE[it.basisSource]].join(' ')}>{BASIS_LABEL[it.basisSource]}</span>
                      <div className="mt-0.5 text-[#475569]">{it.basis || '근거 설명 없음'}</div>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </article>
        )
      })}
    </section>
  )
}
