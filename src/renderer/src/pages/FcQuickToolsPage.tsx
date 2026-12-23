import DraftNotice from '@renderer/components/system/DraftNotice'
import { useDraft } from '@renderer/services/draft/draftStore'
import { inferInsurerFromFileName, birthToYYMMDD } from '@renderer/services/insurance-claim/claimFormDefaults'
import { normalizeInsurerName } from '@shared/insurance/insurerName'
import ClaimInsurerPicker from '@renderer/components/insurance-claim/ClaimInsurerPicker'
import ClaimBasicInfoCard, { type ClaimBasicInfoValues } from '@renderer/components/insurance-claim/ClaimBasicInfoCard'
import ClaimStepBar, { ClaimStepHeading, type ClaimStep } from '@renderer/components/insurance-claim/ClaimStepBar'
import { Field, NfcInput, claimInputCls } from '@renderer/components/insurance-claim/ClaimTextFields'
import SignaturePad from '@renderer/components/insurance-claim/SignaturePad'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ChevronDown, ClipboardCheck, Coins, FileSignature, Loader2, ChevronRight, AlertTriangle, CheckCircle2, HelpCircle, Upload } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listHealthRecords, healthProductLabel, type HealthRecordRequest } from '@renderer/services/commercial/healthRecordService'
import { buildCareRecords } from '@renderer/services/health-record/careWorkspace'
import { buildDisclosureReport, DISCLOSURE_STATUS_LABEL, type DisclosureStatus } from '@renderer/services/health-record/disclosureCheck'
import { listInsurerFax, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { isAdminRole, isBackOffice } from '@renderer/navigation/roleAccess'
import {
  listClaimForms,
  uploadClaimForm,
  downloadClaimForm,
  saveClaimFormTemplate,
  type InsurerClaimForm
} from '@renderer/services/insurance-claim/claimFormLibrary'
import {
  buildClaimFormItemsForForm,
  buildFilledClaimFormPdf,
  findClaimForm
} from '@renderer/services/insurance-claim/claimFormFill'

/** 작성 중인 청구서 임시 저장 내용 */
interface ClaimDraft {
  insurer: string
  picked: string[]
  policyNo: string
  insuredName: string
  insuredBirth: string
  insuredPhone: string
  accidentDate: string
  hospital: string
  diagnosis: string
  detail: string
  bank: string
  account: string
  accountHolder: string
  custQuery: string
}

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
  'w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]'

function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dotDate = (ymd: string): string => (/^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : ymd || '날짜 미확인')

export default function FcQuickToolsPage(): JSX.Element {
  const [tab, setTab] = useState<Tab>('disclosure')
  // 새로고침해도 보던 탭으로 돌아오게 한다.
  const { session: tabSession } = useSession()
  useDraft<Tab>('fc-tools-tab', tabSession.id, tab, (t) => setTab(t))
  return (
    <div className="space-y-4 text-[#0e1e3a]">
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#e8f3ff]">
            <ClipboardCheck className="h-5 w-5 text-[#2272eb]" />
          </span>
          <h1 className="text-[19px] font-extrabold text-[#0e1e3a]">설계사 1분 도구</h1>
          <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">고지의무 · 숨은 보험금 · 청구서</span>
        </div>
        <p className="mt-2 text-[13px] leading-relaxed text-[#64748b]">고객을 고르면 1분 안에 정리됩니다. 결과는 참고용이며 최종 판단은 약관·보험사 기준을 따릅니다.</p>
      </div>
      <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[#f1f5f9] p-1">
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
              'flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-[13.5px] font-bold transition sm:text-[14.5px]',
              tab === t ? 'bg-white text-[#2272eb] shadow-[0_1px_3px_rgba(15,23,42,0.08)]' : 'text-[#64748b] hover:text-[#0e1e3a]'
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
  return <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-5 text-[#0e1e3a]">{children}</div>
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
        <div className="flex items-center gap-2 py-6 text-[15px] text-[#64748b]">
          <Loader2 className="h-4 w-4 animate-spin" /> 조회해 둔 진료내역을 불러오는 중…
        </div>
      </Panel>
    )
  }

  if (records.length === 0) {
    return (
      <Panel>
        <div className="py-6 text-center">
          <p className="text-[15px] font-semibold text-[#0e1e3a]">아직 조회해 둔 진료내역이 없습니다.</p>
          <p className="mt-1 text-[13.5px] text-[#64748b]">먼저 ‘고객 건강기록’에서 심평원 진료내역을 조회하면, 여기서 문항별로 자동 정리됩니다.</p>
          <button
            type="button"
            onClick={() => navigate({ name: 'health-record' })}
            className="mt-3 inline-flex items-center gap-1 rounded-xl bg-[#2272eb] px-4 py-2.5 text-[15px] font-bold text-white hover:brightness-110"
          >
            진료내역 조회하러 가기 
          </button>
        </div>
      </Panel>
    )
  }

  return (
    <div className="space-y-3">
      <Panel>
        <label className="mb-1 block text-[13.5px] font-bold text-[#475569]">진료내역 선택 (내가 조회한 고객)</label>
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
                <div className="text-[12.5px] font-bold">{DISCLOSURE_STATUS_LABEL[s]}</div>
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
                  <div className="mt-0.5 text-[13.5px] text-[#475569]">{q.detail}</div>
                </div>
                <span className={['inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[13.5px] font-extrabold', STATUS_STYLE[q.status]].join(' ')}>
                  {q.status === 'need' ? <AlertTriangle className="h-3.5 w-3.5" /> : q.status === 'check' ? <HelpCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                  {DISCLOSURE_STATUS_LABEL[q.status]}
                </span>
              </div>
              {q.hits.length > 0 ? (
                <div className="mt-2.5 space-y-1.5">
                  {q.hits.map((h) => (
                    <div key={h.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-2 text-[14.5px]">
                      <span className={['shrink-0 rounded-full border px-1.5 py-0.5 text-[12px] font-bold', STATUS_STYLE[h.status]].join(' ')}>
                        {DISCLOSURE_STATUS_LABEL[h.status]}
                      </span>
                      <span className="shrink-0 font-bold tabular-nums text-[#0e1e3a]">{dotDate(h.date)}</span>
                      <span className="min-w-0 flex-1 break-words font-semibold text-[#0e1e3a]">{h.disease}</span>
                      <span className="basis-full text-[13.5px] text-[#475569] sm:basis-auto">
                        {h.hospital} · <b className="text-[#334155]">{h.reason}</b>
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-[13.5px] text-[#64748b]">이 문항에 해당하는 진료내역이 없습니다.</p>
              )}
            </Panel>
          ))
        : null}

      {report ? (
        <div className="rounded-2xl border border-[#fcd34d] bg-[#fffbeb] p-3 text-[13.5px] leading-5 text-[#92400e]">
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
        <p className="mt-1 text-[14.5px] leading-6 text-[#334155]">수술이 몇 종인지, 입원이 며칠인지 — 진료내역과 가입 보장을 대조해 청구 검토 대상을 찾아 줍니다.</p>
      </Panel>
      {steps.map((s) => (
        <Panel key={s.title}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-bold text-[#0e1e3a]">{s.title}</div>
              <div className="mt-0.5 text-[13.5px] text-[#475569]">{s.desc}</div>
            </div>
            <button
              type="button"
              onClick={() => navigate({ name: s.view })}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#2272eb] px-3.5 py-2 text-[14.5px] font-bold text-white hover:brightness-110"
            >
              {s.cta} <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </Panel>
      ))}
      <div className="rounded-2xl border border-[#fcd34d] bg-[#fffbeb] p-3 text-[13.5px] leading-5 text-[#92400e]">
        결과는 <b>청구 검토 후보</b>이며 지급 확정이 아닙니다. 실제 지급 여부와 금액은 보험사 심사로 결정됩니다.
      </div>
    </div>
  )
}

/* ─────────────── ③ 보험금 청구서 ─────────────── */

// Field · hasSplitJamo · NfcInput · NfcTextarea(PR #490 한글 IME 핫픽스 포함)는
// ClaimTextFields.tsx 로 꺼내 Step 1 카드(ClaimBasicInfoCard)와 함께 재사용한다.

function ClaimFormTab(): JSX.Element {
  const { session } = useSession()
  const { navigate } = useNavigation()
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
  const [detail, setDetail] = useState('')
  const [bank, setBank] = useState('')
  const [account, setAccount] = useState('')
  const [accountHolder, setAccountHolder] = useState('')
  const [claimDate, setClaimDate] = useState(todayIso())
  // 주민번호 뒷자리·서명 이미지는 **메모리 state에만** 둔다 — localStorage 초안(fc-tools-claim)·DB에 저장 금지.
  const [rrnBack, setRrnBack] = useState('')
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null)
  // 하단 동의서 '동의함 □' 일괄 V체크 (기본 켜짐 — 사용자가 확인 후 끌 수 있다)
  const [consentChecks, setConsentChecks] = useState(true)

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
  /** 4단계 진행 — PR-B는 Step 1·2 카드와 기존 동의·서명·작성 영역(Step 4)을 연결한다. */
  const [step, setStep] = useState<ClaimStep>(1)
  const loadForms = (): void => void listClaimForms().then(setForms)

  useEffect(() => {
    void listInsurerFax().then((r) => setFaxList(r.items))
    void listCustomers({ mineOnly: true }).then((r) => setCustomers(r.customers))
    loadForms()
  }, [])

  // 새로고침·앱 재실행에도 남도록 작성 중인 청구서 내용을 이 기기에 임시 저장한다.
  const claimDraft: ClaimDraft = { insurer, picked, policyNo, insuredName, insuredBirth, insuredPhone, accidentDate, hospital, diagnosis, detail, bank, account, accountHolder, custQuery }
  const claimDraftEmpty = !insurer && picked.length === 0 && !policyNo && !insuredName && !insuredBirth && !insuredPhone && !accidentDate && !hospital && !diagnosis && !detail && !bank && !account && !accountHolder
  useDraft<ClaimDraft>('fc-tools-claim', session.id, claimDraftEmpty ? null : claimDraft, (d) => {
    setInsurer(d.insurer ?? '')
    setPicked(Array.isArray(d.picked) ? d.picked : [])
    setPolicyNo(d.policyNo ?? '')
    setInsuredName(d.insuredName ?? '')
    setInsuredBirth(d.insuredBirth ?? '')
    setInsuredPhone(d.insuredPhone ?? '')
    setAccidentDate(d.accidentDate ?? '')
    setHospital(d.hospital ?? '')
    setDiagnosis(d.diagnosis ?? '')
    setDetail(d.detail ?? '')
    setBank(d.bank ?? '')
    setAccount(d.account ?? '')
    setAccountHolder(d.accountHolder ?? '')
    setCustQuery(d.custQuery ?? '')
    setFromDraft(true)
  })
  const [fromDraft, setFromDraft] = useState(false)
  const resetClaim = (): void => {
    for (const set of [setInsurer, setPolicyNo, setInsuredName, setInsuredBirth, setInsuredPhone, setAccidentDate, setHospital, setDiagnosis, setDetail, setBank, setAccount, setAccountHolder, setCustQuery]) set('')
    setPicked([])
    setRrnBack('')
    setSignatureDataUrl(null)
    setFromDraft(false)
  }

  const norm = (n: string): string => n.replace(/\s/g, '')
  const findFax = (name: string): InsurerFax | undefined => {
    const key = norm(name)
    if (!key) return undefined
    return faxList.find((f) => norm(f.insurer) === key) ?? faxList.find((f) => norm(f.insurer).includes(key) || key.includes(norm(f.insurer)))
  }
  const findForm = (name: string): InsurerClaimForm | undefined => findClaimForm(forms, name)
  // 보험사 이름이 팩스 목록과 맞으면 접수 팩스번호를 같이 띄운다.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fax = useMemo(() => findFax(insurer), [insurer, faxList])

  // 이번에 뽑을 보험사: 여러 개 체크했으면 그 목록, 아니면 입력한 한 곳
  const targets = useMemo(() => (picked.length > 0 ? picked : insurer.trim() ? [insurer.trim()] : []), [picked, insurer])

  // 보험사 카드 토글 — 여러 곳 선택 가능, 마지막에 누른 곳이 아래 '현재 보험사'가 된다.
  const toggleInsurer = (name: string): void => {
    const k = normalizeInsurerName(name)
    const on = picked.some((x) => normalizeInsurerName(x) === k) || (picked.length === 0 && normalizeInsurerName(insurer) === k)
    const next = on ? picked.filter((x) => normalizeInsurerName(x) !== k) : [...picked, name]
    setPicked(next)
    setInsurer(on ? (next[next.length - 1] ?? '') : name)
  }

  // 생년월일에서 주민번호 앞 6자리(YYMMDD)를 만든다. 뒷자리 7자리가 있으면 14자 전체를 채운다.
  const birth6 = useMemo(() => birthToYYMMDD(insuredBirth) ?? '', [insuredBirth])
  const rrnFull = birth6 && rrnBack.length === 7 ? `${birth6}-${rrnBack}` : birth6

  // 공식 양식에 눌러서 넣을 값 (키는 양식 자동 배치 템플릿과 공유)
  const presets = useMemo(
    () => [
      { key: 'insuredName', label: '성명', value: insuredName },
      { key: 'insuredBirth', label: '생년월일', value: insuredBirth.replace(/-/g, '.') },
      { key: 'insuredRrn', label: '주민번호', value: rrnFull },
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
    [insuredName, insuredBirth, rrnFull, insuredPhone, policyNo, accidentDate, hospital, diagnosis, detail, bank, account, accountHolder, claimDate]
  )
  // 공식 양식 자동 채움 공통 옵션 — 동의 V체크·서명(메모리 전용)
  const claimFillOpts = { consentChecks, signatureDataUrl }

  const openOfficial = async (form: InsurerClaimForm | undefined): Promise<void> => {
    if (!form || formBusy) return
    setFormBusy(true)
    setFormNote(undefined)
    const res = await downloadClaimForm(form)
    setFormBusy(false)
    if (!res.ok || !res.data) {
      setFormNote(res.error ?? '양식 파일을 불러오지 못했습니다.')
      return
    }
    setEditing({ form, data: res.data })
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
    setInsuredName(c.name.normalize('NFC'))
    setInsuredPhone((c.phone ?? '').normalize('NFC'))
    setInsuredBirth(c.birthDate ?? '')
    setAccountHolder(c.name.normalize('NFC'))
    setCustQuery(c.name.normalize('NFC'))
    // 고객 레코드에 주민번호가 있으면 뒷자리만 메모리로 가져온다(초안·DB에 새로 저장하지 않는다).
    const digits = String(c.rrn ?? '').replace(/\D/g, '')
    setRrnBack(digits.length === 13 ? digits.slice(6) : '')
  }
  // 체크한(또는 입력한) 보험사 중 공식 양식이 등록된 곳 / 아직 없는 곳
  const officialTargets = useMemo(
    () => targets.filter((n) => findForm(n)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targets, forms]
  )
  const missingTargets = targets.filter((n) => !officialTargets.includes(n))

  // 체크한 보험사 중 공식 양식이 있는 곳을 모두 채워 한 PDF로 합쳐 내려받는다.
  const downloadOfficialBatch = async (): Promise<void> => {
    if (officialTargets.length === 0 || formBusy) return
    setFormBusy(true)
    setFormNote(undefined)
    try {
      const { fillPdf, mergePdfs } = await import('@renderer/services/files/pdfFill')
      const values = Object.fromEntries(presets.map((p) => [p.key, p.value]))
      const parts: Uint8Array[] = []
      const failed: string[] = []
      for (const name of officialTargets) {
        const form = findForm(name)
        if (!form) continue
        const res = await buildFilledClaimFormPdf(form, values, { download: downloadClaimForm, fill: fillPdf }, claimFillOpts)
        if (!res.ok || !res.bytes) {
          failed.push(name)
          continue
        }
        parts.push(res.bytes)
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

  const basicValues: ClaimBasicInfoValues = {
    custQuery,
    insuredName,
    insuredBirth,
    rrnBack,
    insuredPhone,
    accidentDate,
    hospital,
    diagnosis,
    detail,
    bank,
    account,
    accountHolder,
    policyNo,
    claimDate
  }
  const basicSetters: Record<keyof ClaimBasicInfoValues, (v: string) => void> = {
    custQuery: setCustQuery,
    insuredName: setInsuredName,
    insuredBirth: setInsuredBirth,
    rrnBack: (v) => setRrnBack(v.replace(/\D/g, '').slice(0, 7)),
    insuredPhone: setInsuredPhone,
    accidentDate: setAccidentDate,
    hospital: setHospital,
    diagnosis: setDiagnosis,
    detail: setDetail,
    bank: setBank,
    account: setAccount,
    accountHolder: setAccountHolder,
    policyNo: setPolicyNo,
    claimDate: setClaimDate
  }
  const handleBasicChange = (patch: Partial<ClaimBasicInfoValues>): void => {
    for (const key of Object.keys(patch) as (keyof ClaimBasicInfoValues)[]) {
      const setter = basicSetters[key]
      if (setter) setter(patch[key] ?? '')
    }
  }
  const prevBtnCls =
    'inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-4 py-2.5 text-[14.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] sm:w-auto'
  const nextBtnCls =
    'inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-5 py-3 text-[15px] font-extrabold text-white hover:brightness-110 sm:w-auto'

  return (
    <div className="space-y-3 text-[#0e1e3a]">
      {fromDraft ? <DraftNotice onReset={resetClaim} onClose={() => setFromDraft(false)} /> : null}

      <ClaimStepBar step={step} onStepChange={setStep} customerName={insuredName} insurerCount={targets.length} />

      {step === 1 ? (
        <ClaimBasicInfoCard
          values={basicValues}
          onChange={handleBasicChange}
          customers={customers}
          onPickCustomer={pickCustomer}
          onNext={() => setStep(2)}
        />
      ) : null}

      {step === 2 ? (
        <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="보험사 선택">
          <ClaimStepHeading
            step={2}
            title="보험사 선택"
            desc="여러 곳 선택할 수 있습니다. 고른 보험사는 위 ‘선택된 보험사’ 칩에 고정되고, 칩을 누르면 바로 해제됩니다."
          />
          <ClaimInsurerPicker
            className="mt-3"
            forms={forms.map((f) => f.insurer)}
            faxes={faxList.map((f) => f.insurer)}
            faxDirectory={faxList.map((f) => ({ insurer: f.insurer, fax: f.fax, label: f.label }))}
            picked={picked}
            current={insurer}
            onToggle={toggleInsurer}
            directInput={
              <Field
                label="보험사 * (목록에 없으면 직접 입력)"
                hint="목록에 없는 보험사명을 직접 적으면 그 이름이 현재 보험사가 됩니다. 두 곳 이상 체크한 상태에서는 체크가 유지됩니다."
              >
                <NfcInput
                  list="fc-tools-insurers"
                  value={insurer}
                  onValue={(v) => {
                    setInsurer(v)
                    if (picked.length < 2) setPicked([]) // 직접 입력하면 한 곳 체크는 풀린다(여러 곳 체크는 유지)
                  }}
                  placeholder="예) 삼성화재"
                  className={claimInputCls}
                />
                <datalist id="fc-tools-insurers">
                  {faxList.map((f) => (
                    <option key={f.id} value={f.insurer} />
                  ))}
                </datalist>
              </Field>
            }
          />
          <div
            className={[
              'mt-3 rounded-xl border px-3 py-2 text-[14.5px] font-semibold',
              fax ? 'border-[#6ee7b7] bg-[#d1fae5] text-[#065f46]' : 'border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]'
            ].join(' ')}
          >
            {fax ? `📠 ${fax.insurer} 접수 팩스 ${fax.fax}${fax.label ? ` (${fax.label})` : ''}` : '보험사를 고르면 등록된 접수 팩스번호가 여기 뜹니다.'}
          </div>
          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <button type="button" onClick={() => setStep(1)} className={prevBtnCls}>
              <ArrowLeft className="h-4 w-4" /> 이전
            </button>
            <button type="button" onClick={() => setStep(4)} className={nextBtnCls}>
              다음: 동의·서명·PDF →
            </button>
          </div>
        </section>
      ) : null}

      {step === 3 ? (
        <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="서류 첨부 · AI 분석">
          <ClaimStepHeading step={3} title="서류 첨부 · AI 분석 (선택)" desc="건너뛰어도 청구서는 만들 수 있습니다." />
          <div className="mt-4 rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-4 py-6 text-center">
            <p className="text-[14.5px] font-bold text-[#0e1e3a]">서류 첨부와 AI 분석은 ‘청구비서’ 화면에서 진행합니다.</p>
            <p className="mt-1 text-[13px] leading-5 text-[#64748b]">
              진료비 영수증·진단서 등을 올려 분석한 뒤, 이 화면에서 보험사 선택 → 동의·서명·PDF 순서로 청구서를 마무리하세요.
            </p>
            <button
              type="button"
              onClick={() => navigate({ name: 'claim-assistant' })}
              className="mt-3 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-4 py-2.5 text-[14.5px] font-extrabold text-white hover:brightness-110"
            >
              청구비서 열기 <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <button type="button" onClick={() => setStep(2)} className={prevBtnCls}>
              <ArrowLeft className="h-4 w-4" /> 이전
            </button>
            <button type="button" onClick={() => setStep(4)} className={nextBtnCls}>
              건너뛰고 동의·서명·PDF →
            </button>
          </div>
        </section>
      ) : null}

      {step === 4 ? (
        <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="동의 · 서명 · 최종 PDF">
          <ClaimStepHeading
            step={4}
            title="동의 · 서명 · 최종 PDF"
            desc="동의서 일괄 체크와 서명을 넣고, 보험사별 공식 청구서를 작성·다운로드하세요."
          />

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <h3 className="text-[13.5px] font-extrabold text-[#1b64da]">동의 · 서명</h3>
              <label className="flex items-start gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-[13px] leading-5 text-[#334155]">
                <input
                  type="checkbox"
                  checked={consentChecks}
                  onChange={(e) => setConsentChecks(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#2272eb]"
                />
                <span>
                  <b className="text-[#0e1e3a]">동의서 일괄 V체크</b> — 하단 동의서의 ‘동의함 □’ 칸을 한 번에 체크합니다. 서명란은 아래에서 그린 서명이 있을 때만 채워지고, 없으면 비워 둡니다.
                </span>
              </label>
              <div>
                <span className="mb-1 block text-[13.5px] font-bold text-[#475569]">서명 — 마우스·손가락으로 이름 쓰기 (선택)</span>
                <SignaturePad value={signatureDataUrl} onChange={setSignatureDataUrl} />
              </div>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-[13.5px] font-extrabold text-[#1b64da]">보험사별 공식 청구서</h3>
              <p className="text-[13px] leading-5 text-[#64748b]">
                청구서는 각 보험사의 공식 양식으로만 작성합니다. 보험사 선택 단계에서 고른 보험사가 여기에 나옵니다.
              </p>
              {targets.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-3 py-8 text-center text-[14.5px] text-[#64748b]">
                  보험사를 고르면 여기에 양식 목록이 나옵니다.
                </div>
              ) : (
                <ul className="space-y-2">
                  {targets.map((name) => {
                    const form = findForm(name)
                    const fx = findFax(name)
                    return (
                      <li
                        key={name}
                        className={['rounded-xl border px-3 py-2.5', form ? 'border-[#b3d4ff] bg-[#e8f3ff]' : 'border-[#fcd34d] bg-[#fef3c7]'].join(' ')}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className={['text-[14px] font-extrabold', form ? 'text-[#1957c2]' : 'text-[#92400e]'].join(' ')}>
                              {name || '보험사 미상'}
                            </div>
                            <div className={['text-[13.5px]', form ? 'text-[#1b64da]' : 'text-[#92400e]'].join(' ')}>
                              {form
                                ? `공식 양식 등록됨${form.fileName ? ` · ${form.fileName}` : ''}`
                                : `공식 양식 미등록 — ${
                                    canManageForms
                                      ? '아래 ‘관리자: 공식 양식 PDF 등록’에서 이 보험사 청구서 PDF를 등록하세요.'
                                      : '총무·대표에게 양식 등록을 요청하세요.'
                                  }`}
                            </div>
                            {fx ? (
                              <div className="mt-0.5 text-[13.5px] font-semibold text-[#065f46]">
                                📠 접수 팩스 {fx.fax}
                                {fx.label ? ` (${fx.label})` : ''}
                              </div>
                            ) : null}
                          </div>
                          {form ? (
                            <button
                              type="button"
                              onClick={() => void openOfficial(form)}
                              disabled={formBusy || !insuredName.trim()}
                              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#2272eb] px-3 py-2 text-[14.5px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
                            >
                              작성
                            </button>
                          ) : null}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
              {officialTargets.length >= 2 ? (
                <button
                  type="button"
                  onClick={() => void downloadOfficialBatch()}
                  disabled={formBusy || !insuredName.trim()}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-4 py-3 text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
                >
                  {formBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSignature className="h-4 w-4" />} 공식 양식 {officialTargets.length}곳 한 PDF로 받기
                </button>
              ) : null}
              {missingTargets.length > 0 && officialTargets.length > 0 ? (
                <p className="text-[13.5px] font-semibold text-[#92400e]">
                  양식 미등록 {missingTargets.length}곳({missingTargets.join(', ')})은 한꺼번에 받기에서 빠집니다.
                </p>
              ) : null}
              {!insuredName.trim() && targets.length > 0 ? (
                <p className="text-[13.5px] text-[#64748b]">피보험자 성명을 입력하면 작성 버튼이 켜집니다.</p>
              ) : null}
              <p className="text-[12.5px] leading-5 text-[#64748b]">
                하단 동의서의 ‘동의함 □’은 ‘동의서 일괄 V체크’가 켜져 있으면 자동으로 체크됩니다. 서명은 서명 패드에 직접 쓴 이미지가 서명란에 들어갑니다(서명 이미지·주민번호 뒷자리는 기기에 저장하지 않습니다).
              </p>
            </div>
          </div>

          {formNote ? (
            <p role="status" className="mt-3 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2 text-[13.5px] font-semibold text-[#1957c2]">
              {formNote}
            </p>
          ) : null}

          {canManageForms ? (
            <details className="group mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]">
              <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[13.5px] font-bold text-[#334155] [&::-webkit-details-marker]:hidden">
                <span>
                  관리자: 공식 양식 PDF 등록 <span className="font-semibold text-[#64748b]">— 청구서 PDF를 끌어다 놓거나 파일 선택 (여러 개 가능)</span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b] transition-transform group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="border-t border-[#e2e8f0] px-3 py-3">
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
                  className={['rounded-xl border-2 border-dashed px-3 py-3 text-center', dragOver ? 'border-[#2272eb] bg-[#dbeafe]' : 'border-[#cbd5e1] bg-white'].join(' ')}
                >
                  <input ref={uploadRef} type="file" accept="application/pdf" multiple className="hidden" onChange={(e) => void onUploadForms(e.target.files)} />
                  <p className="text-[13.5px] font-semibold text-[#334155]">공식 양식 PDF를 여기로 끌어다 놓으세요 (여러 개 가능)</p>
                  <p className="mt-0.5 text-[12.5px] text-[#64748b]">
                    파일 이름에 보험사 이름이 있으면 자동으로 그 보험사 양식으로 등록됩니다. 예) 삼성화재_청구서.pdf
                  </p>
                  <button
                    type="button"
                    onClick={() => uploadRef.current?.click()}
                    disabled={formBusy}
                    className="mt-2 inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-3 py-1.5 text-[13.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
                  >
                    {formBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} {formBusy ? '등록 중…' : '파일 선택'}
                  </button>
                </div>
              </div>
            </details>
          ) : null}

          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <button type="button" onClick={() => setStep(2)} className={prevBtnCls}>
              <ArrowLeft className="h-4 w-4" /> 이전: 보험사 선택
            </button>
            <button type="button" onClick={() => setStep(1)} className="text-[13px] font-bold text-[#1b64da] underline-offset-4 hover:underline">
              1 정보로 돌아가기
            </button>
          </div>
        </section>
      ) : null}

      {editing ? (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 text-[15px] text-white">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 양식을 여는 중…
            </div>
          }
        >
          <PdfFillEditor
            fileName={`${editing.form.insurer}_청구서_${insuredName.trim() || '고객'}.pdf`}
            data={editing.data}
            presets={presets}
            initialItems={buildClaimFormItemsForForm(
              editing.form,
              // 저장된 위치 우선, 없는 항목은 보험사 기본 위치(예: 삼성화재)로 채운다.
              Object.fromEntries(presets.map((p) => [p.key, p.value])),
              claimFillOpts
            )}
            onItemsSaved={(items) => {
              // 템플릿에는 글자 칸 위치만 저장한다 — 서명 이미지(dataUrl)·체크 항목은 절대 저장하지 않는다.
              void saveClaimFormTemplate(
                editing.form.id,
                items.filter((i) => i.kind === 'text' && !i.signatureDataUrl)
              ).then(loadForms)
            }}
            onClose={() => setEditing(null)}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
