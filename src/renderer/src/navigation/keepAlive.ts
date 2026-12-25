import type { ViewName } from './types'

/**
 * 작업 화면 유지(keep-alive) 대상.
 * 파일을 올리거나 내용을 입력하다가 다른 메뉴를 잠깐 보고 돌아와도 그대로 남아 있어야 하는 화면들.
 * 이 화면들은 다른 메뉴로 가도 닫지 않고 뒤에 숨겨 두며, 절전·창 전환 복귀 시 자동 새로고침도 하지 않는다.
 * (카메라·마이크를 쓰는 화면, 항상 최신 숫자가 중요한 현황판은 넣지 않는다.)
 */
export const KEEP_ALIVE_ROUTES: ViewName[] = [
  'insurance-analysis',
  'coverage-before-after',
  'hospital-coverage',
  'combo-design',
  'coverage-analysis',
  'disease-exceptions',
  'pre-underwriting',
  'claim-assistant',
  'claim-finder',
  'claim-form',
  'fc-tools',
  'health-record',
  'request-hub',
  'underwriting',
  'plan-request',
  'policy-cover',
  'training-studio',
  'content-studio',
  'a4-print',
  'customer'
]

/** 동시에 뒤에 살려두는 화면 수 상한 — 넘으면 가장 오래 안 본 화면부터 닫는다. */
export const KEEP_ALIVE_MAX = 4

export function isKeepAliveRoute(name: ViewName): boolean {
  return KEEP_ALIVE_ROUTES.includes(name)
}

/** 방문 목록 갱신: 방금 연 화면을 맨 앞으로, 상한을 넘으면 뒤에서부터 버린다. (순수 함수) */
export function touchKept<T extends { key: string }>(kept: T[], entry: T, max = KEEP_ALIVE_MAX): T[] {
  return [entry, ...kept.filter((k) => k.key !== entry.key)].slice(0, max)
}
