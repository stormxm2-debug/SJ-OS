/**
 * 고객등록 요청의 고객 정보 → KB 화면 입력 필드 값으로 분해 (순수 함수).
 * 값은 메모리에서만 쓰고 로그·파일에 남기지 않는다.
 */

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

/** 보험사 공통 이름 — 기존 Kb* 이름과 같은 타입. */
export type RegistrationFieldKey = KbFieldKey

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
  'emailDomain'
]

/** 보고서·로그에는 값 대신 '어떤 칸을 채웠는지' 라벨만 남긴다. */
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
  emailDomain: '이메일 도메인'
}

export const REGISTRATION_FIELD_LABEL = KB_FIELD_LABEL

export interface KbCustomerSource {
  name?: string | null
  rrn?: string | null
  phone?: string | null
  address?: string | null
  email?: string | null
  addressDetail?: string | null
  birthDate?: string | null
}

export function digitsOnly(v: unknown): string {
  return String(v ?? '').replace(/[^0-9]/g, '')
}

/** 주민등록번호 13자리 → 앞 6 / 뒤 7. 13자리가 아니면(마스킹·자리수 부족) null. */
export function splitRrn(rrn: unknown): { front: string; back: string } | null {
  const d = digitsOnly(rrn)
  if (d.length !== 13) return null
  return { front: d.slice(0, 6), back: d.slice(6) }
}

/** 휴대폰/전화 → 숫자만 + 3칸 분해(3칸 폼용). 9자리 미만이면 null. */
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
  if (m) return { zip: m[1], address: m[2].trim() }
  return { zip: '', address: raw }
}

/** 이메일 문자열 → 전체/아이디/도메인 */
export function splitEmail(email: unknown): { email: string; id: string; domain: string } {
  const raw = String(email ?? '').trim()
  if (!raw) return { email: '', id: '', domain: '' }
  const at = raw.indexOf('@')
  if (at <= 0 || at === raw.length - 1) return { email: raw, id: raw, domain: '' }
  return { email: raw, id: raw.slice(0, at), domain: raw.slice(at + 1) }
}

/** 고객 레코드 → 필드 키별 값 맵. 값이 없는 키는 빼 둔다. */
export function buildCustomerValues(customer: KbCustomerSource): Partial<Record<KbFieldKey, string>> {
  const out: Partial<Record<KbFieldKey, string>> = {}
  const name = String(customer.name ?? '').trim()
  if (name) out.name = name

  const rrn = splitRrn(customer.rrn)
  if (rrn) {
    out.rrnFront = rrn.front
    out.rrnBack = rrn.back
    out.rrnFull = `${rrn.front}${rrn.back}`
  }

  const phone = splitPhone(customer.phone)
  if (phone) {
    out.phone = phone.full
    if (phone.parts) {
      out.phone1 = phone.parts[0]
      out.phone2 = phone.parts[1]
      out.phone3 = phone.parts[2]
    }
  }

  const addr = splitZipFromAddress(customer.address)
  if (addr.zip) out.zip = addr.zip
  if (addr.address) out.address = addr.address
  if (customer.addressDetail && String(customer.addressDetail).trim()) {
    out.addressDetail = String(customer.addressDetail).trim()
  }

  const mail = splitEmail(customer.email)
  if (mail.email) {
    out.email = mail.email
    if (mail.domain) {
      out.emailId = mail.id
      out.emailDomain = mail.domain
    }
  }
  return out
}

/** 화면의 생년월일 한 칸이 이 주민번호의 생년월일과 같은지(YYMMDD · YYYYMMDD, 구분 글자는 무시). 가려져 있으면 다르다고 본다. */
export function birthShown(cell: string | null | undefined, rrn: unknown): boolean {
  const id = splitRrn(rrn)
  const text = String(cell ?? '').trim()
  if (!id || !/^[\d\s.\-/년월일]+$/.test(text)) return false
  const century = '1256'.includes(id.back[0]) ? '19' : '3478'.includes(id.back[0]) ? '20' : '18'
  const shown = digitsOnly(text)
  return shown === id.front || shown === century + id.front
}

const escapeForRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 화면 글에 이 고객의 이름이 보이는지. 보험사가 가운데를 가린 이름(홍*동)도 같은 이름으로 본다.
 * '김철' 을 찾을 때 '김철수' 를 같은 사람으로 보지 않도록 앞뒤 글자를 함께 본다(뒤에 붙는 '님·고객님·씨'는 허용).
 */
export function customerNameShown(text: string | null | undefined, name: string | null | undefined): boolean {
  const chars = [...String(name ?? '').replace(/\s+/g, '')]
  if (chars.length < 2) return false
  const [first, ...rest] = chars
  // 성(첫 글자)은 반드시 보여야 한다 — 전부 가려진 글을 아무 고객과 같다고 보지 않는다.
  const body = escapeForRegExp(first) + rest.map((c) => `\\s?(?:${escapeForRegExp(c)}|[*＊○●])`).join('')
  const letter = '가-힣A-Za-z*＊○●'
  return new RegExp(`(?<![${letter}])${body}(?=(?:고객|씨)?님?(?:$|[^${letter}]))`, 'u').test(String(text ?? ''))
}
