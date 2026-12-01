import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Upload, Search, Loader2, AlertTriangle, Trash2, ExternalLink, ShieldCheck, FolderOpen, Copy, Check } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole, isBackOffice } from '@renderer/navigation/roleAccess'
import { listCustomers, filterCustomers } from '@renderer/services/commercial/customerService'
import type { CustomerRecord } from '@shared/commercial/models'
import { Sparkles } from 'lucide-react'
import { listPolicies, uploadPolicy, policyUrl, deletePolicy, analyzePolicyExemptions, noticeMessageFor, type PolicyDoc } from '@renderer/services/commercial/policyVaultService'

/**
 * 고객 증권 보관함.
 * - 총무·대표·관리자: 고객을 골라 증권 PDF 업로드/삭제.
 * - FC: 자기 고객의 증권만 열람(다운로드).
 */
export default function PolicyVaultPage(): JSX.Element {
  const { session } = useSession()
  const canManage = isAdminRole(session.role) || isBackOffice(session.role)

  const [policies, setPolicies] = useState<PolicyDoc[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [analyzingId, setAnalyzingId] = useState<string | null>(null)
  const [note, setNote] = useState<string | undefined>()
  const [noticeCopied, setNoticeCopied] = useState<string | null>(null)

  const copyNotice = async (p: PolicyDoc): Promise<void> => {
    try {
      await navigator.clipboard.writeText(noticeMessageFor(p))
      setNoticeCopied(p.id)
      window.setTimeout(() => setNoticeCopied((c) => (c === p.id ? null : c)), 1500)
    } catch {
      /* 클립보드 차단 시 무시 */
    }
  }

  const load = async (): Promise<void> => {
    setLoading(true)
    setPolicies(await listPolicies())
    setLoading(false)
  }
  useEffect(() => {
    void load()
  }, [])

  const groups = useMemo(() => {
    const m = new Map<string, { name: string; items: PolicyDoc[] }>()
    for (const p of policies) {
      const g = m.get(p.customerId) ?? { name: p.customerName || '(고객)', items: [] }
      g.items.push(p)
      m.set(p.customerId, g)
    }
    return [...m.entries()].map(([customerId, g]) => ({ customerId, ...g }))
  }, [policies])

  const open = async (p: PolicyDoc): Promise<void> => {
    const url = await policyUrl(p.filePath)
    if (url) window.open(url, '_blank', 'noopener,noreferrer')
    else setError('파일을 여는 데 실패했습니다. 다시 시도해 주세요.')
  }
  const remove = async (p: PolicyDoc): Promise<void> => {
    if (!canManage) return
    setBusyId(p.id)
    const res = await deletePolicy(p.id, p.filePath)
    setBusyId(null)
    if (!res.ok) setError(res.error)
    else void load()
  }
  const analyze = async (p: PolicyDoc): Promise<void> => {
    if (!canManage) return
    setError(undefined)
    setAnalyzingId(p.id)
    setNote('AI가 증권을 읽는 중… (30초~1분)')
    const res = await analyzePolicyExemptions(p, (m) => setNote(m))
    setAnalyzingId(null)
    if (!res.ok) {
      setNote(undefined)
      setError(res.error)
      return
    }
    setNote(`${p.customerName}: 면책 ${res.count}건을 담당 FC 앞으로 등록했어요 — '면책기간 알람'에 자동 반영됩니다.`)
    void load()
  }

  return (
    <div className="space-y-4">
      {canManage ? <UploadPanel onUploaded={load} onError={setError} /> : null}

      <Card
        title={canManage ? '증권 보관함 (전체)' : '내 고객 증권'}
        icon={<FolderOpen className="h-4 w-4 text-indigo-600" />}
      >
        {!canManage ? (
          <p className="mb-2 text-[12px] text-slate-500">총무가 올린 내 고객의 증권입니다. 눌러서 열람·다운로드하세요.</p>
        ) : null}
        {error ? (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </div>
        ) : null}
        {note ? (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12px] text-indigo-700">
            {analyzingId ? <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" /> : <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />} {note}
          </div>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : groups.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700 py-8 text-center text-[12px] text-slate-500">
            {canManage ? '아직 올린 증권이 없습니다. 위에서 고객을 골라 업로드하세요.' : '아직 등록된 증권이 없습니다.'}
          </div>
        ) : (
          <div className="space-y-2.5">
            {groups.map((g) => (
              <div key={g.customerId} className="rounded-xl border border-slate-800 bg-white p-3">
                <div className="mb-1.5 flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#0e1e3a]" />
                  <span className="text-[13px] font-bold text-slate-100">{g.name}</span>
                  <span className="text-[11px] text-slate-500">· {g.items.length}건</span>
                </div>
                <div className="space-y-1.5">
                  {g.items.map((p) => (
                    <div key={p.id} className="rounded-lg border border-slate-200 bg-slate-950 px-2.5 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                      <FileText className="h-4 w-4 shrink-0 text-rose-600" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-semibold text-slate-100">
                          {p.insurer ? `${p.insurer} · ` : ''}{p.fileName || '증권.pdf'}
                        </div>
                        <div className="text-[10.5px] text-slate-500">
                          {p.product ? `${p.product} · ` : ''}{p.policyDate ? `가입 ${p.policyDate} · ` : ''}등록 {p.createdAt.slice(0, 10)}
                          {p.exemptionEnd ? ` · 면책~${p.exemptionEnd}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void open(p)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[11px] font-bold text-white hover:opacity-90"
                      >
                        <ExternalLink className="h-3 w-3" /> 열기
                      </button>
                      {canManage ? (
                        <button
                          type="button"
                          onClick={() => void analyze(p)}
                          disabled={analyzingId === p.id}
                          title="AI가 증권을 읽어 면책기간을 담당 FC 앞으로 등록"
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
                        >
                          {analyzingId === p.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />} 면책 분석
                        </button>
                      ) : null}
                      {canManage ? (
                        <button
                          type="button"
                          onClick={() => void remove(p)}
                          disabled={busyId === p.id}
                          className="inline-flex items-center rounded-lg border border-slate-300 bg-white p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-50"
                          aria-label="삭제"
                        >
                          {busyId === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                        </button>
                      ) : null}
                      </div>

                      {/* 알릴의무 요약 (보장개시일·면책·감액) + 고객 안내문 복붙 */}
                      {p.exemptionSummary ? (
                        <div className="mt-1.5 rounded-lg border border-amber-200 bg-amber-50/60 p-2">
                          <div className="flex items-start gap-1.5">
                            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#c6982f]" />
                            <div className="min-w-0 flex-1">
                              <div className="text-[10px] font-bold text-[#b0821f]">알릴의무 (고객에게 안내)</div>
                              <div className="whitespace-pre-wrap break-words text-[12px] leading-5 text-slate-100">{p.exemptionSummary}</div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void copyNotice(p)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#e6c877] bg-white px-2 py-1 text-[11px] font-bold text-[#b0821f] hover:bg-amber-50"
                            >
                              {noticeCopied === p.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {noticeCopied === p.id ? '복사됨' : '안내문 복사'}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}

/** 총무·관리자용 업로드 패널 — 고객 검색·선택 → PDF 업로드. */
function UploadPanel({ onUploaded, onError }: { onUploaded: () => void; onError: (e?: string) => void }): JSX.Element {
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<CustomerRecord | null>(null)
  const [insurer, setInsurer] = useState('')
  const [policyDate, setPolicyDate] = useState('')
  const [kind, setKind] = useState<'ours' | 'existing'>('ours')
  const [renewalDate, setRenewalDate] = useState('')
  const [paidupDate, setPaidupDate] = useState('')
  const [uploading, setUploading] = useState(false)
  const [done, setDone] = useState<string | undefined>()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void (async () => {
      const res = await listCustomers()
      setCustomers(res.customers ?? [])
    })()
  }, [])

  const results = useMemo(() => {
    if (!query.trim()) return []
    return filterCustomers(customers, query, 'all').slice(0, 8)
  }, [customers, query])

  const doUpload = async (files: File[]): Promise<void> => {
    if (!picked || files.length === 0) return
    setUploading(true)
    setDone(undefined)
    onError(undefined)
    let ok = 0
    for (const f of files) {
      const res = await uploadPolicy(picked.id, f, { insurer, policyDate, kind, renewalDate, paidupDate })
      if (res.ok) ok++
      else onError(res.error)
    }
    setUploading(false)
    if (ok > 0) {
      setDone(`${picked.name} 고객에게 증권 ${ok}건 업로드 완료.`)
      setInsurer('')
      setPolicyDate('')
      setRenewalDate('')
      setPaidupDate('')
      onUploaded()
    }
  }

  return (
    <Card title="증권 올리기 (총무)" icon={<Upload className="h-4 w-4 text-indigo-600" />}>
      <p className="text-[12px] text-slate-500">고객을 검색해 고른 뒤 증권 PDF를 올리면, 그 고객의 담당 FC가 자기 화면에서 열람합니다.</p>

      {/* 고객 검색/선택 */}
      {picked ? (
        <div className="mt-2 flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2">
          <ShieldCheck className="h-4 w-4 text-indigo-600" />
          <span className="text-[13px] font-bold text-slate-100">{picked.name}</span>
          <span className="text-[11px] text-slate-500">{picked.phone ?? ''} · 담당 {picked.ownerStaffName || '미지정'}</span>
          <button type="button" onClick={() => setPicked(null)} className="ml-auto text-[11px] font-semibold text-indigo-600 hover:underline">
            고객 바꾸기
          </button>
        </div>
      ) : (
        <div className="mt-2">
          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-white px-3">
            <Search className="h-4 w-4 shrink-0 text-slate-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="고객 이름 또는 전화번호 검색"
              className="w-full py-2.5 text-sm text-slate-100 focus:outline-none"
            />
          </div>
          {results.length > 0 ? (
            <div className="mt-1 overflow-hidden rounded-xl border border-slate-800 bg-white">
              {results.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setPicked(c)
                    setQuery('')
                  }}
                  className="flex w-full items-center gap-2 border-b border-slate-100 px-3 py-2 text-left last:border-0 hover:bg-slate-950"
                >
                  <span className="text-[13px] font-semibold text-slate-100">{c.name}</span>
                  <span className="text-[11px] text-slate-500">{c.phone ?? ''}</span>
                  <span className="ml-auto text-[11px] text-slate-400">담당 {c.ownerStaffName || '미지정'}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}

      {/* 메타 + 업로드 */}
      {picked ? (
        <div className="mt-2 space-y-2">
          {/* 자사/기존 구분 — 소개 엔진은 '자사'만 대상 */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500">증권 구분</span>
            <button
              type="button"
              onClick={() => setKind('ours')}
              className={['rounded-full px-3 py-1.5 text-[12px] font-semibold transition', kind === 'ours' ? 'bg-indigo-50 text-indigo-700 ring-2 ring-indigo-400' : 'border border-slate-800 bg-white text-slate-400'].join(' ')}
            >
              자사 (우리가 체결)
            </button>
            <button
              type="button"
              onClick={() => setKind('existing')}
              className={['rounded-full px-3 py-1.5 text-[12px] font-semibold transition', kind === 'existing' ? 'bg-indigo-50 text-indigo-700 ring-2 ring-indigo-400' : 'border border-slate-800 bg-white text-slate-400'].join(' ')}
            >
              기존 (타사)
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={insurer}
              onChange={(e) => setInsurer(e.target.value)}
              placeholder="보험사 (선택, 예: DB손해보험)"
              className="w-full rounded-xl border border-slate-800 bg-white px-3 py-2.5 text-sm text-slate-100 focus:outline-none"
            />
            <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-white px-3">
              <span className="whitespace-nowrap text-[11px] text-slate-500">가입일</span>
              <input
                type="date"
                value={policyDate}
                onChange={(e) => setPolicyDate(e.target.value)}
                className="w-full py-2.5 text-sm text-slate-100 focus:outline-none"
              />
            </div>
          </div>
          {kind === 'ours' ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-white px-3">
                <span className="whitespace-nowrap text-[11px] text-slate-500">갱신 시작일</span>
                <input type="date" value={renewalDate} onChange={(e) => setRenewalDate(e.target.value)} className="w-full py-2.5 text-sm text-slate-100 focus:outline-none" />
              </div>
              <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-white px-3">
                <span className="whitespace-nowrap text-[11px] text-slate-500">납입만료일</span>
                <input type="date" value={paidupDate} onChange={(e) => setPaidupDate(e.target.value)} className="w-full py-2.5 text-sm text-slate-100 focus:outline-none" />
              </div>
            </div>
          ) : null}
          {kind === 'ours' ? (
            <p className="text-[11px] text-slate-500">자사 증권은 가입일·갱신 시작일·완납일을 넣으면 <b className="text-slate-300">소개 보드</b>에 소개 타이밍이 자동으로 뜹니다.</p>
          ) : null}
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0e1e3a] px-4 py-2.5 text-[13px] font-bold text-white hover:opacity-90 disabled:opacity-60"
          >
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} 증권 PDF 올리기
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              void doUpload(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
          {done ? <p className="text-[12px] font-semibold text-emerald-700">{done}</p> : null}
        </div>
      ) : null}
    </Card>
  )
}
