import {
  Building2,
  Bell,
  FileHeart,
  BookOpen,
  Sparkles,
  LayoutDashboard,
  UserRound,
  Activity as ActivityIcon,
  CalendarDays,
  BarChart3,
  Calculator,
  UsersRound,
  Wrench,
  ClipboardList as ClipboardListIcon,
  FileSearch,
  Rocket,
  Cpu,
  Gauge,
  ClipboardCheck,
  FileSpreadsheet,
  PackageCheck,
  Server,
  ClipboardList,
  KanbanSquare,
  Users,
  FolderKanban,
  ShieldCheck,
  Activity,
  Settings,
  Boxes,
  Terminal,
  Home,
  Bot,
  Clock,
  Megaphone,
  LogOut,
  ChevronDown,
  ChevronRight,
  ReceiptText,
  Share2,
  Stethoscope,
  ShieldQuestion,
  HeartPulse,
  ListChecks,
  Phone,
  FolderOpen,
  Printer,
  StickyNote,
  Cake,
  KeyRound,
  BookMarked,
  HeartHandshake,
  Radar,
  TrendingUp,
  UserPlus,
  PhoneCall,
  Hourglass,
  Briefcase,
  ExternalLink,
  FileSignature,
  Clapperboard,
  Download,
  Pencil,
  Check,
  ArrowUp,
  ArrowUpToLine,
  PinOff,
  ArrowDown,
  Eye,
  EyeOff,
  RotateCcw
} from 'lucide-react'
import { JARVIS_UI_VISIBLE } from '@renderer/components/jarvis/jarvisVisibility'
import { useEffect, useState } from 'react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { isNewFeature, subscribeNewFeatures } from '@renderer/navigation/newFeatures'
import type { View, ViewName } from '@renderer/navigation/types'
import { useAppMode, type AppMode } from '@renderer/navigation/AppModeContext'
import { useSession } from '@renderer/navigation/SessionContext'
import { DEMO_USERS, ROLE_LABEL, isAdminRole, canAccessRoute, canSeeAdminMenu } from '@renderer/navigation/roleAccess'
import { pickHiddenMenuItems, pickVisibleMenuItems } from '@renderer/navigation/menuVisibility'
import { HUB_MENU_ITEMS, menuItemAllowed, menuItemView } from '@renderer/navigation/menuHubs'
import { jarvisService } from '@renderer/services/jarvis/JarvisService'
import { openFamilyBirthdayGate } from '@renderer/services/commercial/familyBirthdayService'
import { openPasswordGate } from '@renderer/services/commercial/passwordService'
import BrandLogo from '@renderer/components/brand/BrandLogo'
import {
  loadSidebarPrefs,
  subscribeSidebarPrefs,
  orderSidebarItems,
  isSidebarItemHidden,
  moveSidebarItem,
  toggleSidebarItemHidden,
  resetSidebarPrefs,
  pinSidebarItemTop,
  movePinnedSidebarItem,
  unpinSidebarItem
} from './sidebarPrefs'

type NavItem = {
  key: string
  label: string
  icon: typeof LayoutDashboard
  view?: View
  match?: ViewName[]
  /** 외부 사이트 바로가기 — 새 탭(웹)/기본 브라우저(데스크톱)로 연다. */
  href?: string
  /** 화면 이동 대신 실행하는 동작 (예: 인사 정보 / 비밀번호 변경 창 열기) */
  action?: 'birthday-gate' | 'password-gate' | 'jarvis'
}

type NavGroup = {
  label: string
  items: NavItem[]
  /** Advanced/rarely-used groups render collapsed by default to declutter the main menu. */
  collapsible?: boolean
}

/**
 * CEO-mode menu, organized into staff-friendly labeled groups. Every existing
 * route is preserved (nothing removed) — advanced/developer/admin pages are
 * grouped lower and marked `collapsible` so they render COLLAPSED by default,
 * keeping the main menu clean. Labels are display-only; route ids/logic unchanged.
 */
