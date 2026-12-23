/**
 * KB손해보험(KB스마트비서 GA전용) 고객등록 — 자동 입력 공용 계약 + 순수 로직.
 *
 * 이 파일은 Electron 메인(Node) · preload · 렌더러(React) · 단위 테스트가 함께 import 하며
 * **Node/DOM 의존성이 없다.** (페이지에 주입되는 함수 2개만 예외적으로 브라우저 전역을
 * `globalThis` 로 읽는다 — Electron 메인이 `toString()` 으로 직렬화해 KB 전산 창의 각 프레임에
 * `executeJavaScript` 로 주입하기 때문에, 함수 몸통은 **자기완결**이어야 한다.)
 *
 * ── 절대 규칙 (깨지면 안 됨) ─────────────────────────────────────────────
 *  1) 주민등록번호 뒷자리·포털 비밀번호는 **메모리 전용** — 로그·파일·DB·localStorage 기록 0%.
 *     (페이지 주입 스크립트는 저장소·네트워크 API를 아예 쓰지 않는다 — 테스트로 강제)
 *  2) **최종 [저장/등록/제출] 버튼은 절대 자동 클릭하지 않는다.** 입력칸만 채운다.
 *     (설계사가 화면을 눈으로 확인한 뒤 직접 클릭한다)
 *  3) 실제 KB 고객등록 화면의 DOM 셀렉터는 로그인·MiAgent·등록PC 확인 뒤에만 보이므로 여기서
 *     추측하지 않는다. **kb-selectors.json(1회 추출) 우선 → 라벨 기반 매칭** 순으로 채운다.
 */

export const KB_INSURER_NAME = 'KB손해보험'
export const KB_PORTAL_URL = 'https://nsales.kbinsure.co.kr/eus/ch/ch_index.jsp'
export const KB_PORTAL_ORIGIN = 'https://nsales.kbinsure.co.kr'

/** 자동 입력이 다루는 논리 필드. */
export type KbFieldKey =
  | 'name'
  | 'rrnFront'
  | 'rrnBack'
  | 'rrnFull'
  | 'phone'
  | 'phone1'
  | 'phone2'
  | 'phone3'
  | 'zip'
  | 'address'
  | 'addressDetail'
  | 'email'
  | 'emailId'
  | 'emailDomain'
  | 'consent'

export const KB_FIELD_KEYS: KbFieldKey[] = [
  'name',
  'rrnFront',
  'rrnBack',
  'rrnFull',
  'phone',
  'phone1',
  'phone2',
  'phone3',
  'zip',
  'address',
  'addressDetail',
  'email',
  'emailId',
  'emailDomain',
  'consent'
]

/** 보고서·화면에 보여 줄 필드 이름 (값이 아니라 '어떤 칸을 채웠는지'만). */
export const KB_FIELD_LABEL: Record<KbFieldKey, string> = {
  name: '성명',
  rrnFront: '주민등록번호 앞 6자리',
  rrnBack: '주민등록번호 뒤 7자리',
  rrnFull: '주민등록번호 13자리',
  phone: '휴대폰 번호',
  phone1: '휴대폰 앞자리',
  phone2: '휴대폰 가운데',
  phone3: '휴대폰 뒷자리',
  zip: '우편번호',
  address: '주소',
  addressDetail: '상세주소',
  email: '이메일',
  emailId: '이메일 아이디',
  emailDomain: '이메일 도메인',
  consent: '동의 체크'
}

/**
 * 자동 입력에 쓰는 고객 값 — **메모리 전용**. 어디에도 저장/직렬화하지 않는다.
 * (IPC로 렌더러 → 메인으로 한 번 넘어갈 뿐이다)
 */
export interface KbCustomerPayload {
  name?: string
  rrn?: string
  phone?: string
  zip?: string
  address?: string
  addressDetail?: string
  email?: string
}

export interface KbFillOptions {
  /** 동의 체크박스도 자동으로 체크할지 (기본 true) */
  fillConsent?: boolean
  /** 이미 값이 들어 있는 칸도 덮어쓸지 (기본 false — 빈 칸만 채운다) */
  overwrite?: boolean
}

/** 1회 추출(inspect)로 만든 실제 셀렉터 파일 — 라벨 매칭보다 우선 적용된다. */
export interface KbSelectorsConfig {
  version: 1
  insurer: 'KB손해보험'
  portalUrl?: string
  updatedAt?: string
  fields: Partial<Record<KbFieldKey, string[]>>
  /** 추출 당시 프레임 주소(쿼리·해시 제거) — 참고용 */
  frames?: string[]
  notes?: string
}

export function emptyKbSelectorsConfig(): KbSelectorsConfig {
  return { version: 1, insurer: 'KB손해보험', portalUrl: KB_PORTAL_URL, fields: {} }
}

/** 필드 구조 설명 — 값(value) 필드는 아예 갖지 않는다. */
export interface KbFieldDescriptor {
  tag: string
  type?: string
  name?: string
  id?: string
  placeholder?: string
  ariaLabel?: string
  title?: string
  label?: string
  autoComplete?: string
  maxLength?: number
  required?: boolean
  visible?: boolean
  disabled?: boolean
  readOnly?: boolean
}

/** inspect(추출) 결과 1행 — 구조만. 개인정보 값은 포함되지 않는다. */
export interface KbExtractedField extends KbFieldDescriptor {
  frame?: string
  frameUrl?: string
  /** 추출 스크립트가 돌려주는 소문자 속성명 (autoComplete 와 동일 값) */
  autocomplete?: string
}

/** 페이지 안에서 채운 결과 1건 — 라벨/키만, **값 없음**. */
export interface KbPageFillItem {
  key: string
  label: string
  tag: string
  type?: string
  source: 'config' | 'label'
}

export interface KbPageFillSkip {
  key: string
  label: string
  reason: string
}

export interface KbPageFillResult {
  frameUrl: string
  filled: KbPageFillItem[]
  skipped: KbPageFillSkip[]
  blocked: { key: string; selector: string; reason: string }[]
  notes: string[]
}

export interface KbExtractPageResult {
  frameUrl: string
  fields: KbExtractedField[]
  notes: string[]
}

// ===========================================================================
// 1. 값 준비 (순수) — 주민번호 앞/뒤 분리 · 휴대폰 분리 · 우편번호 추출
// ===========================================================================

export function digitsOnly(v: unknown): string {
  return String(v ?? '').replace(/[^0-9]/g, '')
}

