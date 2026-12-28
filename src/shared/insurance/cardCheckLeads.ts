/**
 * 지점장 명함 QR '1분 무료체크' 신청 리드 공용 규칙 (엣지 함수 · 화면 · 테스트 공용).
 *
 * 표: public.card_check_leads (supabase/migrations/20261228_card_check_leads.sql)
 *  - 11명 지점장의 개별 구글 폼 응답이 통합 구글 시트 'SJ-INVEST-팀-1분무료체크-통합응답'의
 *    탭({이름})에 쌓인다 → Apps Script(docs/card-check-apps-script.gs)가 새 행을
 *    Edge Function ingest-card-check-lead 로 POST → service_role 로 이 표에 멱등 저장.
 *  - source_key: '{form_id}:{submitted_at ISO}' — 같은 응답이 다시 와도 한 번만 저장.
 *  - answers(jsonb): 12문항 예/아니요(items) + '예 선택 시' 금액/내용 5칸(detail) + 자유작성 + 동의.
 *
 * 엣지 함수(supabase/functions/ingest-card-check-lead/index.ts)가 이 파일을 그대로 import 한다
 * (ingest-enfax-otp · send-hira-link-sms 와 같은 방식, 상대경로는 .ts 확장자까지 적는다).
 */

export const CARD_CHECK_LEADS_TABLE = 'card_check_leads'
export const CARD_CHECK_LEADS_MIGRATION_FILE = '20261228_card_check_leads.sql'
export const CARD_CHECK_WEBHOOK_FUNCTION = 'ingest-card-check-lead'
export const CARD_CHECK_WEBHOOK_TOKEN_ENV = 'CARD_CHECK_WEBHOOK_TOKEN'
export const CARD_CHECK_WEBHOOK_TOKEN_HEADER = 'x-webhook-token'
export const CARD_CHECK_WEBHOOK_URL =
  'https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/ingest-card-check-lead'
export const CARD_CHECK_SHEET_ID = '1DEM9IKcxNYBs8S4KY6SMlLIfdafrTSMi0z0evJBBkK4'
export const CARD_CHECK_SHEET_NAME = 'SJ-INVEST-팀-1분무료체크-통합응답'

/** 한 요청에 받을 수 있는 최대 건수(백필 한 번에 전 직원 행을 나눠 보낸다). */
export const CARD_CHECK_BATCH_LIMIT = 1000

// ── 지점장 11명 (통합 시트 탭 이름 = 이름, 개별 폼 ID · 번호) ─────────────────────────
export interface CardCheckTeamMember {
  name: string
  phone: string
  formId: string
}

export const CARD_CHECK_TEAM: readonly CardCheckTeamMember[] = Object.freeze([
  { name: '오창연', phone: '010-8466-1620', formId: '1e4DcSV2ie-wac1utnpnC021IurpPXhkaiAJLvCC50WQ' },
  { name: '박상원', phone: '010-5084-0557', formId: '1kgYqEJpq6RR8sDMRe6VczhQ3HmStnTLgjVoGGgmHEP8' },
  { name: '최재동', phone: '010-9372-0727', formId: '1kxX2VDltIyyZnCTiteJfFwYVaplM4YbjP9i-lPph8vM' },
  { name: '이민형', phone: '010-6626-5294', formId: '1YfAQsoHEtNPDyWdMJ4taGf_5Pn3QS-AiLQ8bBRrwUL0' },
  { name: '김관훈', phone: '010-4446-5399', formId: '1am8wAvL0ceZnHoqF58DZ9Swk_4aE3Vs-TuC721ITHSk' },
  { name: '전영수', phone: '010-7210-7849', formId: '1rfnyFxpeS-9vBgTcnPjsXotouU_oXEPifKuJ5_hKRlc' },
  { name: '신의진', phone: '010-2488-2583', formId: '1SmcF5F45_bOIo6h7PTj5bCbt6GRnSX8YjfMhjiaQBwM' },
  { name: '최제우', phone: '010-9128-3970', formId: '1-lcYQZGh2M5nc9K06CE5lM-JUrmyalJ-dQAONiyGgBY' },
  { name: '장한유', phone: '010-3311-1514', formId: '1L5RS5s65JYzKngk4D1bxHhN35-FnxQWbHwMgpNTT-4A' },
  { name: '이웅범', phone: '010-4782-9759', formId: '11xIqVAWfr-HnbFlh7djCeg-xo3kYBSNSuuh_4Xu4IIA' },
  { name: '유성광', phone: '010-9907-9610', formId: '1F_MnnHTS55hT48Iw6_PIU-nt1GwZWSg9DHvEnPBOda0' }
])

