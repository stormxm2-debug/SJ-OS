/**
 * 생명보험사 공식 「보험금 청구서」 양식의 기본 자동 채움 위치 (15곳).
 * - 손해보험(claimFormDefaults.ts)과 분리된 파일 — 보험사명 정규화 키가 손해보험과 섞이지 않는다.
 *   (삼성생명 ≠ 삼성화재, 한화생명 ≠ 한화손해보험, DB생명 ≠ DB손해보험, NC…)
 * - 좌표는 각 양식 1페이지의 실제 pt(좌상단 원점)로 잰 값을 페이지 크기 비율(0~1)로 바꾼다.
 * - 양식 1페이지에 칸이 없는 항목(증권번호·병원명 등)은 추측해 넣지 않는다.
 * - 두 곳(스캔 이미지 PDF: 한화생명·흥국생명)은 렌더 이미지에서 표 경계를 재서 적었다.
 */

import type { DefaultSlot } from './claimFormDefaults'

interface PtSlot {
  fieldKey: string
  /** boxGrid 를 쓰면 생략 가능하다 */
  x?: number
  y?: number
  size?: number
  maxW?: number
  /** 최대 줄 수(2 이상이면 개행 보존 + 여러 줄) */
  maxLines?: number
  /** 여러 줄 글자 블록의 최대 높이(pt) */
  maxH?: number
  /** 박스형 글자 칸(pt 좌표) — 있으면 x·y·maxW 대신 이 칸 영역으로 슬롯을 만든다 */
  boxGrid?: {
    cells: number
    x: number
    w: number
    pitch: number
    hyphenAfter?: number | number[]
    hyphenGap?: number | number[]
    y: number
    h: number
  }
  /** 인쇄 라벨 접미사(예: 은행) 제거 */
  trimSuffix?: string
}

function lifeFromPt(pageW: number, pageH: number, rows: PtSlot[]): DefaultSlot[] {
  const round4 = (v: number): number => Math.round(v * 10000) / 10000
  return rows.map((r) => {
    const slot: DefaultSlot = r.boxGrid
      ? {
          fieldKey: r.fieldKey,
          page: 0,
          xf: round4(r.boxGrid.x / pageW),
          yf: round4(r.boxGrid.y / pageH),
          sizePt: r.size ?? 10,
          maxWidthF: round4(
            ((r.boxGrid.cells - 1) * r.boxGrid.pitch +
              (Array.isArray(r.boxGrid.hyphenGap)
                ? r.boxGrid.hyphenGap.reduce((a, b) => a + b, 0)
                : r.boxGrid.hyphenGap ?? 0) +
              r.boxGrid.w) /
              pageW
          ),
          boxGrid: {
            cells: r.boxGrid.cells,
            xf: round4(r.boxGrid.x / pageW),
            cellWF: round4(r.boxGrid.w / pageW),
            pitchF: round4(r.boxGrid.pitch / pageW),
            ...(r.boxGrid.hyphenAfter !== undefined ? { hyphenAfter: r.boxGrid.hyphenAfter } : {}),
            ...(r.boxGrid.hyphenGap !== undefined
              ? {
                  hyphenGapF: Array.isArray(r.boxGrid.hyphenGap)
                    ? r.boxGrid.hyphenGap.map((g) => round4(g / pageW))
                    : round4(r.boxGrid.hyphenGap / pageW)
                }
              : {}),
            heightF: round4(r.boxGrid.h / pageH)
          }
        }
      : {
          fieldKey: r.fieldKey,
          page: 0,
          xf: round4((r.x ?? 0) / pageW),
          yf: round4((r.y ?? 0) / pageH),
          sizePt: r.size ?? 10
        }
    if (!r.boxGrid && r.maxW !== undefined) slot.maxWidthF = round4(r.maxW / pageW)
    if (r.maxLines !== undefined) slot.maxLines = r.maxLines
    if (r.maxH !== undefined) slot.maxHeightF = round4(r.maxH / pageH)
    if (r.trimSuffix) slot.trimSuffix = r.trimSuffix
    return slot
  })
}

/**
 * 삼성생명 「보험금 청구서」 1페이지 (595×842pt)
 * 피보험자 성명·주민번호·휴대폰 / 사고일시 YY·MM·DD / 사고장소 및 경위 / 실손통원 병명 /
 * 수령 계좌 3칸 / 하단 작성일·수익자(대리인) 성명.
 * 1페이지에는 증권번호·병원명 칸이 없다.
 */