/** 주민등록번호 13자리 → 앞 6 / 뒤 7. 13자리가 아니면(마스킹·자리수 부족) null. */
export function splitRrn(rrn: unknown): { front: string; back: string } | null {
  const digits = digitsOnly(rrn)
  if (digits.length !== 13) return null
  return { front: digits.slice(0, 6), back: digits.slice(6) }
}

/** 휴대폰/전화 → 숫자만 + 분리(3칸 폼용). 9자리 미만이면 null. */
export function splitPhone(phone: unknown): { full: string; parts: [string, string, string] | null } | null {
  const d = digitsOnly(phone)
  if (d.length < 9 || d.length > 11) return null
  if (d.length === 11) return { full: d, parts: [d.slice(0, 3), d.slice(3, 7), d.slice(7)] }
  if (d.length === 10) {
    if (d.slice(0, 2) === '02') return { full: d, parts: [d.slice(0, 2), d.slice(2, 6), d.slice(6)] }
    return { full: d, parts: [d.slice(0, 3), d.slice(3, 6), d.slice(6)] }
  }
  return { full: d, parts: null }
}

/** 주소 앞에 붙은 우편번호 `(12345) 서울…` / `[12345] 서울…` / `12345 서울…` 를 분리. */
export function splitZipFromAddress(address: unknown): { zip: string; address: string } {
  const raw = String(address ?? '').trim()
  if (!raw) return { zip: '', address: '' }
  const m = raw.match(/^[([\s]?(\d{5})[)\]\s]+(.+)$/)
  if (m && m[2] && m[2].trim()) return { zip: m[1], address: m[2].trim() }
  return { zip: '', address: raw }
}

/** 고객 값 → 필드별로 넣을 문자열 맵. (메모리에서만 사용) */
export function buildKbFillValues(
  payload: KbCustomerPayload,
  options?: KbFillOptions
): { values: Partial<Record<KbFieldKey, string>>; missing: string[]; warnings: string[] } {
  const p = payload || {}
  const values: Partial<Record<KbFieldKey, string>> = {}
  const missing: string[] = []
  const warnings: string[] = []

  const name = String(p.name ?? '').trim()
  if (name) values.name = name
  else missing.push('성명')

  let rrnDigits = ''
  if (p.rrn != null && String(p.rrn).trim()) {
    const sp = splitRrn(p.rrn)
    if (sp) {
      values.rrnFront = sp.front
      values.rrnBack = sp.back
      values.rrnFull = sp.front + sp.back
    } else {
      warnings.push('주민등록번호가 13자리가 아니어서 자동 입력에서 제외했습니다.')
    }
  } else {
    missing.push('주민등록번호')
  }

  if (p.phone != null && String(p.phone).trim()) {
    const sp = splitPhone(p.phone)
    if (sp) {
      values.phone = sp.full
      if (sp.parts) {
        values.phone1 = sp.parts[0]
        values.phone2 = sp.parts[1]
        values.phone3 = sp.parts[2]
      }
    } else {
      warnings.push('휴대폰 번호 형식을 확인해주세요.')
    }
  } else {
    missing.push('휴대폰')
  }

  let zip = digitsOnly(p.zip)
  let address = String(p.address ?? '').trim()
  if (!zip && address) {
    const sp = splitZipFromAddress(address)
    if (sp.zip) {
      zip = sp.zip
      address = sp.address
    }
  }
  if (zip) values.zip = zip
  if (address) values.address = address
  else missing.push('주소')

  const addressDetail = String(p.addressDetail ?? '').trim()
  if (addressDetail) values.addressDetail = addressDetail

  const email = String(p.email ?? '').trim()
  if (email && email.indexOf('@') > 0) {
    values.email = email
    values.emailId = email.slice(0, email.indexOf('@'))
    values.emailDomain = email.slice(email.indexOf('@') + 1)
  }

  if (!email) missing.push('이메일')

  if (options?.fillConsent !== false) values.consent = 'YES'

  return { values, missing, warnings }
}

// ===========================================================================
// 2. 라벨 기반 매칭 (순수) — kb-selectors.json 이 없거나 빗나간 칸을 라벨로 찾는다
// ===========================================================================

type KbFieldHint = KbFieldKey | 'auto:rrn' | 'auto:phone' | 'auto:email' | null

const NON_TEXT_TYPES = [
  'hidden',
  'submit',
  'button',
  'image',
  'reset',
  'file',
  'password',
  'radio',
  'range',
  'color',
  'date',
  'month',
  'week',
  'time',
  'datetime-local',
  'checkbox'
]

