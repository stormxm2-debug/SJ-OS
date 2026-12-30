import { useSyncExternalStore } from 'react'

/**
 * 지도 버튼 고르기 (기기별 localStorage — 즐겨찾기와 같은 원칙).
 *
 * 체크한 지도만 주소 옆에 보인다. 하나도 체크하지 않으면 네 개를 모두 보여 준다 —
 * 길찾기 버튼이 통째로 사라져 고장으로 보이는 일이 없게 하기 위해서다.
 */
export const MAP_NAVS = [
  { id: 'kakaomap', label: '카카오맵' },
  { id: 'kakaonavi', label: '카카오내비' },
  { id: 'tmap', label: '티맵' },
  { id: 'navermap', label: '네이버지도' }
] as const
export type MapNavId = (typeof MAP_NAVS)[number]['id']

const KEY = 'sj-map-nav-v1'
const listeners = new Set<() => void>()

/** 저장된 글자 → 체크한 지도(정해진 순서). 모르는 값은 버린다. */
export function parseMapNavs(raw: string | null): MapNavId[] {
  try {
    const saved: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(saved) ? MAP_NAVS.filter((m) => saved.includes(m.id)).map((m) => m.id) : []
  } catch {
    return []
  }
}

/** 화면에 보여 줄 지도 — 체크한 것이 없으면 전부. */
export function shownMapNavs(checked: MapNavId[]): MapNavId[] {
  return checked.length ? checked : MAP_NAVS.map((m) => m.id)
}

// 저장이 막힌 환경에서도 이번에 고른 값은 화면에 남게 기억해 둔다
let memory: string | null = null
function read(): string {
  try {
    return window.localStorage.getItem(KEY) ?? memory ?? ''
  } catch {
    return memory ?? ''
  }
}

export function toggleMapNav(id: MapNavId): void {
  const cur = parseMapNavs(read())
  memory = JSON.stringify(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])
  try {
    window.localStorage.setItem(KEY, memory)
  } catch {
    /* 저장 실패여도 앱은 계속 동작 */
  }
  listeners.forEach((fn) => fn())
}

/** 체크한 지도 목록 — 설정에서 바꾸면 열려 있는 화면도 바로 바뀐다. */
export function useCheckedMapNavs(): MapNavId[] {
  const raw = useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      window.addEventListener('storage', fn)
      return () => {
        listeners.delete(fn)
        window.removeEventListener('storage', fn)
      }
    },
    read,
    () => ''
  )
  return parseMapNavs(raw)
}
