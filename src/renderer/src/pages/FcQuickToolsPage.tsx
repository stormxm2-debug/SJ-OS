import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ClipboardCheck, Coins, FileSignature, Loader2, Printer, ChevronRight, AlertTriangle, CheckCircle2, HelpCircle, Zap } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listHealthRecords, healthProductLabel, type HealthRecordRequest } from '@renderer/services/commercial/healthRecordService'
import { buildCareRecords } from '@renderer/services/health-record/careWorkspace'
import { buildDisclosureReport, DISCLOSURE_STATUS_LABEL, type DisclosureStatus } from '@renderer/services/health-record/disclosureCheck'
import { listInsurerFax, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import { buildClaimFormHtml, CLAIM_TYPES, type ClaimType } from '@renderer/services/insurance-claim/claimFormHtml'
import { listCustomers } from '@renderer/services/commercial/customerService'

/**
 * 설계사 1분 도구 — 제일 귀찮은 3가지를 한 화면에.
 *  ① 고지의무 정리: 조회해 둔 진료내역을 알릴의무 문항별(3개월·1년·5년·중대질병)로 자동 분류
 *  ② 숨은 보험금 찾기: 진료내역 × 보장분석 대조(보험금 발굴·청구비서로 연결)
 *  ③ 보험금 청구서: 빈칸만 채우면 A4 청구서 PDF + 보험사 접수 팩스번호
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

  useEffect(() => {
    void listInsurerFax().then((r) => setFaxList(r.items))
    void listCustomers({ mineOnly: true }).then((r) => setCustomers(r.customers))
  }, [])

  // 보험사 이름이 팩스 목록과 맞으면 접수 팩스번호를 같이 띄운다.
  const fax = useMemo(() => {
    const key = insurer.replace(/\s/g, '')
    if (!key) return undefined
    return faxList.find((f) => f.insurer.replace(/\s/g, '') === key) ?? faxList.find((f) => f.insurer.replace(/\s/g, '').includes(key) || key.includes(f.insurer.replace(/\s/g, '')))
  }, [insurer, faxList])

  const pickCustomer = (id: string): void => {
    const c = customers.find((x) => x.id === id)
    if (!c) return
    setInsuredName(c.name)
    setInsuredPhone(c.phone ?? '')
    setInsuredBirth(c.birthDate ?? '')
    setAccountHolder(c.name)
  }
  const toggleType = (t: ClaimType): void => setClaimTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))

  const html = useMemo(
    () =>
      buildClaimFormHtml({
        insurer,
        fax: fax?.fax,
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
      }),
    [insurer, fax, policyNo, insuredName, insuredBirth, insuredPhone, accidentDate, hospital, diagnosis, claimTypes, detail, bank, account, accountHolder, claimDate, session.name]
  )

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
          {customers.length > 0 ? (
            <Field label="고객 선택 (내 고객 — 이름·연락처 자동 입력)">
              <select defaultValue="" onChange={(e) => pickCustomer(e.target.value)} className={inputCls}>
                <option value="">직접 입력</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || '이름 없음'}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <Field label="보험사 *">
              <input list="fc-tools-insurers" value={insurer} onChange={(e) => setInsurer(e.target.value)} placeholder="예) 삼성화재" className={inputCls} />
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
          <button
            type="button"
            onClick={print}
            disabled={!insurer.trim() || !insuredName.trim()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0e1e3a] px-4 py-3 text-sm font-extrabold text-white hover:brightness-125 disabled:opacity-50"
          >
            <Printer className="h-4 w-4" /> 인쇄 · PDF 저장
          </button>
          <p className="text-[11px] leading-5 text-[#64748b]">
            공통 양식입니다. 대부분 접수되지만 보험사가 자사 양식·개인정보 동의서를 추가로 요구할 수 있습니다. 서명은 출력 후 자필로 받으세요. 입력 내용은 저장되지 않습니다.
          </p>
        </div>
      </Panel>
      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-2 shadow-sm">
        <iframe ref={frameRef} title="보험금 청구서 미리보기" srcDoc={html} className="h-[900px] w-full rounded-xl bg-[#e9edf3]" />
      </div>
    </div>
  )
}