export function findCardCheckMember(name: unknown): CardCheckTeamMember | undefined {
  const n = String(name ?? '').trim()
  if (!n) return undefined
  return CARD_CHECK_TEAM.find((m) => m.name === n)
}

export function cardCheckMemberByFormId(formId: unknown): CardCheckTeamMember | undefined {
  const f = String(formId ?? '').trim()
  if (!f) return undefined
  return CARD_CHECK_TEAM.find((m) => m.formId === f)
}

// ── 폼 문항 (개별 폼 21개 항목 = 12문항 예/아니요 + 금액·내용 5칸 + 자유작성 + 성함 + 연락처 + 동의) ──
export type CardCheckCategory = '보험' | '세무' | '광고·AI'

export interface CardCheckQuestion {
  key: string
  no: string
  category: CardCheckCategory
  question: string
  detailLabel?: string
  detailHint?: string
}

export const CARD_CHECK_QUESTIONS: readonly CardCheckQuestion[] = Object.freeze([
  { key: 'q1', no: '①', category: '보험', question: '암 진단비, 얼마 나오시는지 아시나요?', detailLabel: '① 암 진단비 금액', detailHint: '예: 5,000만원' },
  { key: 'q2', no: '②', category: '보험', question: '5대골절 vs 골절진단비, 뭐가 더 좋나요?' },
  { key: 'q3', no: '③', category: '보험', question: '숨은 보험금 찾기, 해 보셨나요?' },
  { key: 'q4', no: '④', category: '보험', question: '월 20만원×20년 = 4,800만원, 아시나요?' },
  { key: 'q5', no: '⑤', category: '세무', question: '기장비·조정료, 얼마나 내고 계신가요?', detailLabel: '⑤ 기장비·조정료 금액', detailHint: '예: 월 15만원 / 조정료 50만원' },
  { key: 'q6', no: '⑥', category: '세무', question: '이월액 체크, 해 보셨나요?' },
  { key: 'q7', no: '⑦', category: '세무', question: '경정청구 체크, 하셨나요?' },
  { key: 'q8', no: '⑧', category: '세무', question: '경조사 혜택, 얼마나 받으시나요?', detailLabel: '⑧ 경조사 혜택 금액/내용', detailHint: '예: 축의금 100만원' },
  { key: 'q9', no: '⑨', category: '광고·AI', question: '네이버·당근·인스타, 어디 하셨나요?', detailLabel: '⑨ 사용 중인 광고 채널', detailHint: '예: 네이버, 인스타' },
  { key: 'q10', no: '⑩', category: '광고·AI', question: '매달 광고비, 얼마나 지출하시나요?', detailLabel: '⑩ 월 광고비 금액', detailHint: '예: 월 100만원' },
  { key: 'q11', no: '⑪', category: '광고·AI', question: '매출 대비 효과, 보고 계신가요?' },
  { key: 'q12', no: '⑫', category: '광고·AI', question: 'AI시대 광고, AI 노출 시켜 놓으셨나요?' }
])