/** 설명(라벨·name·id 등)을 합친 소문자 문자열. */
export function kbDescriptorMeta(desc: KbFieldDescriptor): string {
  return [desc.label, desc.ariaLabel, desc.placeholder, desc.title, desc.name, desc.id, desc.autoComplete]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * 필드 하나의 힌트를 판정한다. (그룹 의존 없는 1차 분류)
 *  - 'auto:rrn' / 'auto:phone' / 'auto:email' 은 같은 그룹 필드 수·maxLength 를 보고
 *    assignKbFieldKeys 가 앞/뒤·분리 칸을 확정한다.
 */
export function hintKbField(desc: KbFieldDescriptor): KbFieldHint {
  const tag = String(desc.tag || '').toLowerCase()
  if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return null
  const type = String(desc.type || (tag === 'input' ? 'text' : tag)).toLowerCase()
  const meta = kbDescriptorMeta(desc)

  if (type === 'checkbox') {
    if (/동의|약관|수집|활용|제공/.test(meta) && !/거부|철회|거절|아니|미동의|동의안함/.test(meta)) return 'consent'
    return null
  }
  if (NON_TEXT_TYPES.indexOf(type) >= 0) return null

  // 주민등록번호 (휴대폰·사업자번호보다 먼저)
  if (/주민(등록)?\s*번호|주민번호|실명(확인)?번호|실명번호|jumin|rrn|resident/.test(meta)) {
    const m = meta.match(/(?:jumin|rrn|주민)[_\- ]?([12])(?![0-9])/)
    if (m) return m[1] === '1' ? 'rrnFront' : 'rrnBack'
    return 'auto:rrn'
  }

  // 휴대폰 — hp1/hp2/hp3, tel1, phone_2 같은 분리 힌트 포함
  if (/휴대폰|핸드폰|휴대전화|연락처|전화|모바일|mobile|phone|cell|tel|hp/.test(meta)) {
    const m = meta.match(/(?:hp|tel|phone|cell|mobile|연락처|전화)[_\- ]?([123])(?![0-9])/)
    if (m) return ('phone' + m[1]) as KbFieldKey
    return 'auto:phone'
  }

  // 우편번호
  if (/우편번호|우편|zip|postal?\s*code|postcode/.test(meta)) return 'zip'

  // 이메일 — '이메일주소'·'emailAddr' 가 주소 규칙에 먼저 먹히지 않게 주소보다 먼저!
  if (/이메일|메일|e-?mail/.test(meta)) {
    const m = meta.match(/(?:email|mail)[_\- ]?([12])(?![0-9])/)
    if (m) return m[1] === '1' ? 'emailId' : 'emailDomain'
    if (/메일\s*아이디|이메일\s*아이디|(?:email|mail)[_\-\s]?id/.test(meta)) return 'emailId'
    if (/도메인|domain/.test(meta)) return 'emailDomain'
    return 'auto:email'
  }

  // 주소
  if (/주소|addr|address/.test(meta)) {
    if (/상세|detail|addr\s*2|address\s*2|_2(?![0-9])/.test(meta)) return 'addressDetail'
    return 'address'
  }

  // 성명 — 영문/한자/사업자/담당자 이름 칸은 제외
  if (/성명|고객명|고객\s*이름|이름|계약자명|가입자명|name([^a-z]|$)|nm([^a-z]|$)/.test(meta)) {
    if (/영문|한자|사업자|법인|회사|상호|담당|설계사|모집|대표|예금주|수취인|은행|계좌/.test(meta)) return null
    return 'name'
  }

  return null
}

function maxLenOf(desc: KbFieldDescriptor): number {
  const n = Number(desc.maxLength ?? 0)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * 필드 목록(DOM 순서)을 받아 각 칸의 논리 키를 확정한다.
 * 분리 입력칸 처리:
 *  - 주민번호 2칸 → maxLength 6/7 단서로 앞/뒤 배정(단서 없으면 순서대로 앞→뒤)
 *  - 주민번호 1칸 → maxLength 6이면 앞만, 7이면 뒤만, 아니면 13자리 한 칸(rrnFull)
 *  - 휴대폰 3칸 → phone1/2/3, 1칸 → phone, 2칸 → 모호하므로 건너뜀(null)
 *  - 이메일 2칸 → emailId/emailDomain, 1칸 → email
 */
export function assignKbFieldKeys(descs: KbFieldDescriptor[]): Array<KbFieldKey | null> {
  const hints: KbFieldHint[] = descs.map((d) => hintKbField(d))
  const keys: Array<KbFieldKey | null> = hints.map((h) => (h && h.indexOf('auto:') !== 0 ? (h as KbFieldKey) : null))

  const groups: Record<'rrn' | 'phone' | 'email', number[]> = { rrn: [], phone: [], email: [] }
  hints.forEach((h, i) => {
    if (h === 'auto:rrn') groups.rrn.push(i)
    else if (h === 'auto:phone') groups.phone.push(i)
    else if (h === 'auto:email') groups.email.push(i)
  })

  // 주민등록번호
  if (groups.rrn.length === 1) {
    const i = groups.rrn[0]
    const ml = maxLenOf(descs[i])
    keys[i] = ml === 6 ? 'rrnFront' : ml === 7 ? 'rrnBack' : 'rrnFull'
  } else if (groups.rrn.length >= 2) {
    const a = groups.rrn[0]
    const b = groups.rrn[1]
    const ma = maxLenOf(descs[a])
    const mb = maxLenOf(descs[b])
    let front = a
    let back = b
    if (mb === 6 && ma !== 6) {
      front = b
      back = a
    } else if (ma === 7 && mb !== 7) {
      front = b
      back = a
    }
    keys[front] = 'rrnFront'
    keys[back] = 'rrnBack'
  }

  // 휴대폰
  if (groups.phone.length === 1) {
    keys[groups.phone[0]] = 'phone'
  } else if (groups.phone.length >= 3) {
    keys[groups.phone[0]] = 'phone1'
    keys[groups.phone[1]] = 'phone2'
    keys[groups.phone[2]] = 'phone3'
  }

  // 이메일
  if (groups.email.length === 1) {
    keys[groups.email[0]] = 'email'
  } else if (groups.email.length >= 2) {
    keys[groups.email[0]] = 'emailId'
    keys[groups.email[1]] = 'emailDomain'
  }

  return keys
}

/** 필드 하나짜리 편의 매칭. */
export function matchKbFieldKey(desc: KbFieldDescriptor): KbFieldKey | null {
  return assignKbFieldKeys([desc])[0] ?? null
}

// ===========================================================================
// 3. 페이지 주입용 자기완결 함수 (toString() 으로 KB 전산 창에 주입)
//    ⚠ 함수 몸통 안에서 바깥 식별자를 참조하지 말 것.
//    ⚠ 저장소·네트워크·콘솔·클릭 API를 쓰지 말 것 (테스트가 소스로 검증).
// ===========================================================================

export function kbAutoRegisterPageFill(
  payload: any,
  options: any,
  config: any,
  _doc?: any
): KbPageFillResult {
  const g: any = typeof globalThis !== 'undefined' ? globalThis : null
  const doc: any = _doc || (g && g.document) || null
  const LABELS: any = {
    name: '성명',
    rrnFront: '주민등록번호 앞 6자리',
    rrnBack: '주민등록번호 뒤 7자리',
    rrnFull: '주민등록번호 13자리',
    phone: '휴대폰 번호',
    phone1: '휴대폰 앞자리',
    phone2: '휴대폰 가운데',
    phone3: '휴대폰 뒷자리',
    zip: '우편번호',
    address: '주소',
    addressDetail: '상세주소',
    email: '이메일',
    emailId: '이메일 아이디',
    emailDomain: '이메일 도메인',
    consent: '동의 체크'
  }
  const result: any = { frameUrl: '', filled: [], skipped: [], blocked: [], notes: [] }
  if (!doc) return result
  try {
    result.frameUrl = String((doc.location && doc.location.href) || '')
  } catch (e) {
    result.frameUrl = ''
  }

  const P: any = payload || {}
  const opt: any = options || {}

  function clean(v: any): string {
    return String(v == null ? '' : v)
      .replace(/\s+/g, ' ')
      .trim()
  }
  function clip(v: any, n: number): string {
    const s = clean(v)
    return s.length > n ? s.slice(0, n) + '…' : s
  }

  // ---- 값 준비 (메모리에서만)
  const values: any = {}
  const name = clean(P.name)
  if (name) values.name = name
  const rrnDigits = String(P.rrn == null ? '' : P.rrn).replace(/[^0-9]/g, '')
  if (rrnDigits.length === 13) {
    values.rrnFront = rrnDigits.slice(0, 6)
    values.rrnBack = rrnDigits.slice(6)
    values.rrnFull = rrnDigits
  }
  const phoneDigits = String(P.phone == null ? '' : P.phone).replace(/[^0-9]/g, '')
  if (phoneDigits.length >= 9 && phoneDigits.length <= 11) {
    values.phone = phoneDigits
    let a = ''
    let b = ''
    let c = ''
    if (phoneDigits.length === 11) {
      a = phoneDigits.slice(0, 3)
      b = phoneDigits.slice(3, 7)
      c = phoneDigits.slice(7)
    } else if (phoneDigits.length === 10) {
      if (phoneDigits.slice(0, 2) === '02') {
        a = phoneDigits.slice(0, 2)
        b = phoneDigits.slice(2, 6)
        c = phoneDigits.slice(6)
      } else {
        a = phoneDigits.slice(0, 3)
        b = phoneDigits.slice(3, 6)
        c = phoneDigits.slice(6)
      }
    }
    if (a && b && c) {
      values.phone1 = a
      values.phone2 = b
      values.phone3 = c
    }
  }
  let zip = String(P.zip == null ? '' : P.zip).replace(/[^0-9]/g, '')
  let address = clean(P.address)
  if (!zip && address) {
    const m = address.match(/^[([\s]?(\d{5})[)\]\s]+(.+)$/)
    if (m && m[2] && m[2].trim()) {
      zip = m[1]
      address = clean(m[2])
    }
  }
  if (zip) values.zip = zip
  if (address) values.address = address
  const addressDetail = clean(P.addressDetail)
  if (addressDetail) values.addressDetail = addressDetail
  const email = clean(P.email)
  if (email && email.indexOf('@') > 0) {
    values.email = email
    values.emailId = email.slice(0, email.indexOf('@'))
    values.emailDomain = email.slice(email.indexOf('@') + 1)
  }
  if (opt.fillConsent !== false) values.consent = 'YES'

  // ---- 필드 수집
  const all: any[] = []
  try {
    const list = doc.querySelectorAll('input, select, textarea')
    for (let i = 0; i < list.length; i++) all.push(list[i])
  } catch (e) {
    return result
  }

  function tagOf(el: any): string {
    return String(el.tagName || '').toLowerCase()
  }
  function attr(el: any, n: string): string {
    try {
      if (el.getAttribute) return String(el.getAttribute(n) || '')
      return String(el[n] || '')
    } catch (e) {
      return ''
    }
  }
  function typeOf(el: any): string {
    const tag = tagOf(el)
    if (tag === 'input') return String(attr(el, 'type') || el.type || 'text').toLowerCase()
    return tag
  }
  function textOf(node: any): string {
    try {
      if (!node) return ''
      if (node.innerText != null) return clip(node.innerText, 80)
      return clip(node.textContent, 80)
    } catch (e) {
      return ''
    }
  }

  function hasControl(node: any): boolean {
    try {
      return !!(node && node.querySelector && node.querySelector('input,select,textarea,button'))
    } catch (e) {
      return true
    }
  }

  // 사람이 읽는 라벨: label[for] · 감싼 label · 표(tr) 앞 칸/같은 칸 글자
  function labelOf(el: any): string {
    const parts: string[] = []
    try {
      const id = String(el.id || '')
      if (id && doc.querySelectorAll) {
        const safe = id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        const ls = doc.querySelectorAll('label[for="' + safe + '"]')
        for (let i = 0; i < ls.length; i++) parts.push(textOf(ls[i]))
      }
      if (el.labels && el.labels.length) {
        for (let i = 0; i < el.labels.length; i++) parts.push(textOf(el.labels[i]))
      }
      let p = el.parentElement
      let d = 0
      while (p && d < 3) {
        if (tagOf(p) === 'label') {
          parts.push(textOf(p))
          break
        }
        p = p.parentElement
        d++
      }
      // 표 구조: 입력이 든 칸(td/th)의 바로 앞 칸 글자, 또는 같은 칸의 글자
      let cell = el.parentElement
      let up = 0
      while (cell && up < 3 && tagOf(cell) !== 'td' && tagOf(cell) !== 'th') {
        cell = cell.parentElement
        up++
      }
      if (cell && (tagOf(cell) === 'td' || tagOf(cell) === 'th')) {
        let prev = cell.previousElementSibling
        let tries = 0
        while (prev && tries < 3) {
          if (textOf(prev) && !hasControl(prev)) break
          prev = prev.previousElementSibling
          tries++
        }
        if (prev && textOf(prev) && textOf(prev).length <= 30) parts.push(textOf(prev))
        const own = clip(cell.textContent, 40)
        if (own && own.length <= 30 && parts.length === 0) parts.push(own)
      }
    } catch (e) {
      /* noop */
    }
    const uniq: string[] = []
    for (let i = 0; i < parts.length; i++) {
      const s = clean(parts[i])
      if (s && uniq.indexOf(s) < 0) uniq.push(s)
    }
    return clip(uniq.join(' '), 80)
  }

  function metaOf(el: any, label: string): string {
    return clean(
      [
        label,
        attr(el, 'aria-label'),
        attr(el, 'placeholder'),
        attr(el, 'title'),
        attr(el, 'name') || String(el.name || ''),
        String(el.id || ''),
        attr(el, 'autocomplete')
      ].join(' ')
    ).toLowerCase()
  }

  function maxLenOf(el: any): number {
    const n = Number(el.maxLength)
    if (Number.isFinite(n) && n > 0) return n
    const a = parseInt(attr(el, 'maxlength') || '0', 10)
    return Number.isFinite(a) && a > 0 ? a : 0
  }

  function hintFor(el: any, meta: string, type: string): string | null {
    if (type === 'checkbox') {
      if (/동의|약관|수집|활용|제공/.test(meta) && !/거부|철회|거절|아니|미동의|동의안함/.test(meta)) return 'consent'
      return null
    }
    const blockedTypes = [
      'hidden',
      'submit',
      'button',
      'image',
      'reset',
      'file',
      'password',
      'radio',
      'range',
      'color',
      'date',
      'month',
      'week',
      'time',
      'datetime-local'
    ]
    if (blockedTypes.indexOf(type) >= 0) return null
    if (/주민(등록)?\s*번호|주민번호|실명(확인)?번호|실명번호|jumin|rrn|resident/.test(meta)) {
      const m = meta.match(/(?:jumin|rrn|주민)[_\- ]?([12])(?![0-9])/)
      if (m) return m[1] === '1' ? 'rrnFront' : 'rrnBack'
      return 'auto:rrn'
    }
    if (/휴대폰|핸드폰|휴대전화|연락처|전화|모바일|mobile|phone|cell|tel|hp/.test(meta)) {
      const m = meta.match(/(?:hp|tel|phone|cell|mobile|연락처|전화)[_\- ]?([123])(?![0-9])/)
      if (m) return 'phone' + m[1]
      return 'auto:phone'
    }
    if (/우편번호|우편|zip|postal?\s*code|postcode/.test(meta)) return 'zip'
    if (/이메일|메일|e-?mail/.test(meta)) {
      const m = meta.match(/(?:email|mail)[_\- ]?([12])(?![0-9])/)
      if (m) return m[1] === '1' ? 'emailId' : 'emailDomain'
      if (/메일\s*아이디|이메일\s*아이디|(?:email|mail)[_\-\s]?id/.test(meta)) return 'emailId'
      if (/도메인|domain/.test(meta)) return 'emailDomain'
      return 'auto:email'
    }
    if (/주소|addr|address/.test(meta)) {
      if (/상세|detail|addr\s*2|address\s*2|_2(?![0-9])/.test(meta)) return 'addressDetail'
      return 'address'
    }
    if (/성명|고객명|고객\s*이름|이름|계약자명|가입자명|name([^a-z]|$)|nm([^a-z]|$)/.test(meta)) {
      if (/영문|한자|사업자|법인|회사|상호|담당|설계사|모집|대표|예금주|수취인|은행|계좌/.test(meta)) return null
      return 'name'
    }
    return null
  }

  function visibleOf(el: any): boolean {
    try {
      if (el.hidden) return false
      if (typeof el.getBoundingClientRect === 'function') {
        const r = el.getBoundingClientRect()
        if (r && r.width === 0 && r.height === 0) return false
      }
    } catch (e) {
      /* noop */
    }
    return true
  }

  // ---- kb-selectors.json 우선 매핑
  const configKeyByEl: any[] = []
  const configEls: any[] = []
  const cfgFields = config && config.fields && typeof config.fields === 'object' ? config.fields : null
  if (cfgFields) {
    const keys = Object.keys(cfgFields)
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k]
      if (!values[key] || !LABELS[key]) continue
      const selectors = cfgFields[key]
      if (!selectors || !selectors.length) continue
      for (let s = 0; s < selectors.length; s++) {
        let hits: any[] = []
        try {
          hits = doc.querySelectorAll(String(selectors[s]))
        } catch (e) {
          hits = []
        }
        for (let h = 0; h < hits.length; h++) {
          const el = hits[h]
          const tag = tagOf(el)
          const type = typeOf(el)
          if (
            tag === 'button' ||
            (tag === 'input' && (type === 'submit' || type === 'button' || type === 'image' || type === 'reset'))
          ) {
            result.blocked.push({ key: key, selector: clip(selectors[s], 120), reason: 'button-never-clicked' })
            continue
          }
          if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') continue
          let dup = false
          for (let c = 0; c < configEls.length; c++) {
            if (configEls[c] === el) {
              dup = true
              break
            }
          }
          if (!dup) {
            configEls.push(el)
            configKeyByEl.push(key)
          }
        }
      }
    }
  }

  // ---- 라벨 기반 1차 힌트
  const hints: Array<string | null> = []
  const labels: string[] = []
  const metas: string[] = []
  const types: string[] = []
  for (let i = 0; i < all.length; i++) {
    const el = all[i]
    const label = labelOf(el)
    const type = typeOf(el)
    labels.push(label)
    types.push(type)
    metas.push(metaOf(el, label))
  }
  const autoGroups: any = { rrn: [], phone: [], email: [] }
  for (let i = 0; i < all.length; i++) {
    const h: any = hintFor(all[i], metas[i], types[i])
    hints.push(h)
    if (h === 'auto:rrn') autoGroups.rrn.push(i)
    else if (h === 'auto:phone') autoGroups.phone.push(i)
    else if (h === 'auto:email') autoGroups.email.push(i)
  }
  const hintKeys: Array<string | null> = hints.map((h) => (h && String(h).indexOf('auto:') !== 0 ? String(h) : null))

  if (autoGroups.rrn.length === 1) {
    const i = autoGroups.rrn[0]
    const ml = maxLenOf(all[i])
    hintKeys[i] = ml === 6 ? 'rrnFront' : ml === 7 ? 'rrnBack' : 'rrnFull'
  } else if (autoGroups.rrn.length >= 2) {
    const a = autoGroups.rrn[0]
    const b = autoGroups.rrn[1]
    const ma = maxLenOf(all[a])
    const mb = maxLenOf(all[b])
    let front = a
    let back = b
    if (mb === 6 && ma !== 6) {
      front = b
      back = a
    } else if (ma === 7 && mb !== 7) {
      front = b
      back = a
    }
    hintKeys[front] = 'rrnFront'
    hintKeys[back] = 'rrnBack'
  }
  if (autoGroups.phone.length === 1) {
    hintKeys[autoGroups.phone[0]] = 'phone'
  } else if (autoGroups.phone.length >= 3) {
    hintKeys[autoGroups.phone[0]] = 'phone1'
    hintKeys[autoGroups.phone[1]] = 'phone2'
    hintKeys[autoGroups.phone[2]] = 'phone3'
  }
  if (autoGroups.email.length === 1) {
    hintKeys[autoGroups.email[0]] = 'email'
  } else if (autoGroups.email.length >= 2) {
    hintKeys[autoGroups.email[0]] = 'emailId'
    hintKeys[autoGroups.email[1]] = 'emailDomain'
  }

  // ---- 실제 채우기
  function fire(el: any, name: string): void {
    try {
      if (typeof g.Event === 'function') {
        el.dispatchEvent(new g.Event(name, { bubbles: true }))
      }
    } catch (e) {
      /* noop */
    }
  }
  function setNative(el: any, prop: string, value: any): void {
    let done = false
    try {
      const tag = tagOf(el)
      const Ctor =
        tag === 'textarea'
          ? g.HTMLTextAreaElement
          : tag === 'select'
            ? g.HTMLSelectElement
            : g.HTMLInputElement
      if (Ctor && Ctor.prototype) {
        const desc = Object.getOwnPropertyDescriptor(Ctor.prototype, prop)
        if (desc && desc.set) {
          desc.set.call(el, value)
          done = true
        }
      }
    } catch (e) {
      done = false
    }
    if (!done) el[prop] = value
  }

  for (let i = 0; i < all.length; i++) {
    const el = all[i]
    const tag = tagOf(el)
    const type = types[i]
    let key: string | null = null
    let source = 'label'
    const cfgIdx = configEls.indexOf(el)
    if (cfgIdx >= 0 && values[configKeyByEl[cfgIdx]]) {
      key = configKeyByEl[cfgIdx]
      source = 'config'
    } else {
      key = hintKeys[i]
    }
    if (!key || !values[key] || !LABELS[key]) continue
    const label = labels[i] || attr(el, 'placeholder') || attr(el, 'name') || String(el.id || '') || tag

    if (tag === 'input' && (type === 'submit' || type === 'button' || type === 'image' || type === 'reset')) {
      result.blocked.push({ key: key, selector: '#' + String(el.id || tag), reason: 'button-never-clicked' })
      continue
    }
    if (type === 'hidden' || type === 'password' || type === 'file' || type === 'radio') continue
    if (el.disabled || el.readOnly) {
      result.skipped.push({ key: key, label: clip(label, 60), reason: 'disabled-or-readonly' })
      continue
    }
    if (!visibleOf(el)) continue

    if (type === 'checkbox') {
      if (key !== 'consent') continue
      if (el.checked) {
        result.skipped.push({ key: key, label: clip(label, 60), reason: 'already-checked' })
        continue
      }
      setNative(el, 'checked', true)
      fire(el, 'input')
      fire(el, 'change')
      result.filled.push({ key: key, label: clip(label, 60), tag: tag, type: 'checkbox', source: source })
      continue
    }

    const value = String(values[key])
    if (tag === 'select') {
      let picked = ''
      try {
        const opts = el.options || []
        for (let o = 0; o < opts.length; o++) {
          const ov = String(opts[o].value || '')
          const ot = clean(opts[o].textContent || opts[o].text || '')
          if (ov && (ov === value || ot === value)) {
            picked = ov
            break
          }
        }
      } catch (e) {
        picked = ''
      }
      if (!picked) {
        result.skipped.push({ key: key, label: clip(label, 60), reason: 'no-matching-option' })
        continue
      }
      setNative(el, 'value', picked)
      fire(el, 'input')
      fire(el, 'change')
      result.filled.push({ key: key, label: clip(label, 60), tag: tag, type: type, source: source })
      continue
    }

    const current = String(el.value == null ? '' : el.value)
    if (current && opt.overwrite !== true) {
      result.skipped.push({ key: key, label: clip(label, 60), reason: 'already-filled' })
      continue
    }
    const ml = maxLenOf(el)
    if (ml > 0 && value.length > ml) {
      result.skipped.push({ key: key, label: clip(label, 60), reason: 'longer-than-maxlength' })
      continue
    }
    setNative(el, 'value', value)
    fire(el, 'input')
    fire(el, 'change')
    result.filled.push({ key: key, label: clip(label, 60), tag: tag, type: type, source: source })
  }

  if (result.filled.length > 0) {
    result.notes.push('입력칸만 채웠습니다. 저장·등록·제출 버튼은 누르지 않았습니다 — 화면에서 확인 후 직접 눌러 주세요.')
  } else {
    result.notes.push('채운 칸이 없습니다. KB 고객등록 화면(로그인 후)인지, 셀렉터 설정이 있는지 확인해 주세요.')
  }
  return result
}

