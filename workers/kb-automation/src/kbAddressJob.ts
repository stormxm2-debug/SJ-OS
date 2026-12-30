import type { Dialog, Frame, Locator, Page } from 'playwright'
import { describeScreen } from './screenReport'
import { hasSameRoad, isSameSearchAddress, kbJobCandidatesText, normalizeJob, sameJobName, splitSearchAddress, type SearchAddress } from '../../../src/shared/insurance/kbRegisterInfo'

/**
 * KB손해보험 고객등록 창의 주소·직업 넣기.
 *
 *  · 목록에서 똑같은 것이 하나일 때만 고른다. 없거나 여럿이면 저장하지 않고 멈춘다 — 짐작해서 고르지 않는다.
 *  · 멈춘 이유에는 칸 이름과 개수만 적는다. 고객 주소는 적지 않는다.
 */
const POPUP = '[id*="POPUP_CU01_0005P"]'
const ADDRESS_SEARCH = `${POPUP} input[placeholder*="검색할 주소"], input${POPUP}[placeholder*="검색할 주소"]`
const JOB_INPUT = `input${POPUP}[id$="_iptOcptCd"]`

/** 앱 메모에 남길 이유를 담은 오류 — 저장 전에 멈춘 것이라 중복 등록 걱정이 없다. */
export class KbFormStopError extends Error {
  constructor(
    public readonly screenReason: string,
    /** 막힌 순간의 화면 모양(개인정보 없음) */
    public screenReport = ''
  ) {
    super(`KB손해보험 ${screenReason} — [저장]을 누르지 않았습니다.`)
    this.name = 'KbFormStopError'
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function until<T>(timeoutMs: number, read: () => Promise<T | null>): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const got = await read().catch(() => null)
    if (got !== null) return got
    if (Date.now() >= deadline) return null
    await sleep(300)
  }
}

/**
 * 누르기 — 무언가에 가려 안 눌리면 그 자리의 요소에 직접 눌림을 보낸다. 눌렸는지는 부르는 쪽에서 결과로 확인한다.
 * 화면이 바뀌어 요소가 사라진 것은 눌린 것으로 본다.
 */
async function press(target: Locator): Promise<void> {
  try {
    await target.click({ timeout: 2500 })
  } catch {
    await target.dispatchEvent('click', undefined, { timeout: 1500 }).catch(() => undefined)
  }
}

async function visibleIn(frames: Frame[], selector: string): Promise<{ frame: Frame; locator: Locator } | null> {
  for (const frame of frames) {
    const all = frame.locator(selector)
    const n = await all.count().catch(() => 0)
    for (let i = 0; i < n; i += 1) {
      const locator = all.nth(i)
      if (await locator.isVisible().catch(() => false)) return { frame, locator }
    }
  }
  return null
}

interface AddressArea {
  /** 우편번호가 보이는지 — 주소가 이미 들어 있다는 뜻 */
  zip: string
  /** 비어 있는 상세주소 칸 id */
  details: string[]
  /** 이미 글이 든(고칠 수 있는) 상세주소 칸 */
  written: { id: string; value: string }[]
  /** 보이는 칸의 이름(값은 넣지 않는다) */
  fields: string
}

/** 주소 검색칸이 있는 줄(표의 한 칸, 없으면 위쪽 상자)을 읽는다. */
function readArea(search: Locator): Promise<AddressArea> {
  return search.evaluate((el) => {
    const box = el.closest('tr') ?? el.closest('table') ?? el.parentElement ?? el
    const shown = (x: Element): boolean => x.getClientRects().length > 0
    const inputs = Array.from(box.querySelectorAll('input')).filter((x) => x !== el && shown(x) && !/^(hidden|checkbox|radio|button)$/.test(x.type))
    const text = [(box as HTMLElement).innerText ?? '', ...inputs.map((i) => i.value)].join(' ')
    const label = (i: HTMLInputElement): string => `${i.id} ${i.placeholder} ${i.title} ${i.getAttribute('aria-label') ?? ''}`
    const detail = inputs.filter((i) => !i.readOnly && !i.disabled && i.id && /상세|나머지|dtl|dtadr|detail/i.test(label(i)))
    return {
      zip: /(?<!\d)\d{5}(?!\d)/.exec(text)?.[0] ?? '',
      details: detail.filter((i) => !i.value).map((i) => i.id),
      written: detail.filter((i) => i.value).map((i) => ({ id: i.id, value: i.value })),
      fields: inputs.map((i) => `${(i.id.split('_wfmUrl_').pop() ?? '').slice(-28)}${i.placeholder ? `(${i.placeholder.slice(0, 12)})` : ''}${i.value ? '' : '=빈칸'}`).slice(0, 6).join(', ')
    }
  })
}

