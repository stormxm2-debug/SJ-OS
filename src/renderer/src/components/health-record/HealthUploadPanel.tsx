import { useEffect, useMemo, useState } from 'react'
import { FileUp, Loader2, Trash2, ChevronDown, ChevronRight, FileText, ExternalLink, UploadCloud, X, Lock } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useSession } from '@renderer/navigation/SessionContext'
import { pdfLockState, unlockPdf, UNLOCK_MAX_PAGES } from '@renderer/services/files/pdfUnlock'
import { signedUrlsFor } from '@renderer/services/commercial/customerFilesStorage'
import { extractUpload } from '@renderer/services/health-record/healthUploadAiService'
import {
  UPLOAD_KINDS,
  deleteHealthUpload,
  listHealthUploads,
  saveHealthUpload,
  type HealthUpload,
  type UploadKind
} from '@renderer/services/health-record/healthUploadService'

/**
 * 건강기록 '자료 직접 올리기' — API 조회가 안 될 때, 고객이 건강보험·심평원 앱에서 받은
 * PDF·캡처를 올려 바로 열어 본다. 고객별로 목록에 남고 30일 만료 정책을 따른다.
 */

/**
 * 자료 받는 곳 — 공식 기관 홈페이지 첫 화면으로 연결한다(하위 메뉴 주소는 기관 개편 때 자주 바뀌어
 * 깨질 수 있으므로). 들어가서 누를 메뉴 경로를 함께 보여준다.
 */
const SOURCES: { title: string; short: string; what: string; url: string; path: string; app?: string }[] = [
  {
    title: '건강보험심사평가원',
    short: '심평원',
    what: '내가 먹는 약 · 내 진료정보 열람',
    url: 'https://www.hira.or.kr',
    path: '로그인(간편인증) → 내가 먹는 약 한눈에 / 내 진료정보 열람 → 조회 → PDF 저장·화면 캡처',
    app: '건강e음'
  },
  {
    title: '국민건강보험공단',
    short: '건강보험공단',
    what: '진료받은 내용 · 건강검진 결과',
    url: 'https://www.nhis.or.kr',
    path: '로그인(간편인증) → 건강iN → 진료 및 건강검진 → 진료받은 내용 / 건강검진결과 → PDF 저장·출력',
    app: 'The건강보험'
  }
]

const playSearch = (q: string): string => `https://play.google.com/store/search?q=${encodeURIComponent(q)}&c=apps`

const inputCls = 'w-full rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[13px] text-[#0e1e3a] outline-none focus:border-[#2e4a74]'

