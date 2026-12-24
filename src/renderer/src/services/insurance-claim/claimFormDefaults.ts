/**
 * 보험사 공식 청구서 양식의 "기본 자동 채움 위치".
 * - 양식 PDF를 등록한 직후(저장된 위치가 아직 없을 때) 이 위치로 먼저 채운다.
 * - 편집기에서 위치를 옮겨 저장하면 그 뒤로는 저장된 위치(template)가 우선한다.
 * - 좌표는 페이지 크기 대비 비율(0~1, 좌상단 원점) — pdfFill.ts 의 FillItem 과 같다.
 * 순수 모듈(서버·DOM 의존 없음) — 테스트 가능.
 */

import { normalizeInsurerName } from '../../../../shared/insurance/insurerName'
import { LIFE_DEFAULT_ENTRIES } from './claimFormDefaultsLife'

export interface DefaultSlot {
  fieldKey: string
  page: number
  xf: number
  yf: number
  sizePt?: number
  /** 텍스트가 넘지 않아야 할 칸 폭(페이지 폭 대비 비율) — 긴 글은 이 폭 안에 맞게 줄인다. */
  maxWidthF?: number
  /** 최대 줄 수(기본 1 — 한 줄 양식 칸). 2 이상이면 개행을 보존해 여러 줄로 그린다. */
  maxLines?: number
  /** 여러 줄 글자 블록이 넘지 않아야 할 높이(페이지 높이 비율) — 줄이 칸 아래로 넘치지 않게 글씨를 줄인다. */
  maxHeightF?: number
  /** 박스형 글자 칸(주민번호 13칸 등) — 한 글자씩 칸 가운데에 그린다(pdfFill.ClaimBoxGrid 참고). */
  boxGrid?: {
    cells: number
    xf: number
    cellWF: number
    pitchF: number
    hyphenAfter?: number | number[]
    hyphenGapF?: number | number[]
    heightF?: number
  }
  /** 인쇄된 안내문·라벨 자리를 흰색으로 덮고 그 위에 그린다(페이지 비율, 좌상단 원점). */
  mask?: { xf: number; yf: number; widthF: number; heightF: number }
  /** 인쇄 라벨에 이미 붙어 있는 접미사(예: 병원·은행) — 값 끝에 같은 말이 있으면 떼어 중복을 막는다. */
  trimSuffix?: string
  /** 'text'(기본) | 'check'(동의함 네모 V체크) | 'signature'(손으로 그린 서명 이미지) */
  kind?: 'text' | 'check' | 'signature'
  /** 서명 이미지가 들어갈 칸 크기(페이지 비율) — kind:'signature' */
  widthF?: number
  heightF?: number
}

/**
 * 삼성화재 「보험금 청구서」 (9쪽, 595.28×841.89pt)
 * - 1쪽 주민번호: 인쇄된 '-' 자리에 글자의 '-'가 오게 x 를 맞춰 `900101-1234567`(82.4pt) 전체가 칸(267.2~399.5pt) 안에 들어간다.
 * - 동의서 2·4·5·6쪽 '동의함 □' 12곳에 V체크(박스 22.5pt).
 * - 1쪽 하단·5쪽·6쪽 서명란 9곳(피보험자·법정대리인·보험수익자)에 손으로 그린 서명.
 *   (7~9쪽은 보험금 지급절차 안내문이라 체크·서명 칸이 없다. 3쪽도 체크·서명 없음)
 * - 서명란 왼쪽 '성명' 칸에도 이름을 함께 넣는다 — 1쪽 하단 3줄 + 5·6쪽 하단 3줄씩(총 9줄).
 */
const SAMSUNG_FIRE: DefaultSlot[] = [
  // 1. 인적 사항
  { fieldKey: 'insuredName', page: 0, xf: 0.212, yf: 0.2, sizePt: 10, maxWidthF: 0.147 },
  // 주민번호 — 앞 6자리(900101) 또는 뒷자리까지(900101-1234567, 82.4pt). 인쇄 '-' 자리에 '-'가 오게 x 를 맞췄다.
  { fieldKey: 'insuredRrn', page: 0, xf: 0.4971, yf: 0.2, sizePt: 10, maxWidthF: 0.168 },
  { fieldKey: 'accountHolder', page: 0, xf: 0.322, yf: 0.248, sizePt: 10, maxWidthF: 0.147 }, // 보험금 수령인 성명
  { fieldKey: 'insuredPhone', page: 0, xf: 0.528, yf: 0.248, sizePt: 10, maxWidthF: 0.185 },
  // 2. 사고 사항
  { fieldKey: 'accidentYY', page: 0, xf: 0.24, yf: 0.389, sizePt: 10, maxWidthF: 0.034 },
  { fieldKey: 'accidentMM', page: 0, xf: 0.313, yf: 0.389, sizePt: 10, maxWidthF: 0.034 },
  { fieldKey: 'accidentDD', page: 0, xf: 0.374, yf: 0.389, sizePt: 10, maxWidthF: 0.034 },
  // 사고(내원) 경위 (행 높이 19.8pt: 342.3~362.1) — 2줄까지 + 행 높이 안으로 글씨 축소
  { fieldKey: 'detail', page: 0, xf: 0.192, yf: 0.4072, sizePt: 9, maxWidthF: 0.665, maxLines: 2, maxHeightF: 0.0217 },
  { fieldKey: 'hospital', page: 0, xf: 0.192, yf: 0.436, sizePt: 10, maxWidthF: 0.309 },
  { fieldKey: 'diagnosis', page: 0, xf: 0.562, yf: 0.436, sizePt: 10, maxWidthF: 0.317 },
  // 3. 보험금 수령 계좌
  { fieldKey: 'bank', page: 0, xf: 0.318, yf: 0.59, sizePt: 10, maxWidthF: 0.147 },
  { fieldKey: 'account', page: 0, xf: 0.518, yf: 0.59, sizePt: 10, maxWidthF: 0.224 },
  { fieldKey: 'accountHolder', page: 0, xf: 0.802, yf: 0.59, sizePt: 10, maxWidthF: 0.124 },
  // 작성일 · 피보험자(성명) — 이름 뒤 빈칸(476~520pt)에 서명을 놓으므로 이름 폭을 좁힌다.
  { fieldKey: 'claimYYYY', page: 0, xf: 0.14, yf: 0.781, sizePt: 10, maxWidthF: 0.068 },
  { fieldKey: 'claimMM', page: 0, xf: 0.203, yf: 0.781, sizePt: 10, maxWidthF: 0.037 },
  { fieldKey: 'claimDD', page: 0, xf: 0.248, yf: 0.781, sizePt: 10, maxWidthF: 0.037 },
  { fieldKey: 'insuredName', page: 0, xf: 0.735, yf: 0.781, sizePt: 10, maxWidthF: 0.06 },
  // 1쪽 하단 2·3줄(법정대리인·보험수익자)·5쪽·6쪽 하단 — '성명' 칸에도 이름을 같이 넣는다(서명 왼쪽).
  ...fromPt(595.28, 841.89, [
    { fieldKey: 'insuredName', page: 0, x: 437.4, y: 671.5, size: 10, maxW: 35.7 },
    { fieldKey: 'insuredName', page: 0, x: 437.4, y: 685.5, size: 10, maxW: 35.7 },
    { fieldKey: 'insuredName', page: 4, x: 408, y: 392.4, size: 10, maxW: 50 },
    { fieldKey: 'insuredName', page: 4, x: 408, y: 412.4, size: 10, maxW: 50 },
    { fieldKey: 'insuredName', page: 4, x: 408, y: 432.4, size: 10, maxW: 50 },
    { fieldKey: 'insuredName', page: 5, x: 408, y: 500.6, size: 10, maxW: 50 },
    { fieldKey: 'insuredName', page: 5, x: 408, y: 520.6, size: 10, maxW: 50 },
    { fieldKey: 'insuredName', page: 5, x: 408, y: 540.6, size: 10, maxW: 50 }
  ]),
  // 2·4·5·6쪽 '동의함 □' 체크 (박스 22.5pt 정중앙)
  checkSlot(595.28, 841.89, 1, 496.38, 665.98, 16.6),
  checkSlot(595.28, 841.89, 1, 496.38, 570.62, 16.7),
  checkSlot(595.28, 841.89, 1, 496.38, 475.35, 16.6),
  checkSlot(595.28, 841.89, 3, 496.38, 342.55, 16.6),
  checkSlot(595.28, 841.89, 3, 496.38, 260.91, 16.6),
  checkSlot(595.28, 841.89, 3, 496.38, 163.97, 16.7),
  checkSlot(595.28, 841.89, 3, 496.38, 423.45, 16.6),
  checkSlot(595.28, 841.89, 4, 496.38, 224.03, 16.6),
  checkSlot(595.28, 841.89, 4, 496.38, 294.33, 16.6),
  checkSlot(595.28, 841.89, 4, 496.38, 145.66, 16.7),
  checkSlot(595.28, 841.89, 5, 488.73, 395.97, 16.7),
  checkSlot(595.28, 841.89, 5, 488.73, 449.69, 16.7),
  // 서명란 9곳 — 1쪽 하단 3곳(이름 뒤 ~ (서명) 앞), 5쪽 3곳, 6쪽 3곳
  signatureSlot(595.28, 841.89, 0, 476, 657, 44, 12),
  signatureSlot(595.28, 841.89, 0, 476, 671, 44, 12),
  signatureSlot(595.28, 841.89, 0, 476, 685, 44, 12),
  // 5·6쪽 서명 칸은 이름 칸(408~458) 오른쪽 462~517pt 로 좁혀 '성명 + 서명'이 나란히 들어간다.
  signatureSlot(595.28, 841.89, 4, 462, 391.2, 55, 16),
  signatureSlot(595.28, 841.89, 4, 462, 411.2, 55, 16),
  signatureSlot(595.28, 841.89, 4, 462, 431.2, 55, 16),
  signatureSlot(595.28, 841.89, 5, 462, 499.4, 55, 16),
  signatureSlot(595.28, 841.89, 5, 462, 519.4, 55, 16),
  signatureSlot(595.28, 841.89, 5, 462, 539.4, 55, 16)
]

