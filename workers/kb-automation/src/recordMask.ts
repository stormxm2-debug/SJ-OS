/**
 * 화면 기록(playwright codegen)에서 개인정보를 가린다 — 붙여 넣어도 되는 글을 만드는 순수 함수.
 *
 * 가리는 것: 입력한 값 전부 · 적어 준 이름(가운데를 *로 가린 모양 포함) · 입력값과 같은 글자 ·
 *           5자리 이상 숫자(주민번호·전화·생년월일·금액) · 이메일 · 주소의 ? 뒤 · 한 글자 단추(보안 자판)
 * 남기는 것: 버튼·칸의 위치(셀렉터)와 누른 순서. `#id_1234567` 처럼 칸 이름에 붙은 숫자는 위치라서 남긴다.
 */

const STR = String.raw`'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|` + '`(?:\\\\.|[^`\\\\])*`'
const STAR = '[*＊●○•]'
const TYPED = new RegExp(String.raw`(\.(?:fill|type|pressSequentially|setInputFiles)\(\s*)(${STR}|\[[^\]]*\])`, 'g')
/** 위치(css)를 적는 글자 — 여기서는 칸 이름에 붙은 숫자를 남긴다 */
const SELECTOR = new RegExp(String.raw`(\b(?:locator|frameLocator)\(\s*)(${STR})`, 'g')
const ONE_CHAR = new RegExp(String.raw`(\bgetBy(?:Text|AltText|Label|Title)\(\s*|\bname:\s*)(['"\x60])[0-9A-Za-z]\2`, 'g')

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const HANGUL = /[가-힣]/

function hideWordPattern(word: string): RegExp {
  const chars = [...word]
  // 사람 이름: 띄어 쓴 것과 가운데·끝을 *로 가린 것도 같은 이름으로 본다
  if (/^[가-힣]{2,5}$/.test(word)) {
    return new RegExp(chars.map((c, i) => (i === 0 ? c : `(?:${c}|${STAR})`)).join(String.raw`\s*`), 'g')
  }
  return new RegExp(escapeRe(word), 'gi')
}

function maskText(text: string, hide: readonly RegExp[], inSelector: boolean): string {
  let out = text.replace(/(https?:\/\/[^\s'"`?#]+)[?#][^\s'"`]*/g, '$1?(가림)')
  out = out.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '(이메일)')
  for (const re of hide) out = out.replace(re, '(이름)')
  out = out.replace(/\d{2,4}\s*년\s*\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?/g, '(날짜)')
  // 정규식 글자(\. \-)로 적힌 것까지 본다
  const sep = String.raw`\\?[-./,\s]\s?`
  const star = STAR.slice(1, -1)
  const rrn = new RegExp(String.raw`\d{6}(?:${sep})?[\d${star}][\d${star}]{6}`, 'g')
  const phone = new RegExp(String.raw`01\d(?:${sep})?[\d${star}]{3,4}(?:${sep})?[\d${star}]{4}`, 'g')
  out = out.replace(rrn, '(숫자)').replace(phone, '(숫자)')
  const run = new RegExp(String.raw`${inSelector ? String.raw`(?<![A-Za-z_\d-])` : ''}\d(?:(?:${sep})?[\d${star}])+`, 'g')
  return out.replace(run, (m) => ((m.match(new RegExp(`[\\d${star}]`, 'g')) ?? []).length >= 5 ? '(숫자)' : m))
}

function unquote(literal: string): string {
  return literal.slice(1, -1).replace(/\\(.)/g, '$1')
}

/** 입력값 자리에 남기는 표시 — 숫자면 자릿수만 남겨 어느 칸인지 알 수 있게 한다. */
function typedPlaceholder(value: string): string {
  const digits = value.replace(/[-.\s]/g, '')
  return /^\d+$/.test(digits) ? `(숫자 ${digits.length}자리)` : '(글자)'
}

export function maskRecording(code: string, opts: { hide: readonly string[] }): string {
  const words = new Set(opts.hide.map((w) => w.trim()).filter((w) => w.length >= 2))
  const typed = code.replace(TYPED, (_m, head: string, arg: string) => {
    if (arg.startsWith('[')) return `${head}'(글자)'`
    const value = unquote(arg)
    // 입력한 글자가 다른 줄(목록에서 고른 이름 등)에 다시 나오면 거기도 가린다
    const trimmed = value.trim()
    if (trimmed.length >= 4 || (HANGUL.test(trimmed) && trimmed.length >= 2)) words.add(trimmed)
    return `${head}'${typedPlaceholder(value)}'`
  })
  const hide = [...words].sort((a, b) => b.length - a.length).map(hideWordPattern)

  let out = ''
  let last = 0
  for (const m of typed.matchAll(SELECTOR)) {
    const start = m.index + m[1].length
    out += maskText(typed.slice(last, start), hide, false) + maskText(m[2], hide, true)
    last = start + m[2].length
  }
  out += maskText(typed.slice(last), hide, false)
  return out
    .replace(ONE_CHAR, '$1$2(한 글자)$2')
    .replace(/(['"`])(?:19|20)\d{2}\1/g, '$1(연도)$1')
}

/** 기록에 실제로 누르거나 입력한 것이 있는지 — 창만 열었다 닫은 경우를 걸러낸다. */
export function hasRecordedActions(code: string): boolean {
  return /\.(?:click|dblclick|fill|press|check|selectOption|pressSequentially)\(/.test(code)
}
