import { useMemo } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardList,
  FileDown,
  Loader2,
  XCircle
} from 'lucide-react'
import {
  formatWonAmount,
  insurerRecommendationKey,
  recommendedInsurerNames,
  type BucketRecommendation,
  type CoverageBucket
} from '@renderer/services/insurance-claim/claimCoverageRecommendation'
import type {
  ClaimPdfBatchItemResult,
  ClaimPdfBatchResult
} from '@renderer/services/insurance-claim/claimPdfExport'
import { isMobileNavigator } from '@renderer/services/insurance-claim/claimPdfBundle'

/**
 * 🧾 담보별 청구 보험사 추천 카드 — 청구비서 "정밀 분석" 결과 맨 위에 붙는다.
 *
 *  🩺 실비(실손) → [삼성화재 ✓] [DB손해보험 ✓] · 2곳 · 123,000원
 *  🔪 수술비    → [한화손해보험 ✓] · 1곳 · 500,000원
 *  …
 *
 * - 각 보험사 칩은 토글 버튼(기본 전부 선택) — ClaimFaxPanel 의 회사 선택(selected)과 동기화된다.
 * - 하단: [추천 보험사 전체 선택/해제] · [보험사별 PDF N개 한 번에 저장] · 청구 완료 체크리스트(0/N).
 * - 금액이 0 이하인 항목은 '확인 필요'로 표시하고 합계에서 뺀다.
 * - 서버 호출 없음 · 주민번호 뒷자리·서명은 다루지 않는다(부모가 메모리 값으로 만든 PDF만 저장).
 */
export interface ClaimRecommendationCardProps {
  recommendations: BucketRecommendation[]
  /** 보험사(표시명)가 선택됐는지 — ClaimFaxPanel selected 맵과 동기화 */
  isInsurerSelected: (insurer: string) => boolean
  onToggleInsurer: (insurer: string) => void
  /** [추천 보험사 전체 선택/해제] */
  onToggleAll: (select: boolean) => void
  /** 선택된 보험사 중 실제로 PDF를 만들 수 있는 회사 수(저장 버튼 숫자) */
  exportCount: number
  /** [보험사별 PDF N개 한 번에 저장] */
  onSaveAll: () => void
  batchBusy: boolean
  batchProgress: { index: number; total: number; message: string } | null
  batchResult: ClaimPdfBatchResult | null
  /** 청구 완료 체크 — insurerRecommendationKey 기준 */
  claimDone: Record<string, boolean>
  onToggleClaimDone: (insurerKey: string) => void
  /** 일괄 저장 버튼 문구 재정의 — 청구비서 결과에서는 [③ 보험금 청구에서 PDF 만들기 →] 로 연결한다. */
  saveAllLabel?: string
  /** 청구 완료 체크리스트 숨김(청구비서 결과의 핸드오프 모드 — 체크리스트는 ③ 보험금 청구 Step 4 에서 동작). */
  hideChecklist?: boolean
}

const BUCKET_META: Record<
  CoverageBucket,
  { emoji: string; hint: string; section: string; emojiBg: string; totalText: string }
> = {
  '실비(실손)': {
    emoji: '🩺',
    hint: '실손의료비 · 통원·입원·약제비',
    section: 'border-[#cfe3ff] bg-[#f7fbff]',
    emojiBg: 'bg-[#e8f3ff]',
    totalText: 'text-[#1957c2]'
  },
  수술비: {
    emoji: '🔪',
    hint: '수술비 · 수술급여금',
    section: 'border-[#fde3c8] bg-[#fffaf4]',
    emojiBg: 'bg-[#fff1e6]',
    totalText: 'text-[#c2410c]'
  },
  입원일당: {
    emoji: '🛏️',
    hint: '입원일당 · 입원비',
    section: 'border-[#d9dffb] bg-[#f8f9ff]',
    emojiBg: 'bg-[#eef2ff]',
    totalText: 'text-[#4338ca]'
  },
  간병인: {
    emoji: '🧑‍⚕️',
    hint: '간병인 · 간호간병 · 1인실',
    section: 'border-[#b9ede5] bg-[#f4fcfb]',
    emojiBg: 'bg-[#e6f7f4]',
    totalText: 'text-[#0f766e]'
  },
  통원: {
    emoji: '🚶',
    hint: '통원 · 외래',
    section: 'border-[#bdebd8] bg-[#f5fdf9]',
    emojiBg: 'bg-[#ecfdf5]',
    totalText: 'text-[#047857]'
  },
  진단비: {
    emoji: '💊',
    hint: '진단비 · 암 · 뇌 · 심장',
    section: 'border-[#e6d4fb] bg-[#fbf7ff]',
    emojiBg: 'bg-[#f3e8ff]',
    totalText: 'text-[#7e22ce]'
  },
  기타: {
    emoji: '📄',
    hint: '사망 · 후유장해 등',
    section: 'border-[#e2e8f0] bg-[#f8fafc]',
    emojiBg: 'bg-[#f1f5f9]',
    totalText: 'text-[#475569]'
  }
}

