import { defaultClaimTemplate, expandClaimValues, mergeClaimTemplate, inferInsurerFromFileName, COMMON_INSURERS } from '@renderer/services/insurance-claim/claimFormDefaults'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ClipboardCheck, Coins, FileSignature, Loader2, Printer, ChevronRight, AlertTriangle, CheckCircle2, HelpCircle, Zap, Upload, FileCheck2, Search, PencilLine, Check } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listHealthRecords, healthProductLabel, type HealthRecordRequest } from '@renderer/services/commercial/healthRecordService'
import { buildCareRecords } from '@renderer/services/health-record/careWorkspace'
import { buildDisclosureReport, DISCLOSURE_STATUS_LABEL, type DisclosureStatus } from '@renderer/services/health-record/disclosureCheck'
import { listInsurerFax, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import { buildClaimFormsHtml, CLAIM_TYPES, type ClaimType } from '@renderer/services/insurance-claim/claimFormHtml'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { isAdminRole, isBackOffice } from '@renderer/navigation/roleAccess'
import {
  listClaimForms,
  uploadClaimForm,
  downloadClaimForm,
  saveClaimFormTemplate,
  templateToItems,
  type InsurerClaimForm
} from '@renderer/services/insurance-claim/claimFormLibrary'

const PdfFillEditor = lazy(() => import('@renderer/components/files/PdfFillEditor'))

/**
 * 설계사 1분 도구 — 제일 귀찮은 3가지를 한 화면에.
 *  ① 고지의무 정리: 조회해 둔 진료내역을 알릴의무 문항별(3개월·1년·5년·중대질병)로 자동 분류
 *  ② 숨은 보험금 찾기: 진료내역 × 보장분석 대조(보험금 발굴·청구비서로 연결)
 *  ③ 보험금 청구서: 보험사 공식 양식(등록된 PDF)에 고객 정보를 채움 — 미등록 보험사는 공통 양식. 접수 팩스번호 표시
 * 흰 카드 + 진한 글자(고정 hex) — CLAUDE.md 색상 규칙.
 */

type Tab = 'disclosure' | 'hidden' | 'form'

const STATUS_STYLE: Record<DisclosureStatus, string> = {
  need: 'bg-[#ffe4e6] text-[#be123c] border-[#fda4af]',
  check: 'bg-[#fef3c7] text-[#92400e] border-[#fcd34d]',
  none: 'bg-[#d1fae5] text-[#065f46] border-[#6ee7b7]'
}
const inputCls =
  'w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-sm text-[#0e1e3a] outline-none focus:border-[#4f46e5]'

function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dotDate = (ymd: string): string => (/^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : ymd || '날짜 미확인')

export default function FcQuickToolsPage(): JSX.Element {
  const [tab, setTab] = useState<Tab>('disclosure')
  return (
    <div className="space-y-4 text-[#0e1e3a]">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-[#0e1e3a]">
          <Zap className="h-5 w-5 text-[#c6982f]" /> 설계사 1분 도구
        </h1>
        <p className="mt-0.5 text-xs text-[#64748b]">제일 귀찮은 3가지 — 고지의무 정리 · 숨은 보험금 찾기 · 보험금 청구서</p>
      </div>
      <div className="grid grid-cols-3 gap-1 rounded-2xl border border-[#e2e8f0] bg-[#f1f5f9] p-1">
        {([
          ['disclosure', '① 고지의무 정리', ClipboardCheck],
          ['hidden', '② 숨은 보험금', Coins],
          ['form', '③ 보험금 청구서', FileSignature]
        ] as [Tab, string, typeof Coins][]).map(([t, label, Icon]) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={[
              'flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-[12px] font-bold transition sm:text-[13px]',
              tab === t ? 'bg-[#0e1e3a] text-white shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'
            ].join(' ')}
          >
            <Icon className="h-4 w-4 shrink-0" /> {label}
          </button>
        ))}
      </div>
      {tab === 'disclosure' ? <DisclosureTab /> : tab === 'hidden' ? <HiddenClaimTab /> : <ClaimFormTab />}
    </div>
  )
}

function Panel({ children }: { children: ReactNode }): JSX.Element {
  return <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] shadow-sm">{children}</div>
}

/* ─────────────── ① 고지의무 정리 ─────────────── */

