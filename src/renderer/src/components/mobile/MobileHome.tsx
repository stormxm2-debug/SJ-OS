import CommandCenterPage from '@renderer/pages/CommandCenterPage'
import { useEffect, useState } from 'react'
import { Star } from 'lucide-react'
import { menuItemAllowed, menuItemView, hiddenInStaffMode } from '@renderer/navigation/menuHubs'
import { useSession } from '@renderer/navigation/SessionContext'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import { canAccessRoute, isAdminRole } from '@renderer/navigation/roleAccess'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { jarvisService } from '@renderer/services/jarvis/JarvisService'
import RecentAnnouncementsWidget from '@renderer/components/home/RecentAnnouncementsWidget'
import TodayFocus from '@renderer/components/home/TodayFocus'
import SalesListHomeCard from '@renderer/components/home/SalesListHomeCard'
import MonocleanHomeGrid from '@renderer/components/home/MonocleanHomeGrid'
import { useHomeCounts } from '@renderer/components/home/useHomeCounts'
import { useHomeTileOpener } from '@renderer/components/home/useHomeTileOpener'
import { findMenuItem, listFavorites, subscribeFavorites } from './mobileMenu'
import { REMOVED_MENU_KEYS } from '@renderer/navigation/menuVisibility'
import { openFamilyBirthdayGate } from '@renderer/services/commercial/familyBirthdayService'
import { openPasswordGate } from '@renderer/services/commercial/passwordService'

/**
 * 모바일 홈 — 2027-01-02 A안: 맨 위 모노클린 4열 꽉 찬 정사각형 타일 그리드(+실시간 숫자 배지)
 * + 기존 '오늘 한눈에'·영업 리스트·즐겨찾기·최근 공지 그대로.
 */
export default function MobileHome(): JSX.Element {
  const { session } = useSession()
  const { navigate } = useNavigation()
  const { mode } = useAppMode()
  // 대표·관리자가 '직원 모드'면 홈 즐겨찾기도 전체 메뉴와 똑같이 관리자 항목을 숨긴다.
  const staffView = isAdminRole(session.role) && mode === 'staff'
  // 홈 타일 실시간 배지·요약 바 건수 (기존 서비스만 사용)
  const { counts } = useHomeCounts()
  const openTile = useHomeTileOpener()

  // 즐겨찾기 — 전체 메뉴에서 ⭐를 누르면 즉시 반영된다. 관리자 전용 항목은
  // 관리자가 아닌 계정에서 걸러낸다 (기기 공유 등으로 저장돼 있어도 숨김).
  const [favKeys, setFavKeys] = useState<string[]>(() => listFavorites())
  useEffect(() => subscribeFavorites(() => setFavKeys(listFavorites())), [])
  // 전체 메뉴(MobileMenuPage)와 반드시 같은 기준으로 걸러야 한다. adminOnly+isAdminRole로
  // 거르면 총무비서가 별표한 관리자 화면이 홈에서만 사라져 "별은 켜졌는데 안 나온다"가 된다.
  // 메뉴에서 뺀 항목(급여 계산기 등)은 예전에 ⭐해 둔 것이어도 홈에 안 보이게 한다.
  const favItems = favKeys
    .filter((k) => !REMOVED_MENU_KEYS.includes(k))
    .map((k) => findMenuItem(k))
    .filter((i): i is NonNullable<typeof i> => Boolean(i && menuItemAllowed(session.role, i) && !(staffView && hiddenInStaffMode(i.key))))

  return (
    <div className="space-y-3 rounded-[18px] bg-[#f2f4f6] p-1.5">
      {/* A안 홈 타일 그리드 — 상단 요약 바 + 자주 쓰는 메뉴/홈·일정/고객/영업/관리·경영(대표 전용) */}
      <MonocleanHomeGrid
        variant="mobile"
        role={session.role}
        mode={mode}
        counts={counts}
        onOpenTile={openTile}
        onOpenView={(view) => navigate(view)}
      />

      {/* 오늘 한눈에 — 일정·할 일·이번 달 매출을 한 곳에 (예전 '내 하루'·생일 카드를 여기로 합침, PC 홈과 같은 구성) */}
      <TodayFocus />

      {/* 영업·리쿠르팅 리스트 바로가기 + 이번 달 요약 */}
      <SalesListHomeCard />

      {/* 즐겨찾기 — 전체 메뉴에서 ⭐한 항목이 여기 나타난다 */}
      {favItems.length > 0 ? (
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-4 text-[#0e1e3a]">
          <div className="mb-2.5 flex items-center gap-1.5 px-1 text-[13px] font-bold text-[#475569]">
            <Star className="h-4 w-4 fill-[#e6c877] text-[#c6982f]" /> 즐겨찾기
          </div>
          <div className="grid grid-cols-4 gap-2">
            {favItems.map((item) => {
              const Icon = item.icon
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    if (item.action === 'jarvis') jarvisService.open()
                    else if (item.action === 'birthday-gate') openFamilyBirthdayGate()
                    else if (item.action === 'password-gate') openPasswordGate()
                    else if (item.href) window.open(item.href, '_blank', 'noopener')
                    else {
                      const target = menuItemView(session.role, item)
                      if (target) navigate(target)
                    }
                  }}
                  className="flex min-w-0 flex-col items-center gap-1.5 rounded-xl bg-[#f5f8fd] px-1 py-3 text-[#334155] transition active:bg-[#e8f3ff]"
                >
                  <Icon className="h-5 w-5 shrink-0 text-[#2272eb]" />
                  <span className="line-clamp-3 w-full break-keep text-center text-[13px] font-medium leading-[1.35]">{item.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="break-keep rounded-[22px] border border-dashed border-[#cbd5e1] bg-white px-4 py-3 text-center text-[13px] text-[#475569]">
          더보기(전체 메뉴)에서 <Star className="inline h-3 w-3 fill-[#e6c877] text-[#c6982f]" />를 누르면 즐겨찾기가 여기에 생겨요
        </div>
      )}

      {/* Recent announcements */}
      <RecentAnnouncementsWidget />
    </div>
  )
}
