import { useEffect, useMemo, useState } from 'react'
import { Printer, Loader2, AlertTriangle, CheckCircle2, Building2, FileText, History, RefreshCw, RotateCcw } from 'lucide-react'
import type { ClaimExpertResult } from '@renderer/services/insurance-claim/claimExpertService'
import {
  buildInsurerFaxMap,
  createAndSendFax,
  findInsurerFax,
  listInsurerFax,
  listMyFaxSubmissions,
  measureFaxFiles,
  retryFaxSubmission,
  suggestRouting,
  type FaxFileMeasurement,
  type FaxSubmissionSummary,
  type FaxTargetStatus,
  type InsurerFax,
  type SendFaxResult
} from '@renderer/services/insurance-claim/claimFaxService'
import type { CustomerRecord } from '@shared/commercial/models'
import { MAX_TOTAL_B64, checkFaxCapacity, estimateBase64Length, formatB64Mb } from '@shared/insurance/faxLimit'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole } from '@renderer/navigation/roleAccess'
import InsurerFaxManagerCard from '@renderer/components/insurance-claim/InsurerFaxManagerCard'
import { countFilePages, faxCost, formatWon } from '@renderer/services/insurance-claim/faxPages'

const MAX_TARGETS = 3

const TARGET_STATUS_LABEL: Record<FaxTargetStatus['status'], string> = {
  queued: '대기',
  sending: '발송중',
  sent: '접수됨',
  failed: '실패'
}

const TARGET_STATUS_CLASS: Record<FaxTargetStatus['status'], string> = {
  queued: 'border-slate-200 bg-slate-50 text-slate-600',
  sending: 'border-sky-200 bg-sky-50 text-sky-700',
  sent: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-600'
}

/**
 * 자동청구(팩스 동시 접수) 패널 — 청구비서 분석 결과 아래에 붙는다.
 * AI 분석의 회사·서류 분류로 "회사별 필요한 서류만" 자동 라우팅을 추천하고,
 * FC가 최대 3개사를 골라 위임 확인 후 팩스로 동시 접수한다.
 */