/** 구글 시트 폼 응답의 21개 항목(타임스탬프 다음부터) 순서 — 배열 입력을 정규화할 때 쓴다. */
export const CARD_CHECK_FIELD_ORDER: readonly string[] = Object.freeze([
  'q1', 'q1Detail', 'q2', 'q3', 'q4', 'q5', 'q5Detail', 'q6', 'q7', 'q8', 'q8Detail',
  'q9', 'q9Detail', 'q10', 'q10Detail', 'q11', 'q12', 'freeText', 'customerName', 'customerPhone', 'consent'
])

export const CARD_CHECK_FREE_TEXT_LABEL = '가장 궁금한 번호 (자유 작성)'
export const CARD_CHECK_CONSENT_LABEL = '[필수] 개인정보 수집·이용 동의'

// ── 상태 ─────────────────────────────────────────────────────────────────────────
export type CardCheckLeadStatus = 'new' | 'contacted' | 'consulting' | 'contracted' | 'hold'
export const CARD_CHECK_LEAD_STATUSES: readonly CardCheckLeadStatus[] = Object.freeze([
  'new', 'contacted', 'consulting', 'contracted', 'hold'
])
export const CARD_CHECK_LEAD_STATUS_LABEL: Readonly<Record<CardCheckLeadStatus, string>> = Object.freeze({
  new: '신규',
  contacted: '연락됨',
  consulting: '상담중',
  contracted: '계약',
  hold: '보류'
})

export function normalizeCardCheckStatus(raw: unknown): CardCheckLeadStatus {
  const s = String(raw ?? '').trim()
  return (CARD_CHECK_LEAD_STATUSES as readonly string[]).includes(s) ? (s as CardCheckLeadStatus) : 'new'
}

export function cardCheckStatusLabel(status: unknown): string {
  return CARD_CHECK_LEAD_STATUS_LABEL[normalizeCardCheckStatus(status)]
}

/** 상단 요약 칩 — 전체 · 신규 · 상담중 · 계약 */
export type CardCheckStatusFilter = 'all' | 'new' | 'consulting' | 'contracted'
export const CARD_CHECK_STATUS_CHIPS: readonly { key: CardCheckStatusFilter; label: string }[] = Object.freeze([
  { key: 'all', label: '전체' },
  { key: 'new', label: '신규' },
  { key: 'consulting', label: '상담중' },
  { key: 'contracted', label: '계약' }
])

// ── 값 파싱 도우미 ────────────────────────────────────────────────────────────────
function textOf(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v).trim()
  if (Array.isArray(v)) return textOf(v[0])
  return ''
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000

/**
 * 응답 시각 파싱 → UTC ISO 문자열. 못 읽으면 null.
 * - Date / epoch millis (Apps Script Date 객체·getTime())
 * - '2026-12-28T20:05:12+09:00' 같은 ISO
 * - 구글 시트 한국어 표시 '2026. 12. 28 오후 8:05:12' (KST로 해석)
 */
