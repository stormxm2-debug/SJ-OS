import type { Frame } from 'playwright'
import { createScreenAgent, maskScreenText, readScreen, type ScreenHelper, type ScreenItem, type ScreenSnapshot, type ScreenStepResult } from './screenAgent'

/**
 * 보험사 고객등록 화면 도우미 — 워커가 모르는 안내창을 읽고, 막히면 AI 에게 묻는다.
 *
 *  · 맨 위에 뜬 창만 본다. 뒤쪽 화면에는 다른 고객 이름이 있을 수 있어 읽지도 보내지도 않는다.
 *  · 고객 정보를 넣는 창([저장]이 있는 창)에서는 AI 가 읽기만 하고 아무것도 누르지 못한다.
 *  · 등록 완료로 볼지는 AI 가 정하지 않는다 — 화면 문구를 정해진 규칙으로만 판단한다.
 */
export interface TopScreen {
  frame: Frame
  /** 고객 정보를 넣는 창인지([저장]·[등록] 단추가 있음) */
  form: boolean
  /** 고객 정보를 가린 문구 */
  text: string
  items: ScreenItem[]
}

export interface KbScreenHelp {
  /** 맨 위에 뜬 창. 안내창이 있으면 안내창, 없으면 고객 정보를 넣는 창 */
  top(): Promise<TopScreen | null>
  /** AI 에게 한 번 묻고, 안전한 단추면 누른다 */
  step(situation: string): Promise<ScreenStepResult>
  clickItem(top: TopScreen, item: ScreenItem): Promise<boolean>
  /** AI 가 사람을 부른 이유 */
  readonly lastReason: string
  /** 지금까지 본 안내창과 누른 단추(개인정보 가림) — 앱 메모에 남긴다 */
  readonly trail: string
}

const isForm = (screen: ScreenSnapshot): boolean => screen.items.some((i) => /^(저장|등록|고객등록)$/.test(i.text.replace(/\s+/g, '')))

export function createKbScreenHelp(args: {
  frames: () => Frame[]
  helper: ScreenHelper | null | undefined
  insurerName: string
  privateWords: readonly string[]
  say: (level: 'info' | 'warn', message: string) => void
}): KbScreenHelp {
  const agent = createScreenAgent({
    helper: args.helper,
    goal: `${args.insurerName} 전산에 고객 1명을 등록한다.`,
    privateWords: args.privateWords,
    say: args.say
  })
  const seen: string[] = []
  const top = async (): Promise<TopScreen | null> => {
    let form: TopScreen | null = null
    for (const frame of args.frames()) {
      const screen = await readScreen(frame, true, true).catch(() => null)
      if (!screen) continue
      const text = maskScreenText(screen.text, args.privateWords).replace(/\s+/g, ' ').trim()
      const found = { frame, form: isForm(screen), text, items: screen.items }
      if (!found.form) return found
      form ??= found
    }
    return form
  }
  return {
    top,
    step: async (situation) => {
      const now = await top()
      if (!now) return { kind: 'none' }
      const result = await agent.step(now.frame, { situation, popupOnly: true, layers: true, readOnly: now.form })
      if (!now.form && result.kind !== 'none') {
        seen.push(`"${now.text.slice(0, 80)}"${result.kind === 'clicked' ? ` → [${result.label}] 누름` : ''}`)
      }
      return result
    },
    clickItem: async (now, item) =>
      now.frame
        .locator(`[data-sj-ai="${item.ref}"]`)
        .first()
        .click({ timeout: 5000 })
        .then(() => true)
        .catch(() => false),
    get lastReason() {
      return agent.lastReason
    },
    get trail() {
      return seen.slice(-3).join(', ')
    }
  }
}

/**
 * 고객에게 문자·알림톡·메일을 보내겠다는 창인지 — 대표 결정(2026-12-30): 고객에게 연락이 가게 하지 않는다.
 * 이런 창은 단추가 하나뿐이어도 누르지 않고 사람에게 남긴다. 이미 보냈다는 안내는 해당하지 않는다.
 */
export function asksToContactCustomer(text: string): boolean {
  return /(문자|알림톡|카톡|카카오톡|SMS|LMS|메시지|메일|고객(님)?에게).{0,40}(발송|전송|보내|보냅|안내됩)(?!\s*(이|을|를)?\s*(되었|됐|했|하였|완료))/i.test(text.replace(/\s+/g, ' '))
}

/**
 * "고객님 휴대폰으로 문자 발송하시겠습니까?"에 대한 [아니오](보내지 않음).
 * 물음이 거꾸로일 수 있거나('보내지 않으시겠습니까') [아니오]가 하나가 아니면 null — 사람에게 남긴다.
 */
export function declineContactButton(top: Pick<TopScreen, 'form' | 'text' | 'items'>): ScreenItem | null {
  if (top.form || !asksToContactCustomer(top.text)) return null
  if (!/((발송|전송)\s*(을|를)?\s*(하시겠|할까요)|보내시겠|보낼까요)/.test(top.text)) return null
  if (/않|안\s*(보내|하시)|거부|제외|생략|취소|중단|중지/.test(top.text)) return null
  const no = top.items.filter((i) => /^아니[오요]$/.test(i.text.replace(/\s+/g, '')))
  return no.length === 1 ? no[0] : null
}

/** [저장]을 누른 뒤 "저장하시겠습니까?"라고 다시 묻는 창의 [확인] — 다른 일을 함께 묻는 창이면 null. */
export function saveQuestionConfirm(top: Pick<TopScreen, 'form' | 'text' | 'items'>): ScreenItem | null {
  if (top.form || !/(저장|등록)\s*(을|를)?\s*(하시겠|할까요)/.test(top.text)) return null
  if (/삭제|해지|취소하|초기화|덮어|기존|이미|중복|변경/.test(top.text) || asksToContactCustomer(top.text)) return null
  const yes = top.items.filter((i) => /^(확인|예|네)$/.test(i.text.trim()))
  return yes.length === 1 ? yes[0] : null
}