export default function HealthUploadPanel({ customers, onAnalyzed }: { customers: CustomerRecord[]; onAnalyzed?: (uploadId: string) => void }): JSX.Element {
  const { session } = useSession()
  const [open, setOpen] = useState(false)
  const [customerId, setCustomerId] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [kind, setKind] = useState<UploadKind>('medical-history')
  const [memo, setMemo] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [items, setItems] = useState<HealthUpload[]>([])
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  const [viewId, setViewId] = useState<string | null>(null)
  const [analyzingId, setAnalyzingId] = useState<string | null>(null)

  const [dragging, setDragging] = useState(false)
  // 비밀번호 걸린 PDF — 풀기 전에는 AI가 읽지 못하므로 올리기 전에 이 기기에서 푼다
  const fileKey = (f: File): string => `${f.name}|${f.size}|${f.lastModified}`
  const [locked, setLocked] = useState<Set<string>>(new Set())
  const [pw, setPw] = useState<Record<string, string>>({})
  const [unlocking, setUnlocking] = useState<string | null>(null)

  const checkLocks = (list: File[]): void => {
    for (const f of list) {
      if (!(f.type === 'application/pdf' || /\.pdf$/i.test(f.name))) continue
      void pdfLockState(f).then((st) => {
        if (st === 'locked') setLocked((prev) => new Set(prev).add(fileKey(f)))
      })
    }
  }

  const unlock = async (f: File): Promise<void> => {
    const key = fileKey(f)
    const password = (pw[key] ?? '').trim()
    if (!password) return setMsg({ ok: false, text: 'PDF 비밀번호를 입력해 주세요. (보통 고객 생년월일입니다)' })
    setUnlocking(key)
    const res = await unlockPdf(f, password)
    setUnlocking(null)
    if (!res.ok) {
      return setMsg({ ok: false, text: res.reason === 'wrong-password' ? '비밀번호가 맞지 않습니다. 고객 생년월일(6자리 또는 8자리)을 다시 확인해 주세요.' : '이 PDF를 열지 못했습니다. 화면 캡처(사진)로 올려 주세요.' })
    }
    setFiles((prev) => prev.map((x) => (fileKey(x) === key ? res.file : x)))
    setLocked((prev) => {
      const next = new Set(prev)
      next.delete(key)
      return next
    })
    setPw((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    setMsg({ ok: true, text: `${f.name} 잠금을 풀었습니다.${res.totalPages > res.pages ? ` (앞 ${UNLOCK_MAX_PAGES}쪽만 담았습니다)` : ''}` })
  }

  /** 고른(끌어다 놓은) 파일을 목록에 더한다 — 여러 번 골라도 쌓이고, 같은 파일은 한 번만. PDF·사진만 받는다. */
  const addFiles = (list: FileList | File[] | null): void => {
    const picked = Array.from(list ?? [])
    if (picked.length === 0) return
    const ok = picked.filter((f) => f.type === 'application/pdf' || f.type.startsWith('image/') || /\.(pdf|jpe?g|png|gif|webp|heic)$/i.test(f.name))
    const rejected = picked.length - ok.length
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}|${f.size}|${f.lastModified}`))
      return [...prev, ...ok.filter((f) => !seen.has(`${f.name}|${f.size}|${f.lastModified}`))]
    })
    setMsg(rejected > 0 ? { ok: false, text: `PDF·사진만 올릴 수 있어 ${rejected}개는 뺐습니다.` } : null)
    if (ok.length > 0) setOpen(true) // 고객 이름·종류 칸이 바로 보이게 펼친다
    checkLocks(ok)
  }

  const reload = async (): Promise<void> => setItems(await listHealthUploads())
  useEffect(() => {
    if (open) void reload()
  }, [open])

  const viewing = items.find((i) => i.id === viewId)
  useEffect(() => {
    if (!viewing || viewing.files.length === 0) return
    let active = true
    void signedUrlsFor(viewing.files).then((m) => active && setUrls(m))
    return () => {
      active = false
    }
  }, [viewing])

  const sorted = useMemo(() => [...customers].sort((a, b) => a.name.localeCompare(b.name, 'ko')), [customers])

  const save = async (): Promise<void> => {
    if (!customerName.trim()) return setMsg({ ok: false, text: '고객을 고르거나 이름을 입력해 주세요.' })
    if (files.length === 0) return setMsg({ ok: false, text: '올릴 파일(PDF·사진)을 골라 주세요.' })
    if (files.some((f) => locked.has(fileKey(f)))) return setMsg({ ok: false, text: '비밀번호 걸린 PDF가 있습니다. 파일 옆에 비밀번호를 넣고 [잠금 풀기]를 누른 뒤 올려 주세요.' })
    setBusy(true)
    setMsg(null)
    const res = await saveHealthUpload({ customerId: customerId || undefined, customerName, kind, memo, files })
    setBusy(false)
    if (!res.ok) return setMsg({ ok: false, text: res.error ?? '저장에 실패했습니다.' })
    setMsg({ ok: true, text: `저장했습니다.${res.failed.length ? ` (실패: ${res.failed.join(', ')})` : ''}` })
    setFiles([])
    setMemo('')
    await reload()
  }

  const remove = async (u: HealthUpload): Promise<void> => {
    if (!window.confirm(`${u.customerName}님 자료(${u.files.length}개)를 삭제할까요?`)) return
    const res = await deleteHealthUpload(u)
    if (!res.ok) setMsg({ ok: false, text: res.error ?? '삭제 실패' })
    if (viewId === u.id) setViewId(null)
    await reload()
  }

  const kindLabel = (k: UploadKind): string => UPLOAD_KINDS.find((x) => x.v === k)?.label ?? '기타'

  /** 올린 자료를 AI로 읽어 조회 결과와 같은 표로 만든다 — 성공하면 결과 화면을 바로 연다. */
  const analyze = async (u: HealthUpload): Promise<void> => {
    if (analyzingId) return
    setAnalyzingId(u.id)
    setMsg(null)
    const res = await extractUpload({ id: u.id, kindLabel: kindLabel(u.kind), createdAt: u.createdAt, files: u.files })
    setAnalyzingId(null)
    if (!res.ok) {
      const raw = res.error ?? ''
      // 비밀번호 걸린 PDF는 AI가 열지 못한다 — 영어 오류 대신 해결 방법을 안내
      if (/password protected/i.test(raw)) return setMsg({ ok: false, text: '이 자료의 PDF에 비밀번호가 걸려 있어 AI가 읽지 못했습니다. 이 자료를 지우고, 위 [파일 올리기]에서 다시 골라 비밀번호(보통 고객 생년월일)로 잠금을 푼 뒤 올려 주세요.' })
      return setMsg({ ok: false, text: raw || 'AI 분석에 실패했습니다.' })
    }
    setMsg({ ok: true, text: `${u.customerName}님 자료에서 진료 ${res.rows ?? 0}건을 읽었습니다. 아래 조회 결과에서 API 조회와 똑같이 분석할 수 있습니다.` })
    await reload()
    onAnalyzed?.(u.id)
  }

  return (
    <div className="rounded-2xl border border-[#c6982f]/40 bg-[#fdf7ea] p-4">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 text-left">
        <FileUp className="h-4 w-4 text-[#b0821f]" />
        <span className="text-[14px] font-bold text-[#6b5216]">자료 직접 올리기</span>
        <span className="text-[11px] text-[#8a6a1e]">고객이 받은 PDF·캡처를 올리면 AI가 읽어 조회 결과처럼 분석</span>
        <span className="ml-auto text-[#8a6a1e]">{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</span>
      </button>

      {/* 자료 떼는 곳 — 접혀 있어도 항상 보이는 바로가기 (새 창) */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-bold text-[#6b5216]">자료 떼는 곳</span>
        {SOURCES.map((src) => (
          <a
            key={src.url}
            href={src.url}
            target="_blank"
            rel="noopener noreferrer"
            title={src.path}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[11px] font-bold text-white hover:brightness-125"
          >
            <ExternalLink className="h-3.5 w-3.5" /> {src.short} 열기
            <span className="font-medium text-[#e6c877]">· {src.what}</span>
          </a>
        ))}
      </div>

      {/* 파일 올리기 — 접혀 있어도 항상 보인다. 누르거나 끌어다 놓기, 여러 개 가능 */}
      <label
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          addFiles(e.dataTransfer.files)
        }}
        className={[
          'mt-3 flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-3 py-4 text-center transition',
          dragging ? 'border-[#0e1e3a] bg-[#f4ecd6]' : 'border-[#c6982f] bg-white hover:bg-[#fffaf0]'
        ].join(' ')}
      >
        <UploadCloud className="h-6 w-6 text-[#b0821f]" />
        <span className="text-[14px] font-extrabold text-[#0e1e3a]">파일 올리기</span>
        <span className="text-[11px] text-[#6b5216]">눌러서 고르거나 여기로 끌어다 놓으세요 · PDF·사진 · 여러 개 가능</span>
        <input
          id="health-upload-files"
          type="file"
          multiple
          accept="application/pdf,image/*"
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files)
            e.target.value = ''
          }}
        />
      </label>
      {files.length > 0 ? (
        <div className="mt-2 rounded-xl border border-[#e6c877] bg-white p-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[12px] font-bold text-[#0e1e3a]">
            <span>올릴 파일 {files.length}개</span>
            <button type="button" onClick={() => setFiles([])} className="text-[11px] font-semibold text-[#64748b] underline underline-offset-2">
              모두 빼기
            </button>
          </div>
          <ul className="space-y-1">
            {files.map((f, i) => (
              <li key={fileKey(f)} className={['rounded-lg px-2 py-1.5 text-[12px] text-[#0e1e3a]', locked.has(fileKey(f)) ? 'border border-[#f1d48a] bg-[#fff6e0]' : 'bg-[#f8fafc]'].join(' ')}>
                <div className="flex items-center gap-2">
                  {locked.has(fileKey(f)) ? <Lock className="h-3.5 w-3.5 shrink-0 text-[#b45309]" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />}
                  <span className="min-w-0 flex-1 truncate">{f.name || '이름 없는 파일'}</span>
                  <span className="shrink-0 tabular-nums text-[11px] text-[#64748b]">{f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(f.size / 1024))}KB`}</span>
                  <button type="button" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))} aria-label={`${f.name} 빼기`} className="shrink-0 rounded p-0.5 text-[#94a3b8] hover:text-[#be123c]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {locked.has(fileKey(f)) ? (
                  <div className="mt-1.5">
                    <p className="text-[11px] font-semibold text-[#92400e]">비밀번호가 걸린 PDF입니다. 풀어야 AI가 읽을 수 있습니다. (심평원·건강보험 PDF는 보통 고객 생년월일)</p>
                    <div className="mt-1 flex items-center gap-1.5">
                      <input
                        id={`health-upload-pw-${i}`}
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        value={pw[fileKey(f)] ?? ''}
                        onChange={(e) => setPw((prev) => ({ ...prev, [fileKey(f)]: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void unlock(f)
                        }}
                        placeholder="PDF 비밀번호 (예: 850315)"
                        className="min-w-0 flex-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px] text-[#0e1e3a] placeholder:text-[#94a3b8] outline-none focus:border-[#b45309]"
                      />
                      <button type="button" onClick={() => void unlock(f)} disabled={unlocking === fileKey(f)} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0e1e3a] px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-60">
                        {unlocking === fileKey(f) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} 잠금 풀기
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[11px] text-[#6b5216]">아래에서 고객을 고르고 [올리기]를 누르면 저장됩니다.</p>
        </div>
      ) : null}

      {open ? (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <select
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value)
                const c = customers.find((x) => x.id === e.target.value)
                if (c) setCustomerName(c.name)
              }}
              className={inputCls}
            >
              <option value="">— 고객 선택 (내 고객) —</option>
              {sorted.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.phone ? ` · ${c.phone}` : ''}
                </option>
              ))}
            </select>
            <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="고객 이름" className={inputCls} />
            <select value={kind} onChange={(e) => setKind(e.target.value as UploadKind)} className={inputCls}>
              {UPLOAD_KINDS.map((k) => (
                <option key={k.v} value={k.v}>
                  {k.label}
                </option>
              ))}
            </select>
            <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="메모 (선택) 예: 최근 1년 진료" className={inputCls} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold text-[#6b5216]">{files.length ? `올릴 파일 ${files.length}개 준비됨` : '위 [파일 올리기]에서 파일을 먼저 골라 주세요'}</span>
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy}
              className="ml-auto inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-4 py-2 text-[12px] font-bold text-white hover:brightness-125 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} 올리기
            </button>
          </div>
          {msg ? <p className={['text-[12px] font-medium', msg.ok ? 'text-emerald-700' : 'text-rose-600'].join(' ')}>{msg.text}</p> : null}

          <p className="text-[11px] leading-5 text-[#8a6a1e]">
            고객 휴대폰의 <b>The건강보험 앱 → 진료받은 내용</b> 또는 <b>건강e음/심평원 → 내가 먹는 약</b> 화면을 PDF·캡처로 받아 올리세요.
            파일은 보안 저장소에 보관되고, 올린 본인과 관리자만 열 수 있으며 30일 뒤 목록에서 만료됩니다.
          </p>
          {/* 자료 받는 곳 — 누르면 기관 사이트가 새 창으로 열린다 */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {SOURCES.map((src) => (
              <div key={src.url} className="rounded-xl border border-[#e6c877] bg-white p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-bold text-[#0e1e3a]">{src.title}</div>
                    <div className="text-[11px] font-semibold text-[#b0821f]">{src.what}</div>
                  </div>
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[11px] font-bold text-white hover:brightness-125"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> 사이트 열기
                  </a>
                </div>
                <p className="mt-1.5 text-[11px] leading-5 text-slate-500">{src.path}</p>
                {src.app ? (
                  <p className="mt-1 text-[11px] text-slate-500">
                    폰에서는 <b>{src.app}</b> 앱이 더 편해요 —{' '}
                    <a href={playSearch(src.app)} target="_blank" rel="noopener noreferrer" className="font-semibold text-indigo-600 hover:underline">
                      안드로이드 설치
                    </a>
                    {' · '}아이폰은 App Store에서 &quot;{src.app}&quot; 검색
                  </p>
                ) : null}
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-[#e6c877] bg-white">
            <div className="border-b border-[#f4ecd6] px-3 py-2 text-[12px] font-bold text-[#6b5216]">올린 자료 {items.length}건</div>
            {items.length === 0 ? (
              <p className="px-3 py-4 text-center text-[12px] text-slate-500">아직 올린 자료가 없습니다.</p>
            ) : (
              <ul className="divide-y divide-[#f4ecd6]">
                {items.map((u) => (
                  <li key={u.id} className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2 text-[12px]">
                      <button type="button" onClick={() => setViewId(viewId === u.id ? null : u.id)} className="inline-flex items-center gap-1 font-bold text-[#0e1e3a] hover:underline">
                        <FileText className="h-3.5 w-3.5 text-[#b0821f]" /> {u.customerName}
                      </button>
                      <span className="rounded-full bg-[#f4ecd6] px-2 py-0.5 text-[10px] font-bold text-[#8a6a1e]">{kindLabel(u.kind)}</span>
                      <span className="text-slate-500">파일 {u.files.length}개</span>
                      {u.analyzed ? (
                        <button
                          type="button"
                          onClick={() => onAnalyzed?.(u.id)}
                          className="inline-flex items-center gap-1 rounded-full bg-[#d1fae5] px-2 py-0.5 text-[10px] font-bold text-[#065f46] hover:brightness-95"
                          title="분석 결과 열기"
                        >
                          AI 분석 완료 · 결과 열기
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void analyze(u)}
                          disabled={analyzingId !== null}
                          className="inline-flex items-center gap-1 rounded-full bg-[#0e1e3a] px-2.5 py-1 text-[11px] font-bold text-white hover:brightness-125 disabled:opacity-50"
                        >
                          {analyzingId === u.id ? 'AI가 읽는 중… (1분 안팎)' : 'AI로 분석'}
                        </button>
                      )}
                      {u.memo ? <span className="text-slate-500">· {u.memo}</span> : null}
                      <span className="ml-auto text-[11px] text-slate-500">
                        {new Date(u.createdAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </span>
                      {u.staffId === session.id ? (
                        <button type="button" onClick={() => void remove(u)} aria-label="삭제" className="rounded p-1 text-slate-400 hover:text-rose-600">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                    {viewId === u.id ? (
                      <div className="mt-2 space-y-2">
                        {u.files.map((f) => {
                          const url = urls.get(f.path)
                          if (!url) return <div key={f.path} className="text-[12px] text-slate-500">{f.name} 불러오는 중…</div>
                          return f.kind === 'pdf' ? (
                            <div key={f.path}>
                              <a href={url} target="_blank" rel="noopener noreferrer" className="text-[12px] font-semibold text-indigo-600 hover:underline">
                                📄 {f.name} (새 창에서 열기)
                              </a>
                              <iframe title={f.name} src={url} className="mt-1 h-[600px] w-full rounded-lg border border-[#cbd5e1]" />
                            </div>
                          ) : (
                            <a key={f.path} href={url} target="_blank" rel="noopener noreferrer" title={f.name}>
                              <img src={url} alt={f.name} className="max-h-[700px] w-full rounded-lg border border-[#cbd5e1] object-contain" />
                            </a>
                          )
                        })}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
