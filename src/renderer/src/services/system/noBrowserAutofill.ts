/**
 * 브라우저(크롬 등)가 예전에 입력한 이름·전화번호를 고객 검색칸 아래에 띄우는 것을 막는다.
 * 앱의 모든 입력칸 중 autocomplete를 따로 정하지 않은 칸에 autocomplete="off"를 붙인다.
 * 로그인·비밀번호·인증번호 칸은 각자 autocomplete를 지정해 두었으므로 그대로 둔다.
 */
const SKIP_TYPES = new Set(['hidden', 'password', 'checkbox', 'radio', 'file', 'range', 'color', 'submit', 'button'])

export function applyNoAutofill(el: Element): void {
  if (el instanceof HTMLInputElement) {
    if (SKIP_TYPES.has(el.type) || el.hasAttribute('autocomplete')) return
    el.setAttribute('autocomplete', 'off')
  } else if (el instanceof HTMLTextAreaElement) {
    if (!el.hasAttribute('autocomplete')) el.setAttribute('autocomplete', 'off')
  }
}

function scan(root: ParentNode): void {
  root.querySelectorAll('input:not([autocomplete]), textarea:not([autocomplete])').forEach(applyNoAutofill)
}

export function startNoBrowserAutofill(): void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  const run = (): void => {
    scan(document)
    new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach((n) => {
          if (n.nodeType !== 1) return
          applyNoAutofill(n as Element)
          scan(n as Element)
        })
      }
    }).observe(document.body, { childList: true, subtree: true })
  }
  if (document.body) run()
  else document.addEventListener('DOMContentLoaded', run, { once: true })
}
