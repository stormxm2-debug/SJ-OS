import { useNavigation } from '@renderer/navigation/NavigationContext'
import { useSession } from '@renderer/navigation/SessionContext'
import type { ViewName } from '@renderer/navigation/types'
import { hubOfView, hubTabActive, subTabsFor } from '@renderer/navigation/menuHubs'

/**
 * 하위 탭 줄 — 겹치던 화면을 한 메뉴로 묶은 곳(보장분석·인수 기준 검색·보험금 찾기·소개·연락처 등)에서
 * 묶인 화면끼리 오가는 작은 탭. 묶음 탭 줄(HubTabs) 바로 아래에 뜬다 (2026-12-10).
 */
export default function SubTabs({ canOpen }: { canOpen?: (name: ViewName) => boolean }): JSX.Element | null {
  const { route, navigate } = useNavigation()
  const { session } = useSession()
  const tabs = subTabsFor(route.name, session.role).filter((m) => !m.view || !canOpen || canOpen(m.view.name))
  const hub = hubOfView(route.name)
  if (tabs.length < 2) return null
  return (
    <div className="-mx-1 -mt-1.5 mb-3 overflow-x-auto px-1">
      <div className="flex w-max items-center gap-1 border-b border-[#e2e8f0]">
        {tabs.map((m) => {
          const active = hub ? hubTabActive(hub, m, route.name) : m.view?.name === route.name
          return (
            <button
              key={m.key}
              type="button"
              onClick={() => m.view && navigate(m.view)}
              aria-current={active ? 'page' : undefined}
              className={[
                '-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-1.5 text-[13px] font-bold transition',
                active ? 'border-[#c6982f] text-[#0e1e3a]' : 'border-transparent text-[#64748b] hover:text-[#0e1e3a]'
              ].join(' ')}
            >
              {m.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