/**
 * KB 전산 화면의 필드 구조만 추출한다 (값·체크상태 등 개인정보는 절대 읽지 않는다).
 * 같은 출처 iframe 은 최대 3단계까지 함께 순회한다.
 */
export function kbAutoRegisterPageExtract(_doc?: any): KbExtractPageResult {
  const g: any = typeof globalThis !== 'undefined' ? globalThis : null
  const doc: any = _doc || (g && g.document) || null
  const out: any = { frameUrl: '', fields: [], notes: [] }
  if (!doc) return out

  function clean(v: any): string {
    return String(v == null ? '' : v)
      .replace(/\s+/g, ' ')
      .trim()
  }
  function clip(v: any, n: number): string {
    const s = clean(v)
    return s.length > n ? s.slice(0, n) : s
  }
  function attr(el: any, n: string): string {
    try {
      if (el.getAttribute) return String(el.getAttribute(n) || '')
      return String(el[n] || '')
    } catch (e) {
      return ''
    }
  }
  function tagOf(el: any): string {
    return String(el.tagName || '').toLowerCase()
  }
  function labelOf(d: any, el: any): string {
    const parts: string[] = []
    try {
      const id = String(el.id || '')
      if (id && d.querySelectorAll) {
        const safe = id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        const ls = d.querySelectorAll('label[for="' + safe + '"]')
        for (let i = 0; i < ls.length; i++) parts.push(clip(ls[i].textContent, 80))
      }
      if (el.labels && el.labels.length) {
        for (let i = 0; i < el.labels.length; i++) parts.push(clip(el.labels[i].textContent, 80))
      }
      let p = el.parentElement
      let depth = 0
      while (p && depth < 3) {
        if (tagOf(p) === 'label') {
          parts.push(clip(p.textContent, 80))
          break
        }
        p = p.parentElement
        depth++
      }
      let cell = el.parentElement
      let up = 0
      while (cell && up < 3 && tagOf(cell) !== 'td' && tagOf(cell) !== 'th') {
        cell = cell.parentElement
        up++
      }
      if (cell && (tagOf(cell) === 'td' || tagOf(cell) === 'th')) {
        let prev = cell.previousElementSibling
        let tries = 0
        while (prev && tries < 3) {
          const t = clip(prev.textContent, 40)
          let hasCtl = false
          try {
            hasCtl = !!(prev.querySelector && prev.querySelector('input,select,textarea,button'))
          } catch (e) {
            hasCtl = true
          }
          if (t && !hasCtl) break
          prev = prev.previousElementSibling
          tries++
        }
        const pt = prev ? clip(prev.textContent, 40) : ''
        if (pt && pt.length <= 30) parts.push(clip(prev.textContent, 80))
        const own = clip(cell.textContent, 40)
        if (own && own.length <= 30 && parts.length === 0) parts.push(own)
      }
    } catch (e) {
      /* noop */
    }
    const uniq: string[] = []
    for (let i = 0; i < parts.length; i++) {
      const s = clean(parts[i])
      if (s && uniq.indexOf(s) < 0) uniq.push(s)
    }
    return clip(uniq.join(' '), 100)
  }
  function visibleOf(el: any): boolean {
    try {
      if (el.hidden) return false
      if (typeof el.getBoundingClientRect === 'function') {
        const r = el.getBoundingClientRect()
        if (r && r.width === 0 && r.height === 0) return false
      }
    } catch (e) {
      /* noop */
    }
    return true
  }

  function walk(d: any, prefix: string, depth: number): void {
    let url = ''
    try {
      url = String((d.location && d.location.href) || '')
    } catch (e) {
      url = ''
    }
    if (prefix === 'main') out.frameUrl = url
    let list: any[] = []
    try {
      list = d.querySelectorAll('input, select, textarea, button')
    } catch (e) {
      list = []
    }
    for (let i = 0; i < list.length; i++) {
      const el = list[i]
      const tag = tagOf(el)
      const type = tag === 'input' ? String(attr(el, 'type') || 'text').toLowerCase() : tag
      let ml = Number(el.maxLength)
      if (!Number.isFinite(ml) || ml <= 0) ml = parseInt(attr(el, 'maxlength') || '0', 10) || 0
      out.fields.push({
        frame: prefix,
        frameUrl: url,
        tag: tag,
        type: type,
        id: clip(el.id || '', 80),
        name: clip(attr(el, 'name') || el.name || '', 80),
        label: labelOf(d, el),
        placeholder: clip(attr(el, 'placeholder'), 80),
        ariaLabel: clip(attr(el, 'aria-label'), 80),
        title: clip(attr(el, 'title'), 80),
        autocomplete: clip(attr(el, 'autocomplete'), 40),
        maxLength: ml,
        required: !!el.required,
        visible: visibleOf(el)
      })
    }
    if (depth < 3) {
      let frames: any[] = []
      try {
        frames = d.querySelectorAll('iframe, frame')
      } catch (e) {
        frames = []
      }
      for (let f = 0; f < frames.length; f++) {
        let child: any = null
        try {
          child = frames[f].contentDocument || null
        } catch (e) {
          child = null
        }
        if (child) walk(child, prefix + '>iframe[' + f + ']', depth + 1)
        else out.notes.push('iframe[' + f + '] 은 다른 출처라 접근할 수 없습니다 — DevTools 프레임 선택에서 그 프레임을 고르고 다시 실행하세요.')
      }
    }
  }

  walk(doc, 'main', 0)
  return out
}

