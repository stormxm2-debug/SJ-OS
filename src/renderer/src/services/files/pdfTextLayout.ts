/**
 * PDF 양식 텍스트 배치 — 줄바꿈·긴 문장이 칸을 넘거나 다음 줄을 침범하지 않도록
 * 글자 크기 축소 · 자동 줄바꿈 · 말줄임을 계산하는 순수 모듈(폰트·DOM 의존 없음).
 *
 * - 한 줄짜리 양식 칸(기본 maxLines=1): 개행(\r\n·\r·\n)을 공백으로 합치고,
 *   정해진 폭(maxWidth) 안에 들어오도록 글자 크기를 줄인다. 최소 크기에서도 넘치면 끝을 '…'로 자른다.
 * - 여러 줄을 허용한 칸(maxLines>=2): 개행을 보존하고 폭에 맞춰 줄을 나눈다.
 *   줄 수가 maxLines를 넘으면 글자 크기를 줄이고, 그래도 넘치면 마지막 줄을 '…'로 자른다.
 * - 측정 함수(measure)는 주입받는다 — fillPdf 는 pdf-lib 폰트의 widthOfTextAtSize 를 넘긴다.
 */

export type MeasureText = (text: string, size: number) => number

export interface FitClaimTextOptions {
  /** 기본 글자 크기(pt) */
  fontSize: number
  /** 한 줄이 넘으면 안 되는 폭(pt) */
  maxWidth: number
  /** 최대 줄 수(기본 1 — 한 줄 양식 칸) */
  maxLines?: number
  /**
   * 여러 줄 칸에서 글자 블록 전체(첫 줄 위 ~ 마지막 줄 아래)가 넘지 않아야 할 높이(pt).
   * 없으면 높이 제한 없음. 줄이 2줄 이상이거나 글자가 칸 높이보다 클 때 글자 크기를 줄인다.
   */
  maxHeight?: number
  /** 줄이 줄일 수 있는 최소 글자 크기(pt, 기본 5) */
  minFontSize?: number
  /** 줄 간격 배수(기본 1.2) */
  lineHeightFactor?: number
  measure: MeasureText
}

export interface FittedClaimText {
  lines: string[]
  /** 실제로 그릴 글자 크기(pt) */
  size: number
  /** 줄 간격(pt) — 첫 줄 기준선에서 다음 줄 기준선까지 */
  lineHeight: number
  /** 기본 크기보다 작아졌는지 */
  shrunk: boolean
  /** 최소 크기에서도 넘쳐 '…'로 잘랐는지 */
  truncated: boolean
}

const SIZE_STEP = 0.25

/** 개행·탭·연속 공백을 정리하고 빈 줄을 뺀 단락 목록으로 만든다. */
export function splitClaimParagraphs(raw: string): string[] {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
}

/** 폭 안에 들어오는 가장 긴 앞부분 길이(글자 수)를 이진 탐색으로 찾는다. */
function fittingPrefixLength(text: string, maxWidth: number, measure: (t: string) => number): number {
  let lo = 1
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(text.slice(0, mid)) <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** 단락 하나를 maxWidth 폭에 맞춰 줄로 나눈다(공백 우선, 없으면 글자 단위). */
export function wrapClaimLine(text: string, maxWidth: number, measure: (t: string) => number): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > 0) {
    if (measure(rest) <= maxWidth) {
      out.push(rest)
      break
    }
    let take = fittingPrefixLength(rest, maxWidth, measure)
    const space = rest.lastIndexOf(' ', take)
    if (space > 0 && space >= Math.floor(take * 0.5)) take = space
    const piece = rest.slice(0, take).trimEnd()
    if (piece) out.push(piece)
    rest = rest.slice(take).trimStart()
  }
  return out
}

/** 최소 크기에서도 넘치는 한 줄을 '…'가 포함된 폭 안의 문자열로 자른다. */
function truncateWithEllipsis(text: string, maxWidth: number, measure: (t: string) => number): string {
  const ELLIPSIS = '…'
  let cut = text
  while (cut.length > 0 && measure(cut.replace(/\s+$/, '') + ELLIPSIS) > maxWidth) {
    cut = cut.slice(0, -1)
  }
  return cut.replace(/\s+$/, '') + ELLIPSIS
}

/**
 * 텍스트를 양식 칸 폭 안에 맞춘다.
 * 반환된 lines 를 위에서부터 lineHeight 간격으로 그리면 칸 밖으로 넘치지 않는다.
 */
export function fitClaimText(raw: string, opts: FitClaimTextOptions): FittedClaimText {
  const base = Math.max(1, opts.fontSize)
  const maxWidth = Math.max(1, opts.maxWidth)
  const maxLines = Math.max(1, Math.floor(opts.maxLines ?? 1))
  const minSize = Math.max(1, Math.min(base, opts.minFontSize ?? 5))
  const lhFactor = opts.lineHeightFactor ?? 1.2
  const paragraphs = splitClaimParagraphs(raw)

  if (paragraphs.length === 0) {
    return { lines: [], size: base, lineHeight: base * lhFactor, shrunk: false, truncated: false }
  }

  if (maxLines === 1) {
    // 한 줄 칸 — 개행은 공백으로 합치고 폭에 맞게 글자 크기를 줄인다.
    const single = paragraphs.join(' ')
    let size = base
    while (size > minSize && opts.measure(single, size) > maxWidth) {
      size = Math.max(minSize, Number((size - SIZE_STEP).toFixed(2)))
    }
    let out = single
    let truncated = false
    if (opts.measure(out, size) > maxWidth) {
      truncated = true
      out = truncateWithEllipsis(single, maxWidth, (t) => opts.measure(t, size))
    }
    return { lines: [out], size, lineHeight: size * lhFactor, shrunk: size < base, truncated }
  }

  // 여러 줄 칸 — 개행을 보존하고 폭에 맞춰 줄을 나눈 뒤 줄 수·높이 안에 들어오게 크기를 줄인다.
  const maxHeight = opts.maxHeight !== undefined ? Math.max(1, opts.maxHeight) : undefined
  let size = base
  let lines: string[] = []
  for (;;) {
    lines = paragraphs.flatMap((p) => wrapClaimLine(p, maxWidth, (t) => opts.measure(t, size)))
    const blockHeight = size + Math.max(0, lines.length - 1) * size * lhFactor
    const tooTall = maxHeight !== undefined && blockHeight > maxHeight
    if ((lines.length <= maxLines && !tooTall) || size <= minSize) break
    size = Math.max(minSize, Number((size - SIZE_STEP).toFixed(2)))
  }
  let truncated = false
  if (lines.length > maxLines) {
    truncated = true
    lines = lines.slice(0, maxLines)
    const last = lines[maxLines - 1]
    lines[maxLines - 1] = truncateWithEllipsis(last, maxWidth, (t) => opts.measure(t, size))
  }
  return { lines, size, lineHeight: size * lhFactor, shrunk: size < base, truncated }
}
