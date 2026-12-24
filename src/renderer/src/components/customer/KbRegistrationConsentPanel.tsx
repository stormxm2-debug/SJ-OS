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
  buildRegistrationConsentValuesForSlots
} from '@renderer/services/insurance-claim/registrationConsentForm'
import {
  REGISTRATION_CONSENT_KB_TARGET,
  registrationConsentInsurersFor,
  type RegistrationConsentInsurer
} from '@renderer/services/insurance-claim/registrationConsentDefaults'
import type { PreConsent } from '@renderer/services/insurance-claim/registrationPreConsent'
import { deletePreConsent, loadPreConsent, markConsentFaxed } from '@renderer/services/commercial/registrationPreConsentService'
import type { CustomerRegistration } from '@renderer/services/commercial/registrationService'
import KbPreConsentStatus from '@renderer/components/customer/KbPreConsentStatus'

/**
 * 손해보험 고객등록 동의서 패널(11곳) — 고객등록 대기 카드 안에 붙는다.
 *
 * 카드의 보험사(KB·삼성·DB·현대·메리츠·한화·롯데·NH농협·흥국·하나·라이나) 중 슬롯이 등록된
 * 보험사를 골라(1곳이면 자동 선택) 그 보험사의 실측 슬롯 세트로 동의서를 채운다.
 * 순서: SJ 인증번호(그 보험사만) → 동의서 PDF 올리기 → 동의함 N곳 체크(기본 ON) +
 *       서명 패드 → 솔라피 웹팩스 발송 / 모바일팩스용 PDF 저장·공유 / FAX 복사.
 *
 * 공식 접수 FAX 를 확인하지 못한 보험사(메리츠화재·한화손해보험·현대해상)는 'FAX 미확인'으로
 * 표시하고 솔라피 발송·FAX 복사 버튼을 막는다 — 체크·작성일·서명 자동 채움과 PDF 저장은 그대로 된다.
 *
 * 휴대폰에서 받아 둔 고객 서명이 있으면(registration_pre_consents) 그 동의 항목·이름·서명을 그대로 쓰고,
 * 팩스 접수가 끝나면 '(보험사) 승인 대기'로 표시한다(저장된 서명은 이때 지워진다).
 *
 * 🔒 여기서 직접 그린 서명과 업로드 PDF 원본은 화면 메모리 state 에만 둔다(화면을 벗어나면 사라진다).
 *    단, 팩스로 보낸 완성 PDF(서명 포함)는 createAndSendFax 가 claim-fax 보관함에 접수 기록으로 남긴다.
 */

type BusyKind = 'fax' | 'save' | null
type PanelMessage = { tone: 'ok' | 'error' | 'info'; text: string } | null

function buildFilenameTag(insurer: RegistrationConsentInsurer): string {
  return insurer.key === 'kb손해' ? 'KB' : insurer.name
}

