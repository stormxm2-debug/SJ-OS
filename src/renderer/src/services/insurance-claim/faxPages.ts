/**
 * 팩스 장수·요금 계산 — 솔라피 팩스는 1장당 100원(VAT 별도) → FC 청구 단가 110원(VAT 포함).
 * PDF는 페이지 수, 사진(JPG·PNG 등)은 1장으로 센다.
 * 엣지 함수(send-claim-fax)에도 같은 규칙이 복제돼 있다 — 바꾸면 둘 다 바꿀 것.
 */

/** 장당 FC 청구 단가(원, VAT 포함). */
export const FAX_PRICE_PER_PAGE = 110

export function faxCost(pages: number): number {
  return Math.max(0, Math.round(pages)) * FAX_PRICE_PER_PAGE
}

export function formatWon(n: number): string {
  return `${n.toLocaleString('ko-KR')}원`
}

/**
 * PDF 바이트에서 페이지 수를 센다(라이브러리 없이).
 * 페이지 트리의 /Count 최댓값(= 전체 페이지) 우선, 없으면 /Type /Page 개수, 그래도 없으면 1.
 */
export function countPdfPages(bytes: Uint8Array): number {
  let text = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    text += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  // 객체(obj … endobj) 단위로 보고, /Type /Pages 노드의 /Count 중 최댓값 = 전체 페이지 수
  let maxCount = 0
  for (const m of text.matchAll(/\d+\s+\d+\s+obj\b([^]*?)\bendobj\b/g)) {
    const body = m[1]
    if (!/\/Type\s*\/Pages\b/.test(body)) continue
    const c = body.match(/\/Count\s+(\d+)/)
    const n = c ? Number(c[1]) : 0
    if (Number.isFinite(n) && n > maxCount) maxCount = n
  }
  if (maxCount > 0) return maxCount
  const pages = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length
  return pages > 0 ? pages : 1
}

/** 파일 하나의 팩스 장수. PDF가 아니면 1장. */
export async function countFilePages(file: Blob & { type: string }): Promise<number> {
  if (file.type !== 'application/pdf') return 1
  try {
    const buf = new Uint8Array(await file.arrayBuffer())
    return countPdfPages(buf)
  } catch {
    return 1
  }
}
