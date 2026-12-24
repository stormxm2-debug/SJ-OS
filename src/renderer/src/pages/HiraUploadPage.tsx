import { BRAND } from '@renderer/brand/brand'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader2,
  Lock,
  ShieldCheck,
  UploadCloud,
  X
} from 'lucide-react'
import { pdfLockState, unlockPdf } from '@renderer/services/files/pdfUnlock'
import {
  HIRA_OPEN_URL,
  HIRA_UPLOAD_CONSENT,
  MAX_HIRA_UPLOAD_FILES,
  MAX_HIRA_UPLOAD_MB,
  birth8Problem,
  canSubmitHiraUpload,
  digitsOnly,
  fileTooLarge,
  filterHiraUploadFiles,
  parseHiraUploadParams,
  pdfPasswordCandidates,
  uploadableKindOf
} from '@renderer/services/health-record/hiraUploadLink'
import {
  hiraUploadComplete,
  hiraUploadConsent,
  hiraUploadInfo,
  hiraUploadSign,
  uploadHiraFileToSignedUrl
} from '@renderer/services/health-record/hiraUploadService'
import { singleFlight } from '@renderer/services/health-record/hiraUploadAlert'

/**
 * 고객용 '0원 · 10초 심평원 PDF 업로드' 공개 페이지 (?hira-upload=1&r=<id>&t=<token>).
 * 로그인·세션 없이 렌더한다. 고객이 심평원에서 받은 '내 진료정보 열람' PDF(또는 화면 캡처)를
 * 3단계로 올리면, 링크를 보낸 담당 설계사의 「올린 자료」에 저장된다.
 *
 * - STEP 1: [필수] 민감정보(진료내역) 수집·이용 동의 (미체크 시 업로드 버튼 비활성)
 * - STEP 2: 심평원 '내 진료정보 열람' 열기 + 3줄 안내(본인인증 → 상병항목 표시 체크 → 전체 다운로드 PDF)
 * - STEP 3: PDF·사진 고르기 + 생년월일 8자리(잠긴 PDF 를 이 기기에서만 해제)
 * 생년월일은 브라우저 메모리에서만 쓰고 서버·로그로 보내지 않는다.
 */

type Phase = 'loading' | 'invalid' | 'form' | 'done' | 'used'
type Stage = 'idle' | 'unlock' | 'uploading'

const fileKey = (f: File): string => `${f.name}|${f.size}|${f.lastModified}`
const isPdf = (f: File): boolean => uploadableKindOf(f) === 'pdf'