export function parseCardCheckTimestamp(raw: unknown): string | null {
  if (raw instanceof Date) {
    const t = raw.getTime()
    return Number.isFinite(t) ? new Date(t).toISOString() : null
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? new Date(raw).toISOString() : null
  }
  const s = textOf(raw)
  if (!s) return null
  const m = s.match(
    /^(\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*\.?\s*(?:(오전|오후|AM|PM)\s*)?(?:(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/i
  )
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null
    let hh = m[5] !== undefined ? Number(m[5]) : 0
    const mi = m[6] !== undefined ? Number(m[6]) : 0
    const ss = m[7] !== undefined ? Number(m[7]) : 0
    const mer = (m[4] ?? '').toUpperCase()
    if (mer === '오후' || mer === 'PM') {
      if (hh < 12) hh += 12
    } else if (mer === '오전' || mer === 'AM') {
      if (hh === 12) hh = 0
    }
    if (hh > 23 || mi > 59 || ss > 59) return null
    return new Date(Date.UTC(y, mo - 1, d, hh, mi, ss) - KST_OFFSET_MS).toISOString()
  }
  const t = new Date(s).getTime()
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/** 휴대폰·전화번호 정규화(표시용 하이픈). 못 읽으면 null. +82 → 0 으로 바꾼다. */
export function normalizeCardCheckPhone(raw: unknown): string | null {
  let digits = textOf(raw).replace(/\D/g, '')
  if (!digits) return null
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('82')) digits = `0${digits.slice(2)}`
  if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`
  if (digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`
  if (digits.length === 9) return `${digits.slice(0, 2)}-${digits.slice(2, 5)}-${digits.slice(5)}`
  return null
}

export function cardCheckPhoneDigits(phone: unknown): string {
  return textOf(phone).replace(/\D/g, '')
}

/** tel: 링크 — 번호가 없으면 null. */
export function cardCheckTelHref(phone: unknown): string | null {
  const d = cardCheckPhoneDigits(phone)
  return d ? `tel:${d}` : null
}

/** sms: 링크 — 번호가 없으면 null. */
export function cardCheckSmsHref(phone: unknown): string | null {
  const d = cardCheckPhoneDigits(phone)
  return d ? `sms:${d}` : null
}

export type CardCheckAnswerValue = 'yes' | 'no' | 'unknown'

const YES_WORDS = new Set(['예', '네', '있음', 'yes', 'y', 'true', 'o', '1', '⭕', '✔', '✓'])
const NO_WORDS = new Set(['아니요', '아니오', '없음', 'no', 'n', 'false', 'x', '0', '❌', '✗'])

export function parseCardCheckAnswer(raw: unknown): CardCheckAnswerValue {
  if (raw === true) return 'yes'
  if (raw === false) return 'no'
  if (typeof raw === 'number') {
    if (raw === 1) return 'yes'
    if (raw === 0) return 'no'
    return 'unknown'
  }
  const s = textOf(raw).toLowerCase().replace(/\s+/g, '')
  if (!s) return 'unknown'
  if (YES_WORDS.has(s)) return 'yes'
  if (NO_WORDS.has(s)) return 'no'
  return 'unknown'
}

function parseConsent(raw: unknown): boolean {
  if (raw === true) return true
  if (raw === false) return false
  const s = textOf(raw)
  if (!s) return false
  if (/미동의|동의하지|거부/.test(s)) return false
  if (s.includes('동의')) return true
  return parseCardCheckAnswer(raw) === 'yes'
}

// ── 저장 구조 (answers jsonb) ────────────────────────────────────────────────────
export interface CardCheckAnswerItem {
  key: string
  no: string
  category: CardCheckCategory
  question: string
  answer: CardCheckAnswerValue
  detail: string
  detailLabel?: string
}

export interface CardCheckAnswers {
  version: 1
  items: CardCheckAnswerItem[]
  freeText: string
  consent: boolean
  consentText?: string
}

export interface CardCheckLeadRow {
  id: string
  source_key: string
  form_id: string | null
  sheet_tab: string | null
  owner_name: string
  owner_phone: string | null
  customer_name: string | null
  customer_phone: string | null
  answers: CardCheckAnswers
  yes_count: number
  no_count: number
  status: CardCheckLeadStatus
  memo: string | null
  submitted_at: string
  created_at: string
  updated_at: string
}

/** 엣지 함수가 표에 넣는 행 (service_role insert · source_key 충돌 시 무시). */
export interface CardCheckLeadInsert {
  source_key: string
  form_id: string | null
  sheet_tab: string | null
  owner_name: string
  owner_phone: string | null
  customer_name: string | null
  customer_phone: string | null
  answers: CardCheckAnswers
  yes_count: number
  no_count: number
  submitted_at: string
}

function arrayToFieldMap(values: readonly unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (let i = 0; i < CARD_CHECK_FIELD_ORDER.length; i += 1) {
    const v = values[i]
    if (v !== undefined && v !== null) out[CARD_CHECK_FIELD_ORDER[i]] = v
  }
  return out
}

function mapFromStoredItems(items: readonly unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue
    const o = it as Record<string, unknown>
    const key = textOf(o.key)
    if (!key) continue
    out[key] = o.answer
    if (o.detail !== undefined && o.detail !== null) out[`${key}Detail`] = o.detail
  }
  return out
}

function isStoredItemArray(arr: readonly unknown[]): boolean {
  return arr.length > 0 && arr.every((x) => x && typeof x === 'object' && !Array.isArray(x) && 'key' in (x as object))
}

function pickField(map: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) {
    const v = map[k]
    if (v !== undefined && v !== null && v !== '') return v
  }
  return undefined
}