/** 화면에 보이는 글 중 가장 안쪽 것만 모아, 같은 줄(tr·li)끼리 묶어 표시(data-sj-row)를 붙인다. */
function markRows(frame: Frame): Promise<{ ref: number; text: string; name: string }[]> {
  return frame.evaluate(() => {
    document.querySelectorAll('[data-sj-row]').forEach((e) => e.removeAttribute('data-sj-row'))
    // KB 직업 창은 위쪽 결과표만 본다(아래 대·중·소분류 표와 설명 칸은 직업이 아니다).
    const grid = Array.from(document.querySelectorAll('[id$="_dtgDetail"]')).find((g) => g.getClientRects().length > 0)
    const head = Array.from((grid ?? document).querySelectorAll('th')).find((h) => (h as HTMLElement).innerText.replace(/\s+/g, '') === '직업명')?.getBoundingClientRect()
    const middle = head ? head.left + head.width / 2 : null
    const rows = Array.from(document.querySelectorAll('tr, li')).filter(
      (r) => r.getClientRects().length > 0 && (!grid || grid.contains(r)) && !r.querySelector('tr, li, input, select, textarea') && ((r as HTMLElement).innerText ?? '').trim()
    )
    return rows.slice(0, 300).map((r, i) => {
      r.setAttribute('data-sj-row', String(i + 1))
      const named = middle === null ? undefined : Array.from(r.querySelectorAll('td')).find((c) => c.getBoundingClientRect().left <= middle && c.getBoundingClientRect().right >= middle)
      return { ref: i + 1, text: (r as HTMLElement).innerText, name: (named?.innerText ?? '').trim() }
    })
  })
}

/** 검색 뒤 새로 나타난 [확인]·[선택]·[적용] 단추 — 하나로 분명할 때만. */
async function freshConfirm(frames: Frame[]): Promise<Locator | null> {
  const found: Locator[] = []
  for (const frame of frames) {
    const n = await frame
      .evaluate(() => {
        const seen = (window as unknown as { __sjSeen?: Map<Element, string> }).__sjSeen
        document.querySelectorAll('[data-sj-ok]').forEach((e) => e.removeAttribute('data-sj-ok'))
        const list = Array.from(document.querySelectorAll('button, a, input[type="button"]')).filter(
          (e) => seen && !seen.has(e) && e.getClientRects().length > 0 && /^(확인|선택|적용)$/.test(((e as HTMLInputElement).value || (e as HTMLElement).innerText || '').trim())
        )
        list.forEach((e, i) => e.setAttribute('data-sj-ok', String(i)))
        return list.length
      })
      .catch(() => 0)
    for (let i = 0; i < n; i += 1) found.push(frame.locator(`[data-sj-ok="${i}"]`))
  }
  return found.length === 1 ? found[0] : null
}

interface AddressScan {
  /** 길 이름이 들어 있는 새 줄 */
  rows: { ref: string; text: string }[]
  street: number
  road: number
  /** 검색 뒤 새로 나타난 글(모양 확인용) */
  fresh: { tag: string; text: string }[]
}

const streetOf = (want: SearchAddress): string => want.road.replace(/\s*(지하|산)?\s*[\d-]+$/, '').replace(/\s+/g, '')

/** 메모에 남길 화면 글 — 주소·숫자·모르는 글은 가리고, 화면 안내에 쓰는 말만 그대로 둔다. */
export function maskScreenText(raw: string, want: SearchAddress): string {
  let t = raw.replace(/\s+/g, ' ').trim()
  for (const w of want.query.split(' ')) if (w.length > 1) t = t.split(w).join('○')
  t = t.replace(/\d/g, '9')
  return /검색|결과|없습니다|선택|입력|조회|확인|닫기|도로명|지번|우편번호|상세|건물명|오류/.test(t) && !/[가-힣]+(시|군|구|읍|면|동|리|로|길)\s/.test(t)
    ? t.slice(0, 40)
    : `(글자 ${t.length})`
}

