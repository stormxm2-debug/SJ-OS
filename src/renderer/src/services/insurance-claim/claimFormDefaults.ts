/**
 * 보험사 공식 청구서 양식의 "기본 자동 채움 위치".
 * - 양식 PDF를 등록한 직후(저장된 위치가 아직 없을 때) 이 위치로 먼저 채운다.
 * - 편집기에서 위치를 옮겨 저장하면 그 뒤로는 저장된 위치(template)가 우선한다.
 * - 좌표는 페이지 크기 대비 비율(0~1, 좌상단 원점) — pdfFill.ts 의 FillItem 과 같다.
 * 순수 모듈(서버·DOM 의존 없음) — 테스트 가능.
 */

export interface DefaultSlot {
  fieldKey: string
  page: number
  xf: number
  yf: number
  sizePt?: number
  /** 텍스트가 넘지 않아야 할 칸 폭(페이지 폭 대비 비율) — 긴 글은 이 폭 안에 맞게 줄인다. */
  maxWidthF?: number
}

/**
 * 삼성화재 「보험금 청구서」 1페이지 (A4)
 * maxWidthF = 각 칸 상자 너비(페이지 폭 대비)의 92% — 라벨·상자 테두리 안에서 줄이도록 여유를 둔다.
 */
const SAMSUNG_FIRE: DefaultSlot[] = [
  // 1. 인적 사항
  { fieldKey: 'insuredName', page: 0, xf: 0.212, yf: 0.2, sizePt: 10, maxWidthF: 0.147 },
  { fieldKey: 'insuredBirth6', page: 0, xf: 0.475, yf: 0.2, sizePt: 10, maxWidthF: 0.147 },
  { fieldKey: 'accountHolder', page: 0, xf: 0.322, yf: 0.248, sizePt: 10, maxWidthF: 0.147 }, // 보험금 수령인 성명
  { fieldKey: 'insuredPhone', page: 0, xf: 0.528, yf: 0.248, sizePt: 10, maxWidthF: 0.185 },
  // 2. 사고 사항
  { fieldKey: 'accidentYY', page: 0, xf: 0.24, yf: 0.389, sizePt: 10, maxWidthF: 0.034 },
  { fieldKey: 'accidentMM', page: 0, xf: 0.313, yf: 0.389, sizePt: 10, maxWidthF: 0.034 },
  { fieldKey: 'accidentDD', page: 0, xf: 0.374, yf: 0.389, sizePt: 10, maxWidthF: 0.034 },
  { fieldKey: 'detail', page: 0, xf: 0.192, yf: 0.413, sizePt: 9, maxWidthF: 0.665 },
  { fieldKey: 'hospital', page: 0, xf: 0.192, yf: 0.436, sizePt: 10, maxWidthF: 0.309 },
  { fieldKey: 'diagnosis', page: 0, xf: 0.562, yf: 0.436, sizePt: 10, maxWidthF: 0.317 },
  // 3. 보험금 수령 계좌
  { fieldKey: 'bank', page: 0, xf: 0.318, yf: 0.59, sizePt: 10, maxWidthF: 0.147 },
  { fieldKey: 'account', page: 0, xf: 0.518, yf: 0.59, sizePt: 10, maxWidthF: 0.224 },
  { fieldKey: 'accountHolder', page: 0, xf: 0.802, yf: 0.59, sizePt: 10, maxWidthF: 0.124 },
  // 작성일 · 피보험자(성명)
  { fieldKey: 'claimYYYY', page: 0, xf: 0.14, yf: 0.781, sizePt: 10, maxWidthF: 0.068 },
  { fieldKey: 'claimMM', page: 0, xf: 0.203, yf: 0.781, sizePt: 10, maxWidthF: 0.037 },
  { fieldKey: 'claimDD', page: 0, xf: 0.248, yf: 0.781, sizePt: 10, maxWidthF: 0.037 },
  { fieldKey: 'insuredName', page: 0, xf: 0.735, yf: 0.781, sizePt: 10, maxWidthF: 0.155 }
]

const DEFAULTS: { match: RegExp; slots: DefaultSlot[] }[] = [{ match: /삼성화재/, slots: SAMSUNG_FIRE }]

/** 보험사 이름에 맞는 기본 위치(없으면 빈 배열). */
export function defaultClaimTemplate(insurer: string): DefaultSlot[] {
  const key = (insurer ?? '').replace(/\s/g, '')
  return DEFAULTS.find((d) => d.match.test(key))?.slots ?? []
}

