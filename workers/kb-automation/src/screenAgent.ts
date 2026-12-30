import type { Page } from 'playwright'

/**
 * 화면 도우미(AI) — 정해진 순서로 풀리지 않는 화면에서만 부른다.
 *
 *  1) 화면의 글자·단추 이름만 모아 개인정보를 가린다(입력칸의 값·화면 사진은 보내지 않는다).
 *  2) 서버(worker-screen-agent)의 AI 가 단추 하나 누르기 · 기다리기 · 사람 부르기 중 하나를 고른다.
 *  3) 누를지는 워커가 다시 검사한다. 발송·결제·로그인·삭제 같은 단추는 AI 가 골라도 누르지 않는다.
 *
 * 최종 [팩스발송]은 이 모듈이 다루지 않는다(enfaxSender 의 정해진 규칙만 누른다).
 */

/** 한 건에서 AI 에게 묻는 최대 횟수 */
export const SCREEN_AGENT_MAX_STEPS = 10
/** 같은 화면에서 같은 행동을 되풀이하는 최대 횟수 */
const SAME_SCREEN_MAX = 2

export interface ScreenItem {
  ref: number
  text: string
  id: string
  href: string
}

export interface ScreenSnapshot {
  path: string
  origin: string
  /** 맨 위에 안내창이 떠 있어 그 안만 모았는지 */
  popup: boolean
  text: string
  items: ScreenItem[]
  /** 입력칸 이름과 채워졌는지만 — 값은 모으지 않는다 */
  fields: { name: string; filled: boolean }[]
}

/** 서버로 보내는 내용 — 모두 가린 뒤의 글자다 */
export interface ScreenAgentRequest {
  goal: string
  situation: string
  path: string
  popup: boolean
  text: string
  buttons: { ref: number; label: string; allowed: boolean }[]
  fields: { name: string; filled: boolean }[]
  alerts: string[]
  history: string[]
}

export interface ScreenDecision {
  action: 'click' | 'wait' | 'person'
  /** action='click' 일 때 누를 단추 번호 */
  ref: number
  reason: string
}

/** AI 에게 묻는 입구 — 실제 구현은 sjClient.askScreenAgent, 시험은 가짜 함수 */
export interface ScreenHelper {
  decide(request: ScreenAgentRequest): Promise<{ ok: true; decision: ScreenDecision } | { ok: false; error: string }>
}

export interface ScreenLookOptions {
  situation: string
  /** 안내창만 본다 — 발송 준비 화면처럼 고객·주소록 이름이 보일 수 있는 곳 */
  popupOnly?: boolean
  /** [인증번호 받기]를 눌러도 되는지(1분에 한 번 제한) */
  allowOtpRequest?: boolean
  /** true 를 돌려주는 안내창은 AI 에게 묻지 않고 사람에게 넘긴다 */
  personOnly?: (popupText: string) => boolean
  alerts?: string[]
  /** 보험사 전산처럼 role 표시 없이 겹쳐 뜨는 창도 안내창으로 본다 */
  layers?: boolean
  /** 읽기만 한다 — 어떤 단추도 누르지 않는다 */
  readOnly?: boolean
}

export type ScreenPlan =
  | { kind: 'click'; item: ScreenItem; label: string; fingerprint: string; reason: string; otpRequest: boolean; options: ScreenLookOptions }
  | { kind: 'wait'; reason: string }
  | { kind: 'person'; reason: string }
  /** 볼 것이 없거나(안내창 없음), 이미 사람에게 넘긴 화면이거나, 도우미를 쓸 수 없다 */
  | { kind: 'none' }

export type ScreenStepResult =
  | { kind: 'clicked'; label: string; otpRequest: boolean }
  | { kind: 'changed' }
  | { kind: 'wait'; reason: string }
  | { kind: 'person'; reason: string }
  | { kind: 'none' }

type ScreenPage = Pick<Page, 'url' | 'evaluate' | 'locator'>

const compact = (raw: unknown): string => String(raw ?? '').replace(/\s+/g, '')