const SAMSUNG_LIFE: DefaultSlot[] = lifeFromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 120.5, y: 120.4, size: 10, maxW: 57.9 },
  { fieldKey: 'insuredBirth6', x: 232.2, y: 120.4, size: 10, maxW: 92.4 },
  { fieldKey: 'insuredPhone', x: 378.4, y: 120.4, size: 10, maxW: 84.9 },
  { fieldKey: 'accountHolder', x: 120.5, y: 334.7, size: 10, maxW: 57.9 }, // 수익자 성명
  { fieldKey: 'accidentYY', x: 154.3, y: 180.0, size: 10, maxW: 37.0 },
  { fieldKey: 'accidentMM', x: 209.0, y: 180.0, size: 10, maxW: 16.0 },
  { fieldKey: 'accidentDD', x: 242.0, y: 180.0, size: 10, maxW: 16.0 },
  { fieldKey: 'detail', x: 195.3, y: 197.0, size: 9, maxW: 368.4 }, // 사고장소 및 경위
  { fieldKey: 'diagnosis', x: 152.9, y: 256.5, size: 9, maxW: 212.6 }, // 실손 통원 의료비 청구시 병명
  { fieldKey: 'bank', x: 161.1, y: 453.7, size: 10, maxW: 75.9 },
  { fieldKey: 'accountHolder', x: 284.1, y: 453.7, size: 10, maxW: 75.9 }, // 예금주
  { fieldKey: 'account', x: 428.3, y: 453.7, size: 10, maxW: 135.4 },
  { fieldKey: 'claimYYYY', x: 280.3, y: 720.3, size: 9, maxW: 21.0 },
  { fieldKey: 'claimMM', x: 315.5, y: 720.3, size: 9, maxW: 11.0 },
  { fieldKey: 'claimDD', x: 340.0, y: 720.3, size: 9, maxW: 11.0 },
  { fieldKey: 'insuredName', x: 438.0, y: 720.3, size: 9, maxW: 80.0 } // 수익자(대리인) 성명
])

/**
 * 한화생명 「보험금 청구서」 1페이지 (595×842pt, 스캔 이미지 PDF — 2025-08 양식)
 * 피보험자 성명·주민번호·휴대전화 / 대표 수령인 성명 / 입금받으실 계좌 3칸 /
 * 사고일시(한 칸) · 사고경위 / 실손통원치료 의료비청구시 병명 / 하단 작성일·수령인 성명.
 * 1페이지에는 증권번호·병원명·진단명(주치료) 칸이 없다.
 */
const HANWHA_LIFE: DefaultSlot[] = lifeFromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 120.0, y: 143.4, size: 10, maxW: 102.0 },
  { fieldKey: 'insuredBirth6', x: 303.0, y: 143.4, size: 10, maxW: 247.4 },
  { fieldKey: 'insuredPhone', x: 453.9, y: 161.3, size: 10, maxW: 96.5 },
  { fieldKey: 'accountHolder', x: 120.0, y: 221.2, size: 10, maxW: 102.0 }, // 대표 수령인 성명
  { fieldKey: 'bank', x: 151.0, y: 294.5, size: 10, maxW: 79.0 },
  { fieldKey: 'accountHolder', x: 255.0, y: 294.5, size: 10, maxW: 80.7 }, // 예금주
  { fieldKey: 'account', x: 354.0, y: 294.5, size: 10, maxW: 196.0 },
  { fieldKey: 'accidentDate', x: 165.8, y: 374.0, size: 10, maxW: 131.3 }, // 사고일시 (한 칸)
  { fieldKey: 'detail', x: 165.8, y: 391.5, size: 10, maxW: 131.3 }, // 사고경위
  { fieldKey: 'diagnosis', x: 180.0, y: 410.5, size: 9.5, maxW: 160.0 }, // 실손통원치료 의료비청구시 병명
  { fieldKey: 'claimYYYY', x: 120.3, y: 680.0, size: 10, maxW: 77.0 },
  { fieldKey: 'claimMM', x: 208.3, y: 680.0, size: 10, maxW: 32.0 },
  { fieldKey: 'claimDD', x: 251.7, y: 680.0, size: 10, maxW: 32.0 },
  { fieldKey: 'accountHolder', x: 360.3, y: 680.0, size: 10, maxW: 155.0 } // 수령인 성명
])

/**
 * 교보생명 「보험금 청구서」 1페이지 (595.28×841.89pt) — 개정일 2026.11.30
 * 피보험자 성명·주민번호·휴대폰 / 수익자 성명 / 사고일시 YY·MM·DD / 사고경위 / 병명 /
 * 입금받으실 계좌 3칸 / 하단 수익자(청구자) 성명. 작성일 칸이 없는 양식이다.
 */
const KYOBO_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 100.8, y: 85.7, size: 9.5, maxW: 73.4 },
  { fieldKey: 'insuredBirth6', x: 217.0, y: 85.7, size: 9.5, maxW: 107.4 },
  { fieldKey: 'insuredPhone', x: 364.4, y: 85.7, size: 9.5, maxW: 81.9 },
  { fieldKey: 'accountHolder', x: 100.8, y: 133.7, size: 9.5, maxW: 73.4 }, // 수익자 성명
  { fieldKey: 'accidentYY', x: 121.0, y: 278.2, size: 9.5, maxW: 23.5 },
  { fieldKey: 'accidentMM', x: 158.5, y: 278.2, size: 9.5, maxW: 16.0 },
  { fieldKey: 'accidentDD', x: 188.5, y: 278.2, size: 9.5, maxW: 16.0 },
  { fieldKey: 'detail', x: 205.2, y: 292.7, size: 9.5, maxW: 360.0 }, // 사고경위(질병은 증상 및 치료내용)
  { fieldKey: 'diagnosis', x: 305.2, y: 332.3, size: 9.5, maxW: 248.8 }, // 병명
  { fieldKey: 'bank', x: 139.8, y: 420.2, size: 9.5, maxW: 76.7 },
  { fieldKey: 'account', x: 257.9, y: 420.2, size: 9.5, maxW: 169.2 },
  { fieldKey: 'accountHolder', x: 460.8, y: 420.2, size: 9.5, maxW: 107.4 }, // 예금주
  { fieldKey: 'insuredName', x: 397.8, y: 699.1, size: 9.5, maxW: 33.5 } // 수익자(청구자) 성명
])

