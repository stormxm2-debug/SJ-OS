import type { LucideIcon } from 'lucide-react'
import {
  Home,
  CalendarDays,
  UserRound,
  Stethoscope,
  ReceiptText,
  Wrench,
  UsersRound,
  LayoutDashboard
} from 'lucide-react'
import type { View, ViewName } from './types'
import { canAccessRoute, type UserRole } from './roleAccess'
import { REMOVED_MENU_KEYS } from './menuVisibility'

/**
 * 메뉴 묶음(허브) — 45개 넘던 메뉴를 6개 묶음으로 정리 (2026-12-27 대표 승인 'B안 · 보험 일 순서형 6칸').
 *
 * - 기능(화면·라우트)은 하나도 지우지 않는다. 메뉴에는 묶음만 보이고,
 *   묶음 안의 화면들은 화면 위쪽 탭 줄(HubTabs)로 오간다.
 * - 묶음을 누르면 그 역할이 열 수 있는 첫 화면으로 간다.
 * - 역할별로 열 수 없는 화면은 탭에서 빠지고, 열 수 있는 화면이 하나도 없는 묶음은 메뉴에서 숨는다.
 * - 관리·경영(hub-admin · hub-ceo)은 `adminOnly` 묶음 — 대표·관리자·총무 메뉴의 별도 칸에만 나오고
 *   직원 모드(FC와 같은 메뉴)에서는 hiddenInStaffMode 로 통째로 숨는다.
 */

export interface HubMember {
  key: string
  label: string
  view?: View
  /** 외부 사이트 — 새 탭으로 연다. */
  href?: string
  /** 화면 이동 대신 여는 창 (인사 정보·비밀번호). */
  action?: 'birthday-gate' | 'password-gate'
  /** 별도 탭 없이 다른 탭(이 key)에 딸린 하위 화면 — 그 화면에 있을 때 부모 탭이 켜진다. */
  tabOf?: string
  /** 하위 탭 줄(SubTabs)에 보이는 딸린 화면 — 겹치던 화면을 한 메뉴로 묶을 때 (2026-12-10) */
  subTab?: boolean
  /** 묶음 탭 줄에 보일 이름 (하위 탭이 있는 부모일 때 묶은 이름) */
  group?: string
  /** 묶음 탭 줄에서만 숨긴다 — 화면·라우트·직접 URL 접근은 그대로 유지 (2026-12-28). */
  hidden?: boolean
}

export interface MenuHub {
  key: string
  label: string
  icon: LucideIcon
  members: HubMember[]
  /** 대표·관리자·총무 전용 묶음 — FC·직원 모드 메뉴에는 나오지 않는다 (2026-12-27 B안). */
  adminOnly?: boolean
}

const v = (key: ViewName, label: string): HubMember => ({ key, label, view: { name: key } as View })
/** 하위 탭 묶음의 부모 — 묶음 탭 줄엔 group 이름, 하위 탭 줄엔 label */
const g = (key: ViewName, group: string, label: string): HubMember => ({ ...v(key, label), group })
/** 부모(parent) 화면에 딸려 하위 탭 줄에만 보이는 화면 */
const s = (key: ViewName, label: string, parent: ViewName): HubMember => ({ ...v(key, label), tabOf: parent, subTab: true })

