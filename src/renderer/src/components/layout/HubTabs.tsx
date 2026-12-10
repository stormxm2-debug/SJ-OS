import { useNavigation } from '@renderer/navigation/NavigationContext'
import { useSession } from '@renderer/navigation/SessionContext'
import type { ViewName } from '@renderer/navigation/types'
import { hubMembersFor, hubOfView, hubTabActive, type HubMember } from '@renderer/navigation/menuHubs'
import { openFamilyBirthdayGate } from '@renderer/services/commercial/familyBirthdayService'
import { openPasswordGate } from '@renderer/services/commercial/passwordService'

/**
 * 묶음 탭 줄 — 지금 화면이 속한 메뉴 묶음(고객·영업·보험금 …)의 다른 화면으로
 * 바로 넘어가는 탭. 묶음 안에 열 수 있는 화면이 2개 이상일 때만 보인다.
 * PC·폰 공통. 가로로 넘치면 옆으로 밀어서 본다.
 */
export default function HubTabs({
  compact = false,
  canOpen
}: {
  compact?: boolean
  /** 이 기기에서 열 수 있는 화면만 탭으로 (폰: 관리자 화면 일부 제외). */
  canOpen?: (name: ViewName) => boolean
}): JSX.Element | null {
  const { route, navigate } = useNavigation()
  const { session } = useSession()
  const hub = hubOfView(route.name)
  if (!hub) return null
  const members = hubMembersFor(hub, session.role).filter((m) => !m.view || !canOpen || canOpen(m.view.name))
  if (members.length < 2) return null

  const open = (m: HubMember): void => {
    if (m.action === 'birthday-gate') openFamilyBirthdayGate()
    else if (m.action === 'password-gate') openPasswordGate()
    else if (m.href) window.open(m.href, '_blank', 'noopener')
    else if (m.view) navigate(m.view)
  }

  return (
    <div className={['-mx-1 mb-3 overflow-x-auto px-1', compact ? '' : 'pb-0.5'].join(' ')}>
      <div className="flex w-max items-center gap-1 rounded-2xl border border-[#d6deea] bg-white/90 p-1 shadow-sm">
        {members.some((m) => m.label === hub.label) ? null : (
          <span className="shrink-0 px-2 text-[11px] font-extrabold text-[#8a6a1e]">{hub.label}</span>
        )}
        {members.map((m) => {
          const active = hubTabActive(hub, m, route.name)
          return (
            <button
              key={m.key}
              type="button"
              onClick={() => open(m)}
              aria-current={active ? 'page' : undefined}
              className={[
                'shrink-0 whitespace-nowrap rounded-xl font-semibold transition',
                compact ? 'px-2.5 py-1.5 text-[12px]' : 'px-3 py-1.5 text-[13px]',
                active ? 'bg-[#0e1e3a] text-white shadow-sm' : 'text-[#475569] hover:bg-[#eef2f8] hover:text-[#0e1e3a]'
              ].join(' ')}
            >
              {m.group ?? m.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
