/**
 * 하이픈(Hyphen) TR슬림 '내 진료내역 조회' 인증 — 고객 공개 링크 공용 규칙 (화면·테스트 공용).
 *
 * - 링크 형식: <origin>/?hira-auth=1&r=<요청id>&t=<토큰>  (토큰은 서버에서만 만들고, 해시만 저장)
 * - 고객 화면 3단계: ① 민감정보(제3자 제공 포함) 동의 ② 성명·주민등록번호·휴대폰 + 인증 방식
 *   (간편인증: 카카오톡 기본 / 문자(SMS): 통신사 선택 → 보안문자 → 문자 인증번호)
 *   ③ 카톡 확인 후 [확인했어요] → 진료내역(상병코드 포함) 자동 조회
 * - 입력값(성명·주민번호·휴대폰)은 브라우저 메모리에서만 쓰고 저장하지 않는다.
 *
 * 엣지 함수(supabase/functions/hyphen-health-public/rules.ts)는 따로 배포되므로 같은 규칙을
 * 그 파일에 복제해 둔다 — 두 파일의 동작이 어긋나지 않게 test/hyphenHealth.test.mjs 가 검증한다.
 */

export const HYPHEN_AUTH_QUERY_VALUE = '1'
export const HYPHEN_LINK_TTL_HOURS = 24
export const HYPHEN_DEFAULT_PERIOD_MONTHS = 60
export const HYPHEN_MAX_PERIOD_MONTHS = 60
export const HYPHEN_DEFAULT_STEP = 'kakao'
export const MAX_HYPHEN_CONFIRM_ATTEMPTS = 3
export const MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS = 5
export const HYPHEN_CONFIRM_INTERVAL_MS = 5000
export const HYPHEN_API_URL = 'https://api.hyphen.im/in0165001213'
export const HYPHEN_PRODUCT_URL = 'https://hyphen.im/product/view?seq=202'
export const HYPHEN_DEV_GUIDE_URL = 'https://hyphen.im/product-api/view?seq=202'
export const HYPHEN_SUPPORT_PHONE = '1600-4173'
export const HIRA_OPEN_URL = 'https://www.hira.or.kr'

export type HyphenAuthMethod = 'easy' | 'sms'

/**
 * 문자(SMS) 인증 통신사 — 하이픈 공식 개발가이드의 mobileCo 코드 값.
 * SK(SKT) · SM(SK알뜰폰) · KT(KT) · KM(KT알뜰폰) · LG(LGU+) · LM(LG알뜰폰)
 */
export const HYPHEN_CARRIERS = [
  { v: 'SK', label: 'SKT' },
  { v: 'SM', label: 'SK 알뜰폰' },
  { v: 'KT', label: 'KT' },
  { v: 'KM', label: 'KT 알뜰폰' },
  { v: 'LG', label: 'LG U+' },
  { v: 'LM', label: 'LG U+ 알뜰폰' }
] as const
export type HyphenCarrier = (typeof HYPHEN_CARRIERS)[number]['v']

export function normalizeAuthMethod(v: string): HyphenAuthMethod {
  return String(v ?? '').trim().toLowerCase() === 'sms' ? 'sms' : 'easy'
}

/** 통신사 코드 — 목록에 없으면 ''. */
export function normalizeCarrier(v: string): HyphenCarrier | '' {
  const s = String(v ?? '').trim().toUpperCase()
  return HYPHEN_CARRIERS.some((c) => c.v === s) ? (s as HyphenCarrier) : ''
}

export function carrierLabelOf(v: string): string {
  return HYPHEN_CARRIERS.find((c) => c.v === v)?.label ?? ''
}

/** 보안문자 이미지 — 하이픈이 준 data:image/...;base64 URI만 화면에 싣는다. */
export function safeCaptchaImage(v: string): string {
  const s = String(v ?? '').trim()
  return /^data:image\/(png|jpeg|gif|bmp|webp);base64,[A-Za-z0-9+/=]+$/.test(s) ? s : ''
}

