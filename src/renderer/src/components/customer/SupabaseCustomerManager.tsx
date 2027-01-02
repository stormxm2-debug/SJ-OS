import { useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import FileDropZone from '@renderer/components/ui/FileDropZone'
import {
  Users,
  Plus,
  Search,
  RefreshCw,
  Loader2,
  AlertTriangle,
  Save,
  X,
  UserRound,
  MapPin,
  FileText,
  Image as ImageIcon,
  Paperclip,
  HeartPulse,
  UsersRound,
  Trash2,
  Pencil,
  Mic,
  Square,
  Briefcase,
  ClipboardList,
  type LucideIcon
} from 'lucide-react'
import type { CustomerAttachment, CustomerRecord } from '@shared/commercial/models'
import {
  createCustomer,
  listCustomers,
  updateCustomer
} from '@renderer/services/commercial/customerService'
import { deleteCustomerRecord, deleteCustomerRecords } from '@renderer/services/commercial/recordDeleteService'
import { listSalesStaff, type SalesStaff } from '@renderer/services/commercial/leadService'
import CustomerDetailModal from '@renderer/components/customer/CustomerDetailModal'
import KbPreConsentDialog from '@renderer/components/customer/KbPreConsentDialog'
import { registrationConsentInsurersFor, selfSignInsurers } from '@renderer/services/insurance-claim/registrationConsentDefaults'
import CustomerTodayStrip from '@renderer/components/customer/CustomerTodayStrip'
import {
  bmiOf,
  CUSTOMER_SOURCES,
  normalizeRrn,
  parseRrn,
  RELATION_OPTIONS,
  validateCustomerInput,
  type CustomerInput
} from '@renderer/services/commercial/customerValidation'
import {
  attachmentKindOf,
  deleteCustomerFile,
  MAX_CUSTOMER_ATTACHMENTS,
  signedUrlsFor,
  uploadCustomerFile
} from '@renderer/services/commercial/customerFilesStorage'
import KbJobNameBox from '@renderer/components/customer/KbJobNameBox'
import { missingKbRegisterInfo, splitSearchAddress } from '@shared/insurance/kbRegisterInfo'
import ReRegisterInsurers from '@renderer/components/customer/ReRegisterInsurers'
import { findCustomerByRrn, isSameInsurerName, type RegistrationHistoryItem } from '@shared/insurance/reRegistration'
import {
  createRegistration,
  listCustomerRegistrations,
  REGISTRATION_INSURERS,
  type CreateRegistrationResult
} from '@renderer/services/commercial/registrationService'
import { loadPreConsentStatus } from '@renderer/services/commercial/registrationPreConsentService'
import { isUnder14, type GuardianRelation } from '@renderer/services/insurance-claim/registrationPreConsent'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { Send, ShieldCheck, ShieldQuestion } from 'lucide-react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { useSession } from '@renderer/navigation/SessionContext'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import CustomerUnderwritingHint from './CustomerUnderwritingHint'
import HealthClassClassifierCard from './HealthClassClassifierCard'
import DesignPlanCheckChips from './DesignPlanCheckChips'
import { designPlanLabel, normalizeDesignPlans, type DesignPlanCode } from '@shared/insurance/designPlans'
import type { UwDisclosureReportLike } from '@shared/insurance/healthClassClassifier'
import { healthProductLabel, listCustomerHealthResults } from '@renderer/services/commercial/healthRecordService'
import { buildCareRecords } from '@renderer/services/health-record/careWorkspace'
import { buildDisclosureReport } from '@renderer/services/health-record/disclosureCheck'
import MapNavButtons from '@renderer/components/ui/MapNavButtons'
import { PhoneSegments, RrnSegments } from '@renderer/components/ui/SegmentedInputs'
import { setUnderwritingPrefill } from '@renderer/services/underwriting-ai/underwritingPrefill'
import { PhoneLink } from '../ui/PhoneLink'

/**
 * 고객관리 v2 — 승인 시안 반영.
 *
 *  - 생년월일·태그·상태 입력 없음. 주민번호에서 나이·성별·생년월일 자동 계산.
 *  - 유입경로 칩 4종(지인/돌방/소개/DB), 병력, 키/몸무게(BMI 자동), 주소.
 *  - 첨부: 사진+PDF+음성 고객당 최대 8개 (비공개 버킷 + 서명 URL 표시).
 *    음성 = 통화·상담 녹취(추후 민원 방지 증거) — 파일 업로드 + 인앱 녹음 지원.
 *  - 가족 추가: 가족도 각각 정식 고객으로 저장하되 household로 묶어 카드에 표시.
 *    가족 주소를 비우면 세대주 주소를 자동 상속.
 * RLS(본인 고객)가 실제 접근 경계. 주민번호·병력 등 PII는 로깅하지 않는다.
 */

const RT_TABLES = ['customers']

/** 부모 서명 창에 미리 채울 값 — 세대주의 자녀로 등록할 때만 세대주를 부모로 본다(창에서 고칠 수 있다). */
type GuardianHint = { name?: string; relation?: GuardianRelation }
function guardianHintFrom(head: { name: string; rrn?: string } | undefined, relation: string | undefined): GuardianHint {
  const info = head && relation === '자녀' ? parseRrn(head.rrn) : null
  if (!head || !info || info.age < 19) return {}
  return { name: head.name.trim(), relation: info.gender === '남' ? '부' : '모' }
}

/** 만 14세 미만 자녀 주민번호를 넣으면 바로 보이는 알림 */
function GuardianNotice({ requesting, className = '' }: { requesting: boolean; className?: string }): JSX.Element {
  return (
    <div role="status" className={`mt-2 rounded-xl border border-[#fcd34d] bg-[#fef3c7] px-3 py-2.5 text-[#92400e] ${className}`}>
      <p className="text-[14px] font-bold">만 14세 미만 자녀입니다 — 부모님 서명이 필요합니다.</p>
      <p className="mt-0.5 text-[13px] font-medium">
        {requesting
          ? '저장하거나 고객등록을 요청하면 부모님 서명 창이 바로 열립니다. 부모님이 옆에 계실 때 진행해 주세요.'
          : '아래에서 KB손해보험을 고르면 등록할 때 부모님 서명까지 한 번에 받습니다.'}
      </p>
    </div>
  )
}

interface FamilyDraft {
  relation: string
  name: string
  rrn: string
  phone: string
  address: string
  /** 직업 (2026-12-09 팀장 요청 — 가족도 직업 입력) */
  job: string
}

interface FormState {
  editingId: string | null
  /** 가족 추가 대상 세대(기존 고객의 가족으로 등록할 때). */
  joinHouseholdId?: string
  /** 담당 FC 지정(총무/관리자) — 비우면 본인 소유. 신규 등록에만 사용. */
  ownerStaffId?: string
  name: string
  phone: string
  rrn: string
  source: string
  address: string
  heightCm: string
  weightKg: string
  medicalHistory: string
  job: string
  attachments: CustomerAttachment[]
  relation: string
  family: FamilyDraft[]
  /** AI 설계매니저가 설계할 플랜 — 정규화 코드(driver/comprehensive/...) */
  requestedPlans: DesignPlanCode[]
}

function emptyForm(): FormState {
  return {
    editingId: null,
    joinHouseholdId: undefined,
    ownerStaffId: undefined,
    name: '',
    phone: '',
    rrn: '',
    source: '지인',
    address: '',
    heightCm: '',
    weightKg: '',
    medicalHistory: '',
    job: '',
    attachments: [],
    relation: '본인',
    family: [],
    requestedPlans: []
  }
}

function numOr(v: string): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** 고객 명단을 한 번에 그리는 세대 수 — 나머지는 [더 보기] */
const CUSTOMER_PAGE = 50

export default function SupabaseCustomerManager(): JSX.Element {
  const { navigate } = useNavigation()
  const { session } = useSession()
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  const [query, setQuery] = useState('')

  // 대표/관리자/팀장은 RLS로 직원 고객까지 내려오므로 화면에서 "내 고객"과
  // "직원 고객"을 분리한다 (대표 지시: 내 것과 섞이지 않게). FC는 원래 본인만.
  // 직원 모드(대표·관리자가 '직원 모드'로 볼 때)는 FC와 똑같이 — 관리자 UI 숨기고 내 고객만.
  const { mode } = useAppMode()
  const elevated = session.role !== 'fc' && mode === 'ceo'
  const [scope, setScope] = useState<'mine' | 'staff'>('mine')
  // 담당 FC 지정용 영업 직원 목록 (총무/관리자/팀장만 로드). 고객을 특정 FC 소유로 등록할 때 사용.
  const [staffOptions, setStaffOptions] = useState<SalesStaff[]>([])
  useEffect(() => {
    if (!elevated) return
    void listSalesStaff().then(setStaffOptions)
  }, [elevated])

  const [detail, setDetail] = useState<CustomerRecord | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [showDesignExtras, setShowDesignExtras] = useState(false)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [formErrors, setFormErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  // 등록/수정 폼은 목록 위에 열린다. 화면은 창(window)이 아니라 가운데 영역이 스크롤되므로
  // window.scrollTo 로는 안 올라간다 — 폼 자체를 화면으로 끌어온다(안 그러면 '수정창이 안 뜬 것'처럼 보임).
  const formRef = useRef<HTMLDivElement>(null)
  const showFormTop = (): void => {
    window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }

  const [attachUrls, setAttachUrls] = useState<Map<string, string>>(new Map())

  // 편집 중인 고객에게 저장된 심평원·하이픈·AI 판독 진료내역이 있으면 고지의무 리포트를 자동으로 만들어
  // 건강체 vs 간편(3.x.5) 분류기에 그대로 넣는다(고객등록 폼 → 분류기 자동 연결).
  const [customerDisclosure, setCustomerDisclosure] = useState<{ report: UwDisclosureReportLike; sourceLabel: string } | null>(null)
  useEffect(() => {
    const id = form.editingId
    if (!id) {
      setCustomerDisclosure(null)
      return
    }
    let active = true
    const name = form.name
    void listCustomerHealthResults({ id, name })
      .then((res) => {
        if (!active) return
        const hit = res.items.find((r) => r.status === 'completed' && r.result)
        if (!hit || !hit.result) {
          setCustomerDisclosure(null)
          return
        }
        const report = buildDisclosureReport(buildCareRecords(hit.result))
        const when = new Date(hit.createdAt).toLocaleDateString('ko-KR')
        setCustomerDisclosure({
          report,
          sourceLabel: `저장된 진료내역 ${report.totalRecords}건 자동 반영 · ${healthProductLabel(hit.product)} · ${when} 조회`
        })
      })
      .catch(() => {
        if (active) setCustomerDisclosure(null)
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.editingId])

  // 인앱 음성 녹음 (상담 동의 녹취 — 추후 민원 방지 증거)
  const [recording, setRecording] = useState(false)
  const [recSec, setRecSec] = useState(0)
  const recRef = useRef<MediaRecorder | null>(null)
  const recChunksRef = useRef<Blob[]>([])
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // 고객등록(보험사) 요청 — 수정 화면에서 사용
  const [regPick, setRegPick] = useState<string[]>([])
  // '기타'를 골랐을 때 직접 입력한 보험사 이름
  const [regOther, setRegOther] = useState('')
  const regNames = (): string[] => regPick.map((x) => (x === '기타' && regOther.trim() ? regOther.trim() : x))
  const [regBusy, setRegBusy] = useState(false)
  const regHasKb = regPick.some((x) => isSameInsurerName(x, 'KB손해보험'))
  // 이미 등록된 보험사(재등록 체크)와 등록일 — 수정 화면에서만
  const editing = form.editingId ? customers.find((c) => c.id === form.editingId) : undefined
  const registeredNames = (editing?.registeredInsurers ?? []).filter((x) => x !== '기타')
  const isRegistered = (ins: string): boolean => registeredNames.some((r) => isSameInsurerName(r, ins))
  const [regHistory, setRegHistory] = useState<RegistrationHistoryItem[]>([])
  useEffect(() => {
    let active = true
    if (!form.editingId) {
      setRegHistory([])
      return
    }
    void listCustomerRegistrations(form.editingId).then((rows) => {
      if (active) setRegHistory(rows ?? [])
    })
    return () => {
      active = false
    }
    // customers 가 새로 오면(실시간) 등록일·대기 표시도 다시 읽는다.
  }, [form.editingId, customers])
  const toggleRegPick = (ins: string): void =>
    setRegPick((prev) => (prev.some((x) => isSameInsurerName(x, ins)) ? prev.filter((x) => !isSameInsurerName(x, ins)) : [...prev, ins]))
  // KB 는 주소와 직업이 있어야 등록된다 — 요청하기 전에 이 화면에서 바로 받는다.
  const kbMissingText = (who: string, c: { address?: string; job?: string }): string[] => {
    const missing = regHasKb ? missingKbRegisterInfo(c) : []
    return missing.length ? [`${who}KB손해보험 등록에는 ${missing.join('·')}이(가) 필요합니다. 입력한 뒤 다시 눌러 주세요.`] : []
  }
  // 방금 만든 요청 중 고객 서명을 받을 차례(가족도 각자 1건). 만 14세 이상 미성년은 KB손해보험만 본인 서명으로 받는다.
  // 슬롯이 등록된 손해보험사(KB·삼성·DB·현대·메리츠·한화·롯데·NH농협·흥국·하나·라이나) 전부를 넘겨
  // 그 요청에 포함된 손해보험사 전체가 서명 1개를 함께 쓴다.
  // 만 14세 미만은 같은 창에서 부모 서명을 받는다.
  const [consentQueue, setConsentQueue] = useState<
    { registrationId: string; customerName: string; insurers: string[]; guardian?: GuardianHint }[]
  >([])
  const askPreConsent = (
    registrationId: string | undefined,
    customerName: string,
    rrn?: string,
    insurers = regNames(),
    guardian: GuardianHint = {}
  ): boolean => {
    if (!registrationId) return false
    const specs = selfSignInsurers(registrationConsentInsurersFor(insurers), (parseRrn(rrn)?.age ?? 19) < 19)
    if (!specs.length) return false
    setConsentQueue((q) => [...q, { registrationId, customerName, insurers: specs.map((s) => s.name), guardian: isUnder14(rrn) ? guardian : undefined }])
    return true
  }
  const [regMsg, setRegMsg] = useState<{ ok: boolean; text: string } | undefined>()

  const load = async (): Promise<void> => {
    // 직원 모드/FC는 내 고객만 (대표가 직원 모드로 보면 FC처럼 본인 고객만 보이게).
    const res = await listCustomers({ mineOnly: !elevated })
    setCustomers(res.customers)
    setError(res.ok ? undefined : res.error)
    setLoading(false)
  }

  const removeCustomer = async (c: CustomerRecord): Promise<void> => {
    const msg = `${c.name} 고객을 완전히 삭제할까요?\n\n⚠️ 이 고객의 상담기록·고객등록 요청·청구 분석도 함께 삭제되고, 일정의 고객 연결이 해제됩니다. 되돌릴 수 없습니다.`
    if (typeof window !== 'undefined' && !window.confirm(msg)) return
    const res = await deleteCustomerRecord(c.id)
    if (!res.ok) {
      setError(res.error)
      return
    }
    await load()
  }

  // 체크 후 일괄 삭제
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const toggleSelect = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const removeSelected = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return
    const msg = `선택한 고객 ${ids.length}명을 완전히 삭제할까요?\n\n⚠️ 이 고객들의 상담기록·고객등록 요청·청구 분석도 함께 삭제되고, 일정의 고객 연결이 해제됩니다. 되돌릴 수 없습니다.`
    if (typeof window !== 'undefined' && !window.confirm(msg)) return
    setBulkBusy(true)
    const res = await deleteCustomerRecords(ids)
    setBulkBusy(false)
    setError(res.ok ? undefined : res.error)
    setSelected(new Set())
    await load()
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elevated]) // 모드 전환(대표↔직원) 시 고객 범위를 다시 불러온다
  useRealtimeSync(RT_TABLES, load)

  // 편집 중 고객의 첨부 미리보기 URL
  useEffect(() => {
    if (form.attachments.length === 0) {
      setAttachUrls(new Map())
      return
    }
    let active = true
    void signedUrlsFor(form.attachments).then((m) => {
      if (active) setAttachUrls(m)
    })
    return () => {
      active = false
    }
  }, [form.attachments])

  const mineList = useMemo(() => customers.filter((c) => c.ownerStaffId === session.id), [customers, session.id])
  const staffList = useMemo(() => customers.filter((c) => c.ownerStaffId !== session.id), [customers, session.id])
  const scoped = !elevated ? customers : scope === 'mine' ? mineList : staffList

  // 검색어는 한 박자 늦게 반영 — 타이핑할 때마다 수천 명을 다시 거르느라 입력이 끊기던 것 (2026-12-21)
  const deferredQuery = useDeferredValue(query)
  const visible = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    if (!q) return scoped
    return scoped.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.phone ?? '').includes(q) ||
        (c.address ?? '').toLowerCase().includes(q)
    )
  }, [scoped, deferredQuery])

  // 검색/범위가 바뀌면 화면에 없는 고객이 선택된 채 남지 않게 정리
  useEffect(() => {
    setSelected(new Set())
  }, [query, scope])
  const visibleIds = visible.map((c) => c.id)
  const selectedVisible = visibleIds.filter((id) => selected.has(id))
  const allSelected = visibleIds.length > 0 && selectedVisible.length === visibleIds.length

  /**
   * 세대 단위 그룹: 세대주(또는 미배정) → 가족 구성원.
   * 예전에는 고객마다 전체 명단을 다시 훑어(고객 수의 제곱만큼 계산) 명단이 많으면 화면이 멈췄다.
   * 세대 번호로 한 번에 묶어 고객 수만큼만 계산한다 (결과는 같다).
   */
  const households = useMemo(() => {
    const byId = new Map(visible.map((c) => [c.id, c]))
    const groups: { head: CustomerRecord; members: CustomerRecord[] }[] = []
    const membersOf = new Map<string, CustomerRecord[]>()
    const memberIds = new Set<string>()
    for (const c of visible) {
      const isHead = !c.householdId || c.householdId === c.id
      if (!isHead && c.householdId && byId.has(c.householdId)) {
        memberIds.add(c.id)
        const list = membersOf.get(c.householdId) ?? []
        list.push(c)
        membersOf.set(c.householdId, list)
      }
    }
    for (const c of visible) {
      if (memberIds.has(c.id)) continue
      const key = c.householdId ?? c.id
      groups.push({ head: c, members: (membersOf.get(key) ?? []).filter((m) => m.id !== c.id) })
    }
    return groups
  }, [visible])

  // 한 번에 다 그리지 않고 50세대씩 — 수천 명을 한꺼번에 그려서 생기던 렉 (2026-12-21)
  const [shownCount, setShownCount] = useState(CUSTOMER_PAGE)
  useEffect(() => setShownCount(CUSTOMER_PAGE), [deferredQuery, scope])
  const shownHouseholds = useMemo(() => households.slice(0, shownCount), [households, shownCount])
  const hiddenCount = households.length - shownHouseholds.length

  const openCreate = (): void => {
    setForm(emptyForm())
    setFormErrors([])
    setRegPick([]); setRegOther('')
    setRegMsg(undefined)
    setShowForm(true)
  }

  /** 새로 적던 분이 이미 있는 고객일 때 — 그 고객을 열고, 새로 적은 연락처·주소·직업과 고른 보험사를 옮겨 준다. */
  const openExisting = (c: CustomerRecord): void => {
    const typed = form
    const picks = regPick.map((p) => c.registeredInsurers.find((r) => r !== '기타' && isSameInsurerName(r, p)) ?? p)
    const other = regOther
    openEdit(c)
    setForm((f) => ({
      ...f,
      phone: typed.phone.replace(/\D/g, '').length >= 10 ? typed.phone : f.phone,
      address: typed.address.trim() || f.address,
      job: typed.job.trim() || f.job
    }))
    setRegPick(picks)
    setRegOther(other)
  }

  /** 같은 보험사 요청이 이미 대기 중일 때 — 새로 만들지 않고, 아직 서명 전이면 그 요청의 서명 창을 연다. */
  const continueOpenRequest = async (
    open: NonNullable<CreateRegistrationResult['open']>,
    text: string,
    customerName: string,
    rrn?: string
  ): Promise<void> => {
    const status = await loadPreConsentStatus(open.id)
    const unsigned = Boolean(status && !status.signedAt && !status.faxedAt)
    const signing = unsigned && askPreConsent(open.id, customerName, rrn, open.requestInsurers)
    const names = regNames()
    setRegPick((prev) => prev.filter((_, i) => !open.insurers.includes(names[i])))
    const rest = names.length - open.insurers.length
    setRegMsg({
      ok: false,
      text: `${text}${signing ? ' 아직 서명 전이라 서명 창을 열었습니다.' : ''}${rest > 0 ? ` 나머지 ${rest}곳은 [고객등록 요청]을 다시 눌러 주세요.` : ''}`
    })
  }

  const openEdit = (c: CustomerRecord): void => {
    setForm({
      editingId: c.id,
      joinHouseholdId: undefined,
      name: c.name,
      phone: c.phone ?? '',
      rrn: c.rrn ?? '',
      source: c.source ?? '지인',
      address: c.address ?? '',
      heightCm: c.heightCm ? String(c.heightCm) : '',
      weightKg: c.weightKg ? String(c.weightKg) : '',
      medicalHistory: c.medicalHistory ?? '',
      job: c.job ?? '',
      attachments: c.attachments ?? [],
      relation: c.relation ?? '본인',
      family: [],
      requestedPlans: normalizeDesignPlans(c.requestedPlans ?? [])
    })
    setFormErrors([])
    setRegPick([]); setRegOther('')
    setRegMsg(undefined)
    setShowForm(true)
    showFormTop()
  }

  const submitRegistration = async (): Promise<void> => {
    if (!form.editingId || regPick.length === 0) return
    const missing = kbMissingText('', form)
    if (missing.length > 0) {
      setRegMsg({ ok: false, text: missing[0] })
      return
    }
    setRegBusy(true)
    setRegMsg(undefined)
    // 방금 고친 연락처·주소·직업이 아직 저장 전이면 먼저 저장한다 — 총무와 워커는 저장된 값을 읽는다.
    const stored = customers.find((c) => c.id === form.editingId)
    const changed: Partial<CustomerInput> = {}
    for (const k of ['phone', 'address', 'job'] as const) {
      if (form[k].trim() && form[k].trim() !== (stored?.[k] ?? '').trim()) changed[k] = form[k]
    }
    if (Object.keys(changed).length > 0) {
      const up = await updateCustomer(form.editingId, changed)
      if (!up.ok) {
        setRegBusy(false)
        setRegMsg({ ok: false, text: up.error ?? '고친 고객 정보를 저장하지 못했습니다.' })
        return
      }
    }
    const res = await createRegistration(form.editingId, regNames())
    setRegBusy(false)
    // 화면에서 고치는 중일 수 있으므로 저장된 고객 이름을 쓴다(동의서에 넣기 전 대조하는 값).
    const saved = customers.find((c) => c.id === form.editingId)
    if (res.open) {
      await continueOpenRequest(res.open, res.error ?? '', saved?.name ?? form.name, saved?.rrn ?? form.rrn)
    } else if (res.ok) {
      askPreConsent(res.id, saved?.name ?? form.name, saved?.rrn ?? form.rrn)
      setRegMsg({ ok: true, text: `${regPick.length}개 보험사 고객등록을 요청했습니다 — 관리자에게 알림이 전송됐어요.` })
      setRegPick([]); setRegOther('')
      void listCustomerRegistrations(form.editingId).then((rows) => rows && setRegHistory(rows))
    } else {
      setRegMsg({ ok: false, text: res.error ?? '요청에 실패했습니다.' })
    }
  }

  const openAddFamily = (head: CustomerRecord): void => {
    setForm({
      ...emptyForm(),
      joinHouseholdId: head.householdId ?? head.id,
      relation: '배우자',
      address: '', // 비우면 저장 시 세대주 주소 상속
      source: head.source ?? '지인'
    })
    setFormErrors([])
    setShowForm(true)
    showFormTop()
  }

  const onPickFiles = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    await addAttachmentFiles(files)
  }

  /** 파일 선택·드롭 공용 첨부 처리 (개수 제한 + 종류 검사 + 업로드). */
  const addAttachmentFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    if (form.attachments.length + files.length > MAX_CUSTOMER_ATTACHMENTS) {
      setFormErrors([`첨부는 고객당 최대 ${MAX_CUSTOMER_ATTACHMENTS}개입니다.`])
      return
    }
    setUploading(true)
    setFormErrors([])
    for (const f of files) {
      if (!attachmentKindOf(f)) {
        setFormErrors((prev) => [...prev, `${f.name}: 사진/PDF/음성만 가능합니다.`])
        continue
      }
      const res = await uploadCustomerFile(f)
      if (res.ok) {
        setForm((prev) => ({ ...prev, attachments: [...prev.attachments, res.attachment] }))
      } else {
        setFormErrors((prev) => [...prev, `${f.name}: ${res.error}`])
      }
    }
    setUploading(false)
  }

  const removeAttachment = (att: CustomerAttachment): void => {
    setForm((prev) => ({ ...prev, attachments: prev.attachments.filter((a) => a.path !== att.path) }))
    void deleteCustomerFile(att.path)
  }

  const stopRecTimer = (): void => {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current)
      recTimerRef.current = null
    }
  }

  /** 녹음 시작 — 정지 시 파일로 만들어 기존 업로드 경로 재사용. */
  const startRecording = async (): Promise<void> => {
    if (recording) return
    if (form.attachments.length >= MAX_CUSTOMER_ATTACHMENTS) {
      setFormErrors([`첨부는 고객당 최대 ${MAX_CUSTOMER_ATTACHMENTS}개입니다.`])
      return
    }
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setFormErrors(['이 기기에서는 녹음을 지원하지 않습니다. 녹음 파일을 업로드해 주세요.'])
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setFormErrors(['마이크 권한을 허용해야 녹음할 수 있습니다.'])
      return
    }
    const mimeType = ['audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t))
    const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
    recChunksRef.current = []
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) recChunksRef.current.push(e.data)
    }
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop())
      const type = rec.mimeType || 'audio/webm'
      const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'
      const now = new Date()
      const pad = (n: number): string => String(n).padStart(2, '0')
      const fname = `상담녹음_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}.${ext}`
      const file = new File([new Blob(recChunksRef.current, { type })], fname, { type })
      recChunksRef.current = []
      setUploading(true)
      void uploadCustomerFile(file).then((res) => {
        setUploading(false)
        if (res.ok) setForm((prev) => ({ ...prev, attachments: [...prev.attachments, res.attachment] }))
        else setFormErrors((prev) => [...prev, `${fname}: ${res.error}`])
      })
    }
    recRef.current = rec
    rec.start()
    setRecSec(0)
    setRecording(true)
    recTimerRef.current = setInterval(() => setRecSec((s) => s + 1), 1000)
  }

  /** 녹음 정지 → onstop에서 업로드. */
  const stopRecording = (): void => {
    stopRecTimer()
    setRecording(false)
    const rec = recRef.current
    recRef.current = null
    if (rec && rec.state !== 'inactive') rec.stop()
  }

  /** 업로드 없이 폐기 — 폼 닫힘/화면 이탈 시. */
  const discardRecording = (): void => {
    stopRecTimer()
    setRecording(false)
    const rec = recRef.current
    recRef.current = null
    if (rec && rec.state !== 'inactive') {
      rec.onstop = null
      rec.ondataavailable = null
      try {
        rec.stop()
      } catch {
        /* ignore */
      }
      rec.stream.getTracks().forEach((t) => t.stop())
    }
  }

  useEffect(() => {
    if (!showForm) discardRecording()
    return discardRecording
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showForm])

  const buildInput = (over?: Partial<CustomerInput>): CustomerInput => ({
    name: form.name,
    phone: form.phone,
    address: form.address,
    source: form.source,
    status: 'new',
    tags: [],
    rrn: form.rrn ? normalizeRrn(form.rrn) : undefined,
    medicalHistory: form.medicalHistory,
    job: form.job,
    heightCm: numOr(form.heightCm),
    weightKg: numOr(form.weightKg),
    attachments: form.attachments,
    relation: form.relation,
    requestedPlans: normalizeDesignPlans(form.requestedPlans),
    ...over
  })

  // 새로 등록하는 분의 주민번호가 이미 있는 고객과 같으면 알려 준다(내가 볼 수 있는 고객 안에서).
  const existingCustomer = form.editingId ? undefined : findCustomerByRrn(customers, form.rrn)

  const submit = async (): Promise<void> => {
    const input = buildInput()
    const v = validateCustomerInput(input)
    const famErrors: string[] = []
    form.family.forEach((f, i) => {
      if (!f.name.trim()) famErrors.push(`가족 ${i + 1}: 이름을 입력해주세요.`)
      if (f.rrn.trim() && !parseRrn(f.rrn)) famErrors.push(`가족 ${i + 1}: 주민번호를 확인해주세요.`)
    })
    if (!form.editingId) {
      const headAddress = form.joinHouseholdId
        ? customers.find((c) => c.id === form.joinHouseholdId || (c.householdId === form.joinHouseholdId && c.relation === '본인'))?.address
        : undefined
      famErrors.push(...kbMissingText('', { address: form.address.trim() || headAddress, job: form.job }))
      form.family.forEach((f, i) =>
        famErrors.push(...kbMissingText(`가족 ${i + 1}: `, { address: f.address.trim() || form.address, job: f.job }))
      )
    }
    // 같은 담당의 고객이 이미 있으면 새로 만들지 않는다 — 기존 고객에서 재등록한다.
    if (existingCustomer && !form.joinHouseholdId && existingCustomer.ownerStaffId === (form.ownerStaffId?.trim() || session.id)) {
      famErrors.push(`이미 있는 고객입니다(${existingCustomer.name || '이름 미상'}). 주민등록번호 아래 [기존 고객 열기]를 눌러 주세요.`)
    }
    setFormErrors([...v.errors, ...famErrors])
    if (!v.ok || famErrors.length > 0) return
    setSaving(true)

    if (form.editingId) {
      const res = await updateCustomer(form.editingId, input)
      setSaving(false)
      if (!res.ok) {
        setFormErrors([res.error ?? '저장에 실패했습니다.'])
        return
      }
    } else if (form.joinHouseholdId) {
      // 기존 세대에 가족으로 등록 — 주소 비우면 세대주 주소 상속
      const head = customers.find((c) => c.id === form.joinHouseholdId || (c.householdId === form.joinHouseholdId && c.relation === '본인'))
      // 기존 세대에 추가하는 가족은 세대주와 같은 담당(FC) 소유로 등록한다.
      const res = await createCustomer(
        buildInput({
          householdId: form.joinHouseholdId,
          address: form.address.trim() || head?.address || ''
        }),
        head?.ownerStaffId
      )
      if (!res.ok) {
        setSaving(false)
        setFormErrors([res.error ?? '저장에 실패했습니다.'])
        return
      }
      // 기존 세대에 가족으로 추가할 때도, 체크한 보험사가 있으면 그 가족을 총무에게 등록 요청
      if (regPick.length > 0 && res.customer) {
        const rr = await createRegistration(res.customer.id, regNames())
        if (rr.ok) askPreConsent(rr.id, res.customer.name, form.rrn, regNames(), guardianHintFrom(head, form.relation))
        setRegMsg(rr.ok ? { ok: true, text: `${regPick.length}개 보험사 고객등록을 총무에게 요청했습니다.` } : { ok: false, text: rr.error ?? '보험사 등록 요청에 실패했습니다.' })
        setRegPick([]); setRegOther('')
      }
      setSaving(false)
    } else {
      // 세대주 생성 → household 지정 → 가족들 생성 (주소 미입력 시 세대주 주소)
      // 담당 FC 지정(총무/관리자) 시 세대주·가족 모두 그 FC 소유로 등록.
      const assignOwner = form.ownerStaffId?.trim() || undefined
      const headRes = await createCustomer(buildInput({ relation: '본인' }), assignOwner)
      if (!headRes.ok || !headRes.customer) {
        setSaving(false)
        setFormErrors([headRes.error ?? '저장에 실패했습니다.'])
        return
      }
      const headId = headRes.customer.id
      await updateCustomer(headId, { householdId: headId })
      // 가족 생성 (주소 미입력 시 세대주 주소 상속). 각 가족의 id를 모아 등록 요청에 함께 쓴다.
      const targets: { id: string; name: string; rrn: string; relation?: string }[] = [{ id: headId, name: form.name, rrn: form.rrn }]
      for (const fam of form.family) {
        const famRes = await createCustomer({
          name: fam.name,
          phone: fam.phone,
          address: fam.address.trim() || form.address.trim(),
          source: form.source,
          status: 'new',
          tags: [],
          rrn: fam.rrn ? normalizeRrn(fam.rrn) : undefined,
          job: fam.job.trim() || undefined,
          householdId: headId,
          relation: fam.relation,
          attachments: []
        }, assignOwner)
        if (famRes.ok && famRes.customer) targets.push({ id: famRes.customer.id, name: fam.name, rrn: fam.rrn, relation: fam.relation })
      }
      // 체크한 보험사가 있으면 세대주 + 가족 전원을 총무에게 등록 요청 (가족도 '고객등록 현황'에 뜨게)
      if (regPick.length > 0) {
        let ok = 0
        for (const t of targets) {
          const rr = await createRegistration(t.id, regNames())
          if (rr.ok) {
            ok += 1
            askPreConsent(rr.id, t.name, t.rrn, regNames(), guardianHintFrom(form, t.relation))
          }
        }
        setRegMsg(
          ok > 0
            ? { ok: true, text: `본인${targets.length > 1 ? ` 외 가족 ${targets.length - 1}명` : ''} · ${regPick.length}개 보험사 고객등록을 총무에게 요청했습니다.` }
            : { ok: false, text: '보험사 등록 요청에 실패했습니다.' }
        )
        setRegPick([]); setRegOther('')
      }
      setSaving(false)
    }

    setShowForm(false)
    setForm(emptyForm())
    void load()
  }

  const rrnInfo = parseRrn(form.rrn)
  const bmi = bmiOf(numOr(form.heightCm), numOr(form.weightKg))

  return (
    <div className="min-w-0 max-w-full space-y-4">
      {consentQueue[0] ? (
        <KbPreConsentDialog
          key={consentQueue[0].registrationId}
          registrationId={consentQueue[0].registrationId}
          customerName={consentQueue[0].customerName}
          insurers={consentQueue[0].insurers}
          guardian={consentQueue[0].guardian}
          onClose={() => setConsentQueue((q) => q.slice(1))}
        />
      ) : null}
      {/* 헤더 */}
      <div className="min-w-0 max-w-full rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <h2 className="text-[20px] font-extrabold text-[#0e1e3a]">고객관리</h2>
            <span className="text-[17px] font-bold text-[#1b64da]">{scoped.length}명</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void load()}
              aria-label="새로고침"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#e2e8f0] bg-white text-[#475569] transition hover:bg-[#f1f5f9]"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => (showForm ? setShowForm(false) : openCreate())}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap h-11 px-4 text-[15px] rounded-xl bg-[#2272eb] font-bold text-white transition hover:bg-[#1b64da]"
            >
              {showForm ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />} {showForm ? '닫기' : '고객 등록'}
            </button>
          </div>
        </div>
        {error ? (
          <div className="mt-3 flex items-start gap-2 rounded-xl bg-[#ffe4e6] px-3 py-2.5 text-[13px] text-[#be123c]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </div>
        ) : null}
        {/* 대표/관리자/팀장: 내 고객 ↔ 직원 고객 분리 (섞이지 않게) */}
        {elevated ? (
          <div className="mt-3 flex gap-1 rounded-xl bg-[#f1f5f9] p-1">
            <button
              type="button"
              onClick={() => setScope('mine')}
              className={[
                'flex-1 rounded-lg px-3 py-2.5 text-[15px] font-bold transition',
                scope === 'mine' ? 'bg-[#2272eb] text-white' : 'text-[#475569] hover:text-[#0e1e3a]'
              ].join(' ')}
            >
              내 고객 {mineList.length}
            </button>
            <button
              type="button"
              onClick={() => setScope('staff')}
              className={[
                'flex-1 rounded-lg px-3 py-2.5 text-[15px] font-bold transition',
                scope === 'staff' ? 'bg-[#2272eb] text-white' : 'text-[#475569] hover:text-[#0e1e3a]'
              ].join(' ')}
            >
              직원 고객 {staffList.length}
            </button>
          </div>
        ) : null}
        <div className="mt-3 flex min-w-0 items-center gap-2 rounded-xl border border-[#cbd5e1] bg-white px-3 focus-within:border-[#2272eb]">
          <Search className="h-4 w-4 shrink-0 text-slate-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="이름 · 연락처 · 주소 검색"
            className="min-w-0 w-full py-3 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:outline-none"
          />
        </div>
      </div>

      {/* 오늘 챙길 고객 — 7일 안 생일(내 고객) + 오늘 연락할 고객 바로가기 */}
      {mineList.length > 0 ? <CustomerTodayStrip customers={mineList} onOpen={setDetail} /> : null}

      {/* 등록/수정 폼 */}
      {showForm ? (
        <div ref={formRef} className="scroll-mt-4 break-keep rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] [overflow-wrap:anywhere] sm:p-5">
          <div className="mb-4 text-[20px] font-extrabold text-[#0e1e3a]">
            {form.editingId ? '고객 정보 수정' : form.joinHouseholdId ? '가족 등록 (기존 세대)' : '새 고객 등록'}
          </div>

          {/* 담당 FC 지정 — 총무/관리자/팀장이 특정 FC 고객으로 등록할 때. 비우면 본인 소유. */}
          {elevated && !form.editingId && !form.joinHouseholdId ? (
            <div className="mb-5 rounded-xl bg-[#f5f8fd] p-4">
              <div className="mb-1.5 text-[15px] font-bold text-[#0e1e3a]">담당 FC 지정</div>
              <select
                value={form.ownerStaffId ?? ''}
                onChange={(e) => setForm((f) => ({ ...f, ownerStaffId: e.target.value || undefined }))}
                className="w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[16px] text-[#0e1e3a] focus:border-[#2272eb] focus:outline-none"
              >
                <option value="">나(본인) 고객으로 등록</option>
                {staffOptions
                  .filter((s) => s.id !== session.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} FC 고객으로 등록
                    </option>
                  ))}
              </select>
              <p className="mt-1.5 text-[13px] text-[#475569]">
                {form.ownerStaffId
                  ? `선택한 FC의 고객으로 들어갑니다 (세대주·가족 모두).`
                  : `비워두면 내 개인 고객으로 등록됩니다. FC를 고르면 그 FC 고객이 됩니다.`}
              </p>
            </div>
          ) : null}

          {/* 1) 기본 정보 — 이름·연락처·주민번호 */}
          <FormSection icon={UserRound} title="기본 정보">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="이름 *">
                <input
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="고객 성함"
                  className="w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none"
                />
              </Field>
              <Field label="연락처">
                <PhoneSegments value={form.phone} onChange={(v) => setForm((f) => ({ ...f, phone: v }))} />
              </Field>
            </div>
            <Field label="주민등록번호">
              <div className="flex flex-wrap items-center gap-2">
                <RrnSegments value={form.rrn} onChange={(v) => setForm((f) => ({ ...f, rrn: v }))} />
                {rrnInfo ? (
                  <span className="rounded-full bg-[#d1fae5] px-3 py-1.5 text-[13px] font-medium text-[#065f46]">
                    만 {rrnInfo.age}세 · {rrnInfo.gender} · {rrnInfo.birthDate.replace(/-/g, '.')} 자동계산
                  </span>
                ) : form.rrn.trim() ? (
                  <span className="text-[13px] text-[#475569]">13자리 입력 시 나이·성별 자동 계산</span>
                ) : null}
              </div>
              {isUnder14(form.rrn) ? <GuardianNotice requesting={regHasKb} /> : null}
              {existingCustomer ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-[#fef3c7] px-3 py-2.5 text-[#92400e]">
                  <p className="min-w-0 flex-1 basis-[220px] text-[14px] font-semibold">
                    이미 있는 고객입니다 — {existingCustomer.name || '이름 미상'} ({new Date(existingCustomer.createdAt).toLocaleDateString('ko-KR')} 등록). 기존 고객을 열면 보험사 재등록을 할 수 있습니다.
                  </p>
                  <button
                    type="button"
                    onClick={() => openExisting(existingCustomer)}
                    className="h-11 shrink-0 rounded-xl bg-[#0e1e3a] px-4 text-[14px] font-bold text-white"
                  >
                    기존 고객 열기
                  </button>
                </div>
              ) : null}
            </Field>
          </FormSection>

          {/* 2) 상담 경로 — 유입경로(+관계) */}
          <FormSection icon={UsersRound} title="상담 경로">
            <Field label={form.joinHouseholdId || form.editingId ? '유입경로 / 관계' : '유입경로 (택1)'}>
              <div className="flex flex-wrap items-center gap-1.5">
                {CUSTOMER_SOURCES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, source: s }))}
                    className={[
                      'rounded-full border px-4 py-2 text-[15px] font-medium transition',
                      form.source === s ? 'border-[#2272eb] bg-[#2272eb] text-white' : 'border-[#cbd5e1] bg-white text-[#334155] hover:border-[#2272eb]'
                    ].join(' ')}
                  >
                    {s}
                  </button>
                ))}
                {form.joinHouseholdId || (form.editingId && form.relation !== '본인') ? (
                  <select
                    value={form.relation}
                    onChange={(e) => setForm((f) => ({ ...f, relation: e.target.value }))}
                    className="rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] text-[#0e1e3a] focus:border-[#2272eb] focus:outline-none"
                  >
                    {RELATION_OPTIONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </Field>
          </FormSection>

          {/* 3) 주소 */}
          <FormSection icon={MapPin} title="주소">
            <div>
              <div className="flex items-center gap-2 rounded-xl border border-[#cbd5e1] bg-white px-3 focus-within:border-[#2272eb]">
                <MapPin className="h-4 w-4 shrink-0 text-slate-500" />
                <input
                  value={form.address}
                  onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
                  placeholder="서울 강남구 테헤란로 152, 101동 1001호"
                  className="w-full py-2.5 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:outline-none"
                />
              </div>
              {form.joinHouseholdId ? (
                <p className="mt-1.5 text-[13px] text-[#475569]">비우면 세대주 주소가 자동으로 들어갑니다.</p>
              ) : null}
              {form.address.trim() ? (
                <div className="mt-1.5">
                  <MapNavButtons location={form.address.trim()} large />
                </div>
              ) : null}
            </div>
          </FormSection>

          {/* 4) 보험 심사 참고 — 직업·키/몸무게·병력 */}
          <FormSection icon={HeartPulse} title="보험 심사 참고">
            <Field label="직업">
              <div className="flex items-center gap-2 rounded-xl border border-[#cbd5e1] bg-white px-3 focus-within:border-[#2272eb]">
                <Briefcase className="h-4 w-4 shrink-0 text-slate-500" />
                <input
                  value={form.job}
                  onChange={(e) => setForm((f) => ({ ...f, job: e.target.value }))}
                  placeholder="예: 사무직 / 건설현장 작업 / 택시운전"
                  className="w-full py-2.5 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:outline-none"
                />
              </div>
              <p className="mt-1.5 text-[13px] text-[#475569]">
                직업만 적어 주세요. 직업급수(상해위험등급)는 보험사 직업급수표에 맞춰 자동으로 분류됩니다.
              </p>
            </Field>
            <Field label="키 · 몸무게">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-xl border border-[#cbd5e1] bg-white px-3 focus-within:border-[#2272eb]">
                  <input
                    value={form.heightCm}
                    onChange={(e) => setForm((f) => ({ ...f, heightCm: e.target.value.replace(/[^0-9.]/g, '') }))}
                    inputMode="decimal"
                    placeholder="176"
                    className="w-14 py-2.5 text-right text-[16px] tabular-nums text-[#0e1e3a] placeholder:text-[#64748b] focus:outline-none"
                  />
                  <span className="text-[13px] text-[#475569]">cm</span>
                </div>
                <div className="flex items-center gap-1 rounded-xl border border-[#cbd5e1] bg-white px-3 focus-within:border-[#2272eb]">
                  <input
                    value={form.weightKg}
                    onChange={(e) => setForm((f) => ({ ...f, weightKg: e.target.value.replace(/[^0-9.]/g, '') }))}
                    inputMode="decimal"
                    placeholder="74"
                    className="w-14 py-2.5 text-right text-[16px] tabular-nums text-[#0e1e3a] placeholder:text-[#64748b] focus:outline-none"
                  />
                  <span className="text-[13px] text-[#475569]">kg</span>
                </div>
                {bmi ? <span className="rounded-full bg-[#f1f5f9] px-3 py-1.5 text-[13px] font-medium text-[#334155]">BMI {bmi}</span> : null}
              </div>
            </Field>
            <Field label="병력">
              <textarea
                value={form.medicalHistory}
                onChange={(e) => setForm((f) => ({ ...f, medicalHistory: e.target.value }))}
                placeholder="예: 2023 고혈압 약 복용 중 · 2021 맹장 수술 · 흡연 X"
                className="h-24 w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[16px] leading-6 text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none"
              />
            </Field>
          </FormSection>

          {/* 고객 정보 외 설계·심사 참고(플랜 체크·인수 매칭·건강체/간편 분류)는 기본으로 접어 둔다 */}
          <div className="mb-5">
            <button
              type="button"
              onClick={() => setShowDesignExtras((v) => !v)}
              aria-expanded={showDesignExtras}
              className="flex w-full items-center justify-between rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-left text-[14px] font-semibold text-[#334155] hover:border-[#cbd5e1]"
            >
              <span>
                설계·심사 참고 (선택)
                {form.requestedPlans.length > 0 ? <span className="ml-1.5 text-[12.5px] font-medium text-[#2272eb]">플랜 {form.requestedPlans.length}개 선택됨</span> : null}
              </span>
              <span className="text-[12.5px] font-medium text-[#64748b]">{showDesignExtras ? '접기 ▲' : '펼치기 ▼'}</span>
            </button>
          </div>
          {showDesignExtras ? (
          <>
          {/* 2-2) 설계 플랜 체크 — AI 설계매니저(PR 2 자동조회)가 읽는 정규화 플랜 코드 */}
          <FormSection icon={ClipboardList} title="설계 플랜 체크 (원하는 플랜 1탭 선택)">
            <DesignPlanCheckChips
              value={form.requestedPlans}
              onChange={(next) => setForm((f) => ({ ...f, requestedPlans: next }))}
            />
          </FormSection>

          {/* 병력 → 인수 가능 보험사 자동 매칭 (매칭 없으면 렌더링 안 함) */}
          <CustomerUnderwritingHint medicalHistory={form.medicalHistory} />

          {/* 병력 → 건강체 vs 간편(3.x.5) 자동 분류 (AI 설계매니저 PR 1) */}
          <div className="mb-5">
            <HealthClassClassifierCard
              variant="compact"
              disclosure={customerDisclosure?.report ?? null}
              sourceLabel={customerDisclosure?.sourceLabel}
              customerName={form.name}
              medicalHistoryText={form.medicalHistory}
              requestedPlans={form.requestedPlans}
              resetKey={`${form.editingId ?? form.joinHouseholdId ?? 'new'}:${form.name}`}
              testIdPrefix="customer"
            />
          </div>
          </>
          ) : null}

          {/* 첨부 — 클릭 선택 + 파일 드래그&드롭 */}
          <div className="mb-5">
            <FileDropZone
              accept="image/*,application/pdf,audio/*,.m4a,.mp3,.wav,.aac,.amr,.ogg,.3gp"
              disabled={uploading}
              dropLabel="놓으면 고객 첨부로 업로드됩니다"
              onFiles={(fs) => void addAttachmentFiles(fs)}
            >
            <Field label={`사진 / 서류 / 음성 첨부 (${form.attachments.length}/${MAX_CUSTOMER_ATTACHMENTS}) — 파일을 끌어다 놔도 됩니다`}>
              <div className="flex flex-wrap items-center gap-2">
                {form.attachments.filter((a) => a.kind !== 'audio').map((a) => {
                  const url = attachUrls.get(a.path)
                  return (
                    <span key={a.path} className="group relative">
                      {a.kind === 'image' && url ? (
                        <img src={url} alt={a.name} className="h-16 w-16 rounded-xl border border-[#e2e8f0] object-cover" />
                      ) : (
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex h-16 w-16 flex-col items-center justify-center rounded-xl bg-[#f1f5f9] text-[#475569]"
                        >
                          {a.kind === 'pdf' ? <FileText className="h-5 w-5" /> : <ImageIcon className="h-5 w-5" />}
                          <span className="mt-0.5 max-w-[56px] truncate text-[13px]">{a.name}</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => removeAttachment(a)}
                        aria-label="첨부 삭제"
                        className="absolute -right-1.5 -top-1.5 rounded-full bg-rose-500 p-0.5 text-white shadow"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  )
                })}
                {form.attachments.length < MAX_CUSTOMER_ATTACHMENTS ? (
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={uploading}
                    className="flex h-16 w-16 items-center justify-center rounded-xl border border-dashed border-[#94a3b8] text-[#475569] transition hover:border-[#2272eb] hover:text-[#1b64da] disabled:opacity-50"
                  >
                    {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  </button>
                ) : null}
                {form.attachments.length < MAX_CUSTOMER_ATTACHMENTS || recording ? (
                  recording ? (
                    <button
                      type="button"
                      onClick={stopRecording}
                      className="flex h-16 min-w-16 animate-pulse flex-col items-center justify-center gap-0.5 rounded-xl bg-[#be123c] px-1.5 text-white"
                    >
                      <Square className="h-4 w-4 fill-current" />
                      <span className="text-[13px] font-bold tabular-nums">
                        {Math.floor(recSec / 60)}:{String(recSec % 60).padStart(2, '0')}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startRecording()}
                      disabled={uploading}
                      aria-label="음성 녹음"
                      className="flex h-16 w-16 flex-col items-center justify-center gap-0.5 rounded-xl border border-dashed border-[#94a3b8] text-[#475569] transition hover:border-rose-400 hover:text-rose-500 disabled:opacity-50"
                    >
                      <Mic className="h-4 w-4" />
                      <span className="text-[13px] font-medium">녹음</span>
                    </button>
                  )
                ) : null}
                <span className="text-[13px] leading-5 text-[#475569]">
                  증권·신분증·검진결과·통화 녹음 등 (사진/PDF/음성) — 상담 녹취는 추후 민원 방지 증거가 됩니다
                </span>
              </div>
              {form.attachments.some((a) => a.kind === 'audio') ? (
                <div className="mt-2 space-y-1.5">
                  {form.attachments.filter((a) => a.kind === 'audio').map((a) => {
                    const url = attachUrls.get(a.path)
                    return (
                      <div key={a.path} className="flex items-center gap-2 rounded-xl bg-[#f5f8fd] px-3 py-2">
                        <Mic className="h-4 w-4 shrink-0 text-[#64748b]" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="truncate text-[13px] font-bold text-[#0e1e3a]">{a.name}</span>
                            {a.uploadedAt ? (
                              <span className="text-[13px] text-[#475569]">{new Date(a.uploadedAt).toLocaleString('ko-KR')} 업로드</span>
                            ) : null}
                          </div>
                          {url ? <audio controls preload="none" src={url} className="mt-1 h-8 w-full" /> : null}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeAttachment(a)}
                          aria-label="음성 첨부 삭제"
                          className="shrink-0 rounded-lg p-1 text-slate-500 hover:text-rose-500"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              ) : null}
              <input
                ref={fileRef}
                type="file"
                accept="image/*,application/pdf,audio/*,.m4a,.mp3,.wav,.aac,.amr,.ogg,.3gp"
                multiple
                onChange={(e) => void onPickFiles(e)}
                className="hidden"
              />
            </Field>
            </FileDropZone>
          </div>

          {/* 고객등록 (보험사) — 저장된 고객에서만, 추후 추가 요청도 여기서 */}
          {!form.joinHouseholdId ? (
            <div className="mb-5 border-t border-[#e2e8f0] pt-5">
              <div className="mb-3 flex items-center gap-1.5 text-[15px] font-bold text-[#0e1e3a]">
                <ShieldCheck className="h-4 w-4 text-[#64748b]" /> 고객등록 — 등록할 보험사 체크
              </div>
              <ReRegisterInsurers registered={registeredNames} history={regHistory} picked={regPick} onToggle={toggleRegPick} />
              <div className="mb-2 flex flex-wrap gap-1.5">
                {REGISTRATION_INSURERS.filter((ins) => !isRegistered(ins)).map((ins) => {
                  const picked = regPick.includes(ins)
                  return (
                    <button
                      key={ins}
                      type="button"
                      onClick={() => toggleRegPick(ins)}
                      className={[
                        'rounded-full border px-3.5 py-2 text-[13px] font-medium transition',
                        picked
                          ? 'border-[#2272eb] bg-[#2272eb] text-white'
                          : 'border-[#cbd5e1] bg-white text-[#334155] hover:border-[#2272eb]'
                      ].join(' ')}
                    >
                      {ins}
                    </button>
                  )
                })}
              </div>
              {regPick.includes('기타') ? (
                <input
                  value={regOther}
                  onChange={(e) => setRegOther(e.target.value)}
                  maxLength={30}
                  placeholder="보험사 이름을 입력하세요 (예: ○○손해보험)"
                  className="mb-2 w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[16px] text-[#0e1e3a] outline-none placeholder:text-[#64748b] focus:border-[#2272eb]"
                />
              ) : null}
              {regHasKb ? (
                <div className="mb-2 space-y-2">
                  {kbMissingText('', form).map((t) => (
                    <p key={t} className="rounded-lg bg-[#fef3c7] px-2.5 py-1.5 text-[13px] font-semibold text-[#92400e]">
                      ⚠ {t}
                    </p>
                  ))}
                  {form.address.trim() && !splitSearchAddress(form.address) ? (
                    <p className="rounded-lg bg-[#fef3c7] px-2.5 py-1.5 text-[13px] font-semibold text-[#92400e]">
                      ⚠ 주소에 번호가 없어 KB에서 찾지 못할 수 있습니다. 예: 서울 강남구 테헤란로 152, 101동 1001호
                    </p>
                  ) : null}
                  <KbJobNameBox job={form.job} canEdit={elevated} />
                </div>
              ) : null}
              {form.editingId ? null : (
                <p className="mb-1 text-[13px] text-[#475569]">
                  체크한 보험사는 고객 저장과 함께 총무에게 등록 요청됩니다{regPick.length > 0 ? ` (${regPick.length}개사)` : ''}.
                </p>
              )}
              {form.editingId ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void submitRegistration()}
                  disabled={regBusy || regPick.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 text-[15px] rounded-xl bg-[#2272eb] font-bold text-white transition hover:bg-[#1b64da] disabled:opacity-50"
                >
                  {regBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  고객등록 요청{regPick.length > 0 ? ` (${regPick.length}개사)` : ''}
                </button>
                <span className="text-[13px] text-[#475569]">관리자가 처리하면 알림으로 알려드립니다</span>
              </div>
              ) : null}
              {regMsg ? (
                <p className={['mt-1.5 text-[13px]', regMsg.ok ? 'text-[#065f46]' : 'text-[#be123c]'].join(' ')}>{regMsg.text}</p>
              ) : null}
            </div>
          ) : null}

          {/* 가족 추가 (신규 세대 등록 시) */}
          {!form.editingId && !form.joinHouseholdId ? (
            <div className="mb-5 border-t border-[#e2e8f0] pt-5">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[15px] font-bold text-[#0e1e3a]">
                  <UsersRound className="h-4 w-4 text-[#64748b]" /> 가족 {form.family.length}명
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setForm((f) => ({ ...f, family: [...f.family, { relation: '배우자', name: '', rrn: '', phone: '', address: '', job: '' }] }))
                  }
                  className="inline-flex items-center gap-1 rounded-xl bg-[#e8f3ff] px-3.5 py-2 text-[13px] font-bold text-[#1b64da] transition hover:bg-[#d6e9ff]"
                >
                  <Plus className="h-4 w-4" /> 가족 추가
                </button>
              </div>
              {form.family.length === 0 ? (
                <p className="text-[13px] text-[#475569]">가족을 추가하면 각각 고객으로 저장되고, 카드에서 가족으로 묶여 보입니다. 주소를 비우면 위 주소를 따라갑니다.</p>
              ) : (
                <div className="space-y-2">
                  {form.family.map((fam, i) => (
                    <div key={i} className="grid grid-cols-1 gap-2 rounded-xl bg-[#f5f8fd] p-3 sm:grid-cols-[90px_1fr_1fr_1fr]">
                      <select
                        value={fam.relation}
                        onChange={(e) => setForm((f) => ({ ...f, family: f.family.map((x, j) => (j === i ? { ...x, relation: e.target.value } : x)) }))}
                        className="rounded-xl border border-[#cbd5e1] bg-white px-2 py-2 text-[16px] text-[#0e1e3a] focus:border-[#2272eb] focus:outline-none"
                      >
                        {RELATION_OPTIONS.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                      <input
                        value={fam.name}
                        onChange={(e) => setForm((f) => ({ ...f, family: f.family.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) }))}
                        placeholder="이름 *"
                        className="min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none"
                      />
                      <RrnSegments compact value={fam.rrn} onChange={(v) => setForm((f) => ({ ...f, family: f.family.map((x, j) => (j === i ? { ...x, rrn: v } : x)) }))} />
                      <input
                        value={fam.phone}
                        onChange={(e) => setForm((f) => ({ ...f, family: f.family.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)) }))}
                        placeholder="연락처"
                        inputMode="tel"
                        className="min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none"
                      />
                      <input
                        value={fam.job}
                        onChange={(e) => setForm((f) => ({ ...f, family: f.family.map((x, j) => (j === i ? { ...x, job: e.target.value } : x)) }))}
                        placeholder="직업 (예: 주부, 학생, 사무직)"
                        className="sm:col-span-2 min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none"
                      />
                      <input
                        value={fam.address}
                        onChange={(e) => setForm((f) => ({ ...f, family: f.family.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)) }))}
                        placeholder="주소 (비우면 위 주소)"
                        className="min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, family: f.family.filter((_, j) => j !== i) }))}
                        aria-label="가족 삭제"
                        className="flex h-10 w-10 items-center justify-center justify-self-end rounded-xl text-[#475569] transition hover:bg-[#ffe4e6] hover:text-[#be123c]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                      {isUnder14(fam.rrn) ? <GuardianNotice requesting={regHasKb} className="sm:col-span-4" /> : null}
                      {findCustomerByRrn(customers, fam.rrn) ? (
                        <p className="rounded-lg bg-[#fef3c7] px-2.5 py-1.5 text-[13px] font-semibold text-[#92400e] sm:col-span-4">
                          ⚠ 이미 있는 고객입니다. 여기서 빼고, 고객 목록에서 그분을 열어 재등록해 주세요.
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {formErrors.length > 0 ? (
            <ul className="mb-3 space-y-0.5 text-[15px] text-[#be123c]">
              {formErrors.map((e) => (
                <li key={e}>• {e}</li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={saving || uploading}
            className="inline-flex w-full items-center justify-center gap-2 px-6 py-3.5 text-[17px] sm:w-auto rounded-xl bg-[#2272eb] font-bold text-white transition hover:bg-[#1b64da] disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {form.editingId ? '수정 저장' : form.family.length > 0 ? `본인 + 가족 ${form.family.length}명 등록` : '고객 등록'}
          </button>
        </div>
      ) : null}

      {/* 고객 카드 (세대 묶음) */}
      <div className="min-w-0 max-w-full break-keep rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] [overflow-wrap:anywhere] sm:p-5">
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-[15px] text-[#475569]">
            <Loader2 className="h-4 w-4 animate-spin" /> 고객을 불러오는 중…
          </div>
        ) : households.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#cbd5e1] py-8 text-center text-[15px] text-[#475569]">
            {query ? '검색 결과가 없습니다.' : '등록된 고객이 없습니다. 첫 고객을 등록해보세요.'}
          </div>
        ) : (
          <div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pb-4">
              <label className="inline-flex cursor-pointer items-center gap-2.5 text-[15px] font-bold text-[#0e1e3a]">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-[#2272eb]"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(visibleIds))}
                />
                전체 선택 ({visibleIds.length}명)
              </label>
              {selectedVisible.length > 0 ? (
                <>
                  <span className="text-[15px] font-bold text-[#1b64da]">{selectedVisible.length}명 선택됨</span>
                  <span aria-hidden className="h-0 basis-full sm:hidden" />
                  <button
                    type="button"
                    onClick={() => setSelected(new Set())}
                    className="rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[13px] font-medium text-[#334155] hover:bg-[#f1f5f9]"
                  >
                    선택 해제
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void removeSelected(selectedVisible)}
                    className="ml-auto inline-flex items-center gap-1 rounded-xl bg-[#be123c] px-3.5 py-2 text-[13px] font-bold text-white transition hover:bg-[#9f1239] disabled:opacity-60"
                  >
                    {bulkBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                    선택 {selectedVisible.length}명 삭제
                  </button>
                </>
              ) : (
                <span className="text-[13px] text-[#475569]">체크한 고객을 한 번에 삭제할 수 있어요</span>
              )}
            </div>
            {shownHouseholds.map(({ head, members }) => {
              const info = parseRrn(head.rrn)
              const bmiVal = bmiOf(head.heightCm, head.weightKg)
              return (
                <div key={head.id} className="min-w-0 max-w-full border-t border-[#e2e8f0] py-4 text-[#0e1e3a] sm:py-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:gap-y-2">
                    <input
                      type="checkbox"
                      aria-label={`${head.name} 선택`}
                      className="h-5 w-5 shrink-0 cursor-pointer accent-[#2272eb]"
                      checked={selected.has(head.id)}
                      onChange={() => toggleSelect(head.id)}
                    />
                    <button type="button" onClick={() => setDetail(head)} className="flex min-w-0 items-center gap-1.5 text-left">
                      <span className="py-1 text-[17px] font-bold text-[#0e1e3a] hover:text-[#1b64da]">{head.name}</span>
                    </button>
                    {elevated && scope === 'staff' ? (
                      <span className="rounded-full bg-[#e8f3ff] px-2.5 py-0.5 text-[13px] font-medium text-[#1b64da]">
                        담당 {head.ownerStaffName || '미확인'}
                      </span>
                    ) : null}
                    {info ? (
                      <span className="text-[13px] text-[#475569]">
                        만 {info.age}세 · {info.gender}
                        {bmiVal ? ` · BMI ${bmiVal}` : ''}
                      </span>
                    ) : bmiVal ? (
                      <span className="text-[13px] text-[#475569]">BMI {bmiVal}</span>
                    ) : null}
                    {/* 폰: 유입경로·버튼은 항상 둘째 줄에서 시작해 고객마다 자리가 같다 */}
                    <span aria-hidden className="h-0 basis-full sm:hidden" />
                    {head.source ? (
                      <span className="rounded-full bg-[#f1f5f9] px-2 py-1 text-[13px] font-medium text-[#475569]">{head.source}</span>
                    ) : null}
                    {normalizeDesignPlans(head.requestedPlans ?? []).length > 0 ? (
                      <span className="inline-flex flex-wrap items-center gap-1" data-testid={`customer-plans-${head.id}`}>
                        <ClipboardList className="h-3.5 w-3.5 text-[#64748b]" />
                        {normalizeDesignPlans(head.requestedPlans ?? []).map((code) => (
                          <span key={code} className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[13px] font-medium text-[#1b64da]">
                            {designPlanLabel(code)}
                          </span>
                        ))}
                      </span>
                    ) : null}
                    <span className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5">
                      {members.length > 0 ? (
                        <span className="inline-flex items-center gap-1 text-[13px] text-[#475569]">
                          <UsersRound className="h-3.5 w-3.5" /> 가족 {members.length + 1}명
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setUnderwritingPrefill(head)
                          navigate({ name: 'pre-underwriting' })
                        }}
                        className="inline-flex items-center gap-1 h-9 whitespace-nowrap rounded-xl border border-[#cbd5e1] bg-white px-2.5 text-[13px] sm:px-3 font-medium text-[#334155] transition hover:border-[#2272eb] hover:text-[#1b64da]"
                      >
                        <ShieldQuestion className="h-3.5 w-3.5" /> AI 심사
                      </button>
                      <button
                        type="button"
                        onClick={() => openAddFamily(head)}
                        className="h-9 whitespace-nowrap rounded-xl border border-[#cbd5e1] bg-white px-2.5 text-[13px] sm:px-3 font-medium text-[#334155] transition hover:border-[#2272eb] hover:text-[#1b64da]"
                      >
                        + 가족
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(head)}
                        aria-label="수정"
                        className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#cbd5e1] bg-white text-[#475569] transition hover:border-[#2272eb] hover:text-[#1b64da]"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeCustomer(head)}
                        aria-label="고객 삭제"
                        className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#cbd5e1] bg-white text-[#475569] transition hover:border-[#be123c] hover:text-[#be123c]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </span>
                  </div>
                  {members.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {members.map((m) => (
                        <span key={m.id} className="inline-flex items-center overflow-hidden rounded-full bg-[#f1f5f9]">
                          <input
                            type="checkbox"
                            aria-label={`${m.name} 선택`}
                            className="ml-3 h-4 w-4 cursor-pointer accent-[#2272eb]"
                            checked={selected.has(m.id)}
                            onChange={() => toggleSelect(m.id)}
                          />
                          <button
                            type="button"
                            onClick={() => setDetail(m)}
                            className="px-2.5 py-2 text-[13px] font-medium text-[#334155] transition hover:text-[#1b64da]"
                          >
                            {m.name} ({m.relation ?? '가족'})
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeCustomer(m)}
                            aria-label={`${m.name} 삭제`}
                            className="px-2 py-2 text-[#475569] transition hover:text-[#be123c]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-[#475569]">
                    {head.phone ? <PhoneLink phone={head.phone} className="text-[15px] font-medium tabular-nums text-[#0e1e3a]" /> : null}
                    {head.address ? (
                      <span className="inline-flex items-center gap-1 text-[15px] text-[#334155]">
                        <MapPin className="h-4 w-4 shrink-0 text-[#64748b]" /> {head.address}
                      </span>
                    ) : null}
                    {head.medicalHistory ? (
                      <span className="inline-flex items-center gap-1 font-medium text-[#92400e]">
                        <HeartPulse className="h-4 w-4" /> 병력 있음
                      </span>
                    ) : null}
                    {head.attachments.length > 0 ? (
                      <span className="inline-flex items-center gap-0.5">
                        <Paperclip className="h-4 w-4" /> 첨부 {head.attachments.length}
                      </span>
                    ) : null}
                    {head.registeredInsurers.length > 0 ? (
                      <span className="inline-flex flex-wrap items-center gap-1.5 font-medium text-[#065f46]">
                        <ShieldCheck className="h-4 w-4" /> 등록
                        {head.registeredInsurers.map((ins) => (
                          <span key={ins} className="rounded-full bg-[#d1fae5] px-2.5 py-0.5 text-[13px] font-medium text-[#065f46]">
                            {ins}
                          </span>
                        ))}
                      </span>
                    ) : null}
                    {/* 지도 버튼은 주소 길이와 상관없이 줄 오른쪽 끝에 (2027-01-01 대표 지시) */}
                    {head.address ? (
                      <span className="ml-auto shrink-0">
                        <MapNavButtons location={head.address} large popoverRight />
                      </span>
                    ) : null}
                  </div>
                </div>
              )
            })}
            {hiddenCount > 0 ? (
              <div className="flex flex-wrap items-center justify-center gap-2 border-t border-[#e2e8f0] pt-5">
                <button
                  type="button"
                  onClick={() => setShownCount((n) => n + CUSTOMER_PAGE)}
                  className="rounded-xl bg-[#2272eb] px-5 py-2.5 text-[15px] font-bold text-white hover:bg-[#1b64da]"
                >
                  더 보기 ({Math.min(CUSTOMER_PAGE, hiddenCount)}세대 더 · 남은 {hiddenCount}세대)
                </button>
                <button
                  type="button"
                  onClick={() => setShownCount(households.length)}
                  className="rounded-xl border border-[#e2e8f0] bg-white px-4 py-2.5 text-[13px] font-semibold text-[#475569] hover:bg-[#f8fafc]"
                >
                  모두 보기
                </button>
                <span className="w-full text-center text-[13px] text-[#475569]">이름·전화·주소로 검색하면 바로 찾을 수 있어요.</span>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {detail ? (
        <CustomerDetailModal
          customer={detail}
          onClose={() => setDetail(null)}
          onEdit={() => {
            const c = detail
            setDetail(null)
            openEdit(c)
          }}
        />
      ) : null}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-[#475569]">{label}</span>
      {children}
    </label>
  )
}

/** 입력 폼을 주제별로 묶는 섹션 — 아이콘 헤더 + 옅은 카드로 한눈에 구분되게. */
function FormSection({
  icon: Icon,
  title,
  children
}: {
  icon: LucideIcon
  title: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <section className="mb-5 border-b border-[#e2e8f0] pb-5">
      <div className="mb-3 flex items-center gap-1.5">
        <Icon className="h-4 w-4 text-[#64748b]" />
        <h3 className="text-[15px] font-bold text-[#0e1e3a]">{title}</h3>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  )
}