export const MENU_HUBS: MenuHub[] = [
  // 1. 🏠 홈 — 하루 시작·알림·바로가기
  {
    key: 'hub-home',
    label: '홈',
    icon: Home,
    members: [
      v('staff-home', '홈'),
      v('attendance', '출퇴근'),
      v('otp-relay', '인증번호'),
      v('quick-actions', '즐겨찾기'),
      v('notice', '공지사항')
    ]
  },
  // 2. 📅 일정 — 내/전 직원 일정·생일
  {
    key: 'hub-schedule',
    label: '일정',
    icon: CalendarDays,
    members: [v('schedule', '내 일정'), v('shared-schedule', '전 직원 일정'), v('birthdays', '생일 챙기기')]
  },
  // 3. 👥 고객 — 고객 관리·접촉·건강기록·증권·요청
  {
    key: 'hub-customer',
    label: '고객',
    icon: UserRound,
    members: [
      // 겹치던 화면 묶기 (2026-12-10): 상담기록→고객관리, 면책기간→증권 보관함
      g('customer', '고객관리', '고객 목록'),
      s('consultation', '상담기록', 'customer'),
      g('today-contacts', '오늘의 접촉', '오늘의 접촉'),
      v('health-record', '건강기록 조회'),
      g('policy-vault', '증권 보관함', '증권 보관함'),
      s('exemptions', '면책기간 알람', 'policy-vault'),
      // 2026-12-28: 고객 허브 탭 4개 한 줄 — '내 요청 한 장' 탭만 숨긴다(화면·라우트·직접 URL 은 그대로).
      { ...v('request-hub', '내 요청 한 장'), hidden: true }
    ]
  },
  // 4. 🩺 설계·심사 — 보장분석 → 인수·심사
  {
    key: 'hub-coverage',
    label: '설계·심사',
    icon: Stethoscope,
    // 2026-12-23 전격 개편(PR 1): 업무 흐름 순서대로 — 보장분석 5탭 · 인수·심사 3탭.
    // 2026-12-24 2차 개편(PR A, 대표 지시): 보장분석 3탭 · 인수·심사 3탭으로 초압축.
    //  - 제안서 담보 합산(hospital-coverage)은 복합설계 탭 안 상단 모드 전환으로 통합 → 탭 1개로 (직접 진입은 그대로 동작)
    //  - 유병자 예외질환(disease-exceptions)은 인수기준 탭 안 상단 모드 전환으로 통합 → 탭 1개로
    //  - 직접 정리(coverage-analysis)는 메뉴에서 제거 (REMOVED_MENU_KEYS, 화면·저장본 호환은 유지)
    // (한장보험료 비교 외부 링크는 허브에서 빼고 '전체 메뉴'에 한 번만 남긴다)
    members: [
      g('coverage-before-after', '보장분석', '① 보장분석표 (이전→이후)'),
      s('insurance-analysis', '② 첫 상담 증권분석', 'coverage-before-after'),
      s('combo-design', '③ 복합설계·담보 비교', 'coverage-before-after'),
      // 모드 전환으로 합쳐진 화면 — 탭 줄에는 안 뜨고(부모 탭이 켜짐), 라우트 직접 진입은 그대로 동작
      { ...v('hospital-coverage', '담보 합산·입원금 표'), tabOf: 'combo-design' },
      g('underwriting', '인수·심사', '① 인수기준·예외질환'),
      s('pre-underwriting', '② AI 사전심사', 'underwriting'),
      // 2026-12-23 전격 개편(PR 3): 고지의무 정리(fc-tools)를 인수·심사 ④ 로 옮겼고,
      // 2026-12-24 PR A: 3탭 압축으로 ③ 이 된다.
      s('fc-tools', '③ 고지의무 정리', 'underwriting'),
      { ...v('disease-exceptions', '유병자 예외질환'), tabOf: 'underwriting' },
      s('coverage-analysis', '직접 정리 (수기)', 'coverage-before-after')
    ]
  },
  // 5. 🧾 보험금 — 2칸: 청구비서 (AI 계산) → 보험금 청구
  {
    key: 'hub-claim',
    label: '보험금',
    icon: ReceiptText,
    // 2026-12-23 전격 개편(PR 3): 1겹 3칸 완성 — ① 보험금 발굴 → ② 청구비서 → ③ 보험금 청구.
    // 2026-12-28 대표 피드백: ① 보험금 발굴은 '건강기록 조회'와 겹쳐 상단 탭에서 숨긴다(아래 hidden flag).
    //  - 화면·라우트(claim-finder)·직접 URL 진입은 그대로 살아 있다.
    //  - 다시 켜려면 claim-finder 의 hidden: true 만 지우면 된다.
    //  - ① 이 사라졌으니 남은 탭 라벨의 ②·③ 번호도 뺐다 → [청구비서 (AI 계산)] [보험금 청구].
    //  - 기본 진입 화면은 첫 노출 탭인 청구비서(claim-assistant)로 자동 변경(hubEntryView).
    // (가족 간병인은 보험금과 무관하므로 허브에서 빼고 '전체 메뉴'에 한 번만 남긴다)
    members: [
      { ...v('claim-finder', '① 보험금 발굴'), hidden: true },
      v('claim-assistant', '청구비서 (AI 계산)'),
      v('claim-form', '보험금 청구')
    ]
  },
  // 6. 🧰 영업·관리 — 영업 도구·자료·설정 (직원 공용). 관리·경영 화면은 아래 adminOnly 묶음으로 분리.
  {
    key: 'hub-more',
    label: '영업·관리',
    icon: Wrench,
    members: [
      v('performance', '매출현황'),
      g('leads', 'DB 배정', 'DB 배정'),
      s('lead-sheets', 'DB 업체별 시트', 'leads'),
      // 2026-12-28: 지점장 명함 QR '1분 무료체크' 신청을 구글 시트에서 자동 수신한 리드 화면.
      v('card-check-leads', '명함 리드'),
      g('referral-board', '소개', '소개 보드'),
      s('referrals', '소개 영업', 'referral-board'),
      v('files', '자료실'),
      g('knowledge', 'AI 자료 정리', '자료 브리핑'),
      s('training-studio', 'AI 교육자료', 'knowledge'),
      v('wiki', '보험 백과사전'),
      g('contacts', '연락처', '연락처 목록'),
      s('manager-contacts', '엑셀로 일괄 등록', 'contacts'),
      v('notification-settings', '알림 설정'),
      v('memo', '메모장'),
      v('app-install', '앱 설치'),
      { key: 'my-birthday', label: '내 인사 정보', action: 'birthday-gate' },
      { key: 'my-password', label: '비밀번호 변경', action: 'password-gate' },
      // 나머지 영업 보조 화면 — 기존 화면 그대로 유지
      v('objection-rp', '거절 대응 RP'),
      v('ai-call', 'AI 전화 일정 잡기'),
      v('policy-cover', '증권 표지'),
      v('plan-request', '설계 요청서'),
      v('sales-recruiting', '영업·리쿠르팅 리스트'),
      v('a4-print', '서류 A4 인쇄'),
      v('content-studio', 'AI 콘텐츠')
    ]
  },
  // ── 대표·관리자·총무 전용 (대표 모드의 별도 '관리 · 경영' 칸에만 보인다) ─────────────
  {
    key: 'hub-admin',
    label: '관리',
    icon: UsersRound,
    adminOnly: true,
    members: [
      // 직원 화면 4개 → 탭 2개 (3단계): 현황(정리표 → 행 누르면 상세) / 계정·팀 관리(아이디·활동 + 팀·역할)
      v('staff-table', '직원 현황'),
      { ...v('staff-overview', '직원 상세'), tabOf: 'staff-table' },
      v('staff-manage', '계정·팀 관리'),
      { ...v('staff-team', '팀·역할'), tabOf: 'staff-manage' },
      v('registration-admin', '고객등록 관리'),
      v('sms-usage', '문자 사용량'),
      v('announcements', '공지 관리'),
      v('perf-coaching', '실적 미달'),
      v('approvals', '승인 센터'),
      v('family-birthdays', '직원 생일 복지'),
      v('config-status', '서버 설정 상태')
    ]
  },
  {
    key: 'hub-ceo',
    label: '경영',
    icon: LayoutDashboard,
    adminOnly: true,
    members: [v('company-board', '회사 상황판'), v('dashboard', 'CEO 대시보드'), v('assistant', '경영 비서'), v('board-meeting', '경영 회의실'), v('ai-room', 'AI 협업방'), v('content-board', '콘텐츠 보드'), v('dev-requests', '개발 요청함'), v('sj-marketing', 'SJ마케팅')]
  }
]

