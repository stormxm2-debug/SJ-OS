/**
 * 자동청구 팩스 용량 상한 — 클라이언트 사전 검사(ClaimFaxPanel·claimFaxService)와
 * 엣지 함수(send-claim-fax)가 같은 값을 쓰도록 src/shared 에 둔다.
 *
 * send-claim-fax 요청 본문(파일 base64 합계) 상한. 솔라피 팩스 업로드/요청 크기와
 * Supabase 엣지 요청 한도를 고려한 값이며, 예전에는 서버에만 있어서 화면에서는
 * 큰 서류를 알 수 없었다.
 */
export const MAX_TOTAL_B64 = 9_500_000

/** 파일 바이트 수 → base64 문자열 길이(패딩 포함) 추정. */
export function estimateBase64Length(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.ceil(bytes / 3) * 4
}

export interface FaxCapacityItem {
  index?: number
  name: string
  b64: number
}

export interface FaxCapacityCheck {
  totalB64: number
  limit: number
  overLimit: boolean
  /** 큰 파일부터 정렬한 목록(초과 시 어떤 파일을 빼야 하는지 안내용). */
  largest: FaxCapacityItem[]
  /** 한 파일만으로 상한의 절반을 넘는 파일 인덱스. */
  oversizedIndexes: number[]
}

/** 발송 대상 파일들의 base64 합계가 상한을 넘는지 검사. */
export function checkFaxCapacity(items: FaxCapacityItem[], limit = MAX_TOTAL_B64): FaxCapacityCheck {
  const totalB64 = items.reduce((n, i) => n + (Number.isFinite(i.b64) && i.b64 > 0 ? i.b64 : 0), 0)
  const largest = [...items].filter((i) => i.b64 > 0).sort((a, b) => b.b64 - a.b64)
  const oversizedIndexes = largest
    .filter((i) => typeof i.index === 'number' && i.b64 > limit / 2)
    .map((i) => i.index as number)
  return { totalB64, limit, overLimit: totalB64 > limit, largest, oversizedIndexes }
}

/** base64 문자 수 → 화면 표시용 MB(상당). */
export function formatB64Mb(b64: number): string {
  return `${(b64 / 1024 / 1024).toFixed(1)}MB`
}
