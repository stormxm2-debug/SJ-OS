/**
 * 올린 건강자료(심평원 진료정보·투약내역)를 나눠 읽을 때 쓰는 순수 계산.
 * 심평원 내역은 한 쪽에 줄이 많아, 통째로 읽히면 AI 답이 중간에 잘린다('판독 형식 오류').
 * 그래서 PDF는 몇 쪽씩 나눠 읽고 줄을 합친다.
 */

/** 이 쪽수를 넘는 PDF는 나눠 읽는다 */
export const UPLOAD_CHUNK_OVER = 3
/** 한 묶음의 쪽수 */
export const UPLOAD_CHUNK_PAGES = 3
/** 한꺼번에 읽는 묶음 수 */
export const UPLOAD_PARALLEL = 3

export type TreatRow = Record<string, unknown>

const key = (r: TreatRow): string =>
  [r.resTreatStartDate, r.resHospitalName, r.resDiseaseName, r.resDiseaseCode, r.resTreatType, r.resDeductibleAmt, r.resTotalDosingdays]
    .map((v) => String(v ?? '').replace(/\s+/g, ''))
    .join('|')

/**
 * 묶음별 진료 줄을 하나로 합친다 — 묶음 경계에서 똑같은 줄이 두 번 잡히면 한 번만.
 * 날짜 최신순으로 정렬한다(날짜 없는 줄은 뺀다).
 */
export function mergeTreatRows(parts: TreatRow[][]): TreatRow[] {
  const seen = new Set<string>()
  const out: TreatRow[] = []
  for (const rows of parts) {
    for (const r of rows) {
      if (!r || !r.resTreatStartDate) continue
      const k = key(r)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(r)
    }
  }
  return out.sort((a, b) => String(b.resTreatStartDate).localeCompare(String(a.resTreatStartDate)))
}