const NAV_GROUPS: NavGroup[] = [
  // 자주 쓰는 메뉴 — CEO 지시(2026-11)로 상단 고정. key/순서는 menuTiers.TOP_MENU_KEYS와 맞춘다.
  {
    label: '자주 쓰는 메뉴',
    items: [
      { key: 'attendance', label: '출퇴근', icon: Clock, view: { name: 'attendance' }, match: ['attendance'] },
      { key: 'schedule', label: '일정', icon: CalendarDays, view: { name: 'schedule' }, match: ['schedule'] },
      { key: 'customer', label: '고객', icon: UserRound, view: { name: 'customer' }, match: ['customer'] },
      { key: 'family-caregiver', label: '가족 간병인 접수', icon: HeartHandshake, view: { name: 'family-caregiver' }, match: ['family-caregiver'] },
      { key: 'bojang114', label: '한장보험료 비교', icon: ExternalLink, href: 'https://samsung.bojang114.com/index.html' },
      { key: 'performance', label: '매출현황', icon: BarChart3, view: { name: 'performance' }, match: ['performance'] },
      { key: 'notice', label: '공지사항', icon: Megaphone, view: { name: 'notice' }, match: ['notice'] }, { key: 'notification-settings', label: '알림 설정', icon: Bell, view: { name: 'notification-settings' }, match: ['notification-settings'] },
      { key: 'health-record', label: '고객 건강기록 조회', icon: HeartPulse, view: { name: 'health-record' }, match: ['health-record'] },
      { key: 'claim-finder', label: '보험금 발굴', icon: FileSearch, view: { name: 'claim-finder' }, match: ['claim-finder'] },
      { key: 'sales-recruiting', label: '영업·리쿠르팅 리스트', icon: ListChecks, view: { name: 'sales-recruiting' }, match: ['sales-recruiting'] }
    ]
  },
  {
    label: '업무 홈',
    items: [
      { key: 'staff-home', label: '홈', icon: Home, view: { name: 'staff-home' }, match: ['staff-home'] },
      { key: 'dashboard', label: 'CEO 대시보드', icon: LayoutDashboard, view: { name: 'dashboard' }, match: ['dashboard'] },
      { key: 'fcos', label: '내 업무', icon: Briefcase, view: { name: 'fcos' }, match: ['fcos'] }
    ]
  },
  {
    label: '고객 · 상담',
    items: [
      { key: 'birthdays', label: '생일 챙기기', icon: Cake, view: { name: 'birthdays' }, match: ['birthdays'] },
      { key: 'referrals', label: '소개 영업', icon: UserPlus, view: { name: 'referrals' }, match: ['referrals'] }, { key: 'policy-cover', label: '증권 표지 만들기', icon: FileHeart, view: { name: 'policy-cover' }, match: ['policy-cover'] },
      { key: 'today-contacts', label: '오늘의 접촉', icon: PhoneCall, view: { name: 'today-contacts' }, match: ['today-contacts'] },
      { key: 'plan-request', label: '설계 요청서', icon: FileSignature, view: { name: 'plan-request' }, match: ['plan-request'] },
      { key: 'consultation', label: '상담 관리', icon: ClipboardListIcon, view: { name: 'consultation' }, match: ['consultation'] },
      { key: 'manager-contacts', label: '매니저 연락처 (엑셀 등록)', icon: UsersRound, view: { name: 'manager-contacts' }, match: ['manager-contacts'] },
      { key: 'insurance-analysis', label: '보험분석', icon: FileSearch, view: { name: 'insurance-analysis' }, match: ['insurance-analysis'] },
      { key: 'coverage-analysis', label: '보장분석 정리', icon: ClipboardCheck, view: { name: 'coverage-analysis' }, match: ['coverage-analysis'] },
      { key: 'hospital-coverage', label: '가입제안서 담보 정리', icon: FileSpreadsheet, view: { name: 'hospital-coverage' }, match: ['hospital-coverage'] },
      { key: 'claim-assistant', label: '보험금 청구비서', icon: ReceiptText, view: { name: 'claim-assistant' }, match: ['claim-assistant'] },
      { key: 'otp-relay', label: '인증번호 전달함', icon: KeyRound, view: { name: 'otp-relay' }, match: ['otp-relay'] },
      { key: 'exemptions', label: '면책기간 알람', icon: Hourglass, view: { name: 'exemptions' }, match: ['exemptions'] },
      { key: 'wiki', label: '보험 백과사전', icon: BookOpen, view: { name: 'wiki' }, match: ['wiki'] },
      { key: 'content-studio', label: 'AI 콘텐츠 스튜디오', icon: Clapperboard, view: { name: 'content-studio' }, match: ['content-studio'] },
      { key: 'knowledge', label: '자료 브리핑', icon: BookMarked, view: { name: 'knowledge' }, match: ['knowledge'] },
      { key: 'underwriting', label: '인수 가이드', icon: Stethoscope, view: { name: 'underwriting' }, match: ['underwriting'] },
      { key: 'pre-underwriting', label: 'AI 사전심사', icon: ShieldQuestion, view: { name: 'pre-underwriting' }, match: ['pre-underwriting'] },
      { key: 'disease-exceptions', label: '유병자 예외질환', icon: HeartPulse, view: { name: 'disease-exceptions' }, match: ['disease-exceptions'] },
      { key: 'leads', label: 'DB 배정', icon: ListChecks, view: { name: 'leads' }, match: ['leads'] },
  { key: 'lead-sheets', label: 'DB 업체별 시트', icon: FileSpreadsheet, view: { name: 'lead-sheets' }, match: ['lead-sheets'] },
      { key: 'lead-sheets', label: 'DB 업체별 시트', icon: FileSpreadsheet, view: { name: 'lead-sheets' }, match: ['lead-sheets'] },
      { key: 'contacts', label: '매니저 연락처', icon: Phone, view: { name: 'contacts' }, match: ['contacts'] },
      { key: 'files', label: '자료실', icon: FolderOpen, view: { name: 'files' }, match: ['files'] },
      { key: 'a4-print', label: '서류 A4 인쇄', icon: Printer, view: { name: 'a4-print' }, match: ['a4-print'] },
      { key: 'policy-vault', label: '증권 보관함', icon: ShieldCheck, view: { name: 'policy-vault' }, match: ['policy-vault'] },
      { key: 'referral-board', label: '소개 보드', icon: HeartHandshake, view: { name: 'referral-board' }, match: ['referral-board'] },
      { key: 'memo', label: '메모장', icon: StickyNote, view: { name: 'memo' }, match: ['memo'] },
      { key: 'content-board', label: '콘텐츠 보드', icon: Clapperboard, view: { name: 'content-board' }, match: ['content-board'] },
      { key: 'ai-team-guide', label: 'AI 드림팀 가이드', icon: Bot, view: { name: 'ai-team-guide' }, match: ['ai-team-guide'] },
      { key: 'app-install', label: '앱 설치·배포', icon: Download, view: { name: 'app-install' }, match: ['app-install'] }
    ]
  },
  {
    label: '영업활동',
    items: [
      { key: 'sales-activity', label: '영업활동', icon: ActivityIcon, view: { name: 'sales-activity' }, match: ['sales-activity'] },
      { key: 'salary', label: '급여 계산기', icon: Calculator, view: { name: 'salary' }, match: ['salary'] },
      { key: 'stats-report', label: '통계 리포트', icon: TrendingUp, view: { name: 'stats-report' }, match: ['stats-report'] }
    ]
  },
  {
    label: 'AI 업무지원',
    items: [
      { key: 'assistant', label: '경영 비서', icon: Sparkles, view: { name: 'assistant' }, match: ['assistant'] },
      { key: 'board-meeting', label: '경영 회의실', icon: UsersRound, view: { name: 'board-meeting' }, match: ['board-meeting'] },
      { key: 'dev-requests', label: '개발 요청함', icon: Wrench, view: { name: 'dev-requests' }, match: ['dev-requests'] },
      { key: 'sj-marketing', label: 'SJ마케팅', icon: Building2, view: { name: 'sj-marketing' }, match: ['sj-marketing'] }
    ]
  },
  {
    label: '설정 · 관리',
    collapsible: true,
    items: [
      { key: 'staff-table', label: '전 직원 정리표', icon: UsersRound, view: { name: 'staff-table' }, match: ['staff-table'] },
      { key: 'staff-overview', label: '직원 현황', icon: UsersRound, view: { name: 'staff-overview' }, match: ['staff-overview'] },
      { key: 'family-birthdays', label: '직원 생일 복지', icon: Cake, view: { name: 'family-birthdays' }, match: ['family-birthdays'] },
      { key: 'shared-schedule', label: '공유 일정 (전 직원)', icon: Share2, view: { name: 'shared-schedule' }, match: ['shared-schedule'] },
      { key: 'staff-manage', label: '직원관리(간편)', icon: UserRound, view: { name: 'staff-manage' }, match: ['staff-manage', 'staff-login'] },
      { key: 'staff-team', label: '직원 / 팀 관리', icon: UsersRound, view: { name: 'staff-team' }, match: ['staff-team'] },
      { key: 'announcements', label: '공지사항 관리', icon: Megaphone, view: { name: 'announcements' }, match: ['announcements'] },
      { key: 'registration-admin', label: '고객등록 관리', icon: ShieldCheck, view: { name: 'registration-admin' }, match: ['registration-admin'] },
      { key: 'perf-coaching', label: '실적 미달 관리', icon: BarChart3, view: { name: 'perf-coaching' }, match: ['perf-coaching'] },
      { key: 'approvals', label: '승인 센터', icon: ShieldCheck, view: { name: 'approvals' }, match: ['approvals'] },
      { key: 'security-center', label: '보안 모듈 학습', icon: Radar, view: { name: 'security-center' }, match: ['security-center'] },
      { key: 'config-status', label: '서버 설정 상태', icon: Settings, view: { name: 'config-status' }, match: ['config-status'] },
      // 출퇴근·공지사항은 상단 '자주 쓰는 메뉴'로 이동(2026-11). 본인용 인사정보/비밀번호는 여기 유지.
      { key: 'my-birthday', label: '내 인사 정보', icon: ClipboardListIcon, action: 'birthday-gate' },
      { key: 'my-password', label: '비밀번호 변경', icon: KeyRound, action: 'password-gate' }
    ]
  },
  {
    label: '개발 · 자동화',
    collapsible: true,
    items: [
      { key: 'devprompt', label: '자비스 자동개발', icon: Terminal, view: { name: 'devprompt' }, match: ['devprompt'] },
      { key: 'devos', label: '개발 OS', icon: Cpu, view: { name: 'devos' }, match: ['devos'] },
      { key: 'autopilot', label: '오토파일럿', icon: Rocket, view: { name: 'autopilot' }, match: ['autopilot'] },
      { key: 'app-builder', label: '범용 앱 빌더', icon: Boxes, view: { name: 'app-builder' }, match: ['app-builder'] },
      { key: 'workers', label: 'AI 워커', icon: Users, view: { name: 'workers' }, match: ['workers', 'worker'] },
      { key: 'backlog', label: '제품 백로그', icon: ClipboardList, view: { name: 'backlog' }, match: ['backlog'] },
      { key: 'projects', label: '프로젝트', icon: FolderKanban, view: { name: 'projects' }, match: ['projects'] },
      { key: 'remote-runner', label: '원격 작업 수신', icon: Server, view: { name: 'remote-runner' }, match: ['remote-runner'] }
    ]
  },
  {
    label: '운영 · 기타',
    collapsible: true,
    items: [
      { key: 'pm', label: 'PM 플래너', icon: KanbanSquare, view: { name: 'pm' }, match: ['pm'] },
      { key: 'cto', label: 'CTO 룸', icon: Gauge, view: { name: 'cto' }, match: ['cto'] },
      { key: 'qa', label: 'QA 센터', icon: ClipboardCheck, view: { name: 'qa' }, match: ['qa'] },
      { key: 'release', label: '릴리즈 센터', icon: PackageCheck, view: { name: 'release' }, match: ['release'] },
      { key: 'devops', label: 'DevOps 센터', icon: Server, view: { name: 'devops' }, match: ['devops'] }
    ]
  }
]

