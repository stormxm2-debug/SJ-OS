/**
 * 고객용 '0원 · 10초 심평원 PDF 업로드' 링크 — 화면과 테스트가 함께 쓰는 순수 규칙.
 *
 * - 링크 형식: <origin>/?hira-upload=1&r=<요청id>&t=<토큰>  (토큰은 서버에서만 만들고, 해시만 저장)
 * - 설계사가 카톡에 붙여넣을 안내 문구(링크 포함) 생성
 * - 고객 화면의 3단계 입력 검증(동의·파일·생년월일 8자리) — 동의 전에는 절대 제출 못 함
 * - 생년월일 8자리는 이 기기에서 잠긴 PDF 를 풀 때만 쓰고 서버로 보내지 않는다.
 */

export const HIRA_UPLOAD_QUERY_VALUE = '1'
export const HIRA_UPLOAD_TTL_HOURS = 24
export const MAX_HIRA_UPLOAD_FILES = 6
export const MAX_HIRA_UPLOAD_MB = 10
export const HIRA_OPEN_URL = 'https://www.hira.or.kr'

export const HIRA_UPLOAD_KINDS = [
  { v: 'medical-history', label: '내 진료정보 열람' },
  { v: 'medicine', label: '내가 먹는 약' }
] as const
export type HiraUploadKind = (typeof HIRA_UPLOAD_KINDS)[number]['v']

/** PR #473 기준의 필수 동의 문구 — 고객 화면에 그대로 보여 준다. */
export const HIRA_UPLOAD_CONSENT = {
  title: '[필수] 민감정보(진료내역) 수집·이용 동의',
  details: [
    ['수집·이용 목적', '본인 확인 및 건강보험심사평가원(심평원) 진료내역 확인, 담당 설계사에게 전달(보험금 청구·가입 검토 상담)'],
    ['수집 항목', '성명, 올려 주신 심평원 진료내역 PDF·화면 캡처(민감정보). 생년월일은 이 기기에서 잠긴 PDF를 풀 때만 쓰고 서버로 보내거나 저장하지 않습니다.'],
    ['보유·이용 기간', '수집·이용 동의일로부터 30일 보관 후 파기하며, 목적 달성 또는 동의 철회 시 지체 없이 파기합니다.'],
    ['보관·열람', '안전한 클라우드 저장소(Supabase, 서울 서버)에 암호화 보관하며, 담당 설계사와 대표·관리자만 열람합니다.'],
    [
      '처리위탁·국외 이전',
      '올려 주신 자료를 진료 내역 표로 정리하는 일을 미국의 AI 회사 Anthropic에 맡깁니다. 담당 설계사가 정리를 시작하면 파일이 암호화된 통신으로 Anthropic(미국)에 전송됩니다. 그 밖의 곳에는 제공하지 않습니다.'
    ],
    ['동의 거부 권리 및 불이익', '동의를 거부하실 수 있으나, 거부 시 자료 업로드 및 진료내역 확인이 진행되지 않습니다. AI 회사로 보내는 것을 원하지 않으시면 동의하지 마시고 담당 설계사에게 말씀해 주세요.']
  ] as [string, string][]
}

export function kindLabelOf(kind: string): string {
  return HIRA_UPLOAD_KINDS.find((k) => k.v === kind)?.label ?? '내 진료정보 열람'
}

export function normalizeOrigin(origin: string): string {
  return (origin ?? '').trim().replace(/\/+$/, '')
}

/** 고객에게 보낼 업로드 링크. */
export function buildHiraUploadUrl(origin: string, requestId: string, token: string): string {
  return `${normalizeOrigin(origin)}/?hira-upload=${HIRA_UPLOAD_QUERY_VALUE}&r=${encodeURIComponent(requestId)}&t=${encodeURIComponent(token)}`
}

/** 주소창 쿼리에서 링크 값 읽기(?hira-upload=1&r=..&t=..). */
export function parseHiraUploadParams(search: string): { linked: boolean; r: string; t: string } {
  try {
    const p = new URLSearchParams(search)
    return { linked: p.get('hira-upload') === HIRA_UPLOAD_QUERY_VALUE, r: (p.get('r') ?? '').trim(), t: (p.get('t') ?? '').trim() }
  } catch {
    return { linked: false, r: '', t: '' }
  }
}

/**
 * 설계사가 카톡에 붙여넣을 안내 문구 + 링크.
 * 예) [SJ INVEST] 홍길동님, 심평원에서 내 진료정보 PDF를 받아 아래 링크에 올려 주세요.
 *     비용 없음 · 10초 완료!
 *     https://.../?hira-upload=1&r=...&t=...
 *     (24시간 이내 1회용 링크)
 */
