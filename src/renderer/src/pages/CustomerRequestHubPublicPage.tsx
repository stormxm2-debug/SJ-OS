import { useEffect, useMemo, useRef, useState } from 'react'
import CustomerRequestHubView from '@renderer/components/customer-hub/CustomerRequestHubView'
import { probeHubItemDone } from '@renderer/services/customer-hub/customerHubProbe'
import {
  hubPublicLocalId,
  markHubItemLocal,
  mergeHubProgress,
  parseCustomerHubParams,
  parseHubServerToken,
  readHubProgress,
  type HubItemKey,
  type HubItemState,
  type HubPayload
} from '@renderer/services/customer-hub/customerRequestHub'
import { ackHubItemServer, loadHubServerPublic } from '@renderer/services/customer-hub/customerRequestHubSync'

/**
 * 고객용 '내 요청 한 장' 공개 페이지 (?hub=1&d=<요청서> 또는 ?hub=1&token=<토큰>) — 로그인·세션 없이 렌더.
 *
 * - token 링크(서버 동기화): anon 공개 RPC(get_customer_request_hub)로 최소 반환(가린 이름·항목)만 읽는다.
 *   만료·폐기·잘못된 토큰이면 사유별 안내를 보여 준다. 표/RPC 가 아직 없어도(미적용) 오류 배너가 아니라
 *   "지금은 링크를 확인할 수 없어요" 안내 카드만 보여 준다.
 * - d= 링크(기기 저장 임시): 예전처럼 주소에 담긴 요청서를 그대로 읽는다(서버 호출 없음).
 * - 고객이 누른 항목은 이 기기의 localStorage 에 '접수됨'으로 남고, token 링크면 서버에도 접수(todo→received)를
 *   남긴다. 이미 완료된 항목은 다시 제출하지 않고 남은 항목만 이어서 진행한다.
 * - 심평원 항목은 기존 공개 링크의 완료 여부(LINK_USED)를 확인해 '완료'로 올린다.
 */
export default function CustomerRequestHubPublicPage(): JSX.Element {
  const [tokenInfo] = useState(() => parseHubServerToken(window.location.search))
  const [inline] = useState(() => parseCustomerHubParams(window.location.search))
  const token = tokenInfo.token
  const [serverState, setServerState] = useState<{ payload: HubPayload | null; error: string | null } | null>(token ? null : { payload: null, error: null })
  const [local, setLocal] = useState<Record<string, HubItemState>>(() => {
    if (token) return readHubProgress(hubPublicLocalId(token))
    return inline.payload ? readHubProgress(inline.payload.id) : {}
  })

  const payload = token ? serverState?.payload ?? null : inline.payload
  const error = token ? serverState?.error ?? tokenInfo.error ?? inline.error : tokenInfo.error ?? inline.error

  // token 링크 — 공개 RPC 로 최소 반환만 읽는다(로그인 없음).
  useEffect(() => {
    if (!token) return
    let cancelled = false
    void loadHubServerPublic(token).then((res) => {
      if (cancelled) return
      setServerState(res)
      if (res.payload) setLocal(readHubProgress(res.payload.id))
    })
    return () => {
      cancelled = true
    }
  }, [token])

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
    if (token) {
      // 서버에도 접수(todo→received)를 남긴다 — 실패해도 기기 표시는 유지.
      void ackHubItemServer(token, key).then((res) => {
        if (!res.ok || res.state !== 'done') return
        setServerState((prev) =>
          prev?.payload
            ? {
                ...prev,
                payload: {
                  ...prev.payload,
                  items: prev.payload.items.map((it) => (it.key === key ? { ...it, state: 'done' } : it))
                }
              }
            : prev
        )
      })
    }
  }

  // token 링크 첫 로딩 — 빈 오류 화면이 깜빡이지 않게.
  if (token && serverState === null) {
    return (
      <div className="min-h-screen bg-[#f5f8fd] px-4 py-8 text-[#0e1e3a]" style={{ colorScheme: 'light' }} data-testid="hub-loading">
        <div className="mx-auto max-w-md rounded-[22px] border border-[#e2e8f0] bg-white p-6 text-center">
          <p className="text-[15px] font-extrabold text-[#0e1e3a]">요청서를 불러오는 중…</p>
          <p className="mt-1.5 text-[12.5px] text-[#64748b]">잠시만 기다려 주세요.</p>
        </div>
      </div>
    )
  }

  return <CustomerRequestHubView payload={payload} items={items} error={error} onOpenItem={onOpenItem} />
}