export const HYPHEN_STEPS = [
  { v: 'kakao', label: '카카오톡', primary: true },
  { v: 'pass', label: '통신사 PASS', primary: true },
  { v: 'kica', label: '삼성패스', primary: true },
  { v: 'kb', label: 'KB', primary: true },
  { v: 'naver', label: '네이버', primary: true },
  { v: 'toss', label: '토스', primary: true },
  { v: 'payco', label: '페이코', primary: false },
  { v: 'shinhan', label: '신한', primary: false },
  { v: 'banksalad', label: '뱅크샐러드', primary: false },
  { v: 'nh', label: '농협', primary: false },
  { v: 'hana', label: '하나', primary: false }
] as const
export type HyphenStep = (typeof HYPHEN_STEPS)[number]['v']

/** 고객 화면에 그대로 보여 주는 필수 동의 문구 — 제3자 제공(하이픈) 1줄 포함. */
export const HYPHEN_CONSENT = {
  title: '[필수] 민감정보(진료내역) 수집·이용 및 제3자 제공 동의',
  details: [
    [
      '수집·이용 목적',
      '본인 확인 및 건강보험심사평가원(심평원) 진료내역 확인, 담당 설계사에게 전달(보험금 청구·가입 검토 상담)'
    ],
    [
      '수집 항목',
      '성명, 주민등록번호, 휴대폰번호, (문자 인증 시) 통신사, 심평원 진료내역(상병코드 포함, 민감정보). 성명·주민등록번호·휴대폰번호는 본인확인 요청에만 사용하고 서버 데이터베이스에 저장하지 않습니다.'
    ],
    [
      '제3자 제공',
      '(주)하이픈코퍼레이션(데이터 중계)에 본인확인·진료내역 조회 목적으로 성명·주민등록번호·휴대폰번호(문자 인증 시 통신사)가 전달됩니다.'
    ],
    ['보유·이용 기간', '수집·이용 동의일로부터 30일 보관 후 파기하며, 목적 달성 또는 동의 철회 시 지체 없이 파기합니다.'],
    [
      '보관·열람',
      '안전한 클라우드 저장소(Supabase)에 암호화 보관하며, 담당 설계사와 대표·관리자만 열람합니다. 그 외 제3자에게는 제공하지 않습니다.'
    ],
    [
      '동의 거부 권리 및 불이익',
      '동의를 거부하실 수 있으나, 거부 시 진료내역 자동 조회가 진행되지 않습니다. (대신 심평원 PDF 업로드로 진행할 수 있습니다.)'
    ]
  ] as [string, string][]
}

export function stepLabelOf(step: string): string {
  return HYPHEN_STEPS.find((s) => s.v === step)?.label ?? '카카오톡'
}

export function normalizeOrigin(origin: string): string {
  return (origin ?? '').trim().replace(/\/+$/, '')
}

/** 고객에게 보낼 간편인증 링크. */
export function buildHyphenAuthUrl(origin: string, requestId: string, token: string): string {
  return `${normalizeOrigin(origin)}/?hira-auth=${HYPHEN_AUTH_QUERY_VALUE}&r=${encodeURIComponent(requestId)}&t=${encodeURIComponent(token)}`
}

/** 주소창 쿼리에서 링크 값 읽기(?hira-auth=1&r=..&t=..). */
export function parseHyphenAuthParams(search: string): { linked: boolean; r: string; t: string } {
  try {
    const p = new URLSearchParams(search)
    return {
      linked: p.get('hira-auth') === HYPHEN_AUTH_QUERY_VALUE,
      r: (p.get('r') ?? '').trim(),
      t: (p.get('t') ?? '').trim()
    }
  } catch {
    return { linked: false, r: '', t: '' }
  }
}

