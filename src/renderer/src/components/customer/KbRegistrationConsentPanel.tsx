import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Loader2,
  Send,
  Upload
} from 'lucide-react'
import SignaturePad from '@renderer/components/insurance-claim/SignaturePad'
import OtpLiveStrip from '@renderer/components/customer/OtpLiveStrip'
import { copyText } from '@renderer/services/share/clipboard'
import {
  formatClaimDateStamp,
  sanitizeFilenamePart,
  saveClaimPdf
} from '@renderer/services/insurance-claim/claimPdfBundle'
import { createAndSendFax } from '@renderer/services/insurance-claim/claimFaxService'
import {
  buildRegistrationConsentPdf,
  buildRegistrationConsentValues
} from '@renderer/services/insurance-claim/registrationConsentForm'
import {
  REGISTRATION_CONSENT_KB_TARGET,
  REGISTRATION_FAX_DEFAULTS
} from '@renderer/services/insurance-claim/registrationConsentDefaults'
import { KB_CONSENT_ITEM_COUNT, type PreConsent } from '@renderer/services/insurance-claim/registrationPreConsent'
import { deletePreConsent, loadPreConsent, markConsentFaxed } from '@renderer/services/commercial/registrationPreConsentService'
import type { CustomerRegistration } from '@renderer/services/commercial/registrationService'
import KbPreConsentStatus from '@renderer/components/customer/KbPreConsentStatus'

/**
 * KB손해보험 고객등록 3쪽 동의서 패널 — 고객등록 대기 카드 안에 붙는다.
 *
 * 순서: SJ 인증번호(실시간) → 3쪽 동의서 PDF 올리기 → 동의함 9곳 체크(기본 ON) +
 *       서명 패드 → 솔라피 웹팩스 발송 / 모바일팩스용 PDF 저장·공유 / FAX 복사.
 *
 * 휴대폰에서 받아 둔 고객 서명이 있으면(registration_pre_consents) 그 동의 항목·이름·서명을 그대로 쓰고,
 * 팩스 접수가 끝나면 'KB 승인 대기'로 표시한다(저장된 서명은 이때 지워진다).
 *
 * 🔒 여기서 직접 그린 서명과 업로드 PDF 원본은 화면 메모리 state 에만 둔다(화면을 벗어나면 사라진다).
 *    단, 팩스로 보낸 완성 PDF(서명 포함)는 createAndSendFax 가 claim-fax 보관함에 접수 기록으로 남긴다.
 */

type BusyKind = 'fax' | 'save' | null
type PanelMessage = { tone: 'ok' | 'error' | 'info'; text: string } | null