/** 검색 전 화면을 기억해 둔다 — 뒤에 나타난 것만 목록으로 본다. */
function rememberScreen(frame: Frame): Promise<void> {
  return frame.evaluate(() => {
    const seen = new Map<Element, string>()
    document.querySelectorAll('body *').forEach((e) => {
      if (e.getClientRects().length > 0) seen.set(e, e.textContent ?? '')
    })
    ;(window as unknown as { __sjSeen?: Map<Element, string> }).__sjSeen = seen
  })
}

/** 새로 나타난 글 중 길 이름이 든 것을 줄 단위로 묶는다. 표가 아니어도(div·span 목록) 찾는다. */
function scanAddress(frame: Frame, want: SearchAddress, n: number): Promise<AddressScan> {
  return frame.evaluate(
    ({ street, n }) => {
      const seen = (window as unknown as { __sjSeen?: Map<Element, string> }).__sjSeen
      const flat = (e: Element): string => ((e as HTMLElement).innerText ?? e.textContent ?? '').replace(/\s+/g, '')
      const typing = (e: Element): boolean => Boolean(e.querySelector('select, textarea, input:not([type=radio]):not([type=checkbox]):not([type=button]):not([type=hidden])'))
      const leaves = Array.from(document.querySelectorAll('body *')).filter(
        (e) => !/^(SCRIPT|STYLE|OPTION)$/.test(e.tagName) && e.getClientRects().length > 0 && (!seen || seen.get(e) !== (e.textContent ?? ''))
      )
      document.querySelectorAll('[data-sj-addr]').forEach((e) => e.removeAttribute('data-sj-addr'))
      const holds = leaves.filter((e) => flat(e).includes(street))
      const smallest = holds.filter((e) => !holds.some((x) => x !== e && e.contains(x)))
      const rows = new Set<Element>()
      for (const leaf of smallest) {
        const line = leaf.closest('tr, li')
        if (line && !typing(line)) {
          rows.add(line)
          continue
        }
        let row = leaf
        for (let up = leaf.parentElement; up && up !== document.body; up = up.parentElement) {
          if (typing(up) || flat(up).length > 200 || smallest.some((x) => x !== leaf && up?.contains(x))) break
          row = up
        }
        rows.add(row)
      }
      return {
        rows: Array.from(rows).map((r, i) => {
          r.setAttribute('data-sj-addr', `${n}-${i}`)
          return { ref: `${n}-${i}`, text: (r as HTMLElement).innerText ?? '' }
        }),
        street: rows.size,
        road: 0,
        fresh: leaves
          .filter((e) => Array.from(e.childNodes).some((c) => c.nodeType === 3 && (c.textContent ?? '').trim()))
          .slice(0, 12)
          .map((e) => ({ tag: e.tagName.toLowerCase(), text: (e.textContent ?? '').slice(0, 80) }))
      }
    },
    { street: streetOf(want), n }
  )
}

/** 검색칸 옆의 검색 단추 — 하나로 분명할 때만. '주소입력' 단추는 누르지 않는다. */
async function searchButton(box: Locator): Promise<Locator | null> {
  const one = await box.evaluate((el) => {
    const area = el.closest('td') ?? el.parentElement ?? el
    const list = Array.from(area.querySelectorAll('button, a, img, input[type="button"], [role="button"]')).filter(
      (b) =>
        b.getClientRects().length > 0 &&
        /검색|search|srch|btnsch/i.test([(b as HTMLElement).innerText, b.id, b.className, b.getAttribute('title'), b.getAttribute('alt'), b.getAttribute('value')].join(' '))
    )
    document.querySelectorAll('[data-sj-search]').forEach((e) => e.removeAttribute('data-sj-search'))
    const outer = list.filter((b) => !list.some((x) => x !== b && x.contains(b)))
    if (outer.length !== 1) return false
    outer[0].setAttribute('data-sj-search', '1')
    return true
  })
  return one ? box.locator('xpath=ancestor::body').locator('[data-sj-search="1"]').first() : null
}

