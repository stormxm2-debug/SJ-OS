import type { Dialog, Frame, Locator, Page } from 'playwright'
import { describeScreen } from './screenReport'
import { hasSameRoad, isSameSearchAddress, kbJobCandidatesText, normalizeJob, sameJobName, buildingCore, isSameBuildingAddress, splitBuildingAddress, splitSearchAddress, type SearchAddress } from '../../../src/shared/insurance/kbRegisterInfo'

/**
 * KB손해보험 고객등록 창의 주소·직업 넣기.
 *
 *  · 주소는 똑같은 것이 하나일 때만 고른다. 없거나 여럿이면 저장하지 않고 멈춘다.
 *  · 직업은 똑같은 이름이 없으면 비슷한 직업으로 넣는다(설계할 때 고친다).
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
export async function press(target: Locator): Promise<void> {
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
  /** 그 줄에 적힌 글 전부 */
  text: string
  /** 비어 있는 상세주소 칸 id */
  details: string[]
  /** 이미 글이 든(고칠 수 있는) 상세주소 칸 */
  written: { id: string; value: string }[]
  /** 보이는 칸의 이름(값은 넣지 않는다) */
  fields: string
}

/** 고르기 칸(누르면 목록이 펼쳐지는 칸)을 찾아 표시한다. near 가 있으면 그 칸 바로 왼쪽의 것. */
function markChoice(frame: Frame, near: string | null, own: string | null): Promise<boolean> {
  return frame.evaluate(
    ({ near, own }) => {
      document.querySelectorAll('[data-sj-choice]').forEach((e) => e.removeAttribute('data-sj-choice'))
      const shown = (e: Element): boolean => e.getClientRects().length > 0
      const outer = (list: Element[]): Element[] => list.filter((e) => shown(e) && !list.some((x) => x !== e && x.contains(e)))
      let found: Element | undefined
      if (own) found = outer(Array.from(document.querySelectorAll(own)))[0]
      const input = near ? Array.from(document.querySelectorAll(near)).find(shown) : undefined
      if (input) {
        const at = input.getBoundingClientRect()
        for (let up = input.parentElement, n = 0; up && n < 6 && !found; up = up.parentElement, n += 1) {
          found = outer(Array.from(up.querySelectorAll('select, [class*="w2selectbox"]')))
            .map((e) => ({ e, r: e.getBoundingClientRect() }))
            .filter(({ r }) => r.width > 0 && r.left < at.left && r.right <= at.left + 4 && Math.abs(r.top + r.height / 2 - (at.top + at.height / 2)) < 14)
            .sort((a, b) => b.r.right - a.r.right)[0]?.e
        }
      }
      found?.setAttribute('data-sj-choice', '1')
      return Boolean(found)
    },
    { near, own }
  )
}

/**
 * 주민번호로 고객을 조회하면 KB 가 비우는 고르기 칸(휴대폰 앞자리·취득경로)을 채운다.
 * 화면에 그런 칸이 없으면 그냥 지나간다. 고른 글자가 보이는 것까지 확인한다.
 */