/**
 * 공식 양식 PDF 1페이지의 실제 pt 좌표(좌상단 원점)를 페이지 크기 비율(0~1)로 바꾼다.
 * - x, y: 칸 안에서 글자가 시작할 지점(pt)
 * - maxW: 글자가 넘지 않아야 할 칸 폭(pt)
 * 양식 미리보기에서 잰 pt 값을 그대로 적어 두면, 페이지 크기가 조금 다른 PDF(A4 595×842 부근)에서도
 * 같은 칸에 맞게 들어간다.
 */
interface PtSlot {
  fieldKey: string
  /** boxGrid 를 쓰면 생략 가능하다 */
  x?: number
  y?: number
  size?: number
  maxW?: number
  page?: number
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
  /** 인쇄 안내문을 덮을 흰 영역(pt) */
  mask?: { x: number; y: number; w: number; h: number }
  /** 인쇄 라벨 접미사(병원·은행) 제거 */
  trimSuffix?: string
  kind?: 'text' | 'check' | 'signature'
  widthF?: number
  heightF?: number
}

function fromPt(pageW: number, pageH: number, rows: PtSlot[]): DefaultSlot[] {
  const round4 = (v: number): number => Math.round(v * 10000) / 10000
  return rows.map((r) => {
    const slot: DefaultSlot = r.boxGrid
      ? {
          fieldKey: r.fieldKey,
          page: r.page ?? 0,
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
          page: r.page ?? 0,
          xf: round4((r.x ?? 0) / pageW),
          yf: round4((r.y ?? 0) / pageH),
          sizePt: r.size ?? 10
        }
    if (!r.boxGrid && r.maxW !== undefined) slot.maxWidthF = round4(r.maxW / pageW)
    if (r.maxLines !== undefined) slot.maxLines = r.maxLines
    if (r.maxH !== undefined) slot.maxHeightF = round4(r.maxH / pageH)
    if (r.mask) {
      slot.mask = {
        xf: round4(r.mask.x / pageW),
        yf: round4(r.mask.y / pageH),
        widthF: round4(r.mask.w / pageW),
        heightF: round4(r.mask.h / pageH)
      }
    }
    if (r.trimSuffix) slot.trimSuffix = r.trimSuffix
    if (r.kind) slot.kind = r.kind
    if (r.widthF !== undefined) slot.widthF = round4(r.widthF)
    if (r.heightF !== undefined) slot.heightF = round4(r.heightF)
    return slot
  })
}

/**
 * 동의서 '동의함 □' 체크박스 — 박스 정중앙(cx, cy)에 sizePt 크기의 V체크가 들어가게 왼쪽 위 좌표를 잡는다.
 * (pdfFill.ts 의 check 는 (xf, yf) 를 왼쪽 위로 sizePt×sizePt 칸을 그린다 — DB손보 dbConsent 와 같은 방식)
 */
function checkSlot(pageW: number, pageH: number, page: number, cx: number, cy: number, sizePt: number): DefaultSlot {
  const half = sizePt / 2
  return {
    fieldKey: 'consentCheck',
    page,
    kind: 'check',
    xf: Math.round(((cx - half) / pageW) * 10000) / 10000,
    yf: Math.round(((cy - half) / pageH) * 10000) / 10000,
    sizePt
  }
}

/** 서명란 — 페이지 좌표(pt, 좌상단 원점)로 적은 칸(x, y, w, h)을 비율로 바꾼다.
 * mask 를 켜면 서명 칸 안의 인쇄된 '(서명)'·'서명(인)' 자리표시 글자를 흰색으로 덮고 서명을 그린다. */
function signatureSlot(pageW: number, pageH: number, page: number, x: number, y: number, w: number, h: number, mask = false): DefaultSlot {
  const r = (v: number): number => Math.round(v * 10000) / 10000
  const slot: DefaultSlot = {
    fieldKey: 'signature',
    page,
    kind: 'signature',
    xf: r(x / pageW),
    yf: r(y / pageH),
    widthF: r(w / pageW),
    heightF: r(h / pageH)
  }
  if (mask) {
    slot.mask = {
      xf: r(x / pageW),
      yf: r(y / pageH),
      widthF: r(w / pageW),
      heightF: r(h / pageH)
    }
  }
  return slot
}

/**
 * 현대해상 「보험금청구서(질병·상해)」 (7쪽, 595.44×841.68pt)
 * - 주민번호: 인쇄된 '-' 자리에 글자의 '-'가 오게 x 를 맞춰 `900101-1234567`(82.4pt) 전체를 넣는다.
 * - 2·3·4쪽 '동의함 □' 10곳에 V체크(박스 19.8pt).
 * - 1쪽·4쪽 서명란 2곳(1쪽 하단 (서명) 칸, 4쪽 동의자 서명 칸)에 서명. 5쪽은 작성예시라 넣지 않는다.
 * 이 양식 1페이지에는 증권번호·진단명 칸이 없다.
 */