export function buildHiraUploadShareText(input: { customerName: string; brandName: string; url: string; kindLabel?: string }): string {
  const name = (input.customerName ?? '').trim()
  const who = name ? `${name}님, ` : ''
  const doc = input.kindLabel && input.kindLabel.includes('약') ? '내가 먹는 약' : '내 진료정보'
  return [
    `[${input.brandName}] ${who}심평원에서 ${doc} PDF를 받아 아래 링크에 올려 주세요.`,
    '비용 없음 · 10초 완료!',
    input.url,
    `(${HIRA_UPLOAD_TTL_HOURS}시간 이내 1회용 링크)`
  ].join('\n')
}

export function digitsOnly(s: string): string {
  return (s ?? '').replace(/\D/g, '')
}

/** 생년월일 8자리(YYYYMMDD) 검증 — 문제가 없으면 null. */
export function birth8Problem(input: string, now: Date = new Date()): string | null {
  const d = digitsOnly(input)
  if (!d) return '생년월일 8자리를 입력해 주세요.'
  if (d.length !== 8) return '생년월일 8자리(예: 19900101)를 입력해 주세요.'
  const y = Number(d.slice(0, 4))
  const m = Number(d.slice(4, 6))
  const day = Number(d.slice(6, 8))
  if (y < 1900 || y > now.getFullYear() || m < 1 || m > 12 || day < 1) return '생년월일을 다시 확인해 주세요.'
  const lastDay = new Date(y, m, 0).getDate()
  if (day > lastDay) return '생년월일을 다시 확인해 주세요.'
  return null
}

/**
 * PDF 잠금 해제에 시도할 비밀번호 후보 — 8자리 생년월일, 그리고 6자리(주민번호 앞자리).
 * (심평원 PDF는 생년월일 8자리 또는 6자리 암호 — 둘 다 이 기기 안에서만 시도한다.)
 */
export function pdfPasswordCandidates(input: string): string[] {
  const d = digitsOnly(input)
  if (d.length === 8) return [d, d.slice(2)]
  return d ? [d] : []
}

/**
 * 올릴 수 있는 파일 종류 — PDF, JPG, PNG, GIF, WEBP. (AI 판독이 읽을 수 있는 형식만)
 */
export function uploadableKindOf(file: { name?: string; type?: string }): 'pdf' | 'image' | null {
  const type = (file.type ?? '').toLowerCase()
  const name = file.name ?? ''
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  const okImage = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']
  if (okImage.includes(type)) return 'image'
  if (!type || type === 'application/octet-stream') {
    if (/\.(jpe?g|png|gif|webp)$/i.test(name)) return 'image'
  }
  return null
}

/** 고른 파일 중 올릴 수 있는 것만 남기고, 못 올리는 개수를 돌려준다. */
export function filterHiraUploadFiles<T extends { name?: string; type?: string }>(list: T[]): { ok: T[]; rejected: number } {
  const ok: T[] = []
  let rejected = 0
  for (const f of list) {
    if (uploadableKindOf(f)) ok.push(f)
    else rejected += 1
  }
  return { ok, rejected }
}

export type HiraSubmitGate = { ok: true } | { ok: false; error: string }

/**
 * 고객 화면 제출 가능 여부 — 한 곳에서 모두 검사한다(테스트 대상).
 *  - STEP 1 동의 미체크 → 차단
 *  - STEP 3 파일 없음 / 잠긴 PDF 가 있는데 생년월일이 없거나 형식이 틀림 → 차단
 */
export function canSubmitHiraUpload(input: {
  consent: boolean
  fileCount: number
  needsUnlock: boolean
  birth: string
  busy?: boolean
}): HiraSubmitGate {
  if (input.busy) return { ok: false, error: '올리는 중입니다. 잠시만 기다려 주세요.' }
  if (!input.consent) return { ok: false, error: 'STEP 1. 민감정보 수집·이용 동의에 먼저 체크해 주세요.' }
  if (input.fileCount <= 0) return { ok: false, error: 'STEP 3. 받은 PDF나 사진을 한 개 이상 골라 주세요.' }
  if (input.fileCount > MAX_HIRA_UPLOAD_FILES) return { ok: false, error: `한 번에 ${MAX_HIRA_UPLOAD_FILES}개까지 올릴 수 있어요.` }
  if (input.needsUnlock) {
    const problem = birth8Problem(input.birth)
    if (problem) return { ok: false, error: `비밀번호가 걸린 PDF가 있어요. ${problem}` }
  }
  return { ok: true }
}

/** 파일 크기 안내 문구(용량 초과 검사는 서버·호출부와 같은 기준). */
export function fileTooLarge(size: number): boolean {
  return size > MAX_HIRA_UPLOAD_MB * 1024 * 1024
}
