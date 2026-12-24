import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, FileDown } from 'lucide-react'
import {
  buildClaimRecommendations,
  matchingInsurerNames
} from '@renderer/services/insurance-claim/claimCoverageRecommendation'
import { listInsurerFax, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import type { ClaimExpertResult } from '@renderer/services/insurance-claim/claimExpertService'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole } from '@renderer/navigation/roleAccess'
import InsurerFaxManagerCard from '@renderer/components/insurance-claim/InsurerFaxManagerCard'
import ClaimRecommendationCard from '@renderer/components/insurance-claim/ClaimRecommendationCard'

/**
 * 청구비서 분석 결과 → ③ 보험금 청구 Step 4 로 넘기는 간결 패널 (2026-12-23 PR 3).
 *
 * 예전에는 이 패널 안에서 보험사별 PDF 저장·일괄 저장·팩스번호 복사·자동팩스 UI 를 따로
 * 제공해 ③ 보험금 청구와 PDF 저장 로직이 두 곳에 겹쳐 있었다. 이제 PDF 저장은
 * **③ 보험금 청구(claim-form) Step 4 한 곳**에서만 한다 — 이 패널은
 *  - 담보별 추천 보험사 카드(PR #496 — 보험사 칩으로 청구에서 뺄 회사를 고른다)
 *  - `[③ 보험금 청구에서 PDF 만들기 →]` — 고객·고른 보험사·서류·판독결과를 공용
 *    `claimWorkspaceStore` 로 그대로 넘겨 claim-form Step 4 를 연다
 *  만 보여 준다. Step 4(ClaimExportCard)에서 공식 양식 자동 채움·공식 FAX 번호(PR #497)·
 *  보험사별 PDF 일괄 저장·청구 완료 0/N 체크리스트가 모두 그대로 동작한다.
 *  (관리자용 보험사 청구 FAX 번호 관리 카드는 그대로 둔다)
 */
export default function ClaimFaxPanel({
  result,
  onOpenClaimForm
}: {
  result: ClaimExpertResult
  /** 고른 보험사(보험사 표시명 또는 원문 회사명)를 워크스페이스에 넣고 ③ 청구서 Step 4 로 이동 */
  onOpenClaimForm: (selectedInsurers?: string[]) => void
}): JSX.Element {
  const { session } = useSession()
  const admin = isAdminRole(session.role)

  const recommendations = useMemo(() => buildClaimRecommendations(result), [result])
  const companyNames = useMemo(() => (result.companies ?? []).map((c) => c.name).filter(Boolean), [result])

  // 추천 카드에서 뺀 보험사 — 기본 전부 선택. 결과가 바뀌면 선택을 다시 채운다.
  const [off, setOff] = useState<Set<string>>(new Set())
  useEffect(() => {
    setOff(new Set())
  }, [result])

  const isInsurerSelected = (recInsurer: string): boolean => {
    const names = matchingInsurerNames(recInsurer, companyNames)
    return names.length === 0 ? true : names.some((n) => !off.has(n))
  }
  const toggleRecInsurer = (recInsurer: string): void => {
    const names = matchingInsurerNames(recInsurer, companyNames)
    if (names.length === 0) return
    setOff((prev) => {
      const anyOn = names.some((n) => !prev.has(n))
      const next = new Set(prev)
      if (anyOn) names.forEach((n) => next.add(n))
      else names.forEach((n) => next.delete(n))
      return next
    })
  }
  const toggleAllRec = (select: boolean): void => {
    setOff(select ? new Set() : new Set(companyNames))
  }
  const selectedCompanies = companyNames.filter((n) => !off.has(n))

  // 관리자 — 보험사 청구 FAX 번호 관리는 이 결과 화면에서도 그대로 할 수 있게 둔다.
  const [faxList, setFaxList] = useState<InsurerFax[]>([])
  const refreshFax = (): void => void listInsurerFax().then((r) => setFaxList(r.items))
  useEffect(() => {
    if (admin) refreshFax()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin])

  return (
    <div className="space-y-3">
      <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="③ 보험금 청구에서 PDF 만들기">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <FileDown className="h-4 w-4 text-[#1b64da]" />
            <h3 className="text-sm font-extrabold text-[#0e1e3a]">③ 보험금 청구에서 PDF 만들기 · 공식 FAX 번호 · 청구 완료 체크</h3>
          </div>
          <span className="rounded-full border border-[#cfe3ff] bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1957c2]">PDF 저장 한곳 · Step 4</span>
        </div>
        <p className="mt-2 text-[12px] leading-5 text-[#64748b]">
          이 분석의 고객·보험사({companyNames.length}곳)·판독 서류를 <b className="text-[#334155]">③ 보험금 청구 Step 4</b> 로 그대로 넘깁니다. 공식 양식 자동 채움,
          보험사별 공식 <b className="text-[#334155]">FAX 번호 복사</b>, <b className="text-[#334155]">보험사별 PDF 일괄 저장</b>,{' '}
          <b className="text-[#334155]">청구 완료 0/N 체크리스트</b>는 Step 4 한 곳에서 처리합니다.
        </p>

        {recommendations.length > 0 ? (
          <ClaimRecommendationCard
            recommendations={recommendations}
            isInsurerSelected={isInsurerSelected}
            onToggleInsurer={toggleRecInsurer}
            onToggleAll={toggleAllRec}
            exportCount={selectedCompanies.length}
            onSaveAll={() => onOpenClaimForm(selectedCompanies)}
            batchBusy={false}
            batchProgress={null}
            batchResult={null}
            claimDone={{}}
            onToggleClaimDone={() => undefined}
            saveAllLabel="③ 보험금 청구에서 PDF 만들기 →"
            hideChecklist
          />
        ) : null}

        <button
          type="button"
          onClick={() => onOpenClaimForm(selectedCompanies.length > 0 ? selectedCompanies : undefined)}
          className="mt-3 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-5 py-3 text-[15px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.22)] hover:brightness-110 sm:w-auto"
        >
          ③ 보험금 청구에서 PDF 만들기 <ArrowRight className="h-4 w-4" />
        </button>
        <p className="mt-2 text-[11.5px] leading-5 text-[#64748b]">
          고른 보험사 {selectedCompanies.length}곳 · 첨부 서류는 ③ 보험금 청구 Step 4 의 ‘첨부 서류’로 유지됩니다(증권·약관은 PDF에서 제외). 서류는 이 기기에서만
          처리하며 서버로 보내지 않습니다.
        </p>
      </section>

      {admin ? <InsurerFaxManagerCard list={faxList} onChanged={refreshFax} /> : null}
    </div>
  )
}