const HYUNDAI_MARINE: DefaultSlot[] = [
  ...fromPt(595.44, 841.68, [
  { fieldKey: 'insuredName', x: 124.7, y: 224.3, size: 10, maxW: 76.6 },
  { fieldKey: 'insuredRrn', x: 359.3, y: 224.61, size: 10, maxW: 206.4 },
  { fieldKey: 'insuredPhone', x: 248.0, y: 291.9, size: 9, maxW: 210.0 },
  { fieldKey: 'accidentYY', x: 110.0, y: 397.0, size: 10, maxW: 31.0 },
  { fieldKey: 'accidentMM', x: 156.0, y: 397.0, size: 10, maxW: 36.0 },
  { fieldKey: 'accidentDD', x: 207.0, y: 397.0, size: 10, maxW: 39.0 },
  // 사고경위 칸(81.1~333.6 × 437.3~469.4) — 인쇄된 안내문 "질병 내역 기재 (상해 사고 장소, 경위 기재)"가
  // 칸 안에 있어서, 그 안내문 자리를 흰색으로 덮고 그 위에 경위를 3줄까지 쓴다(겹침 방지).
  {
    fieldKey: 'detail',
    x: 85.1,
    y: 437.9,
    size: 9,
    maxW: 244.0,
    maxLines: 3,
    maxH: 30.5,
    mask: { x: 81.7, y: 437.9, w: 250.5, h: 30.9 }
  },
  { fieldKey: 'hospital', x: 384.4, y: 447.0, size: 10, maxW: 52.0 },
  { fieldKey: 'bank', x: 89.2, y: 619.6, size: 10, maxW: 93.6 },
  { fieldKey: 'account', x: 239.5, y: 619.6, size: 10, maxW: 184.5 },
  { fieldKey: 'accountHolder', x: 481.6, y: 619.6, size: 10, maxW: 81.8 },
  // 작성일자 "20__ 년" — 앞의 '20'은 인쇄되어 있어 뒤 두 자리만 넣는다.
  { fieldKey: 'claimYY', x: 109.0, y: 703.8, size: 10, maxW: 31.0 },
  { fieldKey: 'claimMM', x: 154.0, y: 703.8, size: 10, maxW: 32.0 },
  { fieldKey: 'claimDD', x: 200.0, y: 703.8, size: 10, maxW: 32.0 },
  // 1쪽·4쪽 '성명' 칸 — 인쇄된 '성명' 안내 글자 오른쪽에 이름을 서명과 함께 넣는다.
  { fieldKey: 'insuredName', page: 0, x: 430.0, y: 705.2, size: 10, maxW: 40.0 },
  { fieldKey: 'insuredName', page: 3, x: 324.0, y: 631.2, size: 10, maxW: 44.0 }
  ]),
  // 2·3·4쪽 '동의함 □' 체크 (박스 19.8pt 정중앙)
  checkSlot(595.44, 841.68, 1, 516.2, 430.6, 14.7),
  checkSlot(595.44, 841.68, 1, 515.99, 535.72, 14.7),
  checkSlot(595.44, 841.68, 1, 513.54, 660.56, 14.7),
  checkSlot(595.44, 841.68, 2, 513.32, 521.53, 14.7),
  checkSlot(595.44, 841.68, 2, 513.32, 620.75, 14.7),
  checkSlot(595.44, 841.68, 2, 511.6, 723.28, 14.7),
  checkSlot(595.44, 841.68, 3, 514.48, 546.3, 14.7),
  checkSlot(595.44, 841.68, 3, 514.26, 457.09, 14.7),
  checkSlot(595.44, 841.68, 3, 514.12, 410.87, 14.7),
  checkSlot(595.44, 841.68, 3, 514.76, 197.82, 14.7),
  // 서명 칸 2곳 — 1쪽 하단·4쪽 동의자 (서명) 칸.
  // 칸 안에 인쇄된 '(서명)'·'서명' 자리표시 글자를 흰색으로 덮고 그 위에 서명한다(라벨 겹침 방지).
  signatureSlot(595.44, 841.68, 0, 474.5, 700.5, 90, 18.5, true),
  signatureSlot(595.44, 841.68, 3, 449.2, 625.0, 77, 26, true)
]

/**
 * DB손해보험 「보험금 청구서」 (7쪽, 595.28×841.89pt)
 * - 1쪽: 실제 칸 경계를 재서 글자를 칸 안 정중앙에 맞췄다.
 *   주민번호는 앞 6자리만 있으면 `990419`, 뒷자리 7자리가 있으면 `990419-1234567` 전체(insuredRrn).
 * - 2~5쪽: 상세 동의서의 '동의함 □' 네모 11곳(2쪽 3, 3쪽 3, 4쪽 2, 5쪽 3)에 V체크.
 * - 1쪽·5쪽 하단: 서명란 6곳(피보험자·법정대리인·보험수익자)에 손으로 그린 서명 이미지.
 *   (6~7쪽은 보험금 지급절차 안내문이라 체크·서명 칸이 없다.)
 */
const DB_PAGE_W = 595.28
const DB_PAGE_H = 841.89

function dbConsent(page: number, cx: number, cy: number, sizePt = 11): DefaultSlot {
  const half = sizePt / 2
  return {
    fieldKey: 'consentCheck',
    page,
    kind: 'check',
    xf: Math.round(((cx - half) / DB_PAGE_W) * 10000) / 10000,
    yf: Math.round(((cy - half) / DB_PAGE_H) * 10000) / 10000,
    sizePt
  }
}

function dbSignature(page: number, x: number, y: number, w: number, h: number): DefaultSlot {
  return {
    fieldKey: 'signature',
    page,
    kind: 'signature',
    xf: Math.round((x / DB_PAGE_W) * 10000) / 10000,
    yf: Math.round((y / DB_PAGE_H) * 10000) / 10000,
    widthF: Math.round((w / DB_PAGE_W) * 10000) / 10000,
    heightF: Math.round((h / DB_PAGE_H) * 10000) / 10000
  }
}

const DB_INSURANCE: DefaultSlot[] = [
  ...fromPt(DB_PAGE_W, DB_PAGE_H, [
    { fieldKey: 'insuredName', x: 149.1, y: 136.0, size: 10, maxW: 84.8 },
    // 주민번호 — 앞 6자리(990419) 또는 뒤 7자리까지(990419-1234567, 82.4pt) 모두 여유(129.2pt)
    { fieldKey: 'insuredRrn', x: 288.7, y: 136.0, size: 10, maxW: 129.2 },
    { fieldKey: 'insuredPhone', x: 149.1, y: 228.1, size: 10, maxW: 84.8 },
    // 사고발생일 — 인쇄된 '년/월/일' 앞 빈칸 가운데에 26·05·31 을 둔다.
    { fieldKey: 'accidentYY', x: 117.89, y: 363.0, size: 10, maxW: 30.0 },
    { fieldKey: 'accidentMM', x: 161.99, y: 363.0, size: 10, maxW: 16.5 },
    { fieldKey: 'accidentDD', x: 193.39, y: 363.0, size: 10, maxW: 18.0 },
    { fieldKey: 'diagnosis', x: 373.0, y: 363.0, size: 10, maxW: 189.4 },
    { fieldKey: 'hospital', x: 373.0, y: 388.5, size: 10, maxW: 189.4 },
    // 사고경위 칸(407.9~433.4, 높이 25.5pt) — 2줄까지 + 칸 높이 안으로 글씨 축소
  { fieldKey: 'detail', x: 103.7, y: 412.0, size: 9, maxW: 458.7, maxLines: 2, maxH: 20.2 },
    // '계좌번호 : ' / '은행명 : ' / '예금주 : ' 라벨 뒤 4pt 간격, 라벨과 같은 기준선.
    { fieldKey: 'account', x: 173.0, y: 544.3, size: 9, maxW: 163.1 },
    { fieldKey: 'bank', x: 373.1, y: 544.3, size: 9, maxW: 63.2 },
    { fieldKey: 'accountHolder', x: 473.3, y: 544.3, size: 9, maxW: 89.6 },
    // 작성일 — '년/월/일' 앞 빈칸 가운데(2026·12·23)와 인쇄 기준선에 맞춘 피보험자(성명).
    { fieldKey: 'claimYYYY', x: 70.93, y: 682.4, size: 10, maxW: 40.0 },
    { fieldKey: 'claimMM', x: 133.29, y: 682.4, size: 10, maxW: 30.0 },
    { fieldKey: 'claimDD', x: 184.49, y: 682.4, size: 10, maxW: 30.0 },
    { fieldKey: 'insuredName', x: 417.0, y: 682.4, size: 10, maxW: 50.0 },
    // 5쪽(상세 동의서 마지막 장) 하단 작성일·피보험자(성명)
    { fieldKey: 'claimYY', page: 4, x: 100.54, y: 668.2, size: 10, maxW: 24.0 },
    { fieldKey: 'claimMM', page: 4, x: 144.14, y: 668.2, size: 10, maxW: 24.0 },
    { fieldKey: 'claimDD', page: 4, x: 195.29, y: 668.2, size: 10, maxW: 24.0 },
    { fieldKey: 'insuredName', page: 4, x: 417.0, y: 666.8, size: 10, maxW: 50.0 }
  ]),
  // 1쪽 하단 서명란 3곳 (피보험자·법정대리인·보험수익자) — 이름 글씨 기준선에 맞춰 조금 내렸다.
  dbSignature(0, 470.0, 680.8, 75.0, 16.0),
  dbSignature(0, 414.0, 697.8, 131.0, 16.0),
  dbSignature(0, 414.0, 714.8, 131.0, 16.0),
  // 2쪽 상세 동의서 — 고유식별정보·민감정보·개인(신용)정보 '동의함 □'
  dbConsent(1, 546.94, 410.81),
  dbConsent(1, 546.94, 499.06),
  dbConsent(1, 546.94, 590.06),
  // 3쪽 상세 동의서 — 제공 동의 3곳
  dbConsent(2, 546.62, 501.69),
  dbConsent(2, 546.62, 604.07),
  dbConsent(2, 546.62, 741.81),
  // 4쪽 상세 동의서 — 국외 제3자 제공 동의 2곳
  dbConsent(3, 546.62, 497.56),
  dbConsent(3, 546.62, 597.44),
  // 5쪽 상세 동의서 — 조회 동의 3곳
  dbConsent(4, 546.62, 176.81),
  dbConsent(4, 546.62, 247.69),
  dbConsent(4, 546.62, 382.69),
  // 5쪽 하단 서명란 3곳
  dbSignature(4, 470.0, 665.2, 75.0, 16.0),
  dbSignature(4, 414.0, 683.2, 131.0, 16.0),
  dbSignature(4, 414.0, 701.2, 131.0, 16.0)
]