interface AnswersDraft {
  answers: CardCheckAnswers
  customerName: string
  customerPhone: string
  consentText: string
}

function buildAnswersFromMap(map: Record<string, unknown>): AnswersDraft {
  const items: CardCheckAnswerItem[] = CARD_CHECK_QUESTIONS.map((q) => {
    const rawAnswer = pickField(map, q.key, `${q.key}_answer`, `${q.key}Answer`)
    const rawDetail = pickField(map, `${q.key}Detail`, `${q.key}_detail`, `${q.key}detail`, `${q.key}_detail_text`)
    const item: CardCheckAnswerItem = {
      key: q.key,
      no: q.no,
      category: q.category,
      question: q.question,
      answer: parseCardCheckAnswer(rawAnswer),
      detail: textOf(rawDetail).slice(0, 200)
    }
    if (q.detailLabel) item.detailLabel = q.detailLabel
    return item
  })
  const freeText = textOf(pickField(map, 'freeText', 'free_text', 'free', 'curious', 'question')).slice(0, 500)
  const consentRaw = pickField(map, 'consent', 'agree', 'privacyConsent', 'privacy_consent')
  const consent = parseConsent(consentRaw)
  const consentText = consent ? textOf(consentRaw).slice(0, 200) : ''
  const answers: CardCheckAnswers = { version: 1, items, freeText, consent }
  if (consentText) answers.consentText = consentText
  return {
    answers,
    customerName: textOf(pickField(map, 'customerName', 'customer_name', 'name')).slice(0, 60),
    customerPhone: normalizeCardCheckPhone(pickField(map, 'customerPhone', 'customer_phone', 'phone')) ?? '',
    consentText
  }
}

/**
 * payload.answers / payload.fields(배열) 어느 모양이 와도 하나의 map 으로 펼친다.
 * - { q1: '예', q1Detail: '5,000만원', ... }
 * - [{ key: 'q1', answer: 'yes', detail: '...' }, ...]  (저장된 모양 그대로 다시 들어온 백필)
 * - ['예', '5,000만원', '아니요', ...]  (시트 행 21칸 배열)
 */
function flattenAnswersInput(input: Record<string, unknown>): Record<string, unknown> {
  let map: Record<string, unknown> = {}
  const fields = Array.isArray(input.fields) ? (input.fields as unknown[]) : Array.isArray(input.values) ? (input.values as unknown[]) : null
  if (fields) map = { ...map, ...arrayToFieldMap(fields) }

  const a = input.answers
  if (Array.isArray(a)) {
    map = { ...map, ...(isStoredItemArray(a) ? mapFromStoredItems(a) : arrayToFieldMap(a)) }
  } else if (a && typeof a === 'object') {
    const rec = a as Record<string, unknown>
    if (Array.isArray(rec.items)) {
      map = { ...map, ...mapFromStoredItems(rec.items) }
    } else {
      map = { ...map, ...rec }
    }
    if (rec.freeText !== undefined) map.freeText = rec.freeText
    if (rec.consent !== undefined) map.consent = rec.consent
  }
  return map
}

