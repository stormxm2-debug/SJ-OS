/**
 * 부팅 워치독 — 배포 직후 CDN 엣지 미전파/브라우저 캐시 꼬임 등으로
 *  (1) 번들 하위 청크 로드가 소리 없이 멈춰 #root 가 빈 채 백화면이 되거나
 *  (2) 해시가 바뀐 CSS(/assets/index-*.css)가 404 나서 화면은 뜨는데 스타일만
 *      전부 빠진 "맨 HTML" 상태가 되는 경우
 * 를 감지해 1회 자동 새로고침으로 자가 복구한다. 두 번째도 실패하면 안내 문구+
 * 다시 시도 버튼을 띄운다. (2026-07-21 백화면 사건 — 재로드에선 정상 렌더 확인)
 *
 * CSP(script-src 'self') 때문에 인라인이 아닌 별도 파일이며, 번들과 독립적으로
 * 로드된다. 데스크톱(Electron)은 로컬 파일이라 항상 즉시 렌더 → 사실상 무동작.
 */
;(function () {
  'use strict'
  var KEY = 'sj-boot-retry'
  var TIMEOUT_MS = 8000

  function rootEmpty() {
    var root = document.getElementById('root')
    return !root || root.children.length === 0
  }

  // 전역 CSS(index.css)가 실제로 적용됐는지 — index.css 의 :root{--sj-css-loaded:1}
  // 마커로 확인한다. 해시 바뀐 CSS가 404(캐시/엣지 지연)면 값이 비어 true 를 반환.
  // (404 응답에도 빈 CSSStyleSheet 가 생겨 link.sheet 로는 구분이 안 되므로 마커를 쓴다.)
  // 스타일시트 <link> 자체가 아예 없으면(예: 데스크톱 인라인) 판정하지 않는다.
  function cssFailed() {
    try {
      if (!document.querySelector('link[rel="stylesheet"]')) return false
      var v = getComputedStyle(document.documentElement).getPropertyValue('--sj-css-loaded')
      return (v || '').trim() !== '1'
    } catch (e) {
      return false
    }
  }

  function reloadOnce() {
    var tried = null
    try {
      tried = sessionStorage.getItem(KEY)
    } catch (e) {
      /* ignore */
    }
    if (!tried) {
      try {
        sessionStorage.setItem(KEY, '1')
      } catch (e) {
        /* ignore */
      }
      location.reload()
    } else {
      showRetryUi()
    }
  }

  function showRetryUi() {
    var root = document.getElementById('root')
    if (!root) return
    root.innerHTML =
      '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e1e3a;font-family:sans-serif;padding:24px;text-align:center">' +
      '<div><div style="color:#e6c877;font-size:20px;font-weight:800;letter-spacing:.08em">SJ INVEST</div>' +
      '<p style="color:rgba(255,255,255,.75);font-size:13px;line-height:1.6;margin:14px 0 18px">연결이 원활하지 않습니다.<br>잠시 후 다시 시도해 주세요.</p>' +
      '<button id="sj-boot-retry-btn" style="background:#e6c877;color:#0e1e3a;border:0;border-radius:10px;padding:10px 22px;font-size:14px;font-weight:800;cursor:pointer">다시 시도</button>' +
      '</div></div>'
    var btn = document.getElementById('sj-boot-retry-btn')
    if (btn)
      btn.addEventListener('click', function () {
        try {
          sessionStorage.removeItem(KEY)
        } catch (e) {
          /* ignore */
        }
        location.reload()
      })
  }

  function arm() {
    // CSS 즉시 점검 — 번들 렌더는 됐는데 스타일만 404(캐시/엣지 지연)면 바로 1회 새로고침.
    if (cssFailed()) {
      reloadOnce()
      return
    }
    setTimeout(function () {
      if (!rootEmpty() && !cssFailed()) {
        try {
          sessionStorage.removeItem(KEY)
        } catch (e) {
          /* ignore */
        }
        return
      }
      reloadOnce()
    }, TIMEOUT_MS)
  }

  if (document.readyState === 'complete') arm()
  else window.addEventListener('load', arm)
})()