/**
 * 신한라이프 「보험금 청구서」 1페이지 (595.28×841.89pt) — 2026.04 양식
 * 피보험자 성명·주민번호·휴대폰 / 수익자 성명 / 사고(발병)일시(20 인쇄 → YY)·사고장소(초진병원)·경위·병명 /
 * 보험금 수령 계좌 3칸 / 작성일(20 인쇄 → YY)·보험수익자(청구자) 성명.
 */
const SHINHAN_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 173.0, y: 329.3, size: 9.5, maxW: 91.0 },
  { fieldKey: 'insuredBirth6', x: 320.0, y: 329.3, size: 9.5, maxW: 100.4 },
  { fieldKey: 'insuredPhone', x: 471.0, y: 329.3, size: 9.5, maxW: 92.9 },
  // 수익자(보험금수령자) 성명 — 칸 안에 "동일시 상동 기재" 안내가 인쇄되어 있어 그 앞 좁은 자리에 맞춘다
  { fieldKey: 'accountHolder', x: 171.5, y: 376.8, size: 9.5, maxW: 21.5 },
  { fieldKey: 'accidentYY', x: 172.5, y: 154.1, size: 9, maxW: 14.5 },
  { fieldKey: 'accidentMM', x: 198.7, y: 154.1, size: 9, maxW: 14.0 },
  { fieldKey: 'accidentDD', x: 225.6, y: 154.1, size: 9, maxW: 12.0 },
  { fieldKey: 'hospital', x: 426.0, y: 154.1, size: 9, maxW: 138.0 }, // 사고장소(초진병원)
  { fieldKey: 'detail', x: 161.7, y: 170.7, size: 9, maxW: 145.0 }, // 사고(발병)경위
  { fieldKey: 'diagnosis', x: 333.8, y: 170.7, size: 9, maxW: 230.0 }, // 병명
  { fieldKey: 'bank', x: 140.4, y: 245.3, size: 9, maxW: 36.8 },
  { fieldKey: 'accountHolder', x: 209.3, y: 245.3, size: 9, maxW: 47.1 }, // 예금주
  { fieldKey: 'account', x: 297.8, y: 245.3, size: 9, maxW: 266.1 },
  { fieldKey: 'claimYY', x: 141.1, y: 660.3, size: 9, maxW: 19.5 },
  { fieldKey: 'claimMM', x: 174.9, y: 660.3, size: 9, maxW: 19.5 },
  { fieldKey: 'claimDD', x: 208.8, y: 660.3, size: 9, maxW: 17.5 },
  { fieldKey: 'insuredName', x: 353.5, y: 660.3, size: 9, maxW: 96.2 } // 보험수익자(청구자) 성명
])

/**
 * NH농협생명 「보험금 청구서(일반 고객용)」 1페이지 (595.28×841.89pt) — 2026.11.3 개정
 * 피보험자 성명·주민번호·휴대전화 / 수익자 성명 / 사고일시 YY·MM·DD / 사고경위 /
 * 실손 청구 시 치료병명 / 보험금 수령계좌 3칸 / 청구일·수익자 성명.
 */
const NH_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 121.3, y: 88.8, size: 9, maxW: 67.3 },
  { fieldKey: 'insuredBirth6', x: 233.2, y: 88.8, size: 9, maxW: 98.9 },
  { fieldKey: 'insuredPhone', x: 377.2, y: 88.8, size: 9, maxW: 95.6 },
  { fieldKey: 'accountHolder', x: 121.3, y: 268.5, size: 9, maxW: 67.3 }, // 수익자 성명
  { fieldKey: 'accidentYY', x: 169.3, y: 160.0, size: 9, maxW: 38.0 },
  { fieldKey: 'accidentMM', x: 221.8, y: 160.0, size: 9, maxW: 18.0 },
  { fieldKey: 'accidentDD', x: 253.5, y: 160.0, size: 9, maxW: 15.5 },
  { fieldKey: 'detail', x: 228.9, y: 173.2, size: 9, maxW: 243.9 }, // 사고경위(구체적으로 작성)
  { fieldKey: 'diagnosis', x: 252.4, y: 225.1, size: 9, maxW: 79.7 }, // 실손(통원·처방) 청구 시 치료병명
  { fieldKey: 'bank', x: 154.6, y: 364.4, size: 9, maxW: 105.2 },
  { fieldKey: 'accountHolder', x: 294.9, y: 364.4, size: 9, maxW: 105.2 }, // 예금주
  { fieldKey: 'account', x: 442.6, y: 364.4, size: 9, maxW: 124.1 },
  { fieldKey: 'claimYYYY', x: 134.9, y: 672.5, size: 9, maxW: 38.0 },
  { fieldKey: 'claimMM', x: 186.6, y: 672.5, size: 9, maxW: 32.4 },
  { fieldKey: 'claimDD', x: 232.7, y: 672.5, size: 9, maxW: 32.5 },
  { fieldKey: 'insuredName', x: 372.3, y: 672.5, size: 9, maxW: 159.4 } // 수익자 성명
])

