import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 만 14세 미만 동의서의 칸 배치가 어른 동의서와 같은지 확인한다.
 *
 * 체크·서명은 어른 동의서에서 잰 자리에 찍는다. 아이용 양식의 배치가 다르면 본인 서명이 법정대리인 칸에 들어간 채
 * 팩스가 나갈 수 있으므로, 이미 보낸 동의서와 글자 위치를 견줘 같을 때만 채운다. 읽지 못하면 다른 것으로 본다.
 */
export interface LayoutLabel {
  page: number
  /** 쪽 왼쪽 위를 0 으로 본 위치(0~1) */
  x: number
  y: number
  text: string
}

export interface ConsentLayout {
  pages: { w: number; h: number }[]
  labels: LayoutLabel[]
}

const NEAR = 0.012
/** 누가 서명하는 칸인지 알려 주는 말 — 이 말이 다르면 위치가 같아도 다른 양식이다 */
const SIGNER_RE = /법정|대리|친권|후견|보호자|부모|자녀|미성년|본인|서명|성명|동의자|계약자|피보험자/

/** 아이 동의서의 본인 서명 칸에 인쇄되어 나오는 말 */
const GUARDIAN_CELL_RE = /법정대리인란에서명/

/** 서명·작성일·체크 칸이 있는 줄만 견준다 */
function inBand(label: LayoutLabel, slots: readonly { page: number; yf: number; kind?: string; heightF?: number }[]): boolean {
  return slots.some((s) => s.page === label.page && label.y >= s.yf - 0.03 && label.y <= s.yf + (s.heightF ?? 0) + 0.03)
}

export function compareConsentLayout(
  child: ConsentLayout,
  adult: ConsentLayout,
  slots: readonly { page: number; yf: number; kind?: string; heightF?: number }[]
): string[] {
  const diff: string[] = []
  if (child.pages.length !== adult.pages.length) diff.push(`쪽수 ${adult.pages.length}→${child.pages.length}`)
  child.pages.forEach((p, i) => {
    const a = adult.pages[i]
    if (a && (Math.abs(a.w - p.w) > 2 || Math.abs(a.h - p.h) > 2)) diff.push(`${i + 1}쪽 크기`)
  })
  const mine = child.labels.filter((l) => inBand(l, slots))
  const theirs = adult.labels.filter((l) => inBand(l, slots))
  const signPage = slots.find((s) => s.kind === 'signature')?.page
  if (!theirs.length || !mine.some((l) => l.page === signPage && SIGNER_RE.test(l.text))) return [...diff, '서명 칸 글자를 읽지 못함']
  const check = (from: LayoutLabel[], to: LayoutLabel[], word: string): void => {
    for (const l of from) {
      const near = to.filter((t) => t.page === l.page && Math.abs(t.y - l.y) <= NEAR && Math.abs(t.x - l.x) <= NEAR)
      if (near.some((t) => t.text === l.text)) continue
      // 같은 자리에 글자만 다르면 이름처럼 고객마다 바뀌는 값이다.
      if (near.length && !SIGNER_RE.test(l.text) && !near.some((t) => SIGNER_RE.test(t.text))) continue
      diff.push(`${l.page + 1}쪽 ${word} (${l.x.toFixed(2)},${l.y.toFixed(2)}) ${l.text.slice(0, 30)}`)
    }
  }
  check(mine, theirs, '새 글자')
  check(theirs, mine, '없어진 글자')
  return diff
}

export async function readConsentLayout(bytes: Uint8Array): Promise<ConsentLayout> {
  // 이름을 변수로 넘겨 묶음에 넣지 않는다 — 없거나 못 읽으면 부르는 쪽이 팩스를 멈춘다.
  const name = 'pdfjs-dist/legacy/build/pdf.mjs'
  const pdfjs = (await import(name)) as {
    getDocument(o: object): { promise: Promise<any>; destroy(): Promise<void> }
  }
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 })
  try {
    const doc = await task.promise
    const layout: ConsentLayout = { pages: [], labels: [] }
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n)
      const { width: w, height: h } = page.getViewport({ scale: 1 })
      layout.pages.push({ w, h })
      const items = ((await page.getTextContent()).items as { str?: string; transform: number[]; width: number }[])
        .map((i) => ({ text: String(i.str ?? '').replace(/\s+/g, ''), x: i.transform[4] / w, y: 1 - i.transform[5] / h, end: (i.transform[4] + i.width) / w }))
        // 우리가 찍은 작성일처럼 숫자만 있는 글자는 배치를 견주는 데 쓰지 않는다.
        .filter((i) => /[가-힣A-Za-z]/.test(i.text))
        .sort((a, b) => (Math.abs(a.y - b.y) > 0.004 ? a.y - b.y : a.x - b.x))
      let last: (LayoutLabel & { end: number }) | null = null
      for (const i of items) {
        if (last && Math.abs(last.y - i.y) <= 0.004 && i.x - last.end < 0.008 && i.x >= last.x) {
          last.text += i.text
          last.end = i.end
          continue
        }
        last = { page: n - 1, x: i.x, y: i.y, text: i.text, end: i.end }
        layout.labels.push(last)
      }
    }
    return layout
  } finally {
    await task.destroy().catch(() => undefined)
  }
}

/** 이미 만들어 보낸 동의서 가운데 가장 최근 것과 견준다. 다르거나 확인할 수 없으면 이유를, 같으면 빈 목록을 준다. */
export async function checkConsentLayout(args: {
  rawPath: string
  outDir: string
  insurerName: string
  slots: readonly { page: number; yf: number; kind?: string; heightF?: number }[]
}): Promise<string[]> {
  try {
    const prefix = `${args.insurerName}고객등록동의서_`
    const saved = readdirSync(args.outDir)
      .filter((n) => n.startsWith(prefix) && /_\d{8}_\d{6}\.pdf$/.test(n))
      .map((n) => join(args.outDir, n))
      .map((path) => ({ path, at: statSync(path).mtimeMs }))
      .sort((a, b) => b.at - a.at)
      .slice(0, 20)
    const child = await readConsentLayout(new Uint8Array(readFileSync(args.rawPath)))
    for (const { path } of saved) {
      const adult = await readConsentLayout(new Uint8Array(readFileSync(path)))
      // 앞서 보낸 아이 동의서는 건너뛴다
      if (!adult.labels.some((l) => GUARDIAN_CELL_RE.test(l.text))) return compareConsentLayout(child, adult, args.slots)
    }
    return ['견줄 어른 동의서가 없음']
  } catch (e) {
    return [`동의서 글자를 읽지 못함(${e instanceof Error ? e.message.slice(0, 80) : '알 수 없음'})`]
  }
}

/**
 * 아이 동의서가 알던 모양인지 — 어른 동의서와 같고, 본인 서명 칸에 '법정대리인란에 서명'만 더 인쇄돼 있어야 한다.
 * 그 말이 없거나 다른 것이 다르면 이유를 준다(부모 서명을 엉뚱한 칸에 찍지 않는다).
 */
export async function checkChildConsentLayout(args: Parameters<typeof checkConsentLayout>[0]): Promise<string[]> {
  const diff = await checkConsentLayout(args)
  const known = diff.filter((d) => /^\d+쪽 새 글자 \S+ 법정대리인란에서명$/.test(d))
  const rest = diff.filter((d) => !known.includes(d))
  return known.length === 1 ? rest : [...rest, '본인 서명 칸에서 [법정대리인란에 서명]을 찾지 못함']
}
