import { useNavigation } from '@renderer/navigation/NavigationContext'
import { useSession } from '@renderer/navigation/SessionContext'
import type { ViewName } from '@renderer/navigation/types'
import { hubMembersFor, hubOfView, hubTabActive, type HubMember } from '@renderer/navigation/menuHubs'
import { openFamilyBirthdayGate } from '@renderer/services/commercial/familyBirthdayService'
import { openPasswordGate } from '@renderer/services/commercial/passwordService'

/**
 * 묶음 탭 줄 — 지금 화면이 속한 메뉴 묶음(고객·영업·보험금 …)의 다른 화면으로
 * 바로 넘어가는 탭. 묶음 안에 열 수 있는 화면이 2개 이상일 때만 보인다.
 * PC는 한 줄(넘치면 옆으로 밀기), 폰(compact)은 여러 줄로 감싸 옆으로 밀지 않아도 다 보이게 (2026-12-19).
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
    <div className={compact ? 'mb-3' : '-mx-1 mb-3 overflow-x-auto px-1 pb-0.5'}>
      <div className={['items-center gap-1 rounded-2xl border border-[#e2e8f0] bg-white p-1', compact ? 'flex flex-wrap' : 'flex w-max'].join(' ')}>
        {compact || members.some((m) => m.label === hub.label) ? null : (
          <span className="shrink-0 px-2 text-[11px] font-extrabold text-[#64748b]">{hub.label}</span>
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
                compact ? 'px-2.5 py-1.5 text-[13px]' : 'px-3 py-1.5 text-[13px]',
                active ? 'bg-[#2272eb] text-white' : 'text-[#475569] hover:bg-[#f1f5f9] hover:text-[#0e1e3a]'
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
