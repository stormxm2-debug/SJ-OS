import {
  ReceiptText,
  ClipboardCheck,
  Contact,
  HeartPulse,
  Clock,
  KeyRound,
  Star,
  Megaphone,
  CalendarDays,
  CalendarRange,
  Cake,
  PhoneCall,
  FolderLock,
  ShieldCheck,
  FileText,
  ChartColumn,
  Database,
  IdCard,
  Share2,
  FolderOpen,
  Sparkles,
  BookOpen,
  Phone,
  NotebookPen,
  Tag,
  ClipboardList,
  Printer,
  Clapperboard,
  MessageCircleReply,
  PhoneOutgoing,
  UserPlus,
  MapPin,
  Download,
  Crown,
  Users,
  UserCog,
  FileUser,
  MessageSquare,
  TrendingDown,
  CheckCheck,
  Gift,
  Server,
  LayoutDashboard,
  Briefcase,
  Presentation,
  Bot,
  SquareKanban,
  Code,
  Target,
  House,
  UsersRound,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import { MENU_HUBS, type HubMember } from '@renderer/navigation/menuHubs'
import { canAccessRoute, isAdminRole, type UserRole } from '@renderer/navigation/roleAccess'
import { REMOVED_MENU_KEYS } from '@renderer/navigation/menuVisibility'
import type { View } from '@renderer/navigation/types'
import type { AppMode } from '@renderer/navigation/AppModeContext'

/**
 * SJ-OS 홈 A안 — 모노클린 꽉 찬 정사각형 타일 그리드 (데이터·권한 로직, 순수 함수).
 *
 * - 시안: downloads/sjos-home-mockups/A-square-monoclean-badges.png (2027-01-02 대표 승인)
 * - 타일 key 는 menuHubs 의 허브 항목 key 와 1:1 — 클릭 동작(view·href·action)은 기존
 *   menuHubs 규칙을 그대로 따라간다(별도 라우팅 규칙을 새로 만들지 않는다).
 * - 권한 필터: canAccessRoute · REMOVED_MENU_KEYS · 대표 모드(직원 모드) 숨김을 그대로 적용.
 * - 배지: 실제 서비스로 읽은 건수만. 0·미조회·오류면 null(배지 없음) — 가짜 숫자 금지.
 */

export type HomeBadgeKey = 'schedule' | 'leads' | 'card-leads' | 'today-contacts' | 'registration' | 'notice'

export interface HomeTileDef {
  key: string
  label: string
  desc: string
  icon: LucideIcon
  badge?: HomeBadgeKey
}

export type HomeSectionId = 'fav' | 'home' | 'cust' | 'sales' | 'admin'
export type HomeSectionTone = 'fav' | 'plain' | 'admin'

/**
 * 토스 스타일 6색 컬러 아이콘 — 타일 아이콘 칩의 색 톤 (연한 틴트 칩 + 선명한 단색 아이콘).
 * 시안: downloads/sjos-home-mockups/A-square-toss.png · 소스 work/sjos-home-mockups/build_toss.py
 * `자주 쓰는 메뉴(fav)` 타일은 이 톤을 쓰지 않고 꽉 찬 #3182f6 칩 + 흰 아이콘을 그대로 유지한다.
 */
export type HomeTileTone = 'blue' | 'green' | 'amber' | 'violet' | 'coral' | 'slate'

export interface HomeTilePalette {
  /** 연한 틴트 칩 배경 */
  tint: string
  /** 선명한 단색 아이콘 잉크 */
  ink: string
  /** 칩 안쪽 1px 링 ({ink}14 = 알파 8%) */
  ring: string
}

export const HOME_TILE_PALETTE: Record<HomeTileTone, HomeTilePalette> = {
  blue: { tint: '#e8f3ff', ink: '#3182f6', ring: 'rgba(49,130,246,0.08)' },
  green: { tint: '#e6f9f1', ink: '#03b26c', ring: 'rgba(3,178,108,0.08)' },
  amber: { tint: '#fff5e0', ink: '#f59f00', ring: 'rgba(245,159,0,0.08)' },
  violet: { tint: '#f1effe', ink: '#6b5ce7', ring: 'rgba(107,92,231,0.08)' },
  coral: { tint: '#ffeff0', ink: '#f04452', ring: 'rgba(240,68,82,0.08)' },
  slate: { tint: '#eef1f4', ink: '#333d4b', ring: 'rgba(51,61,75,0.08)' }
}

/** 메뉴 이름(라벨) → 의미별 컬러 (build_toss.py 의 COLOR_OF 와 1:1). */
export const HOME_TILE_TONE: Record<string, HomeTileTone> = (() => {
  const out: Record<string, HomeTileTone> = {}
  const byTone: Record<HomeTileTone, string[]> = {
    blue: ['청구비서', '출퇴근', '내 일정', '전 직원 일정', '고객관리', '보장분석', 'DB 배정', '설계 요청서', '연락처', 'CEO 대시보드', '앱 설치'],
    green: ['건강기록 조회', '오늘의 접촉', '보험금 청구', '매출현황', '실적 미달', '승인 센터', '고객등록 관리'],
    amber: ['인증번호', '즐겨찾기', '생일 챙기기', '증권 보관함', '명함 리드', '메모장', '직원 생일 복지', '알림·지도 설정'],
    violet: ['AI 자료 정리', 'AI 콘텐츠', 'AI 전화', 'AI 협업방', '경영 비서', '경영 회의실', '개발 요청함'],
    coral: ['공지사항', '공지 관리', '거절 대응 RP', 'SJ마케팅', '인수·심사'],
    slate: ['자료실', '보험 백과사전', '증권 표지', '서류 A4 인쇄', '소개 보드', '영업·리쿠르팅', '직원 현황', '계정·팀 관리', '문자 사용량', '서버 설정 상태', '콘텐츠 보드']
  }
  for (const [tone, names] of Object.entries(byTone) as [HomeTileTone, string[]][]) {
    for (const name of names) out[name] = tone
  }
  return out
})()

export interface HomeSectionDef {
  id: HomeSectionId
  title: string
  icon: LucideIcon
  tone: HomeSectionTone
  tiles: HomeTileDef[]
}

export interface ResolvedHomeTile {
  key: string
  label: string
  desc: string
  icon: LucideIcon
  /** 토스 6색 컬러 톤 (fav 타일은 참고용 — 표시는 꽉 찬 블루 고정) */
  tone: HomeTileTone | null
  view?: View
  href?: string
  action?: 'birthday-gate' | 'password-gate' | 'jarvis'
  badge?: HomeBadgeKey
}

export interface ResolvedHomeSection {
  id: HomeSectionId
  title: string
  icon: LucideIcon
  tone: HomeSectionTone
  tiles: ResolvedHomeTile[]
}

/** 홈 배지·요약 바의 실데이터 건수 (useHomeCounts 가 채운다). */
export interface HomeCounts {
  /** 오늘 내 일정 (취소 제외) */
  todayMySchedules: number
  /** 오늘 전체 일정 (취소 제외, 대표·관리자 현황용) */
  todayAllSchedules: number
  /** 미통화 신규 DB (new && !firstCallAt) */
  uncalledLeads: number
  /** 명함 리드 신규(status=new) */
  cardLeads: number
  /** 오늘의 접촉 — 오늘 연락할 고객 수 */
  todayContacts: number
  /** 고객등록 관리 — 처리 대기(requested) */
  registrationPending: number
  /** 공지사항 — 안 읽은 공지 */
  unreadNotices: number
}

export const EMPTY_HOME_COUNTS: HomeCounts = {
  todayMySchedules: 0,
  todayAllSchedules: 0,
  uncalledLeads: 0,
  cardLeads: 0,
  todayContacts: 0,
  registrationPending: 0,
  unreadNotices: 0
}

// ---------------------------------------------------------------------------
// 섹션·타일 정의 (시안 그대로: 라벨·설명·아이콘·순서)
// ---------------------------------------------------------------------------

const FAV_DEFAULT_TILES: HomeTileDef[] = [
  { key: 'claim-assistant', label: '청구비서', desc: 'AI 자동 계산', icon: ReceiptText },
  { key: 'coverage-before-after', label: '보장분석', desc: '이전→이후 비교', icon: ClipboardCheck },
  { key: 'customer', label: '고객관리', desc: '고객 목록·상담', icon: Contact },
  { key: 'health-record', label: '건강기록 조회', desc: '병원·처방 이력', icon: HeartPulse }
]

const HOME_TILES: HomeTileDef[] = [
  { key: 'attendance', label: '출퇴근', desc: '출근·퇴근 기록', icon: Clock },
  { key: 'otp-relay', label: '인증번호', desc: '문자 인증번호 전달', icon: KeyRound },
  { key: 'quick-actions', label: '즐겨찾기', desc: '빠른 바로가기', icon: Star },
  { key: 'notice', label: '공지사항', desc: '회사 공지 확인', icon: Megaphone, badge: 'notice' },
  { key: 'schedule', label: '내 일정', desc: '오늘 일정·약속', icon: CalendarDays, badge: 'schedule' },
  { key: 'shared-schedule', label: '전 직원 일정', desc: '팀 일정 한눈에', icon: CalendarRange },
  { key: 'birthdays', label: '생일 챙기기', desc: '고객·직원 생일', icon: Cake }
]

const CUST_TILES: HomeTileDef[] = [
  { key: 'customer', label: '고객관리', desc: '고객 목록·상담', icon: Contact },
  { key: 'today-contacts', label: '오늘의 접촉', desc: '오늘 연락할 고객', icon: PhoneCall, badge: 'today-contacts' },
  { key: 'health-record', label: '건강기록 조회', desc: '병원·처방 이력', icon: HeartPulse },
  { key: 'policy-vault', label: '증권 보관함', desc: '가입 증권 모아보기', icon: FolderLock },
  { key: 'coverage-before-after', label: '보장분석', desc: '이전→이후 비교', icon: ClipboardCheck },
  { key: 'underwriting', label: '인수·심사', desc: '인수기준·사전심사', icon: ShieldCheck },
  { key: 'claim-assistant', label: '청구비서', desc: 'AI 자동 계산', icon: ReceiptText },
  { key: 'claim-form', label: '보험금 청구', desc: '청구서 작성·발송', icon: FileText }
]

const SALES_TILES: HomeTileDef[] = [
  { key: 'performance', label: '매출현황', desc: '실적·수수료 현황', icon: ChartColumn },
  { key: 'leads', label: 'DB 배정', desc: '고객 DB 배분', icon: Database, badge: 'leads' },
  { key: 'card-check-leads', label: '명함 리드', desc: '1분 체크 유입', icon: IdCard, badge: 'card-leads' },
  { key: 'referral-board', label: '소개 보드', desc: '소개 고객 관리', icon: Share2 },
  { key: 'files', label: '자료실', desc: '상품 자료 모음', icon: FolderOpen },
  { key: 'knowledge', label: 'AI 자료 정리', desc: 'AI 자료 요약', icon: Sparkles },
  { key: 'wiki', label: '보험 백과사전', desc: '용어·상품 사전', icon: BookOpen },
  { key: 'contacts', label: '연락처', desc: '고객 연락처', icon: Phone },
  { key: 'memo', label: '메모장', desc: '업무 메모', icon: NotebookPen },
  { key: 'policy-cover', label: '증권 표지', desc: '증권 라벨·표지', icon: Tag },
  { key: 'plan-request', label: '설계 요청서', desc: '설계 요청 작성', icon: ClipboardList },
  { key: 'a4-print', label: '서류 A4 인쇄', desc: 'A4 양식 인쇄', icon: Printer },
  { key: 'content-studio', label: 'AI 콘텐츠', desc: '광고·콘텐츠 생성', icon: Clapperboard },
  { key: 'objection-rp', label: '거절 대응 RP', desc: '거절 화법 연습', icon: MessageCircleReply },
  { key: 'ai-call', label: 'AI 전화', desc: 'AI 전화 안내', icon: PhoneOutgoing },
  { key: 'sales-recruiting', label: '영업·리쿠르팅', desc: '영업·채용 관리', icon: UserPlus },
  { key: 'notification-settings', label: '알림·지도 설정', desc: '알림·지도 설정', icon: MapPin },
  { key: 'app-install', label: '앱 설치', desc: '앱 설치 안내', icon: Download }
]

const ADMIN_TILES: HomeTileDef[] = [
  { key: 'staff-table', label: '직원 현황', desc: '직원·근태 현황', icon: Users },
  { key: 'staff-manage', label: '계정·팀 관리', desc: '계정·권한 관리', icon: UserCog },
  { key: 'registration-admin', label: '고객등록 관리', desc: '엔팩스 현황', icon: FileUser, badge: 'registration' },
  { key: 'sms-usage', label: '문자 사용량', desc: '문자 발송량', icon: MessageSquare },
  { key: 'announcements', label: '공지 관리', desc: '공지 작성·관리', icon: Megaphone },
  { key: 'perf-coaching', label: '실적 미달', desc: '미달 직원 현황', icon: TrendingDown },
  { key: 'approvals', label: '승인 센터', desc: '승인 요청 처리', icon: CheckCheck },
  { key: 'family-birthdays', label: '직원 생일 복지', desc: '직원 생일·복지', icon: Gift },
  { key: 'config-status', label: '서버 설정 상태', desc: '서버·연동 상태', icon: Server },
  { key: 'dashboard', label: 'CEO 대시보드', desc: '경영 지표 한눈에', icon: LayoutDashboard },
  { key: 'assistant', label: '경영 비서', desc: '경영 판단 지원', icon: Briefcase },
  { key: 'board-meeting', label: '경영 회의실', desc: 'AI 경영 회의', icon: Presentation },
  { key: 'ai-room', label: 'AI 협업방', desc: 'AI 협업 토론', icon: Bot },
  { key: 'content-board', label: '콘텐츠 보드', desc: '콘텐츠 진행 보드', icon: SquareKanban },
  { key: 'dev-requests', label: '개발 요청함', desc: '개발 요청·진행', icon: Code },
  { key: 'sj-marketing', label: 'SJ마케팅', desc: '마케팅 캠페인', icon: Target }
]

/** 자주 쓰는 메뉴 4칸이 권한 때문에 비면 순서대로 채워 넣는 대체 메뉴. */
const FAV_FALLBACK_KEYS = [
  'claim-form',
  'today-contacts',
  'card-check-leads',
  'files',
  'policy-vault',
  'schedule',
  'referral-board',
  'performance',
  'leads',
  'notice',
  'contacts',
  'memo',
  'wiki'
]

export const HOME_SECTIONS: HomeSectionDef[] = [
  { id: 'fav', title: '자주 쓰는 메뉴', icon: Star, tone: 'fav', tiles: FAV_DEFAULT_TILES },
  { id: 'home', title: '홈 · 일정', icon: House, tone: 'plain', tiles: HOME_TILES },
  { id: 'cust', title: '고객 · 설계 · 보험금', icon: UsersRound, tone: 'plain', tiles: CUST_TILES },
  { id: 'sales', title: '영업 · 관리', icon: Wrench, tone: 'plain', tiles: SALES_TILES },
  { id: 'admin', title: '관리 · 경영', icon: Crown, tone: 'admin', tiles: ADMIN_TILES }
]

export const FAV_NOTE = '고정 4칸'
export const ADMIN_ONLY_NOTE = '대표 전용'

/** 타일 key → menuHubs 허브 항목 (클릭 동작·라우트 접근 권한의 원본). */
const MEMBERS: Map<string, HubMember> = (() => {
  const map = new Map<string, HubMember>()
  for (const hub of MENU_HUBS) {
    for (const m of hub.members) {
      if (!map.has(m.key)) map.set(m.key, m)
    }
  }
  return map
})()

function canSeeAdminSection(role: UserRole, mode: AppMode): boolean {
  // 대표·관리자 + 대표 모드일 때만. 직원 모드(mode==='staff')에서는 통째로 숨긴다.
  return isAdminRole(role) && mode !== 'staff'
}

function resolveTile(def: HomeTileDef, role: UserRole): ResolvedHomeTile | null {
  if (REMOVED_MENU_KEYS.includes(def.key)) return null
  const member = MEMBERS.get(def.key)
  if (!member) return null
  if (member.view && !canAccessRoute(role, member.view.name)) return null
  return {
    key: def.key,
    label: def.label,
    desc: def.desc,
    icon: def.icon,
    tone: HOME_TILE_TONE[def.label] ?? null,
    view: member.view,
    href: member.href,
    action: member.action,
    badge: def.badge
  }
}

function buildFavoriteTiles(role: UserRole): ResolvedHomeTile[] {
  const out: ResolvedHomeTile[] = []
  const seen = new Set<string>()
  for (const def of FAV_DEFAULT_TILES) {
    const tile = resolveTile(def, role)
    if (tile) {
      out.push(tile)
      seen.add(tile.key)
    }
  }
  if (out.length < 4) {
    const pool = [...CUST_TILES, ...HOME_TILES, ...SALES_TILES]
    for (const key of FAV_FALLBACK_KEYS) {
      if (out.length >= 4) break
      if (seen.has(key)) continue
      const def = pool.find((d) => d.key === key)
      if (!def) continue
      const tile = resolveTile(def, role)
      if (tile) {
        out.push(tile)
        seen.add(key)
      }
    }
  }
  return out.slice(0, 4)
}

/** 이 역할·모드에서 실제로 보여 줄 섹션 목록 (권한 없는 타일은 빠지고, 빈 섹션은 숨는다). */
export function buildHomeSections(role: UserRole, mode: AppMode): ResolvedHomeSection[] {
  const out: ResolvedHomeSection[] = []
  for (const sec of HOME_SECTIONS) {
    if (sec.id === 'admin' && !canSeeAdminSection(role, mode)) continue
    const tiles = sec.id === 'fav' ? buildFavoriteTiles(role) : sec.tiles.map((d) => resolveTile(d, role)).filter((t): t is ResolvedHomeTile => t !== null)
    if (tiles.length === 0) continue
    out.push({ id: sec.id, title: sec.title, icon: sec.icon, tone: sec.tone, tiles })
  }
  return out
}

// ---------------------------------------------------------------------------
// 실시간 숫자 배지 — 0·미조회·음수·오류는 null (배지 숨김). 99 초과는 99+.
// ---------------------------------------------------------------------------

export function formatBadgeCount(n: number | null | undefined): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  const v = Math.floor(n)
  if (v <= 0) return null
  return v > 99 ? '99+' : String(v)
}