/**
 * 미래에셋생명 「보험금 청구서」 1페이지 (595.28×841.89pt)
 * 피보험자 성명·주민번호·휴대폰 / 수익자 성명 / 입금 계좌 3칸 /
 * 사고일시 YY·MM·DD / 사고경위 / 실손의료비 청구시 병명 / 작성일(20 인쇄 → YY)·청구인 성명.
 */
const MIRAEASSET_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 139.1, y: 101.3, size: 9.5, maxW: 59.2 },
  { fieldKey: 'insuredBirth6', x: 246.8, y: 101.3, size: 9.5, maxW: 70.6 },
  { fieldKey: 'insuredPhone', x: 365.9, y: 101.3, size: 9.5, maxW: 70.5 },
  { fieldKey: 'accountHolder', x: 139.1, y: 144.3, size: 9.5, maxW: 59.2 }, // 수익자 성명
  { fieldKey: 'bank', x: 139.1, y: 248.2, size: 9.5, maxW: 59.2 },
  { fieldKey: 'accountHolder', x: 246.8, y: 248.2, size: 9.5, maxW: 70.6 }, // 예금주
  { fieldKey: 'account', x: 365.9, y: 248.2, size: 9.5, maxW: 198.1 },
  { fieldKey: 'accidentYY', x: 139.1, y: 362.2, size: 9.5, maxW: 33.0 },
  { fieldKey: 'accidentMM', x: 187.2, y: 362.2, size: 9.5, maxW: 17.6 },
  { fieldKey: 'accidentDD', x: 218.6, y: 362.2, size: 9.5, maxW: 17.7 },
  { fieldKey: 'detail', x: 139.1, y: 382.0, size: 9.5, maxW: 424.8 }, // 사고경위
  { fieldKey: 'diagnosis', x: 139.1, y: 425.9, size: 9.5, maxW: 424.8 }, // 병명
  { fieldKey: 'claimYY', x: 99.1, y: 632.7, size: 9.5, maxW: 22.4 },
  { fieldKey: 'claimMM', x: 135.4, y: 632.7, size: 9.5, maxW: 22.3 },
  { fieldKey: 'claimDD', x: 171.6, y: 632.7, size: 9.5, maxW: 22.4 },
  { fieldKey: 'insuredName', x: 292.2, y: 633.2, size: 9.5, maxW: 70.5 } // 청구인 성명
])

/**
 * 동양생명 「보험금 청구서」 1페이지 (595.28×841.89pt) — 사고보험금청구서 공양식 20260923
 * 피보험자 성명·주민등록번호·휴대전화 / 수익자 성명 / 입금받으실 계좌 3칸 /
 * 사고(발병)일시 YY·MM·DD · 경위 · 주치료 병명 및 병명코드 / 접수일자(20 인쇄 → YY) · 청구인(수익자) 성명.
 */
const DONGYANG_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 77.2, y: 126.6, size: 9, maxW: 76.2 },
  { fieldKey: 'insuredBirth6', x: 244.4, y: 126.6, size: 9, maxW: 115.9 },
  { fieldKey: 'insuredPhone', x: 451.3, y: 126.6, size: 9, maxW: 107.1 },
  { fieldKey: 'accountHolder', x: 119.7, y: 188.9, size: 9, maxW: 83.4 }, // 수익자성명
  { fieldKey: 'bank', x: 175.2, y: 242.6, size: 9, maxW: 66.1 },
  { fieldKey: 'account', x: 289.8, y: 242.6, size: 9, maxW: 118.7 },
  { fieldKey: 'accountHolder', x: 449.7, y: 242.6, size: 9, maxW: 108.7 }, // 예금주
  { fieldKey: 'accidentYY', x: 179.7, y: 484.9, size: 9, maxW: 37.7 },
  { fieldKey: 'accidentMM', x: 231.5, y: 484.9, size: 9, maxW: 19.5 },
  { fieldKey: 'accidentDD', x: 265.1, y: 484.9, size: 9, maxW: 19.6 },
  { fieldKey: 'detail', x: 179.7, y: 496.7, size: 9, maxW: 140.0 }, // 사고(발병) 경위
  { fieldKey: 'diagnosis', x: 419.0, y: 496.7, size: 9, maxW: 139.4 }, // 주치료 병명 및 병명코드
  { fieldKey: 'claimYY', x: 147.5, y: 643.8, size: 9.5, maxW: 17.8 },
  { fieldKey: 'claimMM', x: 180.9, y: 643.8, size: 9.5, maxW: 15.0 },
  { fieldKey: 'claimDD', x: 210.9, y: 643.8, size: 9.5, maxW: 15.6 },
  { fieldKey: 'insuredName', x: 380.4, y: 643.8, size: 9.5, maxW: 96.6 } // 청구인(수익자) 성명
])

/**
 * 흥국생명 「보험금 청구서」 1페이지 (2480×3463pt — 300dpi 스캔 이미지 PDF, 2026.01.02 개정)
 * 좌표는 스캔 이미지 픽셀과 1:1인 페이지 pt 그대로다. (fillPdf 가 글자 크기를 페이지 폭에 비례해 키운다.)
 * 피보험자 성명·주민번호·휴대폰 / 보험금 수령계좌 3칸 / 사고일시 YY·MM·DD / 사고경위 / 병명 /
 * 하단 작성일(20 인쇄 → YY) · 수익자(청구인) 성명.
 * 수익자 성명 칸에는 "동일시 상동 기재" 안내가 인쇄되어 있어 비워 둔다.
 */
