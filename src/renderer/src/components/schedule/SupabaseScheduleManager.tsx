import { BRAND, BRAND_SHORT } from '@renderer/brand/brand'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarDays,
  Plus,
  RefreshCw,
  Loader2,
  AlertTriangle,
  X,
  ChevronLeft,
  ChevronRight,
  CalendarSearch,
  Sparkles,
  CheckCircle2,
  NotebookPen,
  UserRound,
  Search,
  MapPin,
  Pencil,
  Trash2,
  UsersRound,
  ChevronDown,
  Share2,
  MessageCircle,
  Phone
} from 'lucide-react'
import type { CustomerRecord, ScheduleAiBrief } from '@shared/commercial/models'
import { listCustomers } from '@renderer/services/commercial/customerService'
import {
  createScheduleEvent,
  listScheduleEvents,
  requestScheduleParse,
  updateScheduleEvent,
  updateScheduleStatus,
  type ParsedSchedule,
  type ScheduleWithCustomer
} from '@renderer/services/commercial/scheduleService'
import {
  buildScheduleTitle,
  SCHEDULE_TYPE_LABEL,
  SCHEDULE_TYPES,
  type ScheduleType
} from '@renderer/services/commercial/scheduleValidation'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { takeSchedulePrefill } from '@renderer/services/commercial/schedulePrefillStore'
import { deleteScheduleRecord } from '@renderer/services/commercial/recordDeleteService'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole } from '@renderer/navigation/roleAccess'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import { listOverviewStaff, type OverviewStaff } from '@renderer/services/commercial/staffOverviewService'
import { buildMeetingMessage, shareMeetingText } from '@renderer/services/share/meetingShare'
import MapNavButtons from '@renderer/components/ui/MapNavButtons'
import { PhoneLink, phoneText } from '@renderer/components/ui/PhoneLink'
import { sendMeetingAlimtalk } from '@renderer/services/alimtalk/alimtalkService'
import MonthView from './MonthView'
import { upsertScheduleEvent } from '@renderer/services/schedule/eventListState'
import { buildEventChipLabel } from '@renderer/services/schedule/eventLabel'
import WeekTimeGrid, { sundayOfKey } from './WeekTimeGrid'
import { typeStyle } from '@renderer/services/schedule/typeColors'
import { buildMonthPdf, loadKoreanFontBytes } from '@renderer/services/schedule/calendarPdf'
import koreanFontUrl from '@renderer/assets/fonts/NanumGothic-Regular.ttf?url'
import { kstDayKey } from '@renderer/services/schedule/calendarMonth'
import {
  DAY_NAMES,
  addDays,
  dayPreset,
  formatDayChip,
  formatTime12h,
  fromDateStr,
  mondayOf,
  sameDay,
  startOfDay,
  ymd
} from '@renderer/services/schedule/scheduleDateTime'
import ScheduleLeadInfo from './ScheduleLeadInfo'
import MeetingRecordSheet from './MeetingRecordSheet'
import { MeetingRecordBody } from './MeetingRecordList'
import { isMeeting, recordNoteOf } from '@renderer/services/meeting/meetingRecord'

/**
 * 일정관리 v3 — 주간 중심 + AI 한줄 등록.
 *
 *  - AI 한줄 등록: "내일 2시 김민준 2차만남 강남역" → parse-schedule이 해석 →
 *    미리보기 확인 → 등록.
 *  - 날짜 무제한: 주간 칩 + date 입력으로 몇 달 뒤든 선택.
 *  - 고객: 고객관리 목록 선택 또는 이름 직접 입력(고객관리에 없어도 등록).
 *  - 주소/장소 입력 → 카드에서 카카오맵·티맵 바로 연결 (폰 네비).
 *  - 수정: 예정 일정 = 전체 필드, 완료 일정 = 메모·주소만 (사용자 승인 범위).
 *  - 종료시간 없음: 미팅 메모 저장 순간 = 종료(status done) + AI 비서 분석.
 * RLS가 실제 접근 경계. 메모/PII는 로깅하지 않는다.
 */

const RT_TABLES = ['schedule_events']

const TYPE_BADGE: Record<string, string> = {
  ap: 'bg-violet-50 text-violet-700',
  'meeting-1': 'bg-sky-50 text-sky-700',
  'meeting-2': 'bg-teal-50 text-teal-700',
  'meeting-3': 'bg-emerald-50 text-emerald-700',
  closing: 'bg-amber-50 text-amber-700',
  delivery: 'bg-rose-50 text-rose-600',
  'intro-meeting': 'bg-orange-50 text-orange-700',
  meeting: 'bg-indigo-50 text-indigo-600',
  personal: 'bg-slate-950 text-slate-400'
}

function typeBadgeClass(type: string): string {
  return TYPE_BADGE[type] ?? 'bg-slate-950 text-slate-400'
}
function typeLabel(type: string): string {
  return (SCHEDULE_TYPE_LABEL as Record<string, string>)[type] ?? type
}

// --- 날짜 도우미 (로컬 시간 기준) — addDays·ymd·sameDay 등은 scheduleDateTime.ts ---

function hhmm(iso?: string): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const TIME_CHIPS: string[] = (() => {
  const out: string[] = []
  for (let h = 7; h <= 21; h++) {
    out.push(`${String(h).padStart(2, '0')}:00`)
    out.push(`${String(h).padStart(2, '0')}:30`)
  }
  return out
})()

/** 등록/수정 폼 상태. */
interface FormState {
  editingId: string | null
  type: ScheduleType
  customerMode: 'list' | 'manual'
  customerId: string
  manualName: string
  /** 직접 입력한 고객의 연락처 */
  manualPhone: string
  day: Date
  time: string
  location: string
  hint?: string
}

/** 등록 칸 ③ 무엇 — 처음에 보이는 자주 쓰는 유형 (나머지는 ⋯) */
const MAIN_TYPES: ScheduleType[] = ['meeting-1', 'ap', 'meeting-2', 'closing']

/** 등록 칸 칩 — 고르면 파랑, 아니면 연회색 */
function stepChip(on: boolean): string {
  return ['shrink-0 whitespace-nowrap rounded-full px-3 py-2 text-[14px] font-bold transition', on ? 'bg-[#2272eb] text-white' : 'bg-[#f1f5f9] text-[#475569]'].join(' ')
}

/** 등록 칸 한 단계 — 파란 번호 동그라미 + 이름 + 내용 */
function FormStep({ n, label, last, children }: { n: number; label: string; last?: boolean; children: React.ReactNode }): JSX.Element {
  return (
    <div className={last ? '' : 'mb-4'}>
      <div className="mb-1.5 flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#2272eb] text-[13px] font-extrabold text-white">{n}</span>
        <span className="text-[15px] font-extrabold text-[#0e1e3a]">{label}</span>
      </div>
      {children}
    </div>
  )
}

function defaultForm(day: Date): FormState {
  return {
    editingId: null,
    type: 'ap',
    customerMode: 'list',
    customerId: '',
    manualName: '',
    manualPhone: '',
    day,
    time: '10:00',
    location: '',
    hint: undefined
  }
}

/** 자동 확정 알림톡 on/off — 기기별 localStorage (기본 켬). */
const AUTO_TALK_KEY = 'sj-schedule-auto-alimtalk-v1'

