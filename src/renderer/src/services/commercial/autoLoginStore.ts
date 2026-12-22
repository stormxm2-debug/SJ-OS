/**
 * 자동 로그인 편의 설정 (기기별 localStorage).
 *
 * 보안 원칙: 비밀번호는 브라우저 저장소에 절대 저장하지 않는다.
 * 여기에는 "휴대폰 번호"만 저장해 다음 로그인 화면에서 번호를 미리 채워 주고,
 * 로그인 유지(자동 로그인)는 Supabase Auth 세션(persistSession)이 담당한다.
 * 개인 기기에서만 쓰고 공용 PC에서는 사용하지 않는다. 로그아웃하면 저장분을 지운다.
 *
 * 구버전(v1, `sj-os:auto-login:v1`)은 휴대폰 번호와 비밀번호를 base64로 저장했다.
 * 남아 있는 레거시 키(비밀번호 포함)는 모듈 로드·조회·저장·삭제 시 즉시 지운다.
 */

const PHONE_KEY = 'sj-os:auto-login-phone:v1'
const LEGACY_KEY = 'sj-os:auto-login:v1'

export interface AutoLoginPrefs {
  phone: string
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

/** 구버전 자동 로그인 키(비밀번호 저장)를 즉시 삭제한다. */
export function purgeLegacyAutoLogin(): void {
  try {
    storage()?.removeItem(LEGACY_KEY)
  } catch {
    /* ignore */
  }
}

export function getAutoLogin(): AutoLoginPrefs | null {
  purgeLegacyAutoLogin()
  try {
    const raw = storage()?.getItem(PHONE_KEY)
    if (!raw) return null
    const o = JSON.parse(raw) as Partial<AutoLoginPrefs>
    if (o && typeof o.phone === 'string' && o.phone.trim()) {
      return { phone: o.phone.trim() }
    }
    return null
  } catch {
    return null
  }
}

/** 휴대폰 번호만 저장한다. 비밀번호 등 다른 값은 절대 저장하지 않는다. */
export function setAutoLogin(prefs: AutoLoginPrefs): void {
  purgeLegacyAutoLogin()
  const phone = typeof prefs?.phone === 'string' ? prefs.phone.trim() : ''
  if (!phone) {
    clearAutoLogin()
    return
  }
  try {
    storage()?.setItem(PHONE_KEY, JSON.stringify({ phone }))
  } catch {
    /* storage 불가(사파리 프라이빗 등)여도 앱은 계속 동작 */
  }
}

export function clearAutoLogin(): void {
  purgeLegacyAutoLogin()
  try {
    storage()?.removeItem(PHONE_KEY)
  } catch {
    /* ignore */
  }
}

export function hasAutoLogin(): boolean {
  return getAutoLogin() !== null
}

// 모듈이 로드되는 즉시 남아 있는 레거시(비밀번호 포함) 키를 정리한다.
purgeLegacyAutoLogin()