export async function fillKbChoices(args: { frames: () => Frame[]; phonePrefix: string; settle: () => Promise<void> }): Promise<'filled' | 'kept'> {
  let result: 'filled' | 'kept' = 'kept'
  const choices = [
    { name: '휴대폰 앞자리', near: `input${POPUP}[id$="_iptHndphExchNo"]`, own: null, want: args.phonePrefix, exact: true },
    { name: '취득경로', near: null, own: `${POPUP}[id$="_cmbGetPathCd"]`, want: '소개', exact: false }
  ]
  for (const c of choices) {
    if (!c.want) continue
    for (const frame of args.frames()) {
      if (!(await markChoice(frame, c.near, c.own).catch(() => false))) continue
      const box = frame.locator('[data-sj-choice="1"]')
      const shown = (): Promise<string> =>
        box.evaluate((e) => (e.tagName === 'SELECT' ? ((e as HTMLSelectElement).selectedOptions[0]?.text ?? '') : ((e.querySelector('[id$="_label"]') ?? e) as HTMLElement).innerText).replace(/\s+/g, '')).catch(() => '')
      const chosen = async (): Promise<boolean> => {
        const t = await shown()
        return c.exact ? t === c.want : Boolean(t) && !/선택/.test(t)
      }
      if (await chosen()) break
      if (await box.evaluate((e) => e.tagName === 'SELECT')) {
        await box.selectOption({ label: c.want }).catch(() => undefined)
      } else {
        const id = (await box.getAttribute('id')) ?? ''
        const base = id.replace(/_(label|button|main|label_div)$/, '')
        const label = box.locator('[id$="_label"]').first()
        await press((await label.count()) ? label : box)
        const item = await until(3000, async () => {
          const items = frame.locator(`[id^="${base}_itemTable_"]`)
          for (let i = 0, n = await items.count(); i < n; i += 1) {
            const one = items.nth(i)
            if ((await one.isVisible()) && (await one.innerText()).replace(/\s+/g, '') === c.want) return one
          }
          return null
        })
        if (item) await press(item)
        await until(1500, async () => ((await chosen()) ? true : null))
        // 목록을 눌러도 안 바뀌면 화면 부품(WebSquare)에 직접 고르게 한다.
        if (!(await chosen())) {
          await frame
            .evaluate(
              ({ base, want }) => {
                const w = window as unknown as Record<string, any>
                const part = w.WebSquare?.util?.getComponentById?.(base) ?? w.$p?.getComponentById?.(base) ?? w[base]
                if (typeof part?.setText === 'function') part.setText(want)
              },
              { base, want: c.want }
            )
            .catch(() => undefined)
        }
      }
      await args.settle()
      if (!(await chosen())) throw new KbFormStopError(`${c.name} 칸에서 '${c.want}'을(를) 고르지 못했습니다`)
      result = 'filled'
      break
    }
  }
  return result
}