/**
 * 저장된 위치 + 기본 위치 합치기. 저장된 위치가 우선이고,
 * 저장본에 없는 항목(그때 값이 비어 있어 배치되지 않은 칸)만 기본 위치로 보충한다.
 */
export function mergeClaimTemplate<T extends DefaultSlot>(saved: T[], defaults: DefaultSlot[]): DefaultSlot[] {
  const have = new Set(saved.map((s) => s.fieldKey))
  return [...saved, ...defaults.filter((d) => !have.has(d.fieldKey))]
}

function splitDate(raw: string): { y: string; m: string; d: string } | null {
  const m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(raw ?? '')
  if (!m) return null
  return { y: m[1], m: m[2].padStart(2, '0'), d: m[3].padStart(2, '0') }
}

/**
 * 생년월일을 주민번호 앞 6자리(YYMMDD)로 만든다.
 * YYYY-MM-DD·YYYY.MM.DD·YYYYMMDD 뿐 아니라 6자리(900101)와 주민번호(900101-1234567)도 받는다.
 */
export function birthToYYMMDD(raw: string): string | undefined {
  const s = (raw ?? '').trim()
  if (!s) return undefined
  const full = splitDate(s)
  if (full) return `${full.y.slice(2)}${full.m}${full.d}`
  const digits = s.replace(/\D/g, '')
  let six: string | undefined
  if (digits.length === 6) six = digits
  else if (digits.length === 8) six = digits.slice(2)
  else if (digits.length === 13) six = digits.slice(0, 6)
  if (!six) return undefined
  const mm = Number(six.slice(2, 4))
  const dd = Number(six.slice(4, 6))
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return undefined
  return six
}

/**
 * 입력값에 양식 칸 모양에 맞춘 파생 값을 더한다.
 * 예) 사고일 2026.12.03 → accidentYY '26' · accidentMM '12' · accidentDD '03'
 */
export function expandClaimValues(values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...values }
  const acc = splitDate(values.accidentDate ?? '')
  if (acc) {
    out.accidentYY = acc.y.slice(2)
    out.accidentMM = acc.m
    out.accidentDD = acc.d
  }
  const claim = splitDate(values.claimDate ?? '')
  if (claim) {
    out.claimYYYY = claim.y
    out.claimMM = claim.m
    out.claimDD = claim.d
  }
  const birth6 = birthToYYMMDD(values.insuredBirth ?? '')
  if (birth6) out.insuredBirth6 = birth6
  return out
}

/** 파일 이름에서 보험사를 알아내기 위한 주요 보험사 이름(긴 이름 우선 비교). */
const KNOWN_INSURERS = [
  '삼성화재', '삼성생명', '현대해상', 'DB손해보험', 'DB생명', 'KB손해보험', 'KB라이프', '메리츠화재', '한화손해보험', '한화생명',
  '롯데손해보험', '흥국화재', '흥국생명', 'MG손해보험', '농협손해보험', '농협생명', '하나손해보험', '하나생명', '교보생명', '교보라이프플래닛',
  '신한라이프', '동양생명', '미래에셋생명', 'ABL생명', 'AIA생명', 'AIG손해보험', '라이나생명', '라이나손해보험', '메트라이프', '푸본현대생명',
  'KDB생명', 'iM라이프', 'IBK연금보험', '처브라이프', '카디프생명', 'AXA손해보험', '캐롯손해보험', '카카오페이손해보험', '우체국보험', '새마을금고'
]

/**
 * 양식 파일 이름에서 보험사 이름을 찾는다. (예: "삼성화재_보험금청구서.pdf" → "삼성화재")
 * extra(팩스 목록 등 앱에 등록된 보험사 이름)를 먼저 보고, 없으면 주요 보험사 목록에서 찾는다.
 */
export function inferInsurerFromFileName(fileName: string, extra: string[] = []): string | undefined {
  const key = (fileName ?? '').replace(/\.pdf$/i, '').replace(/[\s_\-.()[\]]/g, '').toLowerCase()
  if (!key) return undefined
  const names = [...extra, ...KNOWN_INSURERS].map((n) => n.trim()).filter(Boolean)
  return names
    .sort((a, b) => b.length - a.length)
    .find((n) => key.includes(n.replace(/\s/g, '').toLowerCase()))
}

/** 청구서 화면에서 바로 체크할 수 있게 보여 주는 자주 쓰는 보험사. */
export const COMMON_INSURERS = ['삼성화재', '현대해상', 'DB손해보험', 'KB손해보험', '메리츠화재', '한화손해보험', '롯데손해보험', '흥국화재', '삼성생명', '한화생명', '교보생명', '신한라이프']
