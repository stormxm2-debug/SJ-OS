import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Loader2,
  PenLine,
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
import {
  createAndSendFax,
  listMyFaxSubmissions,
  markFaxReceiptConfirmed,
  type FaxSubmissionSummary,
  type FaxTargetStatus
} from '@renderer/services/insurance-claim/claimFaxService'
import {
  CLAIM_FAX_RECEIPT_CHECKBOX_LABEL,
  CLAIM_FAX_STAGE_LABEL,
  CLAIM_FAX_STAGE_NOTE,
  CLAIM_FAX_STATUS_LABEL,
  CLAIM_FAX_UNKNOWN_BLOCK_MESSAGE,
  blocksResendUntilReceiptCheck,
  claimFaxTargetDetail,
  faxConfirmLast4Matches,
  faxLast4
} from '@shared/insurance/claimFaxStatus'
import {
  buildRegistrationConsentPdf,
  buildRegistrationConsentValuesForSlots
} from '@renderer/services/insurance-claim/registrationConsentForm'
import {
  consentSlotsForCustomer,
  REGISTRATION_CONSENT_KB_TARGET,
  registrationConsentInsurersFor,
  type RegistrationConsentInsurer
} from '@renderer/services/insurance-claim/registrationConsentDefaults'
import {
  agreedItemsForInsurer,
  isAllAgreedForInsurer,
  isSignedToday,
  isUnder14,
  missingSignatureReason,
  signedDayLabel,
  type PreConsent
} from '@renderer/services/insurance-claim/registrationPreConsent'
import {
  deletePreConsent,
  loadPreConsent,
  markConsentFaxed,
  requestConsentFaxResend
} from '@renderer/services/commercial/registrationPreConsentService'
import {
  faxSignatureMark,
  parseRegistrationFaxFailureNote,
  parseRegistrationFaxResendNote
} from '@shared/insurance/registrationFaxNote'
import type { CustomerRegistration } from '@renderer/services/commercial/registrationService'
import KbPreConsentStatus from '@renderer/components/customer/KbPreConsentStatus'