export default function SupabaseScheduleManager(): JSX.Element {
  const { session } = useSession()
  // 대표·관리자라도 '직원 모드'에서는 직원과 똑같이 내 일정만 본다 (전 직원 일정은 대표 모드에서만)
  const { mode } = useAppMode()
  const ownOnly = isAdminRole(session.role) && mode !== 'ceo'
  const admin = isAdminRole(session.role) && mode === 'ceo'
  const [events, setEvents] = useState<ScheduleWithCustomer[]>([])
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()

  const [weekOffset, setWeekOffset] = useState(0)
  const [selectedDay, setSelectedDay] = useState<Date>(startOfDay(new Date()))
  const [showMonth, setShowMonth] = useState(false)
  // 주간 시간표 — 월간과 별도 경로. 일/주 전환 + 빈칸 클릭 생성 + 일정 팝오버.
  const [showTime, setShowTime] = useState(false)
  const [timeSpan, setTimeSpan] = useState<'week' | 'day'>('week')
  const [pickedEventId, setPickedEventId] = useState<string | null>(null)
  // 월간 달력에서 날짜를 누르면 화면 전환 없이 그 날 일정을 시트로 띄운다.
  const [monthSheetDay, setMonthSheetDay] = useState<Date | null>(null)
  // 뒤로가기: 월간/시간표는 같은 화면 안의 상태라서, 열 때 히스토리 기록을 남기고
  // 뒤로가기(popstate)가 오면 주간 화면으로 돌아오게 한다. 앱 밖으로 나가지 않는다.
  useEffect(() => {
    const inSub = showMonth || showTime
    const marked = Boolean((window.history.state as { sjScheduleSub?: string } | null)?.sjScheduleSub)
    try {
      if (inSub && !marked) {
        window.history.pushState({ ...(window.history.state ?? {}), sjScheduleSub: showMonth ? 'month' : 'time' }, '')
      } else if (!inSub && marked) {
        // 화면에서 '주간'으로 직접 돌아온 경우 남겨 둔 기록을 정리한다.
        window.history.back()
      }
    } catch {
      /* 히스토리 미지원 환경은 조용히 무시 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showMonth, showTime])
  useEffect(() => {
    const onPop = (e: PopStateEvent): void => {
      const sub = (e.state as { sjScheduleSub?: string } | null)?.sjScheduleSub
      if (!sub) {
        setShowMonth(false)
        setShowTime(false)
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  // 월간 화면이 보고 있는 달(PDF 출력용)
  const [monthAnchor, setMonthAnchor] = useState<{ year: number; monthIndex0: number }>(() => ({
    year: new Date().getFullYear(),
    monthIndex0: new Date().getMonth()
  }))
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState<string | undefined>()
  /** 월간 PDF — 현재 화면 범위(내 일정)만 출력. 권한은 화면 조회 권한과 동일. */
  const exportMonthPdf = async (): Promise<void> => {
    setPdfBusy(true)
    setPdfError(undefined)
    try {
      const fontBytes = await loadKoreanFontBytes(koreanFontUrl as string)
      const bytes = await buildMonthPdf(
        {
          year: monthAnchor.year,
          monthIndex0: monthAnchor.monthIndex0,
          title: `${BRAND.name} 월간 일정`,
          scopeLabel: `개인 · ${session.name ?? ''}`.trim(),
          includeNotices: true,
          events: myEvents.map((ev) => ({ id: ev.id, startsAt: ev.startsAt, title: ev.title, done: ev.status === 'done' })),
          notices: []
        },
        fontBytes
      )
      const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${BRAND_SHORT}-월간일정-${monthAnchor.year}-${String(monthAnchor.monthIndex0 + 1).padStart(2, '0')}.pdf`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 4000)
    } catch {
      setPdfError('PDF 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setPdfBusy(false)
    }
  }
  // 관리자 전용 — 직원별 보기 (이번 주 일정을 직원 이름별 접이식 섹션으로)
  const [byStaff, setByStaff] = useState(false)
  const [staffList, setStaffList] = useState<OverviewStaff[]>([])
  // 일정 작성자 id → 이름 (서버 일정에는 이름이 없어 프로필로 채운다)
  const [staffNames, setStaffNames] = useState<Map<string, string>>(new Map())
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const [showForm, setShowForm] = useState(false)
  // 등록 칸 ① 누구 — 고객 찾기 목록 열림 / ③ 무엇 — 유형 더보기
  const [custOpen, setCustOpen] = useState(false)
  const [moreTypes, setMoreTypes] = useState(false)
  const [form, setForm] = useState<FormState>(() => defaultForm(startOfDay(new Date())))
  // ② 언제 [날짜] 칩 → 네이티브 달력. showPicker 미지원 환경에서만 visible 입력을 펼친다.
  const dateInputRef = useRef<HTMLInputElement>(null)
  const [dateFallback, setDateFallback] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | undefined>()

  // 자동 확정 알림톡 — 등록 직후 고객에게 예약 확정 카톡 자동 발송 (기기별 기억)
  const [autoTalk, setAutoTalk] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(AUTO_TALK_KEY) !== 'off'
    } catch {
      return true
    }
  })
  const [autoTalkNote, setAutoTalkNote] = useState<string | undefined>()
  const toggleAutoTalk = (on: boolean): void => {
    setAutoTalk(on)
    try {
      window.localStorage.setItem(AUTO_TALK_KEY, on ? 'on' : 'off')
    } catch {
      /* 저장 실패해도 이번 세션 값은 유지 */
    }
  }
  /**
   * 등록 직후 자동 확정 카톡. 서버 저장분(실제 일정)만 대상 — 서버가 일정→고객
   * 전화번호를 직접 조회하므로 번호는 클라이언트를 거치지 않는다. 실패해도 일정
   * 등록은 이미 완료 상태라 안내만 남긴다.
   */
  const autoSendConfirm = async (created?: ScheduleWithCustomer, mode?: string): Promise<void> => {
    if (!autoTalk || !created?.id || !created.customerId || mode !== 'supabase') return
    const who = created.customerName ?? '고객'
    const res = await sendMeetingAlimtalk(created.id, 'confirm')
    setAutoTalkNote(
      res.ok
        ? `${who}님에게 예약 확정 카톡을 자동 발송했습니다.`
        : res.notConfigured
          ? '알림톡 설정 전이라 자동 발송을 건너뛰었습니다 — 일정 카드의 [카톡 공유]로 보내주세요.'
          : `자동 카톡 발송 실패: ${res.message}`
    )
    window.setTimeout(() => setAutoTalkNote(undefined), 8000)
  }

  // AI 한줄 등록
  const [aiText, setAiText] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiPreview, setAiPreview] = useState<ParsedSchedule | undefined>()
  const [aiError, setAiError] = useState<string | undefined>()

  const weekStart = useMemo(() => addDays(mondayOf(new Date()), weekOffset * 7), [weekOffset])
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart])
  const today = startOfDay(new Date())

  const load = async (): Promise<void> => {
    try {
      const [sRes, cRes, staff] = await Promise.all([listScheduleEvents(), listCustomers(), admin ? listOverviewStaff() : Promise.resolve([])])
      if (sRes.ok) {
        setEvents(ownOnly ? sRes.events.filter((e) => e.staffId === session.id) : sRes.events)
        setError(undefined)
      } else {
        // 실패 시 이전 목록을 유지하되, 실패 사실을 화면에 알린다(조용히 낡은 목록 보이지 않게).
        setError(sRes.error ?? '일정 목록을 새로고침하지 못했습니다.')
      }
      setCustomers(cRes.customers)
      if (admin) setStaffList(staff.filter((s) => s.role === 'fc' || s.role === 'team-leader'))
      if (admin) setStaffNames(new Map(staff.map((s) => [s.id, s.name])))
    } catch {
      setError('일정 목록을 새로고침하지 못했습니다. 새로고침 버튼을 눌러 주세요.')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
    // 상담기록의 "일정으로 등록" 버튼에서 넘어온 프리필이 있으면 등록 폼 자동 오픈.
    const p = takeSchedulePrefill()
    if (p) openCreate(p.type, { customerId: p.customerId, hint: p.hint })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useRealtimeSync(RT_TABLES, load)

  // 일반 뷰(주간 띠·달력·일별 목록)는 관리자여도 "내 일정"만 표시한다 (대표 지시:
  // 자기 것만 보이게 — 직원들 일정은 직원별 보기로 따로). RLS도 본인+관리자로 좁혀짐.
  const myEvents = useMemo(() => events.filter((ev) => ev.staffId === session.id), [events, session.id])
  // 일정은 개인 업무라 등록 폼/AI 등록의 고객 목록도 "내 고객"만 (관리자에게 전 직원
  // 고객이 다 뜨던 문제 — 대표 지시: 직원 정보와 섞이지 않게).
  const myCustomers = useMemo(() => customers.filter((c) => c.ownerStaffId === session.id), [customers, session.id])
  // ① 누구 — 쓴 이름으로 내 고객을 찾는다 (빈칸이면 최근 순 앞 5명)
  const custMatches = useMemo(() => {
    const q = form.manualName.trim()
    const list = q ? myCustomers.filter((c) => (c.name ?? '').includes(q) || (c.phone ?? '').replace(/-/g, '').includes(q.replace(/-/g, ''))) : myCustomers
    return list.slice(0, 5)
  }, [myCustomers, form.manualName])

  const eventsOf = (d: Date): ScheduleWithCustomer[] =>
    myEvents
      .filter((ev) => {
        const t = Date.parse(ev.startsAt)
        return !Number.isNaN(t) && sameDay(new Date(t), d)
      })
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))

  const dayEvents = eventsOf(selectedDay)

  // 하루 일정표 — 시간·이름·위치 한눈에. 관리자는 FC 전체, FC는 본인 일정.
  const daySheetEvents = (d: Date, all: boolean): ScheduleWithCustomer[] =>
    (all ? events : myEvents)
      .filter((ev) => {
        const t = Date.parse(ev.startsAt)
        return !Number.isNaN(t) && sameDay(new Date(t), d)
      })
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
  const fcDayEvents = daySheetEvents(selectedDay, admin)

  const staffNameOf = (ev: ScheduleWithCustomer): string =>
    staffNames.get(ev.staffId) || (ev.staffId === session.id ? session.name ?? '' : '') || (ev.staffName && ev.staffName !== '로컬 사용자' ? ev.staffName : '') || '담당 미확인'
  const evName = (ev: ScheduleWithCustomer): string => ev.customerName ?? ev.manualCustomerName ?? ev.title ?? typeLabel(ev.type)
  const evTimeRange = (ev: ScheduleWithCustomer): string =>
    ev.endsAt && Date.parse(ev.endsAt) > Date.parse(ev.startsAt) ? `${hhmm(ev.startsAt)}~${hhmm(ev.endsAt)}` : hhmm(ev.startsAt)

  /** 시간·이름·위치 한 줄 목록 (일정관리 하루 일정표 / 월간 날짜 시트 공용). */
  const renderDayRows = (list: ScheduleWithCustomer[], showStaff: boolean): JSX.Element =>
    list.length === 0 ? (
      <div className="py-6 text-center text-[14px] font-semibold text-[#64748b]">일정이 없습니다.</div>
    ) : (
      <ul className="divide-y divide-[#e2e8f0]">
        {list.map((ev) => (
          <li key={ev.id}>
            <button
              type="button"
              onClick={() => setPickedEventId(ev.id)}
              className="flex w-full items-start gap-3 rounded-xl px-1 py-3 text-left transition hover:bg-[#f1f5f9]"
            >
              <span className="w-[92px] shrink-0 pt-0.5 text-[14px] font-extrabold tabular-nums text-[#0e1e3a]">{evTimeRange(ev)}</span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  {showStaff ? (
                    <span className="rounded-full bg-[#0e1e3a] px-1.5 py-0.5 text-[10px] font-bold text-[#e6c877]">{staffNameOf(ev)}</span>
                  ) : null}
                  {ev.status === 'done' ? <span className="shrink-0 rounded bg-[#065f46] px-1.5 py-0.5 text-[10px] font-extrabold text-white">완료</span> : null}
                  <span className={['truncate text-[16px] font-bold', ev.status === 'done' ? 'text-[#475569]' : 'text-[#0e1e3a]'].join(' ')}>
                    {evName(ev)}
                  </span>
                  <span className="text-[12px] font-semibold text-[#64748b]">{typeLabel(ev.type)}</span>
                </span>
                <span className="mt-0.5 flex items-center gap-1 text-[13px] text-[#64748b]">
                  <MapPin className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{ev.location || '위치 미정'}</span>
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    )

  /** 일정 상세 팝오버 — 시간표·월간·하루 일정표에서 공용. 화면 전환 없이 위에 뜬다. */
  const renderEventPopover = (): JSX.Element | null => {
    const picked = pickedEventId ? events.find((e) => e.id === pickedEventId) : undefined
    if (!picked) return null
    const canEdit = admin || picked.staffId === session.id
    return (
      <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4" onClick={() => setPickedEventId(null)}>
        <div className="max-h-[88vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-[#cbd5e1] bg-white p-4 text-[#0e1e3a] shadow-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-start gap-2">
            <span className="mt-1 inline-block h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: typeStyle(picked.type).bg, border: `1px solid ${typeStyle(picked.type).border}` }} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-[#0e1e3a]">{picked.title}</div>
              <div className="mt-0.5 text-[12px] tabular-nums text-[#64748b]">
                {picked.startsAt ? new Date(picked.startsAt).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}
                {picked.endsAt && Date.parse(picked.endsAt) > Date.parse(picked.startsAt) ? ` ~ ${new Date(picked.endsAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}` : ''}
              </div>
              {admin && picked.staffId !== session.id ? <div className="mt-1 text-[12px] text-[#64748b]">담당: {staffNameOf(picked)}</div> : null}
              {picked.customerName || picked.manualCustomerName ? (
                <div className="mt-1 text-[12px] text-[#64748b]">고객: {picked.customerName ?? picked.manualCustomerName}</div>
              ) : null}
              {picked.leadId ? null : picked.customerPhone ? (
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-[#64748b]">
                  <span>
                    연락처: <span className="select-all font-bold tabular-nums text-[#0e1e3a]">{picked.customerPhone}</span>
                  </span>
                  <a href={`tel:${picked.customerPhone.replace(/[^0-9+]/g, '')}`} className="rounded-full bg-[#d1fae5] px-2.5 py-1 text-[11px] font-bold text-[#065f46]">
                    전화
                  </a>
                  <a href={`sms:${picked.customerPhone.replace(/[^0-9+]/g, '')}`} className="rounded-full bg-[#e0f2fe] px-2.5 py-1 text-[11px] font-bold text-[#075985]">
                    문자
                  </a>
                </div>
              ) : picked.customerName || picked.manualCustomerName ? (
                <div className="mt-1 text-[12px] text-[#94a3b8]">연락처: 등록된 번호 없음{picked.customerId || picked.leadId ? '' : ' (수정에서 연락처를 넣을 수 있습니다)'}</div>
              ) : null}
              {picked.location ? (
                <div className="mt-0.5 text-[12px] text-[#64748b]">
                  장소: {picked.location}
                  <div className="mt-1">
                    <MapNavButtons location={picked.location} />
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          {/* DB(리드) 상담 일정 — 아래 일정 카드와 같은 'DB 고객 정보' 칸을 여기서도 바로 보여 준다 */}
          {picked.leadId || (picked.memo ?? '').includes('DB 상담 약속') ? <ScheduleLeadInfo leadId={picked.leadId} name={picked.customerName} location={picked.location} compactTitle /> : null}
          <div className="mt-4 flex items-center justify-end gap-2">
            {canEdit ? (
              <button
                type="button"
                onClick={() => {
                  const ev = picked
                  setPickedEventId(null)
                  setMonthSheetDay(null)
                  setShowTime(false)
                  setShowMonth(false)
                  openEdit(ev)
                }}
                className="min-h-[44px] rounded-xl bg-[#0e1e3a] px-6 text-[15px] font-bold text-white transition hover:bg-[#1e3a5f]"
              >
                수정
              </button>
            ) : null}
            <button type="button" onClick={() => setPickedEventId(null)} className="min-h-[44px] rounded-xl border border-[#cbd5e1] bg-white px-5 text-[15px] font-bold text-[#475569] transition hover:text-[#0e1e3a]">
              닫기
            </button>
          </div>
        </div>
      </div>
    )
  }
  const monthLabel = `${selectedDay.getFullYear()}년 ${selectedDay.getMonth() + 1}월`

  // ─── 직원별 보기 (관리자) — 이번 주 일정을 직원 이름별로 그룹 ────────────
  const staffGroups = useMemo(() => {
    if (!byStaff) return []
    const from = weekStart.getTime()
    const to = addDays(weekStart, 7).getTime()
    const week = events
      .filter((ev) => {
        const t = Date.parse(ev.startsAt)
        return !Number.isNaN(t) && t >= from && t < to
      })
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
    const byId = new Map<string, ScheduleWithCustomer[]>()
    for (const ev of week) {
      const arr = byId.get(ev.staffId) ?? []
      arr.push(ev)
      byId.set(ev.staffId, arr)
    }
    const groups = staffList.map((s) => ({ id: s.id, name: s.name, events: byId.get(s.id) ?? [] }))
    // 직원 목록에 없는 작성자(대표 본인 등)도 일정이 있으면 뒤에 표시
    const known = new Set(staffList.map((s) => s.id))
    for (const [id, evs] of byId) {
      if (!known.has(id)) groups.push({ id, name: staffNames.get(id) || evs[0]?.staffName || '(이름없음)', events: evs })
    }
    return groups.sort((a, b) => b.events.length - a.events.length || a.name.localeCompare(b.name, 'ko'))
  }, [byStaff, events, staffList, weekStart])

  // 직원별 보기 켜질 때/주 이동 시: 일정 있는 직원은 펼쳐서 시작
  useEffect(() => {
    if (byStaff) setExpanded(new Set(staffGroups.filter((g) => g.events.length > 0).map((g) => g.id)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byStaff, weekStart, staffList.length])

  const pickDay = (d: Date): void => {
    setSelectedDay(d)
    const diff = Math.round((mondayOf(d).getTime() - mondayOf(new Date()).getTime()) / (7 * 86400000))
    setWeekOffset(diff)
  }

  const openCreate = (type: ScheduleType = 'ap', opts?: { customerId?: string; manualName?: string; day?: Date; time?: string; location?: string; hint?: string }): void => {
    setForm({
      editingId: null,
      type,
      customerMode: opts?.manualName ? 'manual' : 'list',
      customerId: opts?.customerId ?? '',
      manualName: opts?.manualName ?? '',
      manualPhone: '',
      day: opts?.day ?? (selectedDay >= today ? selectedDay : today),
      time: opts?.time ?? '10:00',
      location: opts?.location ?? '',
      hint: opts?.hint
    })
    setFormError(undefined)
    setDateFallback(false)
    setShowForm(true)
  }

  const openDatePicker = (): void => {
    const el = dateInputRef.current
    if (el && typeof el.showPicker === 'function') {
      try {
        el.showPicker()
        return
      } catch {
        /* 차단/미지원 환경은 visible fallback 입력으로 */
      }
    }
    setDateFallback(true)
  }

  const openEdit = (ev: ScheduleWithCustomer): void => {
    const t = new Date(Date.parse(ev.startsAt))
    setForm({
      editingId: ev.id,
      type: (SCHEDULE_TYPES.includes(ev.type as ScheduleType) ? ev.type : 'meeting') as ScheduleType,
      customerMode: ev.customerId ? 'list' : ev.manualCustomerName ? 'manual' : 'list',
      customerId: ev.customerId ?? '',
      manualName: ev.manualCustomerName ?? '',
      manualPhone: ev.manualCustomerPhone ?? '',
      day: startOfDay(t),
      time: hhmm(ev.startsAt) || '10:00',
      location: ev.location ?? '',
      hint: undefined
    })
    setFormError(undefined)
    setDateFallback(false)
    setShowForm(true)
  }

  const submitForm = async (): Promise<void> => {
    const [h, m] = form.time.split(':').map(Number)
    const starts = new Date(form.day.getFullYear(), form.day.getMonth(), form.day.getDate(), h || 0, m || 0)
    const manual = form.customerMode === 'manual'
    const customerName = manual ? form.manualName.trim() : customers.find((c) => c.id === form.customerId)?.name
    setSaving(true)
    setFormError(undefined)
    const payload = {
      title: buildScheduleTitle(form.type, customerName),
      type: form.type,
      status: 'planned' as const,
      customerId: manual ? '' : form.customerId,
      manualCustomerName: manual ? form.manualName.trim() : '',
      manualCustomerPhone: manual ? form.manualPhone.trim() : '',
      startsAt: starts.toISOString(),
      location: form.location
    }
    const res = form.editingId
      ? await updateScheduleEvent(form.editingId, payload)
      : await createScheduleEvent({ ...payload, endsAt: '', memo: '' })
    setSaving(false)
    if (!res.ok) {
      setFormError(res.error ?? '일정 저장에 실패했습니다.')
      return
    }
    // 신규 등록 + 고객 연결 시 예약 확정 카톡 자동 발송 (등록은 이미 완료 — 실패해도 안내만)
    if (!form.editingId) void autoSendConfirm(res.event, res.mode)
    // 저장 응답의 일정을 즉시 목록에 반영 — 재조회가 늦거나 실패해도 달력에 바로 보인다.
    if (res.event) setEvents((prev) => upsertScheduleEvent(prev, res.event as ScheduleWithCustomer))
    setShowForm(false)
    pickDay(startOfDay(starts))
    void load()
  }

  // --- AI 한줄 등록 ---------------------------------------------------------

  const runAiParse = async (): Promise<void> => {
    if (!aiText.trim()) return
    setAiBusy(true)
    setAiError(undefined)
    setAiPreview(undefined)
    const res = await requestScheduleParse(aiText.trim(), myCustomers.map((c) => c.name))
    setAiBusy(false)
    if (!res.ok || !res.parsed) {
      setAiError(res.error)
      return
    }
    setAiPreview(res.parsed)
  }

  const confirmAiRegister = async (): Promise<void> => {
    if (!aiPreview) return
    const type = (SCHEDULE_TYPES.includes(aiPreview.type as ScheduleType) ? aiPreview.type : 'meeting') as ScheduleType
    const match = aiPreview.customerName ? myCustomers.find((c) => c.name === aiPreview.customerName) : undefined
    const day = fromDateStr(aiPreview.date) ?? today
    const [h, m] = aiPreview.time.split(':').map(Number)
    const starts = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h || 10, m || 0)
    setAiBusy(true)
    const res = await createScheduleEvent({
      title: buildScheduleTitle(type, aiPreview.customerName),
      type,
      status: 'planned',
      customerId: match?.id,
      manualCustomerName: match ? undefined : aiPreview.customerName,
      startsAt: starts.toISOString(),
      endsAt: '',
      memo: '',
      location: aiPreview.location
    })
    setAiBusy(false)
    if (!res.ok) {
      setAiError(res.error ?? '등록에 실패했습니다.')
      return
    }
    // AI 등록도 고객이 목록과 매칭된 경우 동일하게 자동 확정 카톡
    void autoSendConfirm(res.event, res.mode)
    if (res.event) setEvents((prev) => upsertScheduleEvent(prev, res.event as ScheduleWithCustomer))
    setAiText('')
    setAiPreview(undefined)
    pickDay(startOfDay(starts))
    void load()
  }

  // ── 시간표 — 세로=시간, 가로=요일. 일/주 전환 · 빈칸 클릭 생성 · 일정 클릭 팝오버. ──
  if (showTime) {
    const isDay = timeSpan === 'day'
    const weekStartKey = isDay ? kstDayKey(selectedDay) : sundayOfKey(kstDayKey(selectedDay))
    const step = isDay ? 1 : 7
    const shift = (delta: number): void => setSelectedDay((d) => addDays(d, delta * step))
    const spanLabel = isDay
      ? `${selectedDay.getMonth() + 1}/${selectedDay.getDate()} (${['일', '월', '화', '수', '목', '금', '토'][selectedDay.getDay()]})`
      : `${weekStart.getMonth() + 1}/${weekStart.getDate()} ~ ${addDays(weekStart, 6).getMonth() + 1}/${addDays(weekStart, 6).getDate()}`
    const legend: { type: ScheduleType; label: string }[] = [
      { type: 'meeting', label: '만남' },
      { type: 'closing', label: '클로징' },
      { type: 'ap', label: 'AP' },
      { type: 'delivery', label: '증전' },
      { type: 'personal', label: '개인' }
    ]
    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-[#cbd5e1] bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarDays className="h-5 w-5 text-[#0e1e3a]" />
              <h2 className="text-[19px] font-extrabold text-[#0e1e3a]">일정관리</h2>
              <span className="text-sm font-semibold text-[#94a3b8]">{spanLabel}</span>
            </div>
            <div className="flex w-full min-w-0 items-center justify-end gap-1.5 overflow-x-auto pb-0.5 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
              <div className="mr-1 inline-flex overflow-hidden rounded-lg border border-[#cbd5e1]">
                <button type="button" onClick={() => setTimeSpan('day')} className={`px-2.5 py-2 text-xs font-semibold transition ${isDay ? 'bg-[#0e1e3a] text-white' : 'bg-white text-[#64748b] hover:text-[#0e1e3a]'}`}>
                  일
                </button>
                <button type="button" onClick={() => setTimeSpan('week')} className={`px-2.5 py-2 text-xs font-semibold transition ${!isDay ? 'bg-[#0e1e3a] text-white' : 'bg-white text-[#64748b] hover:text-[#0e1e3a]'}`}>
                  주
                </button>
              </div>
              <button type="button" onClick={() => shift(-1)} aria-label={isDay ? '이전 날' : '이전 주'} className="rounded-lg border border-[#cbd5e1] bg-white p-2 text-[#94a3b8] transition hover:text-[#0e1e3a]">
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => shift(1)} aria-label={isDay ? '다음 날' : '다음 주'} className="rounded-lg border border-[#cbd5e1] bg-white p-2 text-[#94a3b8] transition hover:text-[#0e1e3a]">
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => setShowTime(false)} className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-2 text-xs font-semibold text-[#64748b] transition hover:text-[#0e1e3a]">
                월간
              </button>
            </div>
          </div>
          {/* 색상 범례 */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {legend.map((l) => {
              const s = typeStyle(l.type)
              return (
                <span key={l.type} className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#64748b]">
                  <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: s.bg, border: `1px solid ${s.border}` }} />
                  {l.label}
                </span>
              )
            })}
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#64748b]">
              <span className="inline-block h-[2px] w-3 bg-rose-500" /> 지금
            </span>
            <span className="ml-auto text-[11px] text-[#94a3b8]">빈 시간대를 누르면 일정이 등록돼요</span>
          </div>
          {error ? (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </div>
          ) : null}
        </div>
        <WeekTimeGrid
          events={myEvents.map((ev) => ({ id: ev.id, startsAt: ev.startsAt, endsAt: ev.endsAt ?? null, title: ev.title, type: ev.type, done: ev.status === 'done' }))}
          weekStartKey={weekStartKey}
          dayCount={isDay ? 1 : 7}
          onSelectDay={(key) => {
            const [y, m, d] = key.split('-').map(Number)
            pickDay(new Date(y, m - 1, d))
            setShowTime(false)
          }}
          onCreateAt={(key, hm) => {
            const [y, m, d] = key.split('-').map(Number)
            const day = new Date(y, m - 1, d)
            setShowTime(false)
            openCreate('ap', { day, time: hm })
          }}
          onSelectEvent={(id) => setPickedEventId(id)}
        />
        {/* 일정 팝오버 — 블록을 누르면 상세 + 수정 */}
        {renderEventPopover()}
      </div>
    )
  }

  // ── 월간 보기(달력만) — 별도 경로로 격리해 주간 화면 JSX는 그대로 둔다. ──
  // 날짜 터치 시 그 날짜 주간/일별 상세로 이동(setShowMonth(false)).
  if (showMonth) {
    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-[#cbd5e1] bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarDays className="h-5 w-5 text-[#0e1e3a]" />
              <h2 className="text-[19px] font-extrabold text-[#0e1e3a]">일정관리</h2>
              <span className="text-sm font-semibold text-[#94a3b8]">월간</span>
            </div>
            <div className="flex w-full min-w-0 items-center justify-end gap-1.5 overflow-x-auto pb-0.5 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
              <button
                type="button"
                onClick={() => void load()}
                aria-label="새로고침"
                className="rounded-lg border border-[#cbd5e1] bg-white p-2 text-[#94a3b8] transition hover:text-[#0e1e3a]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowMonth(false)}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg border border-[#0e1e3a] bg-[#0e1e3a] px-2.5 py-2 text-xs font-semibold text-white transition"
              >
                <CalendarSearch className="h-3.5 w-3.5" /> 주간
              </button>
              <button
                type="button"
                onClick={() => void exportMonthPdf()}
                disabled={pdfBusy}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-2 text-xs font-semibold text-[#64748b] transition hover:text-[#0e1e3a] disabled:opacity-60"
              >
                {pdfBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} PDF
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMonth(false)
                  openCreate()
                }}
                className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[#0e1e3a] px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:brightness-125"
              >
                <Plus className="h-3.5 w-3.5" /> 일정 등록
              </button>
            </div>
          </div>
          {error ? (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </div>
          ) : null}
          {pdfError ? <div className="mt-2 text-[12px] text-rose-600">{pdfError}</div> : null}
        </div>
        <MonthView
          events={myEvents.map((ev) => ({ id: ev.id, startsAt: ev.startsAt, title: ev.title, type: ev.type, label: buildEventChipLabel({ typeLabel: SCHEDULE_TYPE_LABEL[ev.type as ScheduleType] ?? String(ev.type), location: ev.location, customerName: ev.customerName ?? ev.manualCustomerName, dbLead: (ev.memo ?? '').includes('DB 상담 약속') }), done: ev.status === 'done' }))}
          initialDate={selectedDay}
          onAnchorChange={(year, monthIndex0) => setMonthAnchor({ year, monthIndex0 })}
          onSelectDay={(d) => {
            pickDay(d)
            setMonthSheetDay(d)
          }}
        />
        {/* 날짜 시트 — 화면 전환 없이 그 날 일정(시간·이름·위치)을 바로 보여준다 */}
        {monthSheetDay ? (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4" onClick={() => setMonthSheetDay(null)}>
            <div className="flex max-h-[80vh] w-full max-w-md flex-col rounded-t-2xl border border-[#cbd5e1] bg-white p-4 shadow-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="text-sm font-bold text-[#0e1e3a]">
                  {monthSheetDay.getMonth() + 1}월 {monthSheetDay.getDate()}일 ({DAY_NAMES[monthSheetDay.getDay()]})
                  <span className="ml-1.5 text-[12px] font-semibold text-[#94a3b8]">{daySheetEvents(monthSheetDay, false).length}건</span>
                </div>
                <button type="button" onClick={() => setMonthSheetDay(null)} aria-label="닫기" className="rounded-lg p-1.5 text-[#94a3b8] transition hover:bg-[#f1f5f9] hover:text-[#0e1e3a]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">{renderDayRows(daySheetEvents(monthSheetDay, false), false)}</div>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const d = monthSheetDay
                    setMonthSheetDay(null)
                    setShowMonth(false)
                    openCreate('ap', { day: d })
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#1e3a5f]"
                >
                  <Plus className="h-3.5 w-3.5" /> 이 날 일정 등록
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMonthSheetDay(null)
                    setShowMonth(false)
                  }}
                  className="rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-xs font-semibold text-[#64748b] transition hover:text-[#0e1e3a]"
                >
                  주간에서 보기
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {renderEventPopover()}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* 헤더 */}
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[22px] font-extrabold text-[#0e1e3a]">일정</h2>
            <span className="text-[14px] font-bold text-[#64748b]">{monthLabel}</span>
          </div>
          <div className="flex w-full min-w-0 items-center justify-end gap-1.5 overflow-x-auto pb-0.5 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
            <button
              type="button"
              onClick={() => void load()}
              aria-label="새로고침"
              className="rounded-xl bg-[#f1f5f9] p-2 text-[#64748b] transition"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowMonth((v) => !v)}
              className={[
                'whitespace-nowrap inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-bold transition',
                showMonth ? 'bg-[#e8f3ff] text-[#1b64da]' : 'bg-[#f1f5f9] text-[#475569]'
              ].join(' ')}
            >
              <CalendarSearch className="h-3.5 w-3.5" /> 월간
            </button>
            <button
              type="button"
              onClick={() => setShowTime(true)}
              className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-xl bg-[#f1f5f9] px-3 py-2 text-[13px] font-bold text-[#475569] transition"
            >
              시간표
            </button>
            {admin ? (
              <button
                type="button"
                onClick={() => setByStaff((v) => !v)}
                className={[
                  'whitespace-nowrap inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-bold transition',
                  byStaff ? 'bg-[#e8f3ff] text-[#1b64da]' : 'bg-[#f1f5f9] text-[#475569]'
                ].join(' ')}
              >
                <UsersRound className="h-3.5 w-3.5" /> 직원별
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => (showForm ? setShowForm(false) : openCreate())}
              className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-xl bg-[#2272eb] px-3.5 py-2 text-[13px] font-extrabold text-white transition hover:brightness-110"
            >
              {showForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />} {showForm ? '닫기' : '일정 등록'}
            </button>
          </div>
        </div>

        {error ? (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </div>
        ) : null}

        {/* AI 한줄 등록 */}
        <div className="mt-3">
          <div className="flex gap-2">
            <input
              value={aiText}
              onChange={(e) => setAiText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runAiParse()
              }}
              placeholder='말하듯 쓰면 AI가 등록해요: "내일 2시 김민준 2차만남"'
              className="w-full rounded-xl border border-transparent bg-[#f1f5f9] px-3.5 py-2.5 text-[14px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:border-[#2272eb] focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void runAiParse()}
              disabled={aiBusy || !aiText.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#2272eb] px-3.5 py-2 text-[13px] font-extrabold text-white transition hover:brightness-110 disabled:opacity-50"
            >
              {aiBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} AI 등록
            </button>
          </div>
          {aiError ? <p className="mt-1.5 text-[11px] text-rose-600">{aiError}</p> : null}
          {aiPreview ? (
            <div className="mt-2 rounded-lg border border-indigo-200 bg-white p-2.5">
              <div className="mb-1.5 text-[10px] font-bold text-indigo-600">AI가 이해한 일정 — 확인 후 등록하세요</div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className={['rounded-full px-2 py-0.5 text-[11px] font-bold', typeBadgeClass(aiPreview.type)].join(' ')}>{typeLabel(aiPreview.type)}</span>
                {aiPreview.customerName ? <span className="font-semibold text-slate-100">{aiPreview.customerName}</span> : null}
                <span className="text-slate-400">
                  {aiPreview.date} {aiPreview.time}
                </span>
                {aiPreview.location ? (
                  <span className="inline-flex items-center gap-0.5 text-slate-400">
                    <MapPin className="h-3 w-3" /> {aiPreview.location}
                  </span>
                ) : null}
                <span className="ml-auto flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAiPreview(undefined)}
                    className="rounded-lg border border-slate-800 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-400"
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    onClick={() => void confirmAiRegister()}
                    disabled={aiBusy}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-indigo-500 disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-3 w-3" /> 이대로 등록
                  </button>
                </span>
              </div>
              {/* 고객이 내 목록과 매칭되면 등록 즉시 확정 카톡이 나간다 — 여기서 끄고 켤 수 있게 */}
              {aiPreview.customerName && myCustomers.some((c) => c.name === aiPreview.customerName) ? (
                <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 text-[10px] text-[#8a6a1f]">
                  <input type="checkbox" checked={autoTalk} onChange={(e) => toggleAutoTalk(e.target.checked)} className="h-3 w-3 accent-[#c6982f]" />
                  등록하면 {aiPreview.customerName}님에게 예약 확정 카톡 자동 발송 (건당 소액 요금)
                </label>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* 주간 띠 */}
        <div className="mt-3 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const d = addDays(weekStart, -7)
              setWeekOffset((v) => v - 1)
              setSelectedDay(d)
            }}
            aria-label="이전 주"
            className="rounded-lg p-1 text-[#94a3b8] transition hover:bg-[#f1f5f9]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="grid flex-1 grid-cols-7 gap-0.5 sm:divide-x sm:divide-[#e2e8f0] sm:overflow-hidden sm:rounded-xl sm:border sm:border-[#e2e8f0]">
            {weekDays.map((d) => {
              const dayList = eventsOf(d)
              const cnt = dayList.length
              const isSel = sameDay(d, selectedDay)
              const isToday = sameDay(d, today)
              const dow = d.getDay()
              return (
                <button
                  key={ymd(d)}
                  type="button"
                  onClick={() => setSelectedDay(d)}
                  className={[
                    // 폰: 요일 위 · 날짜 동그라미(고르면 파랑) · 건수 — 홈과 같은 단순한 모양 (2026-12-18)
                    'relative flex flex-col items-center px-0.5 py-1 text-center transition sm:items-stretch sm:px-1 sm:py-1.5',
                    isSel ? 'sm:bg-[#2272eb]' : 'sm:hover:bg-[#f1f5f9]'
                  ].join(' ')}
                >
                  <span
                    className={[
                      'text-[12px] font-semibold',
                      isSel ? 'text-[#2272eb] sm:text-white' : dow === 0 ? 'text-[#e11d48]' : dow === 6 ? 'text-[#2272eb]' : 'text-[#64748b]'
                    ].join(' ')}
                  >
                    {DAY_NAMES[dow]}
                  </span>
                  <span
                    className={[
                      'mt-0.5 flex h-9 w-9 items-center justify-center self-center rounded-full text-[16px] font-extrabold tabular-nums sm:h-auto sm:w-auto sm:rounded-none',
                      isSel ? 'bg-[#2272eb] text-white' : isToday ? 'bg-[#e8f3ff] text-[#2272eb] sm:bg-transparent' : 'text-[#0e1e3a]'
                    ].join(' ')}
                  >
                    {d.getDate()}
                  </span>
                  <div
                    className={[
                      'mt-0.5 text-[11px] leading-tight',
                      isSel ? 'font-bold text-[#2272eb] sm:text-white' : cnt > 0 ? 'font-bold text-[#2272eb]' : 'text-[#cbd5e1]'
                    ].join(' ')}
                  >
                    {cnt > 0 ? `${cnt}건` : '·'}
                  </div>
                  {dayList.some((ev) => ev.status === 'done') ? (
                    <div className="text-[10px] font-bold leading-tight text-[#065f46] sm:hidden">완료 {dayList.filter((ev) => ev.status === 'done').length}</div>
                  ) : null}
                  {isToday && !isSel ? <span className="absolute inset-x-2 bottom-0 hidden h-0.5 rounded-full bg-[#2272eb] sm:block" /> : null}
                  {/* 주 전체 한눈에 — 각 날의 일정 미리보기(데스크톱) */}
                  {cnt > 0 ? (
                    <div className="mt-1 hidden flex-col gap-0.5 sm:flex">
                      {dayList.slice(0, 3).map((ev) => (
                        <span
                          key={ev.id}
                          className={[
                            'truncate rounded px-1 py-0.5 text-left text-[9px] font-medium leading-tight',
                            ev.status === 'done' ? 'bg-[#d1fae5] text-[#065f46]' : isSel ? 'bg-white/20 text-white' : 'bg-indigo-50 text-indigo-700'
                          ].join(' ')}
                        >
                          {ev.status === 'done' ? <b className="mr-0.5 font-extrabold">완료</b> : null}
                          {hhmm(ev.startsAt)} {ev.customerName ?? ev.manualCustomerName ?? typeLabel(ev.type)}
                        </span>
                      ))}
                      {cnt > 3 ? <span className={['text-[9px] font-medium', isSel ? 'text-white' : 'text-slate-500'].join(' ')}>+{cnt - 3}건 더</span> : null}
                    </div>
                  ) : null}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              const d = addDays(weekStart, 7)
              setWeekOffset((v) => v + 1)
              setSelectedDay(d)
            }}
            aria-label="다음 주"
            className="rounded-lg p-1 text-[#94a3b8] transition hover:bg-[#f1f5f9]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        {weekOffset !== 0 ? (
          <div className="mt-1.5 text-right">
            <button type="button" onClick={() => pickDay(today)} className="text-[12px] font-bold text-[#2272eb] hover:underline">
              오늘로 돌아가기
            </button>
          </div>
        ) : null}

      </div>

      {/* 등록/수정 폼 */}
      {showForm ? (
        // 2026-12-18 대표 선택 '번호 카드형': 생각하는 순서(누구 → 언제 → 무엇 → 어디) 4칸만, 한 화면에.
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
          <div className="mb-3 flex items-center justify-between">
            <div className="text-[18px] font-extrabold text-[#0e1e3a]">{form.editingId ? '일정 수정' : '새 일정'}</div>
            <button type="button" onClick={() => setShowForm(false)} aria-label="닫기" className="rounded-full p-1 text-[#64748b]">
              <X className="h-5 w-5" />
            </button>
          </div>
          {form.hint ? (
            <div className="mb-3 flex items-start gap-2 rounded-xl bg-[#e8f3ff] px-3 py-2 text-[13px] text-[#1b64da]">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" /> AI 제안: {form.hint}
            </div>
          ) : null}

          {/* ① 누구 — 이름을 쓰면 내 고객에서 찾아 주고, 없으면 그대로 직접 입력으로 저장 */}
          <FormStep n={1} label="누구">
            {form.customerMode === 'list' && form.customerId ? (
              <div className="flex items-center gap-2 rounded-xl border border-[#2272eb] bg-[#e8f3ff] px-3 py-2.5">
                <UserRound className="h-4 w-4 shrink-0 text-[#2272eb]" />
                <span className="min-w-0 flex-1 truncate text-[15px] font-bold text-[#0e1e3a]">
                  {customers.find((c) => c.id === form.customerId)?.name || '고객'}
                  <span className="ml-1.5 text-[12px] font-semibold text-[#64748b]">
                    {customers.find((c) => c.id === form.customerId)?.phone || '번호 없음'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, customerId: '', customerMode: 'manual', manualName: '' }))}
                  aria-label="고객 지우기"
                  className="shrink-0 rounded-full p-0.5 text-[#64748b]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="relative">
                <div className="flex items-center gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3">
                  <Search className="h-4 w-4 shrink-0 text-[#94a3b8]" />
                  <input
                    value={form.manualName}
                    onChange={(e) => {
                      const v = e.target.value
                      setForm((f) => ({ ...f, customerMode: 'manual', customerId: '', manualName: v }))
                      setCustOpen(true)
                    }}
                    onFocus={() => setCustOpen(true)}
                    onBlur={() => window.setTimeout(() => setCustOpen(false), 150)}
                    placeholder="고객 이름 (없으면 비워 두세요)"
                    className="w-full bg-transparent py-2.5 text-[15px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:outline-none"
                  />
                </div>
                {custOpen && custMatches.length > 0 ? (
                  <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-[#e2e8f0] bg-white text-[#0e1e3a] shadow-lg">
                    {custMatches.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setForm((f) => ({ ...f, customerMode: 'list', customerId: c.id, manualName: '', manualPhone: '' }))
                          setCustOpen(false)
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2.5 text-left active:bg-[#f1f5f9]"
                      >
                        <span className="text-[15px] font-bold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
                        <span className="ml-auto text-[12px] text-[#64748b]">{c.phone || ''}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                {form.manualName.trim() ? (
                  <input
                    id="schedule-manual-phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    value={form.manualPhone}
                    onChange={(e) => setForm((f) => ({ ...f, manualPhone: e.target.value.replace(/[^0-9+\-\s]/g, '').slice(0, 20) }))}
                    placeholder="연락처 (선택) — 010-1234-5678"
                    className="mt-1.5 w-full rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-[14px] tabular-nums text-[#0e1e3a] placeholder:text-[#94a3b8] focus:outline-none"
                  />
                ) : null}
              </div>
            )}
          </FormStep>

          {/* ② 언제 — 오늘·내일·날짜 + 시간 한 줄 */}
          <FormStep n={2} label="언제">
            <div className="flex items-center gap-1.5">
              {[
                { key: 'today', label: '오늘', day: today },
                { key: 'tomorrow', label: '내일', day: addDays(today, 1) }
              ].map((o) => (
                <button key={o.key} type="button" onClick={() => setForm((f) => ({ ...f, day: o.day }))} className={stepChip(sameDay(form.day, o.day))}>
                  {o.label}
                </button>
              ))}
              {(() => {
                const other = dayPreset(form.day, today) === 'other'
                const chipLabel = other ? formatDayChip(form.day) : '날짜'
                return (
                  <span className="relative inline-flex shrink-0">
                    <button type="button" onClick={openDatePicker} className={stepChip(other)} aria-label={other ? `날짜 고르기: ${chipLabel}` : '날짜 고르기'}>
                      {chipLabel}
                    </button>
                    <input
                      ref={dateInputRef}
                      type="date"
                      value={ymd(form.day)}
                      tabIndex={-1}
                      aria-label="날짜 고르기"
                      aria-hidden={!dateFallback}
                      onChange={(e) => {
                        const d = fromDateStr(e.target.value)
                        if (d) setForm((f) => ({ ...f, day: d }))
                        setDateFallback(false)
                      }}
                      onKeyDown={(e) => {
                        // 숨은 입력에 포커스가 남아 방향키·숫자로 날짜가 몰래 바뀌는 것을 막는다.
                        if (!dateFallback) e.preventDefault()
                      }}
                      className={
                        dateFallback
                          ? 'ml-1.5 rounded-xl border border-[#e2e8f0] bg-white px-2 py-1.5 text-[13px] text-[#0e1e3a] focus:outline-none'
                          : 'pointer-events-none absolute left-0 top-0 h-px w-px opacity-0'
                      }
                    />
                  </span>
                )
              })()}
              <select
                value={form.time}
                onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))}
                aria-label="시간"
                className="ml-auto min-w-0 rounded-xl border border-[#e2e8f0] bg-white px-2.5 py-2 text-[14px] font-bold tabular-nums text-[#0e1e3a] focus:outline-none"
              >
                {(TIME_CHIPS.includes(form.time) ? TIME_CHIPS : [form.time, ...TIME_CHIPS]).map((t) => (
                  <option key={t} value={t}>
                    {formatTime12h(t)}
                  </option>
                ))}
              </select>
            </div>
          </FormStep>

          {/* ③ 무엇 — 자주 쓰는 4개 + 더보기 */}
          <FormStep n={3} label="무엇">
            <div className="flex flex-wrap items-center gap-1.5">
              {(moreTypes ? SCHEDULE_TYPES : MAIN_TYPES.includes(form.type) ? MAIN_TYPES : [...MAIN_TYPES, form.type]).map((t) => (
                <button key={t} type="button" onClick={() => setForm((f) => ({ ...f, type: t }))} className={stepChip(form.type === t)}>
                  {SCHEDULE_TYPE_LABEL[t]}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setMoreTypes((v) => !v)}
                aria-label={moreTypes ? '접기' : '다른 유형 더 보기'}
                className="rounded-full bg-[#f1f5f9] px-2.5 py-2 text-[14px] font-bold text-[#64748b]"
              >
                {moreTypes ? '접기' : '⋯'}
              </button>
            </div>
          </FormStep>

          {/* ④ 어디 */}
          <FormStep n={4} label="어디" last>
            <div className="flex items-center gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3">
              <MapPin className="h-4 w-4 shrink-0 text-[#94a3b8]" />
              <input
                value={form.location}
                onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))}
                placeholder="장소 (선택) — 적으면 네비로 바로 연결"
                className="w-full bg-transparent py-2.5 text-[15px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:outline-none"
              />
            </div>
          </FormStep>

          {/* 신규 등록 + 목록 고객 선택 시: 예약 확정 카톡 자동 발송 옵션 */}
          {!form.editingId && form.customerMode === 'list' && form.customerId ? (
            <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-xl bg-[#fef3c7] px-3 py-2.5">
              <input type="checkbox" checked={autoTalk} onChange={(e) => toggleAutoTalk(e.target.checked)} className="h-4 w-4 accent-[#c6982f]" />
              <span className="text-[13px] font-semibold leading-snug text-[#92400e]">
                고객에게 예약 확정 카톡 보내기 <span className="text-[11px] font-normal">(건당 소액 요금)</span>
              </span>
            </label>
          ) : null}

          {formError ? <p className="mt-2 text-[13px] font-semibold text-[#be123c]">{formError}</p> : null}
          <button
            type="button"
            onClick={() => void submitForm()}
            disabled={saving}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] py-3.5 text-[16px] font-extrabold text-white transition hover:brightness-110 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : form.editingId ? <CheckCircle2 className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            {form.editingId
              ? '수정 저장'
              : `${form.day.getMonth() + 1}/${form.day.getDate()}(${DAY_NAMES[form.day.getDay()]}) ${form.time} ${typeLabel(form.type)} 등록`}
          </button>
        </div>
      ) : null}

      {/* 하루 일정표 — 시간·이름·위치 목록. 대표 모드(FC 전체)에서만 — 직원은 아래
          '선택한 날의 일정 카드'와 내용이 같아 두 번 보이므로 뺀다. */}
      {admin ? (
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="text-[18px] font-extrabold text-[#0e1e3a]">
            {selectedDay.getMonth() + 1}월 {selectedDay.getDate()}일 ({DAY_NAMES[selectedDay.getDay()]}) {admin ? 'FC 일정' : '내 일정'}
            <span className="ml-2 text-[16px] font-extrabold text-[#2272eb]">{fcDayEvents.length}건</span>
          </div>
          <span className="hidden text-[12px] text-[#64748b] sm:inline">시간 · 이름 · 위치</span>
        </div>
        {renderDayRows(fcDayEvents, admin)}
      </div>
      ) : null}
      {renderEventPopover()}

      {/* 자동 확정 카톡 결과 안내 (등록 직후 잠깐 표시) */}
      {autoTalkNote ? (
        <div className="flex items-start gap-2 rounded-xl border border-[#c6982f]/40 bg-[#fdf7ea] px-3 py-2.5 text-[12px] font-semibold text-[#8a6a1f]">
          <MessageCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {autoTalkNote}
        </div>
      ) : null}

      {byStaff && admin ? (
        /* ─── 직원별 보기 (관리자) — 이번 주 일정을 이름별 접이식 섹션으로 ─── */
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-bold text-slate-100">
              직원별 일정{' '}
              <span className="font-medium text-slate-500">
                ({weekStart.getMonth() + 1}/{weekStart.getDate()} ~ {addDays(weekStart, 6).getMonth() + 1}/{addDays(weekStart, 6).getDate()} · 위 주간 띠로 주 이동)
              </span>
            </div>
            <span className="rounded-full border border-[#c6982f]/40 bg-[#c6982f]/10 px-2 py-0.5 text-[10px] font-bold text-[#b0821f]">관리자 보기</span>
          </div>
          {loading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> 일정을 불러오는 중…
            </div>
          ) : staffGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-700 py-8 text-center text-[12px] text-slate-500">표시할 직원이 없습니다.</div>
          ) : (
            <div className="space-y-2">
              {staffGroups.map((g) => {
                const open = expanded.has(g.id)
                return (
                  <div key={g.id} className="overflow-hidden rounded-xl border border-slate-800">
                    <button
                      type="button"
                      onClick={() =>
                        setExpanded((prev) => {
                          const next = new Set(prev)
                          if (next.has(g.id)) next.delete(g.id)
                          else next.add(g.id)
                          return next
                        })
                      }
                      className="flex w-full items-center gap-2 bg-slate-950 px-3 py-2.5 text-left transition active:bg-white"
                    >
                      <UserRound className="h-4 w-4 shrink-0 text-indigo-500" />
                      <span className="font-semibold text-slate-100">{g.name}</span>
                      <span
                        className={[
                          'rounded-full px-2 py-0.5 text-[10px] font-bold',
                          g.events.length > 0 ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-950 text-slate-500 border border-slate-800'
                        ].join(' ')}
                      >
                        {g.events.length > 0 ? `${g.events.length}건` : '일정 없음'}
                      </span>
                      <ChevronDown className={['ml-auto h-4 w-4 shrink-0 text-slate-400 transition-transform', open ? 'rotate-180' : ''].join(' ')} />
                    </button>
                    {open ? (
                      g.events.length === 0 ? (
                        <div className="bg-white px-3 py-3 text-[11px] text-slate-500">이번 주 등록된 일정이 없습니다.</div>
                      ) : (
                        <div className="space-y-1 bg-white p-2">
                          {g.events.map((ev) => {
                            const d = new Date(Date.parse(ev.startsAt))
                            return (
                              <div key={ev.id} className="flex items-center gap-2 rounded-lg bg-slate-950 px-2.5 py-1.5 text-[12px]">
                                <span className="w-20 shrink-0 tabular-nums text-slate-500">
                                  {d.getMonth() + 1}/{d.getDate()}({DAY_NAMES[d.getDay()]}) {String(d.getHours()).padStart(2, '0')}:{String(d.getMinutes()).padStart(2, '0')}
                                </span>
                                <span className={['shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold', typeBadgeClass(ev.type)].join(' ')}>{typeLabel(ev.type)}</span>
                                <span className="min-w-0 truncate font-semibold text-slate-100">{ev.customerName || ev.title}</span>
                                {ev.location ? (
                                  <span className="ml-auto inline-flex min-w-0 shrink items-center gap-0.5 truncate text-[11px] text-slate-500">
                                    <MapPin className="h-3 w-3 shrink-0" /> <span className="truncate">{ev.location}</span>
                                  </span>
                                ) : null}
                                {ev.status === 'done' ? <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold text-emerald-600">완료</span> : null}
                              </div>
                            )
                          })}
                        </div>
                      )
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        /* ─── 선택한 날의 일정 카드 ─── */
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <div className="text-[18px] font-extrabold text-[#0e1e3a]">
              {selectedDay.getMonth() + 1}월 {selectedDay.getDate()}일 ({DAY_NAMES[selectedDay.getDay()]}) 내 일정
              <span className="ml-2 text-[16px] font-extrabold text-[#2272eb]">{dayEvents.length}건</span>
            </div>
            {sameDay(selectedDay, today) ? <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-600">오늘</span> : null}
          </div>
          {loading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> 일정을 불러오는 중…
            </div>
          ) : dayEvents.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-700 py-8 text-center text-[12px] text-slate-500">
              이 날의 일정이 없습니다. 위의 <b className="text-slate-300">AI 등록</b>이나 <b className="text-slate-300">일정 등록</b>으로 추가하세요.
            </div>
          ) : (
            <div className="space-y-2.5">
              {dayEvents.map((ev) => (
                <EventCard
                  key={ev.id}
                  event={ev}
                  today={today}
                  onChanged={load}
                  onEdit={openEdit}
                  onRegisterNext={(type, customerId, hint) => openCreate(type, { customerId, hint })}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// --- 일정 카드 ----------------------------------------------------------------

function EventCard({
  event,
  today,
  onChanged,
  onEdit,
  onRegisterNext
}: {
  event: ScheduleWithCustomer
  today: Date
  onChanged: () => void
  onEdit: (ev: ScheduleWithCustomer) => void
  onRegisterNext: (type: ScheduleType, customerId?: string, hint?: string) => void
}): JSX.Element {
  const { session } = useSession()
  // 만남 기록 창 (어떤 상담을 했는지) — 저장하면 완료 처리
  const [recordOpen, setRecordOpen] = useState(false)
  const [analysisNote, setAnalysisNote] = useState<string | undefined>()

  // 카톡 공유 / 알림톡 발송
  const [sendingTalk, setSendingTalk] = useState(false)
  const [notifyNote, setNotifyNote] = useState<string | undefined>()

  // 완료 일정: 메모·주소만 수정 (승인 범위)
  const [editDone, setEditDone] = useState(false)
  const [doneMemo, setDoneMemo] = useState(event.memo ?? '')
  const [doneLocation, setDoneLocation] = useState(event.location ?? '')
  const [doneSaving, setDoneSaving] = useState(false)

  const started = Date.parse(event.startsAt) <= Date.now()
  const eventDay = startOfDay(new Date(Date.parse(event.startsAt)))
  const isPastOrToday = eventDay.getTime() <= today.getTime()
  const isActive = event.status === 'planned' && isPastOrToday
  const isPlanned = event.status === 'planned'
  const isDone = event.status === 'done'
  const isCancelled = event.status === 'cancelled'
  // DB(리드)에서 상담 잡기로 넘어온 일정 — 메모가 'DB 상담 약속…'으로 생성된다.
  const isDbLead = !!event.leadId || (event.memo ?? '').includes('DB 상담 약속')
  // 위 'DB 고객 정보' 칸이 떴으면, 같은 내용을 한 줄로 뭉친 원본 약속 메모는 아래에 다시 보여 주지 않는다.
  // (아직 찾는 중이면 undefined, 찾지 못했으면 false)
  const [leadShown, setLeadShown] = useState<boolean | undefined>(undefined)
  const memoIsBooking = (event.memo ?? '').trimStart().startsWith('DB 상담 약속')

  /** 개인일정처럼 만남이 아닌 일정은 기록 없이 완료만 */
  const markDone = async (): Promise<void> => {
    const res = await updateScheduleStatus(event.id, 'done')
    setAnalysisNote(res.ok ? undefined : res.error)
    if (res.ok) onChanged()
  }

  const cancel = async (): Promise<void> => {
    if (typeof window !== 'undefined' && !window.confirm('이 일정을 취소 처리할까요?')) return
    const res = await updateScheduleStatus(event.id, 'cancelled')
    if (res.ok) onChanged()
  }

  /** 미팅 안내 문구를 OS 공유창(카톡 방 선택)으로 — 미지원 환경은 클립보드 복사. */
  const shareKakao = async (): Promise<void> => {
    const outcome = await shareMeetingText(buildMeetingMessage(event, session.name))
    setNotifyNote(outcome === 'copied' ? '안내 문구를 복사했어요 — 카톡에 붙여넣기 하세요.' : undefined)
  }

  /** 고객에게 알림톡 발송 (전화번호는 서버에서만 조회). */
  const sendTalk = async (): Promise<void> => {
    const who = event.customerName ?? '고객'
    if (!window.confirm(`${who}님에게 미팅 안내 알림톡을 보낼까요?\n(건당 소액의 발송 요금이 발생합니다)`)) return
    setSendingTalk(true)
    const res = await sendMeetingAlimtalk(event.id, 'confirm')
    setSendingTalk(false)
    setNotifyNote(res.message)
  }

  const saveDoneEdit = async (): Promise<void> => {
    setDoneSaving(true)
    const res = await updateScheduleEvent(event.id, { memo: doneMemo, location: doneLocation })
    setDoneSaving(false)
    if (res.ok) {
      setEditDone(false)
      onChanged()
    }
  }

  const remove = async (): Promise<void> => {
    const who = event.customerName ? `${event.customerName} · ` : ''
    if (typeof window !== 'undefined' && !window.confirm(`이 일정(${who}${typeLabel(event.type)})을 완전히 삭제할까요?\n삭제하면 되돌릴 수 없습니다.`)) return
    const res = await deleteScheduleRecord(event.id)
    if (!res.ok) {
      setAnalysisNote(res.error)
      return
    }
    onChanged()
  }

  return (
    <div
      className={[
        'rounded-xl border p-3 transition',
        isActive && started ? 'border-indigo-300 bg-indigo-50/30' : 'border-slate-800 bg-white',
        isCancelled ? 'opacity-50' : ''
      ].join(' ')}
    >
      <div className="flex items-start gap-2">
        <div className="flex min-h-[40px] min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className={['rounded-full px-2.5 py-1 text-[11px] font-bold', typeBadgeClass(event.type)].join(' ')}>{typeLabel(event.type)}</span>
          {event.customerName ? (
            <span className="inline-flex items-center gap-1 text-sm font-semibold text-slate-100">
              <UserRound className="h-3.5 w-3.5 text-slate-500" />
              {isDbLead ? (
                <span className="rounded-full bg-[#fef3c7] px-1.5 py-0.5 text-[10px] font-extrabold text-[#92400e]">DB</span>
              ) : null}
              {event.customerName}
              {!event.customerId && !isDbLead ? <span className="text-[9px] font-medium text-slate-500">(직접입력)</span> : null}
            </span>
          ) : (
            <span className="text-sm text-slate-400">{event.type === 'personal' ? '개인 일정' : '고객 미지정'}</span>
          )}
          <span className="text-[12px] tabular-nums text-slate-500 sm:ml-auto">
            {hhmm(event.startsAt)}
            {/* 종료가 시작보다 뒤일 때만 범위 표시 — 완료 처리 시각이 시작보다 빨라 '17:00~16:27'로
                거꾸로 보이던 문제 방지. '진행중'은 상태 뱃지로만 표기(시간 중복 방지). */}
            {event.endsAt && Date.parse(event.endsAt) > Date.parse(event.startsAt) ? ` ~ ${hhmm(event.endsAt)}` : ''}
          </span>
          {isDone ? (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-600">완료</span>
          ) : isCancelled ? (
            <span className="rounded-full bg-slate-950 px-2 py-0.5 text-[10px] font-bold text-slate-500">취소</span>
          ) : isActive && started ? (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-600">진행중</span>
          ) : (
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-600">예정</span>
          )}
        </div>
        {isPlanned ? (
          <button
            type="button"
            onClick={() => onEdit(event)}
            aria-label="일정 수정"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#cbd5e1] bg-white text-[#334155] transition hover:border-[#2272eb] hover:text-[#1b64da]"
          >
            <Pencil className="h-5 w-5" />
          </button>
        ) : null}
        {isDone ? (
          <button
            type="button"
            onClick={() => {
              setDoneMemo(event.memo ?? '')
              setDoneLocation(event.location ?? '')
              setEditDone((v) => !v)
            }}
            aria-label="메모·주소 수정"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#cbd5e1] bg-white text-[#334155] transition hover:border-[#2272eb] hover:text-[#1b64da]"
          >
            <Pencil className="h-5 w-5" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void remove()}
          aria-label="일정 삭제"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#cbd5e1] bg-white text-[#334155] transition hover:border-rose-300 hover:text-rose-600"
        >
          <Trash2 className="h-5 w-5" />
        </button>
      </div>

      {/* 고객 연락처 — 누르면 전화. DB 상담 일정은 아래 'DB 고객 정보' 칸에 번호가 있으므로, 그 칸을 찾지 못했을 때만 보인다 */}
      {event.customerPhone && (!isDbLead || leadShown === false) ? (
        <div className="mt-1 flex items-center gap-1 text-[#475569]">
          <Phone className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
          <PhoneLink phone={event.customerPhone} className="inline-flex min-h-[36px] items-center text-[15px] font-bold tabular-nums text-[#0e1e3a]">
            {phoneText(event.customerPhone)}
          </PhoneLink>
        </div>
      ) : null}

      {/* DB(리드) 상담 일정 — 그 DB 고객 정보 전체 */}
      {isDbLead ? <ScheduleLeadInfo leadId={event.leadId} name={event.customerName} location={event.location} compactTitle onResolved={setLeadShown} /> : null}

      {/* 장소 + 네비 */}
      {event.location ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[12px] text-slate-400">
            <MapPin className="h-3.5 w-3.5 text-slate-500" /> {event.location}
          </span>
          <MapNavButtons location={event.location} />
        </div>
      ) : null}

      {/* 예정 일정: 고객에게 카톡 안내 (알림톡 자동 발송 + 무료 공유 폴백) */}
      {isPlanned && event.type !== 'personal' && event.type !== 'internal' ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void shareKakao()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-white px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:border-amber-300 hover:text-amber-700"
          >
            <Share2 className="h-3 w-3" /> 카톡 공유
          </button>
          {event.customerId ? (
            <button
              type="button"
              onClick={() => void sendTalk()}
              disabled={sendingTalk}
              className="inline-flex items-center gap-1 rounded-lg bg-[#fee500] px-2 py-1 text-[11px] font-semibold text-[#191919] transition hover:brightness-95 disabled:opacity-60"
            >
              {sendingTalk ? <Loader2 className="h-3 w-3 animate-spin" /> : <MessageCircle className="h-3 w-3" />} 고객에게 카톡 안내
            </button>
          ) : null}
          {notifyNote ? <span className="text-[11px] text-slate-500">{notifyNote}</span> : null}
        </div>
      ) : null}

      {/* 진행중/당일: 만남 기록 쓰기 → 저장하면 완료 (약속 메모는 그대로 남는다) */}
      {isActive ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <button type="button" onClick={() => void cancel()} className="text-[11px] text-slate-500 hover:text-rose-600">
            일정 취소
          </button>
          {isMeeting(event) ? (
            <button
              type="button"
              onClick={() => setRecordOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0e1e3a] px-3.5 py-2 text-[13px] font-extrabold text-[#e6c877] transition hover:brightness-110"
            >
              <NotebookPen className="h-4 w-4" /> 만남 기록 쓰기
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void markDone()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-[12px] font-bold text-emerald-700 transition hover:bg-emerald-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> 완료
            </button>
          )}
        </div>
      ) : null}
      {analysisNote ? <p className="mt-1.5 text-[11px] font-semibold text-[#be123c]">{analysisNote}</p> : null}

      {/* 완료: 메모·주소 수정 (승인 범위: 이 둘만) */}
      {isDone && editDone ? (
        <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
          <div className="mb-1 text-[11px] font-semibold text-slate-300">메모 수정</div>
          <textarea
            value={doneMemo}
            onChange={(e) => setDoneMemo(e.target.value)}
            className="h-20 w-full rounded-lg border border-slate-800 bg-white px-3 py-2 text-[13px] leading-6 text-slate-100 focus:outline-none"
          />
          <div className="mb-1 mt-2 text-[11px] font-semibold text-slate-300">장소/주소 수정</div>
          <input
            value={doneLocation}
            onChange={(e) => setDoneLocation(e.target.value)}
            className="w-full rounded-lg border border-slate-800 bg-white px-3 py-2 text-[13px] text-slate-100 focus:outline-none"
          />
          <div className="mt-2 flex justify-end gap-1.5">
            <button type="button" onClick={() => setEditDone(false)} className="rounded-lg border border-slate-800 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-400">
              취소
            </button>
            <button
              type="button"
              onClick={() => void saveDoneEdit()}
              disabled={doneSaving}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-500 disabled:opacity-60"
            >
              {doneSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} 저장
            </button>
          </div>
        </div>
      ) : null}

      {/* 완료: 메모 + AI 비서 분석 */}
      {isDone && !editDone && event.memo && event.memo.trim() !== recordNoteOf(event) && !(leadShown && memoIsBooking) ? (
        <div className="mt-3 whitespace-pre-wrap rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-[12px] leading-6 text-slate-300">{event.memo}</div>
      ) : null}
      {isDone && !editDone ? (
        <div className="mt-2 space-y-1.5">
          <MeetingRecordBody event={event} />
          {isMeeting(event) ? (
            <button type="button" onClick={() => setRecordOpen(true)} className="inline-flex items-center gap-1 text-[12px] font-bold text-[#0e1e3a] underline-offset-2 hover:underline">
              <NotebookPen className="h-3.5 w-3.5" /> {recordNoteOf(event) ? '만남 기록 고치기' : '만남 기록 쓰기'}
            </button>
          ) : null}
        </div>
      ) : null}
      {recordOpen ? (
        <MeetingRecordSheet
          event={event}
          onClose={() => setRecordOpen(false)}
          onSaved={(info) => {
            setRecordOpen(false)
            setAnalysisNote(info.warning)
            onChanged()
          }}
        />
      ) : null}
      {isDone && !editDone && event.aiBrief ? <AiBriefBox brief={event.aiBrief} customerId={event.customerId} onRegisterNext={onRegisterNext} /> : null}
    </div>
  )
}

function AiBriefBox({
  brief,
  customerId,
  onRegisterNext
}: {
  brief: ScheduleAiBrief
  customerId?: string
  onRegisterNext: (type: ScheduleType, customerId?: string, hint?: string) => void
}): JSX.Element {
  // 기본 접힘 — 헤더를 눌러야 분석 내용이 보인다 (대표 지시: "눌러야 보이게").
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-2 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 text-[11px] font-bold text-indigo-700"
      >
        <Sparkles className="h-3.5 w-3.5" /> AI 비서 분석
        <span className="ml-1 font-medium text-indigo-400">{open ? '접기' : '보기'}</span>
        <ChevronDown className={['ml-auto h-4 w-4 transition-transform', open ? 'rotate-180' : ''].join(' ')} />
      </button>
      {open ? (
        <div className="mt-2">
          <p className="text-[12px] leading-6 text-slate-200">{brief.summary}</p>
          {brief.todos.length > 0 ? (
            <ul className="mt-1.5 space-y-0.5">
              {brief.todos.map((t, i) => (
                <li key={i} className="flex items-start gap-1.5 text-[12px] leading-5 text-slate-300">
                  <span className="mt-0.5 text-indigo-500">☐</span> {t}
                </li>
              ))}
            </ul>
          ) : null}
          {brief.next ? (
            <button
              type="button"
              onClick={() => onRegisterNext(brief.next!.type as ScheduleType, customerId, brief.next!.suggestion)}
              className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-indigo-300 bg-white px-3 py-1.5 text-[11px] font-bold text-indigo-600 transition hover:bg-indigo-50"
            >
              <Plus className="h-3 w-3" /> {brief.next.suggestion} → 등록
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

