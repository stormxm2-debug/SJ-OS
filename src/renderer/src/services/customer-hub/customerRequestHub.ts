/**
 * 고객용 '내 요청 한 장 링크' — 화면·테스트가 함께 쓰는 순수 규칙.
 *
 * 이미 있는 고객 공개 링크 3가지(심평원 진료내역 조회 · 보험금 청구 서류 확인 · 고객등록 동의서 서명)를
 * 고객이 한 장에서 보는 링크 하나로 묶는다.
 *
 * - 링크 형식: <origin>/?hub=1&d=<base64url(JSON)>   (로그인·세션 없이 열림)
 * - `d` 안에는 **가운데를 가린 표시 이름(김○수)** 과 항목·상태, 그리고 기존 공개 링크(불투명 r·t 토큰)만 들어간다.
 *   주민등록번호·휴대폰 번호·질병명·약 이름·비밀번호는 절대 담지 않는다(넣으려 하면 거절).
 * - 기본은 링크 자체가 요청서다 — 서버 저장이 없어도 동작한다. FC 쪽 발송/접수/완료 기록과 고객 화면의
 *   진행 표시는 이 기기의 localStorage 에만 남는다(기기 저장(임시)).
 * - 서버 표(customer_request_hubs)가 있으면 무작위 토큰 링크(?hub=1&token=…)로 서버에 동기화한다
 *   (customerRequestHubSync.ts). 표가 없으면(42P01/PGRST205/404) 조용히 localStorage 로 폴백한다.
 * - 책임성: 건별 담당자 · 처리기한 · 인계 상태(assigned/pending_handoff/overdue) · 완료 증빙.
 * - 상태: 고객 화면 `할 일 / 접수됨 / 완료`, FC 관리 `발송 / 접수 / 완료`.
 */

export const HUB_QUERY_KEY = 'hub'
export const HUB_QUERY_VALUE = '1'
export const HUB_PAYLOAD_VERSION = 1
export const HUB_MAX_ITEMS = 3
/** 주소에 담을 수 있는 최대 길이(비정상적으로 긴 링크 거절). */
export const HUB_MAX_URL_LENGTH = 6000

export type HubItemKey = 'hira' | 'claim' | 'consent'
export type HubItemState = 'todo' | 'received' | 'done'
export type HubOverall = 'sent' | 'received' | 'done'
export type HubHandoffStatus = 'assigned' | 'pending_handoff' | 'overdue'
export type HubAccountabilityTone = 'danger' | 'warn' | 'info' | 'good'

export const HUB_HANDOFF_LABEL: Record<HubHandoffStatus, string> = {
  assigned: '담당 지정',
  pending_handoff: '인계 대기',
  overdue: '지연'
}

/** 처리기한 기본값 — 만든 날로부터 3일 뒤. */
export const HUB_DEFAULT_DUE_DAYS = 3
/** 공개 링크 만료 기본값 — 만든 날로부터 14일 뒤(서버 기본값과 같음). */
export const HUB_DEFAULT_EXPIRES_DAYS = 14
/** 완료 증빙 최대 글자 수. */
export const HUB_EVIDENCE_MAX = 500
/** 서버 동기화 공개 링크의 쿼리 키(?hub=1&token=…). */
export const HUB_TOKEN_QUERY_KEY = 'token'

/** 항목이 보여지는 고정 순서 — 링크·화면 모두 이 순서. */
export const HUB_ITEM_ORDER: readonly HubItemKey[] = ['hira', 'claim', 'consent']

export interface HubItem {
  key: HubItemKey
  state: HubItemState
  /** 고객이 누를 기존 공개 링크(있을 때만). 주소에는 불투명 토큰(r·t)만 들어간다. */
  url?: string
}

export interface HubPayload {
  /** 요청 묶음의 불투명 id (localStorage 키·화면 표시용 — 개인정보 아님) */
  id: string
  /** 가운데를 가린 표시 이름 (예: 김○수) */
  name: string
  /** 담당 표시명 (예: 담당 설계사) — 개인정보가 아닌 안내용 라벨 */
  fc: string
  /** 만든 날짜 (YYYY-MM-DD) */
  createdAt: string
  /** 포함한 항목 (1~3개, 고정 순서) */
  items: HubItem[]
}

export interface HubItemMeta {
  key: HubItemKey
  /** 고객 화면 제목 */
  label: string
  /** FC 화면 짧은 이름 */
  short: string
  /** 고객 화면 한 줄 설명 */
  desc: string
  /** 링크가 있을 때 큰 버튼 문구 */
  cta: string
  /** 링크 없이 안내만 보여 줄 때 버튼 문구 (없으면 링크 필수 항목) */
  ctaNoLink: string | null
  /** 안내 묶음 제목 */
  guideTitle: string
  guide: string[]
  guideNote: string
}

export const HUB_ITEMS: readonly HubItemMeta[] = [
  {
    key: 'hira',
    label: '심평원 진료내역 조회',
    short: '심평원 조회',
    desc: '본인인증 1번으로 진료내역을 담당 설계사에게 보내 드려요. 비용 0원.',
    cta: '진료내역 보내기',
    ctaNoLink: null,
    guideTitle: '진행 방법',
    guide: ['본인인증(카카오톡 등)으로 로그인해요.', '화면 안내에 따라 진료내역을 보내요.', '끝나면 이 화면에 완료로 바뀌어요.'],
    guideNote: '받은 링크는 24시간 동안 한 번만 쓸 수 있어요.'
  },
  {
    key: 'claim',
    label: '보험금 청구 서류 확인',
    short: '보험금 청구',
    desc: '청구에 필요한 서류를 미리 준비해 주세요.',
    cta: '서류 안내 열기',
    ctaNoLink: '준비물 확인하기',
    guideTitle: '준비물 체크',
    guide: ['진단서 또는 진료확인서', '진료비 계산서·영수증', '신분증 사본', '보험금 받을 통장 사본'],
    guideNote: '준비된 서류는 담당 설계사에게 카톡으로 사진을 보내 주세요.'
  },
  {
    key: 'consent',
    label: '고객등록 동의서 서명',
    short: '동의서 서명',
    desc: '동의서에 한 번만 서명하면 여러 보험사에 함께 사용돼요.',
    cta: '서명 안내 열기',
    ctaNoLink: '서명 방법 보기',
    guideTitle: '서명 방법',
    guide: ['담당 설계사가 보여 드리는 동의서 내용을 확인해요.', '한 번만 서명하면 등록하시는 보험사 동의서에 모두 사용돼요.', '신분증을 준비해 주세요.'],
    guideNote: '서명은 담당 설계사와 함께 1번만 하면 돼요.'
  }
]

