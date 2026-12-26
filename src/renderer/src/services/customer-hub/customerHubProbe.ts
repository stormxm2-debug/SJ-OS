import { hyphenInfo } from '@renderer/services/health-record/hyphenHealthService'
import { hiraUploadInfo } from '@renderer/services/health-record/hiraUploadService'
import { parseHiraSubLink, type HubItem } from './customerRequestHub'

/**
 * '내 요청 한 장' 고객 화면 — 심평원 항목이 실제로 끝났는지 기존 공개 함수로 확인한다.
 *
 * 하이픈 간편인증·0원 PDF 업로드 링크는 이미 한 번 쓰면 `code: 'LINK_USED'` 를 돌려준다
 * (기존 HiraUploadPage·HiraAuthPage 와 같은 응답). 그때 이 항목을 '완료'로 보여 준다.
 * 두 함수 모두 `{ ignoreDemo: true }` 로 서버를 찾으므로 카톡 인앱·데모 기기에서도 동작한다.
 */
export async function probeHubItemDone(item: HubItem): Promise<boolean> {
  if (item.key !== 'hira' || !item.url) return false
  const sub = parseHiraSubLink(item.url)
  try {
    if (sub.kind === 'auth') {
      const res = await hyphenInfo(sub.r, sub.t)
      return !res.ok && res.code === 'LINK_USED'
    }
    if (sub.kind === 'upload') {
      const res = await hiraUploadInfo(sub.r, sub.t)
      return !res.ok && res.code === 'LINK_USED'
    }
  } catch {
    return false
  }
  return false
}
