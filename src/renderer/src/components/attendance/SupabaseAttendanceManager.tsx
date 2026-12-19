import { useEffect, useMemo, useState } from 'react'
import {
  LogIn,
  LogOut,
  RefreshCw,
  Loader2,
  AlertTriangle,
  Camera,
  MapPin,
  CalendarDays,
  Timer,
  ImageOff,
  Phone,
  ChevronLeft,
  ChevronRight
} from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import {
  createCheckIn,
  createCheckOut,
  getAttendanceSummary,
  getTodayWorkedDuration,
  listAttendanceRecords,
  listMyTodayAttendance,
  saveAddress,
  type AttendanceDataMode,
  type AttendanceWithStaff
} from '@renderer/services/commercial/attendanceService'
import {
  ATTENDANCE_STATUS_LABEL,
  ATTENDANCE_TYPE_LABEL,
  validateAttendanceInput,
  type AttendanceInput
} from '@renderer/services/commercial/attendanceValidation'
import { isAdminRole } from '@renderer/navigation/roleAccess'
import AttendanceCamera, { reverseGeocode, type CapturedAttendancePhoto } from './AttendanceCamera'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { feeLabel, lateFeeFor } from '@renderer/services/commercial/attendanceLate'
import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { listApprovedJikchulStaffIds, listPausedStaff, type PausedStaff } from '@renderer/services/commercial/attendanceExtraService'
import { JikchulSubmitCard, AttendanceManageCard } from './AttendanceExtrasPanel'

/** 활성 직원(설계사·팀장) 프로필 — 미출근 계산용. 관리자/팀장 패널에서만 사용. */
interface StaffLite {
  id: string
  name: string
  teamId?: string
  phone?: string
}
async function listActiveStaff(): Promise<StaffLite[]> {
  try {
    await initSupabaseClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = getSupabaseClient() as any
    if (!client) return []
    const { data } = await client.from('profiles').select('id, name, team_id, role, status, phone').eq('status', 'active').in('role', ['fc', 'team-leader'])
    return ((data as { id: string; name: string; team_id: string | null; phone: string | null }[]) ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      teamId: p.team_id ?? undefined,
      phone: p.phone ?? undefined
    }))
  } catch {
    return []
  }
}

/** 비활동(inactive) 직원 id 집합 — 출퇴근 명단·기록에서 숨기기 위함. */
async function listInactiveStaffIds(): Promise<Set<string>> {
  try {
    await initSupabaseClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = getSupabaseClient() as any
    if (!client) return new Set()
    const { data } = await client.from('profiles').select('id, status').neq('status', 'active')
    return new Set(((data as { id: string }[]) ?? []).map((p) => p.id).filter(Boolean))
  } catch {
    return new Set()
  }
}

/** 로그인 계정이 비활성/차단된 직원의 profile_id 집합 — 출퇴근 명단·기록에서 숨김.
 *  (직원 비활성화는 staff_login_accounts.status 만 바꾸고 profiles.status 는 active 로 남아
 *   출근 현황에 계속 뜨던 문제를 막기 위해, 로그인 비활성 계정도 함께 숨긴다.) */
async function listLoginInactiveProfileIds(): Promise<Set<string>> {
  try {
    await initSupabaseClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = getSupabaseClient() as any
    if (!client) return new Set()
    const { data } = await client.from('staff_login_accounts').select('profile_id, status').in('status', ['inactive', 'blocked'])
    return new Set(((data as { profile_id: string | null }[]) ?? []).map((r) => r.profile_id).filter(Boolean) as string[])
  } catch {
    return new Set()
  }
}

/** Tables whose changes should live-refresh this screen (stable ref for the hook). */
const RT_TABLES = ['attendance_records', 'profiles']

/** 로컬 타임존 기준 YYYY-MM-DD (date input 값과 동일 포맷). */
function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}
function shiftDateKey(key: string, days: number): string {
  const d = parseDateKey(key)
  d.setDate(d.getDate() + days)
  return toDateKey(d)
}

/**
 * 출퇴근 (Supabase-connected). Check-in/out saves to attendance_records (Supabase
 * when configured + logged in, else local-mock). RLS enforces access; role guidance
 * + client filters are UX only. On check-in/out the staff takes a photo whose GPS +
 * time are burned in as a watermark (see AttendanceCamera); the watermarked JPEG data
 * URL travels as photoDataUrl and the thumbnail is shown in the record list. Raw photo
 * bytes are never logged.
 *
 * Colors: this app remaps the `slate` scale to a BRIGHT theme (bg-white/bg-slate-950
 * are light surfaces; text-slate-100/300/500 are dark, readable text). The premium
 * hero uses explicit hex so it is reliably a dark navy→indigo banner with white text.
 */