/**
 * KB손해보험 「보험금 청구서(인보험用)」 (5쪽, 595.28×841.89pt)
 * - 주민번호: 인쇄된 '-' 자리에 글자의 '-'가 오게 x 를 맞춘다.
 * - 2·3·4쪽 '동의함 □' 11곳에 V체크(박스 14.7pt).
 * - 1쪽 하단 청구자·법정대리인 서명(인) 2곳 + 4쪽 (서명/인) 3곳(동의자·법정대리인1·2) 서명.
 */
const KB_INSURANCE: DefaultSlot[] = [
  ...fromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 112.2, y: 100.95, size: 10, maxW: 63.4 },
  // 주민번호 — 인쇄된 점선 13칸(226.4~557.8pt, 6칸 뒤 '-' 자리)에 1칸=1글자로 가운데 정렬한다.
  {
    fieldKey: 'insuredRrn',
    size: 10,
    boxGrid: { cells: 13, x: 226.4, w: 21.5, pitch: 24.65, hyphenAfter: 6, hyphenGap: 13.8, y: 94.8, h: 21.3 }
  },
  { fieldKey: 'insuredPhone', x: 129.0, y: 130.6, size: 10, maxW: 95.0 },
  { fieldKey: 'accidentYY', x: 162.0, y: 417.1, size: 10, maxW: 21.0 },
  { fieldKey: 'accidentMM', x: 207.0, y: 417.1, size: 10, maxW: 47.0 },
  { fieldKey: 'accidentDD', x: 279.0, y: 417.1, size: 10, maxW: 47.0 },
  // 사고경위 칸(69.1~352.7 × 432.7~492.5) — 아래쪽 회색 안내문(추가청구건…) 위 434~472pt 를 3줄까지 쓴다.
  { fieldKey: 'detail', x: 69.1, y: 436.0, size: 9, maxW: 279.6, maxLines: 3, maxH: 36.0 },
  { fieldKey: 'hospital', x: 413.2, y: 448.1, size: 10, maxW: 89.3 },
  { fieldKey: 'diagnosis', x: 413.2, y: 474.75, size: 10, maxW: 166.3 },
  { fieldKey: 'bank', x: 114.1, y: 657.2, size: 10, maxW: 75.6 },
  { fieldKey: 'account', x: 247.3, y: 657.2, size: 10, maxW: 210.6 },
  { fieldKey: 'accountHolder', x: 509.1, y: 657.2, size: 10, maxW: 69.9 },
  { fieldKey: 'claimYYYY', x: 22.0, y: 758.1, size: 10, maxW: 44.6 },
  { fieldKey: 'claimMM', x: 84.0, y: 758.1, size: 10, maxW: 22.6 },
  { fieldKey: 'claimDD', x: 122.0, y: 758.1, size: 10, maxW: 19.5 },
  // 성명 뒤 빈칸(238~304pt)에 서명을 놓으므로 이름 폭을 좁힌다(190~234).
  { fieldKey: 'insuredName', x: 190.0, y: 758.1, size: 10, maxW: 44.0 }
  ]),
  // 2·3·4쪽 '동의함 □' 체크 (박스 14.7pt 정중앙)
  checkSlot(595.28, 841.89, 1, 532.26, 328.37, 11.0),
  checkSlot(595.28, 841.89, 1, 531.76, 405.01, 11.0),
  checkSlot(595.28, 841.89, 1, 531.54, 491.58, 11.0),
  checkSlot(595.28, 841.89, 2, 530.62, 305.88, 11.0),
  checkSlot(595.28, 841.89, 2, 530.62, 218.18, 11.0),
  checkSlot(595.28, 841.89, 2, 530.62, 139.61, 11.0),
  checkSlot(595.28, 841.89, 2, 530.61, 717.16, 11.0),
  checkSlot(595.28, 841.89, 2, 530.61, 641.45, 11.0),
  checkSlot(595.28, 841.89, 3, 527.39, 391.6, 11.0),
  checkSlot(595.28, 841.89, 3, 528.39, 280.04, 11.0),
  checkSlot(595.28, 841.89, 3, 528.39, 252.92, 11.0),
  // 서명 5곳 — 1쪽 청구자·법정대리인, 4쪽 동의자·법정대리인1·법정대리인2
  signatureSlot(595.28, 841.89, 0, 238, 752, 66, 23),
  signatureSlot(595.28, 841.89, 0, 440, 752, 90, 23),
  // 4쪽 동의자 서명 칸 — 인쇄된 '(서명/인)' 글자를 흰색으로 덮고 서명한다.
  signatureSlot(595.28, 841.89, 3, 127, 499.5, 101.5, 75, true),
  signatureSlot(595.28, 841.89, 3, 232.5, 530.5, 172, 17),
  signatureSlot(595.28, 841.89, 3, 407, 546, 166, 30)
]

/**
 * 메리츠화재 「보험금 청구서」 (5쪽, 595×842pt) — 증권번호 칸이 있다.
 * - 주민번호: 인쇄된 '-' 자리에 글자의 '-'가 오게 x 를 맞춘다.
 * - 2·3·4쪽 '동의함 □' 11곳에 V체크(박스 11.7pt).
 * - 1쪽 하단 서명 칸 1곳 + 4쪽 서명(인) 3곳·'동의 서명' 칸 1곳.
 */