/** 지문 해시(FNV-1a 32bit) — 시각·행번호까지 없는 payload 의 멱등 키 대체용. */
export function cardCheckFingerprint(parts: {
  ownerName: string
  customerName: string
  customerPhone: string
  items: readonly { key: string; answer: string; detail: string }[]
  freeText: string
}): string {
  const s = [
    parts.ownerName,
    parts.customerName,
    parts.customerPhone,
    parts.freeText,
    ...parts.items.map((i) => `${i.key}:${i.answer}:${i.detail}`)
  ].join('|')
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * payload 1건 정규화. 형식이 맞지 않으면(담당 지점장을 알 수 없음 등) null → 엣지 함수가 skipped 로 센다.
 * 받는 모양(모두 허용):
 *  { formId, sheetTab, ownerName?, ownerPhone?, submittedAt, rowNumber?,
 *    customerName?, customerPhone?, answers: {...} | [...] | { items, freeText, consent } | fields: [21칸] }
 */
export function normalizeCardCheckLead(input: unknown, opts: { nowIso?: string } = {}): CardCheckLeadInsert | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const rec = input as Record<string, unknown>

  const sheetTab = textOf(rec.sheetTab ?? rec.sheet_tab ?? rec.tab).slice(0, 80)
  const rawOwner = textOf(rec.ownerName ?? rec.owner_name ?? rec.owner).slice(0, 40)
  const formIdRaw = textOf(rec.formId ?? rec.form_id).slice(0, 200)
  const team =
    findCardCheckMember(sheetTab) ?? findCardCheckMember(rawOwner) ?? cardCheckMemberByFormId(formIdRaw)
  const ownerName = team?.name || rawOwner || sheetTab
  if (!ownerName) return null

  const formId = formIdRaw || team?.formId || null
  const ownerPhone = normalizeCardCheckPhone(rec.ownerPhone ?? rec.owner_phone) ?? team?.phone ?? null

  const map = flattenAnswersInput(rec)
  const draft = buildAnswersFromMap(map)
  const answers = draft.answers

  const topName = textOf(rec.customerName ?? rec.customer_name).slice(0, 60)
  const customerName = topName || draft.customerName
  const topPhone = normalizeCardCheckPhone(rec.customerPhone ?? rec.customer_phone)
  const customerPhone = topPhone || draft.customerPhone

  let yesCount = 0
  let noCount = 0
  for (const it of answers.items) {
    if (it.answer === 'yes') yesCount += 1
    else if (it.answer === 'no') noCount += 1
  }

  const nowIso =
    opts.nowIso && Number.isFinite(new Date(opts.nowIso).getTime()) ? new Date(opts.nowIso).toISOString() : new Date().toISOString()
  const parsedAt = parseCardCheckTimestamp(rec.submittedAt ?? rec.submitted_at ?? rec.timestamp)
  const rowNumRaw = Number(rec.rowNumber ?? rec.row_number)
  const rowNumber = Number.isFinite(rowNumRaw) && rowNumRaw > 0 ? Math.floor(rowNumRaw) : null

  const explicitKey = textOf(rec.sourceKey ?? rec.source_key)
  const formKey = formId || `tab:${ownerName}`
  let sourceKey = explicitKey && explicitKey.length <= 200 ? explicitKey : ''
  if (!sourceKey) {
    if (parsedAt) sourceKey = `${formKey}:${parsedAt}`
    else if (rowNumber) sourceKey = `${formKey}:row:${rowNumber}`
    else
      sourceKey = `${formKey}:fp:${cardCheckFingerprint({
        ownerName,
        customerName,
        customerPhone,
        items: answers.items,
        freeText: answers.freeText
      })}`
  }

  return {
    source_key: sourceKey,
    form_id: formId,
    sheet_tab: sheetTab || null,
    owner_name: ownerName,
    owner_phone: ownerPhone,
    customer_name: customerName || null,
    customer_phone: customerPhone || null,
    answers,
    yes_count: yesCount,
    no_count: noCount,
    submitted_at: parsedAt ?? nowIso
  }
}