const HEUNGKUK_LIFE: DefaultSlot[] = lifeFromPt(2480.0, 3463.0, [
  { fieldKey: 'insuredName', x: 385, y: 429.6, size: 10, maxW: 265 },
  // 주민번호 — 스캔 양식의 점선 13칸(1026~2323px, 6칸 뒤 '-' 자리)에 1칸=1글자로 가운데 정렬한다.
  {
    fieldKey: 'insuredRrn',
    size: 10,
    boxGrid: { cells: 13, x: 1026, w: 90, pitch: 96.45, hyphenAfter: 6, hyphenGap: 49.3, y: 405.5, h: 58 }
  },
  // 휴대폰 — 점선 11칸(1168~2323px, 3-4-4: 3칸 뒤·7칸 뒤 '-' 자리)에 1칸=1글자로 가운데 정렬한다.
  {
    fieldKey: 'insuredPhone',
    size: 10,
    boxGrid: { cells: 11, x: 1168, w: 90, pitch: 96.4, hyphenAfter: [3, 7], hyphenGap: [50.8, 50.4], y: 531, h: 65 }
  },
  { fieldKey: 'bank', x: 360, y: 1414.2, size: 10, maxW: 1105 },
  { fieldKey: 'accountHolder', x: 1725, y: 1414.2, size: 10, maxW: 660 }, // 예금주명
  { fieldKey: 'account', x: 400, y: 1511.6, size: 10, maxW: 1950 }, // 계좌번호(숫자만)
  { fieldKey: 'accidentYY', x: 412, y: 2221.6, size: 10, maxW: 398 },
  { fieldKey: 'accidentMM', x: 865, y: 2221.6, size: 10, maxW: 180 },
  { fieldKey: 'accidentDD', x: 1100, y: 2221.6, size: 10, maxW: 180 },
  { fieldKey: 'detail', x: 390, y: 2318.6, size: 10, maxW: 1970 }, // 사고경위
  { fieldKey: 'diagnosis', x: 390, y: 2415.2, size: 10, maxW: 580 }, // 병명
  { fieldKey: 'claimYY', x: 235, y: 3138.6, size: 10, maxW: 90 },
  { fieldKey: 'claimMM', x: 375, y: 3138.6, size: 10, maxW: 105 },
  { fieldKey: 'claimDD', x: 530, y: 3138.6, size: 10, maxW: 105 },
  { fieldKey: 'insuredName', x: 1450, y: 3138.6, size: 10, maxW: 300 } // 수익자(청구인) 성명
])

/**
 * KB라이프 「보험금 청구서」 1페이지 (595×842pt) — 2026-09 양식
 * 피보험자 성명·주민번호·휴대전화 / 수익자(청구자) 성명 / 초진병원명 / 사고일시 YY·MM·DD /
 * 상세기재(사고경위) / 계좌정보 3칸 / 하단 작성일·수익자(청구자) 성명. 진단명·증권번호 칸이 없다.
 */
const KB_LIFE: DefaultSlot[] = lifeFromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 130.6, y: 324.0, size: 9, maxW: 76.0 },
  { fieldKey: 'insuredBirth6', x: 255.3, y: 324.0, size: 9, maxW: 77.2 },
  { fieldKey: 'insuredPhone', x: 381.1, y: 324.0, size: 9, maxW: 62.2 },
  { fieldKey: 'accountHolder', x: 130.6, y: 338.2, size: 9, maxW: 76.0 }, // 수익자(청구자) 성명
  { fieldKey: 'hospital', x: 285.3, y: 169.3, size: 9, maxW: 129.0 }, // 초진병원명
  { fieldKey: 'accidentYY', x: 125.9, y: 198.0, size: 9, maxW: 27.6 },
  { fieldKey: 'accidentMM', x: 167.5, y: 198.0, size: 9, maxW: 15.1 },
  { fieldKey: 'accidentDD', x: 196.6, y: 198.0, size: 9, maxW: 15.1 },
  { fieldKey: 'detail', x: 130.6, y: 212.2, size: 8.5, maxW: 202.9 }, // 상세기재
  { fieldKey: 'bank', x: 161.7, y: 426.5, size: 9, maxW: 121.1 },
  { fieldKey: 'account', x: 327.0, y: 426.5, size: 9, maxW: 123.1 },
  { fieldKey: 'accountHolder', x: 493.1, y: 426.5, size: 9, maxW: 76.1 }, // 예금주명
  { fieldKey: 'claimYYYY', x: 199.2, y: 656.5, size: 9, maxW: 72.6 },
  // 하단 작성일 — 인쇄 '년'(274.8~283.8pt) 뒤·'월'(312.9~321.9pt) 앞 빈칸에 월, '월' 뒤·'일'(351.0~360.0pt) 앞 빈칸에 일.
  { fieldKey: 'claimMM', x: 292.3, y: 656.5, size: 9, maxW: 20.0 },
  { fieldKey: 'claimDD', x: 330.4, y: 656.5, size: 9, maxW: 20.0 },
  { fieldKey: 'insuredName', x: 98.2, y: 683.0, size: 9, maxW: 111.4 } // 수익자(청구자) 성명
])