const MERITZ_FIRE: DefaultSlot[] = [
  ...fromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 99.0, y: 127.5, size: 10, maxW: 79.0 },
  { fieldKey: 'insuredRrn', x: 343.39, y: 128.58, size: 10, maxW: 224.9 },
  { fieldKey: 'policyNo', x: 99.0, y: 154.5, size: 10, maxW: 79.0 },
  { fieldKey: 'insuredPhone', x: 236.0, y: 208.5, size: 10, maxW: 282.0 },
  { fieldKey: 'accidentYY', x: 147.0, y: 408.0, size: 10, maxW: 20.0 },
  { fieldKey: 'accidentMM', x: 208.0, y: 408.0, size: 10, maxW: 22.0 },
  { fieldKey: 'accidentDD', x: 271.0, y: 408.0, size: 10, maxW: 22.0 },
  // 사고경위 칸(60~312 × 431~461) — 인쇄된 "※육하원칙 작성"·예시 힌트가 칸을 채우고 있어서
  // 그 자리를 흰색으로 덮고 그 위에 경위를 3줄까지 쓴다(겹침 방지).
  {
    fieldKey: 'detail',
    x: 64.0,
    y: 432.3,
    size: 8,
    maxW: 244.0,
    maxLines: 3,
    maxH: 27.9,
    mask: { x: 60.7, y: 431.7, w: 250.6, h: 28.8 }
  },
  { fieldKey: 'diagnosis', x: 64.0, y: 466.5, size: 9, maxW: 244.0 },
  // 인쇄 라벨 "병원"이 값 뒤에 붙어 있으므로 값 끝의 "병원"은 떼어 중복을 막는다(예: 테스트 병원 → 테스트).
  { fieldKey: 'hospital', x: 361.0, y: 466.5, size: 9, maxW: 74.0, trimSuffix: '병원' },
  { fieldKey: 'bank', x: 70.0, y: 615.5, size: 10, maxW: 74.0 },
  { fieldKey: 'accountHolder', x: 193.0, y: 615.5, size: 10, maxW: 74.0 },
  { fieldKey: 'account', x: 85.0, y: 643.0, size: 10, maxW: 380.0 },
  { fieldKey: 'claimYYYY', x: 135.0, y: 759.0, size: 9, maxW: 32.0 },
  { fieldKey: 'claimMM', x: 181.0, y: 759.0, size: 9, maxW: 19.0 },
  { fieldKey: 'claimDD', x: 212.0, y: 759.0, size: 9, maxW: 17.0 },
  { fieldKey: 'insuredName', x: 277.0, y: 754.5, size: 9, maxW: 60.0 }
  ]),
  // 2·3·4쪽 '동의함 □' 체크 (박스 11.7pt 정중앙)
  checkSlot(595.0, 842.0, 1, 483.23, 284.52, 9.1),
  checkSlot(595.0, 842.0, 1, 483.23, 355.52, 9.1),
  checkSlot(595.0, 842.0, 1, 483.23, 446.52, 9.1),
  checkSlot(595.0, 842.0, 2, 491.83, 76.52, 9.1),
  checkSlot(595.0, 842.0, 2, 491.83, 142.52, 9.1),
  checkSlot(595.0, 842.0, 2, 491.83, 223.52, 9.1),
  checkSlot(595.0, 842.0, 2, 491.83, 617.52, 9.1),
  checkSlot(595.0, 842.0, 2, 491.83, 715.52, 9.1),
  checkSlot(595.0, 842.0, 3, 491.83, 231.52, 9.1),
  checkSlot(595.0, 842.0, 3, 491.83, 283.52, 9.1),
  checkSlot(595.0, 842.0, 3, 491.83, 365.52, 9.1),
  // 서명 5곳 — 1쪽 하단 서명 칸, 4쪽 작성자·법정대리인1·법정대리인2 서명(인) 칸, '동의 서명' 칸
  // 서명(인) 자리표시 글자는 흰색으로 덮고 서명한다. '동의 서명' 칸은 글자 위(471.5~493.5)로 옮긴다.
  signatureSlot(595.0, 842.0, 0, 476.5, 752.5, 77, 22, true),
  signatureSlot(595.0, 842.0, 3, 477, 414.5, 91, 27, true),
  signatureSlot(595.0, 842.0, 3, 477, 469.5, 91, 31, true),
  signatureSlot(595.0, 842.0, 3, 477, 503.5, 91, 31, true),
  signatureSlot(595.0, 842.0, 3, 160, 471.5, 130, 22)
]

/**
 * 한화손해보험 「보험금 청구서」 (7쪽, 595.28×841.89pt)
 * 캐롯손해보험도 같은 한화 양식을 쓰므로 함께 매칭한다.
 * - 주민번호: 13칸 상자에 인쇄된 '-' 자리에 글자의 '-'가 오게 x 를 맞춘다.
 * - 2·3쪽 '동의함 □' 10곳에 V체크(박스 8.7pt).
 * - 1쪽 하단 (서명) 2곳 + 3쪽 하단 (서명) 2곳. (4쪽은 작성예시라 넣지 않는다)
 * 이 양식 1페이지에는 증권번호·진단명 칸이 없다.
 */
const HANWHA_FIRE: DefaultSlot[] = [
  ...fromPt(595.28, 841.89, [
  { fieldKey: 'insuredName', x: 114.6, y: 102.7, size: 10, maxW: 133.7 },
  // 주민번호 — 인쇄된 13칸(117.8~365.1pt, 6칸 뒤 '-' 자리)에 1칸=1글자로 가운데 정렬한다.
  {
    fieldKey: 'insuredRrn',
    size: 9,
    boxGrid: { cells: 13, x: 117.8, w: 15.0, pitch: 18.66, hyphenAfter: 6, hyphenGap: 8.54, y: 122.5, h: 14.1 }
  },
  // 휴대폰 — 인쇄된 11칸(117.8~336.4pt, 3-4-4: 3칸 뒤·7칸 뒤 '-' 자리)에 1칸=1글자로 가운데 정렬한다.
  {
    fieldKey: 'insuredPhone',
    size: 8,
    boxGrid: { cells: 11, x: 117.8, w: 15.0, pitch: 18.67, hyphenAfter: [3, 7], hyphenGap: [8.46, 8.55], y: 143.9, h: 15.0 }
  },
  { fieldKey: 'accidentYY', x: 164.0, y: 281.2, size: 9, maxW: 24.7 },
  { fieldKey: 'accidentMM', x: 210.0, y: 281.2, size: 9, maxW: 27.7 },
  { fieldKey: 'accidentDD', x: 261.0, y: 281.2, size: 9, maxW: 27.8 },
  // 사고경위 칸(357.6~377.5, 높이 19.9pt) — 3줄까지 + 칸 높이 안으로 글씨 축소
  { fieldKey: 'detail', x: 114.6, y: 358.2, size: 9, maxW: 197.2, maxLines: 3, maxH: 18.6 },
  // 인쇄 라벨 "병원"이 값 뒤에 붙어 있으므로 값 끝의 "병원"은 떼어 중복을 막는다.
  { fieldKey: 'hospital', x: 399.0, y: 363.0, size: 9, maxW: 59.0, trimSuffix: '병원' },
  { fieldKey: 'bank', x: 112.0, y: 481.25, size: 10, maxW: 102.3 },
  { fieldKey: 'account', x: 304.6, y: 481.8, size: 8, maxW: 249.9 },
  { fieldKey: 'accountHolder', x: 112.0, y: 500.2, size: 10, maxW: 102.3 },
  { fieldKey: 'claimYYYY', x: 115.0, y: 690.3, size: 10, maxW: 51.0 },
  { fieldKey: 'claimMM', x: 183.0, y: 690.3, size: 10, maxW: 27.0 },
  { fieldKey: 'claimDD', x: 225.0, y: 690.3, size: 10, maxW: 27.0 },
  // 칸(401~559pt)에 이름 뒤 서명이 들어가므로 이름 폭을 좁힌다.
  { fieldKey: 'insuredName', x: 401.0, y: 690.3, size: 10, maxW: 38.7 }
  ]),
  // 2·3쪽 '동의함 □' 체크 (박스 8.7pt 정중앙)
  checkSlot(595.28, 841.89, 1, 525.75, 316.52, 6.8),
  checkSlot(595.28, 841.89, 1, 525.75, 363.51, 6.8),
  checkSlot(595.28, 841.89, 1, 525.75, 424.17, 6.8),
  checkSlot(595.28, 841.89, 2, 526.11, 113.07, 6.8),
  checkSlot(595.28, 841.89, 2, 527.52, 160.07, 6.8),
  checkSlot(595.28, 841.89, 2, 526.11, 226.67, 6.8),
  checkSlot(595.28, 841.89, 2, 526.11, 312.48, 6.8),
  checkSlot(595.28, 841.89, 2, 526.04, 537.78, 6.8),
  checkSlot(595.28, 841.89, 2, 526.04, 571.86, 6.8),
  checkSlot(595.28, 841.89, 2, 526.04, 622.26, 6.8),
  // 서명 4곳 — 1쪽 하단 보험금청구권자·법정대리인, 3쪽 하단 보험금청구권자·법정대리인
  signatureSlot(595.28, 841.89, 0, 398.5, 686.3, 161, 20.5),
  signatureSlot(595.28, 841.89, 0, 398.5, 709.0, 161, 20.5),
  signatureSlot(595.28, 841.89, 2, 434, 682.7, 94, 16),
  signatureSlot(595.28, 841.89, 2, 434, 705.7, 94, 16)
]