export const HUB_STATE_LABEL: Record<HubItemState, string> = {
  todo: '할 일',
  received: '접수됨',
  done: '완료'
}

export const HUB_OVERALL_LABEL: Record<HubOverall, string> = {
  sent: '발송',
  received: '접수',
  done: '완료'
}

export function isHubItemKey(v: unknown): v is HubItemKey {
  return v === 'hira' || v === 'claim' || v === 'consent'
}

export function isHubItemState(v: unknown): v is HubItemState {
  return v === 'todo' || v === 'received' || v === 'done'
}

export function hubItemMeta(key: HubItemKey): HubItemMeta {
  return HUB_ITEMS.find((m) => m.key === key) ?? HUB_ITEMS[0]
}

const STATE_RANK: Record<HubItemState, number> = { todo: 0, received: 1, done: 2 }

/** 진행 순서 — 할 일 → 접수됨 → 완료. */
export function nextHubState(state: HubItemState): HubItemState {
  return state === 'todo' ? 'received' : state === 'received' ? 'done' : 'todo'
}

export function mergeHubState(a: HubItemState, b: HubItemState): HubItemState {
  return STATE_RANK[a] >= STATE_RANK[b] ? a : b
}

/** 고객 화면의 진행 표시(로컬 저장분)를 링크에 담긴 상태와 합친다 — 더 앞선 상태가 이긴다. */
export function mergeHubProgress(items: readonly HubItem[], local: Record<string, HubItemState> | null | undefined): HubItem[] {
  return items.map((it) => {
    const l = local?.[it.key]
    return isHubItemState(l) ? { ...it, state: mergeHubState(it.state, l) } : { ...it }
  })
}

export function hubProgress(items: readonly HubItem[]): { total: number; done: number; received: number; todo: number; percent: number } {
  const total = items.length
  const done = items.filter((i) => i.state === 'done').length
  const received = items.filter((i) => i.state === 'received').length
  const todo = Math.max(0, total - done - received)
  return { total, done, received, todo, percent: total > 0 ? Math.round((done / total) * 100) : 0 }
}

/** FC 쪽 요청 전체 상태: 모두 완료면 완료, 하나라도 접수·완료면 접수, 아니면 발송. */
export function hubOverall(items: readonly HubItem[]): HubOverall {
  if (items.length === 0) return 'sent'
  if (items.every((i) => i.state === 'done')) return 'done'
  if (items.some((i) => i.state === 'received' || i.state === 'done')) return 'received'
  return 'sent'
}

// ── 표시 이름 가리기 ──────────────────────────────────────────────────────────

/** 이름에서 글자만 남긴다 — 숫자(전화번호·생년월일 등)는 이름에 섞여 있어도 버린다. */
function nameLetters(raw: string): string {
  return (raw ?? '').replace(/[\s\-_.]/g, '').replace(/[^가-힣ㄱ-ㅎA-Za-z○*]/g, '')
}

/**
 * 링크에 넣을 표시 이름 — 가운데를 가린다. (김세종 → 김○종, 홍길 → 홍○, 이미 가린 김○수 → 그대로)
 *  - 한 글자면 그대로, 두 글자면 첫 글자 + ○, 세 글자 이상은 첫·끝만 남기고 가운데를 ○로.
 */
export function maskDisplayName(raw: string): string {
  const s = nameLetters(raw)
  if (!s) return ''
  if (/[○*]/.test(s)) return s.slice(0, 12)
  const chars = [...s]
  if (chars.length === 1) return chars[0]
  if (chars.length === 2) return `${chars[0]}○`
  const middle = Math.min(chars.length - 2, 3)
  return `${chars[0]}${'○'.repeat(middle)}${chars[chars.length - 1]}`.slice(0, 12)
}

// ── 주소에 개인정보가 없는지 ───────────────────────────────────────────────────

/** 링크에 들어가면 안 되는 개인정보성 쿼리 키. */
const PII_QUERY_KEYS = new Set([
  'rrn', 'ssn', 'jumin', 'resident', 'birth', 'birthday', 'birth8', 'dob',
  'phone', 'mobile', 'tel', 'hp', 'caller', 'contact',
  'disease', 'dx', 'diagnosis', 'drug', 'med', 'medicine', 'medication',
  'pw', 'password', 'passwd', 'pass', 'name', 'patient', 'addr', 'address', 'account', 'acct'
])

const PHONE_LIKE = /(^|\D)01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}(\D|$)/
const RRN_LIKE = /(^|\D)\d{6}[-]?\d{7}(\D|$)/

/** 이 쿼리 키가 개인정보를 담는 자리인가. */
export function isPiiQueryKey(key: string): boolean {
  return PII_QUERY_KEYS.has((key ?? '').trim().toLowerCase())
}

/**
 * 완료 증빙 메모/링크 검사 — 문제가 없으면 null.
 *  - 500자 이하, 주민등록번호·휴대폰 번호 모양 금지
 *  - 안에 들어 있는 http(s) 링크는 기존 linkProblem 검사를 그대로 받는다.
 */
export function evidenceProblem(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  if (v.length > HUB_EVIDENCE_MAX) return `완료 증빙은 ${HUB_EVIDENCE_MAX}자 이하로 적어 주세요.`
  if (RRN_LIKE.test(v)) return '완료 증빙에 주민등록번호 같은 개인정보는 적을 수 없어요.'
  if (PHONE_LIKE.test(v)) return '완료 증빙에 휴대폰 번호는 적을 수 없어요.'
  const urls = v.match(/https?:\/\/[^\s]+/g) ?? []
  for (const u of urls) {
    const p = linkProblem(u)
    if (p) return `완료 증빙 링크: ${p}`
  }
  return null
}

/** 저장·전송 전 완료 증빙을 정리한다 — 개인정보가 섞였거나 너무 길면 빈 값. */
export function sanitizeCompletedEvidence(raw: string | null | undefined): string {
  const v = (raw ?? '').trim()
  if (!v || evidenceProblem(v)) return ''
  return v.slice(0, HUB_EVIDENCE_MAX)
}

