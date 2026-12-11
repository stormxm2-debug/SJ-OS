import { useEffect, useRef } from 'react'

/**
 * 작업 화면 임시 저장(초안).
 * 새로고침하거나 앱이 꺼졌다 다시 켜져도 작업하던 내용이 남도록, 화면 상태를 이 기기(localStorage)에 넣어 둔다.
 * - 계정별로 구분(owner) — 다른 사람이 같은 기기로 로그인하면 보이지 않는다.
 * - 12시간이 지나면 버린다. 로그아웃하면 전부 지운다(clearAllDrafts).
 * - 서버로는 보내지 않는다.
 */
const PREFIX = 'sj-os:draft:v1:'
export const DRAFT_TTL_MS = 12 * 60 * 60 * 1000

interface Envelope<T> {
  owner: string
  at: number
  data: T
}

/** 초안 꺼내기 판정(순수 함수) — 계정이 다르거나 오래됐으면 null. */
export function readEnvelope<T>(raw: string | null, owner: string, now: number, ttl = DRAFT_TTL_MS): T | null {
  if (!raw || !owner) return null
  try {
    const env = JSON.parse(raw) as Envelope<T>
    if (!env || env.owner !== owner || typeof env.at !== 'number') return null
    if (now - env.at > ttl || now < env.at - 60_000) return null
    return env.data ?? null
  } catch {
    return null
  }
}

export function loadDraft<T>(key: string, owner: string): T | null {
  try {
    const data = readEnvelope<T>(localStorage.getItem(PREFIX + key), owner, Date.now())
    if (data === null) localStorage.removeItem(PREFIX + key)
    return data
  } catch {
    return null
  }
}

export function saveDraft<T>(key: string, owner: string, data: T): void {
  if (!owner) return
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ owner, at: Date.now(), data } satisfies Envelope<T>))
  } catch {
    /* 저장 공간 부족 등 — 초안은 없어도 업무는 계속된다 */
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    /* ignore */
  }
}

/** 로그아웃 시 호출 — 이 기기에 남은 초안을 모두 지운다. */
export function clearAllDrafts(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k)
  } catch {
    /* ignore */
  }
}

/**
 * 화면 상태를 초안으로 자동 저장한다.
 * - 처음 열 때 저장된 초안이 있으면 restore 로 넘겨준다(한 번만).
 * - 이후 snapshot 이 바뀔 때마다 조금 뒤(0.6초) 저장한다. snapshot 이 null 이면 초안을 지운다.
 */
export function useDraft<T>(key: string, owner: string, snapshot: T | null, restore: (data: T) => void): void {
  const ready = useRef(false)
  const json = snapshot === null ? null : JSON.stringify(snapshot)

  useEffect(() => {
    if (!owner || ready.current) return
    const data = loadDraft<T>(key, owner)
    if (data !== null) restore(data)
    ready.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner])

  useEffect(() => {
    if (!owner || !ready.current) return
    const t = window.setTimeout(() => {
      if (json === null) clearDraft(key)
      else saveDraft(key, owner, JSON.parse(json) as T)
    }, 600)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [json, owner])
}
