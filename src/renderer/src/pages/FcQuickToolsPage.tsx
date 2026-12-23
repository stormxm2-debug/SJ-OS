import { useClaimWorkspace, getClaimWorkspaceState } from '@renderer/services/insurance-claim/claimWorkspaceStore'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowRight, ClipboardCheck, Loader2, ChevronRight, AlertTriangle, CheckCircle2, HelpCircle, FileSignature } from 'lucide-react'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listHealthRecords, healthProductLabel, type HealthRecordRequest } from '@renderer/services/commercial/healthRecordService'
import { buildCareRecords } from '@renderer/services/health-record/careWorkspace'
import { buildDisclosureReport, DISCLOSURE_STATUS_LABEL, type DisclosureStatus } from '@renderer/services/health-record/disclosureCheck'

/**
 * 고지의무 정리 — 인수·심사 ④ (라우트 `fc-tools`).
 *
 * 2026-12-23 전격 개편(PR 3):
 *  - 예전 ② 숨은 보험금 빈 런처 탭은 보험금 허브 ① 보험금 발굴로 대체되어 삭제,
 *  - 예전 ③ 보험금 청구서(4단계 청구서 작성)는 독립 화면 `ClaimFormPage`(라우트 `claim-form`)로 승격했다.
 *  - 이 화면에는 ① 고지의무 정리만 남긴다: 조회해 둔 심평원 진료내역을 알릴의무 문항별
 *    (3개월·1년·5년·중대질병)로 자동 분류한다.
 *  - 예전처럼 `formTabRequested`(청구서 작성 요청)와 함께 이 화면에 들어오면 `claim-form` 으로 이어 준다.
 * 흰 카드 + 진한 글자(고정 hex) — CLAUDE.md 색상 규칙.
 */

const STATUS_STYLE: Record<DisclosureStatus, string> = {
  need: 'bg-[#ffe4e6] text-[#be123c] border-[#fda4af]',
  check: 'bg-[#fef3c7] text-[#92400e] border-[#fcd34d]',
  none: 'bg-[#d1fae5] text-[#065f46] border-[#6ee7b7]'
}
const inputCls =
  'w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[15px] text-[#0e1e3a] outline-none focus:border-[#2272eb]'

const dotDate = (ymd: string): string => (/^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : ymd || '날짜 미확인')

export default function FcQuickToolsPage(): JSX.Element {
  const { navigate } = useNavigation()
  const ws = useClaimWorkspace()

  // 예전 링크·흐름(청구서 작성 요청)으로 이 화면에 들어오면 ③ 청구서 작성 독립 화면으로 자연스럽게 이어 준다.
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
            <FileSignature className="h-4 w-4" /> ③ 청구서 작성으로 <ArrowRight className="h-3.5 w-3.5" />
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

function Panel({ children }: { children: ReactNode }): JSX.Element {
  return <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-5 text-[#0e1e3a]">{children}</div>
}

/* ─────────────── ① 고지의무 정리 ─────────────── */

export function DisclosureTab(): JSX.Element {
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