/**
 * 고객이 누를 링크로 쓸 수 있는지 검사한다. 문제가 없으면 null, 있으면 이유.
 *  - http/https 주소만 허용(javascript:·data: 등 차단)
 *  - 쿼리 키가 개인정보성(rrn·phone·disease·password…)이거나 값에 전화번호·주민번호 모양이 있으면 거절
 */
export function linkProblem(raw: string): string | null {
  const u = (raw ?? '').trim()
  if (!u) return null
  if (u.length > 2048) return '링크가 너무 길어요. 짧은 링크를 넣어 주세요.'
  let parsed: URL
  try {
    parsed = new URL(u)
  } catch {
    return 'https:// 로 시작하는 링크를 넣어 주세요.'
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'https:// 로 시작하는 링크만 넣을 수 있어요.'
  }
  for (const k of parsed.searchParams.keys()) {
    if (isPiiQueryKey(k)) return `주민등록번호·휴대폰·질병명·비밀번호 같은 개인정보가 들어간 링크는 넣을 수 없어요 (${k}).`
  }
  if (PHONE_LIKE.test(u) || RRN_LIKE.test(u)) return '주민등록번호·휴대폰 번호가 들어간 링크는 넣을 수 없어요.'
  return null
}

/** 링크가 어떤 종류인지 — 심평원 간편인증 / 0원 PDF 업로드 / 그 밖의 링크. */
export function parseHiraSubLink(raw: string | undefined | null): { kind: 'auth' | 'upload' | 'other'; r: string; t: string } {
  try {
    const p = new URL(raw ?? '').searchParams
    const r = (p.get('r') ?? '').trim()
    const t = (p.get('t') ?? '').trim()
    if (p.get('hira-auth') === '1' && r && t) return { kind: 'auth', r, t }
    if (p.get('hira-upload') === '1' && r && t) return { kind: 'upload', r, t }
    return { kind: 'other', r, t }
  } catch {
    return { kind: 'other', r: '', t: '' }
  }
}

export function describeSubLink(raw: string | undefined | null): string {
  const u = (raw ?? '').trim()
  if (!u) return '링크 없음'
  const h = parseHiraSubLink(u)
  if (h.kind === 'auth') return '하이픈 간편인증 링크'
  if (h.kind === 'upload') return '0원 PDF 업로드 링크'
  return '외부 링크'
}

// ── 직렬화(base64url JSON) ────────────────────────────────────────────────────

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input)
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += B64_ALPHABET[b0 >> 2]
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)]
    if (i + 1 < bytes.length) out += B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)]
    if (i + 2 < bytes.length) out += B64_ALPHABET[b2 & 63]
  }
  return out
}

export function fromBase64Url(input: string): string | null {
  const s = (input ?? '').trim()
  if (!s || /[^A-Za-z0-9_-]/.test(s) || s.length % 4 === 1) return null
  const lookup: Record<string, number> = {}
  for (let i = 0; i < B64_ALPHABET.length; i += 1) lookup[B64_ALPHABET[i]] = i
  const bytes: number[] = []
  let buf = 0
  let bits = 0
  for (const ch of s) {
    const v = lookup[ch]
    if (v === undefined) return null
    buf = (buf << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buf >> bits) & 0xff)
      // 이미 읽은 비트는 버린다 — buf 가 32비트를 넘어 넘치지 않게
      buf &= bits > 0 ? (1 << bits) - 1 : 0
    }
  }
  try {
    return new TextDecoder().decode(new Uint8Array(bytes))
  } catch {
    return null
  }
}

interface WireItem {
  0: HubItemKey
  1: HubItemState
  2?: string
}
interface WirePayload {
  v: 1
  i: string
  n: string
  f: string
  d: string
  it: [HubItemKey, HubItemState, string?][]
}

/** 항목을 고정 순서·중복 제거로 정리한다. */
export function normalizeHubItems(items: readonly HubItem[]): HubItem[] {
  const seen = new Set<HubItemKey>()
  const out: HubItem[] = []
  for (const key of HUB_ITEM_ORDER) {
    const hit = items.find((i) => i && i.key === key)
    if (!hit || seen.has(key)) continue
    seen.add(key)
    const url = (hit.url ?? '').trim()
    out.push({ key, state: isHubItemState(hit.state) ? hit.state : 'todo', ...(url ? { url } : {}) })
  }
  return out.slice(0, HUB_MAX_ITEMS)
}

/** 링크의 `d` 값으로 바꿀 문자열 — 개인정보가 섞일 자리는 모두 걷어 낸 뒤 직렬화한다. */
export function encodeHubPayload(p: HubPayload): string {
  const items = normalizeHubItems(p.items).map((it) => {
    // 링크 안에 개인정보성 쿼리 키·전화번호 모양이 있으면 그 링크는 싣지 않는다.
    const safeUrl = it.url && !linkProblem(it.url) ? it.url : undefined
    const tuple: [HubItemKey, HubItemState, string?] = safeUrl ? [it.key, it.state, safeUrl] : [it.key, it.state]
    return tuple
  })
  const wire: WirePayload = {
    v: HUB_PAYLOAD_VERSION,
    i: (p.id ?? '').trim().slice(0, 40) || 'hub',
    n: maskDisplayName(p.name ?? ''),
    f: (p.fc ?? '').trim().replace(/[0-9]/g, '').slice(0, 30) || '담당 설계사',
    d: (p.createdAt ?? '').trim().slice(0, 10),
    it: items
  }
  return toBase64Url(JSON.stringify(wire))
}