export default function SupabaseAttendanceManager(): JSX.Element {
  const { session } = useSession()
  const [records, setRecords] = useState<AttendanceWithStaff[]>([])
  const [myToday, setMyToday] = useState<AttendanceWithStaff[]>([])
  const [mode, setMode] = useState<AttendanceDataMode>('local-mock')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  // 기록은 저장됐지만 사진 업로드만 실패한 경우의 안내 (조용히 사라지는 사진 방지)
  const [photoWarn, setPhotoWarn] = useState<string | undefined>()
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'checkin-dup' | 'checkout-none' | null>(null)
  const [cameraFor, setCameraFor] = useState<AttendanceInput['type'] | null>(null)
  const [now, setNow] = useState(() => new Date())
  const [staffList, setStaffList] = useState<StaffLite[]>([])
  // 현황판 조회 날짜 (관리자/팀장) — 기본 오늘, ◀▶·달력으로 지난 날짜 출근 현황 조회.
  const [boardDate, setBoardDate] = useState(() => toDateKey(new Date()))
  const [pausedList, setPausedList] = useState<PausedStaff[]>([]) // 잠시 멈춤 중인 직원
  const [jikchulIds, setJikchulIds] = useState<Set<string>>(new Set()) // boardDate 승인 직출 staff_id

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(id)
  }, [])

  const admin = isAdminRole(session.role) || session.role === 'team-leader'

  const load = async (): Promise<void> => {
    setLoading(true)
    const [allRes, myRes, staff, inactiveIds, loginInactive] = await Promise.all([
      listAttendanceRecords(),
      listMyTodayAttendance(),
      listActiveStaff(),
      listInactiveStaffIds(),
      listLoginInactiveProfileIds()
    ])
    // 숨김 대상 = 프로필 비활동 ∪ 로그인계정 비활성/차단. 둘 다 출근 명단·현황·기록에서 제외.
    const hidden = new Set<string>([...inactiveIds, ...loginInactive])
    setMode(allRes.mode)
    // 비활동/비활성 직원의 출퇴근 기록은 명단·현황·기록에서 제외(본인 기록은 유지).
    setRecords(allRes.records.filter((r) => !hidden.has(r.staffId)))
    setMyToday(myRes.records)
    setStaffList(staff.filter((s) => !hidden.has(s.id)))
    setError(allRes.ok ? undefined : allRes.error)
    setLoading(false)
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Live sync: re-load instantly when attendance changes on any device.
  useRealtimeSync(RT_TABLES, load)

  // 직출(승인)·멈춤 상태 로드 — 조회 날짜가 바뀌면 그 날짜의 승인 직출을 다시 가져온다.
  const loadExtras = async (): Promise<void> => {
    const [p, j] = await Promise.all([listPausedStaff(), listApprovedJikchulStaffIds(boardDate)])
    if (p.ok) setPausedList(p.items)
    setJikchulIds(j)
  }
  useEffect(() => {
    void loadExtras()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardDate])
  const pausedIds = useMemo(() => new Set(pausedList.map((p) => p.staffId)), [pausedList])

  const hasCheckIn = myToday.some((r) => r.type === 'check-in')
  const hasCheckOut = myToday.some((r) => r.type === 'check-out')
  const lastRecord = myToday[0]
  const worked = useMemo(() => getTodayWorkedDuration(myToday), [myToday])
  const summary = useMemo(() => getAttendanceSummary(records), [records])
  // 관리자·팀장이 아니면 내 기록만 (대표가 직원 모드일 때도 직원과 똑같이 — 서버는 대표에게 전원 기록을 준다)
  const shownRecords = useMemo(() => (admin ? records : records.filter((r) => r.staffId === session.id)), [admin, records, session.id])

  // ─── 지각·벌금 리포트 + 현황판 (조회 날짜 기준 — 기본 오늘, 지난 날짜 조회 가능) ──
  const boardObj = useMemo(() => parseDateKey(boardDate), [boardDate])
  const boardKey = boardObj.toDateString()
  const boardIsToday = boardKey === now.toDateString()
  const boardLabel = boardIsToday
    ? '오늘'
    : boardObj.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short' })
  const boardIsWeekend = boardObj.getDay() === 0 || boardObj.getDay() === 6
  const boardCheckIns = useMemo(
    () => records.filter((r) => r.type === 'check-in' && new Date(r.timestamp).toDateString() === boardKey),
    [records, boardKey]
  )
  const boardLate = useMemo(() => boardCheckIns.filter((r) => (r.lateFee ?? 0) > 0), [boardCheckIns])
  const boardFeeSum = boardLate.reduce((s, r) => s + (r.lateFee ?? 0), 0)
  const boardAbsent = useMemo(() => {
    const checked = new Set(boardCheckIns.map((r) => r.staffId))
    const scope = session.role === 'team-leader' ? staffList.filter((s) => s.teamId && s.teamId === session.teamName) : staffList
    return scope.filter((s) => !checked.has(s.id))
  }, [boardCheckIns, staffList, session.role, session.teamName])

  // ─── 출근 현황 명단 (자동 체크: 미출근→지각→근무중→퇴근 순 정렬) ────────
  type RosterState = 'absent' | 'late' | 'in' | 'out' | 'jikchul'
  const roster = useMemo(() => {
    const base = session.role === 'team-leader' ? staffList.filter((s) => s.teamId && s.teamId === session.teamName) : staffList
    const scope = base.filter((s) => !pausedIds.has(s.id)) // 멈춤 중인 직원은 출근 현황에서 제외
    const inBy = new Map(boardCheckIns.map((r) => [r.staffId, r]))
    const outBy = new Map(
      records.filter((r) => r.type === 'check-out' && new Date(r.timestamp).toDateString() === boardKey).map((r) => [r.staffId, r])
    )
    const order: Record<RosterState, number> = { absent: 0, late: 1, in: 2, jikchul: 3, out: 4 }
    return scope
      .map((s) => {
        const rin = inBy.get(s.id)
        const rout = outBy.get(s.id)
        // 출근 기록이 있으면 퇴근/지각/근무중, 없으면 승인 직출이면 '직출'(미출근 아님) 아니면 미출근.
        const state: RosterState = rin ? (rout ? 'out' : (rin.lateFee ?? 0) > 0 ? 'late' : 'in') : jikchulIds.has(s.id) ? 'jikchul' : 'absent'
        return { staff: s, rin, rout, state }
      })
      .sort((a, b) => order[a.state] - order[b.state] || a.staff.name.localeCompare(b.staff.name, 'ko'))
  }, [staffList, boardCheckIns, records, boardKey, session.role, session.teamName, pausedIds, jikchulIds])
  const monthlyFines = useMemo(() => {
    const map = new Map<string, { name: string; count: number; sum: number }>()
    for (const r of records) {
      if (r.type !== 'check-in') continue
      const fee = r.lateFee ?? 0
      if (fee <= 0) continue
      const d = new Date(r.timestamp)
      if (d.getFullYear() !== now.getFullYear() || d.getMonth() !== now.getMonth()) continue
      const cur = map.get(r.staffId) ?? { name: r.staffName || '(이름없음)', count: 0, sum: 0 }
      cur.count += 1
      cur.sum += fee
      map.set(r.staffId, cur)
    }
    return [...map.values()].sort((a, b) => b.sum - a.sum)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, now.getFullYear(), now.getMonth()])
  const myTodayLate = myToday.find((r) => r.type === 'check-in' && (r.lateFee ?? 0) > 0)

  const workState: 'before' | 'working' | 'done' = !hasCheckIn ? 'before' : hasCheckOut ? 'done' : 'working'
  const hour = now.getHours()
  const greeting = hour < 6 ? '늦은 밤이에요' : hour < 12 ? '좋은 아침이에요' : hour < 18 ? '좋은 오후예요' : '좋은 저녁이에요'
  const hh = String(hour).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')

  const buildInput = (type: AttendanceInput['type'], photo: CapturedAttendancePhoto | null): AttendanceInput => {
    const at = photo?.timestamp ? new Date(photo.timestamp) : new Date()
    const fee = type === 'check-in' ? (photo?.lateFee ?? lateFeeFor(at)) : 0
    return {
      type,
      status: type === 'check-in' && fee > 0 ? 'late' : 'normal',
      timestamp: at.toISOString(),
      photoDataUrl: photo?.dataUrl,
      watermarkText:
        photo?.watermarkText ?? `${session.name || '직원'} ${ATTENDANCE_TYPE_LABEL[type]} ${at.toLocaleString('ko-KR')}`,
      memo: memo.trim() || undefined,
      lateFee: fee,
      address: photo?.address ?? undefined
    }
  }

  const doSubmit = async (type: AttendanceInput['type'], photo: CapturedAttendancePhoto | null): Promise<void> => {
    const input = buildInput(type, photo)
    const v = validateAttendanceInput(input)
    if (!v.ok) {
      setError(v.errors[0])
      return
    }
    setBusy(true)
    const res = type === 'check-in' ? await createCheckIn(input) : await createCheckOut(input)
    setBusy(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setError(undefined)
    // 사진을 찍었는데 저장된 기록에 사진이 없으면(업로드 실패) 사용자에게 알린다 —
    // 기록 자체는 저장됐으므로 빨간 에러가 아닌 안내로.
    setPhotoWarn(
      photo?.dataUrl && res.record && !res.record.photoUrl
        ? '기록은 저장되었지만 사진 업로드가 확인되지 않았습니다. 통신 상태를 확인하고, 목록에 사진이 안 보이면 관리자에게 알려주세요.'
        : undefined
    )
    setMemo('')
    void load()
    // 속도 우선: 주소 변환(최대 6초)은 기록을 막지 않고 뒤에서 채운다.
    // (카메라 모달에서 이미 주소를 확보했으면 다시 조회할 필요 없음)
    const recordId = res.record?.id
    const coords = photo?.coords
    if (recordId && coords && !photo?.address) {
      void reverseGeocode(coords.lat, coords.lng).then(async (addr) => {
        if (!addr) return
        const saved = await saveAddress(recordId, addr)
        if (saved.ok) void load()
      })
    }
  }

  const openCamera = (type: AttendanceInput['type']): void => {
    setConfirm(null)
    setError(undefined)
    setCameraFor(type)
  }
  const onCheckIn = (): void => {
    // 순서 변경 (대표 지시): 사진 → 출근 보고 → 다짐. 다짐을 안 적으면 저장 후
    // 전체 화면 잠금(ResolutionLockGate)이 떠서 적을 때까지 앱 사용 불가.
    if (hasCheckIn) setConfirm('checkin-dup')
    else openCamera('check-in')
  }
  const onCheckOut = (): void => {
    if (!hasCheckIn) setConfirm('checkout-none')
    else openCamera('check-out')
  }

  return (
    <div className="space-y-4">
      {/* ─── 맨 위 (2026-12-18 홈과 같은 단순한 스타일): 큰 인사 + 파란 시계 카드 ─── */}
      <h2 className="px-1 text-[22px] font-extrabold leading-snug text-[#0e1e3a]">
        {session.name || '직원'}님, {greeting}
      </h2>
      {/* 관리자/팀장 — 출근 현황판 (날짜 이동 가능) + 월별 벌금 정산 — 한눈에 보이게 별도 카드 */}
      {admin ? (
          <div className="space-y-3 rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-4 text-[#0e1e3a] sm:px-5">
            {/* 조회 날짜 이동 — ◀ 이전날 / 달력 / 다음날 ▶ / 오늘 복귀 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[18px] font-extrabold text-[#0e1e3a]">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#e8f3ff]">
                  <CalendarDays className="h-4 w-4 text-[#2272eb]" />
                </span>
                출근 현황판
                {boardIsWeekend ? <span className="rounded-full bg-[#fef3c7] px-2.5 py-1 text-[12px] font-bold text-[#92400e]">주말 — 미출근 표시는 참고용</span> : null}
                <span className="rounded-full bg-[#e8f3ff] px-3 py-1 text-[13px] font-extrabold text-[#1b64da]">
                  {boardLabel} 출근 <span className="tabular-nums">{boardCheckIns.length}</span>명
                </span>
                {roster.length === 0 ? (
                  <>
                    <span className="rounded-full bg-[#fef3c7] px-3 py-1 text-[13px] font-extrabold text-[#92400e]">지각 {boardLate.length}명</span>
                    <span className="rounded-full bg-[#ffe4e6] px-3 py-1 text-[13px] font-extrabold text-[#be123c]">미출근 {boardAbsent.length}명</span>
                  </>
                ) : null}
                <span className="rounded-full bg-[#ffe4e6] px-3 py-1 text-[13px] font-extrabold text-[#be123c]">
                  벌금 <span className="tabular-nums">{feeLabel(boardFeeSum)}</span>
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setBoardDate(shiftDateKey(boardDate, -1))}
                  aria-label="이전 날짜"
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#e2e8f0] bg-white text-[#475569] hover:bg-[#f8fafc]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <input
                  type="date"
                  value={boardDate}
                  max={toDateKey(now)}
                  onChange={(e) => {
                    if (e.target.value && e.target.value <= toDateKey(now)) setBoardDate(e.target.value)
                  }}
                  className="h-9 rounded-xl border border-[#e2e8f0] bg-white px-3 text-[14px] font-bold text-[#0e1e3a] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setBoardDate(shiftDateKey(boardDate, 1))}
                  disabled={boardIsToday}
                  aria-label="다음 날짜"
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#e2e8f0] bg-white text-[#475569] hover:bg-[#f8fafc] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                {!boardIsToday ? (
                  <button
                    type="button"
                    onClick={() => setBoardDate(toDateKey(new Date()))}
                    className="h-9 rounded-xl bg-[#2272eb] px-3 text-[13px] font-bold text-white hover:bg-[#1b64da]"
                  >
                    오늘
                  </button>
                ) : null}
              </div>
            </div>

            {/* 출근 현황 — 상태별 칸으로 한눈에 (미출근·지각이 왼쪽) */}
            {roster.length > 0 ? (
              <div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  {ROSTER_GROUPS.map((g) => {
                    const people = roster.filter((r) => r.state === g.state)
                    const t = (r?: AttendanceWithStaff): string =>
                      r ? new Date(r.timestamp).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : ''
                    return (
                      <div key={g.state} className="overflow-hidden rounded-2xl border" style={{ borderColor: g.bd, background: people.length ? g.bg : '#f8fafc' }}>
                        <div className="flex items-center justify-between px-3 py-1.5" style={{ background: people.length ? g.head : '#f1f5f9' }}>
                          <span className="text-[14px] font-extrabold" style={{ color: people.length ? g.text : '#64748b' }}>
                            {g.state === 'in' && !boardIsToday ? '출근' : g.label}
                          </span>
                          <span className="text-[18px] font-extrabold tabular-nums" style={{ color: people.length ? g.text : '#94a3b8' }}>{people.length}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 p-2">
                          {people.length === 0 ? <div className="px-1 py-0.5 text-[12px] font-semibold text-[#94a3b8]">없음</div> : null}
                          {people.map(({ staff, rin, rout }) => (
                            <span
                              key={staff.id}
                              title={[staff.name, rin ? `${t(rin)} 출근` : '', rout ? `${t(rout)} 퇴근` : '', g.state === 'late' ? `벌금 ${feeLabel(rin?.lateFee ?? 0)}` : ''].filter(Boolean).join(' · ')}
                              className="inline-flex max-w-full items-center gap-1 rounded-lg bg-white px-2 py-1 shadow-[0_0_0_1px_rgba(15,23,42,0.06)]"
                            >
                              <span className="truncate text-[14px] font-bold text-[#0e1e3a]">{staff.name || '이름 미상'}</span>
                              {rin ? (
                                <span className="text-[11.5px] font-semibold tabular-nums text-[#64748b]">
                                  {shortTime(rin.timestamp)}{rout ? `→${shortTime(rout.timestamp)}` : ''}
                                </span>
                              ) : null}
                              {g.state === 'absent' && staff.phone && boardIsToday ? (
                                <a href={`tel:${staff.phone}`} aria-label={`${staff.name} 전화`} className="ml-0.5 flex h-6 w-6 items-center justify-center rounded-full bg-[#e11d48] text-white active:brightness-110">
                                  <Phone className="h-3.5 w-3.5" />
                                </a>
                              ) : null}
                            </span>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 lg:items-start">
            {/* 직출 승인/반려 + 잠시 멈춤 관리 (관리자) */}
            <AttendanceManageCard
              staff={staffList.map((s) => ({ id: s.id, name: s.name }))}
              paused={pausedList}
              onChanged={() => {
                void load()
                void loadExtras()
              }}
            />

            {monthlyFines.length > 0 ? (
              <div className="rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5">
                <div className="mb-1.5 flex items-baseline justify-between gap-2">
                  <span className="text-[14px] font-extrabold text-[#0e1e3a]">{now.getMonth() + 1}월 벌금 정산</span>
                  <span className="text-[14px] font-extrabold tabular-nums text-[#be123c]">합계 {feeLabel(monthlyFines.reduce((s, f) => s + f.sum, 0))}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {monthlyFines.map((f) => (
                    <span key={f.name} className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[13px] shadow-[0_0_0_1px_rgba(15,23,42,0.06)]">
                      <span className="font-bold text-[#0e1e3a]">{f.name || '이름 미상'}</span>
                      <span className="text-[12px] text-[#64748b]">{f.count}회</span>
                      <span className="font-bold tabular-nums text-[#be123c]">{feeLabel(f.sum)}</span>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            </div>
          </div>
        ) : null}

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
      <div className="rounded-[22px] bg-[#2272eb] p-5 text-white lg:p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-white/85">
            {now.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' })}
          </span>
          <WorkStatePill state={workState} />
        </div>
        <div className="mt-1 flex flex-wrap items-end gap-x-2">
          <span className="text-[44px] font-extrabold leading-none tabular-nums tracking-tight text-white lg:text-[36px]">
            {hh}:{mm}
          </span>
          <span className="mb-1 text-[16px] font-bold tabular-nums text-white/60">{ss}</span>
          {worked.started ? (
            <span className="mb-1 ml-auto inline-flex items-center gap-1 text-[13px] font-bold text-white">
              <Timer className="h-3.5 w-3.5" /> {worked.ended ? '오늘 근무' : '근무'} <span className="tabular-nums">{worked.label}</span>
            </span>
          ) : null}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 lg:mt-3">
          <button
            type="button"
            onClick={onCheckIn}
            disabled={busy}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white py-3 text-[15px] font-extrabold text-[#2272eb] disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />} 출근하기
          </button>
          <button
            type="button"
            onClick={onCheckOut}
            disabled={busy}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/20 py-3 text-[15px] font-extrabold text-white disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" /> 퇴근하기
          </button>
        </div>
        <div className="mt-2 flex items-center justify-center gap-1 text-[11px] font-semibold text-white/75">
          <Camera className="h-3 w-3" /> 누르면 사진을 찍어 기록해요
        </div>
      </div>

      {/* ─── Body (bright surfaces + dark text) ───────────────────────────── */}
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[13px] font-bold text-[#64748b]">오늘 기록</span>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#475569] transition hover:bg-[#f8fafc]"
          >
            <RefreshCw className="h-3 w-3" /> 새로고침
          </button>
        </div>

        {mode === 'not-configured' ? <Notice text="서버가 아직 연결되지 않아 로컬 데이터로 표시됩니다." /> : null}
        {mode === 'no-session' ? <Notice text="서버 로그인 후 출퇴근 DB를 사용할 수 있습니다." /> : null}
        {error ? (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-700">
            <AlertTriangle className="mr-1 inline h-3 w-3" />
            {error}
          </div>
        ) : null}
        {photoWarn ? (
          <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-800">
            <AlertTriangle className="mr-1 inline h-3 w-3" />
            {photoWarn}
          </div>
        ) : null}

        {/* Today snapshot */}
        <div className="mb-3 grid grid-cols-1 gap-x-6 sm:grid-cols-2 [&>*]:border-b [&>*]:border-[#f1f5f9]">
          <Field label="오늘 출근" value={hasCheckIn ? '완료' : '미출근'} tone={hasCheckIn ? 'emerald' : 'amber'} />
          <Field label="오늘 퇴근" value={hasCheckOut ? '완료' : '-'} tone={hasCheckOut ? 'emerald' : 'slate'} />
          <Field label={worked.ended ? '근무 시간' : '근무 (진행)'} value={worked.label} tone={worked.started ? 'emerald' : 'slate'} />
          <Field
            label="마지막 기록"
            value={lastRecord ? `${ATTENDANCE_TYPE_LABEL[lastRecord.type]} · ${new Date(lastRecord.timestamp).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}` : '-'}
          />
        </div>
        {myTodayLate ? (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-[13px] font-bold text-rose-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            오늘 지각 · 벌금 {feeLabel(myTodayLate.lateFee ?? 0)} (
            {new Date(myTodayLate.timestamp).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 출근)
          </div>
        ) : null}
        <div className="mb-4">
          <div className="mb-1.5 text-[13px] font-bold text-[#64748b]">오늘의 다짐</div>
          <input
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="미리 적어도 되고, 비워두면 출근 직후 다짐 입력 화면이 뜹니다 (저장 전까지 잠금)."
            className="w-full rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-[14px] text-[#0f172a] placeholder:text-[#94a3b8] focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>
        {confirm === 'checkin-dup' ? (
          <ConfirmBar text="오늘 이미 출근 기록이 있습니다. 계속하시겠습니까?" onYes={() => openCamera('check-in')} onNo={() => setConfirm(null)} />
        ) : null}
        {confirm === 'checkout-none' ? (
          <ConfirmBar text="오늘 출근 기록이 없습니다. 퇴근을 기록하시겠습니까?" onYes={() => openCamera('check-out')} onNo={() => setConfirm(null)} />
        ) : null}

        {/* 직출 보고 — 전 직원이 제출(승인되면 그날 출근 면제) */}
        <JikchulSubmitCard staffName={session.name || '직원'} onChanged={() => void loadExtras()} />

      </div>
      </div>

      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
        {/* Records — photo cards */}
        <div className="mb-3 flex items-center gap-2 text-[17px] font-extrabold text-[#0e1e3a]">
          <Camera className="h-5 w-5 text-[#2272eb]" /> 출퇴근 기록
          {!loading ? <span className="text-[14px] font-extrabold text-[#2272eb]">{shownRecords.length}</span> : null}
        </div>
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> 출퇴근 기록을 불러오는 중입니다.
          </div>
        ) : shownRecords.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-700 py-10 text-center">
            <Camera className="mx-auto mb-2 h-7 w-7 text-slate-600" />
            <div className="text-sm text-slate-300">아직 출퇴근 기록이 없습니다.</div>
            <div className="text-[11px] text-slate-500">위의 출근하기 버튼으로 사진과 함께 기록을 시작하세요.</div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {shownRecords.slice(0, 24).map((r) => (
              <RecordCard key={r.id} record={r} />
            ))}
          </div>
        )}
      </div>

      {/* Camera modal */}
      <AttendanceCamera
        open={cameraFor !== null}
        label={cameraFor === 'check-out' ? '퇴근' : '출근'}
        staffName={session.name || '직원'}
        onCapture={(photo) => {
          const type = cameraFor
          setCameraFor(null)
          if (type) void doSubmit(type, photo)
        }}
        onClose={() => setCameraFor(null)}
        onSkip={() => {
          const type = cameraFor
          setCameraFor(null)
          if (type) void doSubmit(type, null)
        }}
      />
    </div>
  )
}

/* ─── Record card with watermarked photo thumbnail ─────────────────────── */
function RecordCard({ record: r }: { record: AttendanceWithStaff }): JSX.Element {
  const isIn = r.type === 'check-in'
  const time = r.timestamp ? new Date(r.timestamp) : null
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-800 bg-white shadow-sm transition hover:shadow-md">
      <div className="relative aspect-[4/3] w-full bg-slate-950">
        {r.photoUrl ? (
          <img src={r.photoUrl} alt="출퇴근 인증 사진" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-slate-600">
            <ImageOff className="h-6 w-6" />
            <span className="text-[10px]">사진 없음</span>
          </div>
        )}
        <span
          className={[
            'absolute left-2 top-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur',
            isIn ? 'bg-emerald-600/90' : 'bg-[#0f1a2e]/85'
          ].join(' ')}
        >
          {isIn ? <LogIn className="h-3 w-3" /> : <LogOut className="h-3 w-3" />}
          {ATTENDANCE_TYPE_LABEL[r.type]}
        </span>
        {r.watermarkText ? (
          <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/50 px-2 py-0.5 text-[9px] font-medium text-white/90 backdrop-blur">
            <MapPin className="h-2.5 w-2.5" /> GPS·시간
          </span>
        ) : null}
      </div>
      <div className="p-2.5">
        <div className="flex items-center justify-between gap-1">
          <span className="truncate text-[12px] font-semibold text-slate-100">{r.staffName || '직원'}</span>
          <StatusChip label={ATTENDANCE_STATUS_LABEL[r.status]} status={r.status} />
        </div>
        <div className="mt-0.5 text-[11px] tabular-nums text-slate-500">
          {time ? time.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'}
        </div>
        {r.address ? (
          <div className="mt-1 flex items-start gap-1 text-[10px] text-slate-500">
            <MapPin className="mt-0.5 h-2.5 w-2.5 shrink-0 text-emerald-600" />
            <span className="line-clamp-2">{r.address}</span>
          </div>
        ) : null}
        {r.memo ? <div className="mt-1 truncate text-[10px] text-slate-400">{r.memo}</div> : null}
      </div>
    </div>
  )
}

function WorkStatePill({ state }: { state: 'before' | 'working' | 'done' }): JSX.Element {
  const cfg =
    state === 'working'
      ? { label: '근무 중', dot: 'bg-emerald-400' }
      : state === 'done'
        ? { label: '퇴근 완료', dot: 'bg-sky-300' }
        : { label: '출근 전', dot: 'bg-amber-400' }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-[12px] font-bold text-white">
      <span className={['h-2 w-2 rounded-full', cfg.dot, state === 'working' ? 'animate-pulse' : ''].join(' ')} />
      {cfg.label}
    </span>
  )
}

function ConfirmBar({ text, onYes, onNo }: { text: string; onYes: () => void; onNo: () => void }): JSX.Element {
  return (
    <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5">
      <p className="text-[12px] font-semibold text-amber-800">{text}</p>
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={onYes} className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700">
          <Camera className="h-3 w-3" /> 촬영 후 계속
        </button>
        <button type="button" onClick={onNo} className="rounded-lg border border-slate-800 bg-white px-3 py-1.5 text-[11px] text-slate-300 hover:bg-slate-950">
          취소
        </button>
      </div>
    </div>
  )
}
/** '08:53' 처럼 짧은 24시간 표기 — 칩에 여러 명이 한 줄로 들어가게 */
function shortTime(ts: string): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
// 출근 현황판 상태별 칸 — 미출근·지각을 왼쪽에 두어 먼저 보이게
const ROSTER_GROUPS = [
  { state: 'absent', label: '미출근', bg: '#fff1f2', bd: '#fecdd3', head: '#ffe4e6', text: '#be123c' },
  { state: 'late', label: '지각', bg: '#fffbeb', bd: '#fde68a', head: '#fef3c7', text: '#92400e' },
  { state: 'in', label: '근무중', bg: '#f0fdf4', bd: '#bbf7d0', head: '#dcfce7', text: '#166534' },
  { state: 'jikchul', label: '직출', bg: '#f5f3ff', bd: '#ddd6fe', head: '#ede9fe', text: '#5b21b6' },
  { state: 'out', label: '퇴근', bg: '#f0f9ff', bd: '#bae6fd', head: '#e0f2fe', text: '#075985' }
] as const
// 반전 slate 팔레트에 영향받지 않도록 톤별 색을 명시(고정 hex). 은은한 배경 틴트 + 또렷한 값.
const TILE_TONES = {
  emerald: { bg: '#ecfdf5', bd: '#a7f3d0', lbl: '#059669', val: '#047857' },
  indigo: { bg: '#eef2ff', bd: '#c7d2fe', lbl: '#6366f1', val: '#4338ca' },
  amber: { bg: '#fffbeb', bd: '#fcd34d', lbl: '#d97706', val: '#b45309' },
  rose: { bg: '#fff1f2', bd: '#fecdd3', lbl: '#e11d48', val: '#be123c' },
  slate: { bg: '#f8fafc', bd: '#e2e8f0', lbl: '#64748b', val: '#0f172a' }
} as const
function Field({ label, value, tone = 'slate' }: { label: string; value: string; tone?: keyof typeof TILE_TONES }): JSX.Element {
  // 홈 '오늘 할 일'과 같은 한 줄: 왼쪽 이름, 오른쪽 값(완료=파랑, 미출근=주황)
  const color = tone === 'emerald' ? '#2272eb' : tone === 'amber' ? '#b45309' : tone === 'rose' ? '#be123c' : '#0e1e3a'
  return (
    <div className="flex items-center gap-2 py-2.5">
      <span className="text-[15px] font-bold text-[#0e1e3a]">{label}</span>
      <span className="ml-auto text-[15px] font-extrabold tabular-nums" style={{ color }}>
        {value}
      </span>
    </div>
  )
}
function StatusChip({ label, status }: { label: string; status: string }): JSX.Element {
  const tone =
    status === 'normal'
      ? 'bg-emerald-50 text-emerald-700'
      : status === 'missing'
        ? 'bg-rose-50 text-rose-700'
        : 'bg-amber-50 text-amber-700'
  return <span className={['shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold', tone].join(' ')}>{label}</span>
}
function Notice({ text }: { text: string }): JSX.Element {
  return <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-800">{text}</div>
}
