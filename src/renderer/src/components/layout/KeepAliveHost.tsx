import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { RouteOverride, useNavigation } from '@renderer/navigation/NavigationContext'
import { isKeepAliveRoute, touchKept } from '@renderer/navigation/keepAlive'
import type { View } from '@renderer/navigation/types'

/**
 * 화면 유지 호스트.
 * - 작업 화면(KEEP_ALIVE_ROUTES)은 다른 메뉴로 가도 닫지 않고 숨겨 둔다 → 돌아오면 입력·업로드·결과가 그대로.
 * - 그 외 화면은 기존대로 이동 시 닫고, wakeKey(복귀 새로고침)로 다시 그린다.
 * - 화면별 스크롤 위치도 기억했다가 되돌린다.
 */
export default function KeepAliveHost({ wakeKey, render }: { wakeKey: number; render: (route: View) => ReactNode }): JSX.Element {
  const { route } = useNavigation()
  const key = JSON.stringify(route)
  const keep = isKeepAliveRoute(route.name)
  const [kept, setKept] = useState<{ key: string; route: View }[]>(() => (keep ? [{ key, route }] : []))
  const hostRef = useRef<HTMLDivElement>(null)
  const scrollPos = useRef<Record<string, number>>({})
  const prevKey = useRef(key)
  // 스크롤 위치는 이동 '전' 값을 써야 하므로 스크롤할 때마다 기록해 둔다.
  const lastScroll = useRef(0)

  useEffect(() => {
    if (keep) setKept((prev) => (prev[0]?.key === key ? prev : touchKept(prev, { key, route })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, keep])

  // 화면을 옮길 때: 떠나는 화면의 스크롤 위치를 기억하고, 돌아온 화면은 그 위치로 되돌린다.
  useLayoutEffect(() => {
    const scroller = hostRef.current?.closest('main')
    if (!scroller || prevKey.current === key) return
    scrollPos.current[prevKey.current] = lastScroll.current
    prevKey.current = key
    scroller.scrollTop = keep ? (scrollPos.current[key] ?? 0) : 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    const scroller = hostRef.current?.closest('main')
    if (!scroller) return
    const onScroll = (): void => {
      lastScroll.current = scroller.scrollTop
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [])

  // 방금 연 작업 화면은 effect 가 돌기 전 첫 렌더에도 보여야 한다.
  const slots = keep && !kept.some((k) => k.key === key) ? [{ key, route }, ...kept] : kept

  return (
    <div ref={hostRef}>
      {slots.map((k) => (
        <div key={k.key} hidden={k.key !== key}>
          <RouteOverride route={k.route}>{render(k.route)}</RouteOverride>
        </div>
      ))}
      {keep ? null : <div key={`${key}:${wakeKey}`}>{render(route)}</div>}
    </div>
  )
}
