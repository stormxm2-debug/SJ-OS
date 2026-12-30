import type { Frame, Locator, Page } from 'playwright'
import { hasSameRoad, isSameSearchAddress, kbJobCandidatesText, normalizeJob, sameJobName, splitSearchAddress } from '../../../src/shared/insurance/kbRegisterInfo'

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
  constructor(public readonly screenReason: string) {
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
    return {
      zip: /(?<!\d)\d{5}(?!\d)/.exec(text)?.[0] ?? '',
      details: inputs.filter((i) => !i.value && !i.readOnly && !i.disabled && i.id && /상세|나머지|dtl|dtadr|detail/i.test(label(i))).map((i) => i.id),
      fields: inputs.map((i) => `${(i.id.split('_wfmUrl_').pop() ?? '').slice(-28)}${i.placeholder ? `(${i.placeholder.slice(0, 12)})` : ''}${i.value ? '' : '=빈칸'}`).slice(0, 6).join(', ')
    }
  })
}

/** 화면에 보이는 글 중 가장 안쪽 것만 모아, 같은 줄(tr·li)끼리 묶어 표시(data-sj-row)를 붙인다. */
function markRows(frame: Frame): Promise<{ ref: number; text: string }[]> {
  return frame.evaluate(() => {
    document.querySelectorAll('[data-sj-row]').forEach((e) => e.removeAttribute('data-sj-row'))
    const rows = Array.from(document.querySelectorAll('tr, li')).filter(
      (r) => r.getClientRects().length > 0 && !r.querySelector('tr, li, input, select') && ((r as HTMLElement).innerText ?? '').trim()
    )
    return rows.slice(0, 300).map((r, i) => {
      r.setAttribute('data-sj-row', String(i + 1))
      return { ref: i + 1, text: (r as HTMLElement).innerText }
    })
  })
}

export async function fillKbAddress(args: { page: Page; address: string | null | undefined; frames: () => Frame[]; settle: () => Promise<void> }): Promise<'filled' | 'kept'> {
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
  await box.click({ timeout: 5000 })
  await box.fill(want.query)
  await box.press('Enter')
  await args.settle()

  let shown = 0
  let sameStreet = 0
  let sameRoad = 0
  const street = want.road.replace(/\s*(지하|산)?\s*[\d-]+$/, '').replace(/\s+/g, '')
  const hits = await until(10_000, async () => {
    const found: Locator[] = []
    shown = 0
    sameStreet = 0
    sameRoad = 0
    for (const frame of args.page.context().pages().flatMap((p) => p.frames())) {
      const rows = await markRows(frame).catch(() => [])
      shown += rows.filter((r) => /\d{5}/.test(r.text)).length
      sameStreet += rows.filter((r) => r.text.replace(/\s+/g, '').includes(street)).length
      sameRoad += rows.filter((r) => hasSameRoad(r.text, want)).length
      for (const r of rows) if (isSameSearchAddress(r.text, want)) found.push(frame.locator(`[data-sj-row="${r.ref}"]`))
    }
    return found.length ? found : null
  })
  if (!hits) throw new KbFormStopError(`주소 검색 결과에서 같은 주소를 찾지 못했습니다(보이는 결과 ${shown}개 · 길 이름이 같은 줄 ${sameStreet}개 · 번호까지 같은 줄 ${sameRoad}개). 주소 칸: ${(await readArea(box)).fields || '없음'}`)
  if (hits.length > 1) throw new KbFormStopError(`주소 후보가 ${hits.length}개라 고르지 않았습니다. 직접 골라 주세요`)
  // 줄 전체보다 주소 글자를 누른다 — 줄 가운데가 빈 곳일 수 있다.
  const words = hits[0].getByText(want.road.split(' ').slice(-1)[0]).first()
  await ((await words.count()) ? words : hits[0]).click({ timeout: 5000 })
  await args.settle()

  const after = await until(5000, async () => {
    const area = await readArea(box)
    return area.zip ? area : null
  })
  if (!after) throw new KbFormStopError(`주소를 골랐지만 화면에 들어가지 않았습니다. 주소 칸: ${(await readArea(box).catch(() => null))?.fields || '없음'}`)
  if (want.detail) {
    if (after.details.length !== 1) throw new KbFormStopError(`동·호수를 넣을 칸을 정하지 못했습니다. 주소 칸: ${after.fields || '없음'}`)
    const detail = search.frame.locator(`[id="${after.details[0]}"]`)
    await detail.fill(want.detail)
    await detail.blur()
  }
  return 'filled'
}

