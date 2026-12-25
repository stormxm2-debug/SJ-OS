import { BRAND, brandSiteUrl } from '@renderer/brand/brand'
import { useSession } from '@renderer/navigation/SessionContext'
import CustomerRequestHubPanel, { type HubLinkCreatorResult } from '@renderer/components/customer-hub/CustomerRequestHubPanel'
import { createHyphenHealthLink } from '@renderer/services/health-record/hyphenHealthService'
import { createHiraUploadLink } from '@renderer/services/health-record/hiraUploadService'

/**
 * FC 쪽 '내 요청 한 장 링크' 화면 — 고객 메뉴 허브의 '내 요청 한 장' 탭.
 * 심평원 링크 발급은 기존 공개 링크 생성 함수(createHyphenHealthLink · createHiraUploadLink)를 그대로 쓴다.
 */
export default function CustomerRequestHubPage(): JSX.Element {
  const { session } = useSession()
  const origin = brandSiteUrl(BRAND, typeof window !== 'undefined' ? window.location.origin : '')
  const staffLabel = session?.name ? `${session.name} 설계사` : '담당 설계사'

  const makeAuth = async (customerName: string): Promise<HubLinkCreatorResult> => {
    const res = await createHyphenHealthLink({ customerName, appOrigin: origin })
    return { ok: res.ok && Boolean(res.url), url: res.url, error: res.error }
  }

  const makePdf = async (customerName: string): Promise<HubLinkCreatorResult> => {
    const res = await createHiraUploadLink({ customerName, kind: 'medical-history', appOrigin: origin })
    return { ok: res.ok && Boolean(res.url), url: res.url, error: res.error }
  }

  return (
    <CustomerRequestHubPanel
      brandName={BRAND.name}
      staffLabel={staffLabel}
      origin={origin}
      onCreateHiraAuth={makeAuth}
      onCreateHiraPdf={makePdf}
    />
  )
}