/** 관리·경영 묶음 — 대표·관리자·총무만 연다. 직원 모드에서는 통째로 숨긴다. */
const ADMIN_HUBS = new Set(['hub-admin', 'hub-ceo'])

/** 메인 6칸 묶음 (FC·직원 모드 메뉴) — adminOnly 묶음 제외. */
export const MAIN_MENU_HUBS: MenuHub[] = MENU_HUBS.filter((h) => !h.adminOnly)

/** 대표·관리자·총무 전용 묶음 (관리 · 경영) — 대표 모드의 별도 칸에서만 보인다. */
export const ADMIN_MENU_HUBS: MenuHub[] = MENU_HUBS.filter((h) => h.adminOnly)

export const isHubKey = (key: string): boolean => key.startsWith('hub-')

/** 대표·관리자가 '직원 모드'일 때 숨기는 묶음 (FC와 같은 메뉴로 보기) */
export const hiddenInStaffMode = (key: string): boolean => ADMIN_HUBS.has(key)

export function findHub(key: string): MenuHub | undefined {
  return MENU_HUBS.find((h) => h.key === key)
}

/** 관리자형 역할(대표·관리자·총무)만 관리·경영 묶음을 연다. */
const canSeeAdminHubs = (role: UserRole): boolean => role === 'owner' || role === 'admin' || role === 'back-office'

/** 이 역할이 쓸 수 있는 묶음 안 항목 (막힌 화면·메뉴에서 뺀 화면 제외). */
export function hubMembersFor(hub: MenuHub, role: UserRole): HubMember[] {
  if (ADMIN_HUBS.has(hub.key) && !canSeeAdminHubs(role)) return []
  return hub.members.filter((m) => !m.hidden && !m.tabOf && !REMOVED_MENU_KEYS.includes(m.key) && (!m.view || canAccessRoute(role, m.view.name)))
}

/** 탭이 지금 화면에서 켜져야 하는지 (자기 화면이거나, 딸린 하위 화면일 때). */
/**
 * 하위 탭 줄 — 지금 화면이 하위 탭 묶음(부모 + subTab 자식)에 속하면 그 묶음을 돌려준다(열 수 있는 것만, 2개 이상일 때).
 * 예: 보장분석 → [AI 보험분석 | 직접 정리 | 이전·이후 비교 | 가입제안서 담보]
 */
