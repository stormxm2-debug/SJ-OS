/**
 * FC 바로 읽기 시트 — FC가 입력한 추천 설계·월 보험료 예시의 간단 저장(기기별).
 *
 * ★ 저장하는 값은 'FC가 적은 설계 이름·월 보험료 숫자'뿐이다(고객 진료·병명·병원명 등 민감 정보 없음).
 * ★ 키는 병원·날짜를 그대로 쓰지 않고 짧은 해시로만 둔다.
 * ★ 브라우저 저장소를 못 쓰는 환경(SSR·사생활 보호 모드 등)에서는 조용히 빈 값으로 돌려준다.
 */

const STORE_KEY = 'sj-os:fc-script:v1'

export interface FcScriptPrefs {
  plan: string
  premium: number
}

type PrefsMap = Record<string, Partial<FcScriptPrefs>>

/** 문자열 → 짧은 해시(저장 키용, 복원 불가). */
export function fcScriptKey(parts: readonly string[]): string {
  const src = parts.join('|')
  let h = 5381
  for (let i = 0; i < src.length; i += 1) h = ((h * 33) ^ src.charCodeAt(i)) >>> 0
  return h.toString(36)
}

function readMap(): PrefsMap {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {}
    const raw = window.localStorage.getItem(STORE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as PrefsMap) : {}
  } catch {
    return {}
  }
}

function writeMap(map: PrefsMap): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.setItem(STORE_KEY, JSON.stringify(map))
  } catch {
    /* 저장 실패는 화면에 영향 없음 */
  }
}

export function loadFcScriptPrefs(key: string): Partial<FcScriptPrefs> {
  if (!key) return {}
  const hit = readMap()[key]
  if (!hit || typeof hit !== 'object') return {}
  const out: Partial<FcScriptPrefs> = {}
  if (typeof hit.plan === 'string' && hit.plan.trim()) out.plan = hit.plan.trim().slice(0, 80)
  if (typeof hit.premium === 'number' && Number.isFinite(hit.premium) && hit.premium >= 0) out.premium = Math.round(hit.premium)
  return out
}

export function saveFcScriptPrefs(key: string, prefs: FcScriptPrefs): boolean {
  if (!key) return false
  try {
    const map = readMap()
    map[key] = { plan: prefs.plan.trim().slice(0, 80), premium: Math.max(0, Math.round(prefs.premium || 0)) }
    writeMap(map)
    return true
  } catch {
    return false
  }
}
