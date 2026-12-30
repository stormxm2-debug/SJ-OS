import type { Frame, Locator, Page } from 'playwright'
import { isSameBuildingAddress, isSameSearchAddress, buildingCore, splitBuildingAddress, splitSearchAddress, type SearchAddress } from '../../../src/shared/insurance/kbRegisterInfo'
import { splitPhone } from './customerValues'
import { asksToContactCustomer } from './kbScreenHelp'
import { blockedScreenItem, FIELD_NAME, maskScreenText, PAGE_HELPERS } from './screenAgent'

/**
 * AI 입력창 도우미 — 고객등록 창에서 막히면 창을 닫지 않고 그 자리에서 빈칸과 오류를 고친다.
 *
 *  · AI 는 고객 정보를 보지 못한다. 값 대신 이름표({{도로명주소}} 등)를 고르면 워커가 진짜 값을 넣는다.
 *  · 이름·주민번호 칸은 AI 가 손댈 수 없다. [저장]·발송·동의·삭제 단추도 누를 수 없다.
 *  · 저장해도 되는지는 AI 가 정하지 않는다 — checkRegisterForm 이 화면의 값을 고객 정보와 맞춰 본다.
 * 보험사마다 화면이 달라도 같은 방식으로 쓴다(보험사 이름이나 칸 id 를 정해 두지 않는다).
 */
export const FORM_AGENT_MAX_STEPS = 16

export interface FormCustomer {
  name: string
  rrn?: string | null
  phone?: string | null
  address?: string | null
  job?: string | null
  /** 관리자가 골라 둔 보험사 직업 이름 */
  insurerJob?: string | null
}

export type FormItemKind = 'field' | 'select' | 'check' | 'row' | 'button'

export interface FormItem {
  ref: number
  kind: FormItemKind
  label: string
  id: string
  href: string
  value: string
  required: boolean
  editable: boolean
  options: string[]
}

interface FormSnapshot {
  origin: string
  /** [저장]이 있는 고객 정보 창인지 */
  form: boolean
  text: string
  items: FormItem[]
}

export interface FormAgentRequest {
  mode: 'form'
  goal: string
  situation: string
  form: boolean
  text: string
  items: { ref: number; kind: FormItemKind; label: string; state: string; required: boolean; allowed: boolean; options: string[] }[]
  slots: string[]
  history: string[]
}

export interface FormDecision {
  action: 'fill' | 'search' | 'select' | 'click' | 'wait' | 'done' | 'person'
  ref: number
  value: string
  reason: string
}

export interface FormHelper {
  decideForm(request: FormAgentRequest): Promise<{ ok: true; decision: FormDecision } | { ok: false; error: string }>
}

const flat = (s: unknown): string => String(s ?? '').replace(/\s+/g, '')
const digits = (s: unknown): string => String(s ?? '').replace(/\D/g, '')

function customerAddress(address: string | null | undefined): SearchAddress | null {
  return splitSearchAddress(address) ?? splitBuildingAddress(address)
}

/** AI 가 이름으로만 고르는 값 */
export function formSlots(c: FormCustomer): Map<string, string> {
  const at = customerAddress(c.address)
  const phone = splitPhone(c.phone)
  const unit = at ? at.detail.replace(at.building, '').trim() : ''
  const all: [string, string | undefined][] = [
    ['휴대폰전체', phone?.full],
    ['휴대폰앞자리', phone?.parts?.[0]],
    ['휴대폰가운데', phone?.parts?.[1]],
    ['휴대폰뒷자리', phone?.parts?.[2]],
    ['도로명주소', at?.query],
    ['길이름과번호', at?.road],
    ['아파트이름', at?.building],
    ['동호수', unit],
    ['아파트이름과동호수', at?.detail],
    ['직업', c.job?.trim()],
    ['보험사직업이름', c.insurerJob?.trim()]
  ]
  return new Map(all.filter((x): x is [string, string] => Boolean(x[1])))
}

const isAddressLike = (text: string): boolean => /(로|길)\s?\d|(동|리|가)\s?\d+(-\d+)?(?!동|호)|(?<!\d)\d{5}(?!\d)/.test(text)