export default function KbRegistrationConsentPanel({
  reg
}: {
  reg: CustomerRegistration
}): JSX.Element | null {
  const { id: registrationId, customerId, customerName } = reg
  const insurers = registrationConsentInsurersFor(reg.insurers)
  const [pickedKey, setPickedKey] = useState('')
  const current = insurers.find((i) => i.key === pickedKey) ?? insurers[0]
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

  const checkCount = current?.checkCount ?? 0

  const reloadPreConsent = useCallback(async (): Promise<void> => {
    if (!checkCount) return
    const res = await loadPreConsent(registrationId, customerName, checkCount)
    setPreConsent(res.check?.ok ? res.check.consent : null)
    setPreConsentNotice(res.check && !res.check.ok ? `받아 둔 서명을 쓸 수 없습니다 — ${res.check.reason}` : null)
  }, [registrationId, customerName, checkCount])
  useEffect(() => void reloadPreConsent(), [reloadPreConsent])

  if (!current) return null

  const insurerLabel = current.name
  const target = current.target || REGISTRATION_CONSENT_KB_TARGET
  const fax = current.fax
  const faxConfirmed = current.faxConfirmed && Boolean(fax)
  const pages = current.pages
  const canRecall = insurers.length > 1

  const pickInsurer = (key: string): void => {
    if (busy || key === current.key) return
    setPickedKey(key)
    setPdfFile(null)
    setMessage(null)
    setFaxNotConfigured(false)
    setCopied(false)
  }

  const redoSignature = async (): Promise<void> => {
    if (busy || !window.confirm('받아 둔 고객 서명을 지우고 다시 받을까요?')) return
    const res = await deletePreConsent(registrationId)
    if (res.ok) await reloadPreConsent()
    else setMessage({ tone: 'error', text: res.error ?? '저장된 고객 서명을 지우지 못했습니다.' })
  }

  // 받아 둔 서명이 있으면 고객이 고른 항목·서명·서명한 날짜를 쓴다.
  const consentDate = preConsent ? new Date(preConsent.signedAt) : new Date()
  const consentSummary = preConsent
    ? `고객이 동의한 ${preConsent.agreedItems.length}/${checkCount}곳`
    : consentChecks
      ? `${checkCount}곳 V체크`
      : '비움'
  const hasSignature = Boolean(preConsent || signatureDataUrl)
  const dateValues = buildRegistrationConsentValuesForSlots(consentDate, current.slots)
  const dateLabel =
    dateValues.registrationDate ??
    `${consentDate.getFullYear()}.${dateValues.registrationMM}.${dateValues.registrationDD}`

  const acceptFile = (file: File | null | undefined): void => {
    if (!file) return
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
    if (!isPdf) {
      setMessage({ tone: 'error', text: `${insurerLabel} 고객등록 동의서 PDF 파일만 올릴 수 있습니다.` })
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
    return `${buildFilenameTag(current)}고객등록동의서_${name}_${formatClaimDateStamp(new Date())}.pdf`
  }

  const buildFilledPdf = async (): Promise<{ bytes: Uint8Array; filename: string } | null> => {
    if (!pdfFile) {
      setMessage({ tone: 'error', text: `먼저 ${insurerLabel} 고객등록 동의서 PDF를 올려주세요.` })
      return null
    }
    try {
      const original = await pdfFile.arrayBuffer()
      const bytes = await buildRegistrationConsentPdf(original, {
        date: consentDate,
        slots: current.slots,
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
    if (!faxConfirmed) {
      setMessage({
        tone: 'info',
        text: `${insurerLabel} 공식 접수 FAX가 확인되지 않아 솔라피 발송을 할 수 없습니다. [모바일팩스용 PDF 저장/공유]로 받아 직접 보내 주세요.`
      })
      return
    }
    if (!pdfFile) {
      setMessage({ tone: 'error', text: `먼저 ${insurerLabel} 고객등록 동의서 PDF를 올려주세요.` })
      return
    }
    const confirmed = window.confirm(
      [
        `${insurerLabel} 고객등록 동의서(${pages}쪽)를 ${fax}으로 팩스 발송합니다.`,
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
      targets: [{ insurer: target, fileIndexes: [0] }],
      customerId: customerId ?? null,
      customerName: customerName ?? null,
      consent: true,
      note: `${insurerLabel} 고객등록 동의서`,
      fileDocTypes: ['고객등록동의서']
    })
    // 접수가 끝났으면 '(보험사) 승인 대기'로 표시한다 — 받아 둔 서명도 함께 지워진다.
    const marked = res.ok ? await markConsentFaxed(registrationId) : null
    setBusy(null)

    if (res.ok) {
      const warns = [
        ...(res.warnings ?? []),
        ...(marked && !marked.ok ? ['팩스 접수 표시를 저장하지 못했습니다 — 같은 고객에게 다시 보내지 않도록 확인해 주세요'] : [])
      ]
      const warn = warns.length ? ` 참고: ${warns.join(' / ')}` : ''
      setMessage({ tone: 'ok', text: `${insurerLabel} ${fax}으로 팩스 발송을 접수했습니다.${warn}` })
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
    setBusy(null)
    if (!built) return
    const res = await saveClaimPdf(built.bytes, built.filename)
    if (res.mode === 'cancelled') {
      setMessage({ tone: 'info', text: '공유가 취소되었습니다.' })
    } else if (res.mode === 'share') {
      setMessage({ tone: 'ok', text: '채운 동의서 PDF를 공유 창으로 넘겼습니다. 모바일팩스에서 전송해 주세요.' })
    } else {
      setMessage({ tone: 'ok', text: `${built.filename} 파일을 저장했습니다. 모바일팩스에 첨부해 보내주세요.` })
    }
  }

  const copyFax = async (): Promise<void> => {
    if (!faxConfirmed) return
    if (await copyText(fax)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } else {
      setMessage({ tone: 'error', text: `팩스번호 ${fax}을(를) 복사하지 못했습니다. 길게 눌러 직접 복사해 주세요.` })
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
        <div className="text-[13.5px] font-extrabold text-[#0e1e3a]">{insurerLabel} 고객등록 동의서 자동 채움</div>
        <span
          className={[
            'rounded-full px-2 py-0.5 text-[11px] font-bold',
            faxConfirmed ? 'bg-[#e8f3ff] text-[#1b64da]' : 'bg-amber-100 text-amber-800'
          ].join(' ')}
        >
          {faxConfirmed ? `FAX ${fax}` : 'FAX 미확인'}
        </span>
      </div>
      <p className="mt-1 text-[11.5px] leading-4 text-[#64748b]">
        공식 {pages}쪽 동의서 PDF를 올리면 동의함·작성일·서명을 채웁니다. 팩스로 보낸 동의서 사본(서명 포함)은 접수 기록으로
        서버에 보관됩니다.
      </p>

      {/* 카드에 보험사가 여러 곳이면 어느 보험사 동의서를 채울지 고른다 — 슬롯·OTP·FAX 가 모두 그 보험사 기준 */}
      {canRecall ? (
        <div className="mt-2 flex flex-wrap gap-1" role="tablist" aria-label="보험사 선택">
          {insurers.map((i) => {
            const active = i.key === current.key
            return (
              <button
                key={i.key}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={Boolean(busy)}
                onClick={() => pickInsurer(i.key)}
                className={[
                  'rounded-lg border px-2 py-1 text-[11.5px] font-bold transition disabled:opacity-50',
                  active
                    ? 'border-[#1b64da] bg-[#1b64da] text-white'
                    : 'border-[#cbd5e1] bg-white text-[#475569] hover:bg-[#f1f5f9]'
                ].join(' ')}
              >
                {i.name}
                {i.faxConfirmed ? '' : ' · FAX 미확인'}
              </button>
            )
          })}
        </div>
      ) : null}

      {!faxConfirmed ? (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11.5px] leading-4 text-amber-900">
          {current.faxMemo || `${insurerLabel} 공식 접수 FAX가 확인되지 않았습니다.`} 체크·작성일·서명 자동 채움과 PDF 저장은
          바로 쓸 수 있고, 팩스는 받은 PDF를 모바일팩스로 직접 보내 주세요.
        </p>
      ) : null}

      {/* 이 카드는 선택한 보험사 전용 — 그 보험사 OTP만 표시(다른 보험사 번호는 제외) */}
      <div className="mt-2.5">
        <OtpLiveStrip insurer={insurerLabel} />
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
            {pdfFile ? '다른 PDF 올리기' : '동의서 PDF 올리기'}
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
          <span className="text-[11.5px] text-[#64748b]">
            {insurerLabel} {pages}쪽 동의서 · 여기로 드래그해도 됩니다 (PDF, 메모리 처리)
          </span>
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
              {checkCount} · 팩스 접수 후 저장된 서명은 지워집니다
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
        <KbPreConsentStatus reg={reg} insurerName={insurerLabel} onSigned={() => void reloadPreConsent()} />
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
            동의함 {checkCount}곳 일괄 V체크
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
          disabled={!pdfFile || Boolean(busy) || !faxConfirmed}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1b64da] px-3 py-2 text-[12.5px] font-bold text-white hover:bg-[#1557c0] disabled:opacity-50"
        >
          {busy === 'fax' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          솔라피 웹팩스 보내기 ({faxConfirmed ? fax : 'FAX 미확인'})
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
          disabled={!faxConfirmed}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? '복사됨' : faxConfirmed ? `FAX ${fax} 복사` : 'FAX 미확인'}
        </button>
      </div>

      {!pdfFile ? (
        <p className="mt-1.5 text-[11.5px] text-[#64748b]">동의서 PDF를 올리면 저장 버튼이 켜집니다.</p>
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