function DisclosureTab(): JSX.Element {
  const { navigate } = useNavigation()
  const [loading, setLoading] = useState(true)
  const [records, setRecords] = useState<HealthRecordRequest[]>([])
  const [pickId, setPickId] = useState('')

  useEffect(() => {
    void listHealthRecords().then((res) => {
      const usable = res.items.filter((r) => r.status === 'completed' && r.result)
      setRecords(usable)
      if (usable.length > 0) setPickId(usable[0].id)
      setLoading(false)
    })
  }, [])

  const picked = records.find((r) => r.id === pickId)
  const report = useMemo(() => (picked?.result ? buildDisclosureReport(buildCareRecords(picked.result)) : null), [picked])

  if (loading) {
    return (
      <Panel>
        <div className="flex items-center gap-2 py-6 text-sm text-[#64748b]">
          <Loader2 className="h-4 w-4 animate-spin" /> 조회해 둔 진료내역을 불러오는 중…
        </div>
      </Panel>
    )
  }

  if (records.length === 0) {
    return (
      <Panel>
        <div className="py-6 text-center">
          <p className="text-sm font-semibold text-[#0e1e3a]">아직 조회해 둔 진료내역이 없습니다.</p>
          <p className="mt-1 text-[12px] text-[#64748b]">먼저 ‘고객 건강기록’에서 심평원 진료내역을 조회하면, 여기서 문항별로 자동 정리됩니다.</p>
          <button
            type="button"
            onClick={() => navigate({ name: 'health-record' })}
            className="mt-3 inline-flex items-center gap-1 rounded-xl bg-[#0e1e3a] px-4 py-2.5 text-sm font-bold text-white hover:brightness-125"
          >
            진료내역 조회하러 가기 <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </Panel>
    )
  }

  return (
    <div className="space-y-3">
      <Panel>
        <label className="mb-1 block text-[12px] font-bold text-[#475569]">진료내역 선택 (내가 조회한 고객)</label>
        <select value={pickId} onChange={(e) => setPickId(e.target.value)} className={inputCls}>
          {records.map((r) => (
            <option key={r.id} value={r.id}>
              {r.customerName || '이름 없음'} · {healthProductLabel(r.product)} · {new Date(r.createdAt).toLocaleDateString('ko-KR')}
            </option>
          ))}
        </select>
        {report ? (
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            {(['need', 'check', 'none'] as DisclosureStatus[]).map((s) => (
              <div key={s} className={['rounded-xl border px-2 py-2', STATUS_STYLE[s]].join(' ')}>
                <div className="text-[11px] font-bold">{DISCLOSURE_STATUS_LABEL[s]}</div>
                <div className="text-lg font-black">{report.questions.filter((q) => q.status === s).length}문항</div>
              </div>
            ))}
          </div>
        ) : null}
      </Panel>

      {report
        ? report.questions.map((q) => (
            <Panel key={q.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[15px] font-extrabold text-[#0e1e3a]">{q.title}</div>
                  <div className="mt-0.5 text-[12px] text-[#475569]">{q.detail}</div>
                </div>
                <span className={['inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-extrabold', STATUS_STYLE[q.status]].join(' ')}>
                  {q.status === 'need' ? <AlertTriangle className="h-3.5 w-3.5" /> : q.status === 'check' ? <HelpCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                  {DISCLOSURE_STATUS_LABEL[q.status]}
                </span>
              </div>
              {q.hits.length > 0 ? (
                <div className="mt-2.5 space-y-1.5">
                  {q.hits.map((h) => (
                    <div key={h.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-2 text-[13px]">
                      <span className={['shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-bold', STATUS_STYLE[h.status]].join(' ')}>
                        {DISCLOSURE_STATUS_LABEL[h.status]}
                      </span>
                      <span className="shrink-0 font-bold tabular-nums text-[#0e1e3a]">{dotDate(h.date)}</span>
                      <span className="min-w-0 flex-1 break-words font-semibold text-[#0e1e3a]">{h.disease}</span>
                      <span className="basis-full text-[12px] text-[#475569] sm:basis-auto">
                        {h.hospital} · <b className="text-[#334155]">{h.reason}</b>
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-[12px] text-[#64748b]">이 문항에 해당하는 진료내역이 없습니다.</p>
              )}
            </Panel>
          ))
        : null}

      {report ? (
        <div className="rounded-2xl border border-[#fcd34d] bg-[#fffbeb] p-3 text-[12px] leading-5 text-[#92400e]">
          <b>꼭 확인하세요.</b> 이 정리는 심평원 진료내역 {report.totalRecords}건을 기준으로 한 <b>고지 판단 참고용</b>입니다. 최종 고지는 청약서 문항과 대조해
          고객과 함께 확정하세요. 비급여 진료·건강검진 소견·심평원에 없는 기록은 잡히지 않고, 보험사·상품마다 문항이 다를 수 있습니다.
          {report.undatedCount > 0 ? ` 날짜를 읽지 못한 기록 ${report.undatedCount}건은 기간 판정에서 빠졌으니 직접 확인이 필요합니다.` : ''}
        </div>
      ) : null}
    </div>
  )
}

/* ─────────────── ② 숨은 보험금 찾기 ─────────────── */

function HiddenClaimTab(): JSX.Element {
  const { navigate } = useNavigation()
  const steps: { title: string; desc: string; cta: string; view: 'health-record' | 'claim-finder' | 'claim-assistant' }[] = [
    { title: '1. 진료내역 준비', desc: '심평원 진료내역을 간편인증으로 조회합니다. (수술·입원·통원 기록)', cta: '고객 건강기록', view: 'health-record' },
    { title: '2. 진료내역 × 보장분석 대조', desc: '진료기록과 가입 담보·약관을 대조해 청구 검토 후보와 부족 서류를 찾습니다.', cta: '보험금 발굴 열기', view: 'claim-finder' },
    { title: '3. 서류 올려서 예상 보험금', desc: '증권·약관·병원서류를 올리면 회사별·담보별 예상 보험금과 숨은 청구를 정리합니다.', cta: '청구비서 열기', view: 'claim-assistant' }
  ]
  return (
    <div className="space-y-3">
      <Panel>
        <div className="text-[15px] font-extrabold text-[#0e1e3a]">고객도 모르고 나도 놓치던 보험금</div>
        <p className="mt-1 text-[13px] leading-6 text-[#334155]">수술이 몇 종인지, 입원이 며칠인지 — 진료내역과 가입 보장을 대조해 청구 검토 대상을 찾아 줍니다.</p>
      </Panel>
      {steps.map((s) => (
        <Panel key={s.title}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-bold text-[#0e1e3a]">{s.title}</div>
              <div className="mt-0.5 text-[12px] text-[#475569]">{s.desc}</div>
            </div>
            <button
              type="button"
              onClick={() => navigate({ name: s.view })}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#0e1e3a] px-3.5 py-2 text-[13px] font-bold text-white hover:brightness-125"
            >
              {s.cta} <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </Panel>
      ))}
      <div className="rounded-2xl border border-[#fcd34d] bg-[#fffbeb] p-3 text-[12px] leading-5 text-[#92400e]">
        결과는 <b>청구 검토 후보</b>이며 지급 확정이 아닙니다. 실제 지급 여부와 금액은 보험사 심사로 결정됩니다.
      </div>
    </div>
  )
}

/* ─────────────── ③ 보험금 청구서 ─────────────── */

function Field({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-bold text-[#475569]">{label}</span>
      {children}
    </label>
  )
}

function ClaimFormTab(): JSX.Element {
  const { session } = useSession()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [faxList, setFaxList] = useState<InsurerFax[]>([])
  const [customers, setCustomers] = useState<CustomerRecord[]>([])

  const [insurer, setInsurer] = useState('')
  const [policyNo, setPolicyNo] = useState('')
  const [insuredName, setInsuredName] = useState('')
  const [insuredBirth, setInsuredBirth] = useState('')
  const [insuredPhone, setInsuredPhone] = useState('')
  const [accidentDate, setAccidentDate] = useState('')
  const [hospital, setHospital] = useState('')
  const [diagnosis, setDiagnosis] = useState('')
  const [claimTypes, setClaimTypes] = useState<ClaimType[]>([])
  const [detail, setDetail] = useState('')
  const [bank, setBank] = useState('')
  const [account, setAccount] = useState('')
  const [accountHolder, setAccountHolder] = useState('')
  const [claimDate, setClaimDate] = useState(todayIso())

  // 보험사별 공식 양식(등록된 PDF)
  const canManageForms = isAdminRole(session.role) || isBackOffice(session.role)
  const [forms, setForms] = useState<InsurerClaimForm[]>([])
  const [formBusy, setFormBusy] = useState(false)
  const [formNote, setFormNote] = useState<string | undefined>()
  const [editing, setEditing] = useState<{ form: InsurerClaimForm; data: ArrayBuffer } | null>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [custQuery, setCustQuery] = useState('')
  const [custOpen, setCustOpen] = useState(false)
  const loadForms = (): void => void listClaimForms().then(setForms)

  useEffect(() => {
    void listInsurerFax().then((r) => setFaxList(r.items))
    void listCustomers({ mineOnly: true }).then((r) => setCustomers(r.customers))
    loadForms()
  }, [])

  const norm = (n: string): string => n.replace(/\s/g, '')
  const findFax = (name: string): InsurerFax | undefined => {
    const key = norm(name)
    if (!key) return undefined
    return faxList.find((f) => norm(f.insurer) === key) ?? faxList.find((f) => norm(f.insurer).includes(key) || key.includes(norm(f.insurer)))
  }
  const findForm = (name: string): InsurerClaimForm | undefined => {
    const key = norm(name)
    if (!key) return undefined
    return forms.find((f) => norm(f.insurer) === key) ?? forms.find((f) => norm(f.insurer).includes(key) || key.includes(norm(f.insurer)))
  }
  // 보험사 이름이 팩스 목록과 맞으면 접수 팩스번호를 같이 띄운다.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fax = useMemo(() => findFax(insurer), [insurer, faxList])

  // 이번에 뽑을 보험사: 여러 개 체크했으면 그 목록, 아니면 입력한 한 곳
  const targets = useMemo(() => (picked.length > 0 ? picked : insurer.trim() ? [insurer.trim()] : []), [picked, insurer])
  const multi = picked.length >= 2

  // 체크로 고를 보험사 목록: 공식 양식 등록된 곳 → 팩스 등록된 곳 → 자주 쓰는 보험사 (중복 제거)
  const insurerChoices = useMemo(() => {
    const seen = new Set<string>()
    return [...forms.map((f) => f.insurer), ...faxList.map((f) => f.insurer), ...COMMON_INSURERS].filter((n) => {
      const k = n.replace(/\s/g, '')
      if (!k || seen.has(k)) return false
      seen.add(k)
      return true
    })
  }, [forms, faxList])

  // 입력한 보험사와 이름이 맞는 공식 양식
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const officialForm = useMemo(() => findForm(insurer), [insurer, forms])

  // 공식 양식에 눌러서 넣을 값 (키는 양식 자동 배치 템플릿과 공유)
  const presets = useMemo(
    () => [
      { key: 'insuredName', label: '성명', value: insuredName },
      { key: 'insuredBirth', label: '생년월일', value: insuredBirth.replace(/-/g, '.') },
      { key: 'insuredPhone', label: '연락처', value: insuredPhone },
      { key: 'policyNo', label: '증권번호', value: policyNo },
      { key: 'accidentDate', label: '사고일', value: accidentDate.replace(/-/g, '.') },
      { key: 'hospital', label: '병원명', value: hospital },
      { key: 'diagnosis', label: '진단명', value: diagnosis },
      { key: 'detail', label: '사고경위', value: detail },
      { key: 'bank', label: '은행', value: bank },
      { key: 'account', label: '계좌번호', value: account },
      { key: 'accountHolder', label: '예금주', value: accountHolder || insuredName },
      { key: 'claimDate', label: '청구일', value: claimDate.replace(/-/g, '.') }
    ],
    [insuredName, insuredBirth, insuredPhone, policyNo, accidentDate, hospital, diagnosis, detail, bank, account, accountHolder, claimDate]
  )

  const openOfficial = async (): Promise<void> => {
    if (!officialForm || formBusy) return
    setFormBusy(true)
    setFormNote(undefined)
    const res = await downloadClaimForm(officialForm)
    setFormBusy(false)
    if (!res.ok || !res.data) {
      setFormNote(res.error ?? '양식 파일을 불러오지 못했습니다.')
      return
    }
    setEditing({ form: officialForm, data: res.data })
  }

  // 공식 양식 PDF 등록 — 여러 개를 한 번에(드래그 포함). 파일 이름에서 보험사를 찾고,
  // 못 찾으면 한 개일 때만 입력한 보험사로 등록한다.
  const onUploadForms = async (list: FileList | File[] | null | undefined): Promise<void> => {
    const files = Array.from(list ?? [])
    if (files.length === 0 || formBusy) return
    setFormBusy(true)
    const known = faxList.map((f) => f.insurer)
    const done: string[] = []
    const failed: string[] = []
    for (const file of files) {
      const target = inferInsurerFromFileName(file.name, known) ?? (files.length === 1 ? insurer.trim() : '')
      if (!target) {
        failed.push(`${file.name} (파일 이름에 보험사 이름이 없습니다)`)
        continue
      }
      const res = await uploadClaimForm(target, file)
      if (res.ok) done.push(target)
      else failed.push(`${file.name} (${res.error ?? '등록 실패'})`)
    }
    setFormBusy(false)
    if (uploadRef.current) uploadRef.current.value = ''
    setFormNote([done.length ? `등록 완료: ${done.join(', ')}` : '', failed.length ? `등록 안 됨: ${failed.join(' / ')}` : ''].filter(Boolean).join(' · '))
    if (done.length) {
      loadForms()
      if (!insurer.trim()) setInsurer(done[0])
    }
  }

  const pickCustomer = (id: string): void => {
    const c = customers.find((x) => x.id === id)
    if (!c) return
    setInsuredName(c.name)
    setInsuredPhone(c.phone ?? '')
    setInsuredBirth(c.birthDate ?? '')
    setAccountHolder(c.name)
    setCustQuery(c.name)
    setCustOpen(false)
  }
  // 이름·연락처로 내 고객 검색 (등록 안 된 고객은 그대로 직접 입력)
  const custMatches = useMemo(() => {
    const q = custQuery.replace(/\s/g, '').toLowerCase()
    if (!q) return []
    const digits = q.replace(/\D/g, '')
    return customers
      .filter((c) => (c.name ?? '').replace(/\s/g, '').toLowerCase().includes(q) || (digits.length >= 3 && (c.phone ?? '').replace(/\D/g, '').includes(digits)))
      .slice(0, 8)
  }, [custQuery, customers])
  const toggleType = (t: ClaimType): void => setClaimTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))

  // 공통 양식으로 뽑을 보험사: 여러 개 체크 시 공식 양식이 없는 곳만(전부 공식 양식이면 미리보기는 현재 보험사)
  const commonTargets = useMemo(() => {
    if (!multi) return [insurer]
    const rest = targets.filter((n) => !findForm(n))
    return rest.length > 0 ? rest : [insurer]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multi, targets, insurer, forms])
  const officialTargets = useMemo(
    () => (multi ? targets.filter((n) => findForm(n)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [multi, targets, forms]
  )

  const html = useMemo(
    () =>
      buildClaimFormsHtml(
        commonTargets.map((name) => ({
          insurer: name,
          fax: findFax(name)?.fax,
          policyNo,
          insuredName,
          insuredBirth,
          insuredPhone,
          accidentDate,
          hospital,
          diagnosis,
          claimTypes,
          detail,
          bank,
          account,
          accountHolder,
          claimDate,
          fcName: session.name
        }))
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commonTargets, faxList, policyNo, insuredName, insuredBirth, insuredPhone, accidentDate, hospital, diagnosis, claimTypes, detail, bank, account, accountHolder, claimDate, session.name]
  )

  // 체크한 보험사 중 공식 양식이 있는 곳을 모두 채워 한 PDF로 합쳐 내려받는다.
  const downloadOfficialBatch = async (): Promise<void> => {
    if (officialTargets.length === 0 || formBusy) return
    setFormBusy(true)
    setFormNote(undefined)
    try {
      const { fillPdf, mergePdfs } = await import('@renderer/services/files/pdfFill')
      const values = expandClaimValues(Object.fromEntries(presets.map((p) => [p.key, p.value])))
      const parts: Uint8Array[] = []
      const failed: string[] = []
      for (const name of officialTargets) {
        const form = findForm(name)
        if (!form) continue
        const res = await downloadClaimForm(form)
        if (!res.ok || !res.data) {
          failed.push(name)
          continue
        }
        parts.push(await fillPdf(res.data, templateToItems(mergeClaimTemplate(form.template, defaultClaimTemplate(form.insurer)), values)))
      }
      if (parts.length > 0) {
        const merged = await mergePdfs(parts)
        const url = URL.createObjectURL(new Blob([merged.slice().buffer], { type: 'application/pdf' }))
        const a = document.createElement('a')
        a.href = url
        a.download = `청구서_${insuredName.trim() || '고객'}_${parts.length}개사.pdf`
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
      }
      setFormNote([parts.length ? `공식 양식 ${parts.length}곳을 한 PDF로 내려받았습니다.` : '', failed.length ? `불러오지 못함: ${failed.join(', ')}` : ''].filter(Boolean).join(' · '))
    } catch {
      setFormNote('한꺼번에 뽑는 중 오류가 발생했습니다. 보험사별 [양식으로 작성]을 이용해주세요.')
    }
    setFormBusy(false)
  }

  const print = (): void => {
    const w = frameRef.current?.contentWindow
    if (!w) return
    w.focus()
    w.print()
  }

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
      <Panel>
        <div className="space-y-2.5">
          <div className="relative">
            <span className="mb-1 block text-[12px] font-bold text-[#475569]">고객 이름 검색 (내 고객이면 이름·연락처 자동 입력)</span>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748b]" />
              <input
                value={custQuery}
                onChange={(e) => {
                  setCustQuery(e.target.value)
                  setCustOpen(true)
                }}
                onFocus={() => setCustOpen(true)}
                placeholder="고객 이름 또는 연락처"
                className={`${inputCls} pl-9`}
              />
            </div>
            {custOpen && custQuery.trim() ? (
              <div className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-xl border border-[#e2e8f0] bg-white text-[#0e1e3a] shadow-lg">
                {custMatches.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => pickCustomer(c.id)}
                    className="flex w-full items-center justify-between gap-2 border-b border-[#f1f5f9] px-3 py-2.5 text-left text-sm hover:bg-[#eef2ff]"
                  >
                    <span className="font-bold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
                    <span className="text-[12px] text-[#64748b]">{[c.birthDate, c.phone].filter(Boolean).join(' · ') || '연락처 없음'}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setInsuredName(custQuery.trim())
                    setAccountHolder(custQuery.trim())
                    setCustOpen(false)
                  }}
                  className="flex w-full items-center gap-1.5 bg-[#f8fafc] px-3 py-2.5 text-left text-[13px] font-bold text-[#4338ca] hover:bg-[#eef2ff]"
                >
                  <PencilLine className="h-3.5 w-3.5" />
                  {custMatches.length === 0 ? `등록된 고객이 없습니다 — "${custQuery.trim()}" 직접 입력` : `"${custQuery.trim()}" 직접 입력`}
                </button>
              </div>
            ) : null}
          </div>
          <div>
            <span className="mb-1 block text-[12px] font-bold text-[#475569]">보험사 체크 (여러 곳 선택 가능 · 📄 = 공식 양식 등록됨)</span>
            <div className="flex flex-wrap gap-1.5">
              {insurerChoices.map((name) => {
                const on = picked.some((x) => norm(x) === norm(name)) || (picked.length === 0 && norm(insurer) === norm(name))
                const hasForm = forms.some((f) => f.insurer.replace(/\s/g, '') === name.replace(/\s/g, ''))
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      // 여러 곳 체크 가능 — 마지막에 누른 곳이 아래 '현재 보험사'가 된다.
                      const next = on ? picked.filter((x) => norm(x) !== norm(name)) : [...picked, name]
                      setPicked(next)
                      setInsurer(on ? (next[next.length - 1] ?? '') : name)
                    }}
                    className={[
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-[12px] font-bold',
                      on ? 'border-[#4f46e5] bg-[#4f46e5] text-white' : 'border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f1f5f9]'
                    ].join(' ')}
                  >
                    {on ? <Check className="h-3.5 w-3.5" /> : null}
                    {name}
                    {hasForm ? ' 📄' : ''}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="보험사 * (목록에 없으면 직접 입력)">
              <input list="fc-tools-insurers" value={insurer}
                onChange={(e) => {
                  setInsurer(e.target.value)
                  if (picked.length < 2) setPicked([]) // 직접 입력하면 한 곳 체크는 풀린다(여러 곳 체크는 유지)
                }}
                placeholder="예) 삼성화재" className={inputCls} />
              <datalist id="fc-tools-insurers">
                {faxList.map((f) => (
                  <option key={f.id} value={f.insurer} />
                ))}
              </datalist>
            </Field>
            <Field label="증권번호">
              <input value={policyNo} onChange={(e) => setPolicyNo(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <div className={['rounded-xl border px-3 py-2 text-[13px] font-semibold', fax ? 'border-[#6ee7b7] bg-[#d1fae5] text-[#065f46]' : 'border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]'].join(' ')}>
            {fax ? `📠 ${fax.insurer} 접수 팩스 ${fax.fax}${fax.label ? ` (${fax.label})` : ''}` : '보험사를 고르면 등록된 접수 팩스번호가 여기 뜹니다.'}
          </div>
          {/* 보험사 공식 양식 — 등록돼 있으면 그 양식으로 작성, 없으면 공통 양식 */}
          <div className={['rounded-xl border px-3 py-2.5', officialForm ? 'border-[#a5b4fc] bg-[#eef2ff]' : 'border-[#e2e8f0] bg-[#f8fafc]'].join(' ')}>
            {officialForm ? (
              <>
                <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#3730a3]">
                  <FileCheck2 className="h-4 w-4" /> {officialForm.insurer} 공식 양식 등록됨
                </div>
                <p className="mt-0.5 text-[11px] text-[#4338ca]">
                  {officialForm.template.length > 0
                    ? `저장된 위치에 ${officialForm.template.length}개 항목이 자동으로 채워집니다.`
                    : defaultClaimTemplate(officialForm.insurer).length > 0
                      ? '기본 위치에 자동으로 채워집니다. 칸이 어긋난 항목은 지우고 다시 찍어 저장하면 그 위치가 기억됩니다.'
                      : '처음 한 번만 항목을 눌러 칸에 배치하면, 다음부터 자동으로 채워집니다.'}
                </p>
                <button
                  type="button"
                  onClick={() => void openOfficial()}
                  disabled={formBusy || !insuredName.trim()}
                  className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#4f46e5] px-4 py-2.5 text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
                >
                  {formBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSignature className="h-4 w-4" />} {officialForm.insurer} 양식으로 작성
                </button>
              </>
            ) : (
              <p className="text-[12px] text-[#64748b]">
                {insurer.trim() ? `${insurer.trim()} 공식 양식이 아직 등록되지 않았습니다 — 아래 공통 양식으로 출력됩니다.` : '보험사를 입력하면 등록된 공식 양식을 찾아 줍니다.'}
              </p>
            )}
            {canManageForms ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragOver(true)
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragOver(false)
                  void onUploadForms(e.dataTransfer.files)
                }}
                className={['mt-2 rounded-xl border-2 border-dashed px-3 py-3 text-center', dragOver ? 'border-[#4f46e5] bg-[#e0e7ff]' : 'border-[#cbd5e1] bg-white'].join(' ')}
              >
                <input ref={uploadRef} type="file" accept="application/pdf" multiple className="hidden" onChange={(e) => void onUploadForms(e.target.files)} />
                <p className="text-[12px] font-semibold text-[#334155]">공식 양식 PDF를 여기로 끌어다 놓으세요 (여러 개 가능)</p>
                <p className="mt-0.5 text-[11px] text-[#64748b]">파일 이름에 보험사 이름이 있으면 자동으로 그 보험사 양식으로 등록됩니다. 예) 삼성화재_청구서.pdf</p>
                <button
                  type="button"
                  onClick={() => uploadRef.current?.click()}
                  disabled={formBusy}
                  className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
                >
                  {formBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} {formBusy ? '등록 중…' : '파일 선택'}
                </button>
              </div>
            ) : null}
            {formNote ? <p className="mt-1.5 text-[12px] font-semibold text-[#334155]">{formNote}</p> : null}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="피보험자 성명 *">
              <input value={insuredName} onChange={(e) => setInsuredName(e.target.value)} className={inputCls} />
            </Field>
            <Field label="생년월일">
              <input type="date" value={insuredBirth} onChange={(e) => setInsuredBirth(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <Field label="연락처">
            <input inputMode="tel" value={insuredPhone} onChange={(e) => setInsuredPhone(e.target.value)} className={inputCls} />
          </Field>
          <Field label="청구 유형 (여러 개 선택)">
            <div className="flex flex-wrap gap-1.5">
              {CLAIM_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => toggleType(t)}
                  aria-pressed={claimTypes.includes(t)}
                  className={[
                    'rounded-full border px-2.5 py-1 text-[12px] font-bold transition',
                    claimTypes.includes(t) ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : 'border-[#cbd5e1] bg-white text-[#475569]'
                  ].join(' ')}
                >
                  {t}
                </button>
              ))}
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="사고(발병)일">
              <input type="date" value={accidentDate} onChange={(e) => setAccidentDate(e.target.value)} className={inputCls} />
            </Field>
            <Field label="병원명">
              <input value={hospital} onChange={(e) => setHospital(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <Field label="진단명">
            <input value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} className={inputCls} />
          </Field>
          <Field label="사고 경위 · 치료 내용">
            <textarea value={detail} onChange={(e) => setDetail(e.target.value)} rows={3} className={[inputCls, 'resize-y leading-6'].join(' ')} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="은행">
              <input value={bank} onChange={(e) => setBank(e.target.value)} className={inputCls} />
            </Field>
            <Field label="계좌번호">
              <input inputMode="numeric" value={account} onChange={(e) => setAccount(e.target.value)} className={inputCls} />
            </Field>
            <Field label="예금주">
              <input value={accountHolder} onChange={(e) => setAccountHolder(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <Field label="청구일">
            <input type="date" value={claimDate} onChange={(e) => setClaimDate(e.target.value)} className={inputCls} />
          </Field>
          {multi ? (
            <div className="rounded-xl border border-[#a5b4fc] bg-[#eef2ff] px-3 py-2.5 text-[#3730a3]">
              <div className="text-[13px] font-extrabold">체크한 {targets.length}개 보험사 한꺼번에 뽑기</div>
              <p className="mt-0.5 text-[11px] leading-5 text-[#4338ca]">
                공식 양식 {officialTargets.length}곳{officialTargets.length ? ` (${officialTargets.join(', ')})` : ''} · 공통 양식 {targets.length - officialTargets.length}곳
                {targets.length - officialTargets.length ? ` (${targets.filter((n) => !officialTargets.includes(n)).join(', ')})` : ''}
              </p>
              {officialTargets.length > 0 ? (
                <button
                  type="button"
                  onClick={() => void downloadOfficialBatch()}
                  disabled={formBusy || !insuredName.trim()}
                  className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#4f46e5] px-4 py-2.5 text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
                >
                  {formBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSignature className="h-4 w-4" />} 공식 양식 {officialTargets.length}곳 한 PDF로 받기
                </button>
              ) : null}
              <p className="mt-1.5 text-[11px] leading-5 text-[#4338ca]">체크·서명 칸은 비워서 나옵니다. 고객이 직접 표시·서명해야 합니다.</p>
            </div>
          ) : null}
          <button
            type="button"
            onClick={print}
            disabled={(multi ? targets.length - officialTargets.length === 0 : !insurer.trim()) || !insuredName.trim()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0e1e3a] px-4 py-3 text-sm font-extrabold text-white hover:brightness-125 disabled:opacity-50"
          >
            <Printer className="h-4 w-4" /> {multi ? `공통 양식 ${targets.length - officialTargets.length}곳 한 번에 인쇄 · PDF 저장` : '공통 양식 인쇄 · PDF 저장'}
          </button>
          <p className="text-[11px] leading-5 text-[#64748b]">
            공식 양식이 등록된 보험사는 위 [양식으로 작성]을 쓰세요. 공통 양식은 미등록 보험사용이며, 보험사가 자사 양식을 요구할 수 있습니다. 서명은 자필로 받으세요.
          </p>
        </div>
      </Panel>
      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-2 shadow-sm">
        <iframe ref={frameRef} title="보험금 청구서 미리보기" srcDoc={html} className="h-[900px] w-full rounded-xl bg-[#e9edf3]" />
      </div>
      {editing ? (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 text-sm text-white">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 양식을 여는 중…
            </div>
          }
        >
          <PdfFillEditor
            fileName={`${editing.form.insurer}_청구서_${insuredName.trim() || '고객'}.pdf`}
            data={editing.data}
            presets={presets}
            initialItems={templateToItems(
              // 저장된 위치 우선, 없는 항목은 보험사 기본 위치(예: 삼성화재)로 채운다.
              mergeClaimTemplate(editing.form.template, defaultClaimTemplate(editing.form.insurer)),
              expandClaimValues(Object.fromEntries(presets.map((p) => [p.key, p.value])))
            )}
            onItemsSaved={(items) => {
              void saveClaimFormTemplate(editing.form.id, items).then(loadForms)
            }}
            onClose={() => setEditing(null)}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
