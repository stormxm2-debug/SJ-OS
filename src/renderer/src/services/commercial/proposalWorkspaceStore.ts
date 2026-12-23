import { useSyncExternalStore } from 'react'

/**
 * 보장·심사 허브 공용 "올린 제안서" 저장소 (메모리 전용 · useSyncExternalStore).
 *
 * - 보장분석표(이전→이후) · 제안서 담보 합산 · 최저가 복합설계 3화면이 같은 제안서 PDF
 *   File[] 을 공유한다. 한 화면에서 올린 제안서를 다른 화면에서 다시 고르지 않고
 *   "올린 제안서 N건 불러오기" 버튼으로 바로 재사용한다.
 * - 제안서 PDF에는 고객 이름 등 민감정보가 들어갈 수 있으므로 **메모리에만** 둔다.
 *   localStorage · DB 저장 없음. 새로고침하면 사라진다.
 */

export interface ProposalWorkspaceFile {
  id: string
  file: File
  /** 처음 올린 화면 (표시용, 예: '보장분석표') */
  source?: string
  addedAt: number
}

let items: ProposalWorkspaceFile[] = []
const listeners = new Set<() => void>()
let seq = 0

function emit(): void {
  listeners.forEach((fn) => fn())
}

/** 같은 파일 판별 키 — 이름·크기·수정시각. */
export function proposalFileKey(f: File): string {
  return `${f.name}::${f.size}::${f.lastModified}`
}

const isPdf = (f: File): boolean => !!f && typeof f.name === 'string' && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name))

/** 현재 스냅샷(참조 고정 — useSyncExternalStore 용). 변경 시 새 배열을 만든다. */
export function getProposalFiles(): ProposalWorkspaceFile[] {
  return items
}

/** 변경 구독 — 반환된 함수를 호출하면 구독 해제. */
export function subscribeProposalFiles(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/**
 * 제안서 PDF를 공용 저장소에 추가 — 이미 있는 같은 파일은 중복 추가하지 않는다.
 * PDF만 받는다(제안서 엑셀·사진은 화면 자체에서만 처리).
 */
export function addProposalFiles(files: File[], source?: string): { added: number; skipped: number } {
  const list = Array.from(files ?? []).filter(isPdf)
  if (list.length === 0) return { added: 0, skipped: 0 }
  const seen = new Set(items.map((it) => proposalFileKey(it.file)))
  const next: ProposalWorkspaceFile[] = []
  let skipped = 0
  for (const file of list) {
    const key = proposalFileKey(file)
    if (seen.has(key)) {
      skipped += 1
      continue
    }
    seen.add(key)
    seq += 1
    next.push({ id: `pw-${Date.now()}-${seq}`, file, source, addedAt: Date.now() })
  }
  if (next.length > 0) {
    items = [...items, ...next]
    emit()
  }
  return { added: next.length, skipped }
}

export function removeProposalFile(id: string): void {
  const next = items.filter((it) => it.id !== id)
  if (next.length === items.length) return
  items = next
  emit()
}

/** 전체 비우기 — 한 화면에서 "전체 초기화"를 누르거나 테스트에서 초기 상태로 돌릴 때. */
export function clearProposalFiles(): void {
  if (items.length === 0) return
  items = []
  emit()
}

/** React 훅 — 공용 저장소 구독. */
export function useProposalFiles(): ProposalWorkspaceFile[] {
  return useSyncExternalStore(subscribeProposalFiles, getProposalFiles, getProposalFiles)
}
