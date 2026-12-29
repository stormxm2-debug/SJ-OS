import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Users,
  UploadCloud,
  Loader2,
  AlertTriangle,
  PhoneCall,
  Clock,
  CheckCircle2,
  ArrowRightLeft,
  Trash2,
  ListChecks,
  UserRound,
  Tag,
  Plus,
  X,
  UserPlus,
  ShieldQuestion,
  FileSearch,
  MapPin,
  CalendarPlus,
  CalendarDays,
  StickyNote,
  Phone,
  Pencil,
  Search,
  MessageSquareText,
  ChevronDown,
  FileText,
  Settings2
} from 'lucide-react'
import MapNavButtons from '@renderer/components/ui/MapNavButtons'
import LeadBookingSheet from '@renderer/components/leads/LeadBookingSheet'
import ScheduleLeadInfo from '@renderer/components/schedule/ScheduleLeadInfo'
import { listPurchases, purchaseBalances, thisMonth, type LeadPurchase } from '@renderer/services/commercial/leadPurchaseService'
import AddressSearchModal, { formatPickedAddress, type PickedAddress } from '@renderer/components/leads/AddressSearchModal'
import ConsultationScriptModal from '@renderer/components/leads/ConsultationScriptModal'
import MonthView, { type MonthEvent } from '@renderer/components/schedule/MonthView'
import { kstDayKey } from '@renderer/services/schedule/calendarMonth'
import { typeStyle } from '@renderer/services/schedule/typeColors'
import { listScheduleEvents } from '@renderer/services/commercial/scheduleService'
import type { ScheduleWithCustomer } from '@renderer/services/commercial/supabaseScheduleAdapter'
import MeetingRecordSheet from '@renderer/components/schedule/MeetingRecordSheet'
import MeetingRecordList, { MeetingRecordBody } from '@renderer/components/schedule/MeetingRecordList'
import { isMeeting, leadTimeline, monthSummary, nextMeetingType, recordNoteOf, unrecorded, type MeetingType } from '@renderer/services/meeting/meetingRecord'

/** DB 메모(주소·지역 열)에서 길찾기용 주소를 뽑는다(가장 상세한 세그먼트). */
/** 길찾기·상담 장소용 주소 — FC가 고친 주소 > 만든 주소 칸 > 메모에서 추정 */
function leadAddress(l: Lead): string {
  const edited = l.fcEdits?.['주소']?.trim()
  if (edited) return edited
  const made = leadFields(l.memo).find((f) => f.label === '주소')?.value
  return made || addressForNav(l.memo ?? '')
}

function addressForNav(memo: string): string {
  const parts = memo
    .split(/[/|·]/)
    .map((s) => s.trim().replace(/^[^:：]{1,12}[:：]\s*/, '').trim())
    .filter(Boolean)
  const addrRe = /(특별시|광역시|[가-힣]+도|시|군|구|읍|면|동|로|길|리|번지|\d)/
  const addrLike = parts.filter((p) => addrRe.test(p)).sort((a, b) => b.length - a.length)
  return (addrLike[0] ?? parts[0] ?? memo).trim()
}
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import type { View } from '@renderer/navigation/types'
import { isAdminRole, isBackOffice } from '@renderer/navigation/roleAccess'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import { createCustomer, listCustomers } from '@renderer/services/commercial/customerService'
import { setHubCustomer } from '@renderer/services/insurance-hub/insuranceHubStore'
import type { CustomerRecord } from '@shared/commercial/models'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import {
  distributeLeads,
  assignLeadsTo,
  assignByCounts,
  listExistingLeadContacts,
  listRegionMapping,
  listCustomerAddresses,
  saveRegionMapping,
  listAllLeads,
  listMyLeads,
  listSalesStaff,
  unassignLeads,
  transferLeads,
  deleteLeads,
  listLeadTransfers,
  type LeadTransfer,
  markCalled,
  saveLeadNote,
  parseLeadMemo,
  leadFields,
  saveLeadEdits,
  setLeadDone,
  leadPersonInfo,
  recordCallOutcome,
  CALL_OUTCOME_LABEL,
  isMissOutcome,
  type CallOutcome,
  MAX_CALL_ATTEMPTS,
  reassignLead,
  updateLeadStatus,
  linkLeadCustomer,
  isOverdue,
  callDeadlineRemainingMs,
  listDbTypes,
  addDbType,
  deleteDbType,
  LEAD_STATUS_LABEL,
  LEAD_STATUS_FLOW,
  type Lead,
  type LeadInput,
  type LeadStatus,
  type LeadDbType,
  type LeadVendor,
  addVendor,
  deleteVendor,
  listVendors,
  listAllLeadsFull,
  type SalesStaff
} from '@renderer/services/commercial/leadService'
import { parseLeadFiles } from '@renderer/services/commercial/leadImport'
import { buildSummary, type LeadSummary } from '@renderer/services/commercial/leadSummary'
import { copySummaryPng, downloadSummaryPng } from '@renderer/services/commercial/leadSummaryImage'
import { affinityTop, analyzeLeads, customerAffinity, equalCounts, markDuplicates, planByCounts, planByRegion, toCount, type RegionLevel } from '@renderer/services/commercial/leadPlan'
import FileDropZone from '@renderer/components/ui/FileDropZone'

const RT_TABLES = ['leads', 'lead_db_types', 'lead_vendors', 'lead_transfers']

const STATUS_CHIP: Record<LeadStatus, string> = {
  new: 'bg-[#f1f5f9] text-[#334155]',
  absent: 'bg-[#fef3c7] text-[#92400e]',
  recall: 'bg-[#fef3c7] text-[#92400e]',
  called: 'bg-[#e8f3ff] text-[#1b64da]',
  appointment: 'bg-[#e8f3ff] text-[#1b64da]',
  consulting: 'bg-[#e8f3ff] text-[#1b64da]',
  contracted: 'bg-[#d1fae5] text-[#065f46]',
  rejected: 'bg-[#ffe4e6] text-[#be123c]',
  invalid: 'bg-[#f1f5f9] text-[#475569]',
  fail: 'bg-[#ffe4e6] text-[#be123c]'
}

/** FC가 진행하며 체크하는 카테고리 칩 (미콜은 초기 상태라 제외). */
const PROGRESS_STATUSES: LeadStatus[] = LEAD_STATUS_FLOW.filter((s) => s !== 'new')

/** 화면 위 숫자 카드 = 상태 필터 */
type StatusTab = 'all' | 'new' | 'overdue' | 'progress' | 'contracted' | 'closed'
const IN_PROGRESS = new Set<LeadStatus>(['absent', 'recall', 'called', 'appointment', 'consulting'])
const CLOSED = new Set<LeadStatus>(['rejected', 'invalid', 'fail'])
function inTab(l: Lead, tab: StatusTab): boolean {
  if (tab === 'all') return true
  if (tab === 'new') return l.status === 'new'
  if (tab === 'overdue') return isOverdue(l)
  if (tab === 'progress') return IN_PROGRESS.has(l.status)
  if (tab === 'contracted') return l.status === 'contracted'
  return CLOSED.has(l.status)
}

/** 고객 전환을 제안할 상태 (통화가 성사된 이후 단계). */
const CONVERTIBLE = new Set<LeadStatus>(['called', 'appointment', 'consulting', 'contracted'])

/** 남은 콜 시간 표시 문구. */
function remainLabel(lead: Lead): { text: string; tone: string } {
  if (lead.status !== 'new') return { text: LEAD_STATUS_LABEL[lead.status], tone: 'text-[#64748b]' }
  const ms = callDeadlineRemainingMs(lead)
  if (ms === null) return { text: '배정 대기', tone: 'text-[#64748b]' }
  if (ms <= 0) return { text: `미콜 ${Math.floor(-ms / 3_600_000)}시간 초과`, tone: 'text-[#be123c] font-bold' }
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return { text: `콜 마감 ${h}시간 ${m}분 남음`, tone: h < 3 ? 'text-[#92400e] font-semibold' : 'text-[#64748b]' }
}

/** "이름, 전화, 유입경로" 줄(엑셀 탭 또는 콤마) → LeadInput[]. */
function parsePaste(text: string): LeadInput[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\t|,|\|/).map((p) => p.trim())
      return { name: parts[0] ?? '', phone: parts[1] || undefined, source: parts[2] || undefined, memo: parts[3] || undefined }
    })
    .filter((l) => l.name)
}