export default function ClaimFaxPanel({
  result,
  files,
  customer,
  analysisId
}: {
  result: ClaimExpertResult
  files: File[]
  customer: CustomerRecord | null
  /** 연결할 청구비서 분석(claim_analyses.id) — 있으면 제출 이력에 기록. */
  analysisId?: string | null
}): JSX.Element {
  const { session } = useSession()
  const admin = isAdminRole(session.role)

  const fileNames = useMemo(() => files.map((f) => f.name), [files])
  const plan = useMemo(() => suggestRouting(result, fileNames), [result, fileNames])

  const [faxList, setFaxList] = useState<InsurerFax[]>([])
  const [configured, setConfigured] = useState(true)
  // 보험사명 정규화 키로 매칭 — "삼성화재해상보험(주)"로 "삼성화재" 등록을 찾는다
  const faxByInsurer = useMemo(() => buildInsurerFaxMap(faxList), [faxList])

  // 회사 선택 + 회사별 서류 선택
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [fileSel, setFileSel] = useState<Record<string, Set<number>>>({})
  const [consent, setConsent] = useState(false)
  const [note, setNote] = useState('')

  const [sending, setSending] = useState(false)
  const [sendMsg, setSendMsg] = useState('')
  const [warnMsg, setWarnMsg] = useState('')
  const [notConfigured, setNotConfigured] = useState(false)
  const [statuses, setStatuses] = useState<{ insurer: string; ok: boolean; error?: string }[] | null>(null)

  // 발송 전 실제 base64 용량 측정(압축 포함)
  const [measured, setMeasured] = useState<FaxFileMeasurement[]>([])
  const [measuring, setMeasuring] = useState(files.length > 0)
  useEffect(() => {
    let alive = true
    if (files.length === 0) {
      setMeasured([])
      setMeasuring(false)
      return
    }
    setMeasuring(true)
    setMeasured([])
    void measureFaxFiles(files).then((m) => {
      if (!alive) return
      setMeasured(m)
      setMeasuring(false)
    })
    return () => {
      alive = false
    }
  }, [files])

  // 내 팩스 접수 이력
  const [history, setHistory] = useState<FaxSubmissionSummary[]>([])
  const [historyConfigured, setHistoryConfigured] = useState(true)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyErr, setHistoryErr] = useState('')
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [retryMsgs, setRetryMsgs] = useState<Record<string, string>>({})

  const refreshFax = (): void => {
    void listInsurerFax().then((r) => {
      setFaxList(r.items)
      setConfigured(r.configured)
    })
  }
  const refreshHistory = (): void => {
    setHistoryLoading(true)
    void listMyFaxSubmissions(5).then((r) => {
      setHistory(r.items)
      setHistoryConfigured(r.configured)
      setHistoryErr(r.error ?? '')
      setHistoryLoading(false)
    })
  }
  useEffect(refreshFax, [])
  useEffect(() => {
    refreshHistory()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 라우팅 추천으로 초기 선택값 세팅(회사 처음 3개, 추천 서류 체크)
  useEffect(() => {
    const sel: Record<string, boolean> = {}
    const fsel: Record<string, Set<number>> = {}
    plan.perCompany.forEach((c, idx) => {
      sel[c.insurer] = idx < MAX_TARGETS
      fsel[c.insurer] = new Set(c.fileIndexes)
    })
    setSelected(sel)
    setFileSel(fsel)
  }, [plan])

  const selectedCount = Object.values(selected).filter(Boolean).length

  const toggleCompany = (insurer: string): void => {
    setSelected((prev) => {
      const next = { ...prev }
      if (next[insurer]) next[insurer] = false
      else {
        if (selectedCount >= MAX_TARGETS) return prev // 3개 초과 차단
        next[insurer] = true
      }
      return next
    })
  }

  const toggleFile = (insurer: string, idx: number): void => {
    setFileSel((prev) => {
      const set = new Set(prev[insurer] ?? [])
      if (set.has(idx)) set.delete(idx)
      else set.add(idx)
      return { ...prev, [insurer]: set }
    })
  }

  /** 큰 파일을 모든 회사 선택에서 한 번에 뺀다(용량 초과 안내의 [빼기]). */
  const excludeFileEverywhere = (idx: number): void => {
    setFileSel((prev) => {
      const next: Record<string, Set<number>> = {}
      for (const [insurer, set] of Object.entries(prev)) {
        const copy = new Set(set)
        copy.delete(idx)
        next[insurer] = copy
      }
      return next
    })
  }

  const targets = plan.perCompany
    .filter((c) => selected[c.insurer])
    .map((c) => ({ insurer: c.insurer, fileIndexes: [...(fileSel[c.insurer] ?? new Set())] }))

  // 실제로 보낼 서류(선택한 회사들이 참조하는 파일)만 용량 계산
  const usedIndexes = [...new Set(targets.flatMap((t) => t.fileIndexes))].sort((a, b) => a - b)
  const capacityItems = usedIndexes.map((i) => ({
    index: i,
    name: fileNames[i] ?? files[i]?.name ?? `파일 ${i + 1}`,
    b64:
      measured[i] && !measured[i].error ? measured[i].b64 : estimateBase64Length(files[i]?.size ?? 0)
  }))
  const capacity = checkFaxCapacity(capacityItems)
  const measureErrors = usedIndexes
    .map((i) => measured[i])
    .filter((m): m is FaxFileMeasurement => Boolean(m?.error))
    .map((m) => m.error as string)

  // 파일별 장수(PDF 페이지 수, 사진 1장) → 이번 발송 예상 장수·사용료(FC 부담)
  const [filePages, setFilePages] = useState<number[]>([])
  useEffect(() => {
    let alive = true
    void Promise.all(files.map((f) => countFilePages(f))).then((p) => alive && setFilePages(p))
    return () => {
      alive = false
    }
  }, [files])
  const estPages = targets.reduce((n, t) => n + t.fileIndexes.reduce((m, i) => m + (filePages[i] ?? 1), 0), 0)

  const canSend =
    consent &&
    targets.some((t) => t.fileIndexes.length > 0) &&
    !sending &&
    !measuring &&
    !capacity.overLimit &&
    measureErrors.length === 0

  const onSend = async (): Promise<void> => {
    if (capacity.overLimit || measureErrors.length > 0) return
    setSending(true)
    setSendMsg('')
    setWarnMsg('')
    setNotConfigured(false)
    setStatuses(null)
    const res: SendFaxResult = await createAndSendFax({
      files,
      targets,
      customerId: customer?.id ?? null,
      customerName: customer?.name ?? null,
      analysisId: analysisId ?? null,
      consent,
      note,
      fileDocTypes: plan.fileDocTypes
    })
    setSending(false)
    if (res.submissionId) refreshHistory()
    if (res.warnings && res.warnings.length > 0) setWarnMsg(res.warnings.join(' '))
    if (res.code === 'NOT_CONFIGURED') {
      setNotConfigured(true)
      return
    }
    if (res.results) setStatuses(res.results)
    if (!res.ok) {
      setSendMsg(res.error ?? '팩스 발송에 실패했습니다.')
      return
    }
    setSendMsg('')
  }

  const onRetry = async (submissionId: string): Promise<void> => {
    setRetryingId(submissionId)
    setRetryMsgs((prev) => ({ ...prev, [submissionId]: '' }))
    const res = await retryFaxSubmission(submissionId)
    setRetryingId(null)
    if (res.ok) {
      const warn = res.warnings && res.warnings.length > 0 ? res.warnings.join(' ') : ''
      setRetryMsgs((prev) => ({ ...prev, [submissionId]: warn }))
    } else {
      setRetryMsgs((prev) => ({ ...prev, [submissionId]: res.error ?? '재시도에 실패했습니다.' }))
    }
    refreshHistory()
  }

  const noCompanies = plan.perCompany.length === 0

  return (
    <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
      <div className="mb-1 flex items-center gap-1.5">
        <Printer className="h-4 w-4 text-[#1b64da]" />
        <h3 className="text-sm font-extrabold text-[#0e1e3a]">자동청구 · 팩스 동시 접수</h3>
      </div>
      <p className="mb-3 text-[12px] leading-5 text-[#64748b]">
        AI가 분석한 회사·담보에 맞춰 <b className="text-[#334155]">회사별로 필요한 서류만</b> 자동 배정했습니다. 확인 후 최대{' '}
        {MAX_TARGETS}개사에 동시에 팩스로 접수합니다.
      </p>

      {noCompanies ? (
        <div className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[12px] text-[#475569]">
          분석에서 청구 대상 보험사를 찾지 못했습니다. 증권을 함께 올리면 회사별 자동 배정이 정확해집니다.
        </div>
      ) : (
        <div className="space-y-2.5">
          {plan.perCompany.map((c) => {
            const on = Boolean(selected[c.insurer])
            const fax = findInsurerFax(faxByInsurer, c.insurer)
            const disabled = !on && selectedCount >= MAX_TARGETS
            return (
              <div
                key={c.insurer}
                className={[
                  'rounded-xl border p-3 transition',
                  on ? 'border-[#2272eb] bg-[#faf6ec]' : 'border-[#e2e8f0] bg-[#f8fafc]'
                ].join(' ')}
              >
                <div className="flex items-center justify-between gap-2">
                  <label className={['flex items-center gap-2', disabled ? 'opacity-40' : 'cursor-pointer'].join(' ')}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={disabled}
                      onChange={() => toggleCompany(c.insurer)}
                      className="h-4 w-4 accent-[#2272eb]"
                    />
                    <Building2 className="h-4 w-4 text-[#64748b]" />
                    <span className="text-[13px] font-bold text-[#0e1e3a]">{c.insurer}</span>
                  </label>
                  {fax ? (
                    <span className="text-[10px] font-semibold text-[#64748b]">FAX {fax.fax}</span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-600">
                      <AlertTriangle className="h-3 w-3" /> 팩스번호 미등록
                    </span>
                  )}
                </div>

                {on ? (
                  <div className="mt-2 flex flex-wrap gap-1.5 pl-6">
                    {plan.faxableIndexes.length === 0 ? (
                      <span className="text-[11px] text-[#64748b]">보낼 수 있는 서류가 없습니다 (증권·약관은 제외).</span>
                    ) : (
                      plan.faxableIndexes.map((i) => {
                        const picked = (fileSel[c.insurer] ?? new Set()).has(i)
                        return (
                          <button
                            key={i}
                            type="button"
                            onClick={() => toggleFile(c.insurer, i)}
                            className={[
                              'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                              picked
                                ? 'border-[#2272eb] bg-[#2272eb] text-white'
                                : 'border-[#e2e8f0] bg-white text-[#475569]'
                            ].join(' ')}
                          >
                            <FileText className="h-3 w-3" />
                            {plan.fileDocTypes[i]} · {truncate(fileNames[i], 14)}
                          </button>
                        )
                      })
                    )}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}

      {/* 상태 결과 */}
      {statuses ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {statuses.map((s, i) => (
            <span
              key={i}
              className={[
                'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold',
                s.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'
              ].join(' ')}
            >
              {s.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              {s.insurer} {s.ok ? '접수됨' : s.error ?? '실패'}
            </span>
          ))}
        </div>
      ) : null}

      {notConfigured ? <NotConfiguredCard /> : null}

      {!noCompanies ? (
        <>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="접수 메모(선택) — 예: 통원 3회분, 골절 부위 좌측 손목"
            className="mt-3 w-full rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5 text-[12px] leading-5 text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]"
          />

          {/* 발송 전 용량 사전 검사 */}
          {measuring ? (
            <p className="mt-2 text-[11px] text-[#64748b]">발송 서류 용량 확인 중…</p>
          ) : capacity.overLimit ? (
            <div className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[11px] leading-5 text-rose-700">
              <div className="mb-1 flex items-center gap-1.5 text-[12px] font-extrabold">
                <AlertTriangle className="h-3.5 w-3.5" /> 발송 서류 용량이 큽니다 — {formatB64Mb(capacity.totalB64)} / 최대{' '}
                {formatB64Mb(MAX_TOTAL_B64)}
              </div>
              <p>큰 서류를 빼거나, 위 회사별 서류 칩을 눌러 체크를 해제하세요.</p>
              <ul className="mt-1.5 space-y-1">
                {capacity.largest.slice(0, 5).map((item) => (
                  <li
                    key={item.index ?? item.name}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white/80 px-2 py-1"
                  >
                    <span className="truncate">
                      {item.name} · {formatB64Mb(item.b64)}
                      {item.b64 > MAX_TOTAL_B64 / 2 ? ' (큼)' : ''}
                    </span>
                    {typeof item.index === 'number' ? (
                      <button
                        type="button"
                        onClick={() => excludeFileEverywhere(item.index as number)}
                        className="shrink-0 rounded-full border border-rose-300 bg-white px-2 py-0.5 text-[10px] font-bold text-rose-600"
                      >
                        빼기
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : usedIndexes.length > 0 ? (
            <p className="mt-2 text-[11px] text-[#64748b]">
              발송 서류 {usedIndexes.length}개 · 약 {formatB64Mb(capacity.totalB64)} / 최대 {formatB64Mb(MAX_TOTAL_B64)}
              {measuring ? ' · 용량 확인 중…' : ''}
            </p>
          ) : null}
          {measureErrors.length > 0 ? (
            <div className="mt-2 text-[11px] font-medium text-rose-600">{measureErrors[0]}</div>
          ) : null}

          <label className="mt-2 flex items-start gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[12px] leading-5 text-[#334155]">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#2272eb]" />
            <span>
              고객에게 <b className="text-[#0e1e3a]">청구 위임을 확인</b>받았으며, 위 서류를 선택한 보험사에 팩스로 접수하는 데 동의합니다.
              <span className="mt-0.5 block text-[11px] text-[#64748b]">민감 정보가 포함된 서류입니다 — 회사·서류가 맞는지 한 번 더 확인하세요.</span>
            </span>
          </label>

          <button
            type="button"
            onClick={() => void onSend()}
            disabled={!canSend}
            className={[
              'mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-[13px] font-extrabold transition',
              canSend ? 'bg-[#2272eb] text-white hover:brightness-125' : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
            ].join(' ')}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
            {sending ? '팩스 접수 중…' : `팩스 동시 접수 (${targets.filter((t) => t.fileIndexes.length > 0).length}개사)`}
          </button>
          {estPages > 0 ? (
            <p className="mt-1.5 text-center text-[11px] font-semibold text-[#475569]">
              이번 발송 약 {estPages}장 · {formatWon(faxCost(estPages))} (내 팩스 사용료로 정산)
            </p>
          ) : null}
          {sendMsg ? <div className="mt-2 text-[12px] font-medium text-rose-600">{sendMsg}</div> : null}
          {warnMsg ? <div className="mt-2 text-[11px] font-medium text-amber-700">{warnMsg}</div> : null}
          {!configured ? (
            <p className="mt-2 text-[11px] text-amber-600">※ 자동청구 스키마가 아직 적용되지 않았습니다(설정 전). 접수는 설정 완료 후 실제 발송됩니다.</p>
          ) : null}
        </>
      ) : null}

      {/* 내 팩스 접수 이력 · 실패 재시도 */}
      <div className="mt-4 rounded-xl border border-[#e2e8f0] bg-white p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-[12px] font-extrabold text-[#0e1e3a]">
            <History className="h-3.5 w-3.5 text-[#1b64da]" /> 내 팩스 접수 이력
          </h4>
          <button
            type="button"
            onClick={refreshHistory}
            disabled={historyLoading}
            className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2 py-1 text-[10px] font-bold text-[#475569] disabled:opacity-50"
          >
            <RefreshCw className={historyLoading ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} /> 새로고침
          </button>
        </div>
        {!historyConfigured ? (
          <p className="text-[11px] text-amber-600">자동청구 스키마가 적용되면 이력이 표시됩니다.</p>
        ) : historyErr ? (
          <p className="text-[11px] text-rose-600">{historyErr}</p>
        ) : history.length === 0 ? (
          <p className="text-[11px] text-[#64748b]">아직 팩스 접수 이력이 없습니다.</p>
        ) : (
          <div className="space-y-2">
            {history.map((sub) => {
              const hasFailed = sub.targets.some((t) => t.status === 'failed')
              const createdMs = new Date(sub.createdAt).getTime()
              const staleQueued =
                Number.isFinite(createdMs) &&
                Date.now() - createdMs > 2 * 60 * 1000 &&
                sub.targets.some((t) => t.status === 'queued' || t.status === 'sending')
              const canRetry = hasFailed || staleQueued
              const retrying = retryingId === sub.id
              return (
                <div key={sub.id} className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 text-[12px] font-bold text-[#0e1e3a]">
                      <span className="truncate">{sub.customerName || '고객 미지정'}</span>
                      <span className="ml-1.5 text-[10px] font-medium text-[#64748b]">{formatHistoryDate(sub.createdAt)}</span>
                    </div>
                    {canRetry ? (
                      <button
                        type="button"
                        onClick={() => void onRetry(sub.id)}
                        disabled={retrying || retryingId !== null}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#2272eb] px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50"
                      >
                        {retrying ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                        {retrying ? '재시도 중…' : '재시도'}
                      </button>
                    ) : null}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {sub.targets.length === 0 ? (
                      <span className="text-[10px] text-[#64748b]">접수 대상 정보 없음</span>
                    ) : (
                      sub.targets.map((t) => (
                        <span
                          key={t.id}
                          className={[
                            'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold',
                            TARGET_STATUS_CLASS[t.status]
                          ].join(' ')}
                        >
                          {t.insurer} · {TARGET_STATUS_LABEL[t.status]}
                          {t.status === 'failed' && t.error ? ` (${t.error})` : ''}
                        </span>
                      ))
                    )}
                  </div>
                  {retryMsgs[sub.id] ? (
                    <p className="mt-1 text-[10px] font-medium text-amber-700">{retryMsgs[sub.id]}</p>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {admin ? <InsurerFaxManagerCard list={faxList} onChanged={refreshFax} /> : null}
    </div>
  )
}

function NotConfiguredCard(): JSX.Element {
  return (
    <div className="mt-3 rounded-xl border border-[#fcd34d] bg-amber-50 p-3 text-[12px] leading-5 text-amber-800">
      <div className="mb-1 flex items-center gap-1.5 font-extrabold">
        <AlertTriangle className="h-4 w-4" /> 자동청구(팩스) 설정 전입니다
      </div>
      실제 발송을 위해 필요한 항목: ① 솔라피 팩스 발신번호·API 키 등록, ② 보험사별 청구 팩스번호 입력(아래 관리),
      ③ 자동청구 스키마·엣지 함수 배포. 설정 완료 전까지 접수 내용은 저장되지만 실제 전송은 되지 않습니다.
    </div>
  )
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s
}

function formatHistoryDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  try {
    return d.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch {
    return iso
  }
}