function statusLabel(item: ClaimPdfBatchItemResult): string {
  switch (item.status) {
    case 'shared':
      return '공유됨'
    case 'saved':
      return '저장됨'
    case 'cancelled':
      return '취소됨'
    default:
      return '실패'
  }
}

export default function ClaimRecommendationCard({
  recommendations,
  isInsurerSelected,
  onToggleInsurer,
  onToggleAll,
  exportCount,
  onSaveAll,
  batchBusy,
  batchProgress,
  batchResult,
  claimDone,
  onToggleClaimDone,
  saveAllLabel,
  hideChecklist = false
}: ClaimRecommendationCardProps): JSX.Element | null {
  const uniqueInsurers = useMemo(() => recommendedInsurerNames(recommendations), [recommendations])
  const totalCount = uniqueInsurers.length
  const allSelected = totalCount > 0 && uniqueInsurers.every((n) => isInsurerSelected(n))
  const doneCount = uniqueInsurers.filter((n) => Boolean(claimDone[insurerRecommendationKey(n)])).length
  const mobile = isMobileNavigator()

  if (recommendations.length === 0) return null

  const totalAmount = recommendations.reduce((sum, r) => sum + r.total, 0)
  const failedItems = (batchResult?.items ?? []).filter((i) => i.status === 'failed')
  const cancelledAll =
    Boolean(batchResult) &&
    batchResult!.cancelledCount > 0 &&
    batchResult!.successCount === 0 &&
    batchResult!.failedCount === 0

  return (
    <section
      className="mt-3 rounded-2xl border-2 border-[#2272eb] bg-white p-3.5 text-[#0e1e3a] shadow-[0_2px_12px_rgba(34,114,235,0.10)] sm:p-4"
      aria-label="담보별 청구 보험사 추천"
    >
      {/* 헤더 */}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-[15px] font-extrabold text-[#0e1e3a] sm:text-[16px]">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#2272eb] text-white">
              <ClipboardList className="h-4 w-4" />
            </span>
            담보별 청구 보험사 추천
          </h3>
          <p className="mt-1 text-[12px] leading-5 text-[#64748b]">
            담보마다 <b className="text-[#334155]">어느 보험사에 청구해야 하는지</b> 한눈에 봅니다. 보험사 이름을 눌러 원치
            않는 회사는 뺄 수 있고, 아래에서{' '}
            {saveAllLabel ? (
              <b className="text-[#334155]">③ 보험금 청구로 넘겨 보험사별 PDF를 저장</b>
            ) : (
              <b className="text-[#334155]">보험사별 PDF를 한 번에</b>
            )}{' '}
            저장하세요.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span className="rounded-full border border-[#cfe3ff] bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-extrabold text-[#1957c2]">
            추천 {totalCount}곳
          </span>
          <span className="rounded-full border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-1 text-[11.5px] font-extrabold text-[#334155]">
            {totalAmount > 0 ? `예상 ${formatWonAmount(totalAmount)}` : '금액 확인 필요'}
          </span>
        </div>
      </div>

      {/* 담보 버킷 */}
      <div className="mt-3 space-y-2">
        {recommendations.map((rec) => {
          const meta = BUCKET_META[rec.bucket] ?? BUCKET_META['기타']
          return (
            <div key={rec.bucket} className={`rounded-xl border p-2.5 sm:p-3 ${meta.section}`}>
              <div className="flex items-start gap-2.5">
                <span
                  className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl text-[19px] leading-none ${meta.emojiBg}`}
                  aria-hidden="true"
                >
                  {meta.emoji}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <h4 className="text-[14px] font-extrabold leading-6 text-[#0e1e3a]">{rec.label}</h4>
                    <span className="text-[11px] font-medium text-[#64748b]">{meta.hint}</span>
                    <span className={`ml-auto whitespace-nowrap text-[12px] font-extrabold ${meta.totalText}`}>
                      {rec.insurers.length}곳 ·{' '}
                      {rec.total > 0 ? formatWonAmount(rec.total) : <span className="text-amber-600">확인 필요</span>}
                    </span>
                  </div>

                  {/* 보험사 칩 (토글) */}
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {rec.insurers.map((ins) => {
                      const on = isInsurerSelected(ins.name)
                      return (
                        <button
                          key={`${rec.bucket}-${ins.key}`}
                          type="button"
                          aria-pressed={on}
                          title={on ? '눌러서 이 보험사 청구에서 빼기' : '눌러서 이 보험사 청구에 포함'}
                          onClick={() => onToggleInsurer(ins.name)}
                          className={[
                            'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] font-extrabold transition',
                            on
                              ? 'border-[#2272eb] bg-white text-[#0e1e3a] shadow-[0_1px_3px_rgba(34,114,235,0.25)] hover:bg-[#f0f6ff]'
                              : 'border-dashed border-[#cbd5e1] bg-white/60 text-[#94a3b8] hover:border-[#94a3b8] hover:text-[#64748b]'
                          ].join(' ')}
                        >
                          <span
                            className={[
                              'grid h-4 w-4 shrink-0 place-items-center rounded-full border',
                              on ? 'border-[#2272eb] bg-[#2272eb] text-white' : 'border-[#cbd5e1] bg-white text-transparent'
                            ].join(' ')}
                          >
                            <Check className="h-3 w-3" strokeWidth={3.5} />
                          </span>
                          {ins.name}
                          {ins.needsCheck ? (
                            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">
                              확인 필요
                            </span>
                          ) : null}
                        </button>
                      )
                    })}
                  </div>

                  {/* 담보 항목 상세 */}
                  <ul className="mt-1.5 space-y-0.5">
                    {rec.insurers.map((ins) => (
                      <li key={`${rec.bucket}-${ins.key}-items`} className="text-[11.5px] leading-5 text-[#475569]">
                        <b className="font-bold text-[#334155]">{ins.name}</b>
                        <span className="mx-1 text-[#cbd5e1]">·</span>
                        {ins.items.map((it, idx) => (
                          <span key={`${it.coverage}-${idx}`} className="inline-block whitespace-nowrap align-baseline">
                            {idx > 0 ? <span className="mr-1 text-[#cbd5e1]">/</span> : null}
                            {it.coverage}{' '}
                            {it.needsCheck ? (
                              <span className="font-bold text-amber-600">확인 필요</span>
                            ) : (
                              <span className="font-bold text-[#0e1e3a]">{formatWonAmount(it.amount)}</span>
                            )}
                          </span>
                        ))}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {/* 하단: 전체 선택/해제 · 일괄 저장 · 청구 완료 체크 */}
      <div className="mt-3 rounded-xl border border-[#cfe3ff] bg-[#f5f9ff] p-2.5 sm:p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            onClick={() => onToggleAll(!allSelected)}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[12.5px] font-extrabold text-[#334155] transition hover:border-[#2272eb] hover:text-[#1957c2]"
          >
            <Check className="h-4 w-4" />
            {allSelected ? '추천 보험사 전체 해제' : '추천 보험사 전체 선택'}
          </button>
          <button
            type="button"
            onClick={onSaveAll}
            disabled={batchBusy || exportCount === 0}
            className={[
              'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-[13px] font-extrabold transition',
              !batchBusy && exportCount > 0
                ? 'bg-[#2272eb] text-white hover:brightness-110'
                : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
            ].join(' ')}
          >
            {batchBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
            {batchBusy
              ? `생성 중 (${batchProgress?.index ?? 1}/${batchProgress?.total ?? Math.max(exportCount, 1)})`
              : (saveAllLabel ?? `보험사별 PDF ${exportCount}개 한 번에 저장`)}
          </button>
        </div>

        {batchBusy && batchProgress ? (
          <p aria-live="polite" className="mt-1.5 text-center text-[11.5px] font-semibold text-[#1957c2] sm:text-left">
            {batchProgress.message}
          </p>
        ) : null}
        {exportCount === 0 && !batchBusy ? (
          <p className="mt-1.5 text-[11px] text-[#64748b]">
            저장할 보험사를 하나 이상 선택하고, 서류 또는 자동 채움 청구서가 있는지 확인하세요.
          </p>
        ) : null}

        {!batchBusy && batchResult && batchResult.items.length > 0 ? (
          <div className="mt-2">
            <div className="flex flex-wrap gap-1.5">
              {batchResult.items.map((it) => (
                <span
                  key={it.insurer}
                  className={[
                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-extrabold',
                    it.status === 'failed'
                      ? 'border-rose-200 bg-rose-50 text-rose-600'
                      : it.status === 'cancelled'
                        ? 'border-[#e2e8f0] bg-white text-[#64748b]'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  ].join(' ')}
                >
                  {it.status === 'failed' ? (
                    <AlertTriangle className="h-3.5 w-3.5" />
                  ) : it.status === 'cancelled' ? (
                    <XCircle className="h-3.5 w-3.5" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  {it.insurer} {statusLabel(it)}
                </span>
              ))}
            </div>
            <p className="mt-1.5 text-[11.5px] leading-5 text-[#334155]">
              {batchResult.mode === 'share'
                ? `공유 창으로 PDF ${batchResult.successCount}개를 넘겼습니다 — 파일 앱·모바일팩스에서 보험사별로 전송하세요.`
                : cancelledAll
                  ? '공유 창을 닫았습니다. 다시 저장하려면 위 버튼을 누르세요.'
                  : `성공 ${batchResult.successCount}곳` +
                    (batchResult.failedCount > 0 ? ` · 실패 ${batchResult.failedCount}곳` : '') +
                    (batchResult.cancelledCount > 0 ? ` · 취소 ${batchResult.cancelledCount}곳` : '') +
                    (batchResult.failedCount > 0 ? ' — 실패 사유를 확인한 뒤 위 버튼으로 다시 저장하세요.' : '')}
            </p>
            {failedItems.length > 0 ? (
              <ul className="mt-1 space-y-0.5">
                {failedItems.map((it) => (
                  <li key={`fail-${it.insurer}`} className="text-[11px] leading-4 text-rose-600">
                    ⚠ {it.insurer}: {it.error ?? 'PDF를 저장하지 못했습니다.'}
                  </li>
                ))}
              </ul>
            ) : null}
            {!mobile && batchResult.successCount > 0 ? (
              <p className="mt-1 text-[11px] leading-4 text-[#64748b]">
                PC에서 파일을 여러 개 내려받으면 브라우저가 ‘여러 파일 다운로드 허용’을 한 번 물어봅니다. [허용]을 누르면
                보험사별 PDF가 모두 내려받아집니다.
              </p>
            ) : null}
          </div>
        ) : null}

        {/* 청구 완료 체크리스트 */}
        {hideChecklist ? null : (
        <div className="mt-3 border-t border-[#dbe7ff] pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[12.5px] font-extrabold text-[#0e1e3a]">청구 완료 체크리스트</h4>
            <span
              className={[
                'rounded-full px-2.5 py-0.5 text-[11px] font-extrabold',
                doneCount === totalCount && totalCount > 0
                  ? 'bg-emerald-100 text-emerald-700'
                  : 'bg-white text-[#334155] border border-[#dbe7ff]'
              ].join(' ')}
            >
              청구 완료 {doneCount}/{totalCount}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] leading-4 text-[#64748b]">
            보험사별로 팩스 전송을 마치면 체크하세요. 중복복합설계에서 한 곳을 빠뜨리지 않게 해 줍니다.
          </p>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {uniqueInsurers.map((name) => {
              const key = insurerRecommendationKey(name)
              const done = Boolean(claimDone[key])
              return (
                <label
                  key={`done-${key}`}
                  className={[
                    'flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] font-bold transition',
                    done
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-[#e2e8f0] bg-white text-[#334155] hover:border-[#2272eb]'
                  ].join(' ')}
                >
                  <input
                    type="checkbox"
                    checked={done}
                    onChange={() => onToggleClaimDone(key)}
                    className="h-4 w-4 shrink-0 accent-[#2272eb]"
                  />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <span className={['text-[10.5px] font-bold', done ? 'text-emerald-600' : 'text-[#94a3b8]'].join(' ')}>
                    {done ? '청구 완료' : '청구 전'}
                  </span>
                </label>
              )
            })}
          </div>
        </div>
        )}
      </div>
    </section>
  )
}
