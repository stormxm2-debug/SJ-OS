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
}

/** 삼성화재 「보험금 청구서」 1페이지 (A4) */
const SAMSUNG_FIRE: DefaultSlot[] = [
  // 1. 인적 사항
  { fieldKey: 'insuredName', page: 0, xf: 0.212, yf: 0.2, sizePt: 10 },
  { fieldKey: 'insuredBirth6', page: 0, xf: 0.475, yf: 0.2, sizePt: 10 },
  { fieldKey: 'accountHolder', page: 0, xf: 0.322, yf: 0.248, sizePt: 10 }, // 보험금 수령인 성명
  { fieldKey: 'insuredPhone', page: 0, xf: 0.528, yf: 0.248, sizePt: 10 },
  // 2. 사고 사항
  { fieldKey: 'accidentYY', page: 0, xf: 0.24, yf: 0.389, sizePt: 10 },
  { fieldKey: 'accidentMM', page: 0, xf: 0.313, yf: 0.389, sizePt: 10 },
  { fieldKey: 'accidentDD', page: 0, xf: 0.374, yf: 0.389, sizePt: 10 },
  { fieldKey: 'detail', page: 0, xf: 0.192, yf: 0.413, sizePt: 9 },
  { fieldKey: 'hospital', page: 0, xf: 0.192, yf: 0.436, sizePt: 10 },
  { fieldKey: 'diagnosis', page: 0, xf: 0.562, yf: 0.436, sizePt: 10 },
  // 3. 보험금 수령 계좌
  { fieldKey: 'bank', page: 0, xf: 0.318, yf: 0.59, sizePt: 10 },
  { fieldKey: 'account', page: 0, xf: 0.518, yf: 0.59, sizePt: 10 },
  { fieldKey: 'accountHolder', page: 0, xf: 0.802, yf: 0.59, sizePt: 10 },
  // 작성일 · 피보험자(성명)
  { fieldKey: 'claimYYYY', page: 0, xf: 0.14, yf: 0.781, sizePt: 10 },
  { fieldKey: 'claimMM', page: 0, xf: 0.203, yf: 0.781, sizePt: 10 },
  { fieldKey: 'claimDD', page: 0, xf: 0.248, yf: 0.781, sizePt: 10 },
  { fieldKey: 'insuredName', page: 0, xf: 0.735, yf: 0.781, sizePt: 10 }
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
  const birth = splitDate(values.insuredBirth ?? '')
  if (birth) out.insuredBirth6 = `${birth.y.slice(2)}${birth.m}${birth.d}`
  return out
}
