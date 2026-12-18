import CommandCenterPage from '@renderer/pages/CommandCenterPage'
import { BRAND } from '@renderer/brand/brand'
import { useEffect, useState } from 'react'
import { JARVIS_UI_VISIBLE } from '@renderer/components/jarvis/jarvisVisibility'
import { Clock, Users, CalendarDays, UserRound, Bot, Sparkles, PhoneCall, ChevronRight } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import { ROLE_LABEL, isAdminRole } from '@renderer/navigation/roleAccess'
import RecentAnnouncementsWidget from '@renderer/components/home/RecentAnnouncementsWidget'
import MyTargetStatusCard from '@renderer/components/home/MyTargetStatusCard'
import { jarvisService } from '@renderer/services/jarvis/JarvisService'
import { listMyTodayAttendance, listAttendanceRecords } from '@renderer/services/commercial/attendanceService'
import { listScheduleEvents, filterToday } from '@renderer/services/commercial/scheduleService'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { listAllLeads, listMyLeads } from '@renderer/services/commercial/leadService'
import { listOverviewStaff } from '@renderer/services/commercial/staffOverviewService'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import type { View } from '@renderer/navigation/types'

/**
 * Role-aware staff home dashboard — 2026-07-13 목업 수치를 전부 실데이터로 교체.
 * FC: 내 출근/오늘 내 일정/내 고객/미콜 DB · 팀장: 팀 출근 포함 · 대표/관리자: 전체.
 * 카드를 누르면 해당 화면으로 이동. (기존 services/mvp 로컬 목업 의존 제거)
 *
 * Styling = "Direction A" (deep navy + gold, bright surfaces). NOTE: this app remaps
 * the `slate` scale to a light theme, so dark text uses text-slate-100/300/500 and
 * light surfaces use bg-white / bg-slate-950; the greeting banner uses explicit hex
 * so it stays reliably dark with white text.
 */

const RT_TABLES = ['attendance_records', 'schedule_events', 'leads']

interface DashStats {
  myAttendance: string
  myAttendanceDone: boolean
  todayMySchedules: number
  todayAllSchedules: number
  customerCount: number
  uncalledLeads: number
  presentStaff: number
  totalStaff: number
}