/** Electron 메인이 페이지에 주입할 코드 문자열 (값은 인자로만 전달, 문자열에 박지 않음). */
function safeJson(v: unknown): string {
  return JSON.stringify(v ?? null)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function buildKbFillCode(
  payload: KbCustomerPayload,
  options: KbFillOptions,
  config: KbSelectorsConfig
): string {
  return (
    '(' +
    kbAutoRegisterPageFill.toString() +
    ')(' +
    safeJson(payload) +
    ', ' +
    safeJson(options || {}) +
    ', ' +
    safeJson(config || null) +
    ', undefined)'
  )
}

export function buildKbExtractCode(): string {
  return '(' + kbAutoRegisterPageExtract.toString() + ')()'
}

/**
 * Chrome/Edge DevTools 콘솔에 그대로 붙여넣는 1줄 스니펫.
 * KB 고객등록 화면에서 실행하면 필드 구조(라벨·name·id·type)만 뽑아 JSON으로 보여 주고
 * 클립보드에 복사한다. **개인정보 값은 전혀 읽지 않는다.**
 */
export function buildKbExtractConsoleSnippet(): string {
  // 함수 소스를 1줄로: 줄 단위 // 주석만 제거하고 나머지 줄바꿈을 공백으로 바꾼다.
  const src = kbAutoRegisterPageExtract
    .toString()
    .split(/\r?\n/)
    .map((line) => (line.trim().startsWith('//') ? '' : line))
    .join(' ')
  return (
    '(()=>{try{var __kb=' +
    src +
    ';var __r=__kb(document);var __j=JSON.stringify(__r,null,1);console.log(__j);' +
    'try{copy(__j);console.log("[KB] 셀렉터 구조 JSON을 클립보드에 복사했습니다.")}' +
    'catch(e){try{navigator.clipboard.writeText(__j)}catch(e2){}}return __j}' +
    'catch(e){console.error("KB 셀렉터 추출 오류:",e)}})()'
  )
}

// ===========================================================================
// 4. kb-selectors.json — 검증 · 추출 결과 → 설정 변환
// ===========================================================================

/** 보고서·설정에 프레임 주소를 남길 때 쿼리·해시(세션값)를 떼어 낸다. */
export function sanitizeUrlForReport(url: unknown): string {
  const raw = String(url ?? '').trim()
  if (!raw) return ''
  try {
    const u = new URL(raw)
    return (u.origin + u.pathname).slice(0, 200)
  } catch {
    return raw.slice(0, 120)
  }
}

export interface KbValidateConfigResult {
  ok: boolean
  config?: KbSelectorsConfig
  error?: string
  warnings: string[]
}

export function validateKbSelectorsConfig(input: unknown): KbValidateConfigResult {
  const warnings: string[] = []
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'kb-selectors.json 은 JSON 객체여야 합니다.', warnings }
  }
  const raw = input as Record<string, unknown>
  const rawFields = raw.fields
  if (!rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields)) {
    return { ok: false, error: 'fields 항목이 없습니다. (예: {"fields":{"name":["#custName"]}})', warnings }
  }
  const fields: Partial<Record<KbFieldKey, string[]>> = {}
  let count = 0
  for (const [k, v] of Object.entries(rawFields as Record<string, unknown>)) {
    if (!(KB_FIELD_KEYS as string[]).includes(k)) {
      warnings.push(`알 수 없는 필드 키는 건너뜁니다: ${k}`)
      continue
    }
    const arr = Array.isArray(v) ? v : typeof v === 'string' ? [v] : []
    const list: string[] = []
    for (const s of arr) {
      if (typeof s !== 'string') continue
      const sel = s.trim()
      if (!sel || sel.length > 200) continue
      if (/javascript:/i.test(sel)) continue
      if (list.includes(sel)) continue
      list.push(sel)
      if (list.length >= 6) break
    }
    if (list.length > 0) {
      fields[k as KbFieldKey] = list
      count += list.length
    }
  }
  if (count === 0) {
    return { ok: false, error: '유효한 셀렉터가 하나도 없습니다. 필드 키 예: name, rrnFront, rrnBack, rrnFull, phone, phone1~3, zip, address, addressDetail, email, emailId, emailDomain, consent', warnings }
  }
  const config: KbSelectorsConfig = {
    version: 1,
    insurer: 'KB손해보험',
    portalUrl: typeof raw.portalUrl === 'string' && raw.portalUrl ? raw.portalUrl.slice(0, 200) : KB_PORTAL_URL,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.slice(0, 40) : new Date().toISOString(),
    fields,
    frames: Array.isArray(raw.frames)
      ? Array.from(new Set(raw.frames.filter((f): f is string => typeof f === 'string').map((f) => sanitizeUrlForReport(f)).filter(Boolean))).slice(0, 20)
      : undefined,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 500) : undefined
  }
  return { ok: true, config, warnings }
}