export default function LeadDistributionPage(): JSX.Element {
  const { session } = useSession()
  const { navigate } = useNavigation()
  // 대표·관리자도 '직원 모드'에서는 FC 화면(내 DB만, 콜·메모 중심)으로 본다
  const { mode } = useAppMode()
  const admin = isAdminRole(session.role) && mode === 'ceo'
  // 총무·대표·관리자: 남의 DB라도 '그 DB의 담당 FC 고객'으로 전환 가능 (RLS가 실제 경계).
  // 단, 대표가 '직원 모드'면 FC와 똑같이 — 남의 DB 전환 버튼은 숨긴다.
  const canConvertForFc = (isAdminRole(session.role) || isBackOffice(session.role)) && mode === 'ceo'
  // FC: 이번 달 내가 산 DB 건수 · 받은 건수 · 남은 건수
  const [myPurchases, setMyPurchases] = useState<LeadPurchase[]>([])
  useEffect(() => {
    if (admin || !session.id) return
    void listPurchases(thisMonth(), session.id).then(setMyPurchases)
  }, [admin, session.id])
  const [openDetail, setOpenDetail] = useState<Set<string>>(new Set()) // 대표 화면: 다른 FC DB 상세 펼침
  const [settingsOpen, setSettingsOpen] = useState(false) // 대표 화면: 종류·업체 관리 펼침

  const [leads, setLeads] = useState<Lead[]>([])
  // 작업 중 카드(이번에 콜·상태·메모를 건드린 것) — 탭 필터와 상관없이 제자리에 남긴다
  const [stickyIds, setStickyIds] = useState<Set<string>>(new Set())
  const stick = (id: string): void => setStickyIds((s0) => (s0.has(id) ? s0 : new Set(s0).add(id)))
  // FC가 고친 고객 정보 (카드별 입력 중 값)
  const [editDrafts, setEditDrafts] = useState<Record<string, Record<string, string>>>({})
  const [editBusyId, setEditBusyId] = useState<string | null>(null)
  // 정보 수정은 인라인 대신 메모창(모달)으로 — 카드가 깔끔해진다.
  const [editLead, setEditLead] = useState<Lead | null>(null)
  // 주소 검색 모달 — 통화하며 주소 확인용. onPick 있으면 수정칸에 바로 넣는다(없으면 복사만).
  const [addrSearch, setAddrSearch] = useState<{ onPick?: (a: PickedAddress) => void } | null>(null)
  // 관리 제도 설명 멘트 모달 — 통화 중 고객 설명용. 대표/관리자만 수정(전 직원 공유).
  const [scriptOpen, setScriptOpen] = useState(false)
  // FC 메모 — 카드마다 늘 열려 있는 입력칸(초안) + 빠른 문구
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [noteBusyId, setNoteBusyId] = useState<string | null>(null)
  const draftOf = (l: Lead): string => drafts[l.id] ?? l.fcNote ?? ''
  const patchLead = (id: string, patch: Partial<Lead>): void => setLeads((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  const saveNote = async (l: Lead, text?: string): Promise<void> => {
    stick(l.id)
    const value = (text ?? draftOf(l)).trim()
    setNoteBusyId(l.id)
    const res = await saveLeadNote(l.id, value)
    setNoteBusyId(null)
    if (!res.ok) {
      window.alert(res.error ?? '메모 저장 실패')
      return
    }
    patchLead(l.id, { fcNote: value || null, fcNoteAt: value ? new Date().toISOString() : null })
    setDrafts((d) => {
      const n = { ...d }
      delete n[l.id]
      return n
    })
  }
  const saveEdits = async (l: Lead): Promise<void> => {
    stick(l.id)
    const merged = { ...(l.fcEdits ?? {}), ...(editDrafts[l.id] ?? {}) }
    setEditBusyId(l.id)
    const res = await saveLeadEdits(l.id, merged)
    setEditBusyId(null)
    if (!res.ok) {
      window.alert(res.error ?? '저장 실패')
      return
    }
    patchLead(l.id, { fcEdits: res.edits ?? null })
    setEditDrafts((d) => {
      const n = { ...d }
      delete n[l.id]
      return n
    })
  }
  const toggleDone = async (l: Lead): Promise<void> => {
    const res = await setLeadDone(l.id, !l.fcDoneAt)
    if (!res.ok) {
      window.alert(res.error ?? '완료 표시 실패')
      return
    }
    patchLead(l.id, { fcDoneAt: res.at ?? null })
    setStickyIds((s0) => {
      const n = new Set(s0)
      n.delete(l.id)
      return n
    })
  }

  const addQuick = (l: Lead, phrase: string): void => {
    const cur = draftOf(l).trim()
    setDrafts((d) => ({ ...d, [l.id]: cur ? `${phrase}\n${cur}` : phrase }))
  }

  // 부재 1·2·3차 → 3차면 다른 FC와 교환 권장
  const [swapTo, setSwapTo] = useState<Record<string, string>>({})
  const doOutcome = async (l: Lead, round: number, outcome: CallOutcome): Promise<void> => {
    stick(l.id)
    const res = await recordCallOutcome(l, round, outcome)
    if (!res.ok || !res.patch) {
      window.alert(res.error ?? '통화 결과 저장 실패')
      return
    }
    patchLead(l.id, res.patch)
    setDrafts((d) => {
      const x = { ...d }
      delete x[l.id]
      return x
    })
    const log = res.patch.callLog ?? []
    if (log.length >= MAX_CALL_ATTEMPTS && log.every((r) => isMissOutcome(r.outcome))) {
      window.alert(`${l.name}님 3차 통화까지 연결이 안 됐습니다.\n\n카드 아래 '다른 FC와 교환'에서 받을 FC를 골라 넘겨 주세요.`)
    } else if (outcome === 'consult') {
      if (window.confirm(`${l.name}님 1차상담 체크했습니다. 지금 상담 일정을 잡을까요?`)) setBookingLead({ ...l, ...res.patch })
    }
  }

  const doSwap = async (l: Lead): Promise<void> => {
    const to = staff.find((x) => x.id === swapTo[l.id])
    if (!to) return
    if (!window.confirm(`${l.name}님 DB를 ${to.name}님에게 넘길까요? (${l.callAttempts ?? 0}차 부재)`)) return
    const res = await transferLeads([l.id], to.id, `${l.callAttempts ?? 0}차 부재 — 교환`)
    if (!res.ok) {
      window.alert(res.error ?? '넘기기에 실패했습니다.')
      return
    }
    await load()
  }

  // 상담 잡기 시트
  const [bookingLead, setBookingLead] = useState<Lead | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [staff, setStaff] = useState<SalesStaff[]>([])
  const [, forceTick] = useState(0)

  // DB 종류(태그)
  const [dbTypes, setDbTypes] = useState<LeadDbType[]>([])
  const [selectedType, setSelectedType] = useState('') // 배정 시 태깅할 종류
  const [newType, setNewType] = useState('') // 관리: 새 종류 이름
  const [typeMsg, setTypeMsg] = useState('')
  // DB 업체(회사) — 여러 회사에서 들어오는 DB를 구분한다
  const [vendors, setVendors] = useState<LeadVendor[]>([])
  const [selectedVendor, setSelectedVendor] = useState('')
  const [newVendor, setNewVendor] = useState('')
  const [vendorMsg, setVendorMsg] = useState('')
  // FC별 개수 집계용 전체 리드(관리자). 최근 500건 제한 없이 끝까지.
  const [allLeads, setAllLeads] = useState<Lead[]>([])
  const [typeFilter, setTypeFilter] = useState('all') // 목록 필터
  const [statusTab, setStatusTab] = useState<StatusTab>('all') // 숫자 카드 = 상태 필터
  const [fcFilter, setFcFilter] = useState('all') // FC 카드를 누르면 그 FC 것만
  const [inputOpen, setInputOpen] = useState(false) // 관리자: DB 넣기 칸 펼침
  const [transferOpen, setTransferOpen] = useState(false) // 선택해서 넘기기/삭제 모드
  // 대표(관리자)도 영업을 하므로 목록을 '전체 DB'(관리) ↔ '내 DB'(본인 영업)로 전환해 본다.
  const [myLeads, setMyLeads] = useState<Lead[]>([])
  const [listView, setListView] = useState<'all' | 'mine'>('all')
  // 상담 집중 모드 — 메뉴 숨기고 좌: DB 리스트 / 우: 월간 일정. 전화하며 상담잡기 → 월간에 바로 등록.
  const [focus, setFocus] = useState(false)
  // 좁은 화면(휴대폰)의 집중 모드는 목록과 달력을 나란히 못 놓으므로 하나씩 바꿔 본다. PC(lg 이상)는 둘 다 보인다.
  const [focusPane, setFocusPane] = useState<'list' | 'month'>('list')
  // 휴대폰에서 방금 잡은 약속: 달력에 그 날짜 칸이 없으면(주말·다음 달) 그 날짜로 다시 열고(calStart), 칸이 화면 밖이면 보이는 곳까지 내린다.
  const [calStart, setCalStart] = useState('')
  const bookedDayRef = useRef('')
  const monthPaneRef = useRef<HTMLDivElement>(null)
  const [schedEvents, setSchedEvents] = useState<MonthEvent[]>([])
  // 월간 일정 블록을 눌렀을 때 상세를 보여주기 위해 원본 일정도 보관한다.
  const [schedRaw, setSchedRaw] = useState<ScheduleWithCustomer[]>([])
  const [schedDetail, setSchedDetail] = useState<ScheduleWithCustomer | null>(null)
  // 만남 기록 — DB 카드의 기록 목록에 쓰는 일정 전체(관리자는 FC 것도 보인다)와, 지금 열려 있는 기록 창.
  const [schedAll, setSchedAll] = useState<ScheduleWithCustomer[]>([])
  const [recordTarget, setRecordTarget] = useState<{ event?: ScheduleWithCustomer; leadId?: string; customerName?: string; defaultType?: MeetingType } | null>(null)
  const [recordWarn, setRecordWarn] = useState('')
  const loadSched = async (): Promise<void> => {
    const r = await listScheduleEvents()
    const all = r.events ?? []
    setSchedAll(all)
    const mine = all.filter((ev) => ev.staffId === session.id)
    setSchedRaw(mine)
    // 칸 표시 순서: 1.시간(MonthView 가 앞에 자동 표기) 2.군(지역) 3.이름
    setSchedEvents(
      mine.map((ev) => {
        const gun = (ev.location ?? '').trim()
        const who = (ev.customerName ?? '').trim()
        // 만남 기록을 쓴 일정은 앞에 ✓ 를 붙여 한눈에 구분한다.
        const label = `${recordNoteOf(ev) ? '✓ ' : ''}${[gun, who].filter(Boolean).join(' · ') || ev.title}`
        return { id: ev.id, startsAt: ev.startsAt, title: ev.title, type: ev.type, label, done: ev.status === 'done' }
      })
    )
  }
  useEffect(() => {
    void loadSched()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus])
  useEffect(() => {
    if (!bookedDayRef.current) return
    monthPaneRef.current?.querySelector(`[data-day="${bookedDayRef.current}"]`)?.scrollIntoView({ block: 'nearest' })
    bookedDayRef.current = ''
  }, [schedEvents])
  // 이번 달 만남 요약 + 기록을 아직 안 쓴 만남(최근 60일)
  const schedSummary = useMemo(() => {
    const d = new Date()
    return monthSummary(schedRaw, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }, [schedRaw])
  const schedUnrecorded = useMemo(() => unrecorded(schedRaw, Date.now()), [schedRaw])

  // 관리자 입력
  const [paste, setPaste] = useState('')
  const [busy, setBusy] = useState(false)
  const [distMsg, setDistMsg] = useState('')
  // 파일 업로드 판독 결과 (행별 선택 배정)
  const [imported, setImported] = useState<{ row: LeadInput; checked: boolean; dup?: boolean; dupReason?: string }[]>([])
  const [importSummary, setImportSummary] = useState('')
  // 배정 방식: 'auto' = 최소부하 자동, 그 외 = 선택한 직원 id
  const [assignMode, setAssignMode] = useState('auto')
  // 개수 지정 배정: 직원 id → 입력한 개수(문자열)
  const [counts, setCounts] = useState<Record<string, string>>({})
  // 지역별 FC 배정: 지역 → 담당 FC id 목록 / FC당 최대 건수 / 저장된 담당 지역
  const [regionMap, setRegionMap] = useState<Record<string, string[]>>({})
  const [regionCap, setRegionCap] = useState('')
  // 지역 통째 배정: 지역 → FC 1명 (빈 값 = 배정 안 함) / 배정 안 한 지역도 미배정으로 저장할지
  const [regionOne, setRegionOne] = useState<Record<string, string>>({})
  const [saveLeftover, setSaveLeftover] = useState(false)
  // 지역을 나누는 단위: 기본은 시·군·구(전남 화순군)
  const [regionLevel, setRegionLevel] = useState<RegionLevel>('sigungu')
  // 기존 고객 위치(담당 FC·주소) — 지역 배정 방식에 들어올 때 한 번 불러온다.
  // 지역별로 이번에 배정할 개수(빈칸 = 전부)
  const [regionLimit, setRegionLimit] = useState<Record<string, string>>({})
  const limits = useMemo(() => {
    const out: Record<string, number> = {}
    for (const [region, v] of Object.entries(regionLimit)) if (v.trim() !== '') out[region] = toCount(v)
    return out
  }, [regionLimit])
  const [custAddr, setCustAddr] = useState<{ fcId: string; address: string }[]>([])
  const [custLoaded, setCustLoaded] = useState(false)
  const [savedMap, setSavedMap] = useState<Record<string, string[]>>({})
  const [regionMsg, setRegionMsg] = useState('')
  // 방금 한 배분의 요약(이미지로 저장·복사). 개인정보 없이 건수만.
  const [lastSummary, setLastSummary] = useState<LeadSummary | null>(null)
  const [imgMsg, setImgMsg] = useState('')

  // 콜 완료한 내 리드 → 고객 전환 (보험 허브에 연결해 AI 도구로 직행)
  const [convertBusyId, setConvertBusyId] = useState<string | null>(null)
  const [converted, setConverted] = useState<Record<string, CustomerRecord>>({})

  const load = async (): Promise<void> => {
    const res = admin ? await listAllLeads() : await listMyLeads()
    setLeads(res.leads)
    setError(res.ok ? '' : res.error ?? '리드를 불러오지 못했습니다.')
    setLoading(false)
    if (admin) {
      void listAllLeadsFull().then((r) => setAllLeads(r.leads))
      // 대표 본인에게 배정된 DB('내 DB' 탭용)
      void listMyLeads().then((r) => setMyLeads(r.leads))
    }
    void listLeadTransfers().then(setTransfers)
  }

  // ── DB 넘기기 (FC → FC) ──
  const [transfers, setTransfers] = useState<LeadTransfer[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [transferTo, setTransferTo] = useState('')
  const [transferNote, setTransferNote] = useState('')
  const [transferBusy, setTransferBusy] = useState(false)
  const togglePick = (id: string): void =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const loadTypes = async (): Promise<void> => setDbTypes(await listDbTypes())
  const loadVendors = async (): Promise<void> => setVendors(await listVendors())
  const fcCounts = useMemo(() => {
    const m: Record<string, { total: number; uncalled: number }> = {}
    for (const l of allLeads) {
      if (!l.assignedFcId) continue
      const c = (m[l.assignedFcId] ??= { total: 0, uncalled: 0 })
      c.total += 1
      if (l.status === 'new') c.uncalled += 1
    }
    return m
  }, [allLeads])
  const addVendorName = async (): Promise<void> => {
    setVendorMsg('')
    const res = await addVendor(newVendor)
    if (!res.ok) {
      setVendorMsg(res.error ?? '추가 실패')
      return
    }
    setNewVendor('')
    await loadVendors()
  }
  const removeVendor = async (v: LeadVendor): Promise<void> => {
    if (typeof window !== 'undefined' && !window.confirm(`'${v.name}' 업체를 삭제할까요? (기존 DB의 업체 표시는 남습니다)`)) return
    const res = await deleteVendor(v.id)
    if (res.ok) {
      if (selectedVendor === v.name) setSelectedVendor('')
      await loadVendors()
    }
  }

  useEffect(() => {
    void load()
    void loadTypes()
    void loadVendors()
    // FC도 'DB 넘기기'에서 받을 FC를 골라야 하므로 영업 직원 목록은 모두 불러온다.
    void listSalesStaff().then(setStaff)
    if (admin) void listRegionMapping().then(setSavedMap)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin])
  useRealtimeSync(RT_TABLES, () => {
    void load()
    void loadTypes()
    void loadVendors()
  })

  // 남은 시간 실시간 갱신 (1분마다 리렌더).
  useEffect(() => {
    const t = window.setInterval(() => forceTick((n) => n + 1), 60_000)
    return () => window.clearInterval(t)
  }, [])

  const parsed = useMemo(() => parsePaste(paste), [paste])
  /** 이번에 배정할 리드 = 붙여넣기 + 업로드에서 체크된 행. */
  const pendingRows = useMemo(
    () => [...parsed, ...imported.filter((i) => i.checked).map((i) => i.row)],
    [parsed, imported]
  )
  const overdue = useMemo(() => leads.filter(isOverdue), [leads])
  const analysis = useMemo(() => analyzeLeads([...parsed, ...imported.map((i) => i.row)], regionLevel), [parsed, imported, regionLevel])
  // 지역 모드로 들어오거나 파일의 지역이 바뀌면, 아직 정하지 않은 지역은 저장된 담당 FC로 채운다.
  const regionKey = analysis.regions.map((r) => r.region).join('|')
  useEffect(() => {
    if (!admin || custLoaded || (assignMode !== 'region' && assignMode !== 'region-one')) return
    setCustLoaded(true)
    void listCustomerAddresses().then(setCustAddr)
  }, [admin, custLoaded, assignMode])
  const affinity = useMemo(() => customerAffinity(custAddr, regionLevel), [custAddr, regionLevel])
  const staffIds = useMemo(() => staff.map((st) => st.id), [staff])
  useEffect(() => {
    if (assignMode !== 'region') return
    setRegionMap((prev) => {
      const next = { ...prev }
      const top = affinityTop(affinity, analysis.regions.map((r) => r.region), staffIds, 1)
      for (const r of analysis.regions) if (!(r.region in next)) next[r.region] = savedMap[r.region] ?? top[r.region] ?? []
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignMode, regionKey, savedMap, affinity, staffIds])
  useEffect(() => {
    if (assignMode !== 'region-one') return
    setRegionOne((prev) => {
      const next = { ...prev }
      const top = affinityTop(affinity, analysis.regions.map((r) => r.region), staffIds, 1)
      for (const r of analysis.regions) if (!(r.region in next)) next[r.region] = savedMap[r.region]?.[0] ?? top[r.region]?.[0] ?? ''
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignMode, regionKey, savedMap, affinity, staffIds])
  const regionOneMap = useMemo(
    () => Object.fromEntries(Object.entries(regionOne).map(([region, id]) => [region, id ? [id] : []])),
    [regionOne]
  )
  const regionPreview = useMemo(
    () =>
      assignMode === 'region'
        ? planByRegion(pendingRows, regionMap, toCount(regionCap) || undefined, regionLevel, limits)
        : assignMode === 'region-one'
          ? planByRegion(pendingRows, regionOneMap, undefined, regionLevel, limits)
          : null,
    [assignMode, pendingRows, regionMap, regionCap, regionOneMap, regionLevel, limits]
  )
  const countSum = useMemo(() => staff.reduce((a, st) => a + toCount(counts[st.id]), 0), [staff, counts])
  const byStaff = useMemo(() => {
    const m = new Map<string, { fcId: string; name: string; total: number; uncalled: number; overdue: number }>()
    const sales = new Set(staff.map((st) => st.id))
    for (const l of leads) {
      const key = l.assignedFcId ?? 'none'
      // 직원별 현황에는 영업 라인만 — 총무·관리자 계정에 걸린 건은 표시하지 않는다(미배정은 표시)
      if (key !== 'none' && staff.length > 0 && !sales.has(key)) continue
      const name = l.assignedFcName ?? '미배정'
      const cur = m.get(key) ?? { fcId: key, name, total: 0, uncalled: 0, overdue: 0 }
      cur.total += 1
      if (l.status === 'new') cur.uncalled += 1
      if (isOverdue(l)) cur.overdue += 1
      m.set(key, cur)
    }
    return [...m.values()].sort((a, b) => b.overdue - a.overdue || b.uncalled - a.uncalled)
  }, [leads, staff])

  /** 파일 업로드 → 판독 → 미리보기(전체 체크 상태). */
  const importFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    setDistMsg('')
    const res = await parseLeadFiles(files)
    const failed = res.files.filter((f) => f.error)
    if (!res.ok) {
      setDistMsg(res.error ?? '파일 판독에 실패했습니다.')
      return
    }
    // 동일인 추정: 이미 등록된 리드·앞서 올린 목록·이번 파일 안에서 이름·번호가 비슷하면
    // 같은 사람으로 보고 기본 선택 해제한다 (필요하면 다시 체크해서 배정 가능).
    const existing = await listExistingLeadContacts()
    const pool = [...existing, ...imported.map((i) => ({ name: i.row.name, phone: i.row.phone ?? '' }))]
    const marks = markDuplicates(res.rows, pool)
    const items = res.rows.map((row, idx) => ({ row, checked: !marks[idx].dup, dup: marks[idx].dup, dupReason: marks[idx].reason }))
    const dupCount = items.filter((i) => i.dup).length
    const total = imported.length + items.length
    setImported((prev) => [...prev, ...items])
    setImportSummary(
      `${files.length > 1 || imported.length > 0 ? `총 ${total}건 (이번 ${items.length}건 추가)` : res.summary ?? `${items.length}건 판독`}${dupCount > 0 ? ` · 동일인 추정 ${dupCount}건(선택 해제됨)` : ''}`
    )
    const perFile = res.files.filter((f) => !f.error).map((f) => `${f.name} ${f.count}건`).join(' · ')
    const lines: string[] = []
    if (files.length > 1) lines.push(`📄 ${perFile}${res.summary && res.summary.includes('중복') ? ` — ${res.summary.split(' · ').filter((x) => x.includes('중복')).join(' · ')}` : ''}`)
    if (failed.length > 0) lines.push(`⚠ 읽지 못한 파일: ${failed.map((f) => `${f.name}(${f.error})`).join(', ')}`)
    setDistMsg(lines.join('\n'))
  }

  const distribute = async (): Promise<void> => {
    if (pendingRows.length === 0) {
      setDistMsg('배정할 리드가 없습니다 — 파일을 올리거나 붙여넣어 주세요.')
      return
    }
    const typeTag = selectedType ? `[${selectedType}] ` : ''
    if (assignMode === 'region-one') {
      const plan = planByRegion(pendingRows, regionOneMap, undefined, regionLevel, limits)
      if (!plan.ok) {
        setDistMsg(plan.error ?? '지역별 담당 FC를 골라 주세요.')
        return
      }
      const lines = plan.groups.map((g) => `${staff.find((st) => st.id === g.fcId)?.name ?? '직원'} ${g.rows.length}건`)
      const summary = [...lines]
      if (plan.leftover.length > 0) {
        summary.push(saveLeftover ? `미배정으로 저장 ${plan.leftover.length}건` : `남겨 둠(저장 안 함) ${plan.leftover.length}건`)
      }
      if (typeof window !== 'undefined' && !window.confirm(`${typeTag}아래대로 배정할까요?\n\n${summary.join('\n')}`)) return
      setBusy(true)
      setDistMsg('')
      const res = await assignByCounts(
        plan.groups.map((g) => ({ fc: { id: g.fcId, name: staff.find((st) => st.id === g.fcId)?.name ?? '' }, rows: g.rows })),
        saveLeftover ? plan.leftover : [],
        selectedType || undefined,
        selectedVendor || undefined
      )
      setBusy(false)
      if (!res.ok) {
        setDistMsg(res.error ?? '배정에 실패했습니다.')
        return
      }
      setDistMsg(
        `✅ ${typeTag}${res.assigned}건을 지역별로 배정했습니다 — ${lines.join(' · ')}${
          plan.leftover.length > 0 ? (saveLeftover ? `. 미배정 ${res.unassigned}건은 목록에서 재배정할 수 있어요` : `. 남은 ${plan.leftover.length}건은 목록에 그대로 있어요`) : ''
        }.`
      )
      setLastSummary(buildSummary({ dbType: [selectedVendor, selectedType].filter(Boolean).join(' · ') || undefined, mode: 'region', groups: plan.groups.map((g) => ({ name: staff.find((st) => st.id === g.fcId)?.name ?? '직원', count: g.rows.length })), unassigned: saveLeftover ? res.unassigned : 0, regions: analysis.regions }))
      // 배정한 행은 목록에서 빼고, 안 한 행은 그대로 남겨 다음에 배정한다.
      if (saveLeftover) {
        setImported([])
        setImportSummary('')
        setPaste('')
      } else {
        const done = new Set(plan.groups.flatMap((g) => g.rows))
        setImported((prev) => prev.filter((it) => !done.has(it.row)))
      }
      await load()
      return
    }
    if (assignMode === 'region') {
      const plan = planByRegion(pendingRows, regionMap, toCount(regionCap) || undefined, regionLevel, limits)
      if (!plan.ok) {
        setDistMsg(plan.error ?? '지역별 담당 FC를 확인해 주세요.')
        return
      }
      const lines = plan.groups.map((g) => `${staff.find((st) => st.id === g.fcId)?.name ?? '직원'} ${g.rows.length}건`)
      const summary = [...lines]
      if (plan.leftover.length > 0) summary.push(`미배정 ${plan.leftover.length}건 (지역 없음·담당 FC 없음·상한 초과)`)
      if (typeof window !== 'undefined' && !window.confirm(`${typeTag}아래대로 배정할까요?\n\n${summary.join('\n')}`)) return
      setBusy(true)
      setDistMsg('')
      const res = await assignByCounts(
        plan.groups.map((g) => ({ fc: { id: g.fcId, name: staff.find((st) => st.id === g.fcId)?.name ?? '' }, rows: g.rows })),
        plan.leftover,
        selectedType || undefined,
        selectedVendor || undefined
      )
      setBusy(false)
      if (!res.ok) {
        setDistMsg(res.error ?? '배정에 실패했습니다.')
        return
      }
      setDistMsg(`✅ ${typeTag}${res.assigned}건을 지역별로 배정했습니다 — ${lines.join(' · ')}${res.unassigned > 0 ? `. 미배정 ${res.unassigned}건은 목록에서 재배정할 수 있어요` : ''}.`)
      setLastSummary(buildSummary({ dbType: [selectedVendor, selectedType].filter(Boolean).join(' · ') || undefined, mode: 'region', groups: plan.groups.map((g) => ({ name: staff.find((st) => st.id === g.fcId)?.name ?? '직원', count: g.rows.length })), unassigned: res.unassigned, regions: analysis.regions }))
      setPaste('')
      setImported([])
      setImportSummary('')
      await load()
      return
    }
    if (assignMode === 'counts') {
      const plan = planByCounts(pendingRows, staff.map((st) => st.id), counts)
      if (!plan.ok) {
        setDistMsg(plan.error ?? '개수를 확인해 주세요.')
        return
      }
      const lines = plan.groups.map((g) => `${staff.find((st) => st.id === g.fcId)?.name ?? '직원'} ${g.rows.length}건`)
      if (plan.leftover.length > 0) lines.push(`미배정 ${plan.leftover.length}건`)
      if (typeof window !== 'undefined' && !window.confirm(`${typeTag}아래대로 배정할까요?\n\n${lines.join('\n')}`)) return
      setBusy(true)
      setDistMsg('')
      const res = await assignByCounts(
        plan.groups.map((g) => ({ fc: { id: g.fcId, name: staff.find((st) => st.id === g.fcId)?.name ?? '' }, rows: g.rows })),
        plan.leftover,
        selectedType || undefined,
        selectedVendor || undefined
      )
      setBusy(false)
      if (!res.ok) {
        setDistMsg(res.error ?? '배정에 실패했습니다.')
        return
      }
      setDistMsg(`✅ ${typeTag}${res.assigned}건을 배정했습니다 — ${lines.slice(0, plan.groups.length).join(' · ')}${res.unassigned > 0 ? `. 미배정 ${res.unassigned}건은 목록에서 재배정할 수 있어요` : ''}.`)
      setLastSummary(buildSummary({ dbType: [selectedVendor, selectedType].filter(Boolean).join(' · ') || undefined, mode: 'counts', groups: plan.groups.map((g) => ({ name: staff.find((st) => st.id === g.fcId)?.name ?? '직원', count: g.rows.length })), unassigned: res.unassigned, regions: analysis.regions }))
      setPaste('')
      setImported([])
      setImportSummary('')
      setCounts({})
      await load()
      return
    }
    setBusy(true)
    setDistMsg('')
    if (assignMode === 'auto') {
      const res = await distributeLeads(pendingRows, selectedType || undefined, selectedVendor || undefined)
      setBusy(false)
      if (!res.ok) {
        setDistMsg(res.error ?? '분배에 실패했습니다.')
        return
      }
      const names = Object.entries(res.perStaff)
        .map(([id, n]) => `${staff.find((s) => s.id === id)?.name ?? '직원'} ${n}건`)
        .join(' · ')
      setDistMsg(`✅ ${typeTag}${res.assigned}건을 자동 배정했습니다 — ${names}. 배정된 직원에게 알림이 전송됐어요.`)
      setLastSummary(buildSummary({ dbType: [selectedVendor, selectedType].filter(Boolean).join(' · ') || undefined, mode: 'auto', groups: Object.entries(res.perStaff).map(([id, n]) => ({ name: staff.find((st) => st.id === id)?.name ?? '직원', count: n })), unassigned: 0, regions: analysis.regions }))
    } else {
      const fc = staff.find((s) => s.id === assignMode)
      if (!fc) {
        setBusy(false)
        setDistMsg('배정할 직원을 다시 선택해 주세요.')
        return
      }
      const res = await assignLeadsTo(pendingRows, { id: fc.id, name: fc.name }, selectedType || undefined, selectedVendor || undefined)
      setBusy(false)
      if (!res.ok) {
        setDistMsg(res.error ?? '배정에 실패했습니다.')
        return
      }
      setDistMsg(`✅ ${typeTag}${res.assigned}건을 ${fc.name}님에게 배정했습니다. 알림이 전송됐어요.`)
      setLastSummary(buildSummary({ dbType: [selectedVendor, selectedType].filter(Boolean).join(' · ') || undefined, mode: 'single', groups: [{ name: fc.name, count: res.assigned }], unassigned: 0, regions: analysis.regions }))
    }
    setPaste('')
    setImported([])
    setImportSummary('')
    await load()
  }

  const addType = async (): Promise<void> => {
    setTypeMsg('')
    const res = await addDbType(newType)
    if (!res.ok) {
      setTypeMsg(res.error ?? '추가 실패')
      return
    }
    setNewType('')
    await loadTypes()
  }
  const removeType = async (t: LeadDbType): Promise<void> => {
    if (typeof window !== 'undefined' && !window.confirm(`'${t.name}' 종류를 삭제할까요? (기존 DB의 태그는 남습니다)`)) return
    const res = await deleteDbType(t.id)
    if (res.ok) {
      if (selectedType === t.name) setSelectedType('')
      await loadTypes()
    }
  }

  // 종류·FC 필터까지 적용한 목록 (숫자 카드 개수의 기준).
  // 대표(관리자)가 '내 DB(영업)' 탭을 켜면 본인 배정분(myLeads)만 소스로 쓴다.
  const baseLeads = useMemo(() => {
    const src = admin && listView === 'mine' ? myLeads : leads
    return src.filter(
      (l) => (typeFilter === 'all' || (l.dbType ?? '') === typeFilter) && (fcFilter === 'all' || (l.assignedFcId ?? 'none') === fcFilter)
    )
  }, [admin, listView, myLeads, leads, typeFilter, fcFilter])
  // + 상태 필터, 급한 순(24시간 초과 → 미콜 → 나머지)
  // 순서는 '완료 안 한 것 먼저, 배정 최신순'으로 고정 — 통화됨·상태를 바꿔도 카드가 움직이지 않는다.
  // 작업 중(이번에 손댄) 카드는 상태가 바뀌어도 지금 보는 칸에 남는다. [완료]를 눌러야 맨 아래로.
  const filteredLeads = useMemo(() => {
    const t = (l: Lead): number => Date.parse(l.assignedAt ?? l.createdAt) || 0
    return baseLeads
      .filter((l) => inTab(l, statusTab) || stickyIds.has(l.id))
      .sort((a, b) => (a.fcDoneAt ? 1 : 0) - (b.fcDoneAt ? 1 : 0) || t(b) - t(a) || a.id.localeCompare(b.id))
  }, [baseLeads, statusTab, stickyIds])
  // 똑같은 내용(이름·번호·메모 동일)은 한 칸만 — 중복 붙여넣기로 생긴 쌍둥이 DB를 합쳐 깔끔하게 보인다.
  const dedupedLeads = useMemo(() => {
    const seen = new Set<string>()
    const out: Lead[] = []
    for (const l of filteredLeads) {
      const key = [(l.name ?? '').trim(), (l.phone ?? '').trim(), (l.memo ?? '').trim()].join('\u0001')
      if (seen.has(key)) continue
      seen.add(key)
      out.push(l)
    }
    return out
  }, [filteredLeads])
  const tabCount = (t: StatusTab): number => baseLeads.filter((l) => inTab(l, t)).length

  const doCall = async (lead: Lead): Promise<void> => {
    stick(lead.id)
    const res = await markCalled(lead.id)
    if (res.ok) await load()
    else setError(res.error ?? '처리 실패')
  }

  const doStatus = async (lead: Lead, status: LeadStatus): Promise<void> => {
    stick(lead.id)
    // 미콜에서 벗어나는 첫 상태 변경이면 첫 접촉 시각도 함께 기록 (24h SLA 판정 근거).
    const res = await updateLeadStatus(lead.id, status, { stampFirstCall: !lead.firstCallAt && status !== 'new' })
    if (res.ok) await load()
    else setError(res.error ?? '상태 변경에 실패했습니다. 다시 시도해 주세요.')
  }

  /** 배정 취소 — 미배정으로 되돌려 다시 배정할 수 있게 한다. */
  const doUnassign = async (targets: Lead[], label: string): Promise<void> => {
    if (targets.length === 0) return
    if (typeof window !== 'undefined' && !window.confirm(`${label} 배정을 취소할까요?\n\n미배정으로 돌아가 다시 배정할 수 있습니다. (콜 기록·진행 상태는 초기화됩니다)`)) return
    const res = await unassignLeads(targets.map((l) => l.id))
    await load()
    if (!res.ok) setError(res.error ?? '배정 취소에 실패했습니다. 다시 시도해 주세요.')
    else setDistMsg(`배정 취소 ${res.count}건 — 미배정으로 돌아갔습니다. 위에서 다시 배정하거나 목록의 '재배정'으로 담당자를 고르세요.`)
  }

  /** 고른 DB를 다른 FC에게 넘긴다 — 넘긴 건수는 기록(넘긴·받은 기록)에 남는다. */
  const doTransfer = async (): Promise<void> => {
    const to = staff.find((x) => x.id === transferTo)
    const ids = [...picked]
    if (!to || ids.length === 0) return
    if (typeof window !== 'undefined' && !window.confirm(`선택한 DB ${ids.length}건을 ${to.name}님에게 넘길까요?\n\n넘긴 DB는 ${to.name}님 담당이 되고, 넘긴 건수가 기록됩니다.`)) return
    setTransferBusy(true)
    const res = await transferLeads(ids, to.id, transferNote)
    setTransferBusy(false)
    if (!res.ok) {
      setError(res.error ?? 'DB 넘기기에 실패했습니다.')
      return
    }
    setPicked(new Set())
    setTransferNote('')
    setDistMsg(`✅ ${to.name}님에게 DB ${res.count}건을 넘겼습니다.${res.count < ids.length ? ` (${ids.length - res.count}건은 내 DB가 아니거나 이미 ${to.name}님 담당이라 제외)` : ''}`)
    await load()
  }

  /** DB 삭제 (대표·관리자) — 되돌릴 수 없으므로 확인창을 띄운다. */
  const doDelete = async (ids: string[], label: string): Promise<void> => {
    if (ids.length === 0) return
    if (typeof window !== 'undefined' && !window.confirm(`${label}을(를) 삭제할까요?\n\n⚠️ 삭제한 DB는 되돌릴 수 없습니다.`)) return
    const res = await deleteLeads(ids)
    setPicked(new Set())
    await load()
    if (!res.ok) setError(res.error ?? 'DB 삭제에 실패했습니다.')
    else setDistMsg(`🗑 DB ${res.deleted}건을 삭제했습니다.`)
  }

  const doReassign = async (lead: Lead, fcId: string): Promise<void> => {
    const s = staff.find((x) => x.id === fcId)
    if (!s) return
    const res = await reassignLead(lead.id, s.id, s.name)
    // 실패 시에도 load()로 셀렉트를 원래 담당자로 되돌린다 — 화면이 성공한 척하지 않게.
    await load()
    if (!res.ok) setError(res.error ?? '재배정에 실패했습니다. 다시 시도해 주세요.')
  }

  /** 리드 → 고객 전환. 같은 전화번호 고객이 이미 있으면 새로 만들지 않고 연결만 한다. */
  const convertLead = async (lead: Lead): Promise<void> => {
    if (convertBusyId) return
    setConvertBusyId(lead.id)
    setError('')
    const digits = (lead.phone ?? '').replace(/[^0-9]/g, '')
    if (digits) {
      const existing = await listCustomers()
      const dup = existing.ok
        ? existing.customers.find((c) => (c.phone ?? '').replace(/[^0-9]/g, '') === digits)
        : undefined
      if (dup) {
        setConverted((m) => ({ ...m, [lead.id]: dup }))
        setHubCustomer(dup)
        setConvertBusyId(null)
        void linkLeadCustomer(lead.id, dup.id).then(() => loadSched())
        return
      }
    }
    const res = await createCustomer(
      {
        name: lead.name,
        phone: lead.phone ?? undefined,
        source: lead.source ?? (lead.dbType ? `DB배정(${lead.dbType})` : 'DB배정'),
        status: lead.status === 'contracted' ? 'contracted' : 'contacted',
        tags: [],
        memo: lead.memo ?? undefined
      },
      // 전환된 고객은 그 DB의 담당 FC 소유로 — 총무/대표가 전환해도 FC 고객이 된다.
      lead.assignedFcId ?? undefined
    )
    setConvertBusyId(null)
    if (!res.ok || !res.customer) {
      setError(res.error ?? '고객 전환에 실패했습니다.')
      return
    }
    const c = res.customer
    setConverted((m) => ({ ...m, [lead.id]: c }))
    setHubCustomer(c)
    // 이 DB로 쌓인 일정·만남 기록을 새 고객에게 이어 붙인다.
    void linkLeadCustomer(lead.id, c.id).then(() => loadSched())
  }

  /** 전환된 고객을 보험 허브에 태워 AI 도구로 바로 이동. */
  const goTool = (c: CustomerRecord, view: View): void => {
    setHubCustomer(c)
    navigate(view)
  }

  return (
    <div className="space-y-5 [&>.fixed]:!mt-0">
      {/* 머리말 — 제목 + 한 줄 안내 (+ 관리자: DB 넣기 버튼) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-[20px] font-extrabold text-[#0e1e3a]">
            <ListChecks className="h-5 w-5 text-[#2272eb]" /> {admin ? 'DB 배정' : '내 DB'}
          </h1>
          <p className="mt-1 break-keep text-[13px] leading-5 text-[#475569] [text-wrap:balance]">
            {admin ? '숫자 카드를 누르면 그 상태만, FC 카드를 누르면 그 FC 것만 보여요.' : '배정되면 24시간 안에 전화하고 [콜 완료]를 눌러 주세요.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setFocusPane('list')
              setCalStart('')
              setFocus(true)
            }}
            title="메뉴를 숨기고 왼쪽 DB · 오른쪽 월간 일정으로 전화하며 상담잡기"
            className="inline-flex items-center h-10 gap-1.5 whitespace-nowrap rounded-xl bg-[#e8f3ff] px-3.5 text-[13px] font-bold text-[#1b64da] transition hover:bg-[#d6e9ff]"
          >
            <CalendarDays className="h-4 w-4" /> 상담 집중 모드
          </button>
          {admin ? (
            <button
              type="button"
              onClick={() => setInputOpen((v) => !v)}
              className="inline-flex items-center h-10 gap-1.5 whitespace-nowrap rounded-xl bg-[#2272eb] px-3.5 text-[13px] font-bold text-white transition hover:bg-[#1b64da]"
            >
              {inputOpen ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />} {inputOpen ? 'DB 넣기 닫기' : 'DB 넣기 · 배정'}
            </button>
          ) : null}
        </div>
      </div>

      {/* FC: 이번 달 구매 잔량 */}
      {!admin && myPurchases.length > 0
        ? (() => {
            const b = purchaseBalances(myPurchases, leads, thisMonth()).get(session.id) ?? { bought: 0, received: 0, remaining: 0 }
            const over = b.remaining < 0
            return (
              <div className="flex items-center flex-wrap gap-2 rounded-[20px] border border-[#e2e8f0] bg-white px-4 py-3 text-[#0e1e3a]">
                <span className="text-[13px] font-bold text-[#475569]">이번 달 DB</span>
                <span className="text-[15px] font-extrabold">구매 {b.bought}</span>
                <span className="text-[15px] font-extrabold">· 받음 {b.received}</span>
                <span className={['ml-auto rounded-lg px-2.5 py-1 text-[15px] font-extrabold', over ? 'bg-[#ffe4e6] text-[#be123c]' : 'bg-[#d1fae5] text-[#065f46]'].join(' ')}>
                  {over ? `초과 ${-b.remaining}건` : `남음 ${b.remaining}건`}
                </span>
              </div>
            )
          })()
        : null}

      {/* 숫자 카드 = 상태 필터 */}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {(
          [
            ['all', '전체', 'text-[#0e1e3a]'],
            ['new', '미콜', 'text-[#0e1e3a]'],
            ['overdue', '24시간 초과', tabCount('overdue') > 0 ? 'text-[#be123c]' : 'text-[#0e1e3a]'],
            ['progress', '진행 중', 'text-[#0e1e3a]'],
            ['contracted', '계약', 'text-[#0e1e3a]'],
            ['closed', '종료', 'text-[#0e1e3a]']
          ] as [StatusTab, string, string][]
        ).map(([t, label, tone]) => {
          const on = statusTab === t
          return (
            <button
              key={t}
              type="button"
              onClick={() => setStatusTab(t)}
              aria-pressed={on}
              className={[
                'rounded-[20px] border px-3 py-3 text-left transition sm:px-4',
                on ? 'border-[#2272eb] bg-[#e8f3ff]' : 'border-[#e2e8f0] bg-white hover:border-[#7ab0f5]'
              ].join(' ')}
            >
              <div className={['whitespace-nowrap text-[13px] font-semibold', on ? 'text-[#1b64da]' : 'text-[#475569]'].join(' ')}>{label}</div>
              <div className={['mt-0.5 text-[20px] font-extrabold leading-tight', tone].join(' ')}>{tabCount(t)}</div>
            </button>
          )
        })}
      </div>

      {error ? (
        <div className="flex items-start gap-2 rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-[13px] leading-6 text-[#be123c]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {/* ── 관리자: 입력 + 분배 (평소엔 접힘 — 위 [DB 넣기 · 배정]으로 펼침) ── */}
      {admin && (inputOpen || (!loading && leads.length === 0)) ? (
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
          <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-2.5">
            <h2 className="min-w-0 flex-1 basis-[260px] break-keep [text-wrap:balance] text-[17px] font-bold leading-6 text-[#0e1e3a]">DB 넣기 — ① 파일·붙여넣기 → ② 종류·업체 고르기 → ③ 배정</h2>
            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#cbd5e1] px-3 text-[13px] font-semibold text-[#334155] hover:bg-[#f1f5f9]"
            >
              {settingsOpen ? <X className="h-4 w-4" /> : <Settings2 className="h-4 w-4" />} {settingsOpen ? '설정 닫기' : '종류·업체 관리'}
            </button>
          </div>

          {settingsOpen || dbTypes.length === 0 ? (
          <>
          {/* DB 종류 관리 + 이번 배정에 적용할 종류 */}
          <div className="mb-3 rounded-xl bg-[#f5f8fd] p-3 sm:p-4">
            <div className="mb-2 flex items-center gap-1.5 text-[15px] font-bold text-[#0e1e3a]">
              <Tag className="h-3.5 w-3.5 text-[#2272eb]" /> DB 종류 관리
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {dbTypes.length === 0 ? (
                <span className="text-[13px] text-[#475569]">등록된 종류가 없습니다. 아래에서 추가하세요 (예: 소상공인DB · 여성일반DB · 실버DB).</span>
              ) : (
                dbTypes.map((t) => (
                  <span key={t.id} className="inline-flex items-center gap-1 rounded-full border border-[#e2e8f0] bg-white py-1 pl-3 pr-1.5 text-[13px] text-[#334155]">
                    {t.name}
                    <button type="button" onClick={() => void removeType(t)} className="flex h-6 w-6 items-center justify-center rounded-full text-[#64748b] hover:bg-[#ffe4e6] hover:text-[#be123c]" aria-label={`${t.name} 삭제`}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ))
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <input
                value={newType}
                onChange={(e) => setNewType(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void addType()
                  }
                }}
                placeholder="새 DB종류 입력 (예: 여성일반DB)"
                className="h-10 min-w-0 flex-1 rounded-lg border border-[#cbd5e1] bg-white px-3 text-[16px] sm:max-w-[280px] sm:text-[15px] text-[#0e1e3a] outline-none placeholder:text-[#64748b] focus:border-[#2272eb]"
              />
              <button type="button" onClick={() => void addType()} className="inline-flex items-center h-10 shrink-0 gap-1 rounded-lg bg-[#e8f3ff] px-3.5 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]">
                <Plus className="h-3 w-3" /> 추가
              </button>
              {typeMsg ? <span className="text-[13px] text-[#be123c]">{typeMsg}</span> : null}
            </div>
          </div>

          {/* DB 업체(회사) 관리 */}
          <div className="mb-3 rounded-xl bg-[#f5f8fd] p-3 sm:p-4">
            <div className="mb-2 text-[15px] font-bold text-[#0e1e3a]">DB 업체(회사) 관리</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {vendors.length === 0 ? (
                <span className="text-[13px] text-[#475569]">등록된 업체가 없습니다. 아래에서 DB를 보내 주는 회사 이름을 추가하세요.</span>
              ) : (
                vendors.map((v) => (
                  <span key={v.id} className="inline-flex items-center gap-1 rounded-full border border-[#e2e8f0] bg-white py-1 pl-3 pr-1.5 text-[13px] text-[#334155]">
                    {v.name}
                    <button type="button" onClick={() => void removeVendor(v)} className="flex h-6 w-6 items-center justify-center rounded-full text-[#64748b] hover:bg-[#ffe4e6] hover:text-[#be123c]" aria-label={`${v.name} 삭제`}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ))
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <input
                value={newVendor}
                onChange={(e) => setNewVendor(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void addVendorName()
                  }
                }}
                placeholder="새 업체 이름 (예: ○○디비)"
                className="h-10 min-w-0 flex-1 rounded-lg border border-[#cbd5e1] bg-white px-3 text-[16px] sm:max-w-[280px] sm:text-[15px] text-[#0e1e3a] outline-none placeholder:text-[#64748b] focus:border-[#2272eb]"
              />
              <button type="button" onClick={() => void addVendorName()} className="inline-flex items-center h-10 shrink-0 gap-1 rounded-lg bg-[#e8f3ff] px-3.5 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]">
                <Plus className="h-3 w-3" /> 추가
              </button>
              {vendorMsg ? <span className="text-[13px] text-[#be123c]">{vendorMsg}</span> : null}
            </div>
          </div>

          {/* FC별 현재 보유 개수 */}
          <div className="mb-3 rounded-xl bg-[#f5f8fd] p-3 sm:p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[15px] font-bold text-[#0e1e3a]">FC별 현재 DB 개수</span>
              <button type="button" onClick={() => navigate({ name: 'lead-sheets' })} className="text-[13px] font-semibold text-[#1b64da] hover:underline">
                업체별 시트 보기 →
              </button>
            </div>
            {staff.length === 0 ? (
              <span className="text-[13px] text-[#475569]">활성 직원이 없습니다.</span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {staff.map((st) => (
                  <span key={st.id} className="rounded-full border border-[#e2e8f0] bg-white px-3 py-1 text-[13px] text-[#334155]">
                    {st.name} <b className="text-[#0e1e3a]">{fcCounts[st.id]?.total ?? 0}</b>
                    <span className="text-[#64748b]"> · 미콜 {fcCounts[st.id]?.uncalled ?? 0}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          </>
          ) : null}

          {/* 파일 업로드 → 판독 → 행 선택 */}
          <FileDropZone
            accept=".xlsx,.xls,.csv"
            multiple
            dropLabel="놓으면 DB 파일을 판독합니다 (여러 개 가능)"
            onFiles={(fs) => void importFiles(fs)}
          >
            <label className="mb-3 flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-[#b3d4ff] bg-[#f5f8fd] px-4 py-6 text-center transition hover:border-[#7ab0f5] hover:bg-[#f5f9ff]">
              <UploadCloud className="h-6 w-6 text-[#1b64da]" />
              <span className="break-keep text-[15px] font-bold leading-6 text-[#0e1e3a]">DB 파일을 드래그하거나 클릭해서 선택 (.xlsx · .xls · .csv · 여러 개 한꺼번에 가능)</span>
              <span className="break-keep text-[13px] leading-5 text-[#475569]">이름·전화 열을 자동으로 찾고(시트가 여러 장이어도 모두 읽음), 나머지 열은 메모로 보존됩니다</span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                multiple
                className="hidden"
                onChange={(e) => {
                  const fs = Array.from(e.target.files ?? [])
                  if (fs.length > 0) void importFiles(fs)
                  e.target.value = ''
                }}
              />
            </label>
          </FileDropZone>

          {imported.length > 0 ? (
            <div className="mb-3 rounded-xl border border-[#b3d4ff] bg-white p-3 sm:p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="break-keep text-[13px] font-bold leading-5 text-[#0e1e3a]">
                  <FileText className="mr-1 inline h-4 w-4 align-[-3px] text-[#64748b]" />
                  {importSummary} · 배정할 행 <b className="text-[#1b64da]">{imported.filter((i) => i.checked).length}</b>/{imported.length}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setImported((prev) => prev.map((i) => ({ ...i, checked: true })))}
                    className="min-h-[36px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-medium text-[#334155] hover:bg-[#f1f5f9]"
                  >
                    전체 선택
                  </button>
                  <button
                    type="button"
                    onClick={() => setImported((prev) => prev.map((i) => ({ ...i, checked: false })))}
                    className="min-h-[36px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-medium text-[#334155] hover:bg-[#f1f5f9]"
                  >
                    전체 해제
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImported([])
                      setImportSummary('')
                    }}
                    className="min-h-[36px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] text-[#be123c] hover:bg-[#ffe4e6]"
                  >
                    비우기
                  </button>
                </div>
              </div>
              {/* 분석 요약 */}
              <div className="mb-2 flex flex-wrap gap-1.5 text-[13px]">
                <span className="rounded-full bg-[#f1f5f9] px-2.5 py-0.5 text-[#334155]">전체 {analysis.total}건</span>
                <span className="rounded-full bg-[#f1f5f9] px-2.5 py-0.5 text-[#334155]">전화 있음 {analysis.withPhone}건</span>
                {analysis.invalidPhone > 0 ? (
                  <span className="rounded-full bg-[#fef3c7] px-2.5 py-0.5 text-[#92400e]">전화 형식 확인 {analysis.invalidPhone}건</span>
                ) : null}
                {imported.some((i) => i.dup) ? (
                  <span className="rounded-full bg-[#ffe4e6] px-2.5 py-0.5 text-[#be123c]">동일인 추정 {imported.filter((i) => i.dup).length}건</span>
                ) : null}
                {analysis.regions.slice(0, 8).map((r) => (
                  <span key={r.region} className="rounded-full bg-[#e8f3ff] px-2.5 py-0.5 text-[#1b64da]">{r.region} {r.count}</span>
                ))}
                {analysis.regions.length > 8 ? <span className="px-1 py-0.5 text-[#64748b]">외 {analysis.regions.length - 8}개 지역</span> : null}
                {analysis.regions.length === 0 ? <span className="px-1 py-0.5 text-[#64748b]">지역 열을 찾지 못했습니다</span> : null}
              </div>
              <div className="max-h-56 overflow-auto rounded-lg border border-[#e2e8f0]">
                <table className="w-full min-w-[560px] text-left text-[13px]">
                  <thead className="sticky top-0 bg-white">
                    <tr className="text-[13px] text-[#64748b]">
                      <th className="w-8 px-2 py-1.5"></th>
                      <th className="px-2 py-1.5">이름</th>
                      <th className="px-2 py-1.5">전화</th>
                      <th className="px-2 py-1.5">메모</th>
                      <th className="px-2 py-1.5">파일</th>
                    </tr>
                  </thead>
                  <tbody>
                    {imported.map((item, idx) => (
                      <tr key={idx} className={['border-t border-[#e2e8f0]/60', item.checked ? '' : 'opacity-40'].join(' ')}>
                        <td className="px-2 py-1.5">
                          <input
                            type="checkbox"
                            checked={item.checked}
                            onChange={() =>
                              setImported((prev) => prev.map((it, i) => (i === idx ? { ...it, checked: !it.checked } : it)))
                            }
                            className="h-5 w-5 shrink-0 accent-[#2272eb]"
                            aria-label={`${item.row.name} 배정 포함`}
                          />
                        </td>
                        <td className="px-2 py-1.5 font-semibold text-[#0e1e3a]">
                          {item.row.name}
                          {item.dup ? <span title={item.dupReason} className="ml-1 rounded bg-[#ffe4e6] px-1.5 text-[13px] font-bold text-[#be123c]">동일인 추정{item.dupReason ? ` · ${item.dupReason}` : ''}</span> : null}
                        </td>
                        <td className="px-2 py-1.5 text-[#334155]">{item.row.phone ?? ''}</td>
                        <td className="max-w-[280px] truncate px-2 py-1.5 text-[#64748b]">{item.row.memo ?? ''}</td>
                        <td className="max-w-[180px] truncate px-2 py-1.5 text-[#64748b]" title={item.row.origin ?? ''}>{item.row.origin ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {assignMode === 'region-one' ? (
            <div className="mb-3 rounded-xl bg-[#f5f8fd] p-3 sm:p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[15px] font-bold text-[#0e1e3a]">지역마다 담당 FC 한 명 고르기</span>
                <button
                  type="button"
                  onClick={() => {
                    const top = affinityTop(affinity, analysis.regions.map((r) => r.region), staffIds, 1)
                    setRegionOne((prev) => ({ ...prev, ...Object.fromEntries(analysis.regions.map((r) => [r.region, top[r.region]?.[0] ?? prev[r.region] ?? ''])) }))
                  }}
                  className="min-h-[36px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-medium text-[#334155] hover:bg-[#f1f5f9]"
                >
                  기존 고객 지역 기준으로 채우기
                </button>
              </div>
              <p className="mb-2 text-[13px] text-[#475569]">
                {custLoaded ? `기존 고객 ${custAddr.length}명의 주소를 기준으로, 그 지역에 고객이 가장 많은 FC가 기본으로 선택됩니다.` : '기존 고객 위치를 불러오는 중…'}
              </p>
              <label className="mb-2 flex items-center gap-2 text-[13px] text-[#475569]">
                지역 나누는 단위
                <select
                  value={regionLevel}
                  onChange={(e) => setRegionLevel(e.target.value as RegionLevel)}
                  className="h-10 min-w-0 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                >
                  <option value="sigungu">시·군·구 (전남 화순군)</option>
                  <option value="sido">시·도 (전남)</option>
                </select>
              </label>
              {analysis.regions.length === 0 ? (
                <p className="text-[13px] text-[#475569]">DB 파일에서 지역(지역·시도·주소) 열을 찾지 못했습니다. 파일에 지역 열이 있어야 합니다.</p>
              ) : (
                <div className="max-h-80 space-y-1.5 overflow-y-auto">
                  {analysis.regions.map((r) => (
                    <label key={r.region} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[15px] text-[#0e1e3a]">
                      <span>
                        {r.region} <span className="text-[#64748b]">{r.count}건</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1 text-[13px] text-[#475569]">
                        배정
                        <input
                          type="number"
                          min={0}
                          inputMode="numeric"
                          value={regionLimit[r.region] ?? ''}
                          onChange={(e) => setRegionLimit((prev) => ({ ...prev, [r.region]: e.target.value }))}
                          placeholder="전부"
                          className="h-9 w-[72px] rounded-lg border border-[#cbd5e1] bg-white px-2 text-right text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                        />
                        건 · 남음 {Math.max(0, r.count - (regionPreview?.byRegion?.find((x) => x.region === r.region)?.assigned ?? 0))}
                      </span>
                      <select
                        value={regionOne[r.region] ?? ''}
                        onChange={(e) => setRegionOne((prev) => ({ ...prev, [r.region]: e.target.value }))}
                        className="h-10 w-full min-w-0 rounded-lg sm:w-auto border border-[#cbd5e1] bg-white px-2.5 text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                      >
                        <option value="">배정 안 함</option>
                        {staff.map((st) => {
                          const near = affinity[r.region]?.find((x) => x.fcId === st.id)?.count ?? 0
                          return (
                            <option key={st.id} value={st.id}>
                              {st.name}
                              {near > 0 ? ` · 기존 고객 ${near}명` : ''}
                            </option>
                          )
                        })}
                      </select>
                    </label>
                  ))}
                </div>
              )}
              <label className="mt-2 flex items-center gap-2 text-[13px] text-[#475569]">
                <input type="checkbox" checked={saveLeftover} onChange={(e) => setSaveLeftover(e.target.checked)} className="h-5 w-5 shrink-0 accent-[#2272eb]" />
                배정 안 한 지역·지역 없는 DB도 미배정으로 저장 (끄면 목록에 그대로 남아 다음에 배정)
              </label>
              {regionPreview ? (
                <p className="mt-2 text-[13px] text-[#475569]">
                  {regionPreview.ok
                    ? `배정 ${regionPreview.groups.reduce((a, g) => a + g.rows.length, 0)}건 · 남는 ${regionPreview.leftover.length}건`
                    : regionPreview.error}
                </p>
              ) : null}
            </div>
          ) : null}

          {assignMode === 'region' ? (
            <div className="mb-3 rounded-xl bg-[#f5f8fd] p-3 sm:p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="mr-auto text-[15px] font-bold text-[#0e1e3a]">지역별 담당 FC</span>
                <button
                  type="button"
                  onClick={() => {
                    const top = affinityTop(affinity, analysis.regions.map((r) => r.region), staffIds, 3)
                    setRegionMap((prev) => ({ ...prev, ...Object.fromEntries(analysis.regions.map((r) => [r.region, top[r.region]?.length ? top[r.region] : prev[r.region] ?? []])) }))
                  }}
                  className="min-h-[36px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-medium text-[#334155] hover:bg-[#f1f5f9]"
                >
                  기존 고객 지역 기준으로 채우기 (상위 3명)
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const only = Object.fromEntries(analysis.regions.map((r) => [r.region, regionMap[r.region] ?? []]))
                    const res = await saveRegionMapping(only)
                    setRegionMsg(res.ok ? '담당 지역을 저장했습니다. 다음 업로드에도 그대로 쓰입니다.' : res.error ?? '저장에 실패했습니다.')
                    if (res.ok) setSavedMap(await listRegionMapping())
                  }}
                  disabled={analysis.regions.length === 0}
                  className="min-h-[36px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-medium text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-40"
                >
                  담당 지역 저장
                </button>
              </div>
              <label className="mb-2 flex items-center gap-2 text-[13px] text-[#475569]">
                지역 나누는 단위
                <select
                  value={regionLevel}
                  onChange={(e) => setRegionLevel(e.target.value as RegionLevel)}
                  className="h-10 min-w-0 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                >
                  <option value="sigungu">시·군·구 (전남 화순군)</option>
                  <option value="sido">시·도 (전남)</option>
                </select>
              </label>
              {analysis.regions.length === 0 ? (
                <p className="text-[13px] text-[#475569]">DB 파일에서 지역(지역·시도·주소) 열을 찾지 못했습니다. 지역별 배정은 파일에 지역 열이 있어야 합니다.</p>
              ) : (
                <div className="max-h-80 space-y-1.5 overflow-y-auto">
                  {analysis.regions.map((r) => (
                    <div key={r.region} className="rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5">
                      <div className="mb-1 flex items-center justify-between gap-2 text-[15px] font-semibold text-[#0e1e3a]">
                        <span>
                          {r.region} <span className="font-normal text-[#64748b]">{r.count}건</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-1 text-[13px] text-[#475569]">
                        배정
                        <input
                          type="number"
                          min={0}
                          inputMode="numeric"
                          value={regionLimit[r.region] ?? ''}
                          onChange={(e) => setRegionLimit((prev) => ({ ...prev, [r.region]: e.target.value }))}
                          placeholder="전부"
                          className="h-9 w-[72px] rounded-lg border border-[#cbd5e1] bg-white px-2 text-right text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                        />
                        건 · 남음 {Math.max(0, r.count - (regionPreview?.byRegion?.find((x) => x.region === r.region)?.assigned ?? 0))}
                      </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {staff.map((st) => {
                          const on = (regionMap[r.region] ?? []).includes(st.id)
                          return (
                            <button
                              key={st.id}
                              type="button"
                              onClick={() =>
                                setRegionMap((prev) => {
                                  const cur = prev[r.region] ?? []
                                  return { ...prev, [r.region]: on ? cur.filter((x) => x !== st.id) : [...cur, st.id] }
                                })
                              }
                              className={[
                                'min-h-[32px] rounded-full px-3 text-[13px] font-semibold transition',
                                on ? 'border border-[#2272eb] bg-[#2272eb] text-white' : 'border border-[#cbd5e1] text-[#334155] hover:bg-[#f1f5f9]'
                              ].join(' ')}
                            >
                              {st.name}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <label className="mt-2 flex items-center gap-2 text-[13px] text-[#475569]">
                FC당 최대
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={regionCap}
                  onChange={(e) => setRegionCap(e.target.value)}
                  placeholder="제한 없음"
                  className="h-9 w-[112px] rounded-lg border border-[#cbd5e1] bg-white px-2 text-right text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                />
                건 (넘치는 건은 미배정으로 저장)
              </label>
              {regionPreview ? (
                <p className="mt-2 text-[13px] text-[#475569]">
                  {regionPreview.ok
                    ? `배정 ${regionPreview.groups.reduce((a, g) => a + g.rows.length, 0)}건 · 미배정 ${regionPreview.leftover.length}건 예상`
                    : regionPreview.error}
                </p>
              ) : null}
              {regionMsg ? <p className="mt-1 text-[13px] text-[#065f46]">{regionMsg}</p> : null}
            </div>
          ) : null}

          {assignMode === 'counts' ? (
            <div className="mb-3 rounded-xl bg-[#f5f8fd] p-3 sm:p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[15px] font-bold text-[#0e1e3a]">직원별 배정 개수</span>
                <button
                  type="button"
                  onClick={() => {
                    const eq = equalCounts(pendingRows.length, staffIds)
                    setCounts(Object.fromEntries(Object.entries(eq).map(([k, v]) => [k, String(v)])))
                  }}
                  className="min-h-[36px] rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-medium text-[#334155] hover:bg-[#f1f5f9]"
                >
                  균등으로 채우기
                </button>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {staff.map((st) => (
                  <label key={st.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[15px] text-[#0e1e3a]">
                    <span className="truncate">
                      {st.name}{' '}
                      <span className="text-[13px] text-[#64748b]">
                        보유 {fcCounts[st.id]?.total ?? 0}
                        {toCount(counts[st.id]) > 0 ? ` → ${(fcCounts[st.id]?.total ?? 0) + toCount(counts[st.id])}` : ''}
                      </span>
                    </span>
                    <span className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        inputMode="numeric"
                        value={counts[st.id] ?? ''}
                        onChange={(e) => setCounts((prev) => ({ ...prev, [st.id]: e.target.value }))}
                        placeholder="0"
                        className="h-9 w-[72px] rounded-lg border border-[#cbd5e1] bg-white px-2 text-right text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                      />
                      <span className="text-[#64748b]">건</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className={['mt-2 text-[13px]', countSum > pendingRows.length ? 'text-[#be123c]' : 'text-[#475569]'].join(' ')}>
                합계 {countSum}건 / 배정할 DB {pendingRows.length}건
                {countSum > pendingRows.length
                  ? ' — 합계가 DB 건수를 넘습니다'
                  : pendingRows.length - countSum > 0
                    ? ` · 남는 ${pendingRows.length - countSum}건은 미배정으로 저장됩니다`
                    : ''}
              </p>
            </div>
          ) : null}

          <textarea
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            rows={3}
            placeholder={'또는 직접 붙여넣기 — 한 줄에 한 명씩:  이름, 전화번호, 유입경로\n예) 홍길동, 010-1234-5678, 페북광고'}
            className="w-full rounded-xl border border-[#cbd5e1] bg-white p-3 text-[16px] leading-6 sm:text-[15px] text-[#0e1e3a] outline-none placeholder:text-[#64748b] focus:border-[#2272eb]"
          />
          <div className="mt-3 grid grid-cols-1 items-center gap-2 sm:grid-cols-3">
            <select
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value)}
              className="h-12 w-full min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] text-[#0e1e3a] outline-none focus:border-[#2272eb] sm:text-[15px]"
              title="이번에 배정할 DB종류"
            >
              <option value="">DB종류 선택(선택 안 함)</option>
              {dbTypes.map((t) => (
                <option key={t.id} value={t.name}>{t.name}</option>
              ))}
            </select>
            <select
              value={selectedVendor}
              onChange={(e) => setSelectedVendor(e.target.value)}
              className="h-12 w-full min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] text-[#0e1e3a] outline-none focus:border-[#2272eb] sm:text-[15px]"
              title="이번 DB를 보내 준 업체(회사)"
            >
              <option value="">업체 선택(선택 안 함)</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.name}>{v.name}</option>
              ))}
            </select>
            <select
              value={assignMode}
              onChange={(e) => setAssignMode(e.target.value)}
              className="h-12 w-full min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] text-[#0e1e3a] outline-none focus:border-[#2272eb] sm:text-[15px]"
              title="배정 방식 — 자동 또는 직원 직접 선택"
            >
              <option value="auto">자동 배정 (최소부하 균등)</option>
              <option value="counts">개수 지정 배정</option>
              <option value="region">지역별 FC 배정</option>
              <option value="region-one">지역 통째 배정 (한 지역 → 한 FC)</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}에게 배정
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void distribute()}
              disabled={busy || pendingRows.length === 0}
              className="inline-flex items-center h-12 w-full justify-center gap-2 rounded-xl bg-[#2272eb] px-6 text-[15px] font-bold text-white transition hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRightLeft className="h-4 w-4" />}
              {pendingRows.length > 0 ? `${pendingRows.length}건 배정` : '배정'}
            </button>
            <span className="break-keep text-[13px] leading-5 text-[#475569] sm:col-span-2">
              {assignMode === 'auto'
                ? `활성 직원 ${staff.length}명에게 최소부하 순으로 균등 배정`
                : assignMode === 'region-one'
                  ? '선택한 지역은 고른 FC 한 명에게 통째로 배정 (저장 전에 확인창이 뜹니다)'
                  : assignMode === 'region'
                    ? '지역별로 지정한 FC에게 번갈아 배정 (저장 전에 확인창이 뜹니다)'
                    : assignMode === 'counts'
                      ? '직원별로 입력한 개수만큼 파일 순서대로 배정 (저장 전에 확인창이 뜹니다)'
                      : `${staff.find((s) => s.id === assignMode)?.name ?? '선택 직원'}에게 전량 배정`}
              {selectedType ? ` · [${selectedType}]` : ''}
            </span>
          </div>
          {distMsg ? <p className="mt-2 whitespace-pre-line text-[13px] leading-6 text-[#334155]">{distMsg}</p> : null}
          {lastSummary ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-[#e2e8f0] bg-[#f5f8fd]/60 px-3 py-2">
              <span className="text-[13px] font-semibold text-[#334155]">배분 결과 요약 이미지 (고객 개인정보 없음)</span>
              <button
                type="button"
                onClick={async () => setImgMsg((await downloadSummaryPng(lastSummary)) ? '이미지를 저장했습니다.' : '이미지를 만들지 못했습니다.')}
                className="min-h-[36px] rounded-lg bg-[#e8f3ff] px-3 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]"
              >
                이미지 저장
              </button>
              <button
                type="button"
                onClick={async () => setImgMsg((await copySummaryPng(lastSummary)) ? '이미지를 복사했습니다. 카톡에 붙여넣으세요.' : '이 브라우저는 이미지 복사를 지원하지 않습니다. 저장을 이용해 주세요.')}
                className="min-h-[36px] rounded-lg bg-[#e8f3ff] px-3 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]"
              >
                이미지 복사
              </button>
              {imgMsg ? <span className="text-[13px] text-[#475569]">{imgMsg}</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ── 관리자: FC 카드 — 누르면 그 FC 것만 ─────────────────── */}
      {admin && byStaff.length > 0 ? (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-[17px] font-bold text-[#0e1e3a]">
              <Users className="h-4 w-4 text-[#64748b]" /> FC별 현황
            </h3>
            {fcFilter !== 'all' ? (
              <button type="button" onClick={() => setFcFilter('all')} className="min-h-[36px] text-[13px] font-semibold text-[#1b64da] hover:underline">
                전체 FC 보기
              </button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {byStaff.map((st) => {
              const on = fcFilter === st.fcId
              const done = st.total > 0 ? Math.round(((st.total - st.uncalled) / st.total) * 100) : 0
              return (
                <div
                  key={st.fcId}
                  role="button"
                  tabIndex={0}
                  onClick={() => setFcFilter(on ? 'all' : st.fcId)}
                  onKeyDown={(e) => (e.key === 'Enter' ? setFcFilter(on ? 'all' : st.fcId) : undefined)}
                  className={[
                    'cursor-pointer rounded-[20px] border p-3.5 transition',
                    on ? 'border-[#2272eb] bg-[#e8f3ff]' : st.overdue > 0 ? 'border-[#fda4af] bg-white' : 'border-[#e2e8f0] bg-white hover:border-[#7ab0f5]'
                  ].join(' ')}
                >
                  <div className="flex items-center gap-1.5">
                    <UserRound className="h-4 w-4 shrink-0 text-[#64748b]" />
                    <span className="min-w-0 flex-1 truncate text-[15px] font-extrabold text-[#0e1e3a]">{st.name}</span>
                    {st.overdue > 0 ? <span className="shrink-0 whitespace-nowrap rounded-full bg-[#ffe4e6] px-2 py-0.5 text-[13px] font-bold text-[#be123c]">초과 {st.overdue}</span> : null}
                  </div>
                  <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-center">
                    <div className="rounded-lg bg-[#f1f5f9] py-1.5">
                      <div className="text-[13px] text-[#475569]">배정</div>
                      <div className="text-[17px] font-extrabold leading-6 text-[#0e1e3a]">{st.total}</div>
                    </div>
                    <div className="rounded-lg bg-[#f1f5f9] py-1.5">
                      <div className="text-[13px] text-[#475569]">미콜</div>
                      <div className="text-[17px] font-extrabold leading-6 text-[#1b64da]">{st.uncalled}</div>
                    </div>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#e2e8f0]" title={`콜 진행 ${done}%`}>
                    <div className="h-full rounded-full bg-[#2272eb]" style={{ width: `${done}%` }} />
                  </div>
                  {st.fcId !== 'none' && st.uncalled > 0 ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void doUnassign(
                          leads.filter((l) => l.assignedFcId === st.fcId && l.status === 'new'),
                          `${st.name} 미콜 ${st.uncalled}건`
                        )
                      }}
                      className="mt-2.5 min-h-[36px] w-full break-keep rounded-lg border border-[#cbd5e1] bg-white px-1.5 text-[13px] font-semibold leading-4 text-[#be123c] hover:bg-[#ffe4e6]"
                    >
                      미콜 {st.uncalled}건 배정 취소
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {/* ── 리드 목록 (관리자=전체 / 직원=내 것) ─────────────────── */}
      <div
        className={
          focus
            ? [
                'fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] top-[calc(6rem+env(safe-area-inset-top))] z-40 overflow-y-auto bg-[#f4f6fb] p-3 text-[#0e1e3a] sm:top-[calc(3rem+env(safe-area-inset-top))] lg:bottom-0 lg:right-auto lg:w-[22%] lg:min-w-[320px]',
                focusPane === 'list' ? '' : 'invisible lg:visible'
              ].join(' ')
            : undefined
        }
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          {admin ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 rounded-xl bg-[#e9eef6] p-1">
                {([['all', '전체 DB'], ['mine', '내 DB (영업)']] as const).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setListView(v)}
                    aria-pressed={listView === v}
                    className={[
                      'min-h-[36px] whitespace-nowrap rounded-lg px-3 text-[13px] font-bold transition',
                      listView === v
                        ? 'bg-white text-[#1b64da]'
                        : 'text-[#475569] hover:text-[#0e1e3a]'
                    ].join(' ')}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-[13px] font-semibold text-[#475569]">
                {listView === 'mine' ? '내 영업 DB' : fcFilter === 'all' ? '전체' : `${byStaff.find((b) => b.fcId === fcFilter)?.name ?? ''}`} {dedupedLeads.length}건
              </span>
            </div>
          ) : (
            <h3 className="text-[17px] font-bold text-[#0e1e3a]">
              내 배정 DB
              <span className="ml-1.5 text-[15px] font-semibold text-[#475569]">{dedupedLeads.length}건</span>
            </h3>
          )}
          <div className="flex items-center gap-2">
            {filteredLeads.some((l) => admin || l.assignedFcId === session.id) ? (
              <button
                type="button"
                onClick={() => {
                  setTransferOpen((v) => !v)
                  setPicked(new Set())
                }}
                className={[
                  'inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-bold',
                  transferOpen ? 'bg-[#2272eb] text-white' : 'bg-[#e8f3ff] text-[#1b64da] hover:bg-[#d6e9ff]'
                ].join(' ')}
              >
                <ArrowRightLeft className="h-3.5 w-3.5" /> {transferOpen ? '선택 끝내기' : admin ? '선택 · 넘기기 · 삭제' : 'DB 넘기기'}
              </button>
            ) : null}
            {dbTypes.length > 0 ? (
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="h-9 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[13px] text-[#0e1e3a] outline-none"
                title="DB종류 필터"
              >
                <option value="all">종류 전체</option>
                {dbTypes.map((t) => (
                  <option key={t.id} value={t.name}>{t.name}</option>
                ))}
              </select>
            ) : null}
          </div>
        </div>
        {/* DB 넘기기 — 체크한 DB를 다른 FC에게 (일정 때문에 소화 못 할 때) */}
        {transferOpen ? (
          <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] p-3">
            <ArrowRightLeft className="h-4 w-4 text-[#1b64da]" />
            <span className="text-[13px] font-bold text-[#0e1e3a]">DB 넘기기</span>
            <button
              type="button"
              onClick={() =>
                setPicked(new Set(filteredLeads.filter((l) => l.status === 'new' && (admin || l.assignedFcId === session.id)).map((l) => l.id)))
              }
              className="h-9 rounded-lg border border-[#b3d4ff] bg-white px-3 text-[13px] font-semibold text-[#1b64da] hover:bg-[#d6e9ff]"
            >
              미콜 전체 선택
            </button>
            {admin ? (
              <button
                type="button"
                onClick={() => setPicked(new Set(filteredLeads.map((l) => l.id)))}
                className="h-9 rounded-lg border border-[#b3d4ff] bg-white px-3 text-[13px] font-semibold text-[#1b64da] hover:bg-[#d6e9ff]"
              >
                전체 선택 ({filteredLeads.length})
              </button>
            ) : null}
            {picked.size > 0 ? (
              <button type="button" onClick={() => setPicked(new Set())} className="h-9 rounded-lg px-3 text-[13px] font-semibold text-[#1b64da] hover:bg-[#d6e9ff]">
                선택 해제
              </button>
            ) : null}
            <span className="text-[13px] font-bold text-[#0e1e3a]">{picked.size}건 선택</span>
            <select
              value={transferTo}
              onChange={(e) => setTransferTo(e.target.value)}
              className="h-10 min-w-[140px] flex-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[16px] text-[#0e1e3a] outline-none sm:flex-none sm:text-[15px]"
            >
              <option value="">받을 FC 선택…</option>
              {staff
                .filter((st) => st.id !== session.id)
                .map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
            </select>
            <input
              value={transferNote}
              onChange={(e) => setTransferNote(e.target.value)}
              placeholder="사유 (선택) 예: 이번 주 일정 많음"
              className="h-10 min-w-0 flex-1 basis-full rounded-lg border border-[#cbd5e1] bg-white px-3 text-[16px] sm:min-w-[180px] sm:basis-0 sm:text-[15px] text-[#0e1e3a] outline-none"
            />
            <button
              type="button"
              disabled={transferBusy || picked.size === 0 || !transferTo}
              onClick={() => void doTransfer()}
              className="inline-flex items-center h-10 gap-1.5 rounded-lg bg-[#2272eb] px-4 text-[13px] font-bold text-white hover:bg-[#1b64da] disabled:opacity-50"
            >
              {transferBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRightLeft className="h-3.5 w-3.5" />} 넘기기
            </button>
            {admin ? (
              <button
                type="button"
                disabled={picked.size === 0}
                onClick={() => void doDelete([...picked], `선택한 DB ${picked.size}건`)}
                className="inline-flex items-center h-10 gap-1.5 rounded-lg border border-[#fda4af] bg-white px-4 text-[13px] font-bold text-[#be123c] hover:bg-[#ffe4e6] disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" /> 선택 삭제
              </button>
            ) : null}
          </div>
        ) : null}
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-[15px] text-[#64748b]">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : dedupedLeads.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#cbd5e1] py-8 text-center text-[13px] text-[#64748b]">
            {leads.length > 0
              ? '해당 DB종류의 DB가 없습니다.'
              : admin
                ? '아직 등록된 DB가 없습니다. 위에서 종류를 고르고 붙여넣어 배정해 보세요.'
                : '아직 배정된 DB가 없습니다.'}
          </div>
        ) : (
          <div className={focus ? 'grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-1' : 'grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3'}>
            {dedupedLeads.map((l) => {
              const r = remainLabel(l)
              const mine = l.assignedFcId === session.id // 콜·메모·상담은 내 DB에서만
              const canPick = admin || mine // 선택·넘기기
              // 집중 모드: 모든 DB를 기본 한 줄 요약(한눈에) → [상세]로 펼침. 일반 화면은 기존대로.
              const compact = focus ? !openDetail.has(l.id) : admin && !mine && !openDetail.has(l.id)
              return (
                <div
                  key={l.id}
                  className={[
                    'flex min-w-0 flex-col rounded-[22px] border bg-white p-4', // min-w-0: 긴 한 줄 요약이 카드를 화면 밖으로 밀지 않게
                    l.fcDoneAt ? 'opacity-60' : '',
                    isOverdue(l) && !l.fcDoneAt ? 'border-[#fda4af]' : picked.has(l.id) ? 'border-[#2272eb]' : 'border-[#e2e8f0]'
                  ].join(' ')}
                >
                  {/* 1줄: (선택) 이름 · 상태 · 남은 시간 */}
                  <div className="flex items-center gap-2">
                    {transferOpen && canPick ? (
                      <input
                        type="checkbox"
                        aria-label={`${l.name} 선택`}
                        className="h-5 w-5 shrink-0 cursor-pointer accent-[#2272eb]"
                        checked={picked.has(l.id)}
                        onChange={() => togglePick(l.id)}
                      />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-[20px] font-extrabold leading-7 text-[#0e1e3a]">{l.name}</span>
                    <span className={['shrink-0 rounded-full px-2.5 py-0.5 text-[13px] font-bold', STATUS_CHIP[l.status]].join(' ')}>{LEAD_STATUS_LABEL[l.status]}</span>
                    {l.fcDoneAt ? <span className="shrink-0 rounded-full bg-[#d1fae5] px-2.5 py-0.5 text-[13px] font-bold text-[#065f46]">완료</span> : null}
                    {openDetail.has(l.id) ? (
                      <button
                        type="button"
                        onClick={() => setOpenDetail((o) => { const n = new Set(o); n.delete(l.id); return n })}
                        className="h-8 shrink-0 rounded-lg border border-[#cbd5e1] px-2.5 text-[13px] font-semibold text-[#334155] hover:bg-[#f1f5f9]"
                      >
                        접기
                      </button>
                    ) : null}
                  </div>
                  {/* 2줄: 종류·업체·담당·남은 시간 */}
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px]">
                    {l.dbType ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-[#f1f5f9] px-2 py-0.5 font-medium text-[#334155]">
                        <Tag className="h-3 w-3 text-[#64748b]" /> {l.dbType}
                      </span>
                    ) : null}
                    {l.source ? <span className="rounded-md bg-[#f1f5f9] px-2 py-0.5 font-medium text-[#334155]">{l.source}</span> : null}
                    {admin ? <span className="font-semibold text-[#475569]">· {l.assignedFcName ?? '미배정'}</span> : null}
                    <span className={['inline-flex items-center gap-1 whitespace-nowrap pl-0.5', r.tone].join(' ')}>
                      <Clock className="h-3.5 w-3.5" /> {r.text}
                    </span>
                  </div>
                  {(() => {
                    const fields = leadFields(l.memo)
                    const savedEdits = l.fcEdits ?? {}
                    const draftEdits = editDrafts[l.id] ?? {}
                    const editVal = (label: string): string => draftEdits[label] ?? savedEdits[label] ?? ''
                    // 화면 계산(나이·주소 등)은 고친 값 우선
                    const rows = fields.map((f) => ({ label: f.label as string | null, value: editVal(f.label).trim() || f.value }))
                    const editsDirty = Object.keys(draftEdits).some((k) => (draftEdits[k] ?? '').trim() !== (savedEdits[k] ?? '').trim())
                    const info = leadPersonInfo(rows)
                    const gender = rows.find((x) => x.label && /성별/.test(x.label))?.value
                    // 상단 '한눈에'에 구군 타일이 있으면 하단 '받은 정보'에서는 구군·시/도 생략(중복 제거).
                    const guInTile = !!(rows.find((x) => x.label === '구군/동읍면')?.value || rows.find((x) => x.label && /구군|시군구/.test(x.label))?.value)
                    // 위 색 칸에 이미 나온 항목은 아래 목록에서 뺀다(세로 길이 줄이기) — 주소·메모 등만 남김
                    const tileHas = (re: RegExp): boolean => rows.some((x) => !!x.label && re.test(x.label) && !!x.value)
                    const hideInList = (label: string | null): boolean =>
                      !!label &&
                      ((guInTile && (/구군|시군구/.test(label) || label === '시/도')) ||
                        (info.age != null && /나이|생년|생일|성별/.test(label)) ||
                        (/^(보험료|통화 시간|방문 시간)$/.test(label) && tileHas(/^(보험료|통화 시간|방문 시간)$/)))
                    const attempts = l.callAttempts ?? 0
                    const callLog = l.callLog ?? []
                    const swapDue =
                      mine &&
                      (callLog.length >= MAX_CALL_ATTEMPTS ? callLog.every((r) => isMissOutcome(r.outcome)) : l.status === 'absent' && attempts >= MAX_CALL_ATTEMPTS)
                    const draft = draftOf(l)
                    const dirty = draft.trim() !== (l.fcNote ?? '').trim()
                    if (compact) {
                      const addr = rows.find((x) => x.label === '주소')?.value
                      // 주소 칸이 있으면 주소만(시/도·구군이 이미 들어 있음), 없으면 시/도 + 구군
                      const region = addr || rows.filter((x) => x.label && /시\/도|구군|지역/.test(x.label)).map((x) => x.value).join(' ')
                      return (
                        <div className="mt-2 flex items-center gap-2 text-[13px] text-[#475569]">
                          <span className="min-w-0 flex-1 truncate">
                            {[info.age != null ? `만 ${info.age}세` : '', gender ?? '', region, l.phone ?? ''].filter(Boolean).join(' · ')}
                          </span>
                          {attempts > 0 ? <span className="shrink-0 whitespace-nowrap font-bold text-[#be123c]">· {attempts}차 부재</span> : null}
                          <button
                            type="button"
                            onClick={() => setOpenDetail((o) => new Set(o).add(l.id))}
                            className="h-9 shrink-0 rounded-lg border border-[#cbd5e1] px-3 text-[13px] font-semibold text-[#334155] hover:bg-[#f1f5f9]"
                          >
                            상세
                          </button>
                        </div>
                      )
                    }
                    return (
                      <>
                        {/* 받은 날짜·상품 — 고치지 않는 정보 */}
                        {(() => {
                          const date = fields.find((f) => f.label === '날짜')?.value
                          const product = fields.find((f) => f.label === '상품')?.value
                          return date || product ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[#475569]">
                              {date ? <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5 text-[#64748b]" /> {date}</span> : null}
                              {product ? <span>상품 {product}</span> : null}
                            </div>
                          ) : null
                        })()}

                        {/* 한눈에 — 정사각형 색 칸 */}
                        {(() => {
                          const v = (label: string): string => rows.find((x) => x.label === label)?.value ?? ''
                          const birth = rows.find((x) => x.label && /나이|생년|생일/.test(x.label))?.value ?? ''
                          const tiles: { key: string; title: string; main: string; sub?: string; tone: string }[] = []
                          if (info.age != null) tiles.push({ key: 'age', title: '만 나이', main: `${info.age}세`, sub: [gender, birth].filter(Boolean).join(' · '), tone: 'bg-[#e8f3ff] text-[#1b64da]' })
                          if (info.rrn || info.rrnFront) tiles.push({ key: 'rrn', title: '주민번호', main: info.rrn ?? `${info.rrnFront}`, sub: info.rrn ? undefined : '●●●●●●', tone: 'bg-[#f1f5f9] text-[#475569]' })
                          const gu = v('구군/동읍면') || rows.find((x) => x.label && /구군|시군구/.test(x.label))?.value || ''
                          if (gu) tiles.push({ key: 'gu', title: '구군/동읍면', main: gu, sub: v('시/도') || undefined, tone: 'bg-[#e0f2fe] text-[#075985]' })
                          if (v('보험료')) tiles.push({ key: 'prem', title: '보험료', main: v('보험료'), tone: 'bg-[#fef3c7] text-[#92400e]' })
                          if (v('통화 시간')) tiles.push({ key: 'call', title: '통화 시간', main: v('통화 시간'), tone: 'bg-[#d1fae5] text-[#065f46]' })
                          if (v('방문 시간')) tiles.push({ key: 'visit', title: '방문 시간', main: v('방문 시간'), tone: 'bg-[#ede9fe] text-[#5b21b6]' })
                          return tiles.length ? (
                            <div className="mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(94px,1fr))] gap-1">
                              {tiles.map((t) => (
                                <div key={t.key} className={['flex min-h-[62px] flex-col items-center justify-center rounded-xl px-0.5 py-1.5 text-center', t.tone].join(' ')}>
                                  <div className="text-[13px] font-semibold leading-4">{t.title}</div>
                                  <div className={['w-full break-keep font-extrabold leading-5 text-[#0e1e3a] [overflow-wrap:anywhere]', t.main.length > 7 ? 'text-[13px]' : 'text-[15px]'].join(' ')}>{t.main}</div>
                                  {t.sub ? <div className="w-full truncate text-[13px] leading-4 text-[#475569]">{t.sub}</div> : null}
                                </div>
                              ))}
                            </div>
                          ) : null
                        })()}

                        {/* 고객 정보 — 깔끔한 한 줄 보기 (수정은 [수정] 버튼 → 메모창 모달) */}
                        {fields.some((f) => f.label !== '날짜' && f.label !== '상품' && !hideInList(f.label)) ? (
                          <div className="mt-3">
                            <div className="flex min-h-[32px] items-center justify-between">
                              <span className="text-[13px] font-bold text-[#475569]">
                                받은 정보{editsDirty ? <span className="ml-1 text-[#1b64da]">· 저장 안 됨</span> : null}
                              </span>
                              {mine ? (
                                <button
                                  type="button"
                                  onClick={() => setEditLead(l)}
                                  className="inline-flex items-center h-8 gap-1 rounded-lg bg-[#e8f3ff] px-3 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]"
                                >
                                  <Pencil className="h-3.5 w-3.5" /> 수정
                                </button>
                              ) : null}
                            </div>
                            <div className="divide-y divide-[#e2e8f0]">
                              {fields.filter((f) => f.label !== '날짜' && f.label !== '상품' && !hideInList(f.label)).map((f) => {
                                const ev = editVal(f.label)
                                const edited = ev.trim() !== '' && ev.trim() !== f.value
                                const shown = edited ? ev : f.value
                                return (
                                  <div
                                    key={f.label}
                                    className={['flex items-start gap-3 py-1.5', edited ? '-mx-2 rounded-lg bg-[#e8f3ff] px-2' : ''].join(' ')}
                                  >
                                    <span className="shrink-0 text-[13px] font-medium leading-6 text-[#475569]">
                                      {f.label}
                                      {info.age != null && /나이|생년|생일/.test(f.label) ? <span className="ml-1 text-[#1b64da]">만 {info.age}세</span> : null}
                                    </span>
                                    <span className="min-w-0 flex-1 break-keep text-right text-[15px] font-semibold leading-6 text-[#0e1e3a] [overflow-wrap:anywhere] [text-wrap:balance]">
                                      {f.label === '주소' ? <MapPin className="mr-0.5 inline h-3.5 w-3.5 text-[#64748b]" /> : null}
                                      {shown}
                                      {edited ? <span className="ml-1 inline-block rounded bg-white px-1.5 align-middle text-[13px] font-bold leading-5 text-[#1b64da]">수정</span> : null}
                                    </span>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        ) : null}

                        {/* 연락 — 전화 크게 + 1·2·3차 기록 + 상담 잡기 */}
                        <div className="mt-3">
                          {l.phone ? (
                            <a
                              href={`tel:${l.phone}`}
                              className="flex items-center justify-center h-12 gap-2 whitespace-nowrap rounded-xl bg-[#e8f3ff] text-[17px] font-extrabold text-[#1b64da] transition hover:bg-[#d6e9ff]"
                            >
                              <Phone className="h-4 w-4" /> {l.phone}
                            </a>
                          ) : (
                            <div className="rounded-xl border border-dashed border-[#cbd5e1] py-3 text-center text-[13px] text-[#64748b]">번호 없음</div>
                          )}
                          {mine ? (
                            <>
                              {/* 1·2·3차 통화 — 차수마다 결과 체크(재전화·부재·노관심·1차상담) */}
                              {(() => {
                                // 색은 고른 결과에만 — 고르기 전 버튼은 모두 같은 모양
                                const OFF = 'border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f1f5f9]'
                                const OUTCOMES: { key: CallOutcome; on: string; off: string }[] = [
                                  { key: 'recall', on: 'border-[#fcd34d] bg-[#fef3c7] text-[#92400e]', off: OFF },
                                  { key: 'absent', on: 'border-[#fda4af] bg-[#ffe4e6] text-[#be123c]', off: OFF },
                                  { key: 'no_interest', on: 'border-[#94a3b8] bg-[#e2e8f0] text-[#334155]', off: OFF },
                                  { key: 'consult', on: 'border-[#6ee7b7] bg-[#d1fae5] text-[#065f46]', off: OFF }
                                ]
                                const booked = l.status === 'appointment' || l.status === 'contracted'
                                const nextRound = Math.min(callLog.length, 2) // 0-based 지금 할 차수
                                const connected = callLog.some((r) => !isMissOutcome(r.outcome))
                                const last = callLog.length ? callLog[callLog.length - 1] : null
                                const lastAt = last ? new Date(last.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
                                return (
                                  <div className="mt-2">
                                    <div className="space-y-1">
                                      {[0, 1, 2].map((i) => {
                                        const r = callLog[i]
                                        // 이미 체크한 차수는 바꿀 수 있고, 다음 차수는 연결(노관심·1차상담) 전까지만 열린다
                                        const open = i < callLog.length || (i === callLog.length && !connected)
                                        const current = !connected && !booked && i === nextRound && !r
                                        return (
                                          <div
                                            key={i}
                                            className={[
                                              'flex flex-wrap items-center gap-x-1 rounded-lg py-0.5 pl-1 pr-0.5',
                                              current ? 'bg-[#e8f3ff]' : ''
                                            ].join(' ')}
                                          >
                                            <div className={['w-[51px] shrink-0 whitespace-nowrap text-[13px]', current ? 'font-extrabold text-[#1b64da]' : r ? 'font-bold text-[#334155]' : 'font-medium text-[#64748b]'].join(' ')}>
                                              {i + 1}차 통화
                                            </div>
                                            <div className="flex min-w-0 flex-1 gap-[3px]">
                                              {OUTCOMES.map((o) => {
                                                const on = r?.outcome === o.key
                                                return (
                                                  <button
                                                    key={o.key}
                                                    type="button"
                                                    disabled={!open}
                                                    onClick={() => void doOutcome(l, i + 1, o.key)}
                                                    className={[
                                                      'flex h-8 flex-auto items-center justify-center whitespace-nowrap rounded-md border px-0.5 text-[13px] font-bold transition disabled:opacity-40',
                                                      on ? o.on : o.off
                                                    ].join(' ')}
                                                  >
                                                    {on ? '✓ ' : ''}
                                                    {CALL_OUTCOME_LABEL[o.key]}
                                                  </button>
                                                )
                                              })}
                                            </div>
                                            {r ? (
                                              <div className="w-full pl-[55px] text-[13px] leading-5 text-[#64748b]">
                                                {new Date(r.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                              </div>
                                            ) : null}
                                          </div>
                                        )
                                      })}
                                    </div>
                                    <div
                                      className={[
                                        'mt-1.5 break-keep rounded-lg px-2 py-1.5 text-center text-[13px] font-bold leading-5',
                                        booked
                                          ? 'bg-[#d1fae5] text-[#065f46]'
                                          : last?.outcome === 'consult'
                                            ? 'bg-[#e8f3ff] text-[#1b64da]'
                                            : last?.outcome === 'no_interest'
                                              ? 'bg-[#f1f5f9] text-[#475569]'
                                              : swapDue
                                                ? 'bg-[#ffe4e6] text-[#be123c]'
                                                : 'bg-[#f1f5f9] text-[#0e1e3a]'
                                      ].join(' ')}
                                    >
                                      {booked
                                        ? '✓ 상담 약속 완료'
                                        : last?.outcome === 'consult'
                                          ? '1차상담 → [상담 잡기]로 일정을 잡으세요'
                                          : last?.outcome === 'no_interest'
                                            ? '노관심 — 정리 후 [완료]'
                                            : swapDue
                                              ? '3차 통화까지 연결 안 됨 → 다른 FC와 교환'
                                              : `지금: ${nextRound + 1}차 통화 하세요${last ? ` (${callLog.length}차 ${CALL_OUTCOME_LABEL[last.outcome]} · ${lastAt})` : ''}`}
                                    </div>
                                    <div className="mt-2 grid grid-cols-2 gap-2">
                                      <label className="relative">
                                        <select
                                          value={l.status}
                                          onChange={(e) => void doStatus(l, e.target.value as LeadStatus)}
                                          className="h-11 w-full appearance-none rounded-xl border border-[#cbd5e1] bg-white pl-3 pr-8 text-[16px] font-semibold sm:text-[15px] text-[#0e1e3a] outline-none"
                                          aria-label="진행 상태"
                                        >
                                          {!PROGRESS_STATUSES.includes(l.status) ? <option value={l.status}>{LEAD_STATUS_LABEL[l.status]}</option> : null}
                                          {PROGRESS_STATUSES.map((st) => (
                                            <option key={st} value={st}>
                                              {LEAD_STATUS_LABEL[st]}
                                            </option>
                                          ))}
                                        </select>
                                        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748b]" />
                                      </label>
                                      <button
                                        type="button"
                                        onClick={() => setBookingLead(l)}
                                        className="inline-flex items-center h-11 justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#2272eb] text-[15px] font-bold text-white transition hover:bg-[#1b64da]"
                                      >
                                        <CalendarPlus className="h-4 w-4" /> 상담 잡기
                                      </button>
                                    </div>
                                  </div>
                                )
                              })()}
                              {swapDue ? (
                                <div className="mt-2 rounded-xl bg-[#fff1f2] p-3">
                                  <div className="break-keep text-[13px] font-bold leading-5 text-[#be123c]">3차까지 연결 안 됨 — 다른 FC와 교환하세요</div>
                                  <div className="mt-1.5 flex gap-1.5">
                                    <select
                                      value={swapTo[l.id] ?? ''}
                                      onChange={(e) => setSwapTo((m) => ({ ...m, [l.id]: e.target.value }))}
                                      className="h-10 min-w-0 flex-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[16px] sm:text-[15px] text-[#0e1e3a] outline-none"
                                    >
                                      <option value="">받을 FC 선택…</option>
                                      {staff
                                        .filter((st) => st.id !== l.assignedFcId)
                                        .map((st) => (
                                          <option key={st.id} value={st.id}>
                                            {st.name}
                                          </option>
                                        ))}
                                    </select>
                                    <button
                                      type="button"
                                      disabled={!swapTo[l.id]}
                                      onClick={() => void doSwap(l)}
                                      className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg bg-[#be123c] px-3.5 text-[13px] font-bold text-white disabled:opacity-40"
                                    >
                                      <ArrowRightLeft className="h-3.5 w-3.5" /> 넘기기
                                    </button>
                                  </div>
                                </div>
                              ) : null}
                            </>
                          ) : l.firstCallAt ? (
                            <div className="mt-2 text-center text-[13px] text-[#065f46]">
                              <CheckCircle2 className="mr-0.5 inline h-3.5 w-3.5 align-[-2px]" /> 첫 콜{' '}
                              {new Date(l.firstCallAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                            </div>
                          ) : null}
                        </div>

                        {/* FC 메모 — 늘 열려 있는 입력칸 + 빠른 문구, [저장] 한 번 */}
                        {mine ? (
                          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[#e2e8f0] pt-3">
                            <div className={['mr-0.5 flex flex-wrap items-center gap-1 text-[13px] font-bold text-[#475569]', l.fcNoteAt && !dirty ? 'basis-full' : ''].join(' ')}>
                              <StickyNote className="h-4 w-4 text-[#64748b]" /> 메모
                              {l.fcNoteAt && !dirty ? (
                                <span className="font-normal text-[#64748b]">
                                  · {new Date(l.fcNoteAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 저장됨
                                </span>
                              ) : null}
                            </div>
                            {/* 빠른 문구 — 폰에서도 다 보이게 여러 줄로 감싼다 */}
                            <div className="contents">
                              {['재통화 요청', '관심 있음', '가족과 상의', '실손만 있음', '거절'].map((q) => (
                                <button
                                  key={q}
                                  type="button"
                                  onClick={() => addQuick(l, q)}
                                  className="shrink-0 whitespace-nowrap h-8 rounded-full bg-[#f1f5f9] px-2.5 text-[13px] font-medium text-[#334155] hover:bg-[#e8f3ff] hover:text-[#1b64da]"
                                >
                                  + {q}
                                </button>
                              ))}
                            </div>
                            <textarea
                              value={draft}
                              onChange={(e) => setDrafts((d) => ({ ...d, [l.id]: e.target.value }))}
                              rows={Math.min(6, Math.max(2, draft.split('\n').length))}
                              placeholder="통화 내용·다음 약속을 적고 [저장]"
                              className="w-full resize-y rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] leading-6 sm:text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                            />
                            {dirty ? (
                              <button
                                type="button"
                                disabled={noteBusyId === l.id}
                                onClick={() => void saveNote(l)}
                                className="inline-flex h-11 w-full items-center justify-center gap-1 rounded-xl bg-[#2272eb] text-[15px] font-bold text-white disabled:opacity-50"
                              >
                                {noteBusyId === l.id ? <Loader2 className="h-4 w-4 animate-spin" /> : null} 메모 저장
                              </button>
                            ) : null}
                          </div>
                        ) : l.fcNote ? (
                          <div className="mt-3 rounded-xl bg-[#f5f8fd] px-3 py-2.5">
                            <div className="text-[13px] font-bold text-[#475569]">메모</div>
                            <div className="whitespace-pre-wrap break-keep text-[15px] leading-6 text-[#0e1e3a] [overflow-wrap:anywhere]">{l.fcNote}</div>
                          </div>
                        ) : null}
                      </>
                    )
                  })()}

                  {/* 만남 기록 — 이 DB 고객과 만난 내역(AP·1차·2차…)과 기록 쓰기 */}
                  {(() => {
                    const tl = leadTimeline(schedAll, l.id)
                    const isMine = l.assignedFcId === session.id
                    const met = l.status === 'appointment' || l.status === 'consulting' || l.status === 'contracted'
                    if (tl.length === 0 && !(isMine && met)) return null
                    return (
                      <div className="mt-3 border-t border-[#e2e8f0] pt-3">
                        <MeetingRecordList
                          plain
                          events={tl}
                          onOpen={(ev) => setRecordTarget({ event: ev })}
                          onAdd={
                            isMine
                              ? () =>
                                  setRecordTarget({
                                    leadId: l.id,
                                    customerName: l.name,
                                    defaultType: tl.length === 0 ? 'meeting-1' : nextMeetingType(tl[0].type)
                                  })
                              : undefined
                          }
                        />
                      </div>
                    )
                  })()}

                  {/* 통화 성사 후 고객 전환 → 보험 도구. 내 리드(본인) 또는 총무/대표(담당 FC 고객으로). */}
                  {CONVERTIBLE.has(l.status) && (l.assignedFcId === session.id || (canConvertForFc && !!l.assignedFcId)) ? (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {converted[l.id] ? (
                        <>
                          <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#065f46]">
                            <CheckCircle2 className="h-4 w-4" /> 고객 연결됨
                          </span>
                          <button
                            type="button"
                            onClick={() => goTool(converted[l.id], { name: 'pre-underwriting' })}
                            className="inline-flex items-center h-9 gap-1 rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#334155] hover:bg-[#f1f5f9]"
                          >
                            <ShieldQuestion className="h-4 w-4 text-[#64748b]" /> 사전심사
                          </button>
                          <button
                            type="button"
                            onClick={() => goTool(converted[l.id], { name: 'insurance-analysis' })}
                            className="inline-flex items-center h-9 gap-1 rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#334155] hover:bg-[#f1f5f9]"
                          >
                            <FileSearch className="h-4 w-4 text-[#64748b]" /> 보장분석
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={convertBusyId === l.id}
                          onClick={() => void convertLead(l)}
                          className="inline-flex items-center h-9 gap-1 rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
                        >
                          {convertBusyId === l.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4 text-[#64748b]" />}
                          {l.assignedFcId === session.id ? ' 고객 전환' : ` 고객 전환 → ${l.assignedFcName ?? 'FC'}`}
                        </button>
                      )}
                    </div>
                  ) : null}

                  {l.memo && !compact ? (
                    <div className="mt-2">
                      <MapNavButtons location={leadAddress(l)} large fill />
                    </div>
                  ) : null}

                  {/* 완료 — 누르면 맨 아래로 (통화·수정이 끝났을 때) */}
                  {mine ? (
                    <button
                      type="button"
                      onClick={() => void toggleDone(l)}
                      className={[
                        'mt-2.5 inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white text-[15px] font-bold transition hover:bg-[#f1f5f9]',
                        l.fcDoneAt ? 'text-[#475569]' : 'text-[#065f46]'
                      ].join(' ')}
                    >
                      <CheckCircle2 className="h-4 w-4" /> {l.fcDoneAt ? '다시 열기 (위로)' : '완료 — 아래로 보내기'}
                    </button>
                  ) : null}

                  {/* 관리자 줄: 재배정 · 배정 취소 · 삭제 */}
                  {admin ? (
                    <div className="mt-3 flex items-center gap-1.5 border-t border-[#e2e8f0] pt-3">
                      {staff.length > 0 ? (
                        <select
                          value={l.assignedFcId ?? ''}
                          onChange={(e) => void doReassign(l, e.target.value)}
                          className="h-9 min-w-0 flex-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[13px] text-[#334155] outline-none"
                          title="재배정"
                        >
                          <option value="" disabled>
                            {l.assignedFcId ? '재배정…' : '배정하기…'}
                          </option>
                          {staff.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.name}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      {l.assignedFcId ? (
                        <button
                          type="button"
                          onClick={() => void doUnassign([l], `${l.name}님(${l.assignedFcName ?? '담당자'})`)}
                          className="h-9 shrink-0 rounded-lg border border-[#cbd5e1] px-3 text-[13px] font-semibold text-[#be123c] hover:bg-[#ffe4e6]"
                        >
                          배정 취소
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void doDelete([l.id], `${l.name}님 DB`)}
                        aria-label={`${l.name} DB 삭제`}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#cbd5e1] text-[#64748b] hover:border-[#fda4af] hover:text-[#be123c]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 상담 집중 모드 — 배경(사이드바 덮기) + 상단바 + 우측 월간 일정 */}
      {focus ? (
        <>
          <div className="fixed inset-0 z-30 bg-[#f4f6fb]" />
          <div className="fixed inset-x-0 top-0 z-40 flex h-[calc(6rem+env(safe-area-inset-top))] flex-wrap content-center items-center gap-2 border-b border-[#e2e8f0] bg-white px-3 pt-[env(safe-area-inset-top)] sm:h-[calc(3rem+env(safe-area-inset-top))] sm:flex-nowrap sm:px-4">
            <b className="flex min-w-0 flex-1 items-center gap-1.5 text-[15px] font-extrabold text-[#0e1e3a]">
              <PhoneCall className="h-4 w-4 shrink-0 text-[#2272eb]" /> 상담 집중 모드
              <span className="hidden truncate text-[13px] font-medium text-[#475569] lg:inline">— 왼쪽에서 전화·상담잡기 → 오른쪽 월간 일정에 등록</span>
            </b>
            <div className="order-last grid w-full grid-cols-2 gap-2 sm:order-none sm:flex sm:w-auto sm:shrink-0">
              <button
                type="button"
                onClick={() => setScriptOpen(true)}
                className="inline-flex shrink-0 items-center justify-center h-9 gap-1 whitespace-nowrap rounded-lg bg-[#e8f3ff] px-3 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]"
              >
                <MessageSquareText className="h-3.5 w-3.5" /> 관리 제도 멘트
              </button>
              <button
                type="button"
                onClick={() => setAddrSearch({})}
                className="inline-flex shrink-0 items-center justify-center h-9 gap-1 whitespace-nowrap rounded-lg bg-[#e8f3ff] px-3 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]"
              >
                <Search className="h-3.5 w-3.5" /> 주소 검색
              </button>
            </div>
            <button
              type="button"
              onClick={() => setFocus(false)}
              className="inline-flex shrink-0 items-center h-9 gap-1 whitespace-nowrap rounded-lg border border-[#cbd5e1] bg-white px-3 text-[13px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
            >
              <X className="h-3.5 w-3.5" /> 닫기
            </button>
          </div>
          {/* 휴대폰: 목록 ↔ 달력 바꿔 보기 (엄지가 닿는 아래쪽) */}
          <div className="fixed inset-x-0 bottom-0 z-40 grid h-[calc(3.5rem+env(safe-area-inset-bottom))] grid-cols-2 gap-1.5 border-t border-[#e2e8f0] bg-white p-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] lg:hidden">
            {([['list', 'DB 목록', ListChecks], ['month', '월간 일정', CalendarDays]] as const).map(([pane, label, Icon]) => (
              <button
                key={pane}
                type="button"
                onClick={() => setFocusPane(pane)}
                aria-pressed={focusPane === pane}
                className={[
                  'inline-flex items-center justify-center gap-1.5 rounded-lg text-[15px] font-bold',
                  focusPane === pane ? 'bg-[#e8f3ff] text-[#1b64da]' : 'text-[#475569]'
                ].join(' ')}
              >
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>
          <div
            ref={monthPaneRef}
            className={[
              'fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] top-[calc(6rem+env(safe-area-inset-top))] z-40 overflow-y-auto bg-white p-3 text-[#0e1e3a] sm:top-[calc(3rem+env(safe-area-inset-top))] lg:bottom-0 lg:left-auto lg:w-[min(78%,calc(100%-320px))] lg:border-l lg:border-[#e2e8f0]',
              focusPane === 'month' ? '' : 'invisible lg:visible'
            ].join(' ')}
          >
            <div className="mb-2 hidden items-center gap-1.5 text-[17px] font-bold text-[#0e1e3a] lg:flex">
              <CalendarDays className="h-4 w-4 text-[#64748b]" /> 내 월간 일정
            </div>
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-[#f5f8fd] px-3 py-2.5 text-[13px] text-[#334155]">
              <b className="text-[#0e1e3a]">이번 달 만남</b>
              {schedSummary.byType.filter((t) => t.count > 0).map((t) => (
                <span key={t.type} className="rounded-full bg-white px-2 py-0.5 font-bold text-[#0e1e3a] ring-1 ring-[#e2e8f0]">
                  {t.label} {t.count}건
                </span>
              ))}
              {schedSummary.total === 0 ? <span className="text-[#475569]">아직 없음</span> : null}
              {schedUnrecorded.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setRecordTarget({ event: schedUnrecorded[0] })}
                  className="ml-auto h-8 rounded-full bg-[#ffe4e6] px-3 font-bold text-[#be123c] hover:brightness-95"
                >
                  기록 안 쓴 만남 {schedUnrecorded.length}건 · 눌러서 쓰기
                </button>
              ) : schedSummary.total > 0 ? (
                <span className="ml-auto rounded-full bg-[#d1fae5] px-2.5 py-0.5 font-bold text-[#065f46]">만남 기록 모두 작성</span>
              ) : null}
            </div>
            <MonthView
              key={calStart}
              events={schedEvents}
              initialDate={calStart ? new Date(calStart) : undefined}
              onSelectDay={() => {}}
              onSelectEvent={(ev) => {
                const raw = schedRaw.find((x) => x.id === ev.id)
                if (raw) setSchedDetail(raw)
              }}
              weekdayToggle
            />
          </div>
        </>
      ) : null}

      {/* 정보 수정 — 메모창(모달). 최상위에 두어 집중 모드 오른쪽 패널 위로 겹쳐 뜬다. */}
      {editLead
        ? (() => {
            const l = editLead
            const fields = leadFields(l.memo)
            const savedEdits = l.fcEdits ?? {}
            const draftEdits = editDrafts[l.id] ?? {}
            const editVal = (label: string): string => draftEdits[label] ?? savedEdits[label] ?? ''
            const rows = fields.map((f) => ({ label: f.label as string | null, value: editVal(f.label).trim() || f.value }))
            const editsDirty = Object.keys(draftEdits).some((k) => (draftEdits[k] ?? '').trim() !== (savedEdits[k] ?? '').trim())
            const info = leadPersonInfo(rows)
            const editFields = fields.filter((f) => f.label !== '날짜' && f.label !== '상품')
            return (
              <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setEditLead(null)}>
                <div
                  className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white text-[#0e1e3a] shadow-2xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between border-b border-[#e2e8f0] px-4 py-3">
                    <div className="flex min-w-0 items-center gap-1.5 text-[15px] font-extrabold text-[#0e1e3a]">
                      <Pencil className="h-4 w-4 shrink-0 text-[#2272eb]" />
                      <span className="truncate">{l.name || '이름 미상'} 정보 수정</span>
                    </div>
                    <button type="button" onClick={() => setEditLead(null)} aria-label="닫기" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#64748b] hover:bg-[#f1f5f9]">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3">
                    <div className="break-keep text-[13px] leading-5 text-[#475569]">통화하며 바뀐 내용을 오른쪽 칸에 고쳐 적으세요. 왼쪽은 받은 정보입니다.</div>
                    {editFields.map((f) => {
                      const ev = editVal(f.label)
                      const edited = ev.trim() !== '' && ev.trim() !== f.value
                      return (
                        <div key={f.label} className={['rounded-xl border bg-white p-2.5', edited ? 'border-[#7ab0f5]' : 'border-[#e2e8f0]'].join(' ')}>
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="text-[13px] font-bold text-[#64748b]">
                              {f.label}
                              {info.age != null && /나이|생년|생일/.test(f.label) ? <span className="ml-1 text-[#1b64da]">만 {info.age}세</span> : null}
                            </span>
                            {/주소|거주지|주소지/.test(f.label) ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setAddrSearch({
                                    onPick: (a) =>
                                      setEditDrafts((d) => ({ ...d, [l.id]: { ...(d[l.id] ?? {}), [f.label]: formatPickedAddress(a) } }))
                                  })
                                }
                                className="inline-flex shrink-0 items-center h-8 gap-1 rounded-lg bg-[#e8f3ff] px-2.5 text-[13px] font-bold text-[#1b64da] hover:bg-[#d6e9ff]"
                              >
                                <Search className="h-3 w-3" /> 주소 검색
                              </button>
                            ) : null}
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="min-w-0 break-keep rounded-lg bg-[#f5f8fd] px-2.5 py-2 text-[15px] font-semibold leading-6 [overflow-wrap:anywhere] text-[#0e1e3a]">
                              {f.label === '주소' ? <MapPin className="mr-0.5 inline h-3.5 w-3.5 text-[#64748b]" /> : null}
                              {f.value}
                            </div>
                            <textarea
                              value={ev}
                              rows={f.value.length > 18 ? 2 : 1}
                              onChange={(e) => setEditDrafts((d) => ({ ...d, [l.id]: { ...(d[l.id] ?? {}), [f.label]: e.target.value } }))}
                              placeholder="고칠 내용"
                              className={[
                                'min-w-0 resize-none rounded-lg border px-2.5 py-2 text-[16px] leading-6 outline-none sm:text-[15px] focus:border-[#2272eb]',
                                edited ? 'border-[#7ab0f5] bg-[#e8f3ff] font-semibold text-[#0e1e3a]' : 'border-[#cbd5e1] bg-white text-[#0e1e3a]'
                              ].join(' ')}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <div className="flex gap-2 border-t border-[#e2e8f0] px-4 py-3">
                    <button
                      type="button"
                      onClick={() => setEditLead(null)}
                      className="flex-1 rounded-xl border border-[#cbd5e1] py-2.5 text-[15px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
                    >
                      닫기
                    </button>
                    <button
                      type="button"
                      disabled={editBusyId === l.id || !editsDirty}
                      onClick={async () => {
                        await saveEdits(l)
                        setEditLead(null)
                      }}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#2272eb] py-2.5 text-[15px] font-bold text-white hover:bg-[#1b64da] disabled:opacity-50"
                    >
                      {editBusyId === l.id ? <Loader2 className="h-4 w-4 animate-spin" /> : null} 저장
                    </button>
                  </div>
                </div>
              </div>
            )
          })()
        : null}

      {addrSearch ? <AddressSearchModal onClose={() => setAddrSearch(null)} onPick={addrSearch.onPick} /> : null}

      {scriptOpen ? <ConsultationScriptModal canEdit={isAdminRole(session.role)} onClose={() => setScriptOpen(false)} /> : null}

      {/* 월간 일정 블록 상세 — 집중 모드 오른쪽 달력에서 일정을 누르면 뜬다 */}
      {schedDetail
        ? (() => {
            const ev = schedDetail
            const st = typeStyle(ev.type)
            const start = new Date(ev.startsAt)
            const end = ev.endsAt ? new Date(ev.endsAt) : null
            const dateStr = Number.isNaN(start.getTime())
              ? ''
              : start.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' })
            const hm = (d: Date): string => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: true })
            const timeStr = Number.isNaN(start.getTime()) ? '' : end ? `${hm(start)} ~ ${hm(end)}` : hm(start)
            return (
              <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setSchedDetail(null)}>
                <div
                  className="flex max-h-[85vh] w-full max-w-sm flex-col overflow-hidden rounded-2xl bg-white text-[#0e1e3a] shadow-2xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[#e2e8f0] px-4 py-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded-full border px-2 py-0.5 text-[13px] font-bold" style={{ backgroundColor: st.bg, borderColor: st.border, color: st.text }}>
                        {st.tag}
                      </span>
                      <span className="truncate text-[17px] font-extrabold text-[#0e1e3a]">{ev.customerName || ev.title || '일정'}</span>
                    </div>
                    <button type="button" onClick={() => setSchedDetail(null)} aria-label="닫기" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#64748b] hover:bg-[#f1f5f9]">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3 text-[15px]">
                    {ev.leadId || (ev.memo ?? '').includes('DB 상담 약속') ? <ScheduleLeadInfo leadId={ev.leadId} name={ev.customerName} /> : null}
                    {ev.title ? (
                      <div className="flex items-start gap-2">
                        <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-[#64748b]" />
                        <span className="min-w-0 flex-1 break-words font-semibold text-[#0e1e3a]">{ev.title}</span>
                      </div>
                    ) : null}
                    {dateStr || timeStr ? (
                      <div className="flex items-center gap-2">
                        <Clock className="h-4 w-4 shrink-0 text-[#64748b]" />
                        <span className="font-semibold text-[#0e1e3a]">{[dateStr, timeStr].filter(Boolean).join(' · ')}</span>
                      </div>
                    ) : null}
                    {ev.location ? (
                      <div className="flex items-start gap-2">
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#64748b]" />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-semibold text-[#0e1e3a]">{ev.location}</span>
                          <span className="mt-1 block"><MapNavButtons location={ev.location} large fill /></span>
                        </span>
                      </div>
                    ) : null}
                    {ev.memo ? (
                      <div className="rounded-xl bg-[#f5f8fd] p-3">
                        <div className="mb-1 text-[13px] font-bold text-[#475569]">메모</div>
                        <div className="whitespace-pre-wrap break-words text-[15px] leading-6 text-[#334155]">{ev.memo}</div>
                      </div>
                    ) : null}
                    <MeetingRecordBody event={ev} />
                  </div>
                  <div className="space-y-2 border-t border-[#e2e8f0] px-4 py-3">
                    {isMeeting(ev) && ev.status !== 'cancelled' ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSchedDetail(null)
                          setRecordTarget({ event: ev })
                        }}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] py-2.5 text-[15px] font-extrabold text-white hover:bg-[#1b64da]"
                      >
                        <StickyNote className="h-4 w-4" /> {recordNoteOf(ev) ? '만남 기록 고치기' : '만남 기록 쓰기'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setSchedDetail(null)}
                      className="w-full rounded-xl border border-[#cbd5e1] py-2.5 text-[15px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
                    >
                      닫기
                    </button>
                  </div>
                </div>
              </div>
            )
          })()
        : null}

      {recordTarget ? (
        <MeetingRecordSheet
          event={recordTarget.event}
          leadId={recordTarget.leadId}
          customerName={recordTarget.customerName}
          defaultType={recordTarget.defaultType}
          onClose={() => setRecordTarget(null)}
          onSaved={(info) => {
            setRecordTarget(null)
            setRecordWarn(info.warning ?? '')
            void loadSched()
            void load() // DB 상태(상담중·계약 등)가 같이 바뀌었을 수 있다
          }}
        />
      ) : null}
      {recordWarn ? (
        <div className="fixed inset-x-0 bottom-4 z-[80] mx-auto w-fit max-w-[92vw] rounded-xl bg-[#fef3c7] px-4 py-2.5 text-[13px] font-bold text-[#92400e] shadow-lg">
          {recordWarn}
          <button type="button" onClick={() => setRecordWarn('')} className="ml-3 underline">
            닫기
          </button>
        </div>
      ) : null}

      {bookingLead ? (
        <LeadBookingSheet
          lead={bookingLead}
          address={leadAddress(bookingLead)}
          details={parseLeadMemo(bookingLead.memo)
            .map((r) => (r.label ? `${r.label}: ${r.value}` : r.value))
            .join(' / ')}
          myName={session.name}
          onClose={() => setBookingLead(null)}
          onBooked={({ note, startsAt }) => {
            patchLead(bookingLead.id, { status: 'appointment', fcNote: note, fcNoteAt: new Date().toISOString() })
            setBookingLead(null)
            // 휴대폰 집중 모드: 방금 잡은 약속이 보이게 달력으로 넘어간다. PC(lg 이상)는 둘 다 보이므로 그대로 둔다.
            if (focus && !window.matchMedia('(min-width: 1024px)').matches) {
              const day = kstDayKey(startsAt)
              bookedDayRef.current = day
              if (!monthPaneRef.current?.querySelector(`[data-day="${day}"]`)) setCalStart(startsAt)
              setFocusPane('month')
            }
            void loadSched() // 집중 모드 우측 월간 일정 즉시 갱신
            if (!focus) window.alert('내 일정표에 등록했습니다.')
          }}
        />
      ) : null}

      {/* 넘긴·받은 기록 — 몇 건을 누구에게 넘겼는지 */}
      {transfers.length > 0 ? (
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
          <h3 className="mb-3 flex items-center flex-wrap gap-1.5 text-[17px] font-bold text-[#0e1e3a]">
            <ArrowRightLeft className="h-4 w-4 text-[#64748b]" /> DB 넘긴·받은 기록
            <span className="text-[13px] font-medium text-[#64748b]">
              {admin
                ? `최근 ${transfers.length}회 · 총 ${transfers.reduce((a, t) => a + t.count, 0)}건`
                : `넘긴 ${transfers.filter((t) => t.fromFcId === session.id).reduce((a, t) => a + t.count, 0)}건 · 받은 ${transfers.filter((t) => t.toFcId === session.id).reduce((a, t) => a + t.count, 0)}건`}
            </span>
          </h3>
          <ul className="divide-y divide-[#e2e8f0]">
            {transfers.map((t) => {
              const sent = t.fromFcId === session.id
              const got = t.toFcId === session.id
              return (
                <li key={t.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5 text-[15px]">
                  <span
                    className={[
                      'rounded-full px-2.5 py-0.5 text-[13px] font-bold',
                      sent ? 'bg-[#f1f5f9] text-[#334155]' : 'bg-[#e8f3ff] text-[#1b64da]'
                    ].join(' ')}
                  >
                    {sent ? '넘김' : got ? '받음' : '이동'}
                  </span>
                  <span className="font-semibold text-[#0e1e3a]">
                    {t.fromFcName} → {t.toFcName}
                  </span>
                  <span className="font-bold text-[#1b64da]">{t.count}건</span>
                  {t.note ? <span className="text-[13px] text-[#475569]">· {t.note}</span> : null}
                  <span className="ml-auto text-[13px] text-[#64748b]">
                    {new Date(t.createdAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}