export default function HiraUploadPage(): JSX.Element {
  const [params] = useState(() => parseHiraUploadParams(window.location.search))
  const { r, t } = params

  const [phase, setPhase] = useState<Phase>('loading')
  const [customerName, setCustomerName] = useState('')
  const [kind, setKind] = useState<'medical-history' | 'medicine'>('medical-history')
  const [loadError, setLoadError] = useState<string | null>(null)

  const [consent, setConsent] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [locked, setLocked] = useState<Set<string>>(new Set())
  const [birth, setBirth] = useState('')
  const [stage, setStage] = useState<Stage>('idle')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  // STEP 1 동의 체크 → 서버 기록 + 담당 설계사 실시간 알림.
  // singleFlight: 진행 중·성공 후에는 다시 보내지 않고(중복 알림 방지), 실패했을 때만 제출 시 한 번 더 시도한다.
  const consentOnceRef = useRef<(() => Promise<boolean>) | null>(null)
  if (!consentOnceRef.current) {
    consentOnceRef.current = singleFlight(
      () => hiraUploadConsent(r, t).then((res) => res.ok).catch(() => false),
      (ok) => ok
    )
  }
  const fireConsent = useCallback((): Promise<boolean> => consentOnceRef.current?.() ?? Promise.resolve(false), [])

  const load = async (): Promise<void> => {
    if (!params.linked || !r || !t) {
      setLoadError('링크가 올바르지 않습니다. 담당 설계사에게 받은 링크를 다시 열어 주세요.')
      setPhase('invalid')
      return
    }
    setPhase('loading')
    setLoadError(null)
    const info = await hiraUploadInfo(r, t)
    if (info.ok) {
      setCustomerName(info.customerName ?? '')
      setKind(info.kind === 'medicine' ? 'medicine' : 'medical-history')
      setPhase('form')
      return
    }
    if (info.code === 'LINK_USED') {
      setCustomerName(info.customerName ?? '')
      setPhase('used')
      return
    }
    setLoadError(info.error ?? '링크가 유효하지 않거나 만료되었습니다. 담당 설계사에게 새 링크를 요청해 주세요.')
    setPhase('invalid')
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const addFiles = (list: FileList | File[] | null): void => {
    const picked = Array.from(list ?? [])
    if (picked.length === 0) return
    const { ok, rejected } = filterHiraUploadFiles(picked)
    const tooBig = ok.filter((f) => fileTooLarge(f.size))
    const accepted = ok.filter((f) => !fileTooLarge(f.size))
    const seen = new Set(files.map(fileKey))
    const fresh = accepted.filter((f) => !seen.has(fileKey(f)))
    const room = Math.max(0, MAX_HIRA_UPLOAD_FILES - files.length)
    const toAdd = fresh.slice(0, room)
    const overCount = fresh.length - toAdd.length
    if (toAdd.length > 0) setFiles([...files, ...toAdd])
    const notes: string[] = []
    if (rejected > 0) notes.push(`PDF 또는 JPG·PNG 사진만 올릴 수 있어 ${rejected}개는 뺐어요.`)
    if (tooBig.length > 0) notes.push(`한 파일은 ${MAX_HIRA_UPLOAD_MB}MB 이하여야 해서 ${tooBig.length}개는 뺐어요.`)
    if (overCount > 0) notes.push(`한 번에 ${MAX_HIRA_UPLOAD_FILES}개까지라 ${overCount}개는 뺐어요.`)
    setNotice(notes.length ? notes.join(' ') : null)
    setError(null)
    for (const f of toAdd) {
      if (!isPdf(f)) continue
      void pdfLockState(f).then((st) => {
        if (st === 'locked') setLocked((prev) => new Set(prev).add(fileKey(f)))
      })
    }
  }

  const removeFile = (i: number): void => {
    setFiles((prev) => prev.filter((_, j) => j !== i))
    setNotice(null)
  }

  const needsUnlockNow = (): boolean => files.some((f) => locked.has(fileKey(f)))

  const submit = async (): Promise<void> => {
    if (stage !== 'idle') return
    setError(null)
    setNotice(null)

    // 고르자마자 눌렀을 수 있으니 잠금 여부를 이 자리에서 다시 확인한다.
    const lockedKeys = new Set<string>()
    for (const f of files) {
      if (!isPdf(f)) continue
      const st = await pdfLockState(f)
      if (st === 'locked') lockedKeys.add(fileKey(f))
    }
    setLocked(lockedKeys)

    const gate = canSubmitHiraUpload({ consent, fileCount: files.length, needsUnlock: lockedKeys.size > 0, birth, busy: stage !== 'idle' })
    if (!gate.ok) {
      setError(gate.error)
      return
    }

    // STEP 1 동의가 아직 서버에 기록되지 않았으면(체크 직후 통신 실패 등) 여기서 한 번 더 알린다 — 실패해도 업로드는 계속.
    await fireConsent()

    // STEP 3-1) 잠긴 PDF 는 이 기기(브라우저) 안에서만 생년월일로 푼다 — 생년월일은 서버로 보내지 않는다.
    let prepared: File[] = files
    if (lockedKeys.size > 0) {
      setStage('unlock')
      const unlockedFiles: File[] = []
      for (const f of files) {
        if (!lockedKeys.has(fileKey(f))) {
          unlockedFiles.push(f)
          continue
        }
        let opened: File | null = null
        for (const pw of pdfPasswordCandidates(digitsOnly(birth))) {
          const res = await unlockPdf(f, pw)
          if (res.ok) {
            opened = res.file
            break
          }
          // 비밀번호 불일치·열기 실패 모두 다음 후보/안내로
        }
        if (!opened) {
          setStage('idle')
          setError('PDF 비밀번호가 생년월일과 달라 열지 못했어요. 생년월일 8자리를 다시 확인하시거나, PDF 화면을 사진으로 캡처해 올려 주세요.')
          return
        }
        unlockedFiles.push(opened)
      }
      prepared = unlockedFiles
      setFiles(unlockedFiles)
      setLocked(new Set())
    }

    // STEP 3-2) 서명 업로드 경로 발급 → 저장소로 직접 올리기 → 완료 알림
    setStage('uploading')
    const sign = await hiraUploadSign(
      r,
      t,
      prepared.map((f) => ({ name: f.name, size: f.size, contentType: f.type || '' }))
    )
    if (!sign.ok || !sign.uploads || sign.uploads.length !== prepared.length) {
      setStage('idle')
      setError(sign.error ?? '업로드 준비에 실패했어요. 잠시 후 다시 시도해 주세요.')
      return
    }
    const uploaded: { path: string; name: string }[] = []
    for (let i = 0; i < prepared.length; i += 1) {
      const up = sign.uploads[i]
      const res = await uploadHiraFileToSignedUrl(up.path, up.token, prepared[i], up.contentType)
      if (!res.ok) {
        setStage('idle')
        setError(res.error ?? '파일을 올리지 못했어요. 잠시 후 다시 시도해 주세요.')
        return
      }
      uploaded.push({ path: up.path, name: prepared[i].name })
    }
    const done = await hiraUploadComplete(r, t, uploaded)
    setStage('idle')
    if (!done.ok) {
      if (done.code === 'LINK_USED') {
        setPhase('used')
        return
      }
      setError(done.error ?? '자료 전달에 실패했어요. 잠시 후 다시 시도해 주세요.')
      return
    }
    // 성공 — 민감한 입력값을 화면 메모리에서도 비운다.
    setBirth('')
    setFiles([])
    setLocked(new Set())
    setConsent(false)
    setPhase('done')
  }

  const busy = stage !== 'idle'
  const consentOk = consent
  const canPress = !busy && consent && files.length > 0
  const lockedCount = files.filter((f) => locked.has(fileKey(f))).length
  const isMedicine = kind === 'medicine'

  return (
    <div className="min-h-screen bg-[#f5f8fd] px-4 py-6 text-[#0e1e3a]" style={{ colorScheme: 'light' }}>
      <div className="mx-auto max-w-md">
        {/* 헤더 */}
        <header className="mb-3 rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-4 text-[#0e1e3a]">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#e8f3ff]">
              <ShieldCheck className="h-6 w-6 text-[#2272eb]" />
            </span>
            <div className="min-w-0">
              <h1 className="text-[18px] font-extrabold leading-tight text-[#0e1e3a]">심평원 진료정보 10초 업로드</h1>
              <p className="mt-0.5 text-[12px] text-[#64748b]">{BRAND.name} · 담당 설계사에게 안전하게 전달됩니다</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">비용 0원</span>
            <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">24시간 1회용 링크</span>
            <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 text-[11.5px] font-bold text-[#065f46]">담당 설계사만 열람</span>
          </div>
        </header>

        {phase === 'loading' ? (
          <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-8 text-center">
            <Loader2 className="mx-auto h-6 w-6 animate-spin text-[#2272eb]" />
            <p className="mt-2 text-[13px] text-[#64748b]">링크를 확인하고 있습니다…</p>
          </div>
        ) : null}

        {phase === 'invalid' ? (
          <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-6 text-center">
            <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[#fef3c7]"><AlertTriangle className="h-7 w-7 text-[#b45309]" /></span>
            <h2 className="text-[16px] font-extrabold text-[#0e1e3a]">링크가 유효하지 않거나 만료되었습니다</h2>
            <p role="alert" className="mt-1.5 text-[12.5px] leading-relaxed text-[#64748b]">
              {loadError ?? '담당 설계사에게 새 링크를 요청해 주세요.'}
            </p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#cfe3ff] bg-white px-5 text-[13px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
            >
              다시 확인
            </button>
          </div>
        ) : null}

        {phase === 'used' ? (
          <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-6 text-center">
            <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[#d1fae5]"><CheckCircle2 className="h-8 w-8 text-[#059669]" /></span>
            <h2 className="text-[17px] font-extrabold text-[#0e1e3a]">이미 자료가 제출되었습니다</h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[#64748b]">
              {customerName ? `${customerName}님, ` : ''}이 링크로 자료가 이미 담당 설계사에게 전달되었습니다. 추가로 올리실 자료가 있으면 담당 설계사에게 새 링크를 요청해 주세요.
            </p>
          </div>
        ) : null}

        {phase === 'done' ? (
          <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-6 text-center">
            <span className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-[#d1fae5]"><CheckCircle2 className="h-9 w-9 text-[#059669]" /></span>
            <h2 className="text-[18px] font-extrabold text-[#0e1e3a]">자료가 안전하게 전달되었습니다</h2>
            <p className="mt-2 text-[13px] leading-relaxed text-[#475569]">
              {customerName ? `${customerName}님, ` : ''}올려 주신 자료는 담당 설계사에게 전달되었습니다.
              <br />
              이 창은 닫으셔도 됩니다.
            </p>
          </div>
        ) : null}

        {phase === 'form' ? (
          <div className="space-y-3">
            <p className="rounded-2xl border border-[#cfe3ff] bg-[#e8f3ff] px-3.5 py-2.5 text-[13px] font-semibold leading-relaxed text-[#0e1e3a]">
              {customerName ? <b>{customerName}님, </b> : null}아래 <b>3단계</b>만 따라 하시면 됩니다. <span className="font-normal text-[#475569]">비용 없음 · 10초 완료</span>
            </p>

            {/* STEP 1 — 필수 동의 (미체크 시 업로드 버튼 비활성) */}
            <section aria-labelledby="hira-step1" className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
              <div className="flex items-center gap-2">
                <StepBadge n={1} done={consent} />
                <h2 id="hira-step1" className="text-[15px] font-extrabold text-[#0e1e3a]">민감정보 동의 (필수)</h2>
              </div>
              <label htmlFor="hira-consent" className={`mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition ${consent ? 'border-[#2272eb] bg-[#e8f3ff]' : 'border-[#cbd5e1] bg-[#f8fafc]'}`}>
                <input
                  id="hira-consent"
                  type="checkbox"
                  required
                  checked={consent}
                  onChange={(e) => {
                    setConsent(e.target.checked)
                    if (e.target.checked) {
                      setError(null)
                      void fireConsent()
                    }
                  }}
                  aria-describedby="hira-consent-detail"
                  className="mt-0.5 h-5 w-5 shrink-0 accent-[#2272eb]"
                />
                <span className="text-[13px] font-extrabold leading-snug text-[#0f172a]">{HIRA_UPLOAD_CONSENT.title}</span>
              </label>
              <div id="hira-consent-detail" className="mt-2 space-y-1 rounded-xl bg-[#f8fafc] p-3 text-[11.5px] leading-relaxed text-[#475569]">
                {HIRA_UPLOAD_CONSENT.details.map(([label, body]) => (
                  <p key={label}>
                    · <b>{label}</b>: {body}
                  </p>
                ))}
                <p>
                  · <b>문의</b>: 담당 설계사 · {BRAND.name}
                </p>
              </div>
            </section>

            {/* STEP 2 — 심평원에서 PDF 받기 */}
            <section aria-labelledby="hira-step2" className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
              <div className="flex items-center gap-2">
                <StepBadge n={2} done={false} />
                <h2 id="hira-step2" className="text-[15px] font-extrabold text-[#0e1e3a]">심평원에서 PDF 받기</h2>
              </div>
              <a
                id="hira-open"
                href={HIRA_OPEN_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-4 py-3 text-center text-[15px] font-black text-white transition hover:bg-[#1b64da]"
              >
                <ExternalLink className="h-5 w-5 shrink-0" />
                <span className="text-center text-[15px] font-black leading-snug" style={{ wordBreak: 'keep-all' }}>
                  건강보험심사평가원
                  <br />
                  {isMedicine ? '(내가 먹는 약 한눈에) 열기' : '(내 진료정보 열람) 열기'}
                </span>
              </a>
              <ol className="mt-3 space-y-1.5 text-[13px] leading-snug text-[#334155]">
                <li className="flex gap-2">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#e8f3ff] text-[11px] font-black text-[#1b64da]">1</span>
                  <span><b>본인인증</b>(간편인증)으로 로그인</span>
                </li>
                {isMedicine ? (
                  <li className="flex gap-2">
                    <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#e8f3ff] text-[11px] font-black text-[#1b64da]">2</span>
                    <span><b>「내가 먹는 약 한눈에」 조회</b></span>
                  </li>
                ) : (
                  <li className="flex gap-2">
                    <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#e8f3ff] text-[11px] font-black text-[#1b64da]">2</span>
                    <span><b>「상병항목 표시」 체크</b> <span className="text-[#64748b]">(민감상병 표시도 함께 체크)</span></span>
                  </li>
                )}
                <li className="flex gap-2">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#e8f3ff] text-[11px] font-black text-[#1b64da]">3</span>
                  <span><b>「전체 다운로드」 → PDF로 저장</b></span>
                </li>
              </ol>
              <p className="mt-2 rounded-xl bg-[#fef3c7] px-3 py-2 text-[12px] leading-relaxed text-[#92400e]">
                ※ 휴대폰에서는 「건강e음」 앱에서도 같은 PDF를 받을 수 있어요. 받은 PDF의 비밀번호는 보통 <b>생년월일 8자리</b>입니다.
              </p>
            </section>

            {/* STEP 3 — 받은 PDF·사진 올리기 + 생년월일(잠금 해제) */}
            <section aria-labelledby="hira-step3" className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
              <div className="flex items-center gap-2">
                <StepBadge n={3} done={files.length > 0} />
                <h2 id="hira-step3" className="text-[15px] font-extrabold text-[#0e1e3a]">받은 PDF·사진 올리기</h2>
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
                  'mt-3 flex cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed px-3 py-5 text-center transition',
                  dragging ? 'border-[#1b64da] bg-[#e8f3ff]' : 'border-[#b3d4ff] bg-[#f8fbff] hover:border-[#2272eb] hover:bg-[#e8f3ff]'
                ].join(' ')}
              >
                <span className="mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-[#e8f3ff]"><UploadCloud className="h-6 w-6 text-[#2272eb]" /></span>
                <span className="text-[15px] font-extrabold text-[#0e1e3a]">여기를 눌러 파일 고르기</span>
                <span className="text-[11.5px] text-[#475569]">PDF · JPG/PNG 사진 · 최대 {MAX_HIRA_UPLOAD_FILES}개 · 한 개 {MAX_HIRA_UPLOAD_MB}MB 이하</span>
                <input
                  id="hira-files"
                  type="file"
                  multiple
                  accept=".pdf,image/*"
                  className="hidden"
                  onChange={(e) => {
                    addFiles(e.target.files)
                    e.target.value = ''
                  }}
                />
              </label>

              {files.length > 0 ? (
                <div className="mt-2.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[12.5px] font-bold text-[#0e1e3a]">
                    <span>고른 파일 {files.length}개</span>
                    <button type="button" onClick={() => { setFiles([]); setLocked(new Set()); setNotice(null) }} className="min-h-[32px] text-[12px] font-semibold text-[#64748b] underline underline-offset-2">
                      모두 빼기
                    </button>
                  </div>
                  <ul className="space-y-1">
                    {files.map((f, i) => (
                      <li key={fileKey(f)} className={['rounded-lg px-2 py-1.5 text-[12.5px] text-[#0e1e3a]', locked.has(fileKey(f)) ? 'border border-[#f1d48a] bg-[#fff6e0]' : 'bg-white'].join(' ')}>
                        <div className="flex items-center gap-2">
                          {locked.has(fileKey(f)) ? <Lock className="h-3.5 w-3.5 shrink-0 text-[#b45309]" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />}
                          <span className="min-w-0 flex-1 truncate">{f.name || '이름 없는 파일'}</span>
                          <span className="shrink-0 tabular-nums text-[11px] text-[#64748b]">
                            {f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(f.size / 1024))}KB`}
                          </span>
                          <button type="button" onClick={() => removeFile(i)} aria-label={`${f.name} 빼기`} className="shrink-0 rounded p-1 text-[#64748b] hover:text-[#be123c]">
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {locked.has(fileKey(f)) ? (
                          <p className="mt-1 pl-5 text-[11px] font-semibold text-[#92400e]">비밀번호가 걸린 PDF — 생년월일을 넣으면 이 기기에서 자동으로 풀어 드려요.</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="mt-3">
                <label htmlFor="hira-birth" className="text-[12.5px] font-bold text-[#334155]">
                  생년월일 8자리 <span className="font-normal text-[#64748b]">(잠긴 PDF 비밀번호 · 이 기기에서만 사용)</span>
                  {lockedCount > 0 ? <span className="ml-1 rounded-full bg-[#fef3c7] px-2 py-0.5 text-[11px] font-bold text-[#92400e]">잠긴 PDF {lockedCount}개</span> : null}
                </label>
                <input
                  id="hira-birth"
                  value={birth}
                  onChange={(e) => setBirth(digitsOnly(e.target.value).slice(0, 8))}
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  placeholder="19900101"
                  aria-describedby="hira-birth-note"
                  className="mt-1.5 min-h-[48px] w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] tracking-widest text-[#0f172a] outline-none placeholder:tracking-normal placeholder:text-[#94a3b8] focus:border-[#2272eb]"
                />
                <p id="hira-birth-note" className="mt-1 text-[11px] leading-relaxed text-[#64748b]">
                  입력한 생년월일은 이 기기에서 PDF 잠금을 풀 때만 쓰이며 서버로 보내거나 저장하지 않습니다. 사진으로 올리면 입력하지 않아도 됩니다.
                </p>
                {needsUnlockNow() && birth.length > 0 && birth8Problem(birth) ? (
                  <p className="mt-1 text-[11px] font-semibold text-[#be123c]">생년월일 8자리를 확인해 주세요. (예: 19900101)</p>
                ) : null}
              </div>
            </section>

            {notice ? (
              <p role="status" className="rounded-xl bg-[#fff7e6] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#92400e]">
                {notice}
              </p>
            ) : null}

            {error ? (
              <p role="alert" className="rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-[12.5px] font-semibold leading-relaxed text-[#be123c]">
                {error}
              </p>
            ) : null}

            <button
              id="hira-submit"
              type="button"
              onClick={() => void submit()}
              disabled={!canPress}
              className="inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-4 py-3.5 text-[16px] font-black text-white transition hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-white"
            >
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <ShieldCheck className="h-5 w-5 text-white" />}
              {stage === 'unlock' ? 'PDF 잠금 푸는 중…' : stage === 'uploading' ? '올리는 중…' : '심평원 PDF 올리기 (10초)'}
            </button>
            {!consentOk ? (
              <p className="text-center text-[11.5px] text-[#64748b]">STEP 1 동의에 체크하면 업로드 버튼이 켜집니다.</p>
            ) : files.length === 0 ? (
              <p className="text-center text-[11.5px] text-[#64748b]">STEP 3에서 받은 PDF·사진을 고르면 업로드 버튼이 켜집니다.</p>
            ) : null}

            <p className="px-1 text-[11px] leading-relaxed text-[#64748b]">
              · 올린 자료는 담당 설계사와 대표·관리자만 열람할 수 있고, 보관 기간(30일)이 지나면 파기됩니다.
              <br />· 이 링크는 {BRAND.name}에서 발급한 24시간 1회용 링크입니다.
            </p>
          </div>
        ) : null}

        <footer className="mt-4 text-center text-[11px] text-[#64748b]">문의: 담당 설계사 · {BRAND.name}</footer>
      </div>
    </div>
  )
}

/** 단계 표시 — 끝난 단계는 초록 체크 */
function StepBadge({ n, done }: { n: number; done: boolean }): JSX.Element {
  return done ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-[#d1fae5] px-2.5 py-0.5 text-[11.5px] font-black text-[#065f46]">
      <CheckCircle2 className="h-3.5 w-3.5" /> STEP {n}
    </span>
  ) : (
    <span className="rounded-full bg-[#e8f3ff] px-2.5 py-0.5 text-[11.5px] font-black tracking-wide text-[#1b64da]">STEP {n}</span>
  )
}