/** 주소를 넣으면 뜨는 '입력/정제주소선택' 창 — 표준화주소를 확인하고 골라야 고객등록 창에 들어간다. */
const REFINE = 'POPUP_CU01_0029P'
const REFINE_INPUT = `input[id*="${REFINE}"][id$="_iptInputAddr"]`

interface RefineScreen {
  /** 표준화된 주소가 든 칸·줄 */
  found: { ref: string; text: string }[]
  buttons: { ref: string; label: string; near: string }[]
}

/** 창 안의 주소(칸의 값·글)와 단추를 읽고 표시를 붙인다. 손님이 넣은 주소 칸은 뺀다. */
function readRefine(frame: Frame): Promise<RefineScreen> {
  return frame.evaluate((popup) => {
    const shown = (e: Element): boolean => e.getClientRects().length > 0
    const parts = Array.from(document.querySelectorAll(`[id*="${popup}"]`)).filter(shown)
    let root: Element | null = parts[0] ?? null
    while (root && !parts.every((p) => root?.contains(p))) root = root.parentElement
    const out: RefineScreen = { found: [], buttons: [] }
    if (!root) return out
    root.querySelectorAll('[data-sj-refine]').forEach((e) => e.removeAttribute('data-sj-refine'))
    let n = 0
    const mark = (e: Element): string => {
      n += 1
      e.setAttribute('data-sj-refine', String(n))
      return String(n)
    }
    for (const e of Array.from(root.querySelectorAll('*'))) {
      if (!shown(e) || e.hasAttribute('data-sj-refine')) continue
      const i = e as HTMLInputElement
      const typed = e.tagName === 'INPUT' || e.tagName === 'TEXTAREA'
      if (e.tagName === 'BUTTON' || e.tagName === 'A' || (typed && /^(button|submit)$/.test(i.type))) {
        const label = ((typed ? i.value : (e as HTMLElement).innerText) || e.getAttribute('title') || '').replace(/\s+/g, '')
        if (label && !i.disabled) out.buttons.push({ ref: mark(e), label, near: e.closest('tr')?.querySelector('[data-sj-refine]')?.getAttribute('data-sj-refine') ?? '' })
        if (label.length <= 12) continue
      }
      if (typed) {
        if (!/_iptInputAddr$/.test(e.id) && !/^(radio|checkbox|button|hidden)$/.test(i.type) && i.value.length > 5) out.found.push({ ref: mark(e), text: i.value })
      } else if (Array.from(e.childNodes).some((c) => c.nodeType === 3 && (c.textContent ?? '').trim())) {
        const line = e.closest('tr, li')
        const row = line && root.contains(line) && !line.querySelector('input:not([type=radio]):not([type=checkbox]):not([type=button]), textarea') ? line : e
        const text = ((row as HTMLElement).innerText ?? '').trim()
        if (text.length > 5 && text.length < 200 && !row.hasAttribute('data-sj-refine') && !row.parentElement?.closest('[data-sj-refine]')) out.found.push({ ref: mark(row), text })
      }
    }
    return out
  }, REFINE)
}