function cssAttrEsc(v: string): string {
  return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** 추출된 필드 1개 → CSS 셀렉터 (id 우선, 없으면 [name]). */
export function selectorForKbField(f: KbExtractedField): string | null {
  const tag = String(f.tag || '').toLowerCase()
  if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return null
  const id = String(f.id ?? '').trim()
  if (id) {
    if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(id)) return '#' + id
    return tag + '[id="' + cssAttrEsc(id) + '"]'
  }
  const name = String(f.name ?? '').trim()
  if (name) return tag + '[name="' + cssAttrEsc(name) + '"]'
  return null
}

export interface KbBuildSelectorsResult {
  config: KbSelectorsConfig
  mappedCount: number
  unmapped: { key: string; label: string; tag: string; type?: string; name?: string }[]
}

/** inspect 결과(필드 구조) → kb-selectors.json 내용. */
export function buildKbSelectorsFromRaw(rawInput: unknown): KbBuildSelectorsResult {
  let list: KbExtractedField[] = []
  if (Array.isArray(rawInput)) list = rawInput as KbExtractedField[]
  else if (rawInput && typeof rawInput === 'object') {
    const r = rawInput as { fields?: unknown; kbExtract?: { fields?: unknown } }
    const f = r.fields ?? r.kbExtract?.fields
    if (Array.isArray(f)) list = f as KbExtractedField[]
  }
  const form = list.filter((f) => f && ['input', 'select', 'textarea'].includes(String(f.tag || '').toLowerCase()))
  const descs: KbFieldDescriptor[] = form.map((f) => ({
    tag: String(f.tag || ''),
    type: f.type,
    name: f.name,
    id: f.id,
    placeholder: f.placeholder,
    ariaLabel: f.ariaLabel,
    title: f.title,
    label: f.label,
    autoComplete: f.autocomplete ?? f.autoComplete,
    maxLength: f.maxLength,
    required: f.required,
    visible: f.visible
  }))
  const keys = assignKbFieldKeys(descs)
  const fields: Partial<Record<KbFieldKey, string[]>> = {}
  const unmapped: { key: string; label: string; tag: string; type?: string; name?: string }[] = []
  const frameUrls = new Set<string>()
  for (let i = 0; i < form.length; i++) {
    const f = form[i]
    const key = keys[i]
    if (f.frameUrl) {
      const u = sanitizeUrlForReport(f.frameUrl)
      if (u) frameUrls.add(u)
    }
    if (!key) {
      unmapped.push({ key: '', label: (f.label || f.placeholder || f.name || f.id || '').slice(0, 60), tag: String(f.tag), type: f.type, name: f.name })
      continue
    }
    const sel = selectorForKbField(f)
    if (!sel) {
      unmapped.push({ key, label: (f.label || f.placeholder || '').slice(0, 60), tag: String(f.tag), type: f.type, name: f.name })
      continue
    }
    const arr = fields[key] ?? []
    if (!arr.includes(sel)) arr.push(sel)
    fields[key] = arr
  }
  const mappedCount = Object.values(fields).reduce((n, arr) => n + (arr ? arr.length : 0), 0)
  const config: KbSelectorsConfig = {
    version: 1,
    insurer: 'KB손해보험',
    portalUrl: KB_PORTAL_URL,
    updatedAt: new Date().toISOString(),
    fields,
    frames: frameUrls.size > 0 ? Array.from(frameUrls) : undefined
  }
  return { config, mappedCount, unmapped }
}

