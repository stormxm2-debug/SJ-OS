/**
 * 보험금 청구비서 — 보장분석표·증권(가입 내역) 파일을 병원 서류와 구분하고,
 * 보장분석 전용 판독 결과를 청구비서가 쓰는 서류 모양으로 바꾼다. (순수 함수, 테스트로 고정)
 *
 * 2026-12-30: 청구서류와 KB 보장분석을 같이 올렸는데 보장분석의 담보가 하나도 안 읽혀
 * "증권 없음" 안내만 나왔다. 병원 서류용 판독은 한 장을 수 초 만에 훑는 방식이라
 * 여러 회사·수십 줄 담보가 든 보장분석표를 옮겨 적지 못한다. 그래서 가입 내역 파일은
 * 보장분석 화면이 쓰는 전용 판독(coverage-extract, 회사별로 나눠 읽기)으로 보낸다.
 */

/** 파일 쓰임새 — medical: 병원 서류(보험사에 보냄) / coverage: 가입 내역(보장분석·증권, 우리만 봄) */
export type ClaimFileKind = 'medical' | 'coverage'

const COVERAGE_NAME_RE = /보장\s*분석|증권|가입\s*내역|가입\s*현황|가입\s*담보|계약\s*현황|보유\s*계약|내\s*보험|coverage|policy/i
/** '진료비 세부내역서' 같은 병원 서류 이름은 가입 내역으로 보지 않는다 */
const MEDICAL_NAME_RE = /진료|진단|영수|세부|입원|퇴원|수술|처방|소견|검사|통원|약제/

/** 파일 이름으로 쓰임새 짐작 — 모르면 병원 서류. (틀리면 화면에서 손으로 바꾼다) */
export function guessClaimFileKind(name: string): ClaimFileKind {
  const n = String(name ?? '').normalize('NFC')
  if (MEDICAL_NAME_RE.test(n)) return 'medical'
  return COVERAGE_NAME_RE.test(n) ? 'coverage' : 'medical'
}

/** 파일 구분 키 — 이름:크기 (첨부 목록의 중복 제거 기준과 같다) */
export function claimFileKey(f: { name: string; size: number }): string {
  return `${f.name}:${f.size}`
}

/** 판독된 서류 종류가 가입 내역인지 — 이 서류는 보험사에 보내지 않는다 */
export function isCoverageDocType(docType: string | null | undefined): boolean {
  const t = String(docType ?? '')
  return t.includes('증권') || t.includes('보장분석') || t.includes('가입내역')
}

/** 보장분석 전용 판독이 돌려주는 계약 1건 (shared/insurance/coverageExtract 의 ExtractedDoc 과 같은 모양) */
export interface CoveragePolicyLike {
  insurer: string | null
  product: string | null
  contractDate?: string | null
  paidUp?: boolean
  items: { category?: string; label: string; amountText?: string; amountManwon?: number | null }[]
}

/** 청구비서 서류 1건 (claimExpertService 의 ExtractedDoc 과 같은 모양) */
export interface ClaimDocLike {
  index: number
  docType: string
  insurer?: string | null
  productName?: string | null
  policyNo?: string | null
  coverages: { name: string; amount?: number | string; payRule?: string; clause?: string }[]
  medicalFacts: { date?: string; fact: string; cost?: string | number }[]
  notes?: string
  fileName?: string
}

/**
 * 보장분석 판독 결과(계약 목록) → 청구비서 서류 목록. 계약 하나가 '증권' 한 건이 된다.
 * 담보가 없는 계약은 버린다. 금액은 만원 → 원.
 */
export function coveragePoliciesToClaimDocs(policies: CoveragePolicyLike[], fileName: string): ClaimDocLike[] {
  const out: ClaimDocLike[] = []
  for (const p of policies ?? []) {
    const coverages = (p.items ?? [])
      .map((it) => {
        const name = String(it.label ?? '').trim()
        const manwon = typeof it.amountManwon === 'number' && Number.isFinite(it.amountManwon) && it.amountManwon > 0 ? it.amountManwon : null
        const text = String(it.amountText ?? '').trim()
        return {
          name,
          ...(manwon !== null ? { amount: Math.round(manwon * 10000) } : {}),
          ...(text ? { payRule: `가입금액 ${text}` } : {})
        }
      })
      .filter((c) => c.name)
    if (coverages.length === 0) continue
    const notes = [
      p.contractDate ? `계약일 ${p.contractDate}` : '',
      p.paidUp ? '납입완료' : '',
      '보장분석표(가입 내역)에서 읽은 담보 — 약관 조항은 없음'
    ]
      .filter(Boolean)
      .join(' · ')
    out.push({
      index: out.length + 1,
      docType: '증권',
      insurer: p.insurer ? String(p.insurer).trim() : null,
      productName: p.product ? String(p.product).trim() : null,
      policyNo: null,
      coverages,
      medicalFacts: [],
      notes,
      fileName
    })
  }
  return out
}

/** 결과 화면 한 줄 요약용 — 가입 내역에서 읽은 회사 수·담보 수 */
export function coverageDocSummary(docs: ClaimDocLike[]): { insurers: string[]; coverageCount: number } {
  const insurers: string[] = []
  let coverageCount = 0
  for (const d of docs ?? []) {
    if (!isCoverageDocType(d.docType) && d.coverages.length === 0) continue
    coverageCount += d.coverages.length
    const name = String(d.insurer ?? '').trim()
    if (name && !insurers.includes(name)) insurers.push(name)
  }
  return { insurers, coverageCount }
}