/**
 * Simplified, staff-facing menu (직원 모드). Maps to the same existing routes as
 * CEO mode with friendlier labels — no new pages, no permission blocking. The
 * 자비스 button below the nav is available in both modes.
 */
const STAFF_NAV: NavItem[] = [
  { key: 'home', label: '홈', icon: Home, view: { name: 'staff-home' }, match: ['staff-home'] },
  // 자주 쓰는 메뉴(상단 고정) — menuTiers.TOP_MENU_KEYS 순서.
  { key: 'attendance', label: '출퇴근', icon: Clock, view: { name: 'attendance' }, match: ['attendance'] },
  { key: 'schedule', label: '오늘 일정', icon: CalendarDays, view: { name: 'schedule' }, match: ['schedule'] },
  { key: 'customer', label: '고객', icon: UserRound, view: { name: 'customer' }, match: ['customer'] },
  { key: 'family-caregiver', label: '가족 간병인 접수', icon: HeartHandshake, view: { name: 'family-caregiver' }, match: ['family-caregiver'] },
  { key: 'bojang114', label: '한장보험료 비교', icon: ExternalLink, href: 'https://samsung.bojang114.com/index.html' },
  { key: 'performance', label: '실적', icon: BarChart3, view: { name: 'performance' }, match: ['performance'] },
  { key: 'notice', label: '공지사항', icon: Megaphone, view: { name: 'notice' }, match: ['notice'] }, { key: 'notification-settings', label: '알림 설정', icon: Bell, view: { name: 'notification-settings' }, match: ['notification-settings'] },
  { key: 'health-record', label: '고객 건강기록 조회', icon: HeartPulse, view: { name: 'health-record' }, match: ['health-record'] },
  { key: 'claim-finder', label: '보험금 발굴', icon: FileSearch, view: { name: 'claim-finder' }, match: ['claim-finder'] },
  { key: 'sales-recruiting', label: '영업·리쿠르팅 리스트', icon: ListChecks, view: { name: 'sales-recruiting' }, match: ['sales-recruiting'] },
  // 이하 베타(renderItem에서 BETA 뱃지).
  { key: 'birthdays', label: '생일 챙기기', icon: Cake, view: { name: 'birthdays' }, match: ['birthdays'] },
  { key: 'referrals', label: '소개 영업', icon: UserPlus, view: { name: 'referrals' }, match: ['referrals'] }, { key: 'policy-cover', label: '증권 표지 만들기', icon: FileHeart, view: { name: 'policy-cover' }, match: ['policy-cover'] },
  { key: 'today-contacts', label: '오늘의 접촉', icon: PhoneCall, view: { name: 'today-contacts' }, match: ['today-contacts'] },
  { key: 'plan-request', label: '설계 요청서', icon: FileSignature, view: { name: 'plan-request' }, match: ['plan-request'] },
  { key: 'sales-activity', label: '영업활동', icon: ActivityIcon, view: { name: 'sales-activity' }, match: ['sales-activity'] },
  { key: 'salary', label: '급여 계산기', icon: Calculator, view: { name: 'salary' }, match: ['salary'] },
  { key: 'stats-report', label: '통계 리포트', icon: TrendingUp, view: { name: 'stats-report' }, match: ['stats-report'] },
  { key: 'consultation', label: '상담', icon: ClipboardListIcon, view: { name: 'consultation' }, match: ['consultation'] },
  { key: 'manager-contacts', label: '매니저 연락처 (엑셀 등록)', icon: UsersRound, view: { name: 'manager-contacts' }, match: ['manager-contacts'] },
  { key: 'insurance-analysis', label: '보험분석', icon: FileSearch, view: { name: 'insurance-analysis' }, match: ['insurance-analysis'] },
  { key: 'coverage-analysis', label: '보장분석 정리', icon: ClipboardCheck, view: { name: 'coverage-analysis' }, match: ['coverage-analysis'] },
  { key: 'hospital-coverage', label: '가입제안서 담보 정리', icon: FileSpreadsheet, view: { name: 'hospital-coverage' }, match: ['hospital-coverage'] },
  { key: 'claim-assistant', label: '보험금 청구비서', icon: ReceiptText, view: { name: 'claim-assistant' }, match: ['claim-assistant'] },
  { key: 'exemptions', label: '면책기간 알람', icon: Hourglass, view: { name: 'exemptions' }, match: ['exemptions'] },
  { key: 'wiki', label: '보험 백과사전', icon: BookOpen, view: { name: 'wiki' }, match: ['wiki'] },
  { key: 'content-studio', label: 'AI 콘텐츠 스튜디오', icon: Clapperboard, view: { name: 'content-studio' }, match: ['content-studio'] },
  { key: 'knowledge', label: '자료 브리핑', icon: BookMarked, view: { name: 'knowledge' }, match: ['knowledge'] },
  { key: 'underwriting', label: '인수 가이드', icon: Stethoscope, view: { name: 'underwriting' }, match: ['underwriting'] },
  { key: 'pre-underwriting', label: 'AI 사전심사', icon: ShieldQuestion, view: { name: 'pre-underwriting' }, match: ['pre-underwriting'] },
  { key: 'disease-exceptions', label: '유병자 예외질환', icon: HeartPulse, view: { name: 'disease-exceptions' }, match: ['disease-exceptions'] },
  { key: 'leads', label: 'DB 배정', icon: ListChecks, view: { name: 'leads' }, match: ['leads'] },
  { key: 'contacts', label: '매니저 연락처', icon: Phone, view: { name: 'contacts' }, match: ['contacts'] },
  { key: 'files', label: '자료실', icon: FolderOpen, view: { name: 'files' }, match: ['files'] },
  { key: 'a4-print', label: '서류 A4 인쇄', icon: Printer, view: { name: 'a4-print' }, match: ['a4-print'] },
  { key: 'policy-vault', label: '증권 보관함', icon: ShieldCheck, view: { name: 'policy-vault' }, match: ['policy-vault'] },
  { key: 'referral-board', label: '소개 보드', icon: HeartHandshake, view: { name: 'referral-board' }, match: ['referral-board'] },
  { key: 'memo', label: '메모장', icon: StickyNote, view: { name: 'memo' }, match: ['memo'] },
  { key: 'content-board', label: '콘텐츠 보드', icon: Clapperboard, view: { name: 'content-board' }, match: ['content-board'] },
  { key: 'ai-team-guide', label: 'AI 드림팀 가이드', icon: Bot, view: { name: 'ai-team-guide' }, match: ['ai-team-guide'] },
  { key: 'app-install', label: '앱 설치·배포', icon: Download, view: { name: 'app-install' }, match: ['app-install'] },
  { key: 'my-birthday', label: '내 인사 정보', icon: ClipboardListIcon, action: 'birthday-gate' },
  { key: 'my-password', label: '비밀번호 변경', icon: KeyRound, action: 'password-gate' }
]

