import { Fragment, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ContactRound,
  Inbox,
  Loader2,
  MessageSquareText,
  Phone,
  RefreshCw,
  Save,
  Search
} from 'lucide-react'
import {
  CARD_CHECK_CONSENT_LABEL,
  CARD_CHECK_FREE_TEXT_LABEL,
  CARD_CHECK_LEADS_MIGRATION_FILE,
  CARD_CHECK_LEAD_STATUSES,
  CARD_CHECK_LEAD_STATUS_LABEL,
  CARD_CHECK_STATUS_CHIPS,
  CARD_CHECK_SHEET_NAME,
  CARD_CHECK_WEBHOOK_FUNCTION,
  CARD_CHECK_WEBHOOK_TOKEN_ENV,
  cardCheckOwnerOptions,
  cardCheckSmsHref,
  cardCheckTelHref,
  filterCardCheckLeads,
  formatCardCheckKst,
  summarizeCardCheckLeads,
  type CardCheckAnswerItem,
  type CardCheckAnswerValue,
  type CardCheckLeadRow,
  type CardCheckLeadStatus,
  type CardCheckStatusFilter
} from '@shared/insurance/cardCheckLeads'

/**
 * 영업·관리 → 명함 리드 화면의 표시 부분 (데이터는 CardCheckLeadsPage 가 불러온다).
 *
 * - 상단 요약 칩: 전체 · 신규 · 상담중 · 계약 (누르면 그 상태로 거른다)
 * - 필터: 담당 지점장 드롭다운(지점장 전체 + 11명 + DB 등장 이름) · 검색(고객명/연락처/지점장)
 * - 1280px: 표(담당 지점장 배지 · 고객명 · 연락처 tel/sms 원탭 · 예 N / 아니요 M · 접수시각 KST · 상태 1탭 · 펼침)
 * - 390px : 같은 값을 카드로(가로 넘침 없음). 펼치면 12문항 + 금액/내용 5칸 + 자유작성 + 메모 저장
 * - 빈 상태: '아직 들어온 명함 무료체크 신청이 없습니다.' + 접힌 '구글 시트 연동 설정' 안내
 * - 표 미적용(SQL 전): 깨끗한 안내 배너 — 오류·빈 화면 없음
 */

export interface CardCheckLeadsBoardProps {
  rows: CardCheckLeadRow[]
  loading: boolean
  configured: boolean
  error?: string
  onRefresh?: () => void
  onChangeStatus?: (id: string, status: CardCheckLeadStatus) => void | Promise<void>
  onSaveMemo?: (id: string, memo: string) => void | Promise<void>
  /** 테스트·스크린샷용 초기 필터/펼침 */
  initialStatus?: CardCheckStatusFilter
  initialOwner?: string
  initialQuery?: string
  initialExpandedId?: string | null
  /** 메모 저장 실패 등 부모가 띄우는 알림 */
  notice?: string | null
}

const STATUS_TONE: Record<CardCheckLeadStatus, string> = {
  new: 'border-[#bfdbfe] bg-[#eff6ff] text-[#1b64da]',
  contacted: 'border-[#e2e8f0] bg-[#f8fafc] text-[#334155]',
  consulting: 'border-[#fde68a] bg-[#fffbeb] text-[#92400e]',
  contracted: 'border-[#bbf7d0] bg-[#f0fdf4] text-[#166534]',
  hold: 'border-[#e2e8f0] bg-[#f1f5f9] text-[#64748b]'
}

function AnswerBadge({ value }: { value: CardCheckAnswerValue }): JSX.Element {
  if (value === 'yes') {
    return (
      <span className="shrink-0 rounded-full bg-[#e8f3ff] px-2.5 py-0.5 text-[11.5px] font-extrabold text-[#1b64da]" data-testid="card-check-answer-yes">
        예
      </span>
    )
  }
  if (value === 'no') {
    return (
      <span className="shrink-0 rounded-full bg-[#f1f5f9] px-2.5 py-0.5 text-[11.5px] font-extrabold text-[#475569]" data-testid="card-check-answer-no">
        아니요
      </span>
    )
  }
  return (
    <span className="shrink-0 rounded-full bg-[#f8fafc] px-2.5 py-0.5 text-[11.5px] font-bold text-[#94a3b8]" data-testid="card-check-answer-unknown">
      —
    </span>
  )
}