/** 이름 끝이 아닌데 '님' 앞에 오는 말 — 가리면 안내 문구를 알아볼 수 없다 */
const NOT_NAME = /^(고객|회원|사용자|관리자|이용자|담당자)$/

/**
 * 화면 글자에서 개인정보를 가린다 — 아는 이름·아이디, 메일, 4자리 이상 숫자, "홍길동님" 모양.
 * 서버도 숫자와 메일을 한 번 더 가린다.
 */
export function maskScreenText(raw: unknown, privateWords: readonly string[] = []): string {
  let out = String(raw ?? '')
  const words = [...new Set(privateWords.map((w) => String(w ?? '').trim()).filter((w) => w.length >= 2))]
  for (const word of words.sort((a, b) => b.length - a.length)) out = out.split(word).join('[가림]')
  return out
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[메일]')
    .replace(/\d(?:[\s().-]?[\d*]){3,}/g, '[번호]')
    .replace(/([가-힣]{2,4})(?=\s(고객|회원)님)/g, '[이름]')
    .replace(/([가-힣]{2,4})(?=\s?님)/g, (name: string) => (NOT_NAME.test(name) ? name : '[이름]'))
    .replace(/[가-힣\w().[\]-]+\.(pdf|jpe?g|png|tiff?|hwp|docx?|xlsx?)\b/gi, '[파일]')
}

/** 동의서 파일 이름에 든 고객 이름 — 예: KB_홍길동_20261229.pdf */
export function privateWordsFromFileName(fileName: string): string[] {
  const base = String(fileName ?? '').replace(/^.*[\\/]/, '').replace(/\.\w+$/, '')
  return base
    .split(/[^가-힣A-Za-z]+/)
    .filter((w) => w.length >= 2 && !/^(KB|kb|pdf|동의서|고객등록동의서|손해보험|KB손해보험|청구서|보험금|엔팩스)$/.test(w))
}

const OTP_REQUEST_RE = /인증번호.*(받기|발송|전송|요청|재발송)|재인증/
const RISKY_LABEL_RE =
  /발송|전송|보내|팩스|신청|결제|구매|충전|주문|삭제|초기화|탈퇴|해지|로그인|로그아웃|비밀번호|변경|수정|저장|등록|동의|가입|설치|업로드|다운로드/
const RISKY_ID_RE = /send|pay|charge|delete|remove|log-?in|log-?out|join|withdraw/i
const RISKY_POPUP_RE = /결제|구매|충전|삭제|초기화|탈퇴|해지|동의|로그아웃|(발송|전송|신청|변경|저장|등록|취소)\s*(을|를)?\s*(하시|할까|하겠)/
const DECLINE_LABEL_RE = /^(닫기|취소|아니오|아니요|나중에|다음에|x|×|✕)$/i

/** [인증번호 받기]처럼 인증 문자를 보내게 하는 단추인지 */
export function isOtpRequestLabel(label: unknown): boolean {
  return OTP_REQUEST_RE.test(compact(label))
}