/**
 * Staff commercial-MVP menu (FC / 팀장). Maps to the same existing routes with a
 * clean, company-app feel. Team leaders additionally get 팀 현황. Developer /
 * release / deployment / admin menus are NOT included here — they stay owner/admin
 * only. Every route is still access-guarded in the Router.
 */
const STAFF_NAV_MVP: NavItem[] = [
  { key: 'home', label: '홈', icon: Home, view: { name: 'staff-home' }, match: ['staff-home'] },
  // 자주 쓰는 메뉴(상단 고정) — menuTiers.TOP_MENU_KEYS 순서.
  { key: 'attendance', label: '출퇴근', icon: Clock, view: { name: 'attendance' }, match: ['attendance'] },
  { key: 'schedule', label: '일정관리', icon: CalendarDays, view: { name: 'schedule' }, match: ['schedule'] },
  { key: 'customer', label: '고객관리', icon: UserRound, view: { name: 'customer' }, match: ['customer'] },
  { key: 'family-caregiver', label: '가족 간병인 접수', icon: HeartHandshake, view: { name: 'family-caregiver' }, match: ['family-caregiver'] },
  { key: 'bojang114', label: '한장보험료 비교', icon: ExternalLink, href: 'https://samsung.bojang114.com/index.html' },
  { key: 'performance', label: '매출현황', icon: BarChart3, view: { name: 'performance' }, match: ['performance'] },
  { key: 'notice', label: '공지사항', icon: Megaphone, view: { name: 'notice' }, match: ['notice'] }, { key: 'notification-settings', label: '알림 설정', icon: Bell, view: { name: 'notification-settings' }, match: ['notification-settings'] },
  { key: 'health-record', label: '고객 건강기록 조회', icon: HeartPulse, view: { name: 'health-record' }, match: ['health-record'] },
  { key: 'claim-finder', label: '보험금 발굴', icon: FileSearch, view: { name: 'claim-finder' }, match: ['claim-finder'] },
  { key: 'sales-recruiting', label: '영업·리쿠르팅 리스트', icon: ListChecks, view: { name: 'sales-recruiting' }, match: ['sales-recruiting'] },
  // 이하 베타(renderItem에서 BETA 뱃지).
  { key: 'birthdays', label: '생일 챙기기', icon: Cake, view: { name: 'birthdays' }, match: ['birthdays'] },
  { key: 'referrals', label: '소개 영업', icon: UserPlus, view: { name: 'referrals' }, match: ['referrals'] }, { key: 'policy-cover', label: '증권 표지 만들기', icon: FileHeart, view: { name: 'policy-cover' }, match: ['policy-cover'] },
  { key: 'today-contacts', label: '오늘의 접촉', icon: PhoneCall, view: { name: 'today-contacts' }, match: ['today-contacts'] },
  { key: 'plan-request', label: '설계 요청서', icon: FileSignature, view: { name: 'plan-request' }, match: ['plan-request'] },
  { key: 'consultation', label: '상담기록', icon: ClipboardListIcon, view: { name: 'consultation' }, match: ['consultation'] },
  { key: 'insurance-analysis', label: '보험분석', icon: FileSearch, view: { name: 'insurance-analysis' }, match: ['insurance-analysis'] },
  { key: 'coverage-analysis', label: '보장분석 정리', icon: ClipboardCheck, view: { name: 'coverage-analysis' }, match: ['coverage-analysis'] },
  { key: 'hospital-coverage', label: '가입제안서 담보 정리', icon: FileSpreadsheet, view: { name: 'hospital-coverage' }, match: ['hospital-coverage'] },
  { key: 'claim-assistant', label: '보험금 청구비서', icon: ReceiptText, view: { name: 'claim-assistant' }, match: ['claim-assistant'] },
  { key: 'exemptions', label: '면책기간 알람', icon: Hourglass, view: { name: 'exemptions' }, match: ['exemptions'] },
  { key: 'wiki', label: '보험 백과사전', icon: BookOpen, view: { name: 'wiki' }, match: ['wiki'] },
  { key: 'content-studio', label: 'AI 콘텐츠 스튜디오', icon: Clapperboard, view: { name: 'content-studio' }, match: ['content-studio'] },
  { key: 'knowledge', label: '자료 브리핑', icon: BookMarked, view: { name: 'knowledge' }, match: ['knowledge'] },
  { key: 'underwriting', label: '인수 가이드', icon: Stethoscope, view: { name: 'underwriting' }, match: ['underwriting'] },
  { key: 'pre-underwriting', label: 'AI 사전심사', icon: ShieldQuestion, view: { name: 'pre-underwriting' }, match: ['pre-underwriting'] },
  { key: 'disease-exceptions', label: '유병자 예외질환', icon: HeartPulse, view: { name: 'disease-exceptions' }, match: ['disease-exceptions'] },
  { key: 'leads', label: 'DB 배정', icon: ListChecks, view: { name: 'leads' }, match: ['leads'] },
  { key: 'contacts', label: '매니저 연락처', icon: Phone, view: { name: 'contacts' }, match: ['contacts'] },
  { key: 'files', label: '자료실', icon: FolderOpen, view: { name: 'files' }, match: ['files'] },
  { key: 'a4-print', label: '서류 A4 인쇄', icon: Printer, view: { name: 'a4-print' }, match: ['a4-print'] },
  { key: 'policy-vault', label: '증권 보관함', icon: ShieldCheck, view: { name: 'policy-vault' }, match: ['policy-vault'] },
  { key: 'referral-board', label: '소개 보드', icon: HeartHandshake, view: { name: 'referral-board' }, match: ['referral-board'] },
  { key: 'memo', label: '메모장', icon: StickyNote, view: { name: 'memo' }, match: ['memo'] },
  { key: 'content-board', label: '콘텐츠 보드', icon: Clapperboard, view: { name: 'content-board' }, match: ['content-board'] },
  { key: 'ai-team-guide', label: 'AI 드림팀 가이드', icon: Bot, view: { name: 'ai-team-guide' }, match: ['ai-team-guide'] },
  { key: 'app-install', label: '앱 설치·배포', icon: Download, view: { name: 'app-install' }, match: ['app-install'] },
  { key: 'salary', label: '급여 계산기', icon: Calculator, view: { name: 'salary' }, match: ['salary'] },
  { key: 'stats-report', label: '통계 리포트', icon: TrendingUp, view: { name: 'stats-report' }, match: ['stats-report'] },
  { key: 'my-birthday', label: '내 인사 정보', icon: ClipboardListIcon, action: 'birthday-gate' },
  { key: 'my-password', label: '비밀번호 변경', icon: KeyRound, action: 'password-gate' }
]