/**
 * 흥국화재 「보험금 청구서」 (6쪽, 595×842pt — 2~4쪽만 높이 841pt) — 사고일시는 한 칸에 날짜 전체를 넣는다.
 * - 2·3·4·5쪽 '동의함 □' 13곳에 V체크(박스 9.4pt, 5쪽 8.7pt).
 * - 1쪽·4쪽·5쪽 (서명) 5곳 본인·법정대리인 서명.
 */
const HEUNGKUK_FIRE: DefaultSlot[] = [
  ...fromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 169.8, y: 119.5, size: 10, maxW: 102.3 },
  { fieldKey: 'insuredRrn', x: 399.8, y: 119.5, size: 10, maxW: 167.0 },
  { fieldKey: 'insuredPhone', x: 169.8, y: 141.5, size: 10, maxW: 102.3 },
  { fieldKey: 'accountHolder', x: 169.8, y: 186.5, size: 10, maxW: 102.3 }, // 보상관련 안내처 성명
  { fieldKey: 'insuredPhone', x: 169.8, y: 207.5, size: 10, maxW: 102.3 }, // 보상관련 안내처 연락처
  { fieldKey: 'accidentDate', x: 104.2, y: 281.5, size: 9.5, maxW: 181.0 },
  // 사고경위 칸(297.5~310.5, 높이 13pt) — 우측 인쇄 "필수기재"(546.3pt~) 앞에서 끝나게 폭을 줄이고 2줄까지 허용
  { fieldKey: 'detail', x: 104.2, y: 298.1, size: 9, maxW: 438.8, maxLines: 2, maxH: 12.0 },
  { fieldKey: 'diagnosis', x: 104.2, y: 327.5, size: 10, maxW: 181.0 },
  { fieldKey: 'hospital', x: 359.2, y: 327.5, size: 10, maxW: 206.5 },
  { fieldKey: 'bank', x: 174.2, y: 423.5, size: 10, maxW: 79.0 },
  { fieldKey: 'account', x: 309.2, y: 423.5, size: 10, maxW: 114.0 },
  { fieldKey: 'accountHolder', x: 479.2, y: 423.5, size: 10, maxW: 86.5 },
  { fieldKey: 'claimYYYY', x: 155.0, y: 733.5, size: 10, maxW: 46.0 },
  { fieldKey: 'claimMM', x: 220.0, y: 733.5, size: 10, maxW: 29.0 },
  { fieldKey: 'claimDD', x: 275.0, y: 733.5, size: 10, maxW: 31.0 },
  // '보험금 청구인' 뒤 빈칸(420~540pt)에 이름과 서명을 나란히 놓는다.
  { fieldKey: 'insuredName', x: 420.0, y: 733.5, size: 10, maxW: 44.0 }
  ]),
  // 2·3·4쪽(높이 841pt) '동의함 □' 체크
  checkSlot(595.0, 841.0, 1, 520.39, 492.86, 7.1),
  checkSlot(595.0, 841.0, 1, 519.61, 606.74, 7.1),
  checkSlot(595.0, 841.0, 1, 520.27, 739.94, 7.1),
  checkSlot(595.0, 841.0, 2, 515.29, 496.46, 7.1),
  checkSlot(595.0, 841.0, 2, 516.25, 602.66, 7.1),
  checkSlot(595.0, 841.0, 2, 518.17, 713.3, 7.1),
  checkSlot(595.0, 841.0, 3, 504.73, 363.38, 7.1),
  checkSlot(595.0, 841.0, 3, 504.07, 434.54, 7.1),
  checkSlot(595.0, 841.0, 3, 507.07, 622.7, 7.1),
  checkSlot(595.0, 841.0, 3, 506.95, 654.5, 7.1),
  checkSlot(595.0, 841.0, 3, 507.07, 721.7, 7.1),
  // 5쪽(높이 842pt) '동의함 □' 체크
  checkSlot(595.0, 842.0, 4, 502.79, 418.27, 6.6),
  checkSlot(595.0, 842.0, 4, 503.79, 510.27, 6.6),
  // 서명 5곳 — 1쪽 보험금 청구인, 4쪽 본인·법정대리인, 5쪽 본인·법정대리인
  signatureSlot(595.0, 842.0, 0, 466, 729.6, 74, 20),
  signatureSlot(595.0, 841.0, 3, 438, 742.0, 82, 14),
  signatureSlot(595.0, 841.0, 3, 438, 757.4, 82, 14),
  signatureSlot(595.0, 842.0, 4, 405, 580.8, 92, 15),
  signatureSlot(595.0, 842.0, 4, 405, 606.8, 92, 15)
]

/**
 * 롯데손해보험 「보험금 청구서」 1페이지 (595×842pt)
 * 이 양식 1페이지에는 증권번호·병원명·진단명 칸이 없다(진단은 청구사유 체크항목만).
 */
const LOTTE_FIRE: DefaultSlot[] = fromPt(595.0, 842.0, [
  { fieldKey: 'insuredName', x: 131.6, y: 324.25, size: 8.5, maxW: 79.0 },
  { fieldKey: 'insuredBirth6', x: 256.3, y: 324.25, size: 8.5, maxW: 80.2 },
  { fieldKey: 'insuredPhone', x: 382.1, y: 324.25, size: 8.5, maxW: 66.2 },
  { fieldKey: 'accountHolder', x: 131.6, y: 338.45, size: 8.5, maxW: 81.0 }, // 수익자(청구자) 성명
  { fieldKey: 'accidentYY', x: 141.0, y: 197.2, size: 8.5, maxW: 14.0 },
  { fieldKey: 'accidentMM', x: 170.0, y: 197.2, size: 8.5, maxW: 14.0 },
  { fieldKey: 'accidentDD', x: 199.0, y: 197.2, size: 8.5, maxW: 14.0 },
  { fieldKey: 'detail', x: 131.6, y: 212.1, size: 8.5, maxW: 204.9 },
  { fieldKey: 'bank', x: 162.7, y: 426.35, size: 8.5, maxW: 124.1 },
  { fieldKey: 'account', x: 328.0, y: 426.35, size: 8.5, maxW: 126.1 },
  { fieldKey: 'accountHolder', x: 494.1, y: 426.35, size: 8.5, maxW: 80.1 },
  { fieldKey: 'claimYYYY', x: 205.0, y: 655.9, size: 8.5, maxW: 67.0 },
  { fieldKey: 'claimMM', x: 286.0, y: 655.9, size: 8.5, maxW: 25.0 },
  { fieldKey: 'claimDD', x: 324.0, y: 655.9, size: 8.5, maxW: 25.0 }
])

/**
 * 하나손해보험 「보험금청구서(상해/질병용)」 (6쪽, 595.32×841.92pt) — 사고(발병)일은 한 칸에 날짜 전체를 넣는다.
 * - 2·3·4·5쪽 '동의함 □' 11곳에 V체크(박스 9.05pt).
 * - 1쪽 (인) 5곳(위임하는자·위임받는자·실명 확인·확인자·청구권자 서명) +
 *   5쪽 서명 4곳(피보험자·법정대리인·보험수익자·법정대리인 1인 서명) 서명.
 */