/** 표준화주소를 골라 고객등록 창에 우편번호가 들어온 것까지 확인한다. */
async function chooseRefined(args: {
  frame: Frame
  want: SearchAddress
  settle: () => Promise<void>
  clear?: () => Promise<unknown>
  area: () => Promise<AddressArea>
}): Promise<AddressArea> {
  const { frame, want } = args
  const input = frame.locator(REFINE_INPUT).first()
  const at = (ref: string): Locator => frame.locator(`[data-sj-refine="${ref}"]`).first()
  let screen: RefineScreen = { found: [], buttons: [] }
  const matches = (ms: number): Promise<RefineScreen['found'] | null> =>
    until(ms, async () => {
      screen = await readRefine(frame)
      const same = screen.found.filter((f) => isSameSearchAddress(f.text, want))
      return same.length ? same : null
    })
  const names = (): string => screen.buttons.map((b) => b.label.slice(0, 14)).slice(0, 10).join(', ') || '없음'

  // 동·호수까지 넣어야 표준화해 주는 창이다. 안 되면 동·호수 없이 한 번 더 찾는다.
  let same = want.detail ? null : await matches(2500)
  for (const text of same ? [] : [...new Set([`${want.query} ${want.detail}`.trim(), `${want.road} ${want.detail}`.trim(), want.query])]) {
    await input.fill(text)
    const search = frame.locator(`[id*="${REFINE}"][id$="_btnAddrSearch"]`).first()
    if (await search.isVisible().catch(() => false)) await press(search)
    else await input.press('Enter')
    await args.settle()
    same = await matches(5000)
    if (same) break
  }
  if (!same) throw new KbFormStopError(`KB '입력/정제주소선택' 창에서 표준화된 같은 주소를 찾지 못했습니다(읽은 글 ${screen.found.length}개 · 단추: ${names()})`)
  const places = new Set(same.map((f) => f.text.replace(/[\s,]/g, '')))
  if (same.length > 1 && places.size > 1) throw new KbFormStopError(`KB 표준화주소 후보가 ${places.size}개라 고르지 않았습니다. 직접 골라 주세요`)

  const tried = new Set<string>()
  for (let turn = 0; turn < 4; turn += 1) {
    const target = same?.[0]
    if (target) {
      // 고르는 동그라미가 있으면 표준화주소 쪽을, 없으면 그 줄을 누른다.
      const radio = at(target.ref).locator('xpath=ancestor-or-self::tr[1]').locator('input[type="radio"]')
      await press((await radio.count()) === 1 ? radio : at(target.ref))
    }
    const usable = screen.buttons.filter((b) => !tried.has(b.label) && !/닫기|취소|검색|조회|초기화|도움말|입력주소|close/i.test(b.label))
    const pick =
      [usable.filter((b) => /표준화|정제/.test(b.label)), usable.filter((b) => /^(선택|적용|사용)$/.test(b.label) && b.near === target?.ref), usable.filter((b) => /^(확인|선택|적용|사용)$/.test(b.label))].find((l) => l.length === 1)?.[0] ?? null
    if (pick) {
      tried.add(pick.label)
      await press(at(pick.ref))
    }
    await args.settle()
    const area = await until(2500, async () => {
      const a = await args.area()
      return a.zip ? a : null
    })
    if (area) return area
    if (!(await input.isVisible().catch(() => false))) {
      await args.clear?.()
      const last = await args.area().catch(() => null)
      if (last?.zip) return last
      break
    }
    same = await matches(1500)
    if (!pick && turn > 0) break
  }
  throw new KbFormStopError(`KB '입력/정제주소선택' 창에서 주소를 골랐지만 들어가지 않았습니다(누른 단추: ${[...tried].join(', ') || '없음'} · 남은 단추: ${names()})`)
}