// 메뉴 표시 목록: 요청한 항목만 한 묶음('메뉴')에 넣는다. 나머지는 숨김(화면 자체는 유지).
const JARVIS_NAV_LIST: NavItem[] = JARVIS_UI_VISIBLE ? [{ key: 'jarvis', label: '자비스', icon: Bot, action: 'jarvis' }] : []
const ALL_NAV_ITEMS: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), ...JARVIS_NAV_LIST]
/** 메뉴 묶음 + (켜져 있으면) 자비스. 모든 사이드바 변형이 같은 묶음을 쓴다. */
const HUB_NAV: NavItem[] = [...HUB_MENU_ITEMS, ...pickVisibleMenuItems(JARVIS_NAV_LIST)]
const VISIBLE_NAV_GROUPS: NavGroup[] = [
  // 고객등록 칸: 총무·대표·관리자는 상황판(처리), FC·팀장은 본인 등록 현황(읽기 전용).
  { label: '고객등록', items: [{ key: 'backoffice-desk', label: '고객등록 현황', icon: ClipboardCheck, view: { name: 'backoffice-desk' }, match: ['backoffice-desk'] }] },
  // 메뉴 = 묶음(허브) 9~11개. 묶음 안 화면은 화면 위 탭 줄로 오간다 (빠른 실행은 '홈' 묶음 안).
  { label: '메뉴', items: HUB_NAV },
  // 나머지 메뉴는 접힌 '전체 메뉴' 칸 안에 (누르면 펼쳐진다)
  { label: '전체 메뉴', collapsible: true, items: pickHiddenMenuItems(ALL_NAV_ITEMS) }
]