function hhmm(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export default function StaffMvpDashboard({ showAssistant = true }: { showAssistant?: boolean } = {}): JSX.Element {
  const { session } = useSession()
  const { navigate } = useNavigation()
  const role = session.role
  const { mode } = useAppMode()
  // 직원 모드에서는 대표도 직원과 같은 홈 — 전 직원 출근 같은 회사 숫자는 대표 모드에서만
  const admin = isAdminRole(role) && mode !== 'staff'
  const [stats, setStats] = useState<DashStats | null>(null)

  const load = async (): Promise<void> => {
    const wantRoster = admin || role === 'team-leader'
    const [myToday, sch, cust, leadsRes, staff, allAtt] = await Promise.all([
      listMyTodayAttendance(),
      listScheduleEvents(),
      listCustomers(),
      admin ? listAllLeads() : listMyLeads(),
      wantRoster ? listOverviewStaff() : Promise.resolve([]),
      wantRoster ? listAttendanceRecords() : Promise.resolve(null)
    ])
    const rin = myToday.records.find((r) => r.type === 'check-in')
    const rout = myToday.records.find((r) => r.type === 'check-out')
    const events = sch.ok ? sch.events : []
    const todayEvents = filterToday(events).filter((e) => e.status !== 'cancelled')
    // 오늘 출근 인원 (RLS: 팀장=팀, 관리자=전체) — 같은 사람 중복 출근은 1명으로.
    const todayKey = new Date().toDateString()
    const present = allAtt
      ? new Set(allAtt.records.filter((r) => r.type === 'check-in' && new Date(r.timestamp).toDateString() === todayKey).map((r) => r.staffId)).size
      : 0
    const scopedStaff =
      role === 'team-leader' ? staff.filter((s) => s.teamId && s.teamId === session.teamName) : staff.filter((s) => s.role === 'fc' || s.role === 'team-leader')
    setStats({
      myAttendance: rout ? `퇴근 ${hhmm(rout.timestamp)}` : rin ? `출근 ${hhmm(rin.timestamp)}` : '미출근',
      myAttendanceDone: Boolean(rin),
      todayMySchedules: todayEvents.filter((e) => e.staffId === session.id).length,
      todayAllSchedules: todayEvents.length,
      customerCount: cust.ok ? cust.customers.length : 0,
      uncalledLeads: leadsRes.ok ? leadsRes.leads.filter((l) => l.status === 'new' && !l.firstCallAt).length : 0,
      presentStaff: present,
      totalStaff: scopedStaff.length
    })
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, role])
  useRealtimeSync(RT_TABLES, () => void load())

  const jarvisExamples =
    role === 'owner' || role === 'admin'
      ? ['전체 조직 현황 보여줘', '오늘 일정 요약해줘', '이번 달 매출 보여줘']
      : role === 'team-leader'
        ? ['팀 실적 요약해줘', '오늘 팀 일정 알려줘', '이번 달 내 실적 알려줘']
        : ['오늘 상담 일정 보여줘', '고객 등록 도와줘', '이번 달 내 실적 알려줘']

  const go = (view: View): void => navigate(view)
  const dash = (n: number | undefined): string => (stats ? String(n ?? 0) : '…')

  return (
    <div className="space-y-4">
      {/* FC 본인 '이번달 내 실적' (목표 설정 + FC 본인일 때만 표시) */}
      <MyTargetStatusCard />
      {/* 인사 배너는 뺐다 — 홈 맨 위 '오늘 한눈에' 문장(TodayFocus)이 인사를 대신한다 (2026-12-18 UI 개편 2단계) */}
      {/* AI 비서 채팅창 — 홈에서 바로 묻고 시킨다 */}
      {showAssistant ? <CommandCenterPage compact /> : null}

      {/* 현황 숫자 + 최근 공지 — 위 '오늘 한눈에'와 같은 두 칸 배치 (2026-12-18 홈 정리).
          '직원별 상세 현황 보기'는 따로 줄을 두지 않고 현황 칸 제목 옆 링크로 합쳤다. */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 lg:gap-4">
        <section className="h-full rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a] lg:col-span-2">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-[13px] font-bold text-[#64748b]">{admin ? '오늘 회사 현황' : role === 'team-leader' ? '오늘 팀 현황' : '내 현황'}</span>
            {admin ? (
              <button type="button" onClick={() => go({ name: 'staff-overview' })} className="inline-flex items-center gap-0.5 text-[13px] font-bold text-[#2272eb]">
                직원별 상세 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          {/* Role-based summary cards — 전부 실데이터, 클릭=해당 화면 이동.
              내 일정·내 미통화 DB 는 맨 위 '오늘 한눈에'에 있어 여기서는 뺐다(대표는 전 직원 숫자라 그대로). */}
          <div className="grid grid-cols-2 gap-2.5">
            {admin ? (
              <>
                <Stat icon={<Users />} label="오늘 출근 (전 직원)" value={stats ? `${stats.presentStaff}/${stats.totalStaff}명` : '…'} tone="emerald" onClick={() => go({ name: 'attendance' })} />
                <Stat icon={<CalendarDays />} label="오늘 전체 일정" value={`${dash(stats?.todayAllSchedules)}건`} tone="indigo" onClick={() => go({ name: 'shared-schedule' })} />
                <Stat icon={<UserRound />} label="전체 고객" value={`${dash(stats?.customerCount)}명`} tone="gold" onClick={() => go({ name: 'customer' })} />
                <Stat icon={<PhoneCall />} label="미콜 DB" value={`${dash(stats?.uncalledLeads)}건`} tone={stats && stats.uncalledLeads > 0 ? 'amber' : 'emerald'} onClick={() => go({ name: 'leads' })} />
              </>
            ) : role === 'team-leader' ? (
              <>
                <Stat icon={<UserRound />} label="내 고객" value={`${dash(stats?.customerCount)}명`} tone="gold" onClick={() => go({ name: 'customer' })} />
                <Stat icon={<Users />} label="오늘 팀 출근" value={stats ? `${stats.presentStaff}${stats.totalStaff > 0 ? `/${stats.totalStaff}` : ''}명` : '…'} tone="indigo" onClick={() => go({ name: 'attendance' })} />
              </>
            ) : (
              <>
                <Stat icon={<PhoneCall />} label="내 미콜 DB" value={`${dash(stats?.uncalledLeads)}건`} tone={stats && stats.uncalledLeads > 0 ? 'amber' : 'emerald'} onClick={() => go({ name: 'leads' })} />
                <Stat icon={<UserRound />} label="내 고객" value={`${dash(stats?.customerCount)}명`} tone="gold" onClick={() => go({ name: 'customer' })} />
              </>
            )}
          </div>
        </section>
        <RecentAnnouncementsWidget />
      </div>

      {JARVIS_UI_VISIBLE ? (
      <>
      {/* Jarvis quick launch — navy premium strip */}
      <div
        className="relative overflow-hidden rounded-2xl p-4 text-white shadow-sm ring-1 ring-black/5"
        style={{ background: 'linear-gradient(120deg, #0e1e3a 0%, #1a2c50 100%)' }}
      >
        <div className="mb-2 flex items-center gap-2 text-sm font-bold text-white">
          <Bot className="h-4 w-4 text-[#e6c877]" /> 자비스 빠른 실행
        </div>
        <div className="flex flex-wrap gap-1.5">
          {jarvisExamples.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => jarvisService.open()}
              className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white ring-1 ring-white/20 transition hover:bg-white/20"
            >
              <Sparkles className="h-3 w-3 text-[#e6c877]" /> {ex}
            </button>
          ))}
        </div>
      </div>
      </>
      ) : null}
    </div>
  )
}

function Stat({
  icon,
  label,
  value,
  tone,
  onClick
}: {
  icon: JSX.Element
  label: string
  value: string
  tone?: 'emerald' | 'indigo' | 'amber' | 'gold'
  onClick?: () => void
}): JSX.Element {
  const tile =
    tone === 'emerald'
      ? 'bg-emerald-50 text-emerald-600'
      : tone === 'indigo'
        ? 'bg-indigo-50 text-indigo-600'
        : tone === 'amber'
          ? 'bg-amber-50 text-amber-600'
          : tone === 'gold'
            ? 'bg-[#f4ecd6] text-[#b0821f]'
            : 'bg-slate-950 text-slate-300'
  const val =
    tone === 'emerald'
      ? 'text-[#065f46]'
      : tone === 'indigo'
        ? 'text-[#0e1e3a]'
        : tone === 'amber'
          ? 'text-[#b45309]'
          : tone === 'gold'
            ? 'text-[#0e1e3a]'
            : 'text-[#0e1e3a]'
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-3 rounded-2xl bg-[#f8fafc] px-4 py-3 text-left text-[#0e1e3a] transition hover:bg-[#e8f3ff]"
    >
      <span className={['flex h-9 w-9 shrink-0 items-center justify-center rounded-xl [&>svg]:h-4 [&>svg]:w-4', tile].join(' ')}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-bold text-[#64748b]">{label}</span>
        <span className={['block text-[20px] font-extrabold tabular-nums leading-tight', val].join(' ')}>{value}</span>
      </span>
    </button>
  )
}