export type HomeBadge = { kind: 'count'; text: string } | { kind: 'dot' }

/** 타일 key 기준 배지 상태. counts 가 null(아직 조회 전)이거나 0건이면 null. */
export function badgeForTile(tileKey: string, counts: HomeCounts | null): HomeBadge | null {
  if (!counts) return null
  if (tileKey === 'notice') return counts.unreadNotices > 0 ? { kind: 'dot' } : null
  const map: Partial<Record<string, number>> = {
    schedule: counts.todayMySchedules,
    leads: counts.uncalledLeads,
    'card-check-leads': counts.cardLeads,
    'today-contacts': counts.todayContacts,
    'registration-admin': counts.registrationPending
  }
  const raw = map[tileKey]
  if (raw === undefined) return null
  const text = formatBadgeCount(raw)
  return text ? { kind: 'count', text } : null
}

// ---------------------------------------------------------------------------
// 상단 슬림 요약 바 — 오늘 일정 N · 미콜 DB N · 명함 리드 N (각각 누르면 이동)
// ---------------------------------------------------------------------------

export interface HomeSummaryItem {
  key: 'schedule' | 'leads' | 'card-check-leads'
  label: string
  view: View
  value: string
}

const SUMMARY_DEFS: { key: HomeSummaryItem['key']; label: string; view: View; metric: keyof HomeCounts }[] = [
  { key: 'schedule', label: '오늘 일정', view: { name: 'schedule' }, metric: 'todayMySchedules' },
  { key: 'leads', label: '미콜 DB', view: { name: 'leads' }, metric: 'uncalledLeads' },
  { key: 'card-check-leads', label: '명함 리드', view: { name: 'card-check-leads' }, metric: 'cardLeads' }
]

export function buildHomeSummary(role: UserRole, counts: HomeCounts | null): HomeSummaryItem[] {
  return SUMMARY_DEFS.filter((d) => canAccessRoute(role, d.view.name)).map((d) => ({
    key: d.key,
    label: d.label,
    view: d.view,
    value: counts ? String(Math.max(0, Math.floor(counts[d.metric]))) : '…'
  }))
}

// ---------------------------------------------------------------------------
// 날짜 라벨 — PC "2027년 1월 2일 토요일 · 오전 9:12" / 모바일 "1.2 토"
// ---------------------------------------------------------------------------

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

export function formatHomeDate(now: Date, variant: 'pc' | 'mobile'): string {
  const wd = WEEKDAYS[now.getDay()]
  if (variant === 'mobile') return `${now.getMonth() + 1}.${now.getDate()} ${wd}`
  const h = now.getHours()
  const ampm = h < 12 ? '오전' : '오후'
  const h12 = h % 12 === 0 ? 12 : h % 12
  const mm = String(now.getMinutes()).padStart(2, '0')
  return `${now.getFullYear()}년 ${now.getMonth() + 1}월 ${now.getDate()}일 ${wd}요일 · ${ampm} ${h12}:${mm}`
}
