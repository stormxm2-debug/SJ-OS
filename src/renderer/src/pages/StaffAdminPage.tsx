import { KeyRound, Network } from 'lucide-react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import StaffManagePage from './StaffManagePage'
import StaffTeamManagementPage from './StaffTeamManagementPage'

/**
 * 계정·팀 관리 (대표·관리자) — 예전 '직원관리(간편)'과 '직원/팀 관리'를 한 화면에서 전환 (메뉴 정리 3단계).
 *  - 아이디·활동: 새 아이디 등록(초대코드), 활동/비활동 전환  → 기존 StaffManagePage
 *  - 팀·역할:     팀 만들기, 팀장 지정, 역할·팀 배정          → 기존 StaffTeamManagementPage
 * 두 화면은 그대로 재사용하고, 위 전환 버튼만 붙인다. 라우트(staff-manage / staff-team)도 그대로.
 */
export default function StaffAdminPage(): JSX.Element {
  const { route, navigate } = useNavigation()
  const team = route.name === 'staff-team'

  const btn = (active: boolean): string =>
    [
      'inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-bold transition sm:flex-none',
      active ? 'bg-[#0e1e3a] text-white shadow-sm' : 'text-[#475569] hover:bg-[#eef2f8] hover:text-[#0e1e3a]'
    ].join(' ')

  return (
    <div className="space-y-4">
      <div className="flex gap-1 rounded-2xl border border-[#d6deea] bg-white p-1 shadow-sm sm:inline-flex">
        <button type="button" onClick={() => navigate({ name: 'staff-manage' })} className={btn(!team)} aria-pressed={!team}>
          <KeyRound className="h-4 w-4" /> 아이디·활동
        </button>
        <button type="button" onClick={() => navigate({ name: 'staff-team' })} className={btn(team)} aria-pressed={team}>
          <Network className="h-4 w-4" /> 팀·역할
        </button>
      </div>
      {team ? <StaffTeamManagementPage /> : <StaffManagePage />}
    </div>
  )
}