// ===========================================================================
// 5. IPC 결과 타입 (main ↔ preload ↔ renderer)
// ===========================================================================

export interface KbFillReportItem {
  key: KbFieldKey
  keyLabel: string
  label: string
  tag: string
  type?: string
  source: 'config' | 'label'
  frame: number
}

export interface KbFillReportSkipItem {
  key: string
  label: string
  reason: string
  frame: number
}

export interface KbFillReport {
  /** 채운 칸 — 값은 절대 담지 않는다 (키·라벨만) */
  filled: KbFillReportItem[]
  skipped: KbFillReportSkipItem[]
  blocked: { key: string; selector: string; frame: number }[]
  notes: string[]
  frameCount: number
  frameErrors: { frame: number; message: string }[]
  /** 최종 저장/등록/제출 버튼은 클릭하지 않았다 — 항상 false */
  submitted: false
  message: string
}

export interface KbFillResult {
  ok: boolean
  error?: string
  report?: KbFillReport
}

export interface KbExtractResult {
  ok: boolean
  error?: string
  frameCount?: number
  fieldCount?: number
  mappedCount?: number
  unmapped?: { key: string; label: string; tag: string; type?: string; name?: string }[]
  config?: KbSelectorsConfig
  configText?: string
  saved?: boolean
  path?: string
}

export interface KbConfigResult {
  ok: boolean
  error?: string
  text?: string
  path?: string
  config?: KbSelectorsConfig
  warnings?: string[]
}

export interface KbAutoRegisterStatus {
  open: boolean
  portalUrl: string
  configPath: string
  hasConfig: boolean
  configFieldCount: number
  configUpdatedAt?: string
  lastFilledAt?: string
  lastFilledCount?: number
}

export interface KbOpenPortalResult {
  ok: boolean
  open: boolean
  error?: string
}

/** 필드별로 '무엇을 채울 수 있는지' 미리보기 (값 없이 개수/라벨만). */
export function describeKbPayload(payload: KbCustomerPayload): { key: KbFieldKey; keyLabel: string; ready: boolean }[] {
  const { values } = buildKbFillValues(payload, { fillConsent: true })
  const keys: KbFieldKey[] = ['name', 'rrnFront', 'rrnBack', 'phone', 'zip', 'address', 'email', 'consent']
  return keys.map((k) => ({ key: k, keyLabel: KB_FIELD_LABEL[k], ready: !!values[k] }))
}
