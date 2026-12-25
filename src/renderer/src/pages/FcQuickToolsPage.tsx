import { useClaimWorkspace, getClaimWorkspaceState } from '@renderer/services/insurance-claim/claimWorkspaceStore'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  ClipboardCheck,
  Loader2,
  ChevronRight,
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  FileSignature,
  Copy,
  Check,
  Table2
} from 'lucide-react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listHealthRecords, healthProductLabel, type HealthRecordRequest } from '@renderer/services/commercial/healthRecordService'
import { buildCareRecords } from '@renderer/services/health-record/careWorkspace'
import {
  buildDisclosureReport,
  type DisclosureHit,
  type DisclosureQuestion,
  type DisclosureReport,
  type DisclosureStatus
} from '@renderer/services/health-record/disclosureCheck'
import { copyText } from '@renderer/services/share/clipboard'
import HealthClassClassifierCard from '@renderer/components/customer/HealthClassClassifierCard'

/**
 * 고지의무 정리 — 인수·심사 ④ (라우트 `fc-tools`).
 *
 * 2026-12-23 전격 개편(PR 3): 예전 ②·③ 탭을 정리하고 ① 고지의무 정리만 남겼다.
 * 2026-12-24 초간단 개편(PR B): 초보 FC도 3초 만에 읽도록
 *   - 상단 4개 큰 숫자 요약 카드(3개월 · 1년 · 5년 · 중대질병) — 누르면 그 구간만 필터
 *   - 기본은 한눈에 표 뷰(기간 · 날짜 · 병원 · 병명/진료내용 · 고지 여부) + 큰 예/아니오 판정 배지
 *   - [고객 설명용 고지 요약 복사] 원클릭(카톡 문구 자동 생성)
 * 흰 카드 + 진한 글자(고정 hex) — CLAUDE.md 색상 규칙.
 */

const STATUS_STYLE: Record<DisclosureStatus, string> = {
  need: 'bg-[#ffe4e6] text-[#be123c] border-[#fda4af]',
  check: 'bg-[#fef3c7] text-[#92400e] border-[#fcd34d]',
  none: 'bg-[#d1fae5] text-[#065f46] border-[#6ee7b7]'
}
const STATUS_PLAIN_LABEL: Record<DisclosureStatus, string> = {
  need: '고지 필요',
  check: '확인 필요',
  none: '해당 없음'
}
/** 예/아니오 판정 — 초보 FC가 바로 읽는 한 단어 */
const STATUS_YESNO: Record<DisclosureStatus, string> = {
  need: '예',
  check: '확인',
  none: '아니오'
}
const inputCls =
  'w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]'

type QuestionId = DisclosureQuestion['id']

const CARD_META: Record<QuestionId, { short: string; sub: string }> = {
  q3m: { short: '3개월', sub: '진단·치료·입원·수술·투약' },
  q1y: { short: '1년', sub: '추가검사(재검사)' },
  q5y: { short: '5년', sub: '입원·수술·7일 이상 치료' },
  q5yMajor: { short: '중대질병', sub: '암·고혈압·당뇨 등' }
}

const dotDate = (ymd: string): string => (/^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : ymd || '날짜 미확인')

/** 표 한 줄 — 문항별 hit 또는 "해당 없음" 줄(아니오). */
interface TableRow {
  key: string
  period: string
  date: string
  hospital: string
  disease: string
  detail: string
  status: DisclosureStatus
}

function rowsOf(questions: DisclosureQuestion[]): TableRow[] {
  const rows: TableRow[] = []
  for (const q of questions) {
    const period = CARD_META[q.id].short
    if (q.hits.length === 0) {
      rows.push({ key: `${q.id}:none`, period, date: '—', hospital: '—', disease: '해당 내역 없음', detail: q.detail, status: 'none' })
      continue
    }
    q.hits.forEach((h: DisclosureHit) => {
      rows.push({
        key: h.key,
        period,
        date: dotDate(h.date),
        hospital: h.hospital,
        disease: h.disease,
        detail: h.reason,
        status: h.status
      })
    })
  }
  return rows
}