/** DB 에서 읽은 answers(jsonb, 문자열일 수도 있음)를 화면용 구조로 되돌린다. */
export function normalizeStoredCardCheckAnswers(raw: unknown): CardCheckAnswers {
  let obj: unknown = raw
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj)
    } catch {
      obj = {}
    }
  }
  const rec = obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : {}
  const stored = Array.isArray(rec.items) ? (rec.items as unknown[]) : []
  const byKey = new Map<string, Record<string, unknown>>()
  for (const it of stored) {
    if (it && typeof it === 'object' && !Array.isArray(it)) {
      const o = it as Record<string, unknown>
      const k = textOf(o.key)
      if (k) byKey.set(k, o)
    }
  }
  const map = Array.isArray(rec.items) ? mapFromStoredItems(rec.items) : rec
  const items: CardCheckAnswerItem[] = CARD_CHECK_QUESTIONS.map((q) => {
    const o = byKey.get(q.key)
    const rawAnswer = o ? o.answer : pickField(map as Record<string, unknown>, q.key, `${q.key}_answer`)
    const rawDetail = o
      ? o.detail
      : pickField(map as Record<string, unknown>, `${q.key}Detail`, `${q.key}_detail`)
    const item: CardCheckAnswerItem = {
      key: q.key,
      no: q.no,
      category: q.category,
      question: q.question,
      answer: parseCardCheckAnswer(rawAnswer),
      detail: textOf(rawDetail).slice(0, 200)
    }
    if (q.detailLabel) item.detailLabel = q.detailLabel
    return item
  })
  const freeText = textOf(rec.freeText ?? (map as Record<string, unknown>).free_text).slice(0, 500)
  const consentRaw = rec.consent ?? (map as Record<string, unknown>).consent
  const consent = parseConsent(consentRaw)
  const consentText = textOf(rec.consentText).slice(0, 200)
  const out: CardCheckAnswers = { version: 1, items, freeText, consent }
  if (consentText) out.consentText = consentText
  return out
}

/** DB 행(raw) → 화면용 행. id 가 없으면 null. */
export function coerceCardCheckLeadRow(raw: unknown): CardCheckLeadRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = textOf(r.id)
  if (!id) return null
  const answers = normalizeStoredCardCheckAnswers(r.answers)
  let yes = Number(r.yes_count)
  let no = Number(r.no_count)
  if (!Number.isFinite(yes) || !Number.isFinite(no)) {
    yes = answers.items.filter((i) => i.answer === 'yes').length
    no = answers.items.filter((i) => i.answer === 'no').length
  }
  return {
    id,
    source_key: textOf(r.source_key),
    form_id: textOf(r.form_id) || null,
    sheet_tab: textOf(r.sheet_tab) || null,
    owner_name: textOf(r.owner_name),
    owner_phone: textOf(r.owner_phone) || null,
    customer_name: textOf(r.customer_name) || null,
    customer_phone: textOf(r.customer_phone) || null,
    answers,
    yes_count: yes,
    no_count: no,
    status: normalizeCardCheckStatus(r.status),
    memo: r.memo === null || r.memo === undefined ? null : String(r.memo),
    submitted_at: textOf(r.submitted_at),
    created_at: textOf(r.created_at),
    updated_at: textOf(r.updated_at)
  }
}

// ── 웹훅 토큰 검증 (상수 시간) ──────────────────────────────────────────────────────
/** 요청 헤더에서 웹훅 토큰을 꺼낸다 — x-webhook-token 우선, 없으면 Authorization: Bearer <token>. */
export function extractCardCheckWebhookToken(headers: { get(name: string): string | null }): string {
  const direct = headers.get(CARD_CHECK_WEBHOOK_TOKEN_HEADER)
  if (direct && direct.trim()) return direct.trim()
  const auth = headers.get('authorization') ?? headers.get('Authorization') ?? ''
  const m = auth.match(/^\s*Bearer\s+(.+?)\s*$/i)
  return m ? m[1].trim() : ''
}

/**
 * 토큰 비교 — 양쪽을 SHA-256 해시한 뒤 바이트별 XOR 로만 비교한다(길이·앞자리 일치에 걸리는 시간 차이 없음).
 * 둘 중 하나라도 비어 있으면 false.
 */