/** 설계사가 카톡에 붙여넣을 안내 문구 + 링크. */
export function buildHyphenShareText(input: { customerName: string; brandName: string; url: string }): string {
  const name = (input.customerName ?? '').trim()
  const who = name ? `${name}님, ` : ''
  return [
    `[${input.brandName}] ${who}심평원 진료내역, 1번 인증으로 가져와요 · 비용 0원`,
    '링크를 누르고 카카오톡 [확인] 또는 문자(SMS) 인증번호만 입력해 주세요. (상병코드 포함)',
    input.url,
    `(${HYPHEN_LINK_TTL_HOURS}시간 이내 1회용 링크)`
  ].join('\n')
}

export function digitsOnly(s: string): string {
  return (s ?? '').replace(/\D/g, '')
}

/** 성명 검증 — 문제가 없으면 null. */
export function nameProblem(v: string): string | null {
  const s = (v ?? '').trim()
  if (!s) return '성명을 입력해 주세요.'
  if (s.length < 2) return '성명을 다시 확인해 주세요.'
  if (s.length > 40) return '성명이 너무 깁니다.'
  return null
}

/** 주민등록번호 앞 6자리(생년월일 YYMMDD) 검증. */
export function ssn1Problem(v: string): string | null {
  const d = digitsOnly(v)
  if (!d) return '주민등록번호 앞 6자리를 입력해 주세요.'
  if (d.length !== 6) return '주민등록번호 앞 6자리(생년월일)를 입력해 주세요.'
  const yy = Number(d.slice(0, 2))
  const mm = Number(d.slice(2, 4))
  const dd = Number(d.slice(4, 6))
  if (mm < 1 || mm > 12 || dd < 1) return '주민등록번호 앞 6자리를 다시 확인해 주세요.'
  const lastDay = new Date(2000 + yy, mm, 0).getDate()
  if (dd > lastDay) return '주민등록번호 앞 6자리를 다시 확인해 주세요.'
  return null
}

/** 주민등록번호 뒤 7자리 검증(성별·외국인 코드 1~8). */
export function ssn2Problem(v: string): string | null {
  const d = digitsOnly(v)
  if (!d) return '주민등록번호 뒤 7자리를 입력해 주세요.'
  if (d.length !== 7) return '주민등록번호 뒤 7자리를 입력해 주세요.'
  if (!/^[1-8]/.test(d)) return '주민등록번호 뒤 7자리를 다시 확인해 주세요.'
  return null
}

export function rrnProblem(ssn1: string, ssn2: string): string | null {
  return ssn1Problem(ssn1) ?? ssn2Problem(ssn2)
}

/** 휴대폰번호 검증(010 11자리 · 그 외 01X 10~11자리). */
export function mobileProblem(v: string): string | null {
  const d = digitsOnly(v)
  if (!d) return '휴대폰번호를 입력해 주세요.'
  if (/^010\d{8}$/.test(d)) return null
  if (/^01[16789]\d{7,8}$/.test(d)) return null
  return '휴대폰번호를 다시 확인해 주세요. (예: 01012345678)'
}

/** 간편인증 매체 — 목록에 없으면 ''. 빈 값이면 기본 카카오톡. */
export function normalizeStep(v: string): HyphenStep | '' {
  const s = String(v ?? '').trim().toLowerCase()
  if (!s) return HYPHEN_DEFAULT_STEP
  return HYPHEN_STEPS.some((x) => x.v === s) ? (s as HyphenStep) : ''
}

export type HyphenStartGate = { ok: true } | { ok: false; error: string }

/** 고객 STEP 2 [인증 요청] 가능 여부 — 한 곳에서 모두 검사한다(테스트 대상). */
export function canStartHyphenAuth(input: {
  consent: boolean
  name: string
  ssn1: string
  ssn2: string
  mobileNo: string
  step: string
  busy?: boolean
}): HyphenStartGate {
  if (input.busy) return { ok: false, error: '인증 요청을 보내는 중입니다. 잠시만 기다려 주세요.' }
  if (!input.consent) return { ok: false, error: 'STEP 1. 민감정보 수집·이용·제3자 제공 동의에 먼저 체크해 주세요.' }
  const n = nameProblem(input.name)
  if (n) return { ok: false, error: n }
  const r = rrnProblem(input.ssn1, input.ssn2)
  if (r) return { ok: false, error: r }
  const m = mobileProblem(input.mobileNo)
  if (m) return { ok: false, error: m }
  if (!normalizeStep(input.step)) return { ok: false, error: '간편인증 수단을 골라 주세요.' }
  return { ok: true }
}

