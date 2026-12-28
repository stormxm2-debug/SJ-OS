/**
 * 「올린 자료」 목록 1줄 행의 표시 값(순수 함수 · 화면 전용).
 *
 * 한 행에 배지 하나만 둔다 — 결과 있음 · 대기 · 분석 전.
 * 자세한 건수·파일 수는 배지 툴팁(tip)으로만 남긴다.
 */

export type UploadRowTone = 'ok' | 'wait' | 'idle'

export interface UploadRowBadge {
  label: '결과 있음' | '대기' | '분석 전'
  tone: UploadRowTone
  /** 배지에 마우스를 올렸을 때 보이는 짧은 설명(건수·파일 수 등) */
  tip: string
}

export interface UploadRowInput {
  pendingUpload?: boolean
  pendingAuth?: boolean
  hyphen?: boolean
  analyzed?: boolean
  files?: unknown[]
  resultCount?: number
  dxCount?: number
}

/** 올린 자료 1줄 행의 짧은 배지 하나 */
export function uploadRowBadge(u: UploadRowInput): UploadRowBadge {
  if (u.pendingUpload) return { label: '대기', tone: 'wait', tip: '고객이 링크에서 PDF를 올리기를 기다리는 중' }
  if (u.pendingAuth) return { label: '대기', tone: 'wait', tip: '고객이 간편인증을 마치기를 기다리는 중' }
  if (u.hyphen) {
    const dx = u.dxCount ? ` · 상병 ${u.dxCount}건` : ''
    return { label: '결과 있음', tone: 'ok', tip: `진료 ${u.resultCount ?? 0}건${dx}` }
  }
  if (u.analyzed) return { label: '결과 있음', tone: 'ok', tip: `파일 ${u.files?.length ?? 0}개` }
  return { label: '분석 전', tone: 'idle', tip: `파일 ${u.files?.length ?? 0}개` }
}

/** 결과가 있으면 「열기」, 아직이면 「분석」 — 대기 행에는 버튼이 없다 */
export function uploadRowActionLabel(u: UploadRowInput): '열기' | '분석' {
  return u.hyphen || u.analyzed ? '열기' : '분석'
}