/** 카톡으로 그대로 보내는 고객 설명용 고지 요약 문구. */
function buildSummaryText(report: DisclosureReport, customerName: string): string {
  const lines: string[] = []
  lines.push(`[고지의무 정리 요약] ${customerName ? `${customerName} 고객님` : '고객님'}`)
  lines.push('')
  for (const q of report.questions) {
    const label = STATUS_PLAIN_LABEL[q.status]
    lines.push(`■ ${q.title} — ${label}${q.hits.length > 0 ? ` (${q.hits.length}건)` : ''}`)
    for (const h of q.hits.slice(0, 10)) {
      lines.push(`  · ${dotDate(h.date)} ${h.hospital} / ${h.disease} (${h.reason})`)
    }
    if (q.hits.length > 10) lines.push(`  · 그 외 ${q.hits.length - 10}건`)
  }
  lines.push('')
  lines.push(`※ 심평원 진료내역 ${report.totalRecords}건 기준 참고용 정리입니다. 최종 고지는 청약서 문항과 함께 확인해 주세요.`)
  if (report.undatedCount > 0) lines.push(`※ 날짜를 읽지 못한 기록 ${report.undatedCount}건은 기간 판정에서 빠졌으니 직접 확인해 주세요.`)
  return lines.join('\n')
}

export default function FcQuickToolsPage(): JSX.Element {
  const { navigate } = useNavigation()
  const ws = useClaimWorkspace()

  // 예전 링크·흐름(청구서 작성 요청)으로 이 화면에 들어오면 ③ 보험금 청구 독립 화면으로 자연스럽게 이어 준다.
  useEffect(() => {
    if (getClaimWorkspaceState().formTabRequested > 0) navigate({ name: 'claim-form' })
  }, [ws.formTabRequested, navigate])

  return (
    <div className="space-y-4 text-[#0e1e3a]">
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#e8f3ff]">
            <ClipboardCheck className="h-5 w-5 text-[#2272eb]" />
          </span>
          <h1 className="text-[19px] font-extrabold text-[#0e1e3a]">④ 고지의무 정리</h1>
          <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">인수·심사 ④</span>
        </div>
        <p className="mt-2 text-[13px] leading-relaxed text-[#64748b]">
          조회해 둔 심평원 진료내역을 알릴의무 문항별로 자동 정리합니다. 결과는 참고용이며 최종 고지 판단은 청약서 문항과 약관·보험사 기준을 따릅니다.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate({ name: 'claim-form' })}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#cfe3ff] bg-[#f5f9ff] px-3.5 py-2 text-[13.5px] font-bold text-[#1957c2] hover:border-[#2272eb]"
          >
            <FileSignature className="h-4 w-4" /> ③ 보험금 청구로 <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'claim-finder' })}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#e2e8f0] bg-white px-3.5 py-2 text-[13.5px] font-bold text-[#334155] hover:border-[#2272eb]"
          >
            ① 보험금 발굴로 <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <DisclosureTab />
    </div>
  )
}

function Panel({ children, className = '' }: { children: ReactNode; className?: string }): JSX.Element {
  return <div className={['rounded-[22px] border border-[#e2e8f0] bg-white p-5 text-[#0e1e3a]', className].join(' ')}>{children}</div>
}

/* ─────────────── ① 고지의무 정리 ─────────────── */