function PhoneActions({
  row,
  compact = false
}: {
  row: CardCheckLeadRow
  compact?: boolean
}): JSX.Element {
  const phone = row.customer_phone
  if (!phone) return <span className="text-[12.5px] text-[#94a3b8]">연락처 없음</span>
  const tel = cardCheckTelHref(phone)
  const sms = cardCheckSmsHref(phone)
  const size = compact ? 'min-h-[34px]' : 'min-h-[32px]'
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <span className="shrink-0 text-[13px] font-semibold tabular-nums text-[#0e1e3a]">{phone}</span>
      {tel ? (
        <a
          href={tel}
          data-testid={`card-check-tel-${row.id}`}
          aria-label={`${row.customer_name ?? '고객'} 전화 걸기`}
          className={`inline-flex ${size} shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#bfdbfe] bg-[#eff6ff] px-2.5 text-[12px] font-bold text-[#1b64da] hover:bg-[#dbeafe]`}
        >
          <Phone className="h-3 w-3" /> 전화
        </a>
      ) : null}
      {sms ? (
        <a
          href={sms}
          data-testid={`card-check-sms-${row.id}`}
          aria-label={`${row.customer_name ?? '고객'} 문자 보내기`}
          className={`inline-flex ${size} shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#bbf7d0] bg-[#f0fdf4] px-2.5 text-[12px] font-bold text-[#166534] hover:bg-[#dcfce7]`}
        >
          <MessageSquareText className="h-3 w-3" /> 문자
        </a>
      ) : null}
    </div>
  )
}

function StatusSelect({
  row,
  onChangeStatus
}: {
  row: CardCheckLeadRow
  onChangeStatus?: (id: string, status: CardCheckLeadStatus) => void | Promise<void>
}): JSX.Element {
  const tone = STATUS_TONE[row.status] ?? STATUS_TONE.new
  return (
    <select
      data-testid={`card-check-status-${row.id}`}
      aria-label={`${row.customer_name ?? '고객'} 상태`}
      value={row.status}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        e.stopPropagation()
        void onChangeStatus?.(row.id, e.target.value as CardCheckLeadStatus)
      }}
      className={`min-h-[36px] w-full shrink-0 rounded-xl border px-2.5 py-1 text-[12.5px] font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2272eb] sm:w-auto ${tone}`}
    >
      {CARD_CHECK_LEAD_STATUSES.map((s) => (
        <option key={s} value={s}>
          {CARD_CHECK_LEAD_STATUS_LABEL[s]}
        </option>
      ))}
    </select>
  )
}