/** 주소 검색칸이 있는 줄(표의 한 칸, 없으면 위쪽 상자)을 읽는다. */
function readArea(search: Locator): Promise<AddressArea> {
  return search.evaluate((el) => {
    const box = el.closest('tr') ?? el.closest('table') ?? el.parentElement ?? el
    const shown = (x: Element): boolean => x.getClientRects().length > 0
    const inputs = Array.from(box.querySelectorAll('input')).filter((x) => (x !== el || el.id.endsWith('PostNo')) && shown(x) && !/^(hidden|checkbox|radio|button)$/.test(x.type))
    const text = [(box as HTMLElement).innerText ?? '', ...inputs.map((i) => i.value)].join(' ')
    const label = (i: HTMLInputElement): string => `${i.id} ${i.placeholder} ${i.title} ${i.getAttribute('aria-label') ?? ''}`
    const detail = inputs.filter((i) => !i.readOnly && !i.disabled && i.id && /상세|나머지|dtl|dtadr|detail/i.test(label(i)))
    return {
      zip: /(?<!\d)\d{5}(?!\d)/.exec(text)?.[0] ?? '',
      text: text.replace(/\s+/g, ' ').trim(),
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
function scanAddress(frame: Frame, needle: string, n: number): Promise<AddressScan> {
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
    { street: needle.replace(/\s+/g, ''), n }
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

/**
 * 주소를 넣으면 뜨는 '입력/정제주소선택' 창.
 *  위: 입력주소(우편번호·기본주소는 KB 가 채워 잠겨 있고, 동·호수만 넣는다) + [표준화 주소검색]
 *  아래: 표준화주소(검색한 뒤에 채워진다) → 고르고 [확인]
 */
const REFINE = 'POPUP_CU01_0029P'
const refineField = (name: string): string => `input[id*="${REFINE}"][id$="_${name}"]`

/** 주소를 골라 고객등록 창에 우편번호가 들어온 것까지 확인한다. */
async function chooseRefined(args: {
  frame: Frame
  want: SearchAddress
  settle: () => Promise<void>
  clear?: () => Promise<unknown>
  area: () => Promise<AddressArea>
}): Promise<AddressArea> {
  const { frame, want } = args
  const field = (name: string): Locator => frame.locator(refineField(name)).first()
  const read = async (name: string): Promise<string> => (await field(name).inputValue({ timeout: 1000 }).catch(() => '')).trim()
  const stop = (why: string): KbFormStopError => new KbFormStopError(`KB '입력/정제주소선택' 창에서 ${why}`)
  const radio = (n: 1 | 2): Locator => frame.locator(`input[id*="${REFINE}"][id*="_rdoCfcd_${n}_input"]`).first()
  const canChoose = async (n: 1 | 2): Promise<boolean> => (await radio(n).isEnabled({ timeout: 1000 }).catch(() => false)) === true

  // KB 가 스스로 찾은 기본주소가 고객 주소와 같은지부터 본다.
  const base = await until(5000, async () => (await read('iptInputAddr')) || null)
  if (!base || !isSameSearchAddress(base, want)) throw stop(base ? `KB가 찾은 주소가 고객 주소와 달라 고르지 않았습니다(길·번호 ${hasSameRoad(base, want) ? '같음' : '다름'})` : '기본주소가 비어 있습니다')

  if (want.detail) {
    if (!(await field('iptInputAddr2').isEditable({ timeout: 2000 }).catch(() => false))) throw stop('동·호수 칸이 잠겨 있습니다')
    await field('iptInputAddr2').fill(want.detail)
    await field('iptInputAddr2').blur()
  }
  await press(field('btnAddrSearch'))
  await args.settle()
  const standard = async (ms: number): Promise<string | null> => until(ms, async () => (await read('iptAddr')) || null)
  let found = await standard(5000)
  if (!found) {
    await args.clear?.()
    found = await standard(2000)
  }
  // 표준화주소가 같은 주소면 그것을, 표준화가 안 되는 주소면 KB 가 찾은 기본주소 + 동·호수를 고른다.
  const pick = found && isSameSearchAddress(found, want) ? 2 : !found && (await canChoose(1)) ? 1 : 0
  if (!pick) throw stop(found ? '표준화된 주소가 고객 주소와 달라 고르지 않았습니다' : '표준화주소가 나오지 않았습니다')
  if (await canChoose(pick)) {
    const label = radio(pick).locator('xpath=following-sibling::label[1]')
    await press((await label.count()) ? label : radio(pick))
    if (!(await radio(pick).isChecked().catch(() => true))) await radio(pick).check({ force: true, timeout: 1500 }).catch(() => undefined)
  }
  await press(field('btnSelect'))
  await args.settle()
  const filled = (ms: number): Promise<AddressArea | null> =>
    until(ms, async () => {
      const a = await args.area()
      return a.zip ? a : null
    })
  let area = await filled(4000)
  if (!area) {
    await args.clear?.()
    area = await filled(2000)
  }
  if (!area) throw stop(`${pick === 2 ? '표준화주소' : '입력주소'}를 고르고 [확인]을 눌렀지만 들어가지 않았습니다`)
  return area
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
  const refineIn = (): Promise<{ frame: Frame } | null> => visibleIn(args.frames(), refineField('iptInputAddr'))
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
  // 자택 칸이 채워지면 검색칸이 사라져 '첫 번째 검색칸'이 직장주소로 바뀐다 — 처음 찾은 자택 칸 하나에 고정한다.
  const boxId = await search.locator.getAttribute('id')
  const box = boxId ? search.frame.locator(`[id="${boxId}"]`) : search.locator
  const homeZip = search.frame.locator(`input${POPUP}[id$="_iptOwnhmPostNo"]`).first()
  const home = (await homeZip.count()) > 0 ? homeZip : box
  const before = await readArea(home)
  if (before.zip) return 'kept'

  const want = splitSearchAddress(args.address) ?? splitBuildingAddress(args.address)
  if (!want) {
    throw new KbFormStopError(String(args.address ?? '').trim() ? '고객 주소에 번호도 아파트 이름도 없어 검색할 수 없습니다. SJ 고객 정보에서 도로명과 번호까지 적어 주세요' : '고객 주소가 비어 있습니다')
  }
  const alerts: string[] = []
  const onDialog = (d: Dialog): void => void alerts.push(args.hide ? args.hide(d.message()).replace(/\s+/g, ' ').slice(0, 80) : maskScreenText(d.message(), want))
  const context = args.page.context()
  context.on('dialog', onDialog)
  let hits: { at: Locator; text: string }[] | null = null
  // 지역이 안 적힌 주소는 같은 길 이름이 다른 도시에도 있어, 아파트 이름까지 맞을 때만 길 이름으로 고른다.
  const noRegion = want.areas.length === 0 && want.sido.length === 0
  const flat = (s: string): string => s.replace(/\s+/g, '')
  const hasName = (text: string): boolean => Boolean(want.building) && flat(text).includes(flat(buildingCore(want.building)))
  const isMine = (text: string, byBuilding: boolean): boolean =>
    (!noRegion || !want.building || hasName(text)) && (byBuilding ? isSameBuildingAddress(text, want) : isSameSearchAddress(text, want))
  /** 화면에서 고른 주소 — 아파트 이름으로 찾았으면 KB 에 적힌 길·번호를 쓴다 */
  let target = want
  const aim = (text: string): void => {
    const found = isSameSearchAddress(text, want) ? null : splitSearchAddress(text)
    if (found) target = { ...want, road: found.road, query: found.query, areas: [], sido: [] }
  }
  let refine: { frame: Frame } | null = null
  /** KB 가 검색하자마자 스스로 채운 자택주소 */
  let direct: AddressArea | null = null
  let seen: AddressScan = { rows: [], street: 0, road: 0, fresh: [] }
  try {
    const everyFrame = (): Frame[] => context.pages().flatMap((p) => p.frames())
    let byBuilding = false
    const look = (ms: number): Promise<{ at: Locator; text: string }[] | null> =>
      until(ms, async () => {
        refine = await refineIn()
        if (refine) return []
        const area = await readArea(home).catch(() => null)
        if (area?.zip) {
          // 채운 뒤에 '입력/정제주소선택' 창이 이어서 뜨기도 한다.
          refine = await until(1500, refineIn)
          if (!refine) direct = area
          return []
        }
        const found: { at: Locator; text: string }[] = []
        const now: AddressScan = { rows: [], street: 0, road: 0, fresh: [] }
        for (const [n, frame] of everyFrame().entries()) {
          const got = await scanAddress(frame, byBuilding ? buildingCore(want.building) : streetOf(want), n).catch(() => null)
          if (!got) continue
          now.street += got.street
          now.road += got.rows.filter((r) => hasSameRoad(r.text, want)).length
          now.fresh.push(...got.fresh)
          for (const r of got.rows) if (isMine(r.text, byBuilding)) found.push({ at: frame.locator(`[data-sj-addr="${r.ref}"]`), text: r.text })
        }
        if (now.fresh.length || now.street) seen = now
        return found.length ? found : null
      })
    // 시·군부터 넣어 보고, 목록에 그 길이 안 나오면 길 이름과 번호만으로 한 번 더 찾는다.
    // 그래도 없거나 지역을 알 수 없으면 아파트 이름으로 찾는다.
    const queries = [
      ...[...new Set([want.query, want.road])].filter(Boolean).map((text) => ({ text, building: false })),
      ...(want.building ? [...new Set([[...want.areas, want.building].join(' '), want.building, buildingCore(want.building)])].map((text) => ({ text, building: true })) : [])
    ]
    const differs = (text: string): KbFormStopError =>
      new KbFormStopError(`KB가 찾은 주소가 고객 주소와 달라 고르지 않았습니다(길·번호 ${hasSameRoad(text, want) ? '같음' : '다름'}${want.building ? ` · 아파트 이름 ${hasName(text) ? '같음' : '없음'}` : ''}). SJ 고객 주소에 시·군·구를 적어 주세요`)
    /** KB 가 내놓은 주소(정제 창이나 채운 칸)가 이 고객 것인지. 아니고 더 찾아볼 말이 있으면 창을 닫고 이어서 찾는다. */
    const keepFound = async (last: boolean): Promise<boolean> => {
      if (direct) {
        if (!isMine(direct.text, byBuilding) && !isMine(direct.text, true)) throw differs(direct.text)
        aim(direct.text)
        return true
      }
      const open = refine as { frame: Frame } | null
      if (!open) return true
      const field = (name: string): Locator => open.frame.locator(refineField(name)).first()
      const read = async (name: string): Promise<string> => (await field(name).inputValue({ timeout: 1000 }).catch(() => '')).trim()
      const base = (await until(5000, async () => (await read('iptInputAddr')) || null)) ?? ''
      let text = `${base} ${(await readArea(home).catch(() => null))?.text ?? ''}`
      if (!isMine(text, byBuilding) && noRegion && want.building && isSameSearchAddress(base, want)) {
        // 길·번호는 같은데 아파트 이름이 안 보인다 — 동·호수만 넣고 표준화해서 KB 가 적어 주는 이름으로 확인한다.
        const unit = want.detail.replace(want.building, '').trim()
        if (unit && (await field('iptInputAddr2').isEditable({ timeout: 2000 }).catch(() => false))) {
          await field('iptInputAddr2').fill(unit)
          await field('iptInputAddr2').blur()
        }
        await press(field('btnAddrSearch'))
        await args.settle()
        await until(5000, async () => (await read('iptAddr')) || null)
        text = `${text} ${await read('iptAddr')} ${await read('iptAddr2')}`
      }
      if (isMine(text, byBuilding)) {
        aim(base)
        return true
      }
      if (last) {
        if (byBuilding || noRegion) throw differs(text)
        return true
      }
      await press(field('btnInputSelect'))
      if (!(await until(4000, async () => ((await refineIn()) ? null : true)))) throw new KbFormStopError('다른 주소가 뜬 창이 닫히지 않습니다')
      refine = null
      hits = null
      // 자택 검색칸이 사라졌으면 다시 찾을 곳이 없다. 직장주소 칸에 넣지 않고 멈춘다.
      if (!(await box.isVisible().catch(() => false))) throw differs(text)
      return false
    }
    /** '표준화에 실패했다, 재입력하겠느냐'는 물음은 [예]로 닫고 다음 말로 찾는다. */
    const closeRetype = async (): Promise<void> => {
      for (const frame of everyFrame()) {
        const message = frame.locator('[id$="_tbx_message"]').filter({ hasText: /재입력하시겠습니까/ })
        const id = (await message.first().getAttribute('id', { timeout: 300 }).catch(() => null)) ?? ''
        if (!id || !(await message.first().isVisible().catch(() => false))) continue
        await press(frame.locator(`[id="${id.replace(/_tbx_message$/, '_btn_yes')}"]`))
        await args.settle()
      }
    }
    for (const [i, query] of queries.entries()) {
      const last = i === queries.length - 1
      if (byBuilding !== query.building) seen = { rows: [], street: 0, road: 0, fresh: [] }
      byBuilding = query.building
      if (i > 0) await closeRetype()
      for (const frame of everyFrame()) await rememberScreen(frame).catch(() => undefined)
      await press(box)
      await box.fill('')
      // 한 글자씩 넣어야 알아듣는 칸이 있다.
      await box.pressSequentially(query.text, { delay: 30 })
      await box.press('Enter')
      await args.settle()
      hits = await look(6000)
      if (hits && (await keepFound(last))) break
      if (!hits && seen.street) {
        // 길은 나왔는데 번호나 지역이 다르다 — 아파트 이름이 있으면 그 이름으로 넘어간다.
        if (query.building || !want.building) break
        continue
      }
      const button = await searchButton(box)
      if (button) {
        await press(button)
        await args.settle()
        hits = await look(6000)
        if (hits && (await keepFound(last))) break
        if (!hits && seen.street && (query.building || !want.building)) break
      }
    }
  } finally {
    context.off('dialog', onDialog)
  }
  let after: AddressArea | null = null
  const popup = refine as { frame: Frame } | null
  if (direct) after = direct
  else if (popup) after = await chooseRefined({ frame: popup.frame, want: target, settle: args.settle, clear: args.clear, area: () => readArea(home) })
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
    if (hits.length > 1) {
      const exact = hits.filter((h) => isSameSearchAddress(h.text, want))
      if (exact.length > 0) hits = exact
      // 같은 아파트가 여러 줄이면 길·번호와 우편번호가 모두 같을 때만 첫 줄을 고른다.
      const places = new Set(hits.map((h) => `${/(?<!\d)\d{5}(?!\d)/.exec(h.text)?.[0] ?? h.text}|${splitSearchAddress(h.text)?.road ?? h.text}`))
      if (want.building && places.size === 1) hits = hits.slice(0, 1)
    }
    if (hits.length > 1) throw new KbFormStopError(`주소 후보가 ${hits.length}개라 고르지 않았습니다. 직접 골라 주세요`)
    aim(hits[0].text)
    const hit = hits[0].at
    // 줄 전체보다 주소 글자를 먼저 누른다 — 줄 가운데가 빈 곳일 수 있다. 들어갔는지 보고, 안 됐으면 다음 방법으로 누른다.
    const words = hit.getByText(target.road.split(' ').slice(-1)[0]).first()
    const picked = async (ms: number): Promise<AddressArea | null> => {
      await args.settle()
      return until(ms, async () => {
        const area = await readArea(home)
        return area.zip ? area : null
      })
    }
    let after: AddressArea | null = null
    const ways: (() => Promise<void>)[] = [
      async () => press((await words.count()) ? words : hit),
      async () => press(hit),
      async () => press(hit.locator('a, button, input[type="radio"], input[type="checkbox"]').first()),
      async () => (await words.count() ? words : hit).dblclick({ timeout: 2500 })
    ]
    for (const way of ways) {
      if (!(await hit.isVisible().catch(() => false))) break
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
  if (!after) throw new KbFormStopError(`주소를 골랐지만 화면에 들어가지 않았습니다. 주소 칸: ${(await readArea(home).catch(() => null))?.fields || '없음'}`)
  if (popup) {
    // 동·호수는 앞 창에서 넣었다. 고객등록 창의 상세칸이 비어 있을 때만 마저 채운다.
    if (target.detail && after.details.length === 1) await search.frame.locator(`[id="${after.details[0]}"]`).fill(target.detail)
    return 'filled'
  }
  // KB 가 이미 아파트 이름을 적어 두었으면 동·호수만 붙인다.
  if (direct && target.building && hasName((direct as AddressArea).text)) target = { ...target, detail: target.detail.replace(target.building, '').trim() }
  if (target.detail) {
    if (after.details.length === 0 && after.written.length === 1) {
      const { id, value } = after.written[0]
      const rest = value.replace(/\s+/g, '').split(target.road.replace(/\s+/g, '')).join('')
      const numbers = target.detail.match(/\d+/g) ?? []
      // 동·호수까지 이미 들어온 화면이면 그대로 두고, 기본 주소만 들어왔으면 그 뒤에 붙인다.
      if (rest.includes(target.detail.replace(/\s+/g, '')) || (numbers.length > 0 && numbers.every((n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(rest)))) return 'filled'
      if (value.includes('(') || hasSameRoad(value, target)) {
        await search.frame.locator(`[id="${id}"]`).fill(`${value.trim()} ${target.detail}`)
        return 'filled'
      }
    }
    if (after.details.length !== 1) throw new KbFormStopError(`동·호수를 넣을 칸을 정하지 못했습니다. 주소 칸: ${after.fields || '없음'}`)
    const detail = search.frame.locator(`[id="${after.details[0]}"]`)
    await detail.fill(target.detail)
    await detail.blur()
  }
  return 'filled'
}

/** 직업 이름이 KB 에 없을 때 후보를 모을 짧은 검색어 — '생산직' → 생산, 제조 */
export function jobSearchWords(job: string): string[] {
  const words = job.split(' ')
  // '식품 생산직'처럼 여러 말이면 앞말로 먼저 찾는다 — KB 직업은 만드는 물건별로 나뉜다.
  if (words.length > 1) return [...new Set(words.flatMap((w) => [w.replace(/직$/, ''), ...jobSearchWords(w)]))].filter((w) => w.length >= 2).slice(0, 4)
  const short = job.replace(/(종사자|근로자|직원|사원|직|원|업|자)$/, '')
  const near: Record<string, string[]> = { 생산: ['제조'], 사무: ['사무직'], 주부: ['전업주부'], 자영: ['상점'], 회사: ['사무직'] }
  return [...new Set([short, ...(near[short] ?? [])])].filter((w) => w.length >= 2 && w !== job)
}

/**
 * 똑같은 이름이 없을 때 쓸 비슷한 직업 — 같은 말이 들어 있고 실제로 그 일을 하는 직업 중에서 고른다.
 * 대표 결정(2026-12-30): 고객등록은 비슷한 직업으로 하고, 설계할 때 정확한 직업으로 고친다.
 */
export function similarKbJob(job: string, candidates: readonly string[]): string {
  const desk = /관리자|사무|미참여|연구|기술자|시험원/
  for (const word of jobSearchWords(job)) {
    const same = candidates.filter((c) => c.replace(/\s+/g, '').includes(word) && (/사무|관리|연구|기술/.test(job) ? !/관리자|미참여/.test(c) : !desk.test(c)))
    const pick = same.find((c) => /^(기타|그 외|일반)/.test(c)) ?? same[0]
    if (pick) return pick
  }
  return ''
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
  /** 비슷한 직업으로 넣을 때 알린다 */
  onSimilar?: (name: string) => void
  /** false 면 비슷한 직업을 고르지 않는다 */
  similar?: boolean
}): Promise<'filled' | 'kept'> {
  const input = (await until(4000, () => visibleIn(args.frames(), JOB_INPUT)))?.locator
  if (!input) throw new KbFormStopError('직업 칸을 찾지 못했습니다')
  // 비슷한 직업으로 다시 온 때는 칸에 남은 글자가 앞서 적은 검색어다.
  if (args.similar !== false && (await input.inputValue()).trim()) return 'kept'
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
      // 같은 이름이 없으면 짧은 말로도 찾아 후보를 모은다.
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
          // 표는 보이는 줄만 그려진다 — 아래로 내려 가며 끝까지 본다.
          for (let turn = 0; turn < 12 && rows.length && !matched().length; turn += 1) {
            collect()
            const before = rows.map((r) => r.cells.join('|')).join('\n')
            await rows[rows.length - 1].frame.locator(`[data-sj-row="${rows[rows.length - 1].ref}"]`).hover({ timeout: 1500 }).catch(() => undefined)
            await popup.mouse.wheel(0, 160)
            await sleep(400)
            rows = await readJobRows(popup, 2000)
            if (rows.map((r) => r.cells.join('|')).join('\n') === before) break
          }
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
  const similar = args.similar === false ? '' : similarKbJob(job, candidates)
  if (similar) {
    args.onSimilar?.(similar)
    return fillKbJob({ ...args, insurerJob: similar, similar: false })
  }
  const list = kbJobCandidatesText(candidates)
  throw new KbFormStopError(`직업 '${job}'과(와) 똑같은 KB 직업이 없습니다. SJ에서 KB 직업 이름을 골라 주세요${list ? `. ${list}` : ''}`, popupShape)
}
