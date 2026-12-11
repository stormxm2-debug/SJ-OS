/**
 * PWA 새 버전 안내 — no service worker needed.
 *
 * The web build emits `version.json` containing a unique build id (see
 * vite.config.web.ts). Phones that keep the PWA open for days never re-request
 * index.html, so they keep running the old bundle after a deploy. This module
 * remembers the build id it started with and re-checks the server copy whenever
 * the app comes back to the foreground (on focus / tab show / network regained,
 * and on a short interval while open). When the server id differs, a small
 * "새 버전이 있어요 [업데이트]" button appears — the page reloads ONLY when the user
 * taps it (2026-12-11 대표 지시: 배포가 잦아 폰이 너무 자주 새로고침되던 문제).
 *
 * - Electron/dev: version.json does not exist → first fetch fails → checks stop.
 * - `cache: 'no-store'` + `/version.json` no-store header (see public/_headers)
 *   bypass both browser and CDN caches so we always see the live deploy fast.
 * - 자동 새로고침 없음 — 입력·통화 중인 화면이 갑자기 바뀌지 않는다.
 */

// 열려 있는 앱은 2분마다 확인(앞으로 올 때는 즉시). version.json 요청은 아주 가벼워 부담 없음.
const CHECK_INTERVAL_MS = 2 * 60 * 1000

let startedWith: string | null = null
let disabled = false
let reloading = false

async function fetchBuildId(): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store' })
    if (!res.ok) return null
    const body = (await res.json()) as { buildId?: unknown }
    return typeof body.buildId === 'string' ? body.buildId : null
  } catch {
    return null
  }
}

/** 새 버전 안내 버튼 — 누를 때만 새로고침. 폰은 아래 탭바 위, PC는 오른쪽 아래. */
function showUpdateButton(): void {
  try {
    if (document.getElementById('sj-update-pill')) return
    const wrap = document.createElement('div')
    wrap.id = 'sj-update-pill'
    wrap.setAttribute('role', 'status')
    const mobile = window.matchMedia?.('(max-width: 767px)').matches
    wrap.style.cssText = [
      'position:fixed',
      mobile ? 'left:12px;right:12px;bottom:calc(76px + env(safe-area-inset-bottom))' : 'right:20px;bottom:20px',
      'z-index:2147483647',
      'display:flex',
      'align-items:center',
      'gap:8px',
      'background:#0e1e3a',
      'color:#fff',
      'border:2px solid #c6982f',
      'border-radius:14px',
      'padding:8px 8px 8px 14px',
      'font-family:-apple-system,BlinkMacSystemFont,"Malgun Gothic",sans-serif',
      'font-size:13px',
      'font-weight:700',
      'box-shadow:0 6px 20px rgba(0,0,0,0.25)'
    ].join(';')
    const text = document.createElement('span')
    text.textContent = '새 버전이 있어요'
    text.style.cssText = 'flex:1'
    const go = document.createElement('button')
    go.type = 'button'
    go.textContent = '업데이트'
    go.style.cssText = 'background:#c6982f;color:#201603;border:0;border-radius:10px;padding:8px 14px;font-size:13px;font-weight:800;cursor:pointer'
    go.onclick = () => {
      reloading = true
      go.textContent = '업데이트 중…'
      window.location.reload()
    }
    const later = document.createElement('button')
    later.type = 'button'
    later.textContent = '나중에'
    later.style.cssText = 'background:transparent;color:#ffffffcc;border:0;padding:8px 6px;font-size:12px;font-weight:700;cursor:pointer'
    later.onclick = () => {
      wrap.remove()
      dismissedFor = latestSeen
    }
    wrap.append(text, go, later)
    document.body.appendChild(wrap)
  } catch {
    /* 안내를 못 그려도 앱은 그대로 쓴다 */
  }
}

let latestSeen: string | null = null
/** [나중에]를 누른 버전 — 그보다 더 새 버전이 나오면 다시 알려 준다. */
let dismissedFor: string | null = null

async function check(): Promise<void> {
  if (disabled || reloading) return
  const id = await fetchBuildId()
  if (!id) {
    // Not a hosted web build (dev server / Electron) — stop checking entirely.
    if (startedWith === null) disabled = true
    return
  }
  if (startedWith === null) {
    startedWith = id
    return
  }
  if (id === startedWith) return
  latestSeen = id
  if (id === dismissedFor) return
  showUpdateButton()
}

/** Start update checks: at boot, on foreground/focus/network, and on a short interval. */
export function startAppUpdateWatcher(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  void check()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check()
  })
  // 데스크톱 탭 전환·창 포커스, 폰 앱 복귀(bfcache), 네트워크 재연결에서도 즉시 확인.
  window.addEventListener('focus', () => void check())
  window.addEventListener('pageshow', () => void check())
  window.addEventListener('online', () => void check())
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void check()
  }, CHECK_INTERVAL_MS)
}