export async function verifyCardCheckWebhookToken(provided: unknown, expected: unknown): Promise<boolean> {
  const p = typeof provided === 'string' ? provided.trim() : ''
  const e = typeof expected === 'string' ? expected.trim() : ''
  if (!p || !e) return false
  const enc = new TextEncoder()
  const [ph, eh] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(p)),
    crypto.subtle.digest('SHA-256', enc.encode(e))
  ])
  const pa = new Uint8Array(ph)
  const ea = new Uint8Array(eh)
  let diff = 0
  for (let i = 0; i < pa.length; i += 1) diff |= pa[i] ^ ea[i]
  return diff === 0
}

// ── 화면용 필터 · 요약 · 표시 ──────────────────────────────────────────────────────
export interface CardCheckLeadSummary {
  total: number
  new: number
  contacted: number
  consulting: number
  contracted: number
  hold: number
}

export function summarizeCardCheckLeads(rows: readonly CardCheckLeadRow[]): CardCheckLeadSummary {
  const out: CardCheckLeadSummary = { total: 0, new: 0, contacted: 0, consulting: 0, contracted: 0, hold: 0 }
  for (const r of rows ?? []) {
    out.total += 1
    const st = normalizeCardCheckStatus(r?.status)
    out[st] += 1
  }
  return out
}

/** 지점장 드롭다운 선택지 — 11명(팀 순서) 먼저, DB 에만 있는 이름은 가나다순으로 뒤에. */
export function cardCheckOwnerOptions(rows: readonly { owner_name?: unknown }[]): string[] {
  const seen = new Set<string>(CARD_CHECK_TEAM.map((m) => m.name))
  const extras = new Set<string>()
  for (const r of rows ?? []) {
    const n = textOf(r?.owner_name)
    if (n && !seen.has(n)) extras.add(n)
  }
  return [...CARD_CHECK_TEAM.map((m) => m.name), ...[...extras].sort((a, b) => a.localeCompare(b, 'ko'))]
}

export interface CardCheckLeadFilter {
  status?: CardCheckStatusFilter | CardCheckLeadStatus
  owner?: string
  query?: string
}

/** 상태 칩 · 지점장 · 검색(고객명/연락처/지점장) 필터. */
export function filterCardCheckLeads(rows: readonly CardCheckLeadRow[], filter: CardCheckLeadFilter = {}): CardCheckLeadRow[] {
  const status = filter.status && filter.status !== 'all' ? filter.status : null
  const owner = filter.owner && filter.owner !== 'all' ? filter.owner.trim() : null
  const q = String(filter.query ?? '').trim().toLowerCase()
  const qDigits = q.replace(/\D/g, '')
  return (rows ?? []).filter((r) => {
    if (status && normalizeCardCheckStatus(r.status) !== status) return false
    if (owner && String(r.owner_name ?? '').trim() !== owner) return false
    if (!q) return true
    const name = String(r.customer_name ?? '').toLowerCase()
    const ownerName = String(r.owner_name ?? '').toLowerCase()
    const phone = cardCheckPhoneDigits(r.customer_phone)
    const ownerPhone = cardCheckPhoneDigits(r.owner_phone)
    if (name.includes(q) || ownerName.includes(q)) return true
    if (qDigits.length >= 2 && (phone.includes(qDigits) || ownerPhone.includes(qDigits))) return true
    return false
  })
}

/** ISO 시각 → 한국 시간 'YYYY-MM-DD HH:mm'. 잘못된 값이면 '—'. */
export function formatCardCheckKst(iso: unknown): string {
  const t = new Date(String(iso ?? '')).getTime()
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t + KST_OFFSET_MS)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

/** 표가 아직 없거나(미적용 SQL) 스키마 캐시에 없는 오류인지. */
export function isCardCheckLeadsTableMissing(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null
  const code = String(e?.code ?? '')
  const msg = String(e?.message ?? '')
  return code === '42P01' || code === 'PGRST205' || /relation .* does not exist|could not find the table/i.test(msg)
}