/**
 * 라이나생명 「보험금 청구서」 1페이지 (595×842pt) — 관리번호 CLAIM-SUBMIT-20201218 (2페이지는 SAMPLE)
 * 피보험자 성명·주민등록번호·연락처 / 수익자 성명 / 은행명·계좌번호 /
 * 사고일시 YY·MM·DD / 사고경위 / 하단 작성일.
 * 1페이지에는 예금주·병원명·진단명 칸이 없다(계좌는 은행명·계좌번호만).
 */
const LINA_LIFE: DefaultSlot[] = lifeFromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 82.1, y: 172.3, size: 10, maxW: 63.7 },
  { fieldKey: 'insuredBirth6', x: 210.2, y: 172.3, size: 10, maxW: 157.8 },
  { fieldKey: 'insuredPhone', x: 404.9, y: 172.3, size: 10, maxW: 144.6 },
  { fieldKey: 'accountHolder', x: 82.1, y: 233.0, size: 10, maxW: 63.7 }, // 보험계약의 수익자 성명
  { fieldKey: 'bank', x: 124.6, y: 329.3, size: 9, maxW: 62.9 },
  { fieldKey: 'account', x: 237.9, y: 329.3, size: 9, maxW: 118.6 },
  { fieldKey: 'accidentYY', x: 162.1, y: 519.2, size: 9, maxW: 51.9 },
  { fieldKey: 'accidentMM', x: 238.5, y: 519.2, size: 9, maxW: 19.2 },
  { fieldKey: 'accidentDD', x: 282.4, y: 519.2, size: 9, maxW: 19.2 },
  { fieldKey: 'detail', x: 162.1, y: 538.1, size: 9, maxW: 383.3 }, // 사고경위
  { fieldKey: 'claimYYYY', x: 441.7, y: 742.6, size: 9, maxW: 24.2 },
  { fieldKey: 'claimMM', x: 485.4, y: 742.6, size: 9, maxW: 14.2 },
  { fieldKey: 'claimDD', x: 518.2, y: 742.6, size: 9, maxW: 15.8 }
])

/**
 * 메트라이프생명 「보험금 청구서」 1페이지 (595.28×841.89pt) — 2026-09-21 인쇄
 * 피보험자 성명·주민번호·휴대폰 / 수익자 성명 / 발생(발병)일시 YY·MM·DD / 발생경위 /
 * 계좌정보 3칸(은행·예금주·계좌번호) / 하단 작성일·수익자(청구자) 성명.
 * 1페이지에는 병원명·진단명(별도 칸)·증권번호 칸이 없다.
 */
const METLIFE_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 121.3, y: 245.8, size: 9, maxW: 105.3 },
  { fieldKey: 'insuredBirth6', x: 276.5, y: 245.8, size: 9, maxW: 111.9 },
  { fieldKey: 'insuredPhone', x: 437.4, y: 245.8, size: 9, maxW: 118.7 },
  // 수익자 성명 — 칸 안에 "동일시 상동 기재" 안내가 인쇄되어 있어 그 앞 좁은 자리에 맞춘다
  { fieldKey: 'accountHolder', x: 120.5, y: 324.8, size: 9, maxW: 24.5 },
  { fieldKey: 'bank', x: 276.5, y: 433.9, size: 9, maxW: 111.7 },
  { fieldKey: 'accountHolder', x: 436.7, y: 433.9, size: 9, maxW: 118.7 }, // 예금주
  { fieldKey: 'account', x: 276.5, y: 449.5, size: 9, maxW: 278.9 },
  { fieldKey: 'accidentYY', x: 259.0, y: 161.8, size: 9, maxW: 33.0 },
  { fieldKey: 'accidentMM', x: 304.6, y: 161.8, size: 9, maxW: 9.6 },
  { fieldKey: 'accidentDD', x: 325.5, y: 161.8, size: 9, maxW: 9.9 },
  { fieldKey: 'detail', x: 121.3, y: 189.5, size: 9, maxW: 219.0 }, // 발생경위
  { fieldKey: 'claimYYYY', x: 79.2, y: 679.5, size: 9.5, maxW: 22.0 },
  { fieldKey: 'claimMM', x: 118.2, y: 679.5, size: 9.5, maxW: 9.6 },
  { fieldKey: 'claimDD', x: 145.2, y: 679.5, size: 9.5, maxW: 9.6 },
  { fieldKey: 'insuredName', x: 259.2, y: 679.5, size: 9.5, maxW: 85.9 } // 수익자(청구자) 성명
])

/**
 * AIA생명 「보험금 청구서」 1페이지 (595×842pt) — AIA_kr_Form001_202611
 * 피보험자 한글이름·주민등록번호·휴대폰번호 / 수익자 한글이름 / 수익자의 계좌 3칸 /
 * 사고일시(한 칸) · 사고경위 · 질병명(실손의료비 10만원 이하) / 하단 작성일·수익자/청구인 성명.
 * 1페이지에는 병원명·증권번호 칸이 없다.
 */