const HANA_FIRE: DefaultSlot[] = [
  ...fromPt(595.32, 841.92, [
  { fieldKey: 'insuredName', x: 146.1, y: 181.8, size: 9, maxW: 135.8 },
  { fieldKey: 'insuredRrn', x: 358.7, y: 181.8, size: 9, maxW: 205.8 },
  { fieldKey: 'insuredPhone', x: 358.7, y: 233.8, size: 9, maxW: 210.3 },
  { fieldKey: 'accidentDate', x: 103.5, y: 364.1, size: 9, maxW: 164.3 },
  // 사고경위 칸(377.0~394.4, 높이 17.4pt) — 2줄까지 + 칸 높이 안으로 글씨 축소
  { fieldKey: 'detail', x: 103.5, y: 377.5, size: 9, maxW: 462.5, maxLines: 2, maxH: 16.6 },
  { fieldKey: 'hospital', x: 103.5, y: 398.65, size: 9, maxW: 164.3 },
  { fieldKey: 'diagnosis', x: 344.5, y: 398.65, size: 9, maxW: 221.5 },
  { fieldKey: 'account', x: 149.0, y: 504.2, size: 9, maxW: 163.0 },
  { fieldKey: 'bank', x: 347.0, y: 504.2, size: 9, maxW: 107.0 },
  { fieldKey: 'accountHolder', x: 491.0, y: 504.2, size: 9, maxW: 75.0 },
  // 작성일 "20__ 년" — 앞의 '20'은 인쇄되어 있어 뒤 두 자리만 넣는다.
  { fieldKey: 'claimYY', x: 88.0, y: 737.5, size: 10, maxW: 38.0 },
  { fieldKey: 'claimMM', x: 143.0, y: 737.5, size: 10, maxW: 39.0 },
  { fieldKey: 'claimDD', x: 198.0, y: 737.5, size: 10, maxW: 35.0 },
  // 청구권자 서명 칸(511~567pt) 앞까지 이름 폭을 줄인다(418~508).
  { fieldKey: 'insuredName', x: 418.0, y: 737.5, size: 10, maxW: 90.0 }
  ]),
  // 2·3·4·5쪽 '동의함 □' 체크 (박스 9.05pt 정중앙) — 하나 양식은 라벨 오른쪽 네모가 '동의함' 칸이다.
  // (라벨 왼쪽 468.85pt 박스는 '동의하지 않음' 칸)
  checkSlot(595.32, 841.92, 1, 541.43, 389.78, 7.1),
  checkSlot(595.32, 841.92, 1, 541.43, 452.13, 7.1),
  checkSlot(595.32, 841.92, 1, 541.43, 544.83, 7.1),
  checkSlot(595.32, 841.92, 2, 541.43, 546.53, 7.1),
  checkSlot(595.32, 841.92, 2, 541.43, 611.88, 7.1),
  checkSlot(595.32, 841.92, 2, 541.43, 703.5, 7.1),
  checkSlot(595.32, 841.92, 3, 544.25, 480.13, 7.1),
  checkSlot(595.32, 841.92, 3, 544.25, 544.0, 7.1),
  checkSlot(595.32, 841.92, 4, 541.43, 282.05, 7.1),
  checkSlot(595.32, 841.92, 4, 541.43, 333.08, 7.1),
  checkSlot(595.32, 841.92, 4, 541.43, 401.68, 7.1),
  // 서명 5곳 — 1쪽 위임하는자·위임받는자·실명 확인·확인자 칸과 청구권자 서명 칸
  signatureSlot(595.32, 841.92, 0, 100.5, 566, 118.5, 15),
  signatureSlot(595.32, 841.92, 0, 100.5, 583.5, 118.5, 15),
  signatureSlot(595.32, 841.92, 0, 100.5, 600.5, 118.5, 15),
  signatureSlot(595.32, 841.92, 0, 290.5, 600.5, 276, 15),
  // 청구권자 서명 칸 — 인쇄된 '서명' 글자를 흰색으로 덮고 서명한다.
  signatureSlot(595.32, 841.92, 0, 511.5, 725.5, 55.5, 25, true),
  // 서명 4곳 — 5쪽 피보험자·법정대리인·보험수익자·법정대리인 1인 서명 칸
  signatureSlot(595.32, 841.92, 4, 231, 447.5, 123, 19),
  signatureSlot(595.32, 841.92, 4, 506, 447.5, 46.5, 19),
  signatureSlot(595.32, 841.92, 4, 506, 468.5, 46.5, 18.5),
  signatureSlot(595.32, 841.92, 4, 417, 488, 135, 26)
]

/**
 * NH농협손해보험 「보험금 청구서」 (8쪽, 595.44×841.68pt)
 * - 주민번호: 13칸 상자에 인쇄된 '-' 자리에 글자의 '-'가 오게 x 를 맞춘다.
 * - 2·3·4·5쪽 '동의함 □' 11곳에 V체크(박스 28.3×25.5pt).
 * - 1쪽 하단 서명 칸 1곳 + 5쪽 자필서명 2곳(보험금청구권자·법정대리인).
 */
const NH_FIRE: DefaultSlot[] = [
  ...fromPt(595.44, 841.68, [
  { fieldKey: 'insuredName', x: 152.0, y: 169.55, size: 10, maxW: 117.7 },
  // 주민번호 — 인쇄된 13칸(351.4~560.6pt, 6칸 뒤 '-' 자리)에 1칸=1글자로 가운데 정렬한다.
  {
    fieldKey: 'insuredRrn',
    size: 9,
    boxGrid: { cells: 13, x: 351.4, w: 14.1, pitch: 15.64, hyphenAfter: 6, hyphenGap: 7.86, y: 164.5, h: 21.2 }
  },
  { fieldKey: 'insuredPhone', x: 355.4, y: 273.35, size: 10, maxW: 201.2 },
  { fieldKey: 'accidentYY', x: 170.5, y: 460.5, size: 9, maxW: 11.3 },
  { fieldKey: 'accidentMM', x: 205.0, y: 460.5, size: 9, maxW: 28.0 },
  { fieldKey: 'accidentDD', x: 255.9, y: 460.5, size: 9, maxW: 27.4 },
  // 사고경위 칸(96.2~298.2 × 476.1~505.7, 높이 29.6pt) — 3줄까지 + 칸 높이 안으로 글씨 축소
  { fieldKey: 'detail', x: 100.2, y: 477.0, size: 9, maxW: 196.0, maxLines: 3, maxH: 27.8 },
  { fieldKey: 'diagnosis', x: 100.2, y: 514.2, size: 10, maxW: 194.0 },
  // 인쇄 라벨 "병원"이 값 뒤에 붙어 있으므로 값 끝의 "병원"은 떼어 중복을 막는다.
  { fieldKey: 'hospital', x: 370.0, y: 514.2, size: 10, maxW: 57.0, trimSuffix: '병원' },
  { fieldKey: 'bank', x: 99.9, y: 588.85, size: 9, maxW: 51.5 },
  { fieldKey: 'accountHolder', x: 213.0, y: 588.85, size: 9, maxW: 53.8 },
  { fieldKey: 'account', x: 119.3, y: 608.5, size: 9, maxW: 289.7 },
  { fieldKey: 'claimYYYY', x: 95.0, y: 703.2, size: 10, maxW: 39.0 },
  { fieldKey: 'claimMM', x: 150.0, y: 703.2, size: 10, maxW: 19.0 },
  { fieldKey: 'claimDD', x: 183.0, y: 703.2, size: 10, maxW: 18.0 },
  { fieldKey: 'insuredName', x: 482.0, y: 703.2, size: 10, maxW: 33.0 }
  ]),
  // 2·3·4·5쪽 '동의함 □' 체크 (박스 28.3×25.5pt 정중앙)
  checkSlot(595.44, 841.68, 1, 500.15, 495.8, 17.8),
  checkSlot(595.44, 841.68, 1, 500.15, 601.63, 17.8),
  checkSlot(595.44, 841.68, 1, 500.15, 729.79, 17.8),
  checkSlot(595.44, 841.68, 2, 490.5, 521.5, 17.8),
  checkSlot(595.44, 841.68, 2, 490.5, 619.05, 17.8),
  checkSlot(595.44, 841.68, 2, 490.5, 727.56, 17.8),
  checkSlot(595.44, 841.68, 3, 500.8, 593.36, 17.8),
  checkSlot(595.44, 841.68, 3, 500.8, 731.88, 17.8),
  checkSlot(595.44, 841.68, 4, 499.86, 333.44, 17.8),
  checkSlot(595.44, 841.68, 4, 499.86, 436.32, 17.8),
  checkSlot(595.44, 841.68, 4, 499.86, 629.28, 17.8),
  // 서명 3곳 — 1쪽 하단 서명 칸, 5쪽 보험금청구권자·법정대리인 자필서명 칸
  // 1쪽 하단 서명 칸 — 인쇄된 '서명' 글자를 흰색으로 덮고 서명한다.
  signatureSlot(595.44, 841.68, 0, 527, 698, 33, 23, true),
  signatureSlot(595.44, 841.68, 4, 158, 699.5, 205, 27),
  signatureSlot(595.44, 841.68, 4, 366, 699.5, 208, 27),
  // 5쪽 '자필서명' 표의 '성명' 행(서명 위) — 보험금청구권자·법정대리인 칸에 이름을 함께 넣는다.
  ...fromPt(595.44, 841.68, [
    { fieldKey: 'insuredName', page: 4, x: 170, y: 674.0, size: 10, maxW: 185 },
    { fieldKey: 'insuredName', page: 4, x: 470, y: 674.0, size: 10, maxW: 100 }
  ])
]