function ResponseChip({ row }: { row: CardCheckLeadRow }): JSX.Element {
  return (
    <span
      className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[#f8fafc] px-2.5 py-1 text-[12px] font-bold text-[#334155] ring-1 ring-inset ring-[#e2e8f0]"
      data-testid={`card-check-response-${row.id}`}
    >
      예 {row.yes_count} / 아니요 {row.no_count}
    </span>
  )
}

function LeadDetail({
  row,
  memoValue,
  saving,
  saved,
  scope = 'desktop',
  onChangeMemo,
  onSaveMemo
}: {
  row: CardCheckLeadRow
  memoValue: string
  saving: boolean
  saved: boolean
  /** 1280 표와 390 카드가 같은 DOM 에 함께 있어 id·testid 를 나눈다 */
  scope?: 'desktop' | 'mobile'
  onChangeMemo: (id: string, value: string) => void
  onSaveMemo: (id: string) => void
}): JSX.Element {
  const items: CardCheckAnswerItem[] = row.answers.items
  const pre = scope === 'mobile' ? 'card-check-mobile' : 'card-check'
  return (
    <div className="rounded-[18px] border border-[#e2e8f0] bg-[#f8fafc] p-3.5 text-left sm:p-4" data-testid={`${pre}-detail-${row.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[13px] font-extrabold text-[#0e1e3a]">무료체크 응답 · {row.owner_name} 지점장</div>
        <div className="text-[11.5px] text-[#64748b]">
          {row.answers.consent ? `동의: ${row.answers.consentText || CARD_CHECK_CONSENT_LABEL}` : '개인정보 동의: 미동의'}
        </div>
      </div>

      <ul className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {items.map((it) => (
          <li key={it.key} className="rounded-xl border border-[#e2e8f0] bg-white px-3 py-2" data-testid={`card-check-q-${it.key}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 text-[12.5px] font-semibold leading-snug text-[#0e1e3a]">
                <span className="mr-1 inline-block rounded-md bg-[#f1f5f9] px-1.5 py-0.5 align-middle text-[10.5px] font-bold text-[#64748b]">
                  {it.category}
                </span>
                <span className="align-middle">
                  {it.no} {it.question}
                </span>
              </div>
              <AnswerBadge value={it.answer} />
            </div>
            {it.detail ? (
              <div className="mt-1 text-[12px] text-[#475569]">
                <span className="font-semibold text-[#64748b]">↳ {it.detailLabel ?? '입력 내용'}: </span>
                <span className="font-bold text-[#0e1e3a]">{it.detail}</span>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <div className="mt-3 rounded-xl border border-[#e2e8f0] bg-white px-3 py-2" data-testid={`${pre}-free-${row.id}`}>
        <div className="text-[11.5px] font-bold text-[#64748b]">{CARD_CHECK_FREE_TEXT_LABEL}</div>
        <div className="mt-0.5 whitespace-pre-wrap break-words text-[12.5px] font-semibold text-[#0e1e3a]">
          {row.answers.freeText || '—'}
        </div>
      </div>

      <div className="mt-3">
        <label htmlFor={`${pre}-memo-${row.id}`} className="text-[11.5px] font-bold text-[#64748b]">
          상담 메모
        </label>
        <textarea
          id={`${pre}-memo-${row.id}`}
          data-testid={`${pre}-memo-${row.id}`}
          value={memoValue}
          onChange={(e) => onChangeMemo(row.id, e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="상담 내용·다음 연락 일정을 적어 두세요."
          className="mt-1 w-full resize-y rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[13px] text-[#0e1e3a] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2272eb]"
        />
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-[#94a3b8]">{memoValue.length.toLocaleString('ko-KR')} / 2,000</span>
          <button
            type="button"
            data-testid={`${pre}-memo-save-${row.id}`}
            disabled={saving}
            onClick={() => onSaveMemo(row.id)}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[#2272eb] px-3.5 text-[12.5px] font-bold text-white hover:bg-[#1b64da] disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {saving ? '저장 중…' : saved ? '저장됨' : '메모 저장'}
          </button>
        </div>
      </div>
    </div>
  )
}

function IntegrationGuide(): JSX.Element {
  return (
    <details
      className="rounded-[20px] border border-[#e2e8f0] bg-[#f8fafc] px-4 py-3 text-[12.5px] leading-relaxed text-[#475569]"
      data-testid="card-check-integration-guide"
    >
      <summary className="cursor-pointer select-none font-bold text-[#0e1e3a]">구글 시트 연동 설정</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-4">
        <li>
          통합 구글 시트 <b>{CARD_CHECK_SHEET_NAME}</b> → 확장 프로그램 → Apps Script 에{' '}
          <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">docs/card-check-apps-script.gs</code>{' '}
          붙여넣기
        </li>
        <li>
          프로젝트 설정 → 스크립트 속성에 <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">WEBHOOK_URL</code>{' '}
          (Edge Function <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">{CARD_CHECK_WEBHOOK_FUNCTION}</code>{' '}
          주소)과 <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">WEBHOOK_TOKEN</code> (시크릿{' '}
          <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">{CARD_CHECK_WEBHOOK_TOKEN_ENV}</code> 과 같은 값)
          저장 → <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">installTriggers()</code> 한 번 실행
        </li>
        <li>
          이미 쌓인 응답은 <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">backfillAllTabs()</code> 한 번
          실행 — 같은 응답은 중복 저장되지 않습니다.
        </li>
        <li>
          Edge Function 배포 설정은 <b>Verify JWT OFF</b>, 표는{' '}
          <code className="rounded bg-[#e2e8f0] px-1 py-0.5 font-mono text-[11.5px]">{CARD_CHECK_LEADS_MIGRATION_FILE}</code> 적용 후
          사용할 수 있습니다.
        </li>
      </ol>
    </details>
  )
}

export default function CardCheckLeadsBoard({
  rows,
  loading,
  configured,
  error,
  onRefresh,
  onChangeStatus,
  onSaveMemo,
  initialStatus = 'all',
  initialOwner = 'all',
  initialQuery = '',
  initialExpandedId = null,
  notice
}: CardCheckLeadsBoardProps): JSX.Element {
  const [statusFilter, setStatusFilter] = useState<CardCheckStatusFilter>(initialStatus)
  const [ownerFilter, setOwnerFilter] = useState<string>(initialOwner)
  const [query, setQuery] = useState<string>(initialQuery)
  const [expandedId, setExpandedId] = useState<string | null>(initialExpandedId)
  const [memoDraft, setMemoDraft] = useState<Record<string, string>>({})
  const [savingMemoId, setSavingMemoId] = useState<string | null>(null)
  const [savedMemoId, setSavedMemoId] = useState<string | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const summary = useMemo(() => summarizeCardCheckLeads(rows), [rows])
  const ownerOptions = useMemo(() => cardCheckOwnerOptions(rows), [rows])
  const filtered = useMemo(
    () => filterCardCheckLeads(rows, { status: statusFilter, owner: ownerFilter, query }),
    [rows, statusFilter, ownerFilter, query]
  )
  const hasFilter = statusFilter !== 'all' || ownerFilter !== 'all' || query.trim() !== ''

  const chipCount = (key: CardCheckStatusFilter): number =>
    key === 'all' ? summary.total : summary[key]

  const toggleExpanded = (id: string): void => setExpandedId((cur) => (cur === id ? null : id))

  const memoValueOf = (row: CardCheckLeadRow): string =>
    Object.prototype.hasOwnProperty.call(memoDraft, row.id) ? memoDraft[row.id] : row.memo ?? ''

  const handleChangeMemo = (id: string, value: string): void => {
    setMemoDraft((cur) => ({ ...cur, [id]: value }))
  }

  const handleSaveMemo = async (id: string): Promise<void> => {
    const row = rows.find((r) => r.id === id)
    if (!row || !onSaveMemo) return
    const value = memoValueOf(row)
    setSavingMemoId(id)
    try {
      await onSaveMemo(id, value)
      setSavedMemoId(id)
      if (savedTimer.current) clearTimeout(savedTimer.current)
      savedTimer.current = setTimeout(() => {
        setSavedMemoId((cur) => (cur === id ? null : cur))
      }, 1800)
    } finally {
      setSavingMemoId((cur) => (cur === id ? null : cur))
    }
  }

  return (
    <div className="min-w-0 space-y-4" data-testid="card-check-leads-board">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-1">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-[20px] font-extrabold text-[#0e1e3a]">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#e8f3ff] text-[#1b64da]">
              <ContactRound className="h-4 w-4" />
            </span>
            명함 리드
          </h1>
          <p className="mt-1 text-[12.5px] text-[#64748b]">
            지점장 명함 QR · 1분 무료체크 신청이 통합 구글 시트에서 자동으로 들어옵니다 · 한국 시간 표시
          </p>
        </div>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            data-testid="card-check-refresh"
            aria-label="새로고침"
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-[#cbd5e1] bg-white px-3 py-1.5 text-[12.5px] font-semibold text-[#0e1e3a] hover:bg-[#f8fafc]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> 새로고침
          </button>
        ) : null}
      </div>

      {!configured ? (
        <div
          className="flex items-start gap-2 rounded-[22px] border border-[#fcd34d] bg-amber-50 p-4 text-[13.5px] leading-relaxed text-amber-900"
          data-testid="card-check-not-applied"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-bold">명함 리드 표가 서버에 아직 적용되지 않았어요.</p>
            <p className="mt-1">
              Supabase SQL 편집기에서{' '}
              <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-[12.5px]">{CARD_CHECK_LEADS_MIGRATION_FILE}</code> 을 1회
              실행하면 지점장 명함 무료체크 신청이 여기에 쌓입니다.
            </p>
          </div>
        </div>
      ) : error ? (
        <div
          className="flex items-start gap-2 rounded-[22px] border border-[#fecaca] bg-red-50 p-4 text-[13.5px] text-red-800"
          role="alert"
          data-testid="card-check-error"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : loading ? (
        <div className="flex items-center gap-2 rounded-[22px] border border-[#e2e8f0] bg-white p-6 text-[14px] text-[#64748b]" data-testid="card-check-loading">
          <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
        </div>
      ) : (
        <>
          {notice ? (
            <div className="rounded-[18px] border border-[#fecaca] bg-red-50 px-4 py-2.5 text-[12.5px] font-semibold text-red-800" role="alert">
              {notice}
            </div>
          ) : null}

          {/* 상단 요약 칩 — 누르면 상태 필터 */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3" data-testid="card-check-summary-chips">
            {CARD_CHECK_STATUS_CHIPS.map((chip) => {
              const active = statusFilter === chip.key
              return (
                <button
                  key={chip.key}
                  type="button"
                  data-testid={`card-check-chip-${chip.key}`}
                  aria-pressed={active}
                  onClick={() => setStatusFilter(chip.key)}
                  className={[
                    'flex min-h-[56px] min-w-0 items-center justify-between gap-2 rounded-[20px] border px-3.5 py-3 text-left transition',
                    active
                      ? 'border-[#2272eb] bg-[#e8f3ff] text-[#1b64da] shadow-[0_0_0_1px_rgba(34,114,235,0.25)]'
                      : 'border-[#e2e8f0] bg-white text-[#0e1e3a] hover:bg-[#f8fafc]'
                  ].join(' ')}
                >
                  <span className="truncate text-[12.5px] font-bold">{chip.label}</span>
                  <span className="shrink-0 text-[22px] font-extrabold leading-none tabular-nums">{chipCount(chip.key)}</span>
                </button>
              )
            })}
          </div>

          {/* 필터 바 */}
          <div className="flex min-w-0 flex-col gap-2 rounded-[20px] border border-[#e2e8f0] bg-white p-3 sm:flex-row sm:flex-wrap sm:items-center">
            <label htmlFor="card-check-owner" className="sr-only">
              담당 지점장
            </label>
            <select
              id="card-check-owner"
              data-testid="card-check-owner-select"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              className="min-h-[40px] w-full shrink-0 rounded-xl border border-[#cbd5e1] bg-white px-3 py-1.5 text-[13.5px] font-semibold text-[#0e1e3a] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2272eb] sm:w-[170px]"
            >
              <option value="all">지점장 전체</option>
              {ownerOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
              <input
                id="card-check-search"
                data-testid="card-check-search"
                type="search"
                aria-label="고객명·연락처·지점장 검색"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="고객명 · 연락처 · 지점장 검색"
                className="min-h-[40px] w-full rounded-xl border border-[#cbd5e1] bg-white pl-9 pr-3 py-1.5 text-[13.5px] text-[#0e1e3a] placeholder:text-[#94a3b8] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2272eb]"
              />
            </div>
            <span className="shrink-0 text-[12px] font-semibold text-[#64748b]" data-testid="card-check-count">
              {filtered.length}건
            </span>
          </div>

          {rows.length === 0 ? (
            <div className="space-y-3">
              <div
                className="rounded-[22px] border border-dashed border-[#cbd5e1] bg-white px-4 py-10 text-center text-[14px] text-[#64748b]"
                data-testid="card-check-empty"
              >
                <Inbox className="mx-auto mb-2 h-6 w-6 text-[#94a3b8]" />
                아직 들어온 명함 무료체크 신청이 없습니다.
                <div className="mt-1 text-[12px] text-[#94a3b8]">
                  지점장 명함 QR로 신청이 들어오면 이 화면에 자동으로 표시됩니다.
                </div>
              </div>
              <IntegrationGuide />
            </div>
          ) : filtered.length === 0 ? (
            <div
              className="rounded-[22px] border border-dashed border-[#cbd5e1] bg-white px-4 py-10 text-center text-[14px] text-[#64748b]"
              data-testid="card-check-filtered-empty"
            >
              조건에 맞는 명함 리드가 없습니다.
              {hasFilter ? (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all')
                    setOwnerFilter('all')
                    setQuery('')
                  }}
                  className="ml-2 rounded-lg px-2 py-1 text-[12.5px] font-bold text-[#1b64da] underline underline-offset-2"
                >
                  필터 초기화
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {/* 1280px — 표 */}
              <div className="hidden overflow-hidden rounded-[22px] border border-[#e2e8f0] bg-white md:block" data-testid="card-check-leads-desktop">
                <div className="overflow-x-auto">
                  <table className="w-full text-[13px]" data-testid="card-check-table">
                    <thead>
                      <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-left text-[12px] text-[#64748b]">
                        <th scope="col" className="px-4 py-2.5 font-semibold">담당 지점장</th>
                        <th scope="col" className="px-3 py-2.5 font-semibold">고객명</th>
                        <th scope="col" className="px-3 py-2.5 font-semibold">연락처</th>
                        <th scope="col" className="px-3 py-2.5 text-center font-semibold">응답</th>
                        <th scope="col" className="px-3 py-2.5 font-semibold">접수시각</th>
                        <th scope="col" className="px-3 py-2.5 font-semibold">상태</th>
                        <th scope="col" className="px-4 py-2.5 text-right font-semibold">상세</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((r) => {
                        const expanded = expandedId === r.id
                        return (
                          <Fragment key={r.id}>
                            <tr
                              data-testid={`card-check-row-${r.id}`}
                              onClick={() => toggleExpanded(r.id)}
                              className={[
                                'cursor-pointer border-b border-[#f1f5f9] align-middle text-[#0e1e3a] transition',
                                expanded ? 'bg-[#f5f9ff]' : 'hover:bg-[#fafcff]'
                              ].join(' ')}
                            >
                              <td className="px-4 py-2.5">
                                <span className="inline-flex items-center whitespace-nowrap rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[12px] font-bold text-[#334155]">
                                  {r.owner_name}
                                </span>
                              </td>
                              <td className="px-3 py-2.5">
                                <span className="font-bold">{r.customer_name || '이름 없음'}</span>
                              </td>
                              <td className="px-3 py-2.5">
                                <PhoneActions row={r} />
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                <ResponseChip row={r} />
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5 text-[12.5px] tabular-nums text-[#475569]">
                                {formatCardCheckKst(r.submitted_at)}
                              </td>
                              <td className="px-3 py-2.5">
                                <StatusSelect row={r} onChangeStatus={onChangeStatus} />
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  aria-expanded={expanded}
                                  aria-label={`${r.customer_name ?? '고객'} 상세 ${expanded ? '닫기' : '보기'}`}
                                  data-testid={`card-check-expand-${r.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    toggleExpanded(r.id)
                                  }}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#e2e8f0] bg-white text-[#475569] hover:bg-[#f1f5f9]"
                                >
                                  {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                                </button>
                              </td>
                            </tr>
                            {expanded ? (
                              <tr className="border-b border-[#e2e8f0] bg-[#f5f9ff]">
                                <td colSpan={7} className="px-4 pb-4 pt-1">
                                  <LeadDetail
                                    row={r}
                                    scope="desktop"
                                    memoValue={memoValueOf(r)}
                                    saving={savingMemoId === r.id}
                                    saved={savedMemoId === r.id}
                                    onChangeMemo={handleChangeMemo}
                                    onSaveMemo={(id) => void handleSaveMemo(id)}
                                  />
                                </td>
                              </tr>
                            ) : null}
                          </Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 390px — 카드 */}
              <div className="space-y-2 md:hidden" data-testid="card-check-mobile-cards">
                {filtered.map((r) => {
                  const expanded = expandedId === r.id
                  return (
                    <div
                      key={r.id}
                      data-testid={`card-check-card-${r.id}`}
                      className="min-w-0 rounded-[20px] border border-[#e2e8f0] bg-white p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-full bg-[#f1f5f9] px-2.5 py-0.5 text-[11.5px] font-bold text-[#334155]">
                              {r.owner_name}
                            </span>
                            <span className="text-[11.5px] tabular-nums text-[#64748b]">{formatCardCheckKst(r.submitted_at)}</span>
                          </div>
                          <div className="mt-1.5 truncate text-[16px] font-extrabold text-[#0e1e3a]">
                            {r.customer_name || '이름 없음'}
                          </div>
                        </div>
                        <ResponseChip row={r} />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <PhoneActions row={r} compact />
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <StatusSelect row={r} onChangeStatus={onChangeStatus} />
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleExpanded(r.id)}
                        aria-expanded={expanded}
                        data-testid={`card-check-mobile-expand-${r.id}`}
                        className="mt-2.5 flex w-full min-h-[38px] items-center justify-between rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
                      >
                        <span>{expanded ? '상세 닫기' : '12문항 · 메모 보기'}</span>
                        {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </button>
                      {expanded ? (
                        <div className="mt-2">
                          <LeadDetail
                            row={r}
                            scope="mobile"
                            memoValue={memoValueOf(r)}
                            saving={savingMemoId === r.id}
                            saved={savedMemoId === r.id}
                            onChangeMemo={handleChangeMemo}
                            onSaveMemo={(id) => void handleSaveMemo(id)}
                          />
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
