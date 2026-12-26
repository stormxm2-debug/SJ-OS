import { useEffect, useMemo, useState } from 'react'
import { Loader2, Trash2, FileText, ExternalLink, UploadCloud, X, Lock, CheckCircle2, Search, Link2, Copy, Check, Fingerprint } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useSession } from '@renderer/navigation/SessionContext'
import { BRAND, brandSiteUrl } from '@renderer/brand/brand'
import { copyText } from '@renderer/services/share/clipboard'
import { pdfLockState, unlockPdf, UNLOCK_MAX_PAGES } from '@renderer/services/files/pdfUnlock'
import { isProtectedPdfMessage } from '@renderer/services/files/pdfProtection'
import { signedUrlsFor } from '@renderer/services/commercial/customerFilesStorage'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { extractUpload } from '@renderer/services/health-record/healthUploadAiService'
import { buildHiraUploadShareText } from '@renderer/services/health-record/hiraUploadLink'
import { createHiraUploadLink } from '@renderer/services/health-record/hiraUploadService'
import { buildHyphenShareText } from '@shared/insurance/hyphenHealthLink'
import { createHyphenHealthLink } from '@renderer/services/health-record/hyphenHealthService'
import HealthLinkSmsSend from '@renderer/components/health-record/HealthLinkSmsSend'
import {
  HIRA_KINDS,
  UPLOAD_KINDS,
  deleteHealthUpload,
  listHealthUploads,
  saveHealthUpload,
  type HealthUpload,
  type UploadKind
} from '@renderer/services/health-record/healthUploadService'

/**
 * 심평원 자료 올리기 — 고객이 심평원(건강보험심사평가원)에서 받은 '내 진료정보 열람'·'내가 먹는 약'
 * PDF·캡처를 올리면 AI가 읽어 진료·투약 내역 표로 정리한다. 한 화면 3단계 + 버튼 한 번:
 *  ① 누구 자료인지 → ② 어떤 자료인지 → ③ 파일 → [올리고 바로 분석하기]
 * 고객별로 목록에 남고 30일 만료 정책을 따른다.
 */

const HIRA_URL = 'https://www.hira.or.kr'
// 고객이 링크에서 동의(consented)하거나 업로드(provider='upload' INSERT)하면 목록을 바로 새로 읽는다.
const HIRA_UPLOAD_RT_TABLES = ['health_record_requests']