const AIA_LIFE: DefaultSlot[] = lifeFromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 146.5, y: 163.5, size: 9, maxW: 65.5 },
  { fieldKey: 'insuredBirth6', x: 273.5, y: 163.5, size: 9, maxW: 113.5 },
  { fieldKey: 'insuredPhone', x: 447.5, y: 163.5, size: 9, maxW: 114.5 },
  { fieldKey: 'accountHolder', x: 146.5, y: 190.5, size: 9, maxW: 65.5 }, // 수익자 한글이름
  { fieldKey: 'bank', x: 146.5, y: 427.5, size: 9, maxW: 65.5 },
  { fieldKey: 'accountHolder', x: 273.5, y: 427.5, size: 9, maxW: 65.5 }, // 예금주
  { fieldKey: 'account', x: 401.5, y: 427.5, size: 9, maxW: 160.5 },
  { fieldKey: 'accidentDate', x: 146.5, y: 551.5, size: 9, maxW: 83.5 }, // 사고일시 (한 칸)
  // 사고경위 칸(144~234 × 565~580, 높이 15pt, 폭 90pt) — 2줄까지 래핑하고 칸 높이에 맞게 글씨를 줄인다.
  { fieldKey: 'detail', x: 146.5, y: 565.8, size: 9, maxW: 83.0, maxLines: 2, maxH: 13.8 }, // 사고경위
  { fieldKey: 'diagnosis', x: 146.5, y: 582.5, size: 9, maxW: 83.5 }, // 질병명
  { fieldKey: 'claimYYYY', x: 444.0, y: 737.5, size: 9, maxW: 27.0 },
  { fieldKey: 'claimMM', x: 486.0, y: 737.5, size: 9, maxW: 26.0 },
  { fieldKey: 'claimDD', x: 527.0, y: 737.5, size: 9, maxW: 26.0 },
  { fieldKey: 'insuredName', x: 401.0, y: 770.0, size: 10, maxW: 94.0 } // 수익자 / 청구인 성명
])

/**
 * KDB생명 「보험금 청구서」 1페이지 (595.28×841.89pt) — 양식개정 2025.03
 * 피보험자 성명·주민등록번호·휴대폰 / 수익자 성명 / 보험금 수령 계좌 3칸 /
 * 사고일시(20 인쇄 → YY)·MM·DD / 사고경위 / 실손통원 간소화 청구 병명(1.) /
 * 하단 수익자 성명. 작성일·병원명·증권번호 칸이 없는 양식이다.
 */
const KDB_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 150.4, y: 98.4, size: 9, maxW: 76.4 },
  { fieldKey: 'insuredBirth6', x: 298.6, y: 98.4, size: 9, maxW: 98.7 },
  { fieldKey: 'insuredPhone', x: 448.5, y: 98.4, size: 9, maxW: 117.5 },
  { fieldKey: 'accountHolder', x: 150.4, y: 149.1, size: 9, maxW: 76.4 }, // 수익자 성명
  { fieldKey: 'bank', x: 128.2, y: 249.0, size: 9, maxW: 79.2 },
  { fieldKey: 'accountHolder', x: 238.9, y: 249.0, size: 9, maxW: 74.7 }, // 예금주
  { fieldKey: 'account', x: 352.2, y: 249.0, size: 9, maxW: 213.8 },
  { fieldKey: 'accidentYY', x: 164.8, y: 434.6, size: 9, maxW: 22.6 },
  { fieldKey: 'accidentMM', x: 200.4, y: 434.6, size: 9, maxW: 19.0 },
  { fieldKey: 'accidentDD', x: 233.5, y: 434.6, size: 9, maxW: 14.7 },
  { fieldKey: 'detail', x: 150.4, y: 453.4, size: 9, maxW: 415.6 }, // 사고경위
  { fieldKey: 'diagnosis', x: 150.4, y: 510.0, size: 9, maxW: 214.4 }, // 실손통원 간소화 청구 병명(1.)
  { fieldKey: 'insuredName', x: 445.2, y: 651.8, size: 9.5, maxW: 86.7 } // 수익자 성명
])

/**
 * DB생명 「보험금 청구서」 1페이지 (595.28×841.89pt) — 개정 2026.04.13
 * 피보험자 성명·주민번호·휴대전화 / 수익자 성명 / 입금받으실 계좌 3칸 /
 * 사고 일시 YY·MM·DD / 사고 경위 / 병명(진단명) / 청구 일자·수익자(청구인) 성명.
 * 1페이지에는 병원명·증권번호 칸이 없다.
 */
const DB_LIFE: DefaultSlot[] = lifeFromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 116.0, y: 128.7, size: 9, maxW: 72.0 },
  { fieldKey: 'insuredBirth6', x: 228.0, y: 128.7, size: 9, maxW: 110.0 },
  { fieldKey: 'insuredPhone', x: 377.0, y: 128.7, size: 9, maxW: 111.0 },
  { fieldKey: 'accountHolder', x: 116.0, y: 151.6, size: 9, maxW: 72.0 }, // 수익자 성명
  // 인쇄 라벨 "은행"이 값 뒤에 붙어 있으므로 값 끝의 "은행"은 떼어 중복을 막는다(예: 테스트은행 → 테스트).
  { fieldKey: 'bank', x: 98.5, y: 325.0, size: 9, maxW: 83.6, trimSuffix: '은행' },
  { fieldKey: 'account', x: 244.2, y: 325.4, size: 9, maxW: 149.7 },
  { fieldKey: 'accountHolder', x: 436.5, y: 325.5, size: 9, maxW: 143.1 }, // 예금주
  { fieldKey: 'accidentYY', x: 139.0, y: 475.0, size: 9, maxW: 37.0 },
  { fieldKey: 'accidentMM', x: 189.3, y: 475.0, size: 9, maxW: 23.5 },
  { fieldKey: 'accidentDD', x: 225.8, y: 475.0, size: 9, maxW: 23.5 },
  { fieldKey: 'detail', x: 196.5, y: 492.5, size: 9, maxW: 147.0 }, // 사고 경위(구체적으로 작성)
  { fieldKey: 'diagnosis', x: 399.5, y: 492.5, size: 9.5, maxW: 179.0 }, // 병명(진단명)
  { fieldKey: 'claimYYYY', x: 96.7, y: 732.0, size: 10, maxW: 47.1 },
  { fieldKey: 'claimMM', x: 159.5, y: 732.0, size: 10, maxW: 33.2 },
  { fieldKey: 'claimDD', x: 208.3, y: 732.0, size: 10, maxW: 29.4 },
  { fieldKey: 'insuredName', x: 350.3, y: 718.5, size: 10, maxW: 178.8 } // 수익자(청구인) 성명
])