/**
 * 손해보험 고객등록 동의서 패널(11곳) — 고객등록 대기 카드 안에 붙는다.
 *
 * 카드의 보험사(KB·삼성·DB·현대·메리츠·한화·롯데·NH농협·흥국·하나·라이나) 중 슬롯이 등록된
 * 보험사를 골라(1곳이면 자동 선택) 그 보험사의 실측 슬롯 세트로 동의서를 채운다.
 *
 * **일괄 동의서 서명**: 고객에게 한 번만 서명받으면(위 [일괄 동의서 서명 받기] 대화상자 —
 * PC 마우스·휴대폰 터치 모두 가능) 그 서명을 이 요청의 모든 보험사 탭이 자동으로 재사용한다.
 * 손해보험사마다 동의함 개수가 달라(8~12곳) 저장된 일괄 동의 번호를 각 보험사 기준으로
 * 매핑한다(agreedItemsForInsurer — 그 보험사에 없는 번호는 건너뛴다).
 * 탭을 바꿔도 저장된 서명은 그대로 남고, 필요하면 이 화면의 서명 패드에서 다시 그려
 * 개별 보험사 동의서를 채워 PDF 로 저장할 수 있다.
 *
 * 순서: 일괄 서명 → SJ 인증번호(그 보험사만) → 동의서 PDF 올리기 → 동의함 N곳 체크(기본 ON) +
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

type BusyKind = 'fax' | 'save' | 'fax-check' | null
type PanelMessage = { tone: 'ok' | 'error' | 'info'; text: string } | null

function buildFilenameTag(insurer: RegistrationConsentInsurer): string {
  return insurer.key === 'kb손해' ? 'KB' : insurer.name
}

export default function KbRegistrationConsentPanel({
  reg,
  allowPostFaxRegister = false
}: {
  reg: CustomerRegistration
  /** 승인 대기 카드에 [KB 승인됨 · 고객등록 진행] 버튼을 보여 준다(관리자·총무만 true) */
  allowPostFaxRegister?: boolean
}): JSX.Element | null {
  const { id: registrationId, customerId, customerName } = reg
  const rrn = reg.customer?.rrn
  // 만 14세 미만은 본인 칸을 비우고 법정대리인 칸에 부모 서명을 넣는다.
  const under14 = isUnder14(rrn)
  const insurers = registrationConsentInsurersFor(reg.insurers)
  const [pickedKey, setPickedKey] = useState('')
  const current = insurers.find((i) => i.key === pickedKey) ?? insurers[0]
  const [pdfFile, setPdfFile] = useState<File | null>(null)
  const [consentChecks, setConsentChecks] = useState(true)
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null)
  const [padOpen, setPadOpen] = useState(false)
  const [busy, setBusy] = useState<BusyKind>(null)
  const [message, setMessage] = useState<PanelMessage>(null)
  const [faxNotConfigured, setFaxNotConfigured] = useState(false)
  const [copied, setCopied] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [preConsent, setPreConsent] = useState<PreConsent | null>(null)
  const [preConsentNotice, setPreConsentNotice] = useState<string | null>(null)
  // 팩스 안전 가드 — 발송 전 번호 재확인(끝 4자리) · 최근 발송 상태(결과불명 잠금) · 총무 수신 확인 체크
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [confirmLast4, setConfirmLast4] = useState('')
  const [lastSend, setLastSend] = useState<FaxSubmissionSummary | null>(null)
  // 결과불명 응답(시간초과·네트워크 오류)을 받은 직후에는 서버 행 갱신을 기다리지 않고 바로 잠근다.
  const [unknownHold, setUnknownHold] = useState(false)
  const [receiptBusy, setReceiptBusy] = useState(false)
  const [receiptNote, setReceiptNote] = useState<string | null>(null)
  // '발송 확인 필요'에 답한 직후 — 목록이 새로 내려올 때까지 같은 안내를 다시 띄우지 않는다.
  const [faxDecision, setFaxDecision] = useState<{ note: string; text: string } | null>(null)
  // 메모가 바뀌면 답을 비운다 — 다시 보낸 팩스가 또 '확인 필요'가 되면 안내가 다시 떠야 한다.
  useEffect(() => setFaxDecision(null), [reg.note])

  const checkCount = current?.checkCount ?? 0
  const insurerCount = insurers.length
  const insurerNames = insurers.map((i) => i.name)
  const maxCheckCount = insurers.reduce((n, i) => Math.max(n, i.checkCount), 0)

  // 저장된 일괄 서명은 어느 보험사 탭에서도 같은 행 하나 — 보험사별 개수가 아닌 공통 상한(1~12)으로 읽는다.
  const reloadPreConsent = useCallback(async (): Promise<void> => {
    if (!insurerCount) return
    const res = await loadPreConsent(registrationId, customerName)
    const reason = !res.check ? null : res.check.ok ? missingSignatureReason(res.check.consent, rrn) : res.check.reason
    setPreConsent(res.check?.ok && !reason ? res.check.consent : null)
    setPreConsentNotice(reason ? `받아 둔 서명을 쓸 수 없습니다 — ${reason}` : null)
  }, [registrationId, customerName, insurerCount, rrn])
  useEffect(() => void reloadPreConsent(), [reloadPreConsent, reg])

  // 이 고객·보험사의 최근 동의서 팩스 제출을 찾아 발송 상태(결과불명 잠금 포함)를 보여 준다.
  const lookupInsurer = current?.name ?? ''
  const lookupTarget = current?.target || REGISTRATION_CONSENT_KB_TARGET
  const refreshLastSend = useCallback(async (): Promise<void> => {
    if (!lookupTarget || !customerName) return
    const res = await listMyFaxSubmissions(10)
    if (!res.configured) return
    const note = `${lookupInsurer} 고객등록 동의서`
    const hit = res.items.find(
      (it) =>
        it.note === note &&
        it.customerName === customerName &&
        it.targets.some((t) => t.insurer === lookupTarget)
    )
    setLastSend(hit ?? null)
  }, [lookupTarget, customerName, lookupInsurer])
  useEffect(() => void refreshLastSend(), [refreshLastSend, reg])

  if (!current) return null

  const insurerLabel = current.name
  const target = current.target || REGISTRATION_CONSENT_KB_TARGET
  const fax = current.fax
  const faxConfirmed = current.faxConfirmed && Boolean(fax)
  const pages = current.pages
  const canRecall = insurers.length > 1
  // 최근 발송 상태 — 결과불명인데 총무 수신 확인이 없으면 재발송·PDF 대체 발송을 막는다.
  const targetStatuses: FaxTargetStatus[] = (lastSend?.targets ?? []).filter((t) => t.insurer === target)
  const latestTarget: FaxTargetStatus | null = targetStatuses.length ? targetStatuses[targetStatuses.length - 1] : null
  const blockedTargets = targetStatuses.filter((t) => blocksResendUntilReceiptCheck(t))
  const blockedByUnknown = blockedTargets.length > 0 || unknownHold
  const receiptCheckedUnknown = targetStatuses.some((t) => t.status === 'unknown' && Boolean(t.receiptConfirmedAt))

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
    if (res.ok) {
      setSignatureDataUrl(null)
      setPadOpen(false)
      await reloadPreConsent()
    } else setMessage({ tone: 'error', text: res.error ?? '저장된 고객 서명을 지우지 못했습니다.' })
  }

  // 저장된 일괄 서명을 이 보험사의 동의함 개수에 맞춘다(예: [1..12] → KB 1..9 · 하나 1..8 · 롯데 1..12).
  const mappedAgreed = preConsent ? agreedItemsForInsurer(preConsent.agreedItems, checkCount) : []
  const coversCurrent = preConsent ? isAllAgreedForInsurer(preConsent.agreedItems, checkCount) : false
  // 이 화면에서 새로 그린 서명이 있으면 저장된 서명보다 우선한다(모든 보험사 탭 공용).
  const usingPreConsent = Boolean(preConsent) && !signatureDataUrl
  const savedSignature = (under14 ? preConsent?.guardian?.signatureDataUrl : preConsent?.signatureDataUrl) ?? null
  const fillSlots = consentSlotsForCustomer(current, under14)
  const canSign = fillSlots.some((s) => s.kind === 'signature')
  const effectiveSignature = !canSign ? null : usingPreConsent ? savedSignature : signatureDataUrl
  // 워커가 남긴 팩스 실패 메모 — 팩스 접수 전이면 화면에 '아직 안 나감 / 확인 필요' 상태와 재시도 안내를 띄운다.
  const faxFailureNote =
    reg.status === 'requested' && !reg.consentFaxedAt ? parseRegistrationFaxFailureNote(reg.note) : null
  const currentMark = faxSignatureMark(preConsent?.signedAt)
  // 새로 서명받았으면 예전 서명의 '확인 필요'는 더 이상 이 요청을 막지 않는다.
  const staleFailure = Boolean(currentMark && faxFailureNote?.signatureMark && faxFailureNote.signatureMark !== currentMark)
  const faxFailure = staleFailure || faxDecision?.note === (reg.note ?? '') ? null : faxFailureNote
  const resendRequested =
    reg.status === 'requested' &&
    !reg.consentFaxedAt &&
    Boolean(currentMark) &&
    parseRegistrationFaxResendNote(reg.note)?.signatureMark === currentMark

  /** '발송 확인 필요' — 사람이 엔팩스 발송결과를 본 뒤 나갔음/안 나갔음을 알려 준다. */
  const decideUnconfirmedFax = async (sent: boolean): Promise<void> => {
    if (busy) return
    const ask = sent
      ? '엔팩스 발송결과에서 이 팩스가 나간 것을 확인하셨나요?\n\n팩스는 다시 보내지 않고 접수(승인 대기)로 표시합니다. 저장된 고객 서명은 지워집니다.'
      : '엔팩스 발송결과에서 이 팩스가 나가지 않은 것을 확인하셨나요?\n\n확인하지 않고 누르면 같은 팩스가 두 번 나갈 수 있습니다. PC 워커가 켜져 있으면 바로 다시 보냅니다.'
    if (!window.confirm(ask)) return
    setBusy('fax-check')
    setMessage(null)
    const res = sent
      ? { ...(await markConsentFaxed(registrationId)), error: '접수 표시를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
      : await requestConsentFaxResend({ registrationId, signedAt: preConsent?.signedAt ?? '', note: reg.note })
    setBusy(null)
    if (!res.ok) {
      setMessage({ tone: 'error', text: res.error ?? '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' })
      return
    }
    setFaxDecision({
      note: reg.note ?? '',
      text: sent
        ? '팩스 접수(승인 대기)로 표시했습니다. 같은 팩스는 다시 보내지 않습니다.'
        : '다시 보내기를 요청했습니다. PC 워커가 켜져 있으면 곧 다시 보냅니다.'
    })
    await reloadPreConsent()
  }

  // 받아 둔 서명이 있으면 고객이 고른 항목·서명·서명한 날짜를 쓴다.
  const consentDate = preConsent ? new Date(preConsent.signedAt) : new Date()
  const consentSummary = usingPreConsent
    ? `고객 동의 ${mappedAgreed.length}/${checkCount}곳${coversCurrent ? ' 전체' : ''}`
    : consentChecks
      ? `${checkCount}곳 V체크`
      : '비움'
  const hasSignature = Boolean(effectiveSignature)
  const savedAgreedCount = preConsent ? agreedItemsForInsurer(preConsent.agreedItems, maxCheckCount).length : 0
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
        slots: fillSlots,
        guardianName: under14 ? preConsent?.guardian?.name : undefined,
        ...(usingPreConsent
          ? {
              // 일괄 서명 1건이 탭을 바꿔도 그대로 — 그 보험사 개수에 맞춰 매핑한 항목만 V체크
              agreedItems: mappedAgreed,
              signerName: preConsent!.signerName,
              signatureDataUrl: savedSignature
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
    if (blockedByUnknown) {
      setMessage({ tone: 'error', text: CLAIM_FAX_UNKNOWN_BLOCK_MESSAGE })
      return
    }
    // 발송 전 팩스번호 재확인 — 직원이 입력한 끝 4자리가 화면에 보여 준 번호와 맞아야 보낸다.
    if (!faxConfirmLast4Matches(confirmLast4, fax)) {
      setMessage({ tone: 'error', text: '발송 전에 받는 팩스번호 끝 4자리를 다시 확인해 주세요.' })
      return
    }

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
      fileDocTypes: ['고객등록동의서'],
      confirmFaxLast4: confirmLast4.replace(/\D/g, '').slice(-4)
    })
    setConfirmOpen(false)
    setConfirmLast4('')
    // 접수가 끝났으면 '(보험사) 승인 대기'로 표시한다 — 받아 둔 서명도 함께 지워진다.
    // 단, 일괄 서명 요청은 접수 표시가 요청 전체에 하나뿐이라 여러 보험사일 때는 자동 표시하지 않는다
    // (한 곳만 보냈다고 나머지까지 끝난 것처럼 보이거나 공용 서명이 지워지면 안 된다).
    // 결과불명(uncertain)이면 접수 표시를 하지 않는다 — 팩스가 나갔는지 아직 모른다.
    const marked = res.ok && !res.uncertain && insurerCount === 1 ? await markConsentFaxed(registrationId) : null
    setBusy(null)
    void refreshLastSend()

    if (res.uncertain) {
      // 결과불명 — 총무 수신 여부 확인 완료 전까지 재발송·PDF 대체 발송을 막는다(위 잠금 카드).
      setUnknownHold(true)
      setMessage({
        tone: 'error',
        text: `${CLAIM_FAX_STAGE_LABEL.unknown} — 발송 결과를 확인하지 못했습니다. 같은 동의서를 다시 보내면 이중 접수가 될 수 있어 ${CLAIM_FAX_RECEIPT_CHECKBOX_LABEL} 체크 전에는 다시 보낼 수 없습니다.`
      })
      return
    }

    if (res.ok) {
      setUnknownHold(false)
      const warns = [
        ...(res.warnings ?? []),
        ...(marked && !marked.ok ? ['팩스 접수 표시를 저장하지 못했습니다 — 같은 고객에게 다시 보내지 않도록 확인해 주세요'] : []),
        ...(insurerCount > 1
          ? ['여러 보험사가 함께 쓰는 일괄 서명이라 접수 표시(승인 대기)는 자동으로 바꾸지 않았습니다 — 나머지 보험사에도 같은 서명을 그대로 쓸 수 있습니다']
          : [])
      ]
      const warn = warns.length ? ` 참고: ${warns.join(' / ')}` : ''
      setMessage({
        tone: 'ok',
        text: `${insurerLabel} ${fax} — 팩스 발송 요청을 접수했습니다(${CLAIM_FAX_STAGE_LABEL.sent}). ${CLAIM_FAX_STAGE_LABEL.receipt}·${CLAIM_FAX_STAGE_LABEL.insurer}는 별도로 확인해 주세요.${warn}`
      })
      // 같은 동의서를 실수로 두 번 보내지 않게 화면의 PDF 를 비운다(단일 보험사면 서명도 비운다).
      setPdfFile(null)
      if (insurerCount === 1) setSignatureDataUrl(null)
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

  /** 총무 수신 여부 확인 완료 체크 — 결과불명 대상의 재발송 잠금을 푼다(서버 RPC 저장). */
  const confirmReceipt = async (): Promise<void> => {
    if (receiptBusy || !blockedByUnknown) return
    setReceiptBusy(true)
    setReceiptNote(null)
    let failed = ''
    for (const t of blockedTargets) {
      const r = await markFaxReceiptConfirmed(t.id)
      if (!r.ok && !failed) failed = r.error ?? '수신 확인을 저장하지 못했습니다.'
    }
    setReceiptBusy(false)
    if (failed) {
      setReceiptNote(failed)
      return
    }
    setUnknownHold(false)
    await refreshLastSend()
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

      {faxFailure ? (
        <div
          role="status"
          className="mt-2 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-2 text-[12px] leading-4 text-amber-900"
        >
          <div className="font-extrabold">
            {faxFailure.kind === 'unconfirmed'
              ? '⚠ 동의서 팩스 발송 확인 필요 — 엔팩스 발송결과를 먼저 확인해 주세요'
              : '⚠ 동의서 팩스가 아직 나가지 않았습니다 — 다시 보내야 합니다'}
          </div>
          <p className="mt-0.5 break-words">{faxFailure.detail}</p>
          <p className="mt-1">
            {faxFailure.kind === 'unconfirmed'
              ? '이미 나갔을 수 있어 자동으로 다시 보내지 않습니다. 엔팩스 발송결과에서 나갔는지 확인한 뒤 아래에서 골라 주세요.'
              : '저장된 서명은 그대로 남아 있습니다. PC 워커를 다시 실행하면(켜져 있으면 Ctrl+C로 끄고 다시 시작, 또는 node dist\\index.js --once) 이 서명으로 다시 보내 드립니다.'}
            {preConsent && !isSignedToday(preConsent.signedAt)
              ? ' 다시 보내려면 서명한 날이 오늘이 아니어서 먼저 [서명 지우고 다시 받기]로 오늘 다시 서명받아야 합니다.'
              : ''}
          </p>
          {faxFailure.kind === 'unconfirmed' ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void decideUnconfirmedFax(true)}
                disabled={Boolean(busy)}
                className="min-h-[40px] rounded-lg bg-[#1b64da] px-3 py-2 text-[12.5px] font-bold text-white hover:bg-[#1557c0] disabled:opacity-60"
              >
                나갔음 · 접수로 표시
              </button>
              {preConsent && isSignedToday(preConsent.signedAt) ? (
                <button
                  type="button"
                  onClick={() => void decideUnconfirmedFax(false)}
                  disabled={Boolean(busy)}
                  className="min-h-[40px] rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-60"
                >
                  안 나갔음 · 다시 보내기
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {!faxFailure && (faxDecision || resendRequested) ? (
        <p role="status" className="mt-2 rounded-lg bg-[#e0f2fe] px-2.5 py-2 text-[12px] font-semibold text-[#075985]">
          {faxDecision?.text ?? '동의서 팩스 다시 보내기를 요청했습니다. PC 워커가 켜져 있으면 곧 다시 보냅니다.'}
        </p>
      ) : null}

      {/* 일괄 보험사 동의서 서명 — 한 번 받은 서명을 이 요청의 모든 손해보험사 동의서가 함께 쓴다 */}
      <div className="mt-2.5 rounded-xl border border-[#bfdbfe] bg-[#eff6ff] p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-[12.5px] font-extrabold text-[#0e1e3a]">일괄 보험사 동의서 서명</div>
          <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-[#1b64da]">
            선택한 {insurerCount}곳 공용
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1" aria-label="일괄 서명 적용 보험사">
          {insurers.map((i) => {
            const done = preConsent ? isAllAgreedForInsurer(preConsent.agreedItems, i.checkCount) : false
            return (
              <span
                key={i.key}
                className={[
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                  done ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-white text-[#475569]'
                ].join(' ')}
              >
                {done ? <Check className="h-3 w-3 shrink-0" /> : null}
                {i.name} {done ? `${i.checkCount}/${i.checkCount}` : `${i.checkCount}곳`}
              </span>
            )
          })}
        </div>
        {preConsent ? (
          <div className="mt-2 flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-2.5 rounded-lg border border-[#a7f3d0] bg-[#d1fae5] p-2 text-[12px] text-[#065f46]">
            <img
              src={savedSignature ?? ''}
              alt="고객 일괄 서명"
              className="h-12 max-w-[140px] rounded-lg border border-[#e2e8f0] bg-white object-contain p-1"
            />
            <div className="w-full min-w-0 flex-1">
              <div className="break-words font-extrabold">{under14 ? '부모 서명' : '고객 일괄 서명'}을 받아 두었습니다 — {preConsent.signerName}
                {preConsent.guardian && under14 ? ` (${preConsent.guardian.relation} ${preConsent.guardian.name})` : ''}
              </div>
              <div className="break-words">
                {new Date(preConsent.signedAt).toLocaleString('ko-KR')} · 동의함 {savedAgreedCount}/{maxCheckCount}번 항목 ·
                팩스 접수 후 저장된 서명은 지워집니다
              </div>
              <div className="mt-0.5 font-semibold">탭을 바꿔도 모든 보험사 동의서에 이 서명이 자동으로 들어갑니다.</div>
            </div>
          </div>
        ) : (
          <p className="mt-1.5 text-[11.5px] leading-4 text-[#475569]">
            한 번만 서명받으면 선택한 {insurerCount}개 손해보험사 동의서(동의함 8~12곳)에 모두 자동으로 들어갑니다.
            PC에서는 마우스, 휴대폰에서는 손가락으로 서명합니다.
          </p>
        )}
        {preConsent && !isSignedToday(preConsent.signedAt) ? (
          <p className="mt-2 rounded-lg bg-[#fef3c7] px-2.5 py-2 text-[12px] font-semibold text-[#92400e]">
            ⚠ 서명한 날({signedDayLabel(preConsent.signedAt)})이 오늘과 다릅니다. 오늘 발급하는 동의서와 작성일이 어긋나 자동 처리가 멈춰
            있습니다. 아래 [서명 지우고 다시 받기]로 오늘 다시 서명받아 주세요.
          </p>
        ) : null}
        {preConsentNotice ? (
          <p className="mt-2 rounded-lg bg-[#fef3c7] px-2.5 py-2 text-[12px] font-semibold text-[#92400e]">{preConsentNotice}</p>
        ) : null}
        {!preConsent && maxCheckCount > 9 ? (
          <p className="mt-1.5 text-[11px] leading-4 text-[#92400e]">
            ※ 동의함이 10곳 이상인 보험사(최대 {maxCheckCount}곳)가 포함되어 있습니다 — 사전 서명 저장에는 DB 마이그레이션
            (20261224_registration_pre_consents_max12.sql)이 적용되어 있어야 하며, 아직이면 저장할 때 안내됩니다. 지금도
            아래 [서명(인)] 패드로 동의서를 채워 모바일팩스용 PDF로 저장할 수 있습니다.
          </p>
        ) : null}
        {preConsent ? (
          <button
            type="button"
            onClick={() => void redoSignature()}
            disabled={Boolean(busy)}
            className="mt-1.5 text-[12px] font-semibold text-[#475569] underline underline-offset-2 disabled:opacity-50"
          >
            서명 지우고 다시 받기
          </button>
        ) : (
          <KbPreConsentStatus reg={reg} insurers={insurerNames} hideInsurerList allowPostFaxRegister={allowPostFaxRegister} onSigned={() => void reloadPreConsent()} />
        )}
      </div>

      {/* 카드에 보험사가 여러 곳이면 어느 보험사 동의서를 채울지 고른다 — 슬롯·OTP·FAX 가 모두 그 보험사 기준 */}
      {canRecall ? (
        <div className="mt-2 flex flex-wrap gap-1" role="tablist" aria-label="보험사 선택">
          {insurers.map((i) => {
            const active = i.key === current.key
            const mapped = preConsent ? agreedItemsForInsurer(preConsent.agreedItems, i.checkCount) : null
            const filled = mapped ? (mapped.length === i.checkCount ? ' ✓' : ` (${mapped.length}/${i.checkCount})`) : ''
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
                {filled}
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

      <div className="mt-2.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
        {usingPreConsent ? null : (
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
            서명(인): <b>{hasSignature ? (usingPreConsent ? '저장된 일괄 서명' : '입력됨') : '아직 비어 있음'}</b>
          </span>
        </div>
      </div>

      <div className="mt-2.5">
        {under14 && !usingPreConsent ? (
          <p className="rounded-lg bg-[#fef3c7] px-2.5 py-2 text-[12.5px] font-semibold text-[#92400e]">
            만 14세 미만 자녀입니다. 위의 [부모 서명 받기]로 부모님 서명을 받으면 법정대리인 칸에 들어갑니다.
          </p>
        ) : under14 ? (
          <span className="text-[12px] font-bold text-[#334155]">
            {canSign
              ? '저장된 부모 서명을 법정대리인 칸에 쓰는 중'
              : `${insurerLabel} 동의서는 법정대리인 칸 위치가 아직 확인되지 않아 서명을 비워 둡니다. 저장한 PDF에 부모님 서명을 직접 받아 주세요.`}
          </span>
        ) : usingPreConsent && !padOpen ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-bold text-[#334155]">서명(인) — 저장된 일괄 서명을 모든 보험사 탭에 쓰는 중</span>
            <button
              type="button"
              onClick={() => setPadOpen(true)}
              disabled={Boolean(busy)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
            >
              <PenLine className="h-3.5 w-3.5" /> 이 화면에서 서명 다시 그리기
            </button>
          </div>
        ) : (
          <>
            <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] font-bold text-[#334155]">
              <span className="inline-flex items-center gap-1">
                <PenLine className="h-3.5 w-3.5" /> 서명(인) — 이 화면에서 바로 채울 때
              </span>
              <span className="font-medium text-[#64748b]">
                {preConsent ? '새로 그린 서명이 저장된 서명보다 우선 · 모든 보험사 탭 공용' : '모든 보험사 탭 공용 · PC 마우스 / 휴대폰 터치'}
              </span>
            </div>
            <SignaturePad
              value={signatureDataUrl}
              onChange={setSignatureDataUrl}
              hint="서명(인) 칸에 들어갑니다 · 새로고침하면 지워집니다."
            />
            {preConsent ? (
              <button
                type="button"
                onClick={() => {
                  setSignatureDataUrl(null)
                  setPadOpen(false)
                }}
                className="mt-1 text-[12px] font-semibold text-[#475569] underline underline-offset-2"
              >
                저장된 일괄 서명으로 되돌리기
              </button>
            ) : null}
          </>
        )}
      </div>

      {/* 팩스 상태 구분 — 발송(요청) ≠ 수신 확인 ≠ 보험사 접수, 그리고 결과불명 */}
      <div
        data-testid="kb-fax-status-guide"
        className="mt-2.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-2 text-[11.5px] leading-4 text-[#475569]"
      >
        <p className="font-bold text-[#0e1e3a]">팩스 상태 구분</p>
        <ul className="mt-1 space-y-0.5">
          <li>
            <b>{CLAIM_FAX_STAGE_LABEL.sent}</b> — {CLAIM_FAX_STAGE_NOTE.sent}
          </li>
          <li>
            <b>{CLAIM_FAX_STAGE_LABEL.receipt}</b> — {CLAIM_FAX_STAGE_NOTE.receipt}
          </li>
          <li>
            <b>{CLAIM_FAX_STAGE_LABEL.insurer}</b> — {CLAIM_FAX_STAGE_NOTE.insurer}
          </li>
          <li>
            <b>{CLAIM_FAX_STAGE_LABEL.unknown}</b> — {CLAIM_FAX_STAGE_NOTE.unknown}
          </li>
        </ul>
        {latestTarget ? (
          <p className="mt-1.5" data-testid="kb-fax-last-status">
            최근 발송 상태: <b>{CLAIM_FAX_STATUS_LABEL[latestTarget.status]}</b> · {claimFaxTargetDetail(latestTarget)}
          </p>
        ) : null}
      </div>

      {blockedByUnknown ? (
        <div
          role="alert"
          data-testid="kb-fax-unknown-block"
          className="mt-2 rounded-xl border border-rose-300 bg-rose-50 px-2.5 py-2 text-[12px] leading-4 text-rose-900"
        >
          <div className="font-extrabold">⚠ {CLAIM_FAX_UNKNOWN_BLOCK_MESSAGE}</div>
          <label className="mt-1.5 flex cursor-pointer items-start gap-2 font-bold">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-[#be123c]"
              checked={false}
              disabled={receiptBusy}
              onChange={() => void confirmReceipt()}
              data-testid="kb-fax-receipt-check"
            />
            <span>
              {CLAIM_FAX_RECEIPT_CHECKBOX_LABEL}
              <span className="ml-1 block font-medium text-rose-800">
                총무가 팩스 도착 여부를 확인한 뒤에만 체크하세요. 체크 전에는 다시 보내거나 PDF로 대체 발송할 수 없습니다.
              </span>
            </span>
          </label>
          {receiptNote ? (
            <p role="alert" className="mt-1 font-semibold text-rose-700">
              {receiptNote}
            </p>
          ) : null}
        </div>
      ) : null}
      {!blockedByUnknown && receiptCheckedUnknown ? (
        <p data-testid="kb-fax-receipt-done" className="mt-1.5 text-[11.5px] font-semibold text-[#065f46]">
          {CLAIM_FAX_RECEIPT_CHECKBOX_LABEL} — 이제 다시 보내거나 PDF로 대체 발송할 수 있습니다.
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => {
            if (busy) return
            if (blockedByUnknown) {
              setMessage({ tone: 'error', text: CLAIM_FAX_UNKNOWN_BLOCK_MESSAGE })
              return
            }
            setConfirmLast4('')
            setConfirmOpen(true)
          }}
          disabled={!pdfFile || Boolean(busy) || !faxConfirmed || blockedByUnknown}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1b64da] px-3 py-2 text-[12.5px] font-bold text-white hover:bg-[#1557c0] disabled:opacity-50"
        >
          {busy === 'fax' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          솔라피 웹팩스 보내기 ({faxConfirmed ? fax : 'FAX 미확인'})
        </button>
        <button
          type="button"
          onClick={() => void saveForMobileFax()}
          disabled={!pdfFile || Boolean(busy) || blockedByUnknown}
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

      {confirmOpen ? (
        <div
          data-testid="kb-fax-confirm"
          className="mt-2 rounded-xl border border-[#93c5fd] bg-[#eff6ff] p-2.5 text-[12px] leading-4 text-[#0e1e3a]"
        >
          <div className="font-extrabold">발송 전 마지막 확인 — {insurerLabel} 고객등록 동의서</div>
          <p className="mt-1 break-words">
            받는 번호 <b>{fax}</b> · {pages}쪽 · 고객 <b>{customerName || '(고객)'}</b> · 동의함 <b>{consentSummary}</b> · 서명{' '}
            <b>{hasSignature ? '포함' : '비어 있음'}</b>
          </p>
          <label className="mt-1.5 block font-bold">
            받는 팩스번호 끝 4자리를 입력해 다시 확인해 주세요
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={confirmLast4}
              onChange={(e) => setConfirmLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="4자리"
              aria-label="받는 팩스번호 끝 4자리"
              data-testid="kb-fax-confirm-last4"
              className="mt-1 block min-h-11 w-28 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13px] font-extrabold tracking-[0.2em] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
            />
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void sendBySolapiFax()}
              disabled={!faxConfirmLast4Matches(confirmLast4, fax) || Boolean(busy) || blockedByUnknown}
              data-testid="kb-fax-confirm-send"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#be123c] px-3 py-2 text-[12.5px] font-bold text-white hover:brightness-110 disabled:opacity-50"
            >
              {busy === 'fax' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              이 번호({faxLast4(fax)})로 팩스 발송
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmOpen(false)
                setConfirmLast4('')
              }}
              disabled={Boolean(busy)}
              className="inline-flex items-center rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
            >
              취소
            </button>
          </div>
          <p className="mt-1 text-[11px] text-[#64748b]">
            발송 후에는 취소할 수 없습니다. 여기서의 발송은 '{CLAIM_FAX_STAGE_LABEL.sent}(요청 접수)'이며 {CLAIM_FAX_STAGE_LABEL.receipt}·{CLAIM_FAX_STAGE_LABEL.insurer}는 별도입니다.
          </p>
        </div>
      ) : null}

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