export default function HealthUploadPanel({ customers, onAnalyzed }: { customers: CustomerRecord[]; onAnalyzed?: (uploadId: string) => void }): JSX.Element {
  const { session } = useSession()
  const [customerId, setCustomerId] = useState('')
  const [customerName, setCustomerName] = useState('')
  // ①에서 고른 내 고객의 휴대폰 번호 — 링크 아래 '문자로 바로 발송' 칸에 미리 채운다.
  const [customerPhone, setCustomerPhone] = useState('')
  const [kind, setKind] = useState<UploadKind>('medical-history')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [items, setItems] = useState<HealthUpload[]>([])
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  const [viewId, setViewId] = useState<string | null>(null)
  const [analyzingId, setAnalyzingId] = useState<string | null>(null)
  const [progress, setProgress] = useState('')
  const [pickOpen, setPickOpen] = useState(false)

  // 고객용 '0원 · 10초 심평원 PDF 업로드' 링크 — 고객이 직접 올리면 이 설계사의 「올린 자료」에 저장된다
  const [linkBusy, setLinkBusy] = useState(false)
  const [link, setLink] = useState<{ url: string; shareText: string } | null>(null)
  const [linkCopied, setLinkCopied] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)

  // 고객용 '심평원 진료내역 1번 인증' 링크(하이픈 간편인증) — 고객이 카톡 확인 1번으로 진료내역(상병코드 포함)을 바로 보낸다
  const [authLinkBusy, setAuthLinkBusy] = useState(false)
  const [authLink, setAuthLink] = useState<{ url: string; shareText: string } | null>(null)
  const [authLinkCopied, setAuthLinkCopied] = useState(false)
  const [authLinkError, setAuthLinkError] = useState<string | null>(null)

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
    checkLocks(ok)
  }

  const reload = async (): Promise<void> => setItems(await listHealthUploads())
  useEffect(() => {
    void reload()
  }, [])
  // 실시간: 고객 동의·업로드되면 「올린 자료」 목록과 상태 배지가 즉시 갱신(폴백 폴링 포함)
  useRealtimeSync(HIRA_UPLOAD_RT_TABLES, () => void reload())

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

  /** 이름 칸에 친 글자로 내 고객을 찾는다(없으면 친 이름 그대로 쓴다) */
  const matches = useMemo(() => {
    const q = customerName.trim()
    if (!q) return sorted.slice(0, 6)
    return sorted.filter((c) => c.name.includes(q) || (c.phone ?? '').includes(q)).slice(0, 6)
  }, [sorted, customerName])

  /** 올리고 바로 분석 — 저장한 뒤 이어서 AI가 읽고, 끝나면 결과를 연다. */
  const saveAndAnalyze = async (): Promise<void> => {
    if (busy || analyzingId) return
    if (!customerName.trim()) return setMsg({ ok: false, text: '① 누구 자료인지 고객 이름을 넣어 주세요.' })
    if (files.length === 0) return setMsg({ ok: false, text: '③ 올릴 파일(PDF·사진)을 골라 주세요.' })
    if (files.some((f) => locked.has(fileKey(f)))) return setMsg({ ok: false, text: '비밀번호 걸린 PDF가 있습니다. 파일 옆에 비밀번호를 넣고 [잠금 풀기]를 누른 뒤 다시 눌러 주세요.' })
    setBusy(true)
    setMsg(null)
    const res = await saveHealthUpload({ customerId: customerId || undefined, customerName, kind, files })
    setBusy(false)
    if (!res.ok || !res.id) return setMsg({ ok: false, text: res.error ?? '저장에 실패했습니다.' })
    setFiles([])
    await reload()
    const failNote = res.failed.length ? ` (올리지 못한 파일: ${res.failed.join(', ')})` : ''
    await analyze({ id: res.id, staffId: session.id, customerId: customerId || undefined, customerName: customerName.trim(), kind, files: res.files ?? [], createdAt: res.createdAt ?? new Date().toISOString(), analyzed: false }, failNote)
  }

  const remove = async (u: HealthUpload): Promise<void> => {
    if (!window.confirm(`${u.customerName}님 자료(${u.files.length}개)를 삭제할까요?`)) return
    const res = await deleteHealthUpload(u)
    if (!res.ok) setMsg({ ok: false, text: res.error ?? '삭제 실패' })
    if (viewId === u.id) setViewId(null)
    await reload()
  }

  const kindLabel = (k: UploadKind): string => UPLOAD_KINDS.find((x) => x.v === k)?.label ?? '기타'

  /** 고객용 업로드 링크 발급 + 카톡 안내 문구(링크 포함)를 한 번에 복사. */
  const makeUploadLink = async (): Promise<void> => {
    if (linkBusy) return
    setLinkError(null)
    const cname = customerName.trim()
    if (!cname) {
      setLinkError('먼저 아래 ①에서 고객을 고르거나 이름을 입력해 주세요.')
      return
    }
    setLinkBusy(true)
    const origin = brandSiteUrl(BRAND, typeof window !== 'undefined' ? window.location.origin : '')
    const res = await createHiraUploadLink({
      customerId: customerId || undefined,
      customerName: cname,
      kind: kind === 'medicine' ? 'medicine' : 'medical-history',
      appOrigin: origin
    })
    setLinkBusy(false)
    if (!res.ok || !res.url) {
      setLinkError(res.error ?? '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.')
      return
    }
    const shareText = buildHiraUploadShareText({
      customerName: cname,
      brandName: BRAND.name,
      url: res.url,
      kindLabel: kindLabel(kind)
    })
    const copied = await copyText(shareText)
    setLink({ url: res.url, shareText })
    setLinkCopied(copied)
  }

  const copyUploadLinkText = async (): Promise<void> => {
    if (!link) return
    setLinkCopied(await copyText(link.shareText))
  }

  /** 고객용 간편인증 링크(하이픈) 발급 + 카톡 안내 문구 복사. */
  const makeHyphenLink = async (): Promise<void> => {
    if (authLinkBusy) return
    setAuthLinkError(null)
    const cname = customerName.trim()
    if (!cname) {
      setAuthLinkError('먼저 아래 ①에서 고객을 고르거나 이름을 입력해 주세요.')
      return
    }
    setAuthLinkBusy(true)
    const origin = brandSiteUrl(BRAND, typeof window !== 'undefined' ? window.location.origin : '')
    const res = await createHyphenHealthLink({ customerId: customerId || undefined, customerName: cname, appOrigin: origin })
    setAuthLinkBusy(false)
    if (!res.ok || !res.url) {
      setAuthLinkError(res.error ?? '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.')
      return
    }
    const shareText = buildHyphenShareText({ customerName: cname, brandName: BRAND.name, url: res.url })
    const copied = await copyText(shareText)
    setAuthLink({ url: res.url, shareText })
    setAuthLinkCopied(copied)
  }

  const copyHyphenLinkText = async (): Promise<void> => {
    if (!authLink) return
    setAuthLinkCopied(await copyText(authLink.shareText))
  }

  /** 올린 자료를 AI로 읽어 조회 결과와 같은 표로 만든다 — 성공하면 결과 화면을 바로 연다. */
  const analyze = async (u: HealthUpload, extraNote = ''): Promise<void> => {
    if (analyzingId) return
    setAnalyzingId(u.id)
    setMsg(null)
    setProgress('')
    const res = await extractUpload({ id: u.id, kindLabel: kindLabel(u.kind), createdAt: u.createdAt, files: u.files }, (d, t) => setProgress(t > 1 ? `${d}/${t}` : ''))
    setAnalyzingId(null)
    setProgress('')
    if (!res.ok) {
      const raw = res.error ?? ''
      // 비밀번호 걸린 PDF는 AI가 열지 못한다 — 영어 오류 대신 해결 방법을 안내
      if (/password protected/i.test(raw)) return setMsg({ ok: false, text: '이 자료의 PDF에 비밀번호가 걸려 있어 AI가 읽지 못했습니다. 아래 목록에서 이 자료를 지우고, 파일을 다시 골라 비밀번호(보통 고객 생년월일)로 잠금을 푼 뒤 올려 주세요.' })
      // 보안 PDF는 다시 분석해도 같다 — 새로 저장한 파일로 바꿔 올려야 한다
      if (isProtectedPdfMessage(raw)) return setMsg({ ok: false, text: `${raw} 아래 목록에서 이 자료를 지우고 다시 저장한 파일로 올려 주세요.` })
      await reload()
      return setMsg({ ok: false, text: `${raw || 'AI 분석에 실패했습니다.'} 자료는 저장돼 있으니 아래 목록에서 [다시 분석]을 눌러 주세요.` })
    }
    setMsg({ ok: true, text: `${u.customerName}님 자료에서 진료 ${res.rows ?? 0}건을 읽었습니다. 아래에 결과를 열었습니다.${extraNote}` })
    await reload()
    onAnalyzed?.(u.id)
  }

  const stepNo = 'grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#0e1e3a] text-[15px] font-black text-[#e6c877]'
  const working = busy || analyzingId !== null

  return (
    <div className="space-y-4">
      {/* 고객 직접 업로드 링크 — 0원 · 10초(고객이 심평원 PDF를 직접 올림) */}
      <div className="rounded-2xl border border-[#bfdbfe] bg-[#eff6ff] p-4 text-[#0e1e3a] shadow-sm sm:p-5">
        <div className="flex items-start gap-3">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#0e1e3a] text-[#e6c877]">
            <Link2 className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[15px] font-extrabold text-[#0e1e3a]">
              고객이 직접 올리게 하기
              <span className="rounded-full bg-[#0e1e3a] px-2 py-0.5 text-[11px] font-black text-[#e6c877]">0원 · 10초</span>
            </div>
            <p className="mt-0.5 text-[12.5px] leading-5 text-[#475569]">
              고객에게 링크를 카톡으로 보내면 고객이 심평원 PDF를 직접 올립니다. 아래 ①에 고객 이름을 넣고 누르세요. (24시간 1회용)
            </p>
          </div>
        </div>
        <button
          id="hira-upload-link-btn"
          type="button"
          onClick={() => void makeUploadLink()}
          disabled={linkBusy}
          className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0e1e3a] py-3 text-[15px] font-extrabold text-white transition hover:opacity-90 disabled:opacity-60"
        >
          {linkBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4 text-[#e6c877]" />}
          {linkBusy ? '링크 만드는 중…' : '고객용 10초 업로드 링크 만들기'}
        </button>
        {linkError ? (
          <p role="alert" className="mt-2 rounded-lg bg-[#ffe4e6] px-3 py-2 text-[12.5px] font-semibold text-[#be123c]">
            {linkError}
          </p>
        ) : null}
        {link ? (
          <div className="mt-3 rounded-xl border border-[#cbd5e1] bg-white p-3">
            <div className="text-[12.5px] font-extrabold text-[#0e1e3a]">카톡에 붙여넣을 안내 문구 + 링크</div>
            <textarea
              readOnly
              value={link.shareText}
              rows={7}
              aria-label="고객에게 보낼 안내 문구와 링크"
              className="mt-1.5 w-full resize-none rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2.5 text-[12.5px] leading-5 text-[#0f172a]"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void copyUploadLinkText()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2272eb] px-3 py-2 text-[12.5px] font-extrabold text-white hover:brightness-110"
              >
                {linkCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {linkCopied ? '복사됨 · 다시 복사' : '안내 문구 복사'}
              </button>
              <span className="text-[11.5px] text-[#64748b]">
                {linkCopied ? '카톡 대화창에 붙여넣기만 하세요.' : '복사가 막히면 위 문구를 길게 눌러 직접 복사하세요.'}
              </span>
            </div>
            <HealthLinkSmsSend kind="pdf_upload" url={link.url} customerName={customerName.trim()} defaultPhone={customerPhone} />
            <p className="mt-2 text-[11px] leading-relaxed text-[#64748b]">
              고객이 올린 PDF는 아래 「올린 자료」에 '고객 직접 업로드'로 표시되고, [AI로 분석]을 누르면 다른 자료처럼 진료 내역을 정리합니다. 심평원 열람 정보는 보험사 제출용 증빙이 아닌 상담·검토 참고용입니다.
            </p>
          </div>
        ) : null}

        <div className="my-3 flex items-center gap-2 text-[11.5px] font-bold text-[#64748b]">
          <span className="h-px flex-1 bg-[#cbd5e1]" /> 또는 <span className="h-px flex-1 bg-[#cbd5e1]" />
        </div>
        <button
          id="hyphen-auth-link-btn"
          type="button"
          onClick={() => void makeHyphenLink()}
          disabled={authLinkBusy}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#0e1e3a] bg-white py-3 text-[15px] font-extrabold text-[#0e1e3a] transition hover:bg-[#f1f5f9] disabled:opacity-60"
        >
          {authLinkBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4 text-[#1b64da]" />}
          {authLinkBusy ? '링크 만드는 중…' : '고객용 간편인증 링크 만들기'}
        </button>
        <p className="mt-1.5 text-[12px] leading-5 text-[#475569]">
          고객이 카톡 인증 <b>1번</b>으로 심평원 진료내역(상병코드 포함)을 자동으로 보내줍니다. (24시간 1회용 · 바로 저장)
        </p>
        {authLinkError ? (
          <p role="alert" className="mt-2 rounded-lg bg-[#ffe4e6] px-3 py-2 text-[12.5px] font-semibold text-[#be123c]">
            {authLinkError}
          </p>
        ) : null}
        {authLink ? (
          <div className="mt-3 rounded-xl border border-[#cbd5e1] bg-white p-3">
            <div className="text-[12.5px] font-extrabold text-[#0e1e3a]">카톡에 붙여넣을 안내 문구 + 간편인증 링크</div>
            <textarea
              readOnly
              value={authLink.shareText}
              rows={5}
              aria-label="고객에게 보낼 간편인증 안내 문구와 링크"
              className="mt-1.5 w-full resize-none rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2.5 text-[12.5px] leading-5 text-[#0f172a]"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void copyHyphenLinkText()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2272eb] px-3 py-2 text-[12.5px] font-extrabold text-white hover:brightness-110"
              >
                {authLinkCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {authLinkCopied ? '복사됨 · 다시 복사' : '안내 문구 복사'}
              </button>
              <span className="text-[11.5px] text-[#64748b]">
                {authLinkCopied ? '카톡 대화창에 붙여넣기만 하세요.' : '복사가 막히면 위 문구를 길게 눌러 직접 복사하세요.'}
              </span>
            </div>
            <HealthLinkSmsSend kind="hyphen_auth" url={authLink.url} customerName={customerName.trim()} defaultPhone={customerPhone} />
            <p className="mt-2 text-[11px] leading-relaxed text-[#64748b]">
              고객이 인증을 마치면 아래 「올린 자료」에 '간편인증 결과'로 진료 내역(상병코드 포함)이 바로 저장됩니다.
            </p>
          </div>
        ) : null}
      </div>

      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] shadow-sm sm:p-5">
        {/* ① 누구 자료인가요? */}
        <div className="flex items-start gap-3">
          <span className={stepNo}>1</span>
          <div className="relative min-w-0 flex-1">
            <div className="text-[15px] font-extrabold text-[#0e1e3a]">누구 자료인가요?</div>
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
              <input
                id="health-upload-customer"
                value={customerName}
                autoComplete="off"
                onChange={(e) => {
                  setCustomerName(e.target.value)
                  setCustomerId('')
                  setCustomerPhone('')
                  setPickOpen(true)
                }}
                onFocus={() => setPickOpen(true)}
                onBlur={() => window.setTimeout(() => setPickOpen(false), 150)}
                placeholder="고객 이름 검색 (내 고객) 또는 이름 직접 입력"
                className="w-full rounded-xl border border-[#cbd5e1] bg-white py-3 pl-9 pr-3 text-[15px] font-semibold text-[#0e1e3a] placeholder:font-normal placeholder:text-[#94a3b8] outline-none focus:border-[#0e1e3a]"
              />
              {customerId ? <CheckCircle2 className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-[#059669]" /> : null}
            </div>
            {pickOpen && !customerId && matches.length > 0 ? (
              <ul className="absolute left-0 right-0 z-20 mt-1 max-h-64 overflow-y-auto rounded-xl border border-[#cbd5e1] bg-white py-1 text-[#0e1e3a] shadow-lg">
                {matches.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setCustomerId(c.id)
                        setCustomerName(c.name)
                        setCustomerPhone(c.phone ?? '')
                        setPickOpen(false)
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[14px] hover:bg-[#f1f5f9]"
                    >
                      <b className="text-[#0e1e3a]">{c.name || '이름 미상'}</b>
                      {c.phone ? <span className="text-[12px] text-[#64748b]">{c.phone}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-1 text-[12px] text-[#64748b]">
              {customerId ? '내 고객으로 연결됩니다.' : customerName.trim() ? '목록에서 고르면 그 고객에 연결되고, 고르지 않으면 이 이름으로만 저장됩니다.' : '이름을 치면 내 고객이 아래에 나옵니다.'}
            </p>
          </div>
        </div>

        {/* ② 어떤 자료인가요? */}
        <div className="mt-4 flex items-start gap-3 border-t border-[#eef2f7] pt-4">
          <span className={stepNo}>2</span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-extrabold text-[#0e1e3a]">어떤 자료인가요?</div>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              {HIRA_KINDS.map((k) => (
                <button
                  key={k.v}
                  type="button"
                  onClick={() => setKind(k.v)}
                  aria-pressed={kind === k.v}
                  className={[
                    'whitespace-nowrap rounded-xl border px-2 py-2.5 text-[13px] font-extrabold transition sm:px-4 sm:text-[14px]',
                    kind === k.v ? 'border-[#0e1e3a] bg-[#2272eb] text-white' : 'border-[#cbd5e1] bg-white text-[#0e1e3a] hover:bg-[#f1f5f9]'
                  ].join(' ')}
                >
                  {k.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* ③ 파일 올리기 */}
        <div className="mt-4 flex items-start gap-3 border-t border-[#eef2f7] pt-4">
          <span className={stepNo}>3</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-[15px] font-extrabold text-[#0e1e3a]">파일 올리기</div>
              <a
                href={HIRA_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto inline-flex items-center gap-1 rounded-lg bg-[#e0f2fe] px-3 py-1.5 text-[12.5px] font-extrabold text-[#075985] hover:brightness-95"
              >
                <ExternalLink className="h-3.5 w-3.5" /> 심평원 열기 (자료 받는 곳)
              </a>
            </div>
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
                'mt-2 flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-3 py-5 text-center transition',
                dragging ? 'border-[#0e1e3a] bg-[#e8f3ff]' : 'border-[#2272eb] bg-[#fffaf0] hover:bg-[#fdf3dc]'
              ].join(' ')}
            >
              <UploadCloud className="h-6 w-6 text-[#b0821f]" />
              <span className="text-[16px] font-extrabold text-[#0e1e3a]">여기를 눌러 파일 고르기</span>
              <span className="text-[12px] text-[#1b64da]">PDF·사진 · 여러 개 가능 · 비밀번호 걸린 PDF는 생년월일로 바로 풀 수 있어요</span>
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
            <p className="mt-1.5 text-[12px] leading-5 text-[#64748b]">받는 법: 심평원 로그인(간편인증) → 내 진료정보 열람 / 내가 먹는 약 한눈에 → 조회 → PDF 저장 (휴대폰은 &quot;건강e음&quot; 앱)</p>

            {files.length > 0 ? (
              <div className="mt-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
                <div className="mb-1.5 flex items-center justify-between text-[12.5px] font-bold text-[#0e1e3a]">
                  <span>고른 파일 {files.length}개</span>
                  <button type="button" onClick={() => setFiles([])} className="text-[12px] font-semibold text-[#64748b] underline underline-offset-2">
                    모두 빼기
                  </button>
                </div>
                <ul className="space-y-1">
                  {files.map((f, i) => (
                    <li key={fileKey(f)} className={['rounded-lg px-2 py-1.5 text-[12.5px] text-[#0e1e3a]', locked.has(fileKey(f)) ? 'border border-[#f1d48a] bg-[#fff6e0]' : 'bg-white'].join(' ')}>
                      <div className="flex items-center gap-2">
                        {locked.has(fileKey(f)) ? <Lock className="h-3.5 w-3.5 shrink-0 text-[#b45309]" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />}
                        <span className="min-w-0 flex-1 truncate">{f.name || '이름 없는 파일'}</span>
                        <span className="shrink-0 tabular-nums text-[11.5px] text-[#64748b]">{f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(f.size / 1024))}KB`}</span>
                        <button type="button" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))} aria-label={`${f.name} 빼기`} className="shrink-0 rounded p-0.5 text-[#64748b] hover:text-[#be123c]">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {locked.has(fileKey(f)) ? (
                        <div className="mt-1.5">
                          <p className="text-[12px] font-semibold text-[#92400e]">비밀번호가 걸린 PDF입니다. 풀어야 AI가 읽을 수 있습니다. (심평원 PDF는 보통 고객 생년월일)</p>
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
                              className="min-w-0 flex-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[13px] text-[#0e1e3a] placeholder:text-[#94a3b8] outline-none focus:border-[#b45309]"
                            />
                            <button type="button" onClick={() => void unlock(f)} disabled={unlocking === fileKey(f)} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#2272eb] px-3 py-1.5 text-[12.5px] font-bold text-white disabled:opacity-60">
                              {unlocking === fileKey(f) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} 잠금 풀기
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void saveAndAnalyze()}
          disabled={working}
          className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] py-3.5 text-[16px] font-black text-white hover:brightness-110 disabled:opacity-60"
        >
          {working ? <Loader2 className="h-5 w-5 animate-spin" /> : null}
          {busy ? '올리는 중…' : analyzingId ? `AI가 읽는 중…${progress ? ` ${progress}` : ''} (1~2분)` : '올리고 바로 분석하기'}
        </button>
        {msg ? (
          <p className={['mt-2 rounded-lg px-3 py-2 text-[13px] font-semibold', msg.ok ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#ffe4e6] text-[#be123c]'].join(' ')}>{msg.text}</p>
        ) : null}
        <p className="mt-2 text-[11.5px] leading-5 text-[#64748b]">파일은 보안 저장소에 보관되고, 올린 본인과 관리자만 열 수 있으며 30일 뒤 목록에서 만료됩니다.</p>
      </div>

      {/* 올린 자료 */}
      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] shadow-sm sm:p-5">
        <div className="text-[15px] font-extrabold text-[#0e1e3a]">
          올린 자료 <span className="text-[13px] font-bold text-[#64748b]">{items.length}건</span>
        </div>
        {items.length === 0 ? (
          <p className="py-5 text-center text-[13px] text-[#64748b]">아직 올린 자료가 없습니다.</p>
        ) : (
          <ul className="mt-1 divide-y divide-[#eef2f7]">
            {items.map((u) => (
              <li key={u.id} className="py-2.5" data-upload-status={u.pendingUpload ? 'consent-awaiting-upload' : u.pendingAuth ? 'consent-awaiting-auth' : u.hyphen ? 'hyphen-completed' : u.status ?? ''}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
                  {u.pendingUpload || u.pendingAuth ? (
                    <span className="font-extrabold text-[#0e1e3a]">{u.customerName || '이름 미상'}</span>
                  ) : (
                    <button type="button" onClick={() => setViewId(viewId === u.id ? null : u.id)} title="올린 파일 보기" className="font-extrabold text-[#0e1e3a] hover:underline">
                      {u.customerName || '이름 미상'}
                    </button>
                  )}
                  <span className="rounded-full bg-[#f1f5f9] px-2.5 py-0.5 text-[11.5px] font-bold text-[#475569]">{kindLabel(u.kind)}</span>
                  {u.pendingUpload ? (
                    <span className="rounded-full bg-[#fef3c7] px-2.5 py-0.5 text-[11.5px] font-bold text-[#92400e]">동의 완료 · 업로드 대기</span>
                  ) : u.pendingAuth ? (
                    <span className="rounded-full bg-[#fef3c7] px-2.5 py-0.5 text-[11.5px] font-bold text-[#92400e]">동의 완료 · 간편인증 대기</span>
                  ) : u.hyphen ? (
                    <span className="rounded-full bg-[#e0f2fe] px-2.5 py-0.5 text-[11.5px] font-bold text-[#075985]">간편인증 결과 · 상병코드 포함</span>
                  ) : u.source === 'customer-link' ? (
                    <span className="rounded-full bg-[#e0f2fe] px-2.5 py-0.5 text-[11.5px] font-bold text-[#075985]">고객 직접 업로드 완료</span>
                  ) : null}
                  <span className="text-[12px] text-[#64748b]">
                    {new Date(u.createdAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {u.pendingUpload || u.pendingAuth
                      ? ' · 동의 접수'
                      : u.hyphen
                        ? ` · 진료 ${u.resultCount ?? 0}건${u.dxCount ? ` · 상병 ${u.dxCount}건` : ''}`
                        : ` · 파일 ${u.files.length}개`}
                  </span>
                  {u.pendingUpload ? (
                    <span className="ml-auto text-[11.5px] font-semibold text-[#92400e]">고객이 PDF를 올리면 여기에 나타납니다</span>
                  ) : u.pendingAuth ? (
                    <span className="ml-auto text-[11.5px] font-semibold text-[#92400e]">고객이 간편인증을 마치면 결과가 여기에 나타납니다</span>
                  ) : u.hyphen ? (
                    <span className="ml-auto flex items-center gap-1.5">
                      <button type="button" onClick={() => onAnalyzed?.(u.id)} className="rounded-lg bg-[#d1fae5] px-3 py-1.5 text-[12.5px] font-extrabold text-[#065f46] hover:brightness-95">
                        결과 보기
                      </button>
                      {u.staffId === session.id ? (
                        <button type="button" onClick={() => void remove(u)} aria-label="삭제" className="rounded p-1 text-[#64748b] hover:text-[#be123c]">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      ) : null}
                    </span>
                  ) : (
                    <span className="ml-auto flex items-center gap-1.5">
                      {u.analyzed ? (
                        <button type="button" onClick={() => onAnalyzed?.(u.id)} className="rounded-lg bg-[#d1fae5] px-3 py-1.5 text-[12.5px] font-extrabold text-[#065f46] hover:brightness-95">
                          분석 완료 · 결과 보기
                        </button>
                      ) : analyzingId === u.id ? (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-[#fef3c7] px-3 py-1.5 text-[12.5px] font-extrabold text-[#92400e]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> AI가 읽는 중…{progress ? ` ${progress}` : ''}
                        </span>
                      ) : (
                        <button type="button" onClick={() => void analyze(u)} disabled={working} className="rounded-lg bg-[#2272eb] px-3 py-1.5 text-[12.5px] font-extrabold text-white hover:brightness-110 disabled:opacity-50">
                          AI로 분석
                        </button>
                      )}
                      {u.staffId === session.id ? (
                        <button type="button" onClick={() => void remove(u)} aria-label="삭제" className="rounded p-1 text-[#64748b] hover:text-[#be123c]">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      ) : null}
                    </span>
                  )}
                </div>
                {!u.pendingUpload && !u.pendingAuth && !u.hyphen && viewId === u.id ? (
                  <div className="mt-2 space-y-2">
                    {u.files.map((f) => {
                      const url = urls.get(f.path)
                      if (!url) return <div key={f.path} className="text-[12px] text-[#64748b]">{f.name} 불러오는 중…</div>
                      return f.kind === 'pdf' ? (
                        <div key={f.path}>
                          <a href={url} target="_blank" rel="noopener noreferrer" className="text-[12.5px] font-semibold text-[#4338ca] hover:underline">
                            {f.name} (새 창에서 열기)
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
  )
}
