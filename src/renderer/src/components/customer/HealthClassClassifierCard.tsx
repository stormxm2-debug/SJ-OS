import { useEffect, useMemo, useState } from 'react'
import { Brain, Check, Copy, AlertTriangle, ChevronDown, ListChecks } from 'lucide-react'
import {
  UW_CHECKLIST_ITEMS,
  UW_CLASS_CAUTION,
  buildUwClassSummaryText,
  classifyUnderwriting,
  toUwClassWorkerJson,
  type UwChecklist,
  type UwClassResult,
  type UwDisclosureReportLike,
  type UwGrade
} from '@shared/insurance/healthClassClassifier'
import { copyText } from '@renderer/services/share/clipboard'

/**
 * 건강체 vs 간편(3.x.5) 자동 분류 카드 — AI 설계매니저 PR 1.
 *
 * 고지의무 정리(심평원 진료내역 분류)와 체크박스 간편 입력을 받아
 * ① 추천 등급 ② 판정 근거 ③ 설계 주의 안내를 보여준다.
 * 흰 카드 + 고정 hex 색(CLAUDE.md 색상 규칙).
 */

interface Props {
  disclosure?: UwDisclosureReportLike | null
  medicalHistoryText?: string
  requestedPlans?: readonly string[]
  /** 요약 문구에 넣을 고객 이름(선택) */
  customerName?: string
  /** 진료내역 출처 표시 — 예: '심평원 간편인증 결과 · 2026.12.24 조회' */
  sourceLabel?: string
  /** full = 고지의무 정리 화면용 큰 카드, compact = 고객등록 폼 안쪽 */
  variant?: 'full' | 'compact'
  /** 다른 고객/진료내역으로 바뀌면 체크를 초기화 */
  resetKey?: string
  testIdPrefix?: string
}

const GRADE_STYLE: Record<UwGrade, { box: string; badge: string; icon: string }> = {
  standard: { box: 'border-[#6ee7b7] bg-[#ecfdf5]', badge: 'bg-[#d1fae5] text-[#065f46] border-[#6ee7b7]', icon: 'text-[#059669]' },
  mild: { box: 'border-[#7dd3fc] bg-[#f0f9ff]', badge: 'bg-[#e0f2fe] text-[#075985] border-[#7dd3fc]', icon: 'text-[#0284c7]' },
  simplified: { box: 'border-[#fcd34d] bg-[#fffbeb]', badge: 'bg-[#fef3c7] text-[#92400e] border-[#fcd34d]', icon: 'text-[#b45309]' },
  referral: { box: 'border-[#fda4af] bg-[#fff1f2]', badge: 'bg-[#ffe4e6] text-[#be123c] border-[#fda4af]', icon: 'text-[#e11d48]' },
  insufficient: { box: 'border-[#cbd5e1] bg-[#f8fafc]', badge: 'bg-[#f1f5f9] text-[#475569] border-[#cbd5e1]', icon: 'text-[#64748b]' }
}

function initialChecklist(): UwChecklist {
  return {}
}

