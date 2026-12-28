import { useState } from 'react'
import { Loader2, Check, MessageSquareText, Link2, Fingerprint, Wrench } from 'lucide-react'
import { buildHyphenShareText } from '@shared/insurance/hyphenHealthLink'
import { phoneProblem } from '@shared/insurance/hiraLinkSms'
import { BRAND, brandSiteUrl } from '@renderer/brand/brand'
import { copyText } from '@renderer/services/share/clipboard'
import { createHyphenHealthLink } from '@renderer/services/health-record/hyphenHealthService'
import { createHiraUploadLink } from '@renderer/services/health-record/hiraUploadService'
import { buildHiraUploadShareText, kindLabelOf } from '@renderer/services/health-record/hiraUploadLink'
import { quickLinkName, quickSmsHref } from '@renderer/services/health-record/hiraQuickSend'
import type { UploadKind } from '@renderer/services/health-record/healthUploadService'

/**
 * 건강기록 조회 — [수동 모드] 대안 3종(자동 문자가 안 될 때 바로 쓰는 백업).
 *   1) 카톡 문구 복사       — 간편인증 링크를 만들어(이름 없어도 '고객') 안내 문구를 클립보드에 복사
 *   2) 문자 앱으로 열기     — 휴대폰 문자 앱을 번호·문구·링크 미리 채워서 연다(sms:)
 *   3) 0원 PDF 업로드 링크  — 간편인증이 안 될 때 고객이 심평원 PDF를 직접 올리는 링크 만들기/복사
 *
 * 1줄 발송이 이미 링크를 만들었으면(existingHyphenLink) 같은 링크를 그대로 쓴다 —
 * 요청 행을 중복으로 만들지 않는다. 이름은 비어 있어도 되고, 링크 행에는 '고객'으로 저장된다.
 */

export interface ManualLink {
  url: string
  shareText: string
}