/** 화면의 주소 글이 이 고객 주소인지 — 지역이 안 적힌 주소는 아파트 이름까지 맞아야 한다. */
export function isCustomerAddress(text: string, address: string | null | undefined): boolean {
  const want = customerAddress(address)
  if (!want) return false
  const named = Boolean(want.building) && flat(text).includes(flat(buildingCore(want.building)))
  if (want.areas.length === 0 && want.sido.length === 0 && want.building && !named) return false
  return isSameSearchAddress(text, want) || isSameBuildingAddress(text, want)
}

/**
 * 저장해도 되는지 — 창에 적힌 값을 고객 정보와 맞춰 본다. 맞지 않는 것의 이름을 돌려준다(빈 배열이면 저장 가능).
 * addressChosen: 찾기 결과에서 고객 주소와 맞는 줄을 골라 넣었는지. 창에 길 이름을 보여 주지 않는 전산이 있어,
 * 고를 때 맞춰 봤으면 여기서는 우편번호와 동·호수만 다시 본다.
 */
export function checkRegisterForm(items: readonly Pick<FormItem, 'kind' | 'label' | 'id' | 'value' | 'required'>[], c: FormCustomer, addressChosen = false): string[] {
  const wrong: string[] = []
  const fields = items.filter((i) => i.kind === 'field' || i.kind === 'select')
  const values = fields.map((i) => i.value)
  if (!values.some((v) => flat(v) === flat(c.name))) wrong.push('고객 이름')
  const rrn = digits(c.rrn)
  // 뒷자리가 * 로 가려져 있어도 보이는 앞자리가 다르면 다른 사람이다.
  const idNo = fields.filter((i) => /주민|실명|rrn|idno/i.test(`${i.label} ${i.id}`)).map((i) => digits(i.value)).filter((d) => d.length >= 6)
  if (rrn.length === 13 && idNo.some((d) => !rrn.startsWith(d) && !rrn.endsWith(d))) wrong.push('주민번호')
  const phone = splitPhone(c.phone)
  if (phone && !values.some((v) => digits(v) === phone.full)) {
    const parts = (phone.parts ?? []).filter(Boolean)
    if (!parts.length || !parts.every((p) => values.some((v) => digits(v) === p))) wrong.push('휴대폰 번호')
  }
  if (c.address?.trim()) {
    // 직장주소가 아닌 자택주소만 본다. 우편번호 칸이 있으면 채워져 있어야 한다.
    const home = fields.filter((i) => !/wkplc|직장|회사|사업장/i.test(`${i.label} ${i.id}`))
    const text = home.map((i) => i.value).join(' ')
    const zips = home.filter((i) => /postno|zip|우편번호/i.test(`${i.id} ${i.label}`))
    if (!addressChosen && !isCustomerAddress(text, c.address)) wrong.push('주소')
    else if (zips.length && !zips.some((i) => /^\d{3}-?\d{2,3}$/.test(i.value.trim()))) wrong.push('우편번호')
    const unit = customerAddress(c.address)?.detail.match(/\d+/g) ?? []
    if (!wrong.includes('주소') && !unit.every((n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(text))) wrong.push('동·호수')
  }
  if (c.job?.trim()) {
    const jobs = fields.filter((i) => /직업|직종|ocpt|job/i.test(`${i.label} ${i.id}`))
    if (jobs.length && !jobs.some((i) => i.value.trim())) wrong.push('직업')
  }
  for (const i of fields) if (i.required && !i.value.trim() && !/email|이메일/i.test(`${i.label} ${i.id}`)) wrong.push(`빈칸(${i.label.slice(0, 20) || i.id.slice(-20)})`)
  return [...new Set(wrong)]
}

/** AI 가 이 항목을 만질 수 있는지 — 안 되면 이유 */
export function blockedFormItem(item: FormItem, screen: Pick<FormSnapshot, 'form' | 'text' | 'origin'>, c: FormCustomer): string | null {
  const name = `${item.label} ${item.id}`
  if (item.kind !== 'button' && item.kind !== 'row') {
    if (!item.editable) return '잠긴 칸'
    if (/주민|실명|rrn|idno|성명|고객명|custnm|비밀번호|인증번호/i.test(name)) return '워커만 넣는 칸'
    if (/직장|회사|사업장|wkplc|email|이메일/i.test(name)) return '쓰지 않는 칸'
    if (/동의|수신|sms|문자|알림톡|마케팅/i.test(name)) return '고객 연락이나 동의에 관한 칸'
    return null
  }
  if (asksToContactCustomer(screen.text) && !screen.form) return '고객에게 연락이 가는 창'
  if (/sms|문자|알림톡|카톡|셀프/i.test(name)) return '고객에게 연락이 가는 단추'
  if (item.kind === 'row') return isAddressLike(item.label) && !isCustomerAddress(item.label, c.address) ? '고객 주소와 다른 줄' : null
  const why = blockedScreenItem({ ref: item.ref, text: item.label, id: '', href: item.href }, { popup: !screen.form, text: screen.text, origin: screen.origin }, false)
  // 글자 없는 돋보기 단추는 주소·직업 칸의 것만 누른다.
  if (why && !(why === '이름이 없는 단추' && /addr|post|zip|ocpt|job/i.test(item.id))) return why
  if (screen.form && !/검색|찾기|주소|우편번호|직업|직종|^$/.test(flat(item.label))) return '고객 정보 창에서는 주소·직업 찾기 단추만 누릅니다'
  return null
}

function collectScript(): string {
  return `(() => {
    ${PAGE_HELPERS}
    ${FIELD_NAME}
    const root = topLayer() || document.body
    document.querySelectorAll('[data-sj-form]').forEach((e) => e.removeAttribute('data-sj-form'))
    const items = []
    const add = (e, kind, label, value, extra) => {
      if (items.length >= 140) return
      e.setAttribute('data-sj-form', String(items.length + 1))
      items.push({ ref: items.length + 1, kind, label: String(label || '').replace(/\\s+/g, ' ').trim().slice(0, 120), id: String(e.id || '').slice(-60), href: String(e.getAttribute('href') ? e.href : '').slice(0, 300), value: String(value || ''), required: /(^|\\s)req(\\.|\\s|$)/.test(e.className) || e.required === true, editable: true, options: [], ...extra })
    }
    const inSelect = (e) => e.parentElement && e.parentElement.closest('[class*=w2selectbox]')
    for (const e of root.querySelectorAll('input, select, textarea, [class*=w2selectbox], button, a, [role=button], tr, li')) {
      if (!seen(e) || (e.type === 'hidden')) continue
      const tag = e.tagName
      const cls = String(e.className || '')
      if (/w2selectbox/.test(cls)) {
        if (inSelect(e) || /label|button|itemTable/.test(cls)) continue
        const shown = e.querySelector('[class*=selectbox_label], [id$=_label]')
        const v = (shown ? shown.innerText : e.innerText || '').trim()
        add(e, 'select', nameOf(e), /선택/.test(v) ? '' : v, { editable: !/disabled/.test(cls) })
      } else if (tag === 'SELECT') {
        const o = e.selectedOptions[0]
        add(e, 'select', nameOf(e), o && e.value && !/선택/.test(o.text) ? o.text : '', { editable: !e.disabled, options: [...e.options].map((x) => x.text.trim()).slice(0, 30) })
      } else if (tag === 'TEXTAREA' || (tag === 'INPUT' && !/^(button|submit|image|reset|radio|checkbox|file)$/.test(e.type))) {
        if (/FirstTabFocus|TabFocus/i.test(e.id)) continue
        const v = e.value === e.placeholder ? '' : e.value
        add(e, 'field', nameOf(e), v, { editable: !e.disabled && !e.readOnly })
      } else if (tag === 'INPUT' && /^(radio|checkbox)$/.test(e.type)) {
        add(e, 'check', nameOf(e), e.checked ? '선택됨' : '', { editable: !e.disabled })
      } else if (tag === 'TR' || tag === 'LI') {
        if (e.querySelector('input, select, textarea, tr, li') || !e.querySelector('td, a, span, div') || !(e.innerText || '').trim()) continue
        add(e, 'row', e.innerText, '')
      } else if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || e.getAttribute('role') === 'button') {
        if (e.disabled || e.closest('tr[data-sj-form], li[data-sj-form]')) continue
        add(e, 'button', (e.innerText || '').trim() || (tag === 'INPUT' ? e.value : '') || e.title || e.getAttribute('aria-label') || '', '')
      }
    }
    return { form: items.some((i) => i.kind === 'button' && /^(저장|등록|고객등록)$/.test(i.label.replace(/\\s+/g, ''))), layered: root !== document.body, text: String(root.innerText || '').replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').slice(0, 3500), items }
  })()`
}

type Read = FormSnapshot & { frame: Frame; layered: boolean }

async function readFrames(frames: readonly Frame[]): Promise<Read[]> {
  const out: Read[] = []
  for (const frame of frames) {
    const raw = (await frame.evaluate(collectScript()).catch(() => null)) as Omit<Read, 'frame' | 'origin'> | null
    if (!raw || (!raw.layered && raw.items.length === 0)) continue
    let origin = ''
    try {
      origin = new URL(frame.url()).origin
    } catch {
      /* 빈 화면 */
    }
    out.push({ ...raw, origin, frame })
  }
  return out
}

/** 고객 정보 창([저장]이 있는 창)을 읽는다. 다른 창이 가리고 있으면 null. */
export async function readRegisterForm(frames: readonly Frame[]): Promise<FormItem[] | null> {
  return (await readFrames(frames)).find((r) => r.form)?.items ?? null
}

/** 지금 손대야 할 창 — 새로 열린 창(직업·주소 찾기)이 있으면 그 창, 없으면 맨 위에 뜬 창 */
async function currentWindow(page: Page, frames: () => Frame[]): Promise<Read | null> {
  const extra = page.context().pages().filter((p) => p !== page && !p.isClosed()).pop()
  if (extra) {
    const read = (await readFrames(extra.frames())).sort((a, b) => b.items.length - a.items.length)[0]
    if (read) return read
  }
  const reads = await readFrames(frames())
  return reads.find((r) => r.layered && !r.form) ?? reads.find((r) => r.form) ?? null
}

export interface FormAgentResult {
  ok: boolean
  /** 고객 주소와 맞는 줄을 골라 넣었는지 */
  addressChosen: boolean
  /** 풀지 못한 이유(개인정보 가림) */
  reason: string
  /** 한 일 — 화면 보고에 남긴다 */
  trail: string[]
}

export async function solveRegisterForm(args: {
  page: Page
  frames: () => Frame[]
  helper: FormHelper
  insurerName: string
  customer: FormCustomer
  privateWords: readonly string[]
  situation: string
  settle: () => Promise<void>
  /** 앞 단계에서 이미 고객 주소와 맞는 것을 골라 넣었는지 */
  addressChosen?: boolean
  say: (level: 'info' | 'warn', message: string) => void
  maxSteps?: number
}): Promise<FormAgentResult> {
  const { page, frames, customer, helper, say } = args
  const slots = formSlots(customer)
  const maxSteps = args.maxSteps ?? FORM_AGENT_MAX_STEPS
  const named = [...slots].filter(([k, v]) => !/직업/.test(k) && v.length >= 2).sort((a, b) => b[1].length - a[1].length)
  const mask = (raw: string, max: number): string => {
    let t = raw
    for (const [k, v] of named) t = t.split(v).join(`{{${k}}}`)
    return maskScreenText(t, args.privateWords).replace(/[ \t]+/g, ' ').trim().slice(0, max)
  }
  const stateOf = (i: FormItem): string => {
    if (i.kind === 'row' || i.kind === 'button') return ''
    if (!i.value.trim()) return '빈칸'
    const slot = [...slots].find(([, v]) => flat(v) === flat(i.value))
    if (slot) return `{{${slot[0]}}}`
    if (i.kind !== 'field') return mask(i.value, 30)
    return /직업|직종|ocpt|job/i.test(`${i.label} ${i.id}`) ? mask(i.value, 30) : `값 있음(${i.value.length}자)`
  }
  const trail: string[] = []
  const history: string[] = []
  const tried = new Map<string, number>()
  /** AI 가 이번에 채운 칸 — 다시 고쳐도 된다. 원래 있던 값은 덮어쓰지 않는다. */
  const mine = new Set<string>()
  const note = (line: string): void => {
    trail.push(line)
    history.push(line)
  }
  const fail = (reason: string): FormAgentResult => {
    const why = mask(reason, 160) || '화면을 판단하지 못했습니다.'
    say('warn', `[AI 입력] 멈춥니다 — ${why}`)
    return { ok: false, addressChosen, reason: why, trail }
  }
  let failures = 0
  let addressChosen = args.addressChosen === true

  for (let step = 1; step <= maxSteps; step += 1) {
    const now = await currentWindow(page, frames)
    if (!now) return fail('고객 정보 창을 읽지 못했습니다.')
    const wrong = now.form ? checkRegisterForm(now.items, customer, addressChosen) : []
    if (now.form && step > 1 && wrong.length === 0) {
      say('info', '[AI 입력] 빈칸을 모두 채웠고 고객 정보와 맞는 것을 확인했습니다.')
      return { ok: true, addressChosen, reason: '', trail }
    }
    const blocked = new Map(now.items.map((i) => {
      const why = blockedFormItem(i, now, customer)
      const kept = !why && now.form && (i.kind === 'field' || i.kind === 'select') && i.value.trim() && !mine.has(i.id)
      return [i.ref, kept ? '이미 값이 있는 칸' : why] as const
    }))
    const answer = await helper
      .decideForm({
        mode: 'form',
        goal: `${args.insurerName} 전산의 고객등록 창에서 필수 칸을 모두 채워 저장할 수 있게 만든다. 저장은 워커가 한다.`,
        situation: mask(`${args.situation}${wrong.length ? ` · 워커가 확인한 남은 문제: ${wrong.join(', ')}` : ''}`, 600),
        form: now.form,
        text: mask(now.text, 3000),
        items: now.items.map((i) => ({
          ref: i.ref,
          kind: i.kind,
          label: mask([i.label, i.kind === 'row' || !i.id ? '' : `(${i.id.split('_wfmUrl_').pop()?.slice(-30)})`].filter(Boolean).join(' '), 120),
          state: stateOf(i),
          required: i.required,
          allowed: !blocked.get(i.ref),
          options: i.options.map((o) => mask(o, 30))
        })),
        slots: [...slots].map(([k, v]) => (/직업/.test(k) ? `${k}=${mask(v, 40)}` : k)),
        history: history.slice(-10)
      })
      .catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    if (!answer.ok) {
      failures += 1
      say('warn', `[AI 입력] 판단을 받지 못했습니다 — ${mask(answer.error, 120)}`)
      if (failures >= 2) return fail('AI 판단을 받지 못했습니다.')
      continue
    }
    failures = 0
    const { action, ref, value } = answer.decision
    const reason = mask(answer.decision.reason, 120)
    if (action === 'person') return fail(reason)
    if (action === 'done') {
      if (now.form && wrong.length === 0) return { ok: true, addressChosen, reason: '', trail }
      note(`완료라고 했지만 아직 안 됨: ${now.form ? wrong.join(', ') : '다른 창이 열려 있음'}`)
      const n = (tried.get('done') ?? 0) + 1
      tried.set('done', n)
      if (n >= 3) return fail(`남은 문제: ${wrong.join(', ') || '창이 닫히지 않음'}`)
      continue
    }
    if (action === 'wait') {
      note(`기다림 — ${reason}`)
      await new Promise((r) => setTimeout(r, 2000))
      continue
    }
    const item = now.items.find((i) => i.ref === ref)
    if (!item) {
      note('없는 항목을 골라 아무것도 하지 않음')
      continue
    }
    const name = mask(item.label || item.id, 40)
    const why = blocked.get(item.ref)
    if (why) {
      note(`[${name}] 하지 않음: ${why}`)
      const n = (tried.get(`blocked|${name}`) ?? 0) + 1
      tried.set(`blocked|${name}`, n)
      if (n >= 3) return fail(`${name}: ${why}. ${reason}`)
      continue
    }
    const key = `${action}|${item.id || item.label}|${value}`
    const count = (tried.get(key) ?? 0) + 1
    tried.set(key, count)
    if (count > 2) {
      note(`[${name}] 같은 일을 되풀이해 하지 않음`)
      if (count > 4) return fail(`같은 자리에서 되풀이됩니다. ${reason}`)
      continue
    }
    const at = now.frame.locator(`[data-sj-form="${item.ref}"]`).first()
    const same = await at.evaluate((e, id) => String(e.id || '').slice(-60) === id, item.id).catch(() => false)
    if (!same) {
      note(`[${name}] 화면이 바뀌어 다시 봄`)
      continue
    }
    const windows = page.context().pages().length
    const done = await act(at, item, action, value, { slots, customer, frame: now.frame, privateWords: args.privateWords }).catch((e: unknown) => `하지 못함: ${mask(e instanceof Error ? e.message.split('\n')[0] : String(e), 80)}`)
    if (/^(넣음|검색|고름)/.test(done)) mine.add(item.id)
    if (done === '줄을 누름' && isAddressLike(item.label) && isCustomerAddress(item.label, customer.address)) addressChosen = true
    note(`[${name}] ${mask(done, 200)}`)
    say('info', `[AI 입력] ${step}/${maxSteps} [${name}] ${mask(done, 100)} — ${reason}`)
    // 찾기 창이 새로 열리는 데 시간이 걸린다.
    await new Promise((r) => setTimeout(r, action === 'search' || action === 'click' ? 1500 : 500))
    if (page.context().pages().length === windows) await args.settle()
  }
  return fail(`${maxSteps}번 해도 채우지 못했습니다.`)
}

async function act(
  at: Locator,
  item: FormItem,
  action: FormDecision['action'],
  value: string,
  ctx: { slots: Map<string, string>; customer: FormCustomer; frame: Frame; privateWords: readonly string[] }
): Promise<string> {
  const slotOf = (raw: string): string | undefined => ctx.slots.get(raw.replace(/[{}\s]/g, ''))
  if (action === 'fill' || action === 'search') {
    if (item.kind !== 'field') return '글자를 넣는 칸이 아님'
    let text = slotOf(value)
    // 이름표가 아닌 글자는 직업 찾기에서만 쓴다.
    if (text === undefined && action === 'search' && /직업|직종|키워드|ocpt|job/i.test(`${item.label} ${item.id}`) && /^[가-힣 ·,/]{2,20}$/.test(value) && !ctx.privateWords.some((w) => w.length > 1 && value.includes(w))) text = value
    if (text === undefined) return `쓸 수 없는 값(${value.slice(0, 20)})`
    await at.click({ timeout: 2500 }).catch(() => undefined)
    await at.fill('')
    await at.pressSequentially(text, { delay: 30 })
    if (action === 'search') await at.press('Enter')
    else await at.blur()
    return action === 'search' ? `검색: ${value}` : `넣음: ${value}`
  }
  if (action === 'select') {
    if (item.kind === 'check') {
      await at.click({ timeout: 2500 })
      return '고름'
    }
    if (item.kind !== 'select') return '고르는 칸이 아님'
    const want = slotOf(value) ?? value
    if (item.options.length) {
      if (!item.options.includes(want)) return `그런 항목이 없음. 있는 항목: ${item.options.join(', ').slice(0, 150)}`
      await at.selectOption({ label: want })
      return `고름: ${value}`
    }
    const id = (await at.getAttribute('id')) ?? ''
    const label = at.locator('[id$="_label"]').first()
    await ((await label.count()) ? label : at).click({ timeout: 2500 })
    await new Promise((r) => setTimeout(r, 700))
    const list = ctx.frame.locator(`[id^="${id}_itemTable_"]`)
    const names: string[] = []
    for (let i = 0, n = Math.min(await list.count(), 40); i < n; i += 1) {
      const one = list.nth(i)
      if (!(await one.isVisible())) continue
      const t = (await one.innerText()).trim()
      if (t === want) {
        await one.click({ timeout: 2500 })
        return `고름: ${value}`
      }
      if (t && !names.includes(t) && !t.includes('\n')) names.push(t)
    }
    return `그런 항목이 없음. 있는 항목: ${names.join(', ').slice(0, 150)}`
  }
  if (action === 'click') {
    if (item.kind === 'row') {
      const cell = at.locator('a, td:last-child, span').first()
      await ((await cell.count()) ? cell : at).click({ timeout: 2500 })
      return '줄을 누름'
    }
    await at.click({ timeout: 2500 })
    return '누름'
  }
  return '알 수 없는 일'
}
