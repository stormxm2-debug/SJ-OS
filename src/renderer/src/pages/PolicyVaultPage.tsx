import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Upload, Search, Loader2, AlertTriangle, Trash2, ExternalLink, ShieldCheck, FolderOpen, Copy, Check, Users, X, UserCheck, Printer } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole, isBackOffice } from '@renderer/navigation/roleAccess'
import { listCustomers, filterCustomers } from '@renderer/services/commercial/customerService'
import { listSalesStaff } from '@renderer/services/commercial/leadService'
import type { CustomerRecord } from '@shared/commercial/models'
import { Sparkles } from 'lucide-react'
import { listPolicies, policyUrl, deletePolicy, analyzePolicyExemptions, noticeMessageFor, extractPolicy, commitExtractedPolicy, reregisterAllAlerts, type PolicyDoc, type PolicyExtraction } from '@renderer/services/commercial/policyVaultService'
import { BellRing } from 'lucide-react'
import LifePolicyPanel from '@renderer/components/policy/LifePolicyPanel'
import { pushLocalNotification } from '@renderer/services/notifications/localNotify'

/** 지금 이 기기에서 알림이 어떻게 뜨는지 즉시 확인(토스트 + OS 알림). */
function sendTestAlert(): void {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission()
  } catch {
    /* 권한 요청 실패해도 토스트는 뜬다 */
  }
  pushLocalNotification({
    title: '🔔 테스트 알림 — 면책 종료 · 보장 시작',
    body: '알림이 이렇게 떠요. 실제로는 면책·감액(100%) 종료일에 담당 FC에게 자동으로 뜹니다.',
    target: 'exemptions'
  })
}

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
  const [reRunning, setReRunning] = useState(false)

  const reregisterAll = async (): Promise<void> => {
    if (reRunning) return
    setError(undefined)
    setReRunning(true)
    setNote('기존 증권 알림을 다시 등록하는 중… (0건)')
    const res = await reregisterAllAlerts((done, total) => setNote(`기존 증권 알림을 다시 등록하는 중… (${done}/${total}건)`))
    setReRunning(false)
    if (!res.ok) {
      setNote(undefined)
      setError(res.error ?? '재등록에 실패했습니다.')
      return
    }
    setNote(`완료 — 기존 증권 ${res.registered}건의 면책·감액(100%) 알림을 담당 FC 앞으로 다시 등록했어요.`)
  }

  const copyNotice = useCallback(async (p: PolicyDoc): Promise<void> => {
    try {
      await navigator.clipboard.writeText(noticeMessageFor(p))
      setNoticeCopied(p.id)
      window.setTimeout(() => setNoticeCopied((c) => (c === p.id ? null : c)), 1500)
    } catch {
      /* 클립보드 차단 시 무시 */
    }
  }, [])

  // 처음 한 번만 '불러오는 중'을 보여 준다. 업로드·삭제 뒤 새로고침은 목록을 지우지 않고 조용히 바꾼다
  // (예전에는 증권 한 건 올릴 때마다 수백 장을 지웠다 다시 그려 화면이 멈췄다).
  const load = useCallback(async (): Promise<void> => {
    setPolicies(await listPolicies())
    setLoading(false)
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  // 한 번에 그리는 고객 수 — 증권이 수백 건이면 전부 그리는 데 몇 초씩 걸려서, 일부만 그리고 내려가면 더 그린다.
  const PAGE = 20
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(PAGE)
  const moreRef = useRef<HTMLDivElement | null>(null)

  const groups = useMemo(() => {
    const m = new Map<string, { name: string; items: PolicyDoc[] }>()
    for (const p of policies) {
      const g = m.get(p.customerId) ?? { name: p.customerName || '(고객)', items: [] }
      g.items.push(p)
      m.set(p.customerId, g)
    }
    return [...m.entries()].map(([customerId, g]) => ({ customerId, ...g }))
  }, [policies])

  // 이름·보험사·상품으로 찾기 — 검색어는 한 박자 늦게 반영해 타이핑이 끊기지 않게 (2026-12-21)
  const deferredQuery = useDeferredValue(query)
  const filtered = useMemo(() => {
    const q = deferredQuery.replace(/\s/g, '').toLowerCase()
    if (!q) return groups
    const hit = (v?: string | null): boolean => (v ?? '').replace(/\s/g, '').toLowerCase().includes(q)
    return groups
      .map((g) => (hit(g.name) ? g : { ...g, items: g.items.filter((p) => hit(p.insurer) || hit(p.product)) }))
      .filter((g) => g.items.length > 0)
  }, [groups, deferredQuery])
  const visible = useMemo(() => filtered.slice(0, shown), [filtered, shown])
  useEffect(() => setShown(PAGE), [deferredQuery])
  // 목록 끝이 화면에 들어오면 다음 묶음을 자동으로 더 그린다
  useEffect(() => {
    const el = moreRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setShown((n) => n + PAGE)
    }, { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  }, [visible.length, filtered.length])

  const open = useCallback(async (p: PolicyDoc): Promise<void> => {
    const url = await policyUrl(p.filePath)
    if (url) window.open(url, '_blank', 'noopener,noreferrer')
    else setError('파일을 여는 데 실패했습니다. 다시 시도해 주세요.')
  }, [])
  const remove = useCallback(
    async (p: PolicyDoc): Promise<void> => {
      if (!canManage) return
      setBusyId(p.id)
      const res = await deletePolicy(p.id, p.filePath)
      setBusyId(null)
      if (!res.ok) setError(res.error)
      else void load()
    },
    [canManage, load]
  )
  const analyze = useCallback(
    async (p: PolicyDoc): Promise<void> => {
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
    },
    [canManage, load]
  )

  return (
    <div className="space-y-4">
      {canManage ? <UploadPanel onUploaded={load} onError={setError} /> : null}
      {/* 생명보험사는 증권 PDF가 없다 — 보장분석표나 직접 입력으로 면책 알람만 건다 */}
      {canManage ? <LifePolicyPanel /> : null}

      <Card
        title={canManage ? '증권 보관함 (전체)' : '내 고객 증권'}
        icon={<FolderOpen className="h-4 w-4 text-indigo-600" />}
      >
        {!canManage ? (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] text-slate-500">총무가 올린 내 고객의 증권입니다. 눌러서 열람·다운로드하세요.</p>
            <button
              type="button"
              onClick={sendTestAlert}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[12px] font-bold text-[#b0821f] hover:bg-amber-100"
            >
              <BellRing className="h-3.5 w-3.5" /> 테스트 알림
            </button>
          </div>
        ) : (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">이미 올린 증권의 면책·감액(100%) 알림을 담당 FC 앞으로 한 번에 다시 등록합니다.</p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={sendTestAlert}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[12px] font-bold text-[#b0821f] hover:bg-amber-100"
              >
                <BellRing className="h-3.5 w-3.5" /> 테스트 알림
              </button>
              <button
                type="button"
                onClick={() => void reregisterAll()}
                disabled={reRunning}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-[12px] font-bold text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
              >
                {reRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BellRing className="h-3.5 w-3.5" />} 기존 증권 알림 재등록
              </button>
            </div>
          </div>
        )}
        {error ? (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </div>
        ) : null}
        {note ? (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[12px] text-indigo-700">
            {analyzingId || reRunning ? <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" /> : <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />} {note}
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
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5">
                <Search className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="고객 이름·보험사·상품으로 찾기"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8]"
                />
                {query ? (
                  <button type="button" onClick={() => setQuery('')} aria-label="검색어 지우기" className="shrink-0 text-[#64748b] hover:text-[#0e1e3a]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <span className="shrink-0 text-[11px] font-semibold text-[#64748b]">
                고객 {filtered.length}명 · 증권 {filtered.reduce((n, g) => n + g.items.length, 0)}건
              </span>
            </div>
            {filtered.length === 0 ? <div className="rounded-xl border border-dashed border-[#cbd5e1] py-6 text-center text-[12px] text-[#64748b]">찾는 증권이 없습니다.</div> : null}
            {visible.map((g) => (
              <div key={g.customerId} className="rounded-[20px] border border-[#e2e8f0] bg-white p-3.5 text-[#0e1e3a]">
                <div className="mb-1.5 flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#0e1e3a]" />
                  <span className="text-[17px] font-extrabold text-[#0e1e3a]">{g.name}</span>
                  <span className="text-[14px] font-extrabold text-[#2272eb]">{g.items.length}건</span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {g.items.map((p) => (
                    <PolicyCard
                      key={p.id}
                      p={p}
                      canManage={canManage}
                      analyzing={analyzingId === p.id}
                      busy={busyId === p.id}
                      copied={noticeCopied === p.id}
                      onOpen={open}
                      onAnalyze={analyze}
                      onRemove={remove}
                      onCopy={copyNotice}
                    />
                  ))}
                </div>
              </div>
            ))}
            {visible.length < filtered.length ? (
              <div ref={moreRef} className="flex justify-center py-2">
                <button
                  type="button"
                  onClick={() => setShown((n) => n + PAGE)}
                  className="rounded-lg border border-[#cbd5e1] bg-white px-4 py-2 text-[12px] font-bold text-[#0e1e3a] hover:bg-[#f1f5f9]"
                >
                  더 보기 ({visible.length}/{filtered.length}명)
                </button>
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  )
}

type UploadResult = { key: string; file: string; name?: string; insurer?: string | null; count?: number; ok: boolean; error?: string }
type Pending = { key: string; file: File; ex: PolicyExtraction; fcId: string; fcName: string }
type Task = { key: string; fileName: string; stage: string }

const rid = (): string => (crypto as { randomUUID?: () => string }).randomUUID?.() ?? `${Date.now()}-${Math.random()}`
const normName = (s?: string | null): string => (s || '').replace(/\s/g, '')
const isPdf = (f: File): boolean => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')

/** PDF를 숨은 iframe으로 열어 인쇄 대화상자를 띄운다(브라우저는 완전 무인 인쇄 불가). */
function printPdf(file: File): void {
  try {
    const url = URL.createObjectURL(file)
    const frame = document.createElement('iframe')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;'
    frame.src = url
    frame.onload = (): void => {
      try {
        frame.contentWindow?.focus()
        frame.contentWindow?.print()
      } catch {
        /* 인쇄 차단 시 무시 */
      }
      window.setTimeout(() => {
        try {
          URL.revokeObjectURL(url)
          frame.remove()
        } catch {
          /* ignore */
        }
      }, 60000)
    }
    document.body.appendChild(frame)
  } catch {
    /* 인쇄 실패해도 업로드는 진행 */
  }
}

/**
 * 총무·관리자용 자동 업로드 패널.
 * 담당 FC만 고르고 증권 PDF를 끌어다 놓거나 선택하면, AI가 피보험자/계약자명으로
 * '누구 고객인지' 찾아 보험사·날짜·면책·부담보까지 자동 정리한다(못 찾으면 그 건만 수동 선택).
 * 올리는 즉시 다음 증권을 바로 올릴 수 있고(뒤에서 병렬 처리), 업로드 시 자동 인쇄를 켤 수 있다.
 */
// 증권 판독은 AI(Claude) 호출이라 동시에 2건 이상 보내면 과부하/동시요청 제한으로
// 하나가 실패한다(2개 올릴 때 1개만 등록되던 원인). 한 건씩 순서대로 처리한다.
// 대기줄은 그대로라 여러 개를 한꺼번에 올려도 자동으로 줄 서서 차례로 등록된다.
const MAX_CONCURRENT = 1

function UploadPanel({ onUploaded, onError }: { onUploaded: () => void; onError: (e?: string) => void }): JSX.Element {
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [fcId, setFcId] = useState('')
  const [kind, setKind] = useState<'ours' | 'existing'>('ours')
  const [autoPrint, setAutoPrint] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [tasks, setTasks] = useState<Task[]>([])
  const [results, setResults] = useState<UploadResult[]>([])
  const [pending, setPending] = useState<Pending[]>([])
  const [resolvingKey, setResolvingKey] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // 활동 중인 영업 직원 (비활동 직원은 FC 선택에서 뺀다 — 2026-12-08)
  const [activeIds, setActiveIds] = useState<Set<string> | null>(null)
  useEffect(() => {
    void (async () => {
      const [res, staff] = await Promise.all([listCustomers(), listSalesStaff()])
      setCustomers(res.customers ?? [])
      if (staff.length > 0) setActiveIds(new Set(staff.map((s) => s.id)))
    })()
  }, [])

  // 고객을 가진 활동 FC 목록(이름순).
  const fcs = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of customers) if (c.ownerStaffId && c.ownerStaffName) m.set(c.ownerStaffId, c.ownerStaffName)
    return [...m.entries()]
      .filter(([id]) => !activeIds || activeIds.has(id))
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  }, [customers, activeIds])

  const fcName = useMemo(() => fcs.find((f) => f.id === fcId)?.name ?? '', [fcs, fcId])

  // 비동기 작업이 읽는 최신 값(연속 업로드 중 상태가 바뀌어도 안전).
  const stateRef = useRef({ autoPrint, kind, fcId, fcName, customers })
  stateRef.current = { autoPrint, kind, fcId, fcName, customers }

  // 동시 처리 제어(대기줄 + 실행 슬롯).
  const queueRef = useRef<File[]>([])
  const activeRef = useRef(0)

  const pushResult = (r: UploadResult): void => setResults((prev) => [r, ...prev].slice(0, 12))
  const setTaskStage = (key: string, stage: string): void => setTasks((prev) => prev.map((t) => (t.key === key ? { ...t, stage } : t)))

  // extraction → 이 FC 고객 중 이름(+생년월일) 일치 후보.
  const matchFor = (ex: PolicyExtraction): CustomerRecord[] => {
    const st = stateRef.current
    const mine = st.customers.filter((c) => c.ownerStaffId === st.fcId)
    const names = [ex.insuredName, ex.policyholderName].filter(Boolean).map((n) => normName(n))
    if (names.length === 0) return []
    let m = mine.filter((c) => names.includes(normName(c.name)))
    if (m.length > 1 && ex.birthDate) {
      const byBirth = m.filter((c) => c.birthDate && c.birthDate === ex.birthDate)
      if (byBirth.length >= 1) m = byBirth
    }
    return m
  }

  const runOne = async (file: File): Promise<void> => {
    const key = rid()
    setTasks((prev) => [...prev, { key, fileName: file.name, stage: '판독 준비 중…' }])
    try {
      if (stateRef.current.autoPrint) printPdf(file)
      const r = await extractPolicy(file, (s) => setTaskStage(key, s))
      if (!r.ok) {
        pushResult({ key: rid(), file: file.name, ok: false, error: r.error })
        return
      }
      const matches = matchFor(r.extraction)
      if (matches.length === 1) {
        setTaskStage(key, '저장 중…')
        const cm = await commitExtractedPolicy({ file, customerId: matches[0].id, extraction: r.extraction, kind: stateRef.current.kind }, (s) => setTaskStage(key, s))
        pushResult({ key: rid(), file: file.name, name: matches[0].name, insurer: r.extraction.insurer, count: cm.count, ok: cm.ok, error: cm.error })
        if (cm.ok) onUploaded()
      } else {
        const st = stateRef.current
        setPending((prev) => [...prev, { key: rid(), file, ex: r.extraction, fcId: st.fcId, fcName: st.fcName }])
      }
    } finally {
      setTasks((prev) => prev.filter((t) => t.key !== key))
    }
  }

  const pump = (): void => {
    while (activeRef.current < MAX_CONCURRENT && queueRef.current.length > 0) {
      const f = queueRef.current.shift() as File
      activeRef.current += 1
      void runOne(f).finally(() => {
        activeRef.current -= 1
        pump()
      })
    }
  }

  // 파일을 대기줄에 넣고 즉시 처리 시작(기다리지 않고 바로 다음 파일 추가 가능).
  const enqueue = (files: File[]): void => {
    if (!fcId) {
      onError('먼저 담당 FC를 선택하세요.')
      return
    }
    const pdfs = files.filter(isPdf)
    const skipped = files.length - pdfs.length
    onError(skipped > 0 ? `PDF가 아닌 파일 ${skipped}개는 제외했습니다.` : undefined)
    if (pdfs.length === 0) return
    queueRef.current.push(...pdfs)
    pump()
  }

  const resolvePending = async (item: Pending, cust: CustomerRecord): Promise<void> => {
    setResolvingKey(item.key)
    const cm = await commitExtractedPolicy({ file: item.file, customerId: cust.id, extraction: item.ex, kind: stateRef.current.kind })
    pushResult({ key: rid(), file: item.file.name, name: cust.name, insurer: item.ex.insurer, count: cm.count, ok: cm.ok, error: cm.error })
    setResolvingKey(null)
    if (cm.ok) {
      onUploaded()
      setPending((prev) => prev.filter((p) => p.key !== item.key))
    }
  }

  const openPicker = (): void => {
    if (!fcId) {
      onError('먼저 담당 FC를 선택하세요.')
      return
    }
    inputRef.current?.click()
  }

  return (
    <Card title="증권 자동 올리기 (총무)" icon={<Sparkles className="h-4 w-4 text-indigo-600" />}>
      <p className="text-[12px] text-slate-500">
        담당 FC만 고르고 증권 PDF를 올리면, <b className="text-slate-300">AI가 누구 고객인지 찾아</b> 보험사·가입일·면책·부담보까지 자동 정리합니다. 날짜 입력이 필요 없어요.
      </p>

      {/* 1) 담당 FC 선택 */}
      <div className="mt-3 rounded-xl border border-slate-800 bg-white p-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-slate-500">
          <Users className="h-3.5 w-3.5" /> 담당 FC
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3">
          <select value={fcId} onChange={(e) => setFcId(e.target.value)} className="w-full bg-transparent py-2.5 text-sm text-slate-100 focus:outline-none">
            <option value="">담당 FC 선택…</option>
            {fcs.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>

        {/* 2) 증권 구분 + 자동 인쇄 */}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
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
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-slate-300">
            <input type="checkbox" checked={autoPrint} onChange={(e) => setAutoPrint(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
            <Printer className="h-3.5 w-3.5 text-slate-500" /> 업로드 시 자동 인쇄
          </label>
        </div>
      </div>

      {/* 3) 드래그 앤 드롭 네모 칸 */}
      <div
        role="button"
        tabIndex={0}
        onClick={openPicker}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openPicker()
          }
        }}
        onDragOver={(e) => {
          e.preventDefault()
          if (fcId) setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          enqueue(Array.from(e.dataTransfer.files ?? []))
        }}
        className={[
          'mt-2 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-7 text-center transition',
          !fcId ? 'border-slate-700 opacity-60' : dragOver ? 'border-indigo-400 bg-indigo-50' : 'border-slate-700 bg-slate-950 hover:border-indigo-300 hover:bg-slate-950'
        ].join(' ')}
      >
        <span className="mb-1.5 flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
          <Upload className="h-5 w-5" />
        </span>
        <div className="text-[13px] font-bold text-slate-100">증권 PDF를 여기로 끌어다 놓거나 눌러서 선택</div>
        <div className="mt-0.5 text-[11px] text-slate-500">여러 장 한 번에 OK · 올리는 즉시 다음 증권을 바로 올릴 수 있어요 (기다림 없음)</div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          enqueue(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
      />
      {!fcId ? <p className="mt-1 text-[11px] text-slate-500">먼저 담당 FC를 선택하세요.</p> : null}

      {/* 진행 중(판독·저장) — 여러 건 동시 */}
      {tasks.length > 0 ? (
        <>
        <div className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
          <Check className="h-3.5 w-3.5" /> {tasks.length}건 처리 중 — 기다리지 말고 다음 증권을 바로 올리세요.
        </div>
        <div className="mt-1 space-y-1">
          {tasks.map((t) => (
            <div key={t.key} className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[12px] text-indigo-700">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              <span className="min-w-0 flex-1 truncate">
                <b>{t.fileName}</b> — {t.stage}
              </span>
            </div>
          ))}
        </div>
        </>
      ) : null}

      {/* 확인 필요 — 고객을 못 찾았거나 동명이인 */}
      {pending.map((item) => (
        <PendingPick
          key={item.key}
          item={item}
          customers={customers}
          busy={resolvingKey === item.key}
          onPick={(c) => void resolvePending(item, c)}
          onDismiss={() => setPending((prev) => prev.filter((p) => p.key !== item.key))}
        />
      ))}

      {/* 결과 로그 */}
      {results.length > 0 ? (
        <div className="mt-2 space-y-1">
          {results.map((r) => (
            <div
              key={r.key}
              className={['flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px]', r.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-700'].join(' ')}
            >
              {r.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
              <span className="min-w-0 flex-1">
                {r.ok ? (
                  <>
                    <b>{r.name}</b> — {r.insurer ? `${r.insurer} ` : ''}자동 정리 완료{r.count ? ` · 면책 ${r.count}건 등록` : ''}
                  </>
                ) : (
                  <>
                    <b>{r.file}</b> — {r.error}
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  )
}

/** 고객 자동 매칭 실패 건 — AI가 읽은 이름을 보여주고 FC 고객 중에서 직접 고르게 한다. */
function PendingPick({
  item,
  customers,
  busy,
  onPick,
  onDismiss
}: {
  item: Pending
  customers: CustomerRecord[]
  busy: boolean
  onPick: (c: CustomerRecord) => void
  onDismiss: () => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const mine = useMemo(() => customers.filter((c) => c.ownerStaffId === item.fcId), [customers, item.fcId])
  const readName = item.ex.insuredName || item.ex.policyholderName
  // 검색 전에는 AI가 읽은 이름·생년월일과 비슷한 고객만 후보로 (관계없는 실제 고객 목록을 띄우지 않는다)
  const results = useMemo(() => {
    if (query.trim()) return filterCustomers(mine, query, 'all').slice(0, 8)
    return mine.filter((c) => looksLike(c, readName, item.ex.birthDate)).slice(0, 5)
  }, [mine, query, readName, item.ex.birthDate])

  return (
    <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
      <div className="flex items-start gap-1.5">
        <UserCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#c6982f]" />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-bold text-[#b0821f]">
            누구 고객인지 확인해 주세요 — {item.fcName} FC
          </div>
          <div className="text-[11px] text-slate-500">
            파일 {item.file.name}
            {readName ? ` · AI가 읽은 이름: ${readName}` : ' · 증권에서 이름을 못 읽음'}
            {item.ex.birthDate ? ` (${item.ex.birthDate})` : ''}
            {item.ex.insurer ? ` · ${item.ex.insurer}` : ''}
          </div>
        </div>
        <button type="button" onClick={onDismiss} className="shrink-0 rounded-md p-1 text-slate-400 hover:text-rose-600" aria-label="건너뛰기">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {!query.trim() && results.length > 0 ? <p className="mt-2 text-[11px] font-semibold text-[#475569]">이름·생년월일이 비슷한 고객</p> : null}
      <div className="mt-2 flex items-center gap-2 rounded-lg border border-[#e2e8f0] bg-white px-3">
        <Search className="h-4 w-4 shrink-0 text-slate-500" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`${item.fcName} FC 고객 검색 (이름·전화)`}
          className="w-full py-2 text-sm text-[#0e1e3a] focus:outline-none"
        />
      </div>
      {results.length > 0 ? (
        <div className="mt-1 overflow-hidden rounded-lg border border-[#e2e8f0] bg-white">
          {results.map((c) => (
            <button
              key={c.id}
              type="button"
              disabled={busy}
              onClick={() => onPick(c)}
              className="flex w-full items-center gap-2 border-b border-[#eef1f6] px-3 py-2 text-left last:border-0 hover:bg-[#f8fafc] disabled:opacity-50"
            >
              <span className="text-[13px] font-semibold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
              <span className="text-[11px] text-[#64748b]">{maskPhone(c.phone)}</span>
              {c.birthDate ? <span className="text-[11px] text-[#64748b]">{c.birthDate}</span> : null}
            </button>
          ))}
        </div>
      ) : (
        <p className="mt-1 text-[11px] text-[#64748b]">
          {mine.length === 0 ? '이 FC에게 등록된 고객이 없습니다.' : query.trim() ? '검색 결과가 없습니다.' : '비슷한 이름의 고객이 없습니다 — 이름이나 전화번호로 검색해 고르세요.'}
        </p>
      )}
    </div>
  )
}

/** 전화번호 가운데 가리기 (010-****-1234). */
function maskPhone(phone?: string): string {
  const d = (phone ?? '').replace(/\D/g, '')
  if (d.length < 8) return ''
  return `${d.slice(0, 3)}-****-${d.slice(-4)}`
}

/** AI가 읽은 이름·생년월일과 비슷한 고객인지 (같은 생년월일, 또는 같은 성 + 이름 한 글자 이상 같음). */
function looksLike(c: CustomerRecord, readName?: string | null, birth?: string | null): boolean {
  const b = (birth ?? '').replace(/\D/g, '')
  const cb = (c.birthDate ?? '').replace(/\D/g, '')
  if (b.length >= 6 && cb.length >= 6 && (cb.endsWith(b.slice(-6)) || b.endsWith(cb.slice(-6)))) return true
  const r = (readName ?? '').replace(/\s/g, '')
  const n = (c.name ?? '').replace(/\s/g, '')
  if (r.length < 2 || n.length < 2) return false
  if (r[0] !== n[0]) return false
  return [...r.slice(1)].some((ch) => n.slice(1).includes(ch))
}

type NoticeGroup = { label: string; chips: string[]; tone: 'amber' | 'sky' | 'rose' }

/** 알릴의무 요약 문자열(파이프 구분)을 보기 좋은 구조로 분해. */
function parseNotice(summary: string): { start?: string; groups: NoticeGroup[] } {
  const seg = summary.split('|').map((s) => s.trim()).filter(Boolean)
  const startSeg = seg.find((s) => s.startsWith('보장개시일'))
  const start = startSeg ? startSeg.replace('보장개시일', '').trim() : undefined
  const pick = (prefix: string): string[] => {
    const s = seg.find((x) => x.startsWith(prefix))
    if (!s) return []
    return s
      .slice(prefix.length)
      .replace(/^[:：]\s*/, '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean)
  }
  const groups: NoticeGroup[] = []
  const my = pick('면책')
  if (my.length) groups.push({ label: '면책', chips: my, tone: 'amber' })
  const ga = pick('감액')
  if (ga.length) groups.push({ label: '감액', chips: ga, tone: 'sky' })
  const bu = pick('부담보')
  if (bu.length) groups.push({ label: '부담보', chips: bu, tone: 'rose' })
  return { start, groups }
}

const CHIP_TONE: Record<NoticeGroup['tone'], string> = {
  amber: 'border-[#fde68a] bg-[#fef3c7] text-[#92400e]',
  sky: 'border-[#bae6fd] bg-[#e0f2fe] text-[#075985]',
  rose: 'border-[#fecdd3] bg-[#ffe4e6] text-[#be123c]'
}

/** 라벨 + 값 작은 pill(날짜 등). */
function MetaPill({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-[#e2e8f0] bg-white px-1.5 py-0.5 text-[11.5px]">
      <span className="font-semibold text-[#64748b]">{label}</span>
      <span className="font-bold text-[#0e1e3a]">{value}</span>
    </span>
  )
}

/** 증권 1건 — 카드형(보험사·상품·날짜 pill + 알릴의무 구조화). */
const PolicyCard = memo(function PolicyCard({
  p,
  canManage,
  analyzing,
  busy,
  copied,
  onOpen,
  onAnalyze,
  onRemove,
  onCopy
}: {
  p: PolicyDoc
  canManage: boolean
  analyzing: boolean
  busy: boolean
  copied: boolean
  onOpen: (p: PolicyDoc) => void
  onAnalyze: (p: PolicyDoc) => void
  onRemove: (p: PolicyDoc) => void
  onCopy: (p: PolicyDoc) => void
}): JSX.Element {
  const notice = useMemo(() => (p.exemptionSummary ? parseNotice(p.exemptionSummary) : null), [p.exemptionSummary])

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] text-[#0e1e3a]">
      {/* 헤더 */}
      <div className="flex items-start gap-2 px-3 pt-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
          <FileText className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[15px] font-extrabold text-[#0e1e3a]">{p.insurer || '증권'}</span>
            <span
              className={[
                'rounded-full px-1.5 py-0.5 text-[9.5px] font-bold',
                p.policyKind === 'ours' ? 'bg-[#e8f3ff] text-[#1b64da]' : 'bg-[#f1f5f9] text-[#475569]'
              ].join(' ')}
            >
              {p.policyKind === 'ours' ? '자사' : '기존'}
            </span>
          </div>
          {p.product ? <div className="truncate text-[13px] text-[#475569]">{p.product}</div> : null}
          <div className="truncate text-[11px] text-[#64748b]">{p.fileName || '증권.pdf'}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onOpen(p)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[11px] font-bold text-white hover:opacity-90"
          >
            <ExternalLink className="h-3 w-3" /> 열기
          </button>
          {canManage ? (
            <button
              type="button"
              onClick={() => onAnalyze(p)}
              disabled={analyzing}
              title="AI가 증권을 읽어 면책기간을 담당 FC 앞으로 등록"
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1.5 text-[11px] font-bold text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
            >
              {analyzing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />} 분석
            </button>
          ) : null}
          {canManage ? (
            <button
              type="button"
              onClick={() => onRemove(p)}
              disabled={busy}
              className="inline-flex items-center rounded-lg border border-[#e2e8f0] bg-white p-1.5 text-[#64748b] hover:text-rose-600 disabled:opacity-50"
              aria-label="삭제"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            </button>
          ) : null}
        </div>
      </div>

      {/* 날짜 pill */}
      <div className="flex flex-wrap gap-1 px-3 pt-2">
        {p.policyDate ? <MetaPill label="가입" value={p.policyDate} /> : null}
        {p.exemptionEnd ? <MetaPill label="면책종료" value={p.exemptionEnd} /> : null}
        {p.renewalDate ? <MetaPill label="갱신" value={p.renewalDate} /> : null}
        {p.paidupDate ? <MetaPill label="완납" value={p.paidupDate} /> : null}
        {p.maturityDate ? <MetaPill label="만기" value={p.maturityDate} /> : null}
        <MetaPill label="등록" value={p.createdAt.slice(0, 10)} />
      </div>

      {/* 알릴의무 — 구조화 */}
      {notice ? (
        <div className="mx-3 mb-2.5 mt-2 rounded-xl border border-[#fde68a] bg-[#fffbeb] p-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-[10.5px] font-bold text-[#b0821f]">
              <ShieldCheck className="h-3.5 w-3.5" /> 알릴의무 (고객에게 안내)
            </span>
            <button
              type="button"
              onClick={() => onCopy(p)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#e6c877] bg-white px-2 py-1 text-[11px] font-bold text-[#b0821f] hover:bg-amber-50"
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {copied ? '복사됨' : '안내문 복사'}
            </button>
          </div>
          <div className="space-y-1.5">
            {notice.start ? (
              <div className="flex items-center gap-1.5 text-[12px]">
                <span className="w-12 shrink-0 text-[10.5px] font-bold text-slate-500">보장개시</span>
                <span className="font-semibold text-slate-100">{notice.start}</span>
              </div>
            ) : null}
            {notice.groups.map((g) => (
              <div key={g.label} className="flex items-start gap-1.5">
                <span className="mt-0.5 w-12 shrink-0 text-[10.5px] font-bold text-slate-500">{g.label}</span>
                <div className="flex min-w-0 flex-1 flex-wrap gap-1">
                  {g.chips.map((c, i) => (
                    <span key={`${g.label}-${i}`} className={['rounded-md border px-1.5 py-0.5 text-[11px] font-medium', CHIP_TONE[g.tone]].join(' ')}>
                      {c}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
})