export default function HiraManualModePanel({
  phone,
  customerName,
  customerId,
  kind,
  existingHyphenLink = null,
  onClose
}: {
  /** 1줄 바에 입력된 번호(문자 앱 열기에 쓴다) */
  phone: string
  /** ①에서 고르거나 입력한 고객 이름 — 비어 있어도 된다 */
  customerName: string
  customerId?: string
  /** ②에서 고른 자료 종류 — 0원 PDF 업로드 링크 종류에 쓴다 */
  kind: UploadKind
  /** 1줄 발송이 이미 만든 간편인증 링크 — 있으면 새로 만들지 않고 재사용 */
  existingHyphenLink?: ManualLink | null
  onClose?: () => void
}): JSX.Element {
  const [createdHyphen, setCreatedHyphen] = useState<ManualLink | null>(null)
  const [hyphenBusy, setHyphenBusy] = useState(false)
  const [hyphenCopied, setHyphenCopied] = useState(false)
  const [hyphenError, setHyphenError] = useState<string | null>(null)
  const [pdf, setPdf] = useState<ManualLink | null>(null)
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfCopied, setPdfCopied] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)

  const phoneOk = phoneProblem(phone) === null
  const origin = (): string => brandSiteUrl(BRAND, typeof window !== 'undefined' ? window.location.origin : '')
  const name = customerName.trim()

  const shareFor = (url: string): string => buildHyphenShareText({ customerName: name, brandName: BRAND.name, url })
  const hyphen: ManualLink | null =
    createdHyphen ?? (existingHyphenLink ? { url: existingHyphenLink.url, shareText: existingHyphenLink.shareText || shareFor(existingHyphenLink.url) } : null)

  /** 간편인증 링크 — 1줄 발송이 만든 링크 → 이미 만든 링크 → 없으면 이름 없이('고객') 새로 발급. */
  const ensureHyphen = async (): Promise<ManualLink | null> => {
    if (hyphen) return hyphen
    if (hyphenBusy) return null
    setHyphenBusy(true)
    setHyphenError(null)
    const res = await createHyphenHealthLink({ customerId: customerId || undefined, customerName: quickLinkName(customerName), appOrigin: origin() })
    setHyphenBusy(false)
    if (!res.ok || !res.url) {
      setHyphenError(res.error ?? '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.')
      return null
    }
    const next = { url: res.url, shareText: shareFor(res.url) }
    setCreatedHyphen(next)
    return next
  }

  /** 1) 카톡 문구 복사 — 링크를 만들거나 재사용하고 안내 문구를 클립보드에 복사. */
  const copyKakao = async (): Promise<void> => {
    const l = await ensureHyphen()
    if (!l) return
    setHyphenCopied(await copyText(l.shareText))
  }

  /** 2) 문자 앱으로 열기 — 번호가 맞고 링크가 준비되면 곧바로 sms: 링크가 나타난다(번호가 틀리면 안내). */
  const prepareSms = async (): Promise<void> => {
    const problem = phoneProblem(phone)
    if (problem) {
      setHyphenError(problem)
      return
    }
    await ensureHyphen()
  }

  /** 3) 0원 PDF 업로드 링크 만들기 / 복사 — 만든 뒤에는 다시 누르면 복사만 한다. */
  const makeOrCopyPdf = async (): Promise<void> => {
    if (pdf) {
      setPdfCopied(await copyText(pdf.shareText))
      return
    }
    if (pdfBusy) return
    setPdfBusy(true)
    setPdfError(null)
    const uploadKind = kind === 'medicine' ? 'medicine' : 'medical-history'
    const res = await createHiraUploadLink({
      customerId: customerId || undefined,
      customerName: quickLinkName(customerName),
      kind: uploadKind,
      appOrigin: origin()
    })
    setPdfBusy(false)
    if (!res.ok || !res.url) {
      setPdfError(res.error ?? '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.')
      return
    }
    const next = {
      url: res.url,
      shareText: buildHiraUploadShareText({ customerName: name, brandName: BRAND.name, url: res.url, kindLabel: kindLabelOf(uploadKind) })
    }
    setPdf(next)
    setPdfCopied(await copyText(next.shareText))
  }

  const actionCls =
    'inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg px-3 text-[13.5px] font-extrabold transition disabled:opacity-60'
  const boxCls = 'mt-2 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2.5'
  const noteCls = 'mt-1 text-[11.5px] leading-relaxed text-[#64748b]'
  const textareaCls = 'mt-1.5 w-full resize-none rounded-lg border border-[#e2e8f0] bg-white p-2.5 text-[12px] leading-5 text-[#0f172a]'

  return (
    <div id="hira-manual-panel" data-testid="hira-manual-panel" className="mt-3 rounded-xl border border-[#cbd5e1] bg-white p-3">
      <div className="flex items-center gap-2">
        <Wrench className="h-4 w-4 shrink-0 text-[#b0821f]" />
        <span className="text-[13.5px] font-extrabold text-[#0e1e3a]">수동 모드</span>
        <span className="min-w-0 text-[11.5px] text-[#64748b]">자동 문자가 안 될 때 바로 쓰는 3가지</span>
        {onClose ? (
          <button type="button" onClick={onClose} className="ml-auto shrink-0 rounded-lg px-2 py-1 text-[12px] font-bold text-[#64748b] hover:bg-[#f1f5f9]">
            닫기
          </button>
        ) : null}
      </div>

      {/* 1) 카톡 문구 복사 */}
      <div className={boxCls}>
        <button
          id="hyphen-auth-link-btn"
          type="button"
          onClick={() => void copyKakao()}
          disabled={hyphenBusy}
          className={`${actionCls} bg-[#2272eb] text-white hover:brightness-110`}
        >
          {hyphenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : hyphenCopied ? <Check className="h-4 w-4" /> : <Fingerprint className="h-4 w-4" />}
          {hyphenBusy ? '링크 만드는 중…' : hyphenCopied ? '복사됨 · 다시 복사' : '카톡 문구 복사'}
        </button>
        <p className={noteCls}>간편인증 링크를 만들어 카톡에 붙여넣을 안내 문구를 복사합니다. 이름은 비워도 돼요.</p>
        {hyphenError ? (
          <p role="alert" className="mt-1.5 rounded-lg bg-[#ffe4e6] px-2.5 py-2 text-[12px] font-semibold text-[#be123c]">
            {hyphenError}
          </p>
        ) : null}
        {hyphen ? (
          <textarea readOnly value={hyphen.shareText} rows={5} aria-label="고객에게 보낼 간편인증 안내 문구와 링크" className={textareaCls} />
        ) : null}
      </div>

      {/* 2) 문자 앱으로 열기 (sms:) */}
      <div className={boxCls}>
        {hyphen && phoneOk ? (
          <a
            id="hira-manual-sms-btn"
            href={quickSmsHref({ phone, url: hyphen.url, customerName, brandName: BRAND.name })}
            className={`${actionCls} border border-[#0e1e3a] bg-white text-[#0e1e3a] hover:bg-[#f1f5f9]`}
          >
            <MessageSquareText className="h-4 w-4 text-[#1b64da]" />
            문자 앱으로 열기 (sms:)
          </a>
        ) : (
          <button
            id="hira-manual-sms-btn"
            type="button"
            onClick={() => void prepareSms()}
            disabled={hyphenBusy}
            className={`${actionCls} border border-[#0e1e3a] bg-white text-[#0e1e3a] hover:bg-[#f1f5f9]`}
          >
            {hyphenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageSquareText className="h-4 w-4 text-[#1b64da]" />}
            문자 앱으로 열기 (sms:)
          </button>
        )}
        <p className={noteCls}>
          {hyphen && phoneOk
            ? '휴대폰 문자 앱이 열리고 번호·문구·링크가 미리 채워집니다.'
            : '위 1줄 바에 010 번호를 넣으면 문자 앱이 번호·문구·링크를 미리 채워 열립니다.'}
        </p>
      </div>

      {/* 3) 0원 PDF 업로드 링크 만들기 / 복사 */}
      <div className={boxCls}>
        <button
          id="hira-upload-link-btn"
          type="button"
          onClick={() => void makeOrCopyPdf()}
          disabled={pdfBusy}
          className={`${actionCls} bg-[#0e1e3a] text-white hover:opacity-90`}
        >
          {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : pdfCopied ? <Check className="h-4 w-4 text-[#e6c877]" /> : <Link2 className="h-4 w-4 text-[#e6c877]" />}
          {pdfBusy ? '링크 만드는 중…' : pdfCopied ? '복사됨 · 다시 복사' : '0원 PDF 업로드 링크 만들기 / 복사'}
        </button>
        <p className={noteCls}>간편인증이 안 되면 고객이 심평원 PDF를 직접 올리는 0원 링크를 보냅니다. (24시간 1회용)</p>
        {pdfError ? (
          <p role="alert" className="mt-1.5 rounded-lg bg-[#ffe4e6] px-2.5 py-2 text-[12px] font-semibold text-[#be123c]">
            {pdfError}
          </p>
        ) : null}
        {pdf ? (
          <textarea readOnly value={pdf.shareText} rows={4} aria-label="고객에게 보낼 PDF 업로드 안내 문구와 링크" className={textareaCls} />
        ) : null}
      </div>
    </div>
  )
}