export default function KbRegistrationConsentPanel({
  reg
}: {
  reg: CustomerRegistration
}): JSX.Element {
  const { id: registrationId, customerId, customerName } = reg
  const kbFax = REGISTRATION_FAX_DEFAULTS.KB손해보험.fax
  const [pdfFile, setPdfFile] = useState<File | null>(null)
  const [consentChecks, setConsentChecks] = useState(true)
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState<BusyKind>(null)
  const [message, setMessage] = useState<PanelMessage>(null)
  const [faxNotConfigured, setFaxNotConfigured] = useState(false)
  const [copied, setCopied] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [preConsent, setPreConsent] = useState<PreConsent | null>(null)
  const [preConsentNotice, setPreConsentNotice] = useState<string | null>(null)

  const reloadPreConsent = useCallback(async (): Promise<void> => {
    const res = await loadPreConsent(registrationId, customerName)
    setPreConsent(res.check?.ok ? res.check.consent : null)
    setPreConsentNotice(res.check && !res.check.ok ? `받아 둔 서명을 쓸 수 없습니다 — ${res.check.reason}` : null)
  }, [registrationId, customerName])
  useEffect(() => void reloadPreConsent(), [reloadPreConsent])

  const redoSignature = async (): Promise<void> => {
    if (busy || !window.confirm('받아 둔 고객 서명을 지우고 다시 받을까요?')) return
    const res = await deletePreConsent(registrationId)
    if (res.ok) await reloadPreConsent()
    else setMessage({ tone: 'error', text: res.error ?? '저장된 고객 서명을 지우지 못했습니다.' })
  }

  // 받아 둔 서명이 있으면 고객이 고른 항목·서명·서명한 날짜를 쓴다.
  const consentDate = preConsent ? new Date(preConsent.signedAt) : new Date()
  const consentSummary = preConsent
    ? `고객이 동의한 ${preConsent.agreedItems.length}/${KB_CONSENT_ITEM_COUNT}곳`
    : consentChecks
      ? '9곳 V체크'
      : '비움'
  const hasSignature = Boolean(preConsent || signatureDataUrl)
  const dateValues = buildRegistrationConsentValues(consentDate)
  const dateLabel = `20${dateValues.registrationYYYY}.${dateValues.registrationMM}.${dateValues.registrationDD}`

  const acceptFile = (file: File | null | undefined): void => {
    if (!file) return
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
    if (!isPdf) {
      setMessage({ tone: 'error', text: 'KB 고객등록 3쪽 동의서 PDF 파일만 올릴 수 있습니다.' })
      return
    }
    if (file.size <= 0) {
      setMessage({ tone: 'error', text: '선택한 PDF 파일이 비어 있습니다.' })
      return
    }
    setPdfFile(file)
    setMessage(null)
    setFaxNotConfigured(false)
  }

  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setDragOver(false)
    if (busy) return
    acceptFile(e.dataTransfer.files?.[0])
  }

  const buildFilename = (): string => {
    const name = sanitizeFilenamePart(customerName, '고객')
    return `KB고객등록동의서_${name}_${formatClaimDateStamp(new Date())}.pdf`
  }

  const buildFilledPdf = async (): Promise<{ bytes: Uint8Array; filename: string } | null> => {
    if (!pdfFile) {
      setMessage({ tone: 'error', text: '먼저 KB 고객등록 3쪽 동의서 PDF를 올려주세요.' })
      return null
    }
    try {
      const original = await pdfFile.arrayBuffer()
      const bytes = await buildRegistrationConsentPdf(original, {
        date: consentDate,
        ...(preConsent
          ? {
              agreedItems: preConsent.agreedItems,
              signerName: preConsent.signerName,
              signatureDataUrl: preConsent.signatureDataUrl
            }
          : { consentChecks, signatureDataUrl })
      })
      return { bytes, filename: buildFilename() }
    } catch (e) {
      setMessage({
        tone: 'error',
        text: e instanceof Error && e.message ? e.message : '동의서 PDF를 만들지 못했습니다.'
      })
      return null
    }
  }

  const sendBySolapiFax = async (): Promise<void> => {
    if (busy) return
    if (!pdfFile) {
      setMessage({ tone: 'error', text: '먼저 KB 고객등록 3쪽 동의서 PDF를 올려주세요.' })
      return
    }
    const confirmed = window.confirm(
      [
        `KB손해보험 고객등록 3쪽 동의서를 ${kbFax}으로 팩스 발송합니다.`,
        '',
        `고객: ${customerName || '(고객)'}`,
        `동의함 체크: ${consentSummary}`,
        `서명: ${hasSignature ? '포함' : '비어 있음'}`,
        '',
        '발송 후에는 취소할 수 없습니다. 보내시겠어요?'
      ].join('\n')
    )
    if (!confirmed) return

    setBusy('fax')
    setMessage(null)
    setFaxNotConfigured(false)
    const built = await buildFilledPdf()
    if (!built) {
      setBusy(null)
      return
    }

    const pdf = new File([built.bytes as BlobPart], built.filename, { type: 'application/pdf' })
    const res = await createAndSendFax({
      files: [pdf],
      targets: [{ insurer: REGISTRATION_CONSENT_KB_TARGET, fileIndexes: [0] }],
      customerId: customerId ?? null,
      customerName: customerName ?? null,
      consent: true,
      note: 'KB손해보험 고객등록 3쪽 동의서',
      fileDocTypes: ['고객등록동의서']
    })
    // 접수가 끝났으면 'KB 승인 대기'로 표시한다 — 받아 둔 서명도 함께 지워진다.
    const marked = res.ok ? await markConsentFaxed(registrationId) : null
    setBusy(null)

    if (res.ok) {
      const warns = [
        ...(res.warnings ?? []),
        ...(marked && !marked.ok ? ['팩스 접수 표시를 저장하지 못했습니다 — 같은 고객에게 다시 보내지 않도록 확인해 주세요'] : [])
      ]
      const warn = warns.length ? ` 참고: ${warns.join(' / ')}` : ''
      setMessage({ tone: 'ok', text: `KB손해보험 ${kbFax}으로 팩스 발송을 접수했습니다.${warn}` })
      // 같은 동의서를 실수로 두 번 보내지 않게 화면의 PDF·서명을 비우고 접수 상태를 보여준다.
      setPdfFile(null)
      setSignatureDataUrl(null)
      await reloadPreConsent()
      return
    }
    if (res.code === 'NOT_CONFIGURED') {
      setFaxNotConfigured(true)
      setMessage({
        tone: 'error',
        text: 'Supabase 시크릿 3종(SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_FAX_SENDER) 설정이 필요합니다. 아래 [모바일팩스용 PDF 저장/공유]는 지금 바로 사용할 수 있습니다.'
      })
      return
    }
    setMessage({ tone: 'error', text: res.error ?? '팩스 발송에 실패했습니다.' })
  }

  const saveForMobileFax = async (): Promise<void> => {
    if (busy) return
    setBusy('save')
    setMessage(null)
    const built = await buildFilledPdf()
    if (!built) {
      setBusy(null)
      return
    }
    const res = await saveClaimPdf(built.bytes, built.filename)
    setBusy(null)
    if (res.mode === 'cancelled') {
      setMessage({ tone: 'info', text: '공유가 취소되었습니다.' })
    } else if (res.mode === 'share') {
      setMessage({ tone: 'ok', text: '채운 동의서 PDF를 공유 창으로 넘겼습니다. 모바일팩스에서 전송해 주세요.' })
    } else {
      setMessage({ tone: 'ok', text: `${built.filename} 파일을 저장했습니다. 모바일팩스에 첨부해 보내주세요.` })
    }
  }

  const copyFax = async (): Promise<void> => {
    if (await copyText(kbFax)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } else {
      setMessage({ tone: 'error', text: `팩스번호 ${kbFax}을(를) 복사하지 못했습니다. 길게 눌러 직접 복사해 주세요.` })
    }
  }

  const toneClass: Record<NonNullable<PanelMessage>['tone'], string> = {
    ok: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    error: 'border-rose-200 bg-rose-50 text-rose-700',
    info: 'border-slate-200 bg-slate-50 text-slate-700'
  }

  return (
    <section className="mt-3 rounded-xl border border-[#bfdbfe] bg-white p-3 text-[#0e1e3a]">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-[13.5px] font-extrabold text-[#0e1e3a]">KB 고객등록 3쪽 동의서 자동 채움</div>
        <span className="rounded-full bg-[#e8f3ff] px-2 py-0.5 text-[11px] font-bold text-[#1b64da]">
          FAX {kbFax}
        </span>
      </div>
      <p className="mt-1 text-[11.5px] leading-4 text-[#64748b]">
        공식 3쪽 동의서 PDF를 올리면 동의함·작성일·서명을 채웁니다. 팩스로 보낸 동의서 사본(서명 포함)은 접수 기록으로
        서버에 보관됩니다.
      </p>

      {/* 이 카드는 KB손해보험 고객등록 전용 — KB손해보험 OTP만 표시(다른 보험사 번호는 제외) */}
      <div className="mt-2.5">
        <OtpLiveStrip insurer="KB손해보험" />
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault()
          if (!busy) setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={[
          'mt-2.5 rounded-xl border-2 border-dashed px-3 py-3 transition',
          dragOver ? 'border-[#2272eb] bg-[#e8f3ff]' : 'border-[#cbd5e1] bg-[#f8fafc]'
        ].join(' ')}
      >
        <div className="flex flex-wrap items-center gap-2">
          <label
            className={[
              'inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#2272eb] px-3 py-2 text-[12.5px] font-bold text-white hover:brightness-110',
              busy ? 'pointer-events-none opacity-60' : ''
            ].join(' ')}
          >
            <Upload className="h-3.5 w-3.5" />
            {pdfFile ? '다른 PDF 올리기' : '3쪽 동의서 PDF 올리기'}
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              disabled={Boolean(busy)}
              onChange={(e) => {
                acceptFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
          <span className="text-[11.5px] text-[#64748b]">여기로 드래그해도 됩니다 (PDF, 메모리 처리)</span>
        </div>
        {pdfFile ? (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px]">
            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1b64da]" />
            <span className="min-w-0 flex-1 break-all font-semibold text-[#0e1e3a]">{pdfFile.name}</span>
            <span className="shrink-0 text-[#64748b]">{Math.max(1, Math.round(pdfFile.size / 1024))}KB</span>
          </div>
        ) : null}
      </div>

      {preConsent ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-3 rounded-xl border border-[#a7f3d0] bg-[#d1fae5] p-2.5 text-[12.5px] text-[#065f46]">
          <img
            src={preConsent.signatureDataUrl}
            alt="고객 서명"
            className="h-12 max-w-[140px] rounded-lg border border-[#e2e8f0] bg-white object-contain p-1"
          />
          <div className="min-w-0 flex-1">
            <div className="font-extrabold">고객 서명을 받아 두었습니다 — {preConsent.signerName}</div>
            <div>
              {new Date(preConsent.signedAt).toLocaleString('ko-KR')} · 동의 {preConsent.agreedItems.length}/
              {KB_CONSENT_ITEM_COUNT} · 팩스 접수 후 저장된 서명은 지워집니다
            </div>
          </div>
        </div>
      ) : null}
      {preConsentNotice ? (
        <p className="mt-2.5 rounded-xl bg-[#fef3c7] px-2.5 py-2 text-[12.5px] font-semibold text-[#92400e]">{preConsentNotice}</p>
      ) : null}
      {preConsent || preConsentNotice ? (
        <button
          type="button"
          onClick={() => void redoSignature()}
          disabled={Boolean(busy)}
          className="mt-1.5 text-[12px] font-semibold text-[#475569] underline underline-offset-2 disabled:opacity-50"
        >
          서명 지우고 다시 받기
        </button>
      ) : (
        // reg 가 새로 읽히거나 서명이 지워지면 상태를 다시 확인한다.
        <KbPreConsentStatus reg={reg} onSigned={() => void reloadPreConsent()} />
      )}

      <div className="mt-2.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
        {preConsent ? null : (
        <label className="flex cursor-pointer items-start gap-2 text-[12.5px] font-bold text-[#0e1e3a]">
          <input
            type="checkbox"
            checked={consentChecks}
            onChange={(e) => setConsentChecks(e.target.checked)}
            disabled={Boolean(busy)}
            className="mt-0.5 h-4 w-4 accent-[#2272eb]"
          />
          <span>
            동의함 9곳 일괄 V체크
            <span className="ml-1 font-medium text-[#64748b]">(기본 ON — 끄면 체크칸을 비워 둡니다)</span>
          </span>
        </label>
        )}
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 pl-6 text-[11.5px] text-[#475569]">
          <span>
            동의함: <b>{consentSummary}</b>
          </span>
          <span>
            작성일: <b>{dateLabel}</b>
          </span>
          <span>
            서명(인): <b>{hasSignature ? '입력됨' : '아직 비어 있음'}</b>
          </span>
        </div>
      </div>

      {preConsent ? null : (
        <div className="mt-2.5">
          <div className="mb-1 text-[12px] font-bold text-[#334155]">서명(인) — 이 화면에서 바로 채울 때만</div>
          <SignaturePad
            value={signatureDataUrl}
            onChange={setSignatureDataUrl}
            hint="서명(인) 칸에 들어갑니다 · 새로고침하면 지워집니다."
          />
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => void sendBySolapiFax()}
          disabled={!pdfFile || Boolean(busy)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1b64da] px-3 py-2 text-[12.5px] font-bold text-white hover:bg-[#1557c0] disabled:opacity-50"
        >
          {busy === 'fax' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          솔라피 웹팩스 보내기 ({kbFax})
        </button>
        <button
          type="button"
          onClick={() => void saveForMobileFax()}
          disabled={!pdfFile || Boolean(busy)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#93c5fd] bg-white px-3 py-2 text-[12.5px] font-bold text-[#1b64da] hover:bg-[#e8f3ff] disabled:opacity-50"
        >
          {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          모바일팩스용 PDF 저장/공유
        </button>
        <button
          type="button"
          onClick={() => void copyFax()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? '복사됨' : `FAX ${kbFax} 복사`}
        </button>
      </div>

      {!pdfFile ? (
        <p className="mt-1.5 text-[11.5px] text-[#64748b]">동의서 PDF를 올리면 팩스 발송·저장 버튼이 켜집니다.</p>
      ) : null}

      {message ? (
        <div
          role="status"
          className={[
            'mt-2 flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[12px] font-semibold leading-4',
            toneClass[message.tone]
          ].join(' ')}
        >
          {message.tone === 'ok' ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : message.tone === 'error' ? (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span className="min-w-0 flex-1 break-words">{message.text}</span>
        </div>
      ) : null}

      {faxNotConfigured ? (
        <p className="mt-1.5 text-[11.5px] leading-4 text-[#64748b]">
          운영 설정 위치: Supabase Dashboard → Project Settings → Edge Functions → Secrets. 설정 후 엣지 함수{' '}
          <code className="rounded bg-slate-100 px-1">send-claim-fax</code>를 재배포하면 이 버튼으로 바로 발송됩니다.
        </p>
      ) : null}
    </section>
  )
}
