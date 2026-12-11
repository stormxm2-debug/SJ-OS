/**
 * 고객 목록 기본 범위.
 * 대표·관리자가 '직원 모드'로 볼 때는 FC와 같은 화면이어야 하므로, 따로 범위를 지정하지 않은
 * 고객 목록(검색 칸·선택 목록 등)은 '내 고객'만 불러온다. (FC는 원래 서버 권한으로 내 고객만 보인다.)
 * 셸(AppShell/MobileShell)이 렌더할 때마다 현재 역할·모드로 값을 맞춘다.
 */
let ownOnly = false

export function setCustomerOwnOnlyDefault(value: boolean): void {
  ownOnly = value
}

export function customerOwnOnlyDefault(): boolean {
  return ownOnly
}

/** 고객 목록을 '내 고객'만으로 좁힐지 — 호출부가 명시하면 그 값, 아니면 현재 기본 범위. (순수 함수) */
export function resolveMineOnly(explicit: boolean | undefined, defaultOwnOnly: boolean): boolean {
  return explicit ?? defaultOwnOnly
}
