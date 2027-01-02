import { useCallback, useEffect, useRef, useState } from 'react'
import { useSession } from '@renderer/navigation/SessionContext'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import { canAccessRoute, isAdminRole } from '@renderer/navigation/roleAccess'
import { listScheduleEvents, filterToday } from '@renderer/services/commercial/scheduleService'
import { listAllLeads, listMyLeads } from '@renderer/services/commercial/leadService'
import { listCardCheckLeads } from '@renderer/services/card-check/cardCheckLeadsService'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { listConsultations } from '@renderer/services/commercial/consultationService'
import { listReferrals } from '@renderer/services/commercial/referralService'
import { listContactLogs, computeContactList } from '@renderer/services/commercial/contactListService'
import { listRegistrations } from '@renderer/services/commercial/registrationService'
import { getUnreadAnnouncementCount } from '@renderer/services/commercial/announcementService'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { EMPTY_HOME_COUNTS, type HomeCounts } from './homeGrid'

/**
 * 홈 타일 실시간 숫자 배지·상단 요약 바의 건수 (2027-01-02 A안).
 *
 * - 기존 서비스만으로 "이미 화면에 있는 숫자"를 그대로 센다. 새 쿼리·스키마 없음(DB 변경 0).
 * - 한 번에 Promise.all 로 모아 부르고(타일마다 따로 부르지 않음), 접근 권한이 없는 항목은
 *   아예 호출하지 않는다. 조회 실패(null)는 0으로 떨어져 배지가 조용히 숨는다.
 * - useRealtimeSync 로 관련 표가 바뀌면 다시 읽는다(기존 화면과 같은 패턴, 45초 폴링 포함).
 */

/** 이 홈이 구독하는 표 — useRealtimeSync 는 STABLE 배열이어야 한다(모듈 상수). */
export const HOME_RT_TABLES = [
  'schedule_events',
  'leads',
  'card_check_leads',
  'customer_registrations',
  'announcements',
  'contact_logs',
  'referrals',
  'consultations',
  'customers'
]

async function safe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p
  } catch {
    return null
  }
}

export interface UseHomeCountsResult {
  /** null = 아직 첫 조회 전(요약 바는 '…' 표시). */
  counts: HomeCounts | null
}

export function useHomeCounts(): UseHomeCountsResult {
  const { session } = useSession()
  const { mode } = useAppMode()
  const [counts, setCounts] = useState<HomeCounts | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const role = session.role
  const admin = isAdminRole(role) && mode !== 'staff'
  const teamName = session.teamName
  const staffId = session.id

  const load = useCallback(async (): Promise<void> => {
    const wantSchedule = canAccessRoute(role, 'schedule')
    const wantContacts = canAccessRoute(role, 'today-contacts')
    const wantLeads = canAccessRoute(role, 'leads')
    const wantCards = canAccessRoute(role, 'card-check-leads')
    const wantReg = canAccessRoute(role, 'registration-admin')
    const wantNotice = canAccessRoute(role, 'notice')
    // 오늘의 접촉 계산도 일정 목록이 필요하다 — 두 곳 모두 필요할 때만 한 번 읽는다.
    const needEvents = wantSchedule || wantContacts
    const viewer = { role, teamId: teamName, teamName }

    const [sch, leadsRes, cardRes, regRes, unreadRes, custRes, consRes, refRes, logRes] = await Promise.all([
      needEvents ? safe(listScheduleEvents()) : Promise.resolve(null),
      wantLeads ? safe(admin ? listAllLeads() : listMyLeads()) : Promise.resolve(null),
      wantCards ? safe(listCardCheckLeads()) : Promise.resolve(null),
      wantReg ? safe(listRegistrations()) : Promise.resolve(null),
      wantNotice ? safe(getUnreadAnnouncementCount(viewer)) : Promise.resolve(null),
      wantContacts ? safe(listCustomers()) : Promise.resolve(null),
      wantContacts ? safe(listConsultations()) : Promise.resolve(null),
      wantContacts ? safe(listReferrals()) : Promise.resolve(null),
      wantContacts ? safe(listContactLogs()) : Promise.resolve(null)
    ])
    if (!alive.current) return

    const events = sch && sch.ok ? sch.events : []
    const today = filterToday(events).filter((e) => e.status !== 'cancelled')

    let todayContacts = 0
    if (wantContacts) {
      try {
        const customers = custRes && custRes.ok ? custRes.customers : []
        // 오늘의 접촉 화면과 같은 기준: Supabase 모드에선 내 고객·내 기록만.
        const myCustomers = custRes && custRes.mode === 'supabase' ? customers.filter((c) => c.ownerStaffId === staffId) : customers
        const logs = logRes && logRes.ok ? logRes.logs : []
        const logMode = logRes?.mode ?? 'local'
        const myLogs = logs.filter((l) => l.fcId === staffId || logMode !== 'supabase')
        const referrals = refRes && refRes.ok ? refRes.referrals : []
        const myReferrals = referrals.filter((r) => r.fcId === staffId || logMode !== 'supabase')
        const consultations = consRes && consRes.ok ? consRes.consultations : []
        todayContacts = computeContactList({
          customers: myCustomers,
          events,
          consultations,
          referrals: myReferrals,
          logs: myLogs,
          staffId
        }).todo.length
      } catch {
        todayContacts = 0
      }
    }

    const next: HomeCounts = {
      ...EMPTY_HOME_COUNTS,
      todayMySchedules: today.filter((e) => e.staffId === staffId).length,
      todayAllSchedules: today.length,
      uncalledLeads: leadsRes && leadsRes.ok ? leadsRes.leads.filter((l) => l.status === 'new' && !l.firstCallAt).length : 0,
      // 표가 아직 없거나(configured:false) 권한 오류면 rows [] → 0 → 배지 숨김.
      cardLeads: cardRes && cardRes.configured ? cardRes.rows.filter((r) => r.status === 'new').length : 0,
      todayContacts,
      registrationPending: regRes && regRes.ok ? regRes.items.filter((i) => i.status === 'requested').length : 0,
      unreadNotices: typeof unreadRes === 'number' && Number.isFinite(unreadRes) ? unreadRes : 0
    }
    setCounts(next)
  }, [role, admin, teamName, staffId])

  useEffect(() => {
    void load()
  }, [load])

  useRealtimeSync(HOME_RT_TABLES, () => void load())

  return { counts }
}
