import { useCallback } from 'react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { jarvisService } from '@renderer/services/jarvis/JarvisService'
import { openFamilyBirthdayGate } from '@renderer/services/commercial/familyBirthdayService'
import { openPasswordGate } from '@renderer/services/commercial/passwordService'
import type { ResolvedHomeTile } from './homeGrid'

/**
 * 홈 타일 클릭 — 기존 menuHubs / mobileMenu 와 같은 규칙 그대로.
 *   · view  → navigate(view)
 *   · href  → 새 탭
 *   · action: 'birthday-gate' | 'password-gate' → 기존 게이트 열기
 *   · action: 'jarvis' → 자비스 패널 열기
 */
export function useHomeTileOpener(): (tile: ResolvedHomeTile) => void {
  const { navigate } = useNavigation()
  return useCallback(
    (tile: ResolvedHomeTile): void => {
      if (tile.action === 'jarvis') {
        jarvisService.open()
        return
      }
      if (tile.action === 'birthday-gate') {
        openFamilyBirthdayGate()
        return
      }
      if (tile.action === 'password-gate') {
        openPasswordGate()
        return
      }
      if (tile.href) {
        window.open(tile.href, '_blank', 'noopener')
        return
      }
      if (tile.view) navigate(tile.view)
    },
    [navigate]
  )
}