/** 직업 창의 줄마다 칸 글자를 읽는다. 두 번 읽어 같을 때(다 그려졌을 때)만 돌려준다. */
async function readJobRows(popup: Page, timeoutMs: number): Promise<{ frame: Frame; ref: number; cells: string[] }[]> {
  let last = ''
  return (
    (await until(timeoutMs, async () => {
      const rows: { frame: Frame; ref: number; cells: string[] }[] = []
      for (const frame of popup.frames()) {
        for (const r of await markRows(frame).catch(() => [])) {
          const cells = r.text.split(/[\t\n]+/).map((t) => t.trim()).filter(Boolean)
          if (await frame.locator(`[data-sj-row="${r.ref}"] td`).count().catch(() => 0)) rows.push({ frame, ref: r.ref, cells })
        }
      }
      const now = JSON.stringify(rows.map((r) => r.cells))
      const steady = rows.length > 0 && now === last
      last = now
      return steady ? rows : null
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
}): Promise<'filled' | 'kept'> {
  const input = (await until(4000, () => visibleIn(args.frames(), JOB_INPUT)))?.locator
  if (!input) throw new KbFormStopError('직업 칸을 찾지 못했습니다')
  if ((await input.inputValue()).trim()) return 'kept'
  const job = normalizeJob(args.job)
  if (!job) throw new KbFormStopError('고객 직업이 비어 있습니다. SJ 고객 정보에 직업을 적어 주세요')
  const saved = normalizeJob(args.insurerJob)
  const want = saved || job

  const candidates: string[] = []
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
      const rows = await readJobRows(popup, 12_000)
      const same = rows.filter((r) => r.cells.some((c) => sameJobName(c, want)))
      if (same.length === 1) {
        const cell = same[0].frame.locator(`[data-sj-row="${same[0].ref}"] td`)
        const at = await cell.evaluateAll((els, w) => els.findIndex((e) => ((e as HTMLElement).innerText ?? '').replace(/\s+/g, '') === w), want.replace(/\s+/g, ''))
        await cell.nth(Math.max(at, 0)).click({ timeout: 5000 })
        const ok = await until(3000, () => visibleIn(popup.frames(), 'button:text-is("확인"), a:text-is("확인"), input[type="button"][value="확인"]'))
        if (!popup.isClosed() && !ok) throw new KbFormStopError('직업 창에서 [확인] 단추를 찾지 못했습니다')
        await ok?.locator.click({ timeout: 5000 }).catch((e) => {
          if (!popup.isClosed()) throw e
        })
        await until(8000, async () => (popup.isClosed() ? true : null))
        if (!popup.isClosed()) throw new KbFormStopError('직업을 골랐지만 직업 창이 닫히지 않았습니다')
        await args.settle()
        // 닫힌 뒤에도 적어 둔 검색어만 남아 있으면 골라진 것이 아니다.
        const value = (await input.inputValue()).trim()
        if (!value || (sameJobName(value, term) && !sameJobName(term, want))) throw new KbFormStopError('직업을 골랐지만 화면에 들어가지 않았습니다')
        return 'filled'
      }
      if (same.length > 1) throw new KbFormStopError(`KB 직업 '${want}'이(가) ${same.length}줄이라 고르지 않았습니다`)
      for (const r of rows) {
        const name = r.cells.filter((c) => /[가-힣]{2,}/.test(c)).sort((a, b) => a.length - b.length)[0]
        if (name && name.length <= 30) candidates.push(name)
      }
    } finally {
      if (!popup.isClosed()) await popup.close().catch(() => undefined)
    }
  }
  const list = kbJobCandidatesText(candidates)
  throw new KbFormStopError(`직업 '${job}'과(와) 똑같은 KB 직업이 없습니다. SJ에서 KB 직업 이름을 골라 주세요${list ? `. ${list}` : ''}`)
}
