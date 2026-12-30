import type { Frame } from 'playwright'

/**
 * 막힌 화면의 '모양'만 적은 보고 — 칸 이름(id)·종류·위치와 화면 안내에 쓰는 말만 남긴다.
 *
 * ⚠ 고객 정보는 넣지 않는다: 아는 안내말이 아닌 글자는 모두 ㅁ, 숫자는 9 로 바꾸고, 입력값은 길이만 적는다.
 */
const WORDS =
  '도로명주소|지번주소|우편번호|상세주소|나머지주소|검색결과|통합검색|주소|도로명|지번|상세|검색|결과|조회|입력|선택|적용|확인|취소|닫기|저장|등록|완료|아니오|아니요|없습니다|않았습니다|않습니다|되었습니다|됩니다|합니다|하세요|하십시오|하시겠습니까|해주세요|바랍니다|건물명|건물번호|시도|시군구|읍면동|직업|코드|고객|이름|성명|휴대폰|전화번호|번호|이메일|필수|안내|오류|다시|경로|자택|직장|회사|전체|정보|동의|승인|대기|처리|가입|설계|이전|다음|목록|건수|총|기본|변환|정제|표준화'
const KEEP = new RegExp(WORDS, 'g')

/** 안내말이 아닌 글자는 가린다. 찾던 길 이름은 ★ 로 바꿔 '있었다'는 것만 남긴다. */
export function maskShape(text: string, street = ''): string {
  let t = text.replace(/\s+/g, ' ').trim()
  if (street) t = t.split(street).join('★')
  return t
    .split(/([^가-힣A-Za-z0-9★]+)/)
    .map((w) => {
      const n = w.replace(/\d/g, '9')
      if (!/[가-힣A-Za-z]/.test(n)) return n
      const rest = n.replace(KEEP, '').replace(/[9★]/g, '')
      // 안내말에 조사 한 글자쯤 붙은 것까지만 그대로 둔다.
      return rest.length <= 1 && KEEP.test(n) ? n : n.replace(/[가-힣A-Za-z]/g, 'ㅁ')
    })
    .join('')
    .slice(0, 60)
}

interface Shape {
  depth: number
  mark: string
  text: string
  title: string
}

/** 보이는 칸·단추·글을 위에서부터 읽는다. 고객등록 창이 있으면 그 창과, 그 밖에 떠 있는 창만 본다. */
function readShapes(frame: Frame, limit: number): Promise<Shape[]> {
  return frame.evaluate((max) => {
    const out: Shape[] = []
    const shown = (e: Element): boolean => e.getClientRects().length > 0
    const own = (e: Element): string =>
      Array.from(e.childNodes)
        .filter((c) => c.nodeType === 3)
        .map((c) => c.textContent ?? '')
        .join(' ')
        .trim()
    const walk = (e: Element, depth: number): void => {
      if (out.length >= max || /^(SCRIPT|STYLE|OPTION|NOSCRIPT|SVG|PATH)$/i.test(e.tagName)) return
      const visible = shown(e)
      if (visible) {
        const tag = e.tagName.toLowerCase()
        const text = own(e)
        const field = /^(input|select|textarea|button|a|img|iframe)$/.test(tag)
        if (field || text) {
          const r = e.getBoundingClientRect()
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          const covered = top && !e.contains(top) && !top.contains(e) ? ` 가림:${(top.id || top.className || top.tagName).toString().slice(-40)}` : ''
          const i = e as HTMLInputElement
          const state = tag === 'input' ? `[${i.type}${i.readOnly ? ' 읽기전용' : ''}${i.disabled ? ' 막힘' : ''} 값${i.value.length}]` : ''
          const cls = (e.getAttribute('class') ?? '').split(/\s+/).slice(0, 3).join('.')
          out.push({
            depth: Math.min(depth, 30),
            mark: `${tag}#${e.id.slice(-46)}.${cls.slice(0, 50)}${state} @${Math.round(r.left)},${Math.round(r.top)}${covered}`,
            text,
            title: i.placeholder || e.getAttribute('title') || e.getAttribute('alt') || ''
          })
        }
      }
      for (const c of Array.from(e.children)) walk(c, depth + 1)
    }
    // 고객등록 창 전체(그 창의 칸을 모두 품은 가장 작은 상자)와, 검색 뒤 새로 나타난 것을 본다.
    const parts = Array.from(document.querySelectorAll('[id*="POPUP_CU01_0005P"]')).filter(shown)
    let form: Element | null = parts[0] ?? null
    while (form && !parts.every((p) => form?.contains(p))) form = form.parentElement
    const seen = (window as unknown as { __sjSeen?: Map<Element, string> }).__sjSeen
    const fresh = seen ? Array.from(document.querySelectorAll('body *')).filter((e) => shown(e) && !seen.has(e) && !form?.contains(e)) : []
    for (const e of fresh.filter((e) => !fresh.some((x) => x !== e && x.contains(e)))) walk(e, 0)
    walk(form ?? document.body, 0)
    return out
  }, limit)
}

export async function describeScreen(frames: Frame[], street = ''): Promise<string> {
  const parts: string[] = []
  for (const [n, frame] of frames.entries()) {
    const shapes = await readShapes(frame, 260).catch(() => [])
    if (shapes.length === 0) continue
    parts.push(`## 틀 ${n} ${maskShape(frame.name())}`)
    for (const s of shapes) parts.push(`${s.depth} ${s.mark}${s.text ? ` "${maskShape(s.text, street)}"` : ''}${s.title ? ` (${maskShape(s.title, street)})` : ''}`)
  }
  return parts.join('\n').slice(0, 24_000)
}
