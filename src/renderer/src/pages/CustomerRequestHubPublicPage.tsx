import { useEffect, useMemo, useRef, useState } from 'react'
import CustomerRequestHubView from '@renderer/components/customer-hub/CustomerRequestHubView'
import { probeHubItemDone } from '@renderer/services/customer-hub/customerHubProbe'
import {
  markHubItemLocal,
  mergeHubProgress,
  parseCustomerHubParams,
  readHubProgress,
  type HubItemKey,
  type HubItemState
} from '@renderer/services/customer-hub/customerRequestHub'

/**
 * 고객용 '내 요청 한 장' 공개 페이지 (?hub=1&d=<요청서>) — 로그인·세션 없이 렌더.
 *
 * - 요청서는 주소에만 있다(서버 저장 없음). 고객이 누른 항목은 이 기기의 localStorage 에
 *   '접수됨'으로 남고, 심평원 항목은 기존 공개 링크의 완료 여부(LINK_USED)를 확인해 '완료'로 올린다.
 * - 공개 확인 함수(hyphenInfo·hiraUploadInfo)는 `{ ignoreDemo: true }` 로 서버를 찾는다
 *   (HiraUploadPage·HiraAuthPage 와 같은 경로 — 카톡 인앱·데모 기기에서도 링크가 열린다).
 */
export default function CustomerRequestHubPublicPage(): JSX.Element {
  const [parsed] = useState(() => parseCustomerHubParams(window.location.search))
  const payload = parsed.payload
  const [local, setLocal] = useState<Record<string, HubItemState>>(() => (payload ? readHubProgress(payload.id) : {}))

  const items = useMemo(() => (payload ? mergeHubProgress(payload.items, local) : []), [payload, local])

  // 심평원 항목이 실제로 끝났는지 확인 — 끝났으면 완료로 올려 저장한다.
  const probedRef = useRef(false)
  useEffect(() => {
    if (!payload || probedRef.current) return
    probedRef.current = true
    for (const it of payload.items) {
      if (it.key !== 'hira' || !it.url) continue
      void probeHubItemDone(it).then((done) => {
        if (!done) return
        setLocal(markHubItemLocal(payload.id, 'hira', 'done'))
      })
    }
  }, [payload])

  const onOpenItem = (key: HubItemKey): void => {
    if (!payload) return
    const cur = items.find((i) => i.key === key)?.state ?? 'todo'
    if (cur === 'done') return
    setLocal(markHubItemLocal(payload.id, key, 'received'))
  }

  return <CustomerRequestHubView payload={payload} items={items} error={parsed.error} onOpenItem={onOpenItem} />
}