export async function fillKbAddress(args: {
  page: Page
  address: string | null | undefined
  frames: () => Frame[]
  settle: () => Promise<void>
  /** 떠 있는 안내 상자를 닫는다 */
  clear?: () => Promise<unknown>
  /** 고객 이름·주소를 지운다 */
  hide?: (s: string) => string
}): Promise<'filled' | 'kept'> {
  const refineIn = (): Promise<{ frame: Frame } | null> => visibleIn(args.frames(), REFINE_INPUT)
  let search = await until(4000, () => visibleIn(args.frames(), ADDRESS_SEARCH))
  if (!search) {
    // 검색칸이 접혀 있으면 '주소' 줄의 단추로 연다(그런 단추가 하나일 때만).
    const open = await until(1000, async () => {
      for (const frame of args.frames()) {
        const b = frame
          .locator(`${POPUP} tr:has(th:has-text("주소"))`)
          .locator('button, a, input[type="button"]')
          .filter({ hasText: /주소\s*(검색|찾기|입력)|우편번호/ })
        if ((await b.count()) === 1 && (await b.isVisible())) return b
      }
      return null
    })
    await open?.click({ timeout: 5000 })
    if (open) search = await until(5000, () => visibleIn(args.frames(), ADDRESS_SEARCH))
  }
  if (!search) throw new KbFormStopError('주소 검색 칸을 찾지 못했습니다')
  const box = search.locator
  const before = await readArea(box)
  if (before.zip) return 'kept'

  const want = splitSearchAddress(args.address)
  if (!want) {
    throw new KbFormStopError(String(args.address ?? '').trim() ? '고객 주소에 번호가 없어 검색할 수 없습니다. SJ 고객 정보에서 도로명과 번호까지 적어 주세요' : '고객 주소가 비어 있습니다')
  }
  const alerts: string[] = []
  const onDialog = (d: Dialog): void => void alerts.push(args.hide ? args.hide(d.message()).replace(/\s+/g, ' ').slice(0, 80) : maskScreenText(d.message(), want))
  const context = args.page.context()
  context.on('dialog', onDialog)
  let hits: Locator[] | null = null
  let refine: { frame: Frame } | null = null
  let seen: AddressScan = { rows: [], street: 0, road: 0, fresh: [] }
  try {
    const everyFrame = (): Frame[] => context.pages().flatMap((p) => p.frames())
    const look = (ms: number): Promise<Locator[] | null> =>
      until(ms, async () => {
        refine = await refineIn()
        if (refine) return []
        const found: Locator[] = []
        const now: AddressScan = { rows: [], street: 0, road: 0, fresh: [] }
        for (const [n, frame] of everyFrame().entries()) {
          const got = await scanAddress(frame, want, n).catch(() => null)
          if (!got) continue
          now.street += got.street
          now.road += got.rows.filter((r) => hasSameRoad(r.text, want)).length
          now.fresh.push(...got.fresh)
          for (const r of got.rows) if (isSameSearchAddress(r.text, want)) found.push(frame.locator(`[data-sj-addr="${r.ref}"]`))
        }
        if (now.fresh.length || now.street) seen = now
        return found.length ? found : null
      })
    // 시·군부터 넣어 보고, 목록에 그 길이 안 나오면 길 이름과 번호만으로 한 번 더 찾는다.
    for (const query of [...new Set([want.query, want.road])]) {
      for (const frame of everyFrame()) await rememberScreen(frame).catch(() => undefined)
      await press(box)
      await box.fill('')
      // 한 글자씩 넣어야 알아듣는 칸이 있다.
      await box.pressSequentially(query, { delay: 30 })
      await box.press('Enter')
      await args.settle()
      hits = await look(6000)
      if (hits || seen.street) break
      const button = await searchButton(box)
      if (button) {
        await press(button)
        await args.settle()
        hits = await look(6000)
        if (hits || seen.street) break
      }
    }
  } finally {
    context.off('dialog', onDialog)
  }
  let after: AddressArea | null = null
  const popup = refine as { frame: Frame } | null
  if (popup) after = await chooseRefined({ frame: popup.frame, want, settle: args.settle, clear: args.clear, area: () => readArea(box) })
  else after = await chooseFromList()

  async function chooseFromList(): Promise<AddressArea | null> {
    if (!want) return null
    if (!hits) {
      const parts = [
        `주소 검색 결과에서 같은 주소를 찾지 못했습니다(길 이름이 같은 줄 ${seen.street}개 · 번호까지 같은 줄 ${seen.road}개)`,
        `새로 나타난 것: ${[...new Set(seen.fresh.map((f) => `${f.tag} ${maskScreenText(f.text, want)}`))].slice(0, 6).join(' / ') || '없음'}`,
        ...(alerts.length ? [`알림: ${alerts.slice(-1)[0]}`] : []),
        `창 ${context.pages().length}개`
      ]
      throw new KbFormStopError(parts.join('. '))
    }
    if (hits.length > 1) throw new KbFormStopError(`주소 후보가 ${hits.length}개라 고르지 않았습니다. 직접 골라 주세요`)
    // 줄 전체보다 주소 글자를 먼저 누른다 — 줄 가운데가 빈 곳일 수 있다. 들어갔는지 보고, 안 됐으면 다음 방법으로 누른다.
    const words = hits[0].getByText(want.road.split(' ').slice(-1)[0]).first()
    const picked = async (ms: number): Promise<AddressArea | null> => {
      await args.settle()
      return until(ms, async () => {
        const area = await readArea(box)
        return area.zip ? area : null
      })
    }
    let after: AddressArea | null = null
    const ways: (() => Promise<void>)[] = [
      async () => press((await words.count()) ? words : hits[0]),
      async () => press(hits[0]),
      async () => press(hits[0].locator('a, button, input[type="radio"], input[type="checkbox"]').first()),
      async () => (await words.count() ? words : hits[0]).dblclick({ timeout: 2500 })
    ]
    for (const way of ways) {
      if (!(await hits[0].isVisible().catch(() => false))) break
      await way().catch(() => undefined)
      after = await picked(2000)
      if (after) break
      // 고른 뒤 [확인]·[선택]을 눌러야 들어가는 목록 — 새로 나타난 단추가 하나일 때만.
      const ok = await freshConfirm(context.pages().flatMap((p) => p.frames()))
      if (ok) {
        await press(ok)
        after = await picked(2000)
        if (after) break
      }
    }
    return after ?? (await picked(2000))
  }
  if (!after) throw new KbFormStopError(`주소를 골랐지만 화면에 들어가지 않았습니다. 주소 칸: ${(await readArea(box).catch(() => null))?.fields || '없음'}`)
  if (want.detail) {
    if (after.details.length === 0 && after.written.length === 1) {
      const { id, value } = after.written[0]
      const rest = value.replace(/\s+/g, '').split(want.road.replace(/\s+/g, '')).join('')
      const numbers = want.detail.match(/\d+/g) ?? []
      // 동·호수까지 이미 들어온 화면이면 그대로 두고, 기본 주소만 들어왔으면 그 뒤에 붙인다.
      if (rest.includes(want.detail.replace(/\s+/g, '')) || (numbers.length > 0 && numbers.every((n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(rest)))) return 'filled'
      if (value.includes('(') || hasSameRoad(value, want)) {
        await search.frame.locator(`[id="${id}"]`).fill(`${value.trim()} ${want.detail}`)
        return 'filled'
      }
    }
    if (after.details.length !== 1) throw new KbFormStopError(`동·호수를 넣을 칸을 정하지 못했습니다. 주소 칸: ${after.fields || '없음'}`)
    const detail = search.frame.locator(`[id="${after.details[0]}"]`)
    await detail.fill(want.detail)
    await detail.blur()
  }
  return 'filled'
}

/** 직업 이름이 KB 에 없을 때 후보를 모을 짧은 검색어 — '생산직' → 생산, 제조 */
export function jobSearchWords(job: string): string[] {
  const short = job.replace(/\s+/g, '').replace(/(종사자|근로자|직원|사원|직|원|업|자)$/, '')
  const near: Record<string, string[]> = { 생산: ['제조'], 사무: ['사무직'], 주부: ['전업주부'], 자영: ['상점'], 회사: ['사무직'] }
  return [...new Set([short, ...(near[short] ?? [])])].filter((w) => w.length >= 2 && w !== job)
}

/** 직업 창의 줄마다 칸 글자를 읽는다. 두 번 읽어 같을 때(다 그려졌을 때)만 돌려준다. */
async function readJobRows(popup: Page, timeoutMs: number): Promise<{ frame: Frame; ref: number; cells: string[]; name: string }[]> {
  let last = ''
  const from = Date.now()
  return (
    (await until(timeoutMs, async () => {
      const rows: { frame: Frame; ref: number; cells: string[]; name: string }[] = []
      for (const frame of popup.frames()) {
        for (const r of await markRows(frame).catch(() => [])) {
          const cells = r.text.split(/[\t\n]+/).map((t) => t.trim()).filter(Boolean)
          if (await frame.locator(`[data-sj-row="${r.ref}"] td`).count().catch(() => 0)) rows.push({ frame, ref: r.ref, cells, name: r.name })
        }
      }
      const now = JSON.stringify(rows.map((r) => r.cells))
      const steady = rows.length > 0 && now === last
      last = now
      if (steady) return rows
      // '조회할 자료가 존재하지 않습니다' — 끝까지 기다리지 않는다.
      if (rows.length === 0 && Date.now() - from > 3000) {
        const told = await visibleIn(popup.frames(), '[id$="_msg_msgInfo"]')
        if (/(않|없)습니다/.test((await told?.locator.innerText().catch(() => '')) ?? '')) return []
      }
      return null
    })) ?? []
  )
}

export async function fillKbJob(args: {
  page: Page
  job: string | null | undefined
  /** 관리자가 SJ 에 골라 둔 KB 직업 이름 */
  insurerJob?: string | null
  frames: () => Frame[]
  settle: () => Promise<void>
  hide?: (s: string) => string
}): Promise<'filled' | 'kept'> {
  const input = (await until(4000, () => visibleIn(args.frames(), JOB_INPUT)))?.locator
  if (!input) throw new KbFormStopError('직업 칸을 찾지 못했습니다')
  if ((await input.inputValue()).trim()) return 'kept'
  const job = normalizeJob(args.job)
  if (!job) throw new KbFormStopError('고객 직업이 비어 있습니다. SJ 고객 정보에 직업을 적어 주세요')
  const saved = normalizeJob(args.insurerJob)
  const want = saved || job

  const candidates: string[] = []
  let popupShape = ''
  for (const term of saved && !sameJobName(saved, job) ? [saved, job] : [job]) {
    const opened = args.page.context().waitForEvent('page', { timeout: 10_000 }).catch(() => null)
    await input.fill('')
    await input.fill(term)
    // 글자를 넣자마자 열리는 화면이라 잠깐 기다려 보고, 안 열리면 Enter 를 누른다.
    let popup = await Promise.race([opened, sleep(2000).then(() => undefined)])
    if (popup === undefined) {
      await input.press('Enter')
      popup = await opened
    }
    if (!popup) throw new KbFormStopError('직업 검색 창이 열리지 않았습니다')
    try {
      let rows = await readJobRows(popup, 12_000)
      const matched = (): typeof rows => rows.filter((r) => (r.name ? sameJobName(r.name, want) : r.cells.some((c) => sameJobName(c, want))))
      const collect = (): void => {
        for (const r of rows) {
          const name = r.name || r.cells.filter((c) => /[가-힣]{2,}/.test(c)).sort((a, b) => a.length - b.length)[0]
          if (name && name.length <= 40) candidates.push(name)
        }
      }
      // 같은 이름이 없으면 짧은 말로도 찾아 후보를 모은다 — 비슷한 직업을 짐작해서 고르지는 않는다.
      if (term === job && matched().length === 0) {
        for (const word of jobSearchWords(job)) {
          const field = await visibleIn(popup.frames(), 'input[id$="_iptOcpt"]')
          const button = field && (await visibleIn([field.frame], 'input[id$="_wfmUrl_btnSearch"]'))
          if (!field || !button) break
          collect()
          await field.locator.fill(word)
          await press(button.locator)
          await sleep(1500)
          rows = await readJobRows(popup, 6000)
          if (matched().length) break
        }
      }
      const same = matched()
      if (same.length === 1) {
        const cell = same[0].frame.locator(`[data-sj-row="${same[0].ref}"] td`)
        const at = await cell.evaluateAll((els, w) => els.findIndex((e) => ((e as HTMLElement).innerText ?? '').replace(/\s+/g, '') === w), want.replace(/\s+/g, ''))
        await press(cell.nth(Math.max(at, 0)))
        const ok = await until(3000, () => visibleIn(popup.frames(), 'button:text-is("확인"), a:text-is("확인"), input[type="button"][value="확인"]'))
        if (!popup.isClosed() && !ok) throw new KbFormStopError('직업 창에서 [확인] 단추를 찾지 못했습니다')
        if (ok) await press(ok.locator)
        await until(8000, async () => (popup.isClosed() ? true : null))
        if (!popup.isClosed()) throw new KbFormStopError('직업을 골랐지만 직업 창이 닫히지 않았습니다')
        await args.settle()
        // 닫힌 뒤에도 적어 둔 검색어만 남아 있으면 골라진 것이 아니다.
        const value = (await input.inputValue()).trim()
        if (!value || (sameJobName(value, term) && !sameJobName(term, want))) throw new KbFormStopError('직업을 골랐지만 화면에 들어가지 않았습니다')
        return 'filled'
      }
      if (same.length > 1) throw new KbFormStopError(`KB 직업 '${want}'이(가) ${same.length}줄이라 고르지 않았습니다`)
      collect()
      popupShape = await describeScreen(popup.frames(), { hide: args.hide }).catch(() => '')
    } catch (e) {
      const shape = popup.isClosed() ? '' : await describeScreen(popup.frames(), { hide: args.hide }).catch(() => '')
      if (e instanceof KbFormStopError) e.screenReport = shape
      throw e
    } finally {
      if (!popup.isClosed()) await popup.close().catch(() => undefined)
    }
  }
  const list = kbJobCandidatesText(candidates)
  throw new KbFormStopError(`직업 '${job}'과(와) 똑같은 KB 직업이 없습니다. SJ에서 KB 직업 이름을 골라 주세요${list ? `. ${list}` : ''}`, popupShape)
}