/**
 * 보험사별 기본 위치 목록 — 보험사명은 normalizeInsurerName 기준 키로 비교한다.
 * (예: 'DB'·'동부화재' → 'db손해', 'NH'·'농협손보' → '농협손해', '캐롯손해보험' → '캐롯손해')
 * 손해보험과 생명보험은 정규화 키가 달라 섞이지 않는다(삼성화재 ≠ 삼성생명).
 */
const DEFAULT_ENTRIES: { names: string[]; slots: DefaultSlot[] }[] = [
  ...LIFE_DEFAULT_ENTRIES, // 생명보험 15곳 (claimFormDefaultsLife.ts)
  { names: ['삼성화재', '삼성화재해상보험'], slots: SAMSUNG_FIRE },
  { names: ['현대해상', '현대해상화재보험'], slots: HYUNDAI_MARINE },
  { names: ['DB손해보험', 'DB손보', 'DB', '동부화재'], slots: DB_INSURANCE },
  { names: ['KB손해보험', 'KB손보', 'KB'], slots: KB_INSURANCE },
  { names: ['메리츠화재', '메리츠'], slots: MERITZ_FIRE },
  { names: ['한화손해보험', '한화손보', '캐롯손해보험', '캐롯'], slots: HANWHA_FIRE },
  { names: ['흥국화재', '흥국'], slots: HEUNGKUK_FIRE },
  { names: ['롯데손해보험', '롯데손해', '롯데'], slots: LOTTE_FIRE },
  { names: ['하나손해보험', '하나손해'], slots: HANA_FIRE },
  { names: ['NH농협손해보험', '농협손해보험', '농협손보', 'NH농협', 'NH', '농협'], slots: NH_FIRE }
]

const NORMALIZED_DEFAULTS = DEFAULT_ENTRIES.map((entry) => ({
  keys: new Set(entry.names.map((n) => normalizeInsurerName(n)).filter(Boolean)),
  slots: entry.slots
}))

/** 보험사 이름에 맞는 기본 위치(없으면 빈 배열). */
export function defaultClaimTemplate(insurer: string): DefaultSlot[] {
  const norm = normalizeInsurerName(insurer ?? '')
  if (!norm) return []
  return NORMALIZED_DEFAULTS.find((d) => d.keys.has(norm))?.slots ?? []
}

/**
 * 저장된 위치 + 기본 위치 합치기. 저장된 위치가 우선이고,
 * 저장본에 없는 항목(그때 값이 비어 있어 배치되지 않은 칸)만 기본 위치로 보충한다.
 */
function slotIdentity(s: { fieldKey: string; page?: number; xf: number; yf: number; kind?: string }): string {
  const page = s.page ?? 0
  // 동의 체크·서명처럼 한 페이지에 여러 개(같은 fieldKey) 있는 항목은 위치까지로 구분한다.
  if (s.kind === 'check' || s.kind === 'signature') {
    return `${s.fieldKey}|${page}|${Math.round(s.xf * 10000)}|${Math.round(s.yf * 10000)}`
  }
  return `${s.fieldKey}|${page}`
}

export function mergeClaimTemplate<T extends DefaultSlot>(saved: T[], defaults: DefaultSlot[]): DefaultSlot[] {
  // 손해보험 9곳(DB + 이번에 올린 8곳)의 이전 버전 저장 템플릿(주민번호 앞 6자리 insuredBirth6)은
  // 새 기본 배치(주민번호 전체 insuredRrn + 동의함 체크 + 서명란)로 갈아탄다.
  // — 생명보험 기본값에는 insuredRrn 이 없으므로 생명보험 저장본은 그대로 둔다.
  const rrnMigrated =
    defaults.some((d) => d.fieldKey === 'insuredRrn') &&
    saved.some((s) => s.fieldKey === 'insuredBirth6' && (!s.kind || s.kind === 'text'))
  const base = rrnMigrated ? [] : saved
  // 저장된 위치가 같은 항목이면 위치는 저장본을 쓰되, 기본 배치에만 있는 새 그리기 옵션
  // (여러 줄·최대 높이·박스형 글자 칸·안내문 가리기·접미사 제거)은 저장본에 없으면 붙여 준다.
  const defaultsByIdentity = new Map(defaults.map((d) => [slotIdentity(d), d]))
  const mergedSaved = base.map((s) => {
    const d = defaultsByIdentity.get(slotIdentity(s))
    if (!d) return s
    return {
      ...s,
      ...(s.maxLines === undefined && d.maxLines !== undefined ? { maxLines: d.maxLines } : {}),
      ...(s.maxHeightF === undefined && d.maxHeightF !== undefined ? { maxHeightF: d.maxHeightF } : {}),
      ...(s.boxGrid === undefined && d.boxGrid !== undefined ? { boxGrid: d.boxGrid } : {}),
      ...(s.mask === undefined && d.mask !== undefined ? { mask: d.mask } : {}),
      ...(s.trimSuffix === undefined && d.trimSuffix !== undefined ? { trimSuffix: d.trimSuffix } : {})
    }
  })
  const have = new Set(mergedSaved.map((s) => slotIdentity(s)))
  return [...mergedSaved, ...defaults.filter((d) => !have.has(slotIdentity(d)))]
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
 *     청구일 2026.12.23 → claimYYYY '2026' · claimYY '26' · claimMM '12' · claimDD '23'
 */
export function expandClaimValues(values: Record<string, string>): Record<string, string> {
  // 한글 IME 자소 분리(NFD)로 들어온 값도 항상 완성형(NFC)으로 맞춘다.
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(values)) if (typeof v === 'string') out[k] = v.normalize('NFC')
  const acc = splitDate(values.accidentDate ?? '')
  if (acc) {
    out.accidentYY = acc.y.slice(2)
    out.accidentMM = acc.m
    out.accidentDD = acc.d
  }
  const claim = splitDate(values.claimDate ?? '')
  if (claim) {
    out.claimYYYY = claim.y
    out.claimYY = claim.y.slice(2)
    out.claimMM = claim.m
    out.claimDD = claim.d
  }
  // 주민등록번호: 앞 6자리(YYMMDD)만 있으면 insuredBirth6/insuredRrn 모두 6자리,
  // 뒷자리 7자리(insuredRrnBack 또는 13자리 insuredRrn)가 있으면 insuredRrn 은 `YYMMDD-XXXXXXX` 전체다.
  const rrnDigits = String(values.insuredRrn ?? '').replace(/\D/g, '')
  const birth6 = birthToYYMMDD(values.insuredBirth ?? '') ?? birthToYYMMDD(values.insuredRrn ?? '')
  if (birth6) {
    out.insuredBirth6 = birth6
    const backRaw = String(values.insuredRrnBack ?? '').replace(/\D/g, '')
    const back = backRaw.length === 7 ? backRaw : rrnDigits.length === 13 ? rrnDigits.slice(6) : ''
    out.insuredRrn = back ? `${birth6}-${back}` : birth6
  }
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