function parseWire(raw: string): HubPayload | null {
  const text = fromBase64Url(raw)
  if (!text) return null
  let obj: unknown
  try {
    obj = JSON.parse(text)
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object') return null
  const w = obj as Partial<WirePayload>
  if (w.v !== HUB_PAYLOAD_VERSION) return null
  if (!Array.isArray(w.it) || w.it.length === 0) return null
  const items: HubItem[] = []
  for (const tuple of w.it) {
    if (!Array.isArray(tuple) || tuple.length < 2) continue
    const [k, s, u] = tuple as [unknown, unknown, unknown]
    if (!isHubItemKey(k) || !isHubItemState(s)) continue
    let url: string | undefined
    if (typeof u === 'string' && u.trim() && !linkProblem(u)) url = u.trim()
    // 심평원 조회는 실제 링크가 있어야 고객이 누를 수 있다 — 링크 없는 hira 는 버린다.
    if (k === 'hira' && !url) continue
    if (items.some((i) => i.key === k)) continue
    items.push({ key: k, state: s, ...(url ? { url } : {}) })
  }
  const norm = normalizeHubItems(items)
  if (norm.length === 0) return null
  return {
    id: typeof w.i === 'string' ? w.i.slice(0, 40) : 'hub',
    name: typeof w.n === 'string' ? maskDisplayName(w.n) : '',
    fc: typeof w.f === 'string' && w.f.trim() ? w.f.trim().slice(0, 30) : '담당 설계사',
    createdAt: typeof w.d === 'string' ? w.d.slice(0, 10) : '',
    items: norm
  }
}

/** 주소창 쿼리에서 요청서 읽기(?hub=1&d=..). */
export function parseCustomerHubParams(search: string): { linked: boolean; payload: HubPayload | null; error: string | null } {
  let p: URLSearchParams
  try {
    p = new URLSearchParams(search)
  } catch {
    return { linked: false, payload: null, error: null }
  }
  const linked = p.get(HUB_QUERY_KEY) === HUB_QUERY_VALUE
  if (!linked) return { linked: false, payload: null, error: null }
  const d = (p.get('d') ?? '').trim()
  if (!d || d.length > HUB_MAX_URL_LENGTH) {
    return { linked: true, payload: null, error: '링크가 올바르지 않습니다. 담당 설계사에게 받은 링크를 다시 열어 주세요.' }
  }
  const payload = parseWire(d)
  if (!payload) {
    return { linked: true, payload: null, error: '링크가 올바르지 않거나 만료되었습니다. 담당 설계사에게 새 링크를 요청해 주세요.' }
  }
  return { linked: true, payload, error: null }
}

export function normalizeHubOrigin(origin: string): string {
  return (origin ?? '').trim().replace(/\/+$/, '')
}

/** 고객에게 보낼 '한 장 링크'. */
export function buildCustomerHubUrl(origin: string, payload: HubPayload): string {
  return `${normalizeHubOrigin(origin)}/?${HUB_QUERY_KEY}=${HUB_QUERY_VALUE}&d=${encodeHubPayload(payload)}`
}

/** 카톡에 붙여넣을 3줄 안내 문구(링크 포함). */
export function buildHubShareText(input: { customerName: string; brandName: string; url: string; itemCount: number }): string {
  const name = maskDisplayName(input.customerName ?? '')
  const who = name ? `${name}님, ` : ''
  const count = Math.max(1, Math.floor(Number(input.itemCount) || 1))
  return [
    `[${input.brandName}] ${who}요청드릴 일을 한 장으로 정리했어요.`,
    `링크를 열고 할 일 ${count}개 중 필요한 것부터 눌러 주세요.`,
    input.url
  ].join('\n')
}

/** FC 입력 검사 — 이름·항목 수·링크. 문제가 없으면 ok:true. */
export function validateHubDraft(input: {
  name: string
  include: Partial<Record<HubItemKey, boolean>>
  links: Partial<Record<HubItemKey, string>>
}): { ok: true } | { ok: false; error: string } {
  const masked = maskDisplayName(input.name ?? '')
  if (!masked) return { ok: false, error: '고객 이름을 넣어 주세요. (링크에는 가운데를 가린 이름만 들어가요)' }
  const keys = HUB_ITEM_ORDER.filter((k) => input.include?.[k])
  if (keys.length === 0) return { ok: false, error: '요청할 항목을 1개 이상 골라 주세요.' }
  if (keys.length > HUB_MAX_ITEMS) return { ok: false, error: `한 장에는 ${HUB_MAX_ITEMS}개까지 담을 수 있어요.` }
  for (const k of keys) {
    const url = (input.links?.[k] ?? '').trim()
    const problem = linkProblem(url)
    if (problem) return { ok: false, error: `${hubItemMeta(k).short}: ${problem}` }
    if (k === 'hira' && !url) return { ok: false, error: '심평원 조회는 고객이 누를 링크가 있어야 해요. 링크를 붙여넣거나 [링크 만들기]를 눌러 주세요.' }
  }
  return { ok: true }
}

/** 불투명 요청 id — 개인정보 없이 무작위. */
export function makeHubId(random: () => number = Math.random, now: number = Date.now()): string {
  const rnd = Math.floor(Math.abs(random()) * 0x7fffffff).toString(36).padStart(6, '0').slice(0, 6)
  const time = Math.floor(now / 1000).toString(36).slice(-5)
  return `h${time}${rnd}`
}

export function isHubHandoffStatus(v: unknown): v is HubHandoffStatus {
  return v === 'assigned' || v === 'pending_handoff' || v === 'overdue'
}

// ── 서버 동기화 토큰 링크(?hub=1&token=…) ────────────────────────────────────────

/**
 * 공개 링크 토큰 모양 검사 — 서버가 만든 64자리 hex(UUID 2개)나 같은 길이의 불투명 토큰만.
 * 순번·숫자 id·개인정보 모양은 토큰으로 받지 않는다.
 */
export function isValidHubToken(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{24,128}$/.test(token)
}

/** 주소에서 서버 토큰 링크(?hub=1&token=…)를 읽는다. 토큰이 없으면 token:null(기존 d= 링크). */
export function parseHubServerToken(search: string): { linked: boolean; token: string | null; error: string | null } {
  let p: URLSearchParams
  try {
    p = new URLSearchParams(search)
  } catch {
    return { linked: false, token: null, error: null }
  }
  const linked = p.get(HUB_QUERY_KEY) === HUB_QUERY_VALUE
  if (!linked) return { linked: false, token: null, error: null }
  const raw = p.get(HUB_TOKEN_QUERY_KEY)
  if (raw === null) return { linked: true, token: null, error: null }
  const t = raw.trim()
  if (!isValidHubToken(t)) {
    return { linked: true, token: null, error: '링크가 올바르지 않습니다. 담당 설계사에게 받은 링크를 다시 열어 주세요.' }
  }
  return { linked: true, token: t, error: null }
}

/** 서버 동기화 공개 링크. */
export function buildServerHubUrl(origin: string, token: string): string {
  return `${normalizeHubOrigin(origin)}/?${HUB_QUERY_KEY}=${HUB_QUERY_VALUE}&${HUB_TOKEN_QUERY_KEY}=${encodeURIComponent(token)}`
}

/** 고객 기기 진행 표시(localStorage)의 키 — 토큰 앞부분만 쓴다. */
export function hubPublicLocalId(token: string): string {
  return `srv:${(token ?? '').slice(0, 24)}`
}

/** 서버 공개 RPC 가 돌려준 사유 → 고객 화면 안내 문구. */
export const HUB_SERVER_REASON_MESSAGE: Record<string, string> = {
  invalid: '링크가 올바르지 않습니다. 담당 설계사에게 받은 링크를 다시 열어 주세요.',
  revoked: '이 링크는 담당 설계사가 폐기했어요. 담당 설계사에게 새 링크를 요청해 주세요.',
  expired: '이 링크는 만료되었어요. 담당 설계사에게 새 링크를 요청해 주세요.',
  unavailable: '지금은 링크를 확인할 수 없어요. 잠시 후 다시 열어 주세요.'
}

export function hubServerReasonMessage(reason: string | null | undefined): string {
  return HUB_SERVER_REASON_MESSAGE[String(reason ?? 'invalid')] ?? HUB_SERVER_REASON_MESSAGE.invalid
}

/**
 * 공개 RPC(get_customer_request_hub) 응답을 고객 화면 요청서로 바꾼다.
 *  - ok:false → 사유별 안내 문구(만료·폐기·잘못된 토큰)
 *  - 최소 반환만 꺼내 쓴다 — 이름은 다시 한 번 가리고(김세종→김○종), 담당자·기한·증빙·연락처 같은
 *    서버에 더 붙어 있어도 화면 요청서에는 담지 않는다.
 */
export function hubPayloadFromServerResponse(token: string, raw: unknown): { payload: HubPayload | null; error: string | null } {
  const invalidErr = hubServerReasonMessage('invalid')
  if (!raw || typeof raw !== 'object') return { payload: null, error: invalidErr }
  const r = raw as Record<string, unknown>
  if (r.ok !== true) return { payload: null, error: hubServerReasonMessage(typeof r.reason === 'string' ? r.reason : 'invalid') }
  const rawItems = Array.isArray(r.items) ? r.items : []
  const items: HubItem[] = []
  for (const it of rawItems) {
    if (!it || typeof it !== 'object') continue
    const o = it as Record<string, unknown>
    if (!isHubItemKey(o.key) || !isHubItemState(o.state)) continue
    let url: string | undefined
    if (typeof o.url === 'string' && o.url.trim() && !linkProblem(o.url)) url = o.url.trim()
    if (o.key === 'hira' && !url) continue
    if (items.some((x) => x.key === o.key)) continue
    items.push({ key: o.key, state: o.state, ...(url ? { url } : {}) })
  }
  const norm = normalizeHubItems(items)
  if (norm.length === 0) return { payload: null, error: invalidErr }
  const fcRaw = typeof r.fc === 'string' ? r.fc.replace(/[0-9]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) : ''
  return {
    payload: {
      id: hubPublicLocalId(token),
      name: maskDisplayName(typeof r.name === 'string' ? r.name : ''),
      fc: fcRaw || '담당 설계사',
      createdAt: typeof r.createdAt === 'string' ? r.createdAt.slice(0, 10) : '',
      items: norm
    },
    error: null
  }
}

/** 서버 customer_request_hubs 행(항목 조인 포함) 모양. */
export interface ServerHubRow {
  id?: unknown
  token?: unknown
  display_name?: unknown
  fc_label?: unknown
  created_at?: unknown
  updated_at?: unknown
  assignee_staff_id?: unknown
  due_at?: unknown
  handoff_status?: unknown
  completed_evidence?: unknown
  expires_at?: unknown
  revoked_at?: unknown
  customer_request_hub_items?: unknown
}

/** 서버 허브 행 → FC 기록 한 건. 항목이 없거나 id 가 없으면 null. */
export function trackerEntryFromServerHub(row: ServerHubRow | null | undefined): HubTrackerEntry | null {
  if (!row || typeof row !== 'object') return null
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  if (!id) return null
  const rawItems = Array.isArray(row.customer_request_hub_items) ? row.customer_request_hub_items : []
  const items: HubItem[] = []
  for (const it of rawItems) {
    if (!it || typeof it !== 'object') continue
    const o = it as Record<string, unknown>
    if (!isHubItemKey(o.item_key) || !isHubItemState(o.state)) continue
    let url: string | undefined
    if (typeof o.url === 'string' && o.url.trim() && !linkProblem(o.url)) url = o.url.trim()
    if (o.item_key === 'hira' && !url) continue
    if (items.some((x) => x.key === o.item_key)) continue
    items.push({ key: o.item_key, state: o.state, ...(url ? { url } : {}) })
  }
  const norm = normalizeHubItems(items)
  if (norm.length === 0) return null
  const createdIso = typeof row.created_at === 'string' ? row.created_at : ''
  const updatedIso = typeof row.updated_at === 'string' ? row.updated_at : ''
  const revokedIso = typeof row.revoked_at === 'string' ? row.revoked_at : undefined
  const assigneeStaffId = typeof row.assignee_staff_id === 'string' && row.assignee_staff_id.trim() ? row.assignee_staff_id.trim() : undefined
  const dueAt = kstDateKeyFromIso(typeof row.due_at === 'string' ? row.due_at : undefined)
  const handoffStatus = isHubHandoffStatus(row.handoff_status) ? row.handoff_status : undefined
  const completedEvidence = sanitizeCompletedEvidence(typeof row.completed_evidence === 'string' ? row.completed_evidence : '') || undefined
  const token = isValidHubToken(row.token) ? row.token : undefined
  const fcRaw = typeof row.fc_label === 'string' ? row.fc_label.replace(/[0-9]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) : ''
  return {
    id: `srv_${id.slice(0, 8)}`,
    name: maskDisplayName(typeof row.display_name === 'string' ? row.display_name : ''),
    fc: fcRaw || '담당 설계사',
    createdAt: kstDateKeyFromIso(createdIso) ?? hubDateKey(),
    sentAt: createdIso,
    items: norm,
    ...(assigneeStaffId ? { assigneeStaffId } : {}),
    ...(dueAt ? { dueAt } : {}),
    ...(handoffStatus ? { handoffStatus } : {}),
    ...(completedEvidence ? { completedEvidence } : {}),
    serverId: id,
    ...(token ? { serverToken: token } : {}),
    ...(updatedIso ? { updatedAt: updatedIso } : {}),
    ...(revokedIso ? { revokedAt: revokedIso } : {})
  }
}

/**
 * 서버 허브 목록을 이 기기 기록과 합친다 — 같은 serverId 는 서버 정보가 기준이고,
 * 항목 상태는 더 앞선 쪽(완료 > 접수 > 할 일)이 이긴다. 서버에 없는 기기 전용 기록은 그대로 둔다.
 */
export function mergeServerHubs(local: readonly HubTrackerEntry[], rows: readonly (ServerHubRow | null | undefined)[]): HubTrackerEntry[] {
  const serverEntries = rows
    .map((r) => trackerEntryFromServerHub(r))
    .filter((e): e is HubTrackerEntry => Boolean(e))
  const serverIds = new Set(serverEntries.map((e) => e.serverId))
  const mergedServer = serverEntries.map((se) => {
    const loc = local.find((e) => e.serverId && e.serverId === se.serverId)
    if (!loc) return se
    const items = normalizeHubItems(
      se.items.map((si) => {
        const li = loc.items.find((x) => x.key === si.key)
        if (!li) return si
        const state = mergeHubState(si.state, li.state)
        const url = si.url ?? li.url
        return url ? { ...si, state, url } : { ...si, state }
      })
    )
    const next: HubTrackerEntry = { ...se, items }
    if (!next.serverToken && isValidHubToken(loc.serverToken)) next.serverToken = loc.serverToken
    return next
  })
  const hiddenLocals = local.filter((e) => e.serverId && !serverIds.has(e.serverId))
  const localsOnly = local.filter((e) => !e.serverId)
  const combined = [...mergedServer, ...hiddenLocals, ...localsOnly]
  combined.sort((a, b) => {
    const ta = Date.parse(a.updatedAt || a.sentAt || a.createdAt) || 0
    const tb = Date.parse(b.updatedAt || b.sentAt || b.createdAt) || 0
    return tb - ta
  })
  return combined.slice(0, 50)
}

/** 만든 날짜 키 (YYYY-MM-DD, 기기 로컬). */
export function hubDateKey(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** YYYY-MM-DD 날짜 키에 일수를 더한다(시간대 영향 없는 달력 계산). */
export function addDaysToDateKey(dateKey: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateKey ?? '').slice(0, 10))
  if (!m) return ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

/** 기본 처리기한 — 오늘(KST 기기 날짜)로부터 3일 뒤. */
export function defaultHubDueDate(now: Date = new Date(), days: number = HUB_DEFAULT_DUE_DAYS): string {
  return addDaysToDateKey(hubDateKey(now), days)
}

/** 서버 timestamptz(ISO) → 한국 날짜 키(YYYY-MM-DD). */
export function kstDateKeyFromIso(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return undefined
  return new Date(t + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** 처리기한 날짜 키 → 그날 끝(23:59:59 KST) timestamptz ISO. */
export function kstDateKeyToIsoEnd(dateKey: string | null | undefined): string | undefined {
  const k = (dateKey ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return undefined
  return new Date(`${k}T23:59:59+09:00`).toISOString()
}

// ── 책임성 기본값·상태·배지 ─────────────────────────────────────────────────────

export interface HubAccountabilityDefaults {
  assigneeStaffId?: string
  assigneeName?: string
  dueAt: string
  handoffStatus: HubHandoffStatus
  completedEvidence: string
}

/**
 * 새 요청의 책임성 기본값 — 담당자가 있으면 assigned, 없으면 pending_handoff(미처리).
 * 처리기한은 기본 3일 뒤, 완료 증빙은 빈 값에서 시작한다.
 */
export function defaultHubAccountability(input: {
  now?: Date
  assigneeStaffId?: string | null
  assigneeName?: string | null
  dueDays?: number
} = {}): HubAccountabilityDefaults {
  const now = input.now ?? new Date()
  const assigneeStaffId = (input.assigneeStaffId ?? '').trim().slice(0, 64) || undefined
  const assigneeName = (input.assigneeName ?? '').trim().replace(/[0-9]/g, '').slice(0, 30) || undefined
  return {
    ...(assigneeStaffId ? { assigneeStaffId } : {}),
    ...(assigneeName ? { assigneeName } : {}),
    dueAt: defaultHubDueDate(now, input.dueDays ?? HUB_DEFAULT_DUE_DAYS),
    handoffStatus: assigneeStaffId ? 'assigned' : 'pending_handoff',
    completedEvidence: ''
  }
}

function isAllDone(items: readonly HubItem[]): boolean {
  return items.length > 0 && items.every((i) => i.state === 'done')
}

/**
 * 지금 보여 줄 인계 상태를 계산한다.
 *  - 미완료 + 처리기한 지남 → overdue(지연)
 *  - 담당자 없음 → pending_handoff(미처리·인계 대기)
 *  - 그 밖에는 assigned(담당 지정 · 처리 중)
 */
export function effectiveHandoffStatus(
  entry: { items: readonly HubItem[]; assigneeStaffId?: string; assigneeName?: string; dueAt?: string; handoffStatus?: HubHandoffStatus },
  todayKey: string
): HubHandoffStatus {
  if (!isAllDone(entry.items) && entry.dueAt && entry.dueAt.slice(0, 10) < todayKey) return 'overdue'
  // 서버 직원 id 가 없어도(기기 저장 임시) 담당자 이름만 있으면 담당 지정으로 본다.
  if (!entry.assigneeStaffId && !entry.assigneeName) return 'pending_handoff'
  return 'assigned'
}

export interface HubAccountabilityBadge {
  kind: 'overdue' | 'unassigned' | 'pending_handoff' | 'assigned' | 'done_no_evidence' | 'done_evidence'
  label: string
  tone: HubAccountabilityTone
}

/** FC 관리 화면의 책임성 배지 — 지연·미처리(담당자 없음)를 먼저 강조한다. */
export function hubAccountabilityBadge(
  entry: { items: readonly HubItem[]; assigneeStaffId?: string; assigneeName?: string; dueAt?: string; handoffStatus?: HubHandoffStatus; completedEvidence?: string },
  todayKey: string
): HubAccountabilityBadge {
  if (isAllDone(entry.items)) {
    return (entry.completedEvidence ?? '').trim()
      ? { kind: 'done_evidence', label: '완료 · 증빙 있음', tone: 'good' }
      : { kind: 'done_no_evidence', label: '완료 · 증빙 필요', tone: 'warn' }
  }
  const eff = effectiveHandoffStatus(entry, todayKey)
  if (eff === 'overdue') return { kind: 'overdue', label: '지연 · 기한 지남', tone: 'danger' }
  if (!entry.assigneeStaffId && !entry.assigneeName) return { kind: 'unassigned', label: '미처리 · 담당자 없음', tone: 'danger' }
  if (entry.handoffStatus === 'pending_handoff') return { kind: 'pending_handoff', label: '인계 대기', tone: 'warn' }
  return { kind: 'assigned', label: '처리 중', tone: 'info' }
}

// ── FC 발송/접수/완료 기록 (이 기기 localStorage) ──────────────────────────────

const TRACKER_KEY = 'sj-os:customer-hub:tracker:v1'
const PROGRESS_PREFIX = 'sj-os:customer-hub:progress:v1:'

export interface HubTrackerEntry {
  id: string
  name: string
  fc: string
  createdAt: string
  sentAt: string
  items: HubItem[]
  /** 건별 담당자(직원 profiles.id) */
  assigneeStaffId?: string
  /** 담당자 표시 이름(숫자 제거) */
  assigneeName?: string
  /** 처리기한 (YYYY-MM-DD, 한국 날짜) */
  dueAt?: string
  /** 인계 상태 — assigned / pending_handoff / overdue */
  handoffStatus?: HubHandoffStatus
  /** 완료 증빙 메모/링크 (500자 이하, 개인정보 금지) */
  completedEvidence?: string
  /** 서버 동기화된 허브 id·토큰(있을 때만). 없으면 기기 저장(임시). */
  serverId?: string
  serverToken?: string
  updatedAt?: string
  revokedAt?: string
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function sanitizeEntry(raw: unknown): HubTrackerEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Partial<HubTrackerEntry>
  if (typeof e.id !== 'string' || !e.id.trim()) return null
  if (!Array.isArray(e.items)) return null
  const items: HubItem[] = []
  for (const it of e.items) {
    if (!it || !isHubItemKey((it as HubItem).key) || !isHubItemState((it as HubItem).state)) continue
    const rawUrl = typeof (it as HubItem).url === 'string' ? ((it as HubItem).url as string).trim() : ''
    const url = rawUrl && !linkProblem(rawUrl) ? rawUrl : undefined
    if ((it as HubItem).key === 'hira' && !url) continue
    if (items.some((x) => x.key === (it as HubItem).key)) continue
    items.push({ key: (it as HubItem).key, state: (it as HubItem).state, ...(url ? { url } : {}) })
  }
  const norm = normalizeHubItems(items)
  if (norm.length === 0) return null
  const assigneeStaffId = typeof e.assigneeStaffId === 'string' && e.assigneeStaffId.trim() ? e.assigneeStaffId.trim().slice(0, 64) : undefined
  const assigneeName = typeof e.assigneeName === 'string' ? e.assigneeName.trim().replace(/[0-9]/g, '').slice(0, 30) || undefined : undefined
  const dueAt = typeof e.dueAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.dueAt.slice(0, 10)) ? e.dueAt.slice(0, 10) : undefined
  const handoffStatus = isHubHandoffStatus(e.handoffStatus) ? e.handoffStatus : undefined
  const completedEvidence = sanitizeCompletedEvidence(typeof e.completedEvidence === 'string' ? e.completedEvidence : '') || undefined
  const serverId = typeof e.serverId === 'string' && e.serverId.trim() ? e.serverId.trim().slice(0, 64) : undefined
  const serverToken = isValidHubToken(e.serverToken) ? e.serverToken : undefined
  const updatedAt = typeof e.updatedAt === 'string' && e.updatedAt.trim() ? e.updatedAt.slice(0, 40) : undefined
  const revokedAt = typeof e.revokedAt === 'string' && e.revokedAt.trim() ? e.revokedAt.slice(0, 40) : undefined
  return {
    id: e.id.slice(0, 40),
    name: maskDisplayName(typeof e.name === 'string' ? e.name : ''),
    fc: typeof e.fc === 'string' && e.fc.trim() ? e.fc.trim().slice(0, 30) : '담당 설계사',
    createdAt: typeof e.createdAt === 'string' ? e.createdAt.slice(0, 10) : '',
    sentAt: typeof e.sentAt === 'string' ? e.sentAt : '',
    items: norm,
    ...(assigneeStaffId ? { assigneeStaffId } : {}),
    ...(assigneeName ? { assigneeName } : {}),
    ...(dueAt ? { dueAt } : {}),
    ...(handoffStatus ? { handoffStatus } : {}),
    ...(completedEvidence ? { completedEvidence } : {}),
    ...(serverId ? { serverId } : {}),
    ...(serverToken ? { serverToken } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(revokedAt ? { revokedAt } : {})
  }
}

export function readHubTracker(): HubTrackerEntry[] {
  const s = storage()
  if (!s) return []
  try {
    const parsed = JSON.parse(s.getItem(TRACKER_KEY) ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map(sanitizeEntry).filter((x): x is HubTrackerEntry => Boolean(x)).slice(0, 50)
  } catch {
    return []
  }
}

export function writeHubTracker(entries: readonly HubTrackerEntry[]): void {
  const s = storage()
  if (!s) return
  try {
    s.setItem(TRACKER_KEY, JSON.stringify(entries.slice(0, 50)))
  } catch {
    /* 저장이 막혀도(사파리 프라이빗 등) 이번 화면은 계속 동작 */
  }
}

export function addHubTrackerEntry(entries: readonly HubTrackerEntry[], entry: HubTrackerEntry): HubTrackerEntry[] {
  return [entry, ...entries.filter((e) => e.id !== entry.id)].slice(0, 50)
}

/** 항목 상태를 다음 칸으로 돌린다 — 할 일 → 접수됨 → 완료 → 할 일 (FC가 직접 기록). */
export function updateHubTrackerItem(
  entries: readonly HubTrackerEntry[],
  id: string,
  key: HubItemKey,
  state?: HubItemState,
  todayKey: string = hubDateKey()
): HubTrackerEntry[] {
  return entries.map((e) => {
    if (e.id !== id) return e
    const items = e.items.map((it) => (it.key === key ? { ...it, state: state ?? nextHubState(it.state) } : it))
    const next: HubTrackerEntry = { ...e, items }
    next.handoffStatus = effectiveHandoffStatus(next, todayKey)
    return next
  })
}

export interface HubAccountabilityPatch {
  assigneeStaffId?: string | null
  assigneeName?: string | null
  dueAt?: string | null
  handoffStatus?: HubHandoffStatus
  completedEvidence?: string | null
}

/**
 * 담당자 · 처리기한 · 완료 증빙을 바꾸고 인계 상태를 다시 계산한다.
 * 완료 증빙에 개인정보(주민번호·휴대폰·개인정보 링크)가 있으면 빈 값으로 버린다.
 */
export function updateHubTrackerAccountability(
  entries: readonly HubTrackerEntry[],
  id: string,
  patch: HubAccountabilityPatch,
  todayKey: string = hubDateKey()
): HubTrackerEntry[] {
  return entries.map((e) => {
    if (e.id !== id) return e
    const assigneeStaffId =
      patch.assigneeStaffId !== undefined ? (patch.assigneeStaffId ?? '').trim().slice(0, 64) || undefined : e.assigneeStaffId
    const assigneeName =
      patch.assigneeName !== undefined
        ? (patch.assigneeName ?? '').trim().replace(/[0-9]/g, '').slice(0, 30) || undefined
        : e.assigneeName
    const dueRaw = patch.dueAt !== undefined ? (patch.dueAt ?? '').slice(0, 10) : e.dueAt
    const dueAt = dueRaw && /^\d{4}-\d{2}-\d{2}$/.test(dueRaw) ? dueRaw : undefined
    const completedEvidence =
      patch.completedEvidence !== undefined
        ? sanitizeCompletedEvidence(patch.completedEvidence ?? '') || undefined
        : e.completedEvidence
    const next: HubTrackerEntry = { ...e, assigneeStaffId, assigneeName, dueAt, completedEvidence }
    if (!assigneeStaffId) delete next.assigneeStaffId
    if (!assigneeName) delete next.assigneeName
    if (!dueAt) delete next.dueAt
    if (!completedEvidence) delete next.completedEvidence
    next.handoffStatus = patch.handoffStatus ?? effectiveHandoffStatus(next, todayKey)
    return next
  })
}

/** 서버 동기화 결과를 기록에 붙인다 — 같은 기기에 토큰·id 를 남겨 다음 동기화가 이어지게. */
export function setHubTrackerServerLink(
  entries: readonly HubTrackerEntry[],
  id: string,
  link: { serverId?: string; serverToken?: string; updatedAt?: string }
): HubTrackerEntry[] {
  return entries.map((e) => {
    if (e.id !== id) return e
    const next: HubTrackerEntry = { ...e }
    if (link.serverId) next.serverId = link.serverId.slice(0, 64)
    if (isValidHubToken(link.serverToken)) next.serverToken = link.serverToken
    if (link.updatedAt) next.updatedAt = link.updatedAt.slice(0, 40)
    return next
  })
}

/** 허브를 폐기 표시한다(로컬 기록용 — 서버 revoked_at 은 sync 가 따로 기록). */
export function markHubTrackerRevoked(entries: readonly HubTrackerEntry[], id: string, at: string = new Date().toISOString()): HubTrackerEntry[] {
  return entries.map((e) => (e.id === id ? { ...e, revokedAt: at } : e))
}

export function removeHubTrackerEntry(entries: readonly HubTrackerEntry[], id: string): HubTrackerEntry[] {
  return entries.filter((e) => e.id !== id)
}

/** 기록 한 건을 링크의 요청서로 바꾼다 — 지금 상태(발송/접수/완료)를 그대로 링크에 담는다. */
export function trackerEntryToPayload(entry: HubTrackerEntry): HubPayload {
  return { id: entry.id, name: entry.name, fc: entry.fc, createdAt: entry.createdAt, items: entry.items }
}

export function buildHubTrackerUrl(origin: string, entry: HubTrackerEntry): string {
  if (isValidHubToken(entry.serverToken)) return buildServerHubUrl(origin, entry.serverToken)
  return buildCustomerHubUrl(origin, trackerEntryToPayload(entry))
}

export function buildHubTrackerShareText(entry: HubTrackerEntry, brandName: string, origin: string): string {
  return buildHubShareText({
    customerName: entry.name,
    brandName,
    url: buildHubTrackerUrl(origin, entry),
    itemCount: entry.items.length
  })
}

// ── 고객 화면 진행 표시 (고객 기기 localStorage) ───────────────────────────────

export function readHubProgress(hubId: string): Record<string, HubItemState> {
  const s = storage()
  if (!s || !hubId) return {}
  try {
    const parsed = JSON.parse(s.getItem(`${PROGRESS_PREFIX}${hubId}`) ?? '{}') as Record<string, unknown>
    const out: Record<string, HubItemState> = {}
    for (const k of HUB_ITEM_ORDER) {
      const v = parsed?.[k]
      if (isHubItemState(v) && v !== 'todo') out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

export function writeHubProgress(hubId: string, progress: Record<string, HubItemState>): void {
  const s = storage()
  if (!s || !hubId) return
  try {
    s.setItem(`${PROGRESS_PREFIX}${hubId}`, JSON.stringify(progress))
  } catch {
    /* ignore */
  }
}

/** 고객이 항목을 눌렀을 때 접수됨으로(이미 완료면 그대로) 올려 저장한다. */
export function markHubItemLocal(hubId: string, key: HubItemKey, state: HubItemState): Record<string, HubItemState> {
  const cur = readHubProgress(hubId)
  const prev = cur[key] ?? 'todo'
  const next = mergeHubState(prev, state)
  const out = { ...cur, [key]: next }
  writeHubProgress(hubId, out)
  return out
}