/**
 * iM라이프 「보험금 청구서」 1페이지 (595.44×841.68pt, 1장 양식) — 2026.08.18
 * 피보험자 성명·주민번호·연락처 / 수익자 성명 / 송금계좌 3칸 /
 * 사고(발병)일시(20 인쇄 → YY)·MM·DD · 사고장소(초진병원) · 경위 · 병명 /
 * 하단 작성일(20 인쇄 → YY) · 청구자 성명.
 */
const IM_LIFE: DefaultSlot[] = lifeFromPt(595.44, 841.68, [
  { fieldKey: 'insuredName', x: 102.4, y: 339.5, size: 9, maxW: 96.8 },
  { fieldKey: 'insuredBirth6', x: 266.7, y: 339.5, size: 9, maxW: 116.9 },
  { fieldKey: 'insuredPhone', x: 453.4, y: 339.5, size: 9, maxW: 107.5 },
  { fieldKey: 'accountHolder', x: 102.1, y: 391.7, size: 9, maxW: 226.9 }, // 보험수익자 성명
  { fieldKey: 'bank', x: 156.9, y: 457.0, size: 9, maxW: 88.9 },
  { fieldKey: 'account', x: 318.3, y: 457.0, size: 9, maxW: 102.6 },
  { fieldKey: 'accountHolder', x: 480.1, y: 457.0, size: 9, maxW: 80.9 }, // 예금주
  { fieldKey: 'accidentYY', x: 209.4, y: 189.0, size: 9, maxW: 15.3 },
  { fieldKey: 'accidentMM', x: 238.8, y: 189.0, size: 9, maxW: 15.3 },
  { fieldKey: 'accidentDD', x: 268.2, y: 189.0, size: 9, maxW: 15.3 },
  { fieldKey: 'hospital', x: 465.4, y: 189.0, size: 9, maxW: 94.7 }, // 사고장소(초진병원)
  { fieldKey: 'detail', x: 198.0, y: 212.5, size: 9, maxW: 362.0 }, // 사고(발병)경위
  { fieldKey: 'diagnosis', x: 198.0, y: 232.2, size: 9, maxW: 57.3 }, // 병명
  { fieldKey: 'claimYY', x: 244.4, y: 728.5, size: 10, maxW: 32.4 },
  { fieldKey: 'claimMM', x: 296.9, y: 728.5, size: 10, maxW: 31.7 },
  { fieldKey: 'claimDD', x: 348.7, y: 728.5, size: 10, maxW: 35.4 },
  { fieldKey: 'insuredName', x: 83.1, y: 709.5, size: 9, maxW: 71.9 } // 청구자 성명
])

/**
 * 생명보험사별 기본 위치 목록 — 보험사명은 normalizeInsurerName 기준 키로 비교한다.
 * 손해보험 키(삼성손해·한화손해·db손해·kb손해·농협손해·흥국손해)와는 겹치지 않는다.
 */
export const LIFE_DEFAULT_ENTRIES: { names: string[]; slots: DefaultSlot[] }[] = [
  { names: ['삼성생명', '삼성생명보험'], slots: SAMSUNG_LIFE },
  { names: ['한화생명', '한화생명보험'], slots: HANWHA_LIFE },
  { names: ['교보생명', '교보생명보험'], slots: KYOBO_LIFE },
  { names: ['신한라이프', '신한라이프생명'], slots: SHINHAN_LIFE },
  { names: ['NH농협생명', 'NH농협생명보험', '농협생명'], slots: NH_LIFE },
  { names: ['미래에셋생명', '미래에셋생명보험'], slots: MIRAEASSET_LIFE },
  { names: ['동양생명', '동양생명보험'], slots: DONGYANG_LIFE },
  { names: ['흥국생명', '흥국생명보험'], slots: HEUNGKUK_LIFE },
  { names: ['KB라이프', 'KB라이프생명'], slots: KB_LIFE },
  { names: ['라이나생명', '라이나생명보험'], slots: LINA_LIFE },
  { names: ['메트라이프생명', '메트라이프'], slots: METLIFE_LIFE },
  { names: ['AIA생명', 'AIA생명보험'], slots: AIA_LIFE },
  { names: ['KDB생명', 'KDB생명보험'], slots: KDB_LIFE },
  { names: ['DB생명', 'DB생명보험'], slots: DB_LIFE },
  { names: ['iM라이프', 'iM라이프생명'], slots: IM_LIFE }
]