export function subTabsFor(routeName: ViewName, role: UserRole): HubMember[] {
  const hub = hubOfView(routeName)
  if (!hub) return []
  const me = hub.members.find((m) => m.view?.name === routeName)
  if (!me) return []
  // tabOf 사슬을 끝까지 따라가 하위 탭 묶음의 뿌리를 찾는다 — 모드로 합친 화면(병원비
  // 합산·예외질환)도 같은 하위 탭 줄을 보고, 그 탭이 켜진다 (2026-12-24 PR A).
  let root = me
  for (let i = 0; i < 4 && root.tabOf; i += 1) {
    const up = hub.members.find((m) => m.key === root.tabOf)
    if (!up) break
    root = up
  }
  const parentKey = root.subTab && root.tabOf ? root.tabOf : root.key
  const parent = hub.members.find((m) => m.key === parentKey)
  const kids = hub.members.filter((m) => m.subTab && m.tabOf === parentKey)
  if (!parent || kids.length === 0) return []
  const ok = (m: HubMember): boolean => !REMOVED_MENU_KEYS.includes(m.key) && (!m.view || canAccessRoute(role, m.view.name))
  const list = [parent, ...kids].filter(ok)
  return list.length >= 2 ? list : []
}

export function hubTabActive(hub: MenuHub, tab: HubMember, routeName: ViewName): boolean {
  if (tab.view?.name === routeName) return true
  // 딸린 화면 — 그 아래 모드(예: combo-design → hospital-coverage)까지 따라가 부모 탭을 켜진다.
  let cur = hub.members.find((m) => m.view?.name === routeName)
  for (let i = 0; i < 4 && cur?.tabOf; i += 1) {
    if (cur.tabOf === tab.key) return true
    cur = hub.members.find((m) => m.key === cur?.tabOf)
  }
  return false
}

/** 이 화면이 속한 묶음 (첫 번째). */
export function hubOfView(name: ViewName): MenuHub | undefined {
  return MENU_HUBS.find((h) => h.members.some((m) => m.view?.name === name))
}

/** 묶음을 눌렀을 때 갈 화면 — 이 역할이 열 수 있는 첫 화면. */
export function hubEntryView(hub: MenuHub, role: UserRole): View | undefined {
  return hubMembersFor(hub, role).find((m) => m.view)?.view
}

/** 메뉴 항목 하나를 이 역할에게 보여 줄지 (묶음이면 열 수 있는 화면이 있어야). */
export function menuItemAllowed(role: UserRole, item: { key: string; view?: View }): boolean {
  if (isHubKey(item.key)) {
    const hub = findHub(item.key)
    if (!hub) return false
    if (ADMIN_HUBS.has(hub.key) && !canSeeAdminHubs(role)) return false
    return Boolean(hubEntryView(hub, role))
  }
  return item.view ? canAccessRoute(role, item.view.name) : true
}

/** 메뉴 항목을 눌렀을 때 갈 화면 (묶음이면 역할별 첫 화면). */
export function menuItemView(role: UserRole, item: { key: string; view?: View }): View | undefined {
  if (isHubKey(item.key)) {
    const hub = findHub(item.key)
    return hub ? hubEntryView(hub, role) : undefined
  }
  return item.view
}

export type HubMenuItem = { key: string; label: string; icon: LucideIcon; view: View; match: ViewName[] }

const toHubMenuItem = (h: MenuHub): HubMenuItem => ({
  key: h.key,
  label: h.label,
  icon: h.icon,
  view: (h.members.find((m) => m.view)?.view ?? { name: 'staff-home' }) as View,
  match: h.members.flatMap((m) => (m.view ? [m.view.name] : []))
})

/** 메인 6칸 묶음 사이드바·모바일 메뉴 항목 (FC·직원 모드). */
export const MAIN_HUB_MENU_ITEMS: HubMenuItem[] = MAIN_MENU_HUBS.map(toHubMenuItem)

/** 대표·관리자·총무 전용 '관리 · 경영' 묶음 항목 (대표 모드에서만). */
export const ADMIN_HUB_MENU_ITEMS: HubMenuItem[] = ADMIN_MENU_HUBS.map(toHubMenuItem)

/** 전체 묶음 항목 (메인 6 + 관리 · 경영) — 모바일 '메뉴' 목록·중복 제거 기준. */
export const HUB_MENU_ITEMS: HubMenuItem[] = [...MAIN_HUB_MENU_ITEMS, ...ADMIN_HUB_MENU_ITEMS]

/** 허브 탭·하위 탭으로 이미 닿는 화면 키 — '전체 메뉴'에 같은 화면을 또 보여 주지 않을 때 쓴다. */
export const HUB_VIEW_KEYS: Set<string> = new Set(HUB_MENU_ITEMS.flatMap((h) => h.match))