/** 고객 STEP 2 [문자(SMS)로 인증 요청] 가능 여부 — 통신사 선택이 추가된다. */
export function canStartSmsHyphenAuth(input: {
  consent: boolean
  name: string
  ssn1: string
  ssn2: string
  mobileNo: string
  carrier: string
  busy?: boolean
}): HyphenStartGate {
  if (input.busy) return { ok: false, error: '인증 요청을 보내는 중입니다. 잠시만 기다려 주세요.' }
  if (!input.consent) return { ok: false, error: 'STEP 1. 민감정보 수집·이용·제3자 제공 동의에 먼저 체크해 주세요.' }
  const n = nameProblem(input.name)
  if (n) return { ok: false, error: n }
  const r = rrnProblem(input.ssn1, input.ssn2)
  if (r) return { ok: false, error: r }
  const m = mobileProblem(input.mobileNo)
  if (m) return { ok: false, error: m }
  if (!normalizeCarrier(input.carrier)) return { ok: false, error: '휴대폰 통신사를 골라 주세요.' }
  return { ok: true }
}

/** 문자인증 보안문자·인증번호 입력 검증 — 영숫자 1~12자. */
export function smsInputProblem(phase: 'captcha' | 'sms', v: string): string | null {
  const s = String(v ?? '').replace(/\s+/g, '')
  if (!s) return phase === 'sms' ? '문자로 받은 인증번호를 입력해 주세요.' : '보안문자를 입력해 주세요.'
  if (s.length > 12 || !/^[0-9A-Za-z]+$/.test(s)) {
    return phase === 'sms' ? '문자로 받은 인증번호를 다시 확인해 주세요.' : '보안문자를 다시 확인해 주세요.'
  }
  return null
}

/** 문자인증 확인 재시도 한도 — 세션당 5회(과금 보호). */
export function canConfirmSmsHyphenAuth(input: { attempts: number; busy?: boolean }): HyphenStartGate {
  if (input.busy) return { ok: false, error: '인증 결과를 확인하는 중입니다. 잠시만 기다려 주세요.' }
  if (input.attempts >= MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS) {
    return {
      ok: false,
      error: '확인 횟수를 모두 사용했어요. [문자(SMS)로 인증 요청]부터 다시 하시거나, 아래 [대신 심평원 PDF로 올리기]를 이용해 주세요.'
    }
  }
  return { ok: true }
}

/** STEP 3 [확인했어요] 재시도 한도 — 최대 3회(과금 보호). */
export function canConfirmHyphenAuth(input: { attempts: number; busy?: boolean }): HyphenStartGate {
  if (input.busy) return { ok: false, error: '인증 결과를 확인하는 중입니다. 잠시만 기다려 주세요.' }
  if (input.attempts >= MAX_HYPHEN_CONFIRM_ATTEMPTS) {
    return {
      ok: false,
      error: '3번 확인했지만 인증이 완료되지 않았어요. 카카오톡 알림을 다시 확인하시거나, 아래 [대신 심평원 PDF로 올리기]를 이용해 주세요.'
    }
  }
  return { ok: true }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 조회 기간(최근 5년 등) — KST 오늘 기준 YYYYMMDD. */
export function hyphenPeriodRange(
  now: Date = new Date(),
  months: number = HYPHEN_DEFAULT_PERIOD_MONTHS
): { sdate: string; edate: string } {
  const k = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  const m = Math.min(HYPHEN_MAX_PERIOD_MONTHS, Math.max(1, Math.round(Number(months) || HYPHEN_DEFAULT_PERIOD_MONTHS)))
  const s = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth() - m, k.getUTCDate()))
  const ymd = (d: Date): string => `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`
  return { sdate: ymd(s), edate: ymd(k) }
}