/** AI 가 골라도 워커가 누르지 않는 단추인지 — 이유가 있으면 그 말을 돌려준다. */
export function blockedScreenItem(
  item: ScreenItem,
  screen: Pick<ScreenSnapshot, 'popup' | 'text' | 'origin'>,
  allowOtpRequest = false
): string | null {
  const label = compact(item.text)
  if (item.href) {
    if (!/^(https?:|javascript:|#)/i.test(item.href)) return '웹 화면이 아닌 링크'
    if (/^https?:/i.test(item.href)) {
      try {
        const url = new URL(item.href)
        if (url.origin !== screen.origin) return '다른 사이트로 가는 링크'
        if (RISKY_ID_RE.test(url.pathname)) return '발송·로그인 화면으로 가는 링크'
      } catch {
        return '알 수 없는 링크'
      }
    }
  }
  if (screen.popup && RISKY_POPUP_RE.test(screen.text)) {
    return DECLINE_LABEL_RE.test(label) ? null : '되돌리기 어려운 일을 묻는 안내창'
  }
  if (isOtpRequestLabel(label)) return allowOtpRequest ? null : '인증번호를 다시 요청할 때가 아님'
  if (RISKY_LABEL_RE.test(label)) return '사람이나 정해진 규칙만 누르는 단추'
  if (RISKY_ID_RE.test(item.id)) return '사람이나 정해진 규칙만 누르는 단추'
  if (!label && !screen.popup) return '이름이 없는 단추'
  return null
}

/** 브라우저 안에서 쓰는 공통 함수 — 보이는지, 맨 위에 뜬 창이 무엇인지 */
export const PAGE_HELPERS = `
    const seen = (e) => {
      const r = e.getBoundingClientRect()
      const s = getComputedStyle(e)
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
    }
    const floating = (e) => {
      const s = getComputedStyle(e)
      return (s.position === 'fixed' || s.position === 'absolute') && Number(s.zIndex) > 0
    }
    const topLayer = () => {
      // 보험사 전산 — 창 안의 칸 이름에도 popup 이 들어가므로 가장 바깥 창끼리만 비교해 맨 위의 것을 고른다.
      const depth = (e) => (/layer_box_gr_/.test(e.id) ? 1e9 : 0) + (Number(getComputedStyle(e).zIndex) || 0)
      const all = [...document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open], [class*=popup i], [class*=modal i], [class*=layer i], [id*=popup i], [id*=layer_box i]')]
        .filter((e) => seen(e) && !/Dim$/.test(e.id) && (e.innerText || '').trim() && (floating(e) || /layer_box_gr_/.test(e.id) || /dialog/.test(e.getAttribute('role') || e.localName)))
      const outer = all.filter((e) => !all.some((o) => o !== e && o.contains(e)))
      return outer.reduce((best, e) => (!best || depth(e) >= depth(best) ? e : best), null)
    }
`
export const FIELD_NAME = `
    // 칸 이름 — 화면에 보이는 제목을 먼저 쓰고, 없으면 id 의 뒷부분(앞부분은 창 이름이라 모두 같다)을 쓴다.
    const nameOf = (e) => {
      const own = e.getAttribute('placeholder') || e.getAttribute('aria-label') || e.title
      if (own) return own
      const label = e.id ? document.querySelector('label[for="' + CSS.escape(e.id) + '"]') : null
      if (label && label.innerText.trim()) return label.innerText
      let cell = e.closest('td')
      while (cell && (cell = cell.previousElementSibling)) if (cell.tagName === 'TH' && cell.innerText.trim()) return cell.innerText
      return String(e.id || e.name || e.type || '').slice(-30)
    }
`

/** 화면 모으기 — 문자열로 넘긴다(묶음 도구가 끼워 넣는 도우미 함수가 브라우저에는 없기 때문). */
function collectScript(popupOnly: boolean, layered: boolean): string {
  return `(() => {
    ${PAGE_HELPERS}
    const boxes = [...document.querySelectorAll('.jconfirm, dialog[open], [role=dialog], [role=alertdialog]')].filter(seen)
    const layers = boxes.length ? [] : [...document.querySelectorAll('[class*=popup i], [class*=modal i], [class*=layer i]')].filter((e) => seen(e) && floating(e))
    const top = ${layered} ? topLayer() : boxes[boxes.length - 1] || layers[layers.length - 1] || null
    const root = top || (${popupOnly} ? null : document.body)
    document.querySelectorAll('[data-sj-ai]').forEach((e) => e.removeAttribute('data-sj-ai'))
    if (!root) return null
    const items = [...root.querySelectorAll('button, a, input[type=button], input[type=submit], [role=button], [onclick]')]
      .filter((e) => seen(e) && !e.disabled)
      .slice(0, 60)
      .map((e, i) => {
        e.setAttribute('data-sj-ai', String(i + 1))
        const img = e.querySelector('img[alt]')
        const text = (e.innerText || '').trim() || (e.tagName === 'INPUT' ? e.value : '') || e.getAttribute('aria-label') || e.title || (img ? img.alt : '')
        return { ref: i + 1, text: String(text).replace(/\\s+/g, ' ').slice(0, 40), id: String(e.id || '').slice(-60), href: String(e.getAttribute('href') ? e.href : '').slice(0, 300) }
      })
    ${FIELD_NAME}
    const fields = [...root.querySelectorAll('input:not([type=hidden]):not([type=button]):not([type=submit]), select, textarea')]
      .filter(seen)
      .slice(0, 20)
      .map((e) => ({ name: String(nameOf(e)).replace(/\\s+/g, ' ').trim().slice(0, 30), filled: e.type === 'checkbox' || e.type === 'radio' ? e.checked : Boolean(e.value) }))
    return { popup: Boolean(top), text: String(root.innerText || '').replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').slice(0, 3000), items, fields }
  })()`
}

export async function readScreen(page: ScreenPage, popupOnly = false, layers = false): Promise<ScreenSnapshot | null> {
  let path = ''
  let origin = ''
  try {
    const url = new URL(page.url())
    path = url.pathname
    origin = url.origin
  } catch {
    return null
  }
  const raw = (await page.evaluate(collectScript(popupOnly, layers)).catch(() => null)) as Omit<ScreenSnapshot, 'path' | 'origin'> | null
  return raw ? { path, origin, ...raw } : null
}

/** 같은 화면인지 비교용 — 남은 시간처럼 숫자만 바뀐 화면은 같은 화면으로 본다. */
function fingerprintOf(screen: ScreenSnapshot): string {
  return [screen.path, screen.popup, screen.text.replace(/[\d\s:]+/g, ''), screen.items.map((i) => compact(i.text)).join(',')].join('|')
}

export interface ScreenAgent {
  /** 화면을 보고 무엇을 할지만 정한다(누르지 않는다) — 그동안 워커는 문자 확인 같은 일을 계속할 수 있다. */
  look(page: ScreenPage, options: ScreenLookOptions): Promise<ScreenPlan>
  /** 정한 일을 한다. 그새 화면이 바뀌었으면 누르지 않는다. */
  act(page: ScreenPage, plan: ScreenPlan): Promise<ScreenStepResult>
  step(page: ScreenPage, options: ScreenLookOptions): Promise<ScreenStepResult>
  /** 마지막으로 사람을 부른 이유 — 메모에 남긴다 */
  readonly lastReason: string
}

export function createScreenAgent(args: {
  helper: ScreenHelper | null | undefined
  goal: string
  privateWords?: readonly string[]
  say: (level: 'info' | 'warn', message: string) => void
  maxSteps?: number
}): ScreenAgent {
  const maxSteps = args.maxSteps ?? SCREEN_AGENT_MAX_STEPS
  const words = args.privateWords ?? []
  const mask = (raw: unknown, max: number): string => maskScreenText(raw, words).replace(/[ \t]+/g, ' ').trim().slice(0, max)
  const history: string[] = []
  const tried = new Map<string, number>()
  const handedOver = new Set<string>()
  let steps = 0
  let failures = 0
  let off = !args.helper
  let lastReason = ''

  const callPerson = (reason: string, fingerprint?: string): ScreenPlan => {
    lastReason = mask(reason, 150) || '화면을 판단하지 못했습니다.'
    if (fingerprint) handedOver.add(fingerprint)
    args.say('warn', `[AI] 사람이 봐야 합니다 — ${lastReason}`)
    return { kind: 'person', reason: lastReason }
  }

  const look = async (page: ScreenPage, options: ScreenLookOptions): Promise<ScreenPlan> => {
    if (off || !args.helper) return { kind: 'none' }
    const screen = await readScreen(page, options.popupOnly, options.layers)
    if (!screen) return { kind: 'none' }
    const fingerprint = fingerprintOf(screen)
    if (handedOver.has(fingerprint)) return { kind: 'none' }
    if (screen.popup && options.personOnly?.(screen.text)) {
      return callPerson(`안내창: ${screen.text.replace(/\s+/g, ' ').slice(0, 100)}`, fingerprint)
    }
    if (steps >= maxSteps) {
      off = true
      return callPerson(`${maxSteps}번 판단해도 풀리지 않아 멈췄습니다.`)
    }
    steps += 1
    const blocked = new Map(screen.items.map((i) => [i.ref, options.readOnly ? '읽기만 하는 화면' : blockedScreenItem(i, screen, options.allowOtpRequest)]))
    args.say('info', `[AI] 화면을 보고 판단합니다(${steps}/${maxSteps}).`)
    const answer = await args.helper
      .decide({
        goal: args.goal,
        situation: options.situation,
        path: screen.path,
        popup: screen.popup,
        text: mask(screen.text, 3000),
        buttons: screen.items.map((i) => ({ ref: i.ref, label: mask(i.text, 40) || '(글자 없음)', allowed: !blocked.get(i.ref) })),
        fields: screen.fields.map((f) => ({ name: mask(f.name, 30), filled: f.filled })),
        alerts: (options.alerts ?? []).slice(-3).map((a) => mask(a, 200)),
        history: history.slice(-6)
      })
      .catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    if (!answer.ok) {
      failures += 1
      args.say('warn', `[AI] 판단을 받지 못했습니다 — ${mask(answer.error, 120)}`)
      if (failures >= 2) {
        off = true
        args.say('warn', '[AI] 이번 건에서는 AI 도움 없이 정해진 순서로만 진행합니다.')
      }
      return { kind: 'none' }
    }
    failures = 0
    const { action, ref } = answer.decision
    const reason = mask(answer.decision.reason, 120)
    if (action === 'person') return callPerson(reason, fingerprint)

    const item = action === 'click' ? screen.items.find((i) => i.ref === ref) : undefined
    if (action === 'click' && !item) return callPerson('AI가 없는 단추를 골라 누르지 않았습니다.', fingerprint)
    const stop = item ? blocked.get(item.ref) : null
    if (stop) return callPerson(`AI가 고른 단추는 자동으로 누르지 않습니다(${stop}).`, fingerprint)

    const label = item ? mask(item.text, 40) || '글자 없는 단추' : ''
    const key = `${fingerprint}|${item ? label : 'wait'}`
    const count = (tried.get(key) ?? 0) + 1
    tried.set(key, count)
    if (count > SAME_SCREEN_MAX) return callPerson(`같은 화면이 되풀이됩니다. ${reason}`, fingerprint)
    if (!item) {
      history.push(`${screen.path}: 기다림`)
      args.say('info', `[AI] 잠시 기다립니다 — ${reason}`)
      return { kind: 'wait', reason }
    }
    return { kind: 'click', item, label, fingerprint, reason, otpRequest: isOtpRequestLabel(item.text), options }
  }

  const act = async (page: ScreenPage, plan: ScreenPlan): Promise<ScreenStepResult> => {
    if (plan.kind !== 'click') return plan
    // AI 가 생각하는 동안 사람이나 워커가 화면을 바꿨을 수 있다 — 다시 읽어 같은 화면·같은 단추일 때만 누른다.
    const now = await readScreen(page, plan.options.popupOnly, plan.options.layers)
    const same = now && fingerprintOf(now) === plan.fingerprint ? now.items.find((i) => i.ref === plan.item.ref) : undefined
    if (!now || !same || same.text !== plan.item.text || blockedScreenItem(same, now, plan.options.allowOtpRequest)) return { kind: 'changed' }
    const clicked = await page
      .locator(`[data-sj-ai="${same.ref}"]`)
      .first()
      .click({ timeout: 5000 })
      .then(() => true)
      .catch(() => false)
    history.push(`${now.path}: [${plan.label}] ${clicked ? '누름' : '누르지 못함'}`)
    if (!clicked) return { kind: 'changed' }
    args.say('info', `[AI] [${plan.label}]을 눌렀습니다 — ${plan.reason}`)
    return { kind: 'clicked', label: plan.label, otpRequest: plan.otpRequest }
  }

  return {
    look,
    act,
    step: async (page, options) => act(page, await look(page, options)),
    get lastReason() {
      return lastReason
    }
  }
}
