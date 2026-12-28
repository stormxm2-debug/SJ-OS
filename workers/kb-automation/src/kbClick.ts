import type { Locator } from 'playwright'

/** 보험사 화면이 로딩 중일 때 화면 전체를 덮는 막(KB). 안내 상자·팝업의 막(…_modalPopupDim)은 로딩이 아니다. */
export const LOADING_OVERLAY_SELECTORS = ['[id$="_processMsg_loadingBoxDim"]', '[id$="_processMsg_userLoadingBoxDim"]']

/** 로딩이 끝나기를 기다리는 최대 시간 */
export const LOADING_WAIT_MS = 90_000

const CLICK_TRY_MS = 15_000

/** 로딩 막이 끝까지 사라지지 않아 누르지 못했다 — 누르기 전이므로 처음부터 다시 해도 된다. */
export class ScreenLoadingTimeoutError extends Error {
  constructor(waitedMs: number) {
    super(`보험사 화면 로딩이 ${Math.round(waitedMs / 1000)}초 안에 끝나지 않았습니다. 화면이 정상으로 돌아온 뒤 PC 워커를 다시 켜면 처음부터 다시 시도합니다.`)
    this.name = 'ScreenLoadingTimeoutError'
  }
}

function plainText(message: string): string {
  // eslint-disable-next-line no-control-regex
  return String(message ?? '').replace(/\u001b\[[0-9;]*m/g, '')
}

/** 클릭을 마지막으로 가로막은 요소를 적은 줄. 없으면 null. */
function lastBlocker(text: string): { line: string; index: number } | null {
  const index = text.lastIndexOf('intercepts pointer events')
  if (index < 0) return null
  return { line: text.slice(text.lastIndexOf('\n', index) + 1, index), index }
}

/**
 * 로딩 막에 가려 '누르지 못한' 실패인지. 한 번이라도 눌렸을 수 있으면 false —
 * [출력]·[저장] 같은 버튼을 두 번 누르지 않기 위해서다.
 */
export function isBlockedByLoading(message: string): boolean {
  const text = plainText(message)
  const blocker = lastBlocker(text)
  if (!blocker) return false
  if (/\bclick action done\b/.test(text) || text.lastIndexOf('performing click action') > blocker.index) return false
  return /processMsg/.test(blocker.line) && /loading/i.test(blocker.line)
}

/** 누르되, 로딩 막이 가리고 있으면 걷힐 때까지(최대 maxWaitMs) 기다렸다가 누른다. 다른 이유의 실패는 그대로 던진다. */
export async function clickWhenLoaded(
  target: Pick<Locator, 'click'>,
  { maxWaitMs = LOADING_WAIT_MS, onWaiting }: { maxWaitMs?: number; onWaiting?: () => void } = {}
): Promise<void> {
  const deadline = Date.now() + maxWaitMs
  let told = false
  for (;;) {
    try {
      await target.click({ timeout: Math.max(1000, Math.min(CLICK_TRY_MS, deadline - Date.now())) })
      return
    } catch (e) {
      if (!isBlockedByLoading(e instanceof Error ? e.message : String(e))) throw e
      if (Date.now() >= deadline) throw new ScreenLoadingTimeoutError(maxWaitMs)
      if (!told) onWaiting?.()
      told = true
    }
  }
}

/** 앱 메모에 남길 짧은 한국어 문구 — 크롬 제어 오류의 긴 영어 기록 대신 원인을 찾을 단서(대상·가린 것)만 남긴다. */
export function briefScreenError(message: string): string {
  const text = plainText(message).trim()
  if (/(page|context|browser) has been closed|Target closed/i.test(text)) return '보험사 화면(크롬 창)이 도중에 닫혔습니다.'
  const timeout = /Timeout (\d+)ms exceeded/.exec(text)
  if (!timeout) return text.split(/\n\s*Call log:/)[0].trim()
  const target = /waiting for locator\((['"`])(.+)\1\)/.exec(text)?.[2]
  const blockerId = /\bid=\\?"([^"\\]+)/.exec(lastBlocker(text)?.line ?? '')?.[1]
  const clues = [target ? `대상: ${target.slice(0, 120)}` : '', blockerId ? `가린 것: ${blockerId.slice(0, 80)}` : ''].filter(Boolean)
  return `보험사 화면이 ${Math.round(Number(timeout[1]) / 1000)}초 안에 반응하지 않았습니다${clues.length ? ` (${clues.join(' · ')})` : ''}.`
}