export function DisclosureTab(): JSX.Element {
  const { navigate } = useNavigation()
  const [loading, setLoading] = useState(true)
  const [records, setRecords] = useState<HealthRecordRequest[]>([])
  const [pickId, setPickId] = useState('')
  const [filter, setFilter] = useState<QuestionId | 'ALL'>('ALL')
  const [copied, setCopied] = useState(false)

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

  const onCopy = (): void => {
    if (!report) return
    void copyText(buildSummaryText(report, picked?.customerName ?? '')).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    })
  }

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

  const questions = report?.questions ?? []
  const filteredQuestions = filter === 'ALL' ? questions : questions.filter((q) => q.id === filter)
  const rows = rowsOf(filteredQuestions)
  const needCount = questions.filter((q) => q.status === 'need').length
  const checkCount = questions.filter((q) => q.status === 'check').length
  const overall: DisclosureStatus = needCount > 0 ? 'need' : checkCount > 0 ? 'check' : 'none'
  const totalHits = questions.reduce((s, q) => s + q.hits.length, 0)

  return (
    <div className="space-y-4">
      {/* 진료내역 선택 + 복사 */}
      <Panel>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label className="mb-1 block text-[13.5px] font-bold text-[#475569]">진료내역 선택 (내가 조회한 고객)</label>
            <select value={pickId} onChange={(e) => setPickId(e.target.value)} className={inputCls} data-testid="disclosure-record-select">
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.customerName || '이름 없음'} · {healthProductLabel(r.product)} · {new Date(r.createdAt).toLocaleDateString('ko-KR')}
                </option>
              ))}
            </select>
          </div>
          {report ? (
            <button
              type="button"
              onClick={onCopy}
              data-testid="disclosure-copy-summary"
              className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-4 py-2.5 text-[14.5px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.22)] hover:brightness-110"
            >
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copied ? '복사됨!' : '고객 설명용 고지 요약 복사'}
            </button>
          ) : null}
        </div>

        {/* 4개 큰 숫자 요약 카드 — 누르면 해당 구간만 필터 */}
        {report ? (
          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4" data-testid="disclosure-summary-cards">
            {questions.map((q) => {
              const meta = CARD_META[q.id]
              const active = filter === q.id
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setFilter((cur) => (cur === q.id ? 'ALL' : q.id))}
                  aria-pressed={active}
                  data-testid={`disclosure-card-${q.id}`}
                  className={[
                    'rounded-2xl border-2 px-3.5 py-3 text-left transition',
                    active
                      ? 'border-[#2272eb] bg-[#f5f9ff] ring-2 ring-[#bfdbfe]'
                      : 'border-[#e2e8f0] bg-white hover:border-[#93c5fd] hover:bg-[#f8fbff]'
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[16px] font-extrabold text-[#0e1e3a]">{meta.short}</span>
                    {active ? <span className="rounded-full bg-[#2272eb] px-1.5 py-0.5 text-[10px] font-bold text-white">필터됨</span> : null}
                  </div>
                  <div className="mt-1 flex items-baseline gap-1">
                    <span className="text-[34px] font-black leading-none tabular-nums text-[#0e1e3a]">{q.hits.length}</span>
                    <span className="text-[14px] font-bold text-[#475569]">건</span>
                  </div>
                  <span
                    className={[
                      'mt-2 inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[13px] font-extrabold',
                      STATUS_STYLE[q.status]
                    ].join(' ')}
                  >
                    {q.status === 'need' ? <AlertTriangle className="h-3.5 w-3.5" /> : q.status === 'check' ? <HelpCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    {STATUS_YESNO[q.status]} · {STATUS_PLAIN_LABEL[q.status]}
                  </span>
                  <div className="mt-1.5 text-[11px] leading-4 text-[#64748b]">{meta.sub}</div>
                </button>
              )
            })}
          </div>
        ) : null}
      </Panel>

      {/* 건강체 vs 간편(3.x.5) 자동 분류 — AI 설계매니저 PR 1 */}
      {report ? (
        <HealthClassClassifierCard
          disclosure={report}
          customerName={picked?.customerName ?? ''}
          sourceLabel={
            picked
              ? `진료내역 자동 반영 · ${healthProductLabel(picked.product)} · ${new Date(picked.createdAt).toLocaleDateString('ko-KR')} 조회`
              : undefined
          }
          resetKey={pickId}
          testIdPrefix="disclosure"
        />
      ) : null}

      {/* 한눈에 표 뷰 */}
      {report ? (
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#e8f3ff]">
                <Table2 className="h-4 w-4 text-[#2272eb]" />
              </span>
              <h2 className="text-[16px] font-extrabold text-[#0e1e3a]">한눈에 보기</h2>
              <span className="text-[12px] font-semibold text-[#64748b]">
                {filter === 'ALL' ? `전체 ${totalHits}건` : `${CARD_META[filter].short} ${questions.find((q) => q.id === filter)?.hits.length ?? 0}건`}
              </span>
            </div>
            <span
              className={[
                'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[14px] font-black',
                STATUS_STYLE[overall]
              ].join(' ')}
              data-testid="disclosure-overall-badge"
            >
              {overall === 'need' ? <AlertTriangle className="h-4 w-4" /> : overall === 'check' ? <HelpCircle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
              {overall === 'none' ? '고지할 내역 없음' : `${STATUS_PLAIN_LABEL[overall]} ${needCount > 0 ? needCount : checkCount}개 문항`}
            </span>
          </div>

          {filter !== 'ALL' ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#cfe3ff] bg-[#f5f9ff] px-3 py-2 text-[13px] text-[#1957c2]">
              <span className="font-bold">‘{CARD_META[filter].short}’ 구간만 보고 있습니다.</span>
              <button
                type="button"
                onClick={() => setFilter('ALL')}
                className="rounded-lg border border-[#93c5fd] bg-white px-2.5 py-1 text-[12.5px] font-bold text-[#1957c2] hover:border-[#2272eb]"
              >
                전체 보기
              </button>
            </div>
          ) : null}

          <div className="mt-3 overflow-x-auto rounded-xl border border-[#e2e8f0]">
            <table className="w-full min-w-[680px] border-collapse text-left text-[13.5px]" data-testid="disclosure-table">
              <thead>
                <tr className="bg-[#f8fafc] text-[12.5px] font-bold text-[#475569]">
                  <th className="whitespace-nowrap border-b border-[#e2e8f0] px-3 py-2.5">기간</th>
                  <th className="whitespace-nowrap border-b border-[#e2e8f0] px-3 py-2.5">날짜</th>
                  <th className="whitespace-nowrap border-b border-[#e2e8f0] px-3 py-2.5">병원</th>
                  <th className="border-b border-[#e2e8f0] px-3 py-2.5">병명 / 진료내용</th>
                  <th className="whitespace-nowrap border-b border-[#e2e8f0] px-3 py-2.5 text-center">고지 여부</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className="align-top hover:bg-[#f8fbff]">
                    <td className="whitespace-nowrap border-b border-[#f1f5f9] px-3 py-2.5">
                      <span className="rounded-full bg-[#e8f3ff] px-2 py-0.5 text-[12px] font-bold text-[#1b64da]">{row.period}</span>
                    </td>
                    <td className="whitespace-nowrap border-b border-[#f1f5f9] px-3 py-2.5 font-bold tabular-nums text-[#0e1e3a]">{row.date}</td>
                    <td className="border-b border-[#f1f5f9] px-3 py-2.5 text-[#334155]">{row.hospital}</td>
                    <td className="border-b border-[#f1f5f9] px-3 py-2.5">
                      <div className="font-bold text-[#0e1e3a]">{row.disease}</div>
                      <div className="mt-0.5 text-[12.5px] text-[#64748b]">{row.detail}</div>
                    </td>
                    <td className="whitespace-nowrap border-b border-[#f1f5f9] px-3 py-2.5 text-center">
                      <span
                        className={[
                          'inline-flex min-w-[64px] items-center justify-center gap-1 rounded-full border-2 px-2.5 py-1 text-[14px] font-black',
                          STATUS_STYLE[row.status]
                        ].join(' ')}
                      >
                        {row.status === 'need' ? <AlertTriangle className="h-3.5 w-3.5" /> : row.status === 'check' ? <HelpCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                        {STATUS_YESNO[row.status]}
                      </span>
                      <div className={['mt-0.5 text-[11px] font-semibold', row.status === 'need' ? 'text-[#be123c]' : row.status === 'check' ? 'text-[#92400e]' : 'text-[#065f46]'].join(' ')}>
                        {STATUS_PLAIN_LABEL[row.status]}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3 rounded-2xl border border-[#fcd34d] bg-[#fffbeb] p-3 text-[13.5px] leading-5 text-[#92400e]">
            <b>꼭 확인하세요.</b> 이 정리는 심평원 진료내역 {report.totalRecords}건을 기준으로 한 <b>고지 판단 참고용</b>입니다. 최종 고지는 청약서 문항과 대조해
            고객과 함께 확정하세요. 비급여 진료·건강검진 소견·심평원에 없는 기록은 잡히지 않고, 보험사·상품마다 문항이 다를 수 있습니다.
            {report.undatedCount > 0 ? ` 날짜를 읽지 못한 기록 ${report.undatedCount}건은 기간 판정에서 빠졌으니 직접 확인이 필요합니다.` : ''}
          </div>
        </Panel>
      ) : null}
    </div>
  )
}