export default function HealthClassClassifierCard({
  disclosure,
  medicalHistoryText,
  requestedPlans,
  customerName,
  sourceLabel,
  variant = 'full',
  resetKey,
  testIdPrefix = 'uw'
}: Props): JSX.Element {
  const [checklist, setChecklist] = useState<UwChecklist>(initialChecklist)
  const [copied, setCopied] = useState(false)
  const [summaryCopied, setSummaryCopied] = useState(false)
  const [showJson, setShowJson] = useState(false)

  useEffect(() => {
    setChecklist(initialChecklist())
    setCopied(false)
    setSummaryCopied(false)
    setShowJson(false)
  }, [resetKey])

  const result: UwClassResult = useMemo(
    () => classifyUnderwriting({ disclosure, checklist, medicalHistoryText }),
    [disclosure, checklist, medicalHistoryText]
  )
  const workerJson = useMemo(() => toUwClassWorkerJson(result, { requestedPlans }), [result, requestedPlans])
  const summaryText = useMemo(() => buildUwClassSummaryText(result, { customerName }), [result, customerName])

  const toggle = (key: keyof UwChecklist): void => setChecklist((c) => ({ ...c, [key]: !c[key] }))

  const onCopy = (): void => {
    void copyText(workerJson).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    })
  }

  const onCopySummary = (): void => {
    void copyText(summaryText).then((ok) => {
      if (!ok) return
      setSummaryCopied(true)
      window.setTimeout(() => setSummaryCopied(false), 2000)
    })
  }

  const style = GRADE_STYLE[result.grade]
  const compact = variant === 'compact'

  return (
    <section
      className={[
        compact ? 'rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] p-3.5' : 'rounded-[22px] border border-[#e2e8f0] bg-white p-5',
        'text-[#0e1e3a]'
      ].join(' ')}
      data-testid={`${testIdPrefix}-classifier-card`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#e8f3ff]">
          <Brain className="h-5 w-5 text-[#1d6fe2]" />
        </span>
        <h2 className={compact ? 'text-[15px] font-extrabold text-[#0e1e3a]' : 'text-[18px] font-extrabold text-[#0e1e3a]'}>
          건강체 vs 간편(3.x.5) 자동 분류
        </h2>
        <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11px] font-bold text-[#1b64da]">AI 설계매니저</span>
        {requestedPlans && requestedPlans.length > 0 ? (
          <span className="rounded-full bg-[#ede9fe] px-2.5 py-1 text-[11px] font-bold text-[#5b21b6]">
            설계 플랜 {requestedPlans.length}개 연결
          </span>
        ) : null}
      </div>
      <p className="mt-1.5 text-[12.5px] leading-5 text-[#64748b]">
        심평원 진료내역(고지의무 정리)과 아래 체크를 합쳐 추천 등급을 계산합니다. 최종 인수 판단은 보험사 심사 결과를 따릅니다.
      </p>
      {sourceLabel ? (
        <p className="mt-1 text-[11.5px] font-bold text-[#1957c2]" data-testid={`${testIdPrefix}-source`}>
          {sourceLabel}
        </p>
      ) : null}

      {/* ① 추천 등급 + ② 판정 근거 */}
      <div className={['mt-3 rounded-2xl border-2 p-3.5', style.box].join(' ')} data-testid={`${testIdPrefix}-classifier-result`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className={['inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1 text-[14px] font-black', style.badge].join(' ')} data-testid={`${testIdPrefix}-grade-badge`}>
            <Brain className={['h-4 w-4', style.icon].join(' ')} />
            {result.gradeLabel}
          </span>
          <span className="text-[12px] font-bold text-[#475569]">추천 등급</span>
          <span className="ml-auto rounded-xl bg-white/80 px-3 py-1.5 text-[14px] font-extrabold text-[#0e1e3a]" data-testid={`${testIdPrefix}-recommended-plan`}>
            {result.recommendedLabel}
          </span>
        </div>

        <div className="mt-2.5">
          <div className="text-[11.5px] font-bold text-[#475569]">판정 근거</div>
          <ul className="mt-1 space-y-1">
            {result.reasons.map((r) => (
              <li key={r} className="flex items-start gap-1.5 text-[13px] leading-5 font-semibold text-[#0e1e3a]">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1d6fe2]" />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </div>

        {result.source.usedDisclosure || result.source.undatedCount > 0 ? (
          <div className="mt-2 text-[11px] text-[#64748b]">
            심평원 진료내역 {result.source.totalRecords}건 기준
            {result.source.undatedCount > 0 ? ` · 날짜 미확인 ${result.source.undatedCount}건` : ''}
          </div>
        ) : null}
      </div>

      {/* ③ 설계 주의 안내 (항상 표시) */}
      <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-[#fcd34d] bg-[#fffbeb] px-3 py-2 text-[12.5px] leading-5 text-[#92400e]" data-testid={`${testIdPrefix}-classifier-caution`}>
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          <b>설계 주의</b> · {UW_CLASS_CAUTION}.
        </span>
      </div>

      {/* 체크박스 간편 입력 */}
      <div className="mt-3">
        <div className="flex items-center gap-1.5">
          <ListChecks className="h-4 w-4 text-[#1d6fe2]" />
          <span className="text-[12.5px] font-bold text-[#334155]">간편 체크 — 해당하는 항목을 탭하세요</span>
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {UW_CHECKLIST_ITEMS.map((item) => {
            const on = checklist[item.key] === true
            return (
              <button
                key={item.key}
                type="button"
                title={item.hint}
                aria-pressed={on}
                data-testid={`${testIdPrefix}-check-${item.key}`}
                onClick={() => toggle(item.key)}
                className={[
                  'inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-[12px] font-bold transition',
                  on
                    ? 'border-[#1d6fe2] bg-[#1d6fe2] text-white shadow-[0_2px_8px_rgba(29,111,226,0.25)]'
                    : 'border-[#cbd5e1] bg-white text-[#334155] hover:border-[#93c5fd] hover:bg-[#f8fbff]'
                ].join(' ')}
              >
                {on ? <Check className="h-3.5 w-3.5" /> : null}
                {item.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* 고객 설명용 쉬운 요약 (복사 버튼) */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onCopySummary}
          data-testid={`${testIdPrefix}-copy-summary`}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1d6fe2] px-3 py-2 text-[12.5px] font-extrabold text-white shadow-[0_2px_10px_rgba(29,111,226,0.22)] hover:brightness-110"
        >
          {summaryCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {summaryCopied ? '복사됨!' : '고객 설명용 요약 복사'}
        </button>
      </div>

      {/* PR 2 자동조회 연동 JSON */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onCopy}
          data-testid={`${testIdPrefix}-copy-json`}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#cfe3ff] bg-white px-3 py-2 text-[12.5px] font-bold text-[#1957c2] hover:border-[#1d6fe2]"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? '복사됨!' : '자동조회 연동 JSON 복사'}
        </button>
        {!compact ? (
          <button
            type="button"
            onClick={() => setShowJson((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-[12.5px] font-bold text-[#475569] hover:border-[#1d6fe2]"
          >
            <ChevronDown className={['h-3.5 w-3.5 transition', showJson ? 'rotate-180' : ''].join(' ')} />
            {showJson ? 'JSON 접기' : 'JSON 보기'}
          </button>
        ) : null}
        <span className="text-[11px] text-[#64748b]">PR 2(오마이매니저 자동 조회)가 읽을 정규화 값</span>
      </div>
      {!compact && showJson ? (
        <pre className="mt-2 max-h-64 overflow-auto rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[11.5px] leading-5 text-[#334155]" data-testid={`${testIdPrefix}-json`}>
          {workerJson}
        </pre>
      ) : null}
    </section>
  )
}