/** '전체 메뉴' 칸 제목 버튼 (직원 모드용). */
function MoreMenuToggle({ open, onToggle }: { open: boolean; onToggle: () => void }): JSX.Element {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="mt-1 flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs font-bold text-slate-600 hover:bg-slate-50"
    >
      <span>전체 메뉴</span>
      <span aria-hidden>{open ? '▾' : '▸'}</span>
    </button>
  )
}

const MODE_LABEL: Record<AppMode, string> = { ceo: '대표 모드', staff: '직원 모드' }

// 임시 숨김(2026-11, 대표 지시) — 화면에서만 치우고 코드는 남겨둔다. 다시 켜려면 true로.
const SHOW_SIDEBAR_JARVIS_BUTTON = false // 사이드바 하단 '자비스 열기' 버튼
const SHOW_DEV_ROLE_SWITCH = false // '역할 전환 (개발용)' 데모 계정 전환

export default function Sidebar(): JSX.Element {
  const { route, navigate } = useNavigation()
  const { mode, setMode } = useAppMode()
  const { session, logout, switchUser } = useSession()
  const admin = isAdminRole(session.role)
  // 총무비서도 관리자형(그룹) 메뉴를 보되, 개별 항목은 canAccessRoute 로 다시 걸러
  // 막힌 화면(CEO 대시보드·직원/팀 관리·개발도구)은 숨긴다.
  const showAdminMenu = canSeeAdminMenu(session.role)

  // Advanced/admin groups start collapsed to keep the main menu clean; a group
  // still auto-expands when the active route lives inside it (see render below).
  const [staffMoreOpen, setStaffMoreOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    for (const g of [...NAV_GROUPS, ...VISIBLE_NAV_GROUPS]) if (g.collapsible) init[g.label] = true
    return init
  })

  // Switching mode never blocks a route; but if the current view is not in the
  // staff menu, land the user on the staff home so the sidebar stays coherent.
  const switchMode = (next: AppMode): void => {
    setMode(next)
    if (next === 'staff' && !STAFF_NAV.some((item) => item.match?.includes(route.name))) {
      navigate({ name: 'staff-home' })
    }
  }

  // Menu for a non-admin role (FC / 팀장) — 팀 현황 라우트 제거로 역할별 차이 없음.
  // 직원 모드 메뉴도 같은 표시 목록(자비스 포함)을 쓴다.
  const staffNav: NavItem[] = HUB_NAV
  // 예전에 [맨 위로] 고정해 둔 개별 메뉴(고객·일정 등)도 계속 맨 위에 보이도록 고정 후보에 넣는다.
  const legacyPinPool: NavItem[] = pickVisibleMenuItems([...STAFF_NAV_MVP, ...STAFF_NAV, ...ALL_NAV_ITEMS])

  // NEW 뱃지: 2번째 방문 직후 리렌더 없이도 뱃지가 바로 사라지도록 구독한다.
  const [, bumpNewFeatures] = useState(0)
  useEffect(() => subscribeNewFeatures(() => bumpNewFeatures((v) => v + 1)), [])

  // 회원별 메뉴 순서·숨김 (기기별) — 모바일 전체 메뉴 편집과 같은 원칙.
  const [editNav, setEditNav] = useState(false)
  const [navPrefs, setNavPrefs] = useState(() => loadSidebarPrefs())
  useEffect(() => subscribeSidebarPrefs(() => setNavPrefs(loadSidebarPrefs())), [])

  const renderItem = ({ key, label, icon: Icon, view, match, href, action }: NavItem): JSX.Element => {
    const active = match?.includes(route.name) ?? false
    return (
      <button
        key={key}
        type="button"
        disabled={editNav}
        onClick={() => {
          if (action === 'birthday-gate') openFamilyBirthdayGate()
          else if (action === 'password-gate') openPasswordGate()
          else if (action === 'jarvis') jarvisService.open()
          else if (href) window.open(href, '_blank', 'noopener')
          else {
            const target = menuItemView(session.role, { key, view })
            if (target) navigate(target)
          }
        }}
        className={[
          'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition',
          active
            ? 'bg-gradient-to-r from-blue-600 to-indigo-600 font-semibold text-white shadow-sm shadow-indigo-500/30'
            : 'font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-100'
        ].join(' ')}
      >
        <Icon className={['h-4 w-4 shrink-0', active ? 'text-white' : 'text-slate-500'].join(' ')} />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        {view && isNewFeature(view.name) ? (
          <span className="shrink-0 rounded-full bg-[#e6c877] px-1.5 py-0.5 text-[9px] font-bold leading-none text-[#0e1e3a]">
            NEW
          </span>
        ) : null}
      </button>
    )
  }

  /**
   * 섹션(사이드바 변형·그룹)별로 저장된 순서·숨김을 적용해 목록을 그린다.
   * 편집 모드에서는 숨긴 항목도 흐리게 보여 ↑↓ 이동·숨김/복구 버튼을 단다.
   */
  const renderList = (section: string, items: NavItem[]): JSX.Element[] => {
    const ordered = orderSidebarItems(
      section,
      items.filter((it) => !navPrefs.pinned.includes(it.key) && menuItemAllowed(session.role, it)),
      navPrefs
    )
    const visible = editNav ? ordered : ordered.filter((it) => !isSidebarItemHidden(section, it.key, navPrefs))
    const orderedKeys = ordered.map((it) => it.key)
    const ctrl =
      'flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-500 transition hover:text-slate-200 disabled:opacity-30'
    return visible.map((item, i) => {
      if (!editNav) return renderItem(item)
      const hidden = isSidebarItemHidden(section, item.key, navPrefs)
      // 편집 모드: 한 줄에 이름 + 조작 버튼. 편집 중에는 사이드바를 넓혀(아래 aside width)
      // 긴 이름도 잘리지 않게 하고, flex-1 이름이 남는 폭을 모두 가져간다.
      return (
        <div key={item.key} className={['flex items-center gap-0.5', hidden ? 'opacity-45' : ''].join(' ')}>
          <div className="min-w-0 flex-1">{renderItem(item)}</div>
          <button type="button" onClick={() => pinSidebarItemTop(item.key)} className={ctrl} title="맨 위로" aria-label={`${item.label} 맨 위로`}>
            <ArrowUpToLine className="h-3.5 w-3.5" />
          </button>
          <button type="button" disabled={i === 0} onClick={() => moveSidebarItem(section, orderedKeys, item.key, -1)} className={ctrl} aria-label={`${item.label} 위로`}>
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={i === visible.length - 1}
            onClick={() => moveSidebarItem(section, orderedKeys, item.key, 1)}
            className={ctrl}
            aria-label={`${item.label} 아래로`}
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => toggleSidebarItemHidden(section, item.key)}
            className={[ctrl, hidden ? 'text-[#c6982f]' : ''].join(' ')}
            aria-label={hidden ? `${item.label} 다시 보이기` : `${item.label} 숨기기`}
          >
            {hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          </button>
        </div>
      )
    })
  }
  /** [맨 위로]로 고정한 항목 — 메뉴 맨 위에 순서대로 (전체 메뉴에 있던 것도 끌어올린다). */
  const renderPinned = (pool: NavItem[]): JSX.Element | null => {
    const byKey = new Map(pool.filter((it) => menuItemAllowed(session.role, it)).map((it) => [it.key, it]))
    const items = navPrefs.pinned.map((k) => byKey.get(k)).filter((it): it is NavItem => Boolean(it))
    if (items.length === 0) return null
    const ctrl =
      'flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-950 text-slate-500 transition hover:text-slate-200 disabled:opacity-30'
    return (
      <div className="mb-2 space-y-1 border-b border-slate-800 pb-2">
        <div className="px-3 pb-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#c6982f]">자주 쓰는 메뉴</div>
        {items.map((item, i) =>
          !editNav ? (
            renderItem(item)
          ) : (
            <div key={item.key} className="flex items-center gap-1">
              <div className="min-w-0 flex-1">{renderItem(item)}</div>
              <button type="button" disabled={i === 0} onClick={() => movePinnedSidebarItem(item.key, -1)} className={ctrl} aria-label={`${item.label} 위로`}>
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button type="button" disabled={i === items.length - 1} onClick={() => movePinnedSidebarItem(item.key, 1)} className={ctrl} aria-label={`${item.label} 아래로`}>
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => unpinSidebarItem(item.key)} className={ctrl} title="고정 해제" aria-label={`${item.label} 고정 해제`}>
                <PinOff className="h-3.5 w-3.5" />
              </button>
            </div>
          )
        )}
      </div>
    )
  }


  return (
    <aside className={['flex flex-col border-r border-slate-800 bg-white shadow-sm transition-[width] duration-200', editNav ? 'w-80' : 'w-64'].join(' ')}>
      <div className="flex items-center border-b border-slate-800 px-5 py-5">
        <BrandLogo markClassName="h-9" wordmarkClassName="text-lg" showTagline onClick={() => navigate({ name: 'staff-home' })} />
      </div>

      {/* CEO / Staff mode switch — owner/admin only */}
      {admin ? (
        <div className="px-3 pt-3">
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
            {(['ceo', 'staff'] as AppMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => switchMode(m)}
                aria-pressed={mode === m}
                className={[
                  'rounded-lg px-2 py-1.5 text-xs font-semibold transition',
                  mode === m
                    ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                    : 'text-slate-500 hover:text-slate-200'
                ].join(' ')}
              >
                {MODE_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <nav className="flex-1 overflow-y-auto px-3 py-4">
        {/* 메뉴 편집 — 순서 ↑↓·숨김을 내 기기에 저장 (모바일 전체 메뉴와 동일 원칙) */}
        <div className="mb-2 flex items-center justify-end gap-1">
          {editNav ? (
            <button
              type="button"
              onClick={() => {
                if (window.confirm('사이드바 순서와 숨김을 기본값으로 되돌릴까요?')) resetSidebarPrefs()
              }}
              className="flex items-center gap-1 rounded-full border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] font-bold text-slate-400 transition hover:text-slate-200"
            >
              <RotateCcw className="h-3 w-3" /> 기본 순서
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setEditNav((v) => !v)}
            className={[
              'flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-bold transition',
              editNav ? 'bg-[#c6982f] text-[#201603]' : 'border border-slate-700 bg-slate-950 text-slate-500 hover:text-[#e6c877]'
            ].join(' ')}
            aria-label={editNav ? '메뉴 편집 완료' : '메뉴 순서 편집'}
          >
            {editNav ? <Check className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
            {editNav ? '완료' : '메뉴 편집'}
          </button>
        </div>
        {!showAdminMenu ? (
          // FC / 팀장: staff-only company menu (no developer/release/admin tools).
          <div className="space-y-1">
            {renderPinned([...staffNav, ...legacyPinPool, ...pickHiddenMenuItems(STAFF_NAV_MVP)])}
            {renderList('mvp', staffNav)}
            <MoreMenuToggle open={staffMoreOpen} onToggle={() => setStaffMoreOpen((v) => !v)} />
            {staffMoreOpen ? renderList('mvp-more', pickHiddenMenuItems(STAFF_NAV_MVP)) : null}
          </div>
        ) : admin && mode === 'staff' ? (
          <div className="space-y-1">
            {renderPinned([...HUB_NAV, ...legacyPinPool, ...pickHiddenMenuItems(STAFF_NAV)])}
            {renderList('staff', HUB_NAV)}
            <MoreMenuToggle open={staffMoreOpen} onToggle={() => setStaffMoreOpen((v) => !v)} />
            {staffMoreOpen ? renderList('staff-more', pickHiddenMenuItems(STAFF_NAV)) : null}
          </div>
        ) : (
          <div className="space-y-4">
            {renderPinned([...VISIBLE_NAV_GROUPS.flatMap((g) => g.items), ...legacyPinPool])}
            {VISIBLE_NAV_GROUPS.map((group) => {
              // 총무비서 등 역할별로 막힌 항목은 제거하고, 남는 항목이 없으면 그룹째 숨긴다.
              const items = group.items.filter((it) => menuItemAllowed(session.role, it))
              if (items.length === 0) return null
              const hasActive = items.some((it) => it.match?.includes(route.name))
              // 편집 모드에서는 접힌 그룹도 펼쳐 숨김/순서를 손볼 수 있게 한다.
              const isCollapsed = !editNav && !!group.collapsible && collapsed[group.label] && !hasActive
              return (
                <div key={group.label} className="space-y-1">
                  {group.collapsible ? (
                    <button
                      type="button"
                      onClick={() => setCollapsed((c) => ({ ...c, [group.label]: !c[group.label] }))}
                      className="flex w-full items-center justify-between rounded-lg px-3 pb-1 pt-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500 transition hover:text-slate-300"
                    >
                      <span>{group.label}</span>
                      {isCollapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                    </button>
                  ) : (
                    <div className="px-3 pb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
                      {group.label}
                    </div>
                  )}
                  {!isCollapsed ? renderList(`group:${group.label}`, items) : null}
                </div>
              )
            })}
          </div>
        )}
      </nav>

      {SHOW_SIDEBAR_JARVIS_BUTTON ? (
        <div className="border-t border-slate-800 px-3 py-3">
          <button
            type="button"
            onClick={() => jarvisService.open()}
            title="자비스 열기"
            aria-label="자비스 열기"
            className="group flex w-full items-center gap-3 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 px-3 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/30 transition hover:shadow-lg hover:shadow-indigo-500/40"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-white/20">
              <Bot className="h-4 w-4" />
            </span>
            자비스 열기
            <Sparkles className="ml-auto h-3.5 w-3.5 text-[#fcd34d]" />
          </button>
        </div>
      ) : null}

      {/* Session footer: current user + logout, plus an admin-only quick switcher */}
      <div className="border-t border-slate-800 px-3 py-3">
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-200">{session.name}</div>
            <div className="text-[10px] text-slate-500">{ROLE_LABEL[session.role]}{session.teamName ? ` · ${session.teamName}` : ''}</div>
          </div>
          <button type="button" onClick={logout} title="로그아웃" aria-label="로그아웃" className="shrink-0 rounded-lg border border-slate-700 p-1.5 text-slate-400 transition hover:text-rose-300">
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
        {admin && SHOW_DEV_ROLE_SWITCH ? (
          <div>
            <div className="mb-1 px-1 text-[9px] font-bold uppercase tracking-wider text-slate-600">역할 전환 (개발용)</div>
            <div className="flex flex-wrap gap-1">
              {DEMO_USERS.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => switchUser(u.id)}
                  className={[
                    'rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition',
                    session.id === u.id ? 'border-indigo-500/40 bg-indigo-500/20 text-indigo-300' : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:text-slate-200'
                  ].join(' ')}
                >
                  {u.name}·{ROLE_LABEL[u.role]}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="mt-2 px-1 text-[10px] text-slate-600">SJ INVEST · 보험 업무 플랫폼</div>
      </div>
    </aside>
  )
}
