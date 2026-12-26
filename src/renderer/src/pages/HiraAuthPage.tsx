import { BRAND } from '@renderer/brand/brand'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileUp,
  Loader2,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  Smartphone
} from 'lucide-react'
import {
  HYPHEN_CARRIERS,
  HYPHEN_CONSENT,
  HYPHEN_CONFIRM_INTERVAL_MS,
  HYPHEN_DEFAULT_PERIOD_MONTHS,
  HYPHEN_STEPS,
  HIRA_OPEN_URL,
  MAX_HYPHEN_CONFIRM_ATTEMPTS,
  MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS,
  canConfirmHyphenAuth,
  canConfirmSmsHyphenAuth,
  canStartHyphenAuth,
  canStartSmsHyphenAuth,
  carrierLabelOf,
  digitsOnly,
  normalizeCarrier,
  normalizeStep,
  parseHyphenAuthParams,
  safeCaptchaImage,
  smsInputProblem,
  ssn1Problem,
  ssn2Problem,
  stepLabelOf
} from '@shared/insurance/hyphenHealthLink'
import type { HyphenAuthMethod } from '@shared/insurance/hyphenHealthLink'
import {
  hyphenConfirm,
  hyphenConsent,
  hyphenInfo,
  hyphenSmsConfirm,
  hyphenSmsRefresh,
  hyphenSmsStart,
  hyphenStart
} from '@renderer/services/health-record/hyphenHealthService'
import { singleFlight } from '@renderer/services/health-record/hiraUploadAlert'

/**
 * 고객용 '심평원 진료내역 1번 인증' 공개 페이지 (?hira-auth=1&r=<id>&t=<token>).
 * 로그인·세션 없이 렌더한다. 하이픈(Hyphen) 간편인증으로 심평원 진료내역(상병코드 포함)을
 * 가져와 링크를 보낸 담당 설계사에게 전달한다.
 *
 * - STEP 1: [필수] 민감정보(진료내역) 수집·이용 및 제3자 제공 동의 (체크 즉시 서버 기록 + 설계사 알림)
 * - STEP 2: 성명 · 주민등록번호 · 휴대폰번호 + 인증 방식
 *   · 간편인증(카카오톡 기본) → [카카오톡으로 인증 요청] → 휴대폰 알림에서 승인하면 진료내역이 바로 도착
 *   · 문자(SMS) 인증 → 통신사 선택 → [문자(SMS)로 인증 요청] → 보안문자 입력 → 문자 인증번호 입력
 * - STEP 3: (하이픈이 확인 단계를 요구할 때만) 카카오톡에서 [확인] 1번 → [카카오톡에서 확인했어요] (polling 금지, 사용자가 누를 때만 확인)
 * - 실패 시: [대신 심평원 PDF로 올리기] 폴백 안내
 *
 * 입력한 성명·주민번호·휴대폰번호는 이 화면 메모리에서만 쓰고 저장하지 않는다(완료·이탈 시 비움).
 * 보안문자 이미지는 하이픈 응답을 그대로 data URL 로만 그리고 저장하지 않는다.
 */

type Phase = 'loading' | 'invalid' | 'form' | 'done' | 'used'
type Busy = 'start' | 'confirm' | 'refresh' | null
type SmsPhase = 'captcha' | 'sms'

export default function HiraAuthPage(): JSX.Element {
  const [params] = useState(() => parseHyphenAuthParams(window.location.search))
  const { r, t } = params

  const [phase, setPhase] = useState<Phase>('loading')
  const [customerName, setCustomerName] = useState('')
  const [periodMonths, setPeriodMonths] = useState(HYPHEN_DEFAULT_PERIOD_MONTHS)
  const [configured, setConfigured] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [consent, setConsent] = useState(false)
  const [name, setName] = useState('')
  const [ssn1, setSsn1] = useState('')
  const [ssn2, setSsn2] = useState('')
  const [mobileNo, setMobileNo] = useState('')
  const [step, setStep] = useState('kakao')
  const [showMoreSteps, setShowMoreSteps] = useState(false)

  // 문자(SMS) 인증 — 통신사(하이픈 mobileCo) · 보안문자 · 인증번호
  const [authMethod, setAuthMethod] = useState<HyphenAuthMethod>('easy')
  const [carrier, setCarrier] = useState('')
  const [smsPhase, setSmsPhase] = useState<SmsPhase | null>(null)
  const [captchaImage, setCaptchaImage] = useState('')
  // 브라우저가 이미지를 해석하지 못했을 때(깨진 이미지 아이콘 대신 안내 문구를 보여 준다)
  const [captchaBroken, setCaptchaBroken] = useState(false)
  const [smsInput, setSmsInput] = useState('')
  const [smsAttempts, setSmsAttempts] = useState(0)

  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // STEP 3 — 인증 요청을 보낸 뒤(confirm 단계)만 진행
  const [stepData, setStepData] = useState('')
  const [confirmAttempts, setConfirmAttempts] = useState(0)
  const [cooldown, setCooldown] = useState(0)

  const [fallbackOpen, setFallbackOpen] = useState(false)
  const [result, setResult] = useState<{ count: number; dxCount: number } | null>(null)

  // STEP 1 동의 체크 → 서버 기록 + 담당 설계사 실시간 알림(멱등·중복 방지)
  const consentOnceRef = useRef<(() => Promise<boolean>) | null>(null)
  if (!consentOnceRef.current) {
    consentOnceRef.current = singleFlight(
      () => hyphenConsent(r, t).then((res) => res.ok).catch(() => false),
      (ok) => ok
    )
  }
  const fireConsent = useCallback((): Promise<boolean> => consentOnceRef.current?.() ?? Promise.resolve(false), [])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [cooldown])

  // 보안문자 이미지가 바뀌면(새로고침·오답 재시도) 깨짐 표시를 지운다.
  useEffect(() => {
    setCaptchaBroken(false)
  }, [captchaImage])

  const load = async (): Promise<void> => {
    if (!params.linked || !r || !t) {
      setLoadError('링크가 올바르지 않습니다. 담당 설계사에게 받은 링크를 다시 열어 주세요.')
      setPhase('invalid')
      return
    }
    setPhase('loading')
    setLoadError(null)
    const info = await hyphenInfo(r, t)
    if (info.ok) {
      setCustomerName(info.customerName ?? '')
      setPeriodMonths(info.periodMonths ?? HYPHEN_DEFAULT_PERIOD_MONTHS)
      setConfigured(info.configured !== false)
      if (info.configured === false) setFallbackOpen(true)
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

  const clearSensitive = (): void => {
    setName('')
    setSsn1('')
    setSsn2('')
    setMobileNo('')
    setStepData('')
    setConsent(false)
    setSmsPhase(null)
    setCaptchaImage('')
    setSmsInput('')
    setSmsAttempts(0)
  }

  const requestAuth = async (): Promise<void> => {
    if (busy) return
    setError(null)
    setNotice(null)
    const chosen = normalizeStep(step) || 'kakao'
    const gate = canStartHyphenAuth({ consent, name, ssn1, ssn2, mobileNo, step: chosen, busy: busy !== null })
    if (!gate.ok) {
      setError(gate.error)
      return
    }
    // 동의 저장을 기다리는 동안에도 버튼을 꺼 둔다 — 그 사이 다시 눌러 인증 요청이 두 번 나가는 것을 막는다.
    setBusy('start')
    // STEP 1 동의가 서버에 아직 기록되지 않았으면(체크 직후 통신 실패 등) 여기서 한 번 더 알린다.
    const consented = await fireConsent()
    if (!consented) {
      const retry = await hyphenConsent(r, t).catch(() => ({ ok: false, code: undefined as string | undefined }))
      if (!retry.ok && retry.code === 'LINK_USED') {
        setBusy(null)
        setPhase('used')
        return
      }
    }
    const res = await hyphenStart({
      r,
      t,
      name: name.trim(),
      ssn1: digitsOnly(ssn1),
      ssn2: digitsOnly(ssn2),
      mobileNo: digitsOnly(mobileNo),
      step: chosen
    })
    setBusy(null)
    if (!res.ok) {
      if (res.code === 'LINK_USED') {
        clearSensitive()
        setPhase('used')
        return
      }
      if (res.code === 'HYPHEN_NOT_CONFIGURED') {
        setConfigured(false)
        setFallbackOpen(true)
      }
      // 다른 창·새로고침 전 요청이 아직 진행 중 — 오류가 아니라 기다리라는 안내로 보여 준다.
      if (res.code === 'START_IN_PROGRESS') {
        setNotice(res.error ?? '인증 요청을 보내는 중이에요. 잠시만 기다려 주세요.')
        return
      }
      // 승인하러 다른 앱에 다녀오는 사이 연결이 끊긴 경우 — 서버는 계속 진행하므로 이미 끝났는지 한 번만 확인한다.
      if (res.code === 'NETWORK') {
        setBusy('start')
        const info = await hyphenInfo(r, t)
        setBusy(null)
        if (info.code === 'LINK_USED') {
          clearSensitive()
          setPhase('used')
          return
        }
        setNotice('연결이 잠시 끊겼어요. 휴대폰에서 인증을 마치셨다면 잠시 뒤 위 버튼을 다시 눌러 결과를 확인해 주세요.')
        return
      }
      setError(res.error ?? '인증 요청을 보내지 못했어요. 잠시 후 다시 시도해 주세요.')
      return
    }
    if (res.done) {
      setResult({ count: res.count ?? 0, dxCount: res.dxCount ?? 0 })
      clearSensitive()
      setPhase('done')
      return
    }
    setStepData(res.stepData ?? '')
    setConfirmAttempts(0)
    setCooldown(0)
    setNotice(`${stepLabelOf(chosen)}으로 인증 요청을 보냈어요. ${stepLabelOf(chosen)}에서 [확인]을 눌러 주세요.`)
  }

  const confirmAuth = async (): Promise<void> => {
    if (busy) return
    setError(null)
    const chosen = normalizeStep(step) || 'kakao'
    const gate = canConfirmHyphenAuth({ attempts: confirmAttempts, busy: busy !== null })
    if (!gate.ok) {
      setError(gate.error)
      return
    }
    if (cooldown > 0) {
      setNotice(`${cooldown}초 후에 다시 눌러 주세요.`)
      return
    }
    setBusy('confirm')
    setConfirmAttempts((n) => n + 1)
    const res = await hyphenConfirm({
      r,
      t,
      name: name.trim(),
      ssn1: digitsOnly(ssn1),
      ssn2: digitsOnly(ssn2),
      mobileNo: digitsOnly(mobileNo),
      step: chosen,
      stepData
    })
    setBusy(null)
    if (res.ok) {
      setResult({ count: res.count ?? 0, dxCount: res.dxCount ?? 0 })
      clearSensitive()
      setPhase('done')
      return
    }
    if (res.code === 'LINK_USED') {
      clearSensitive()
      setPhase('used')
      return
    }
    if (res.code === 'WAITING') {
      setError(res.error ?? '아직 인증이 확인되지 않았어요. 카카오톡에서 [확인]을 누른 뒤 다시 눌러 주세요.')
      setCooldown(Math.ceil(HYPHEN_CONFIRM_INTERVAL_MS / 1000))
      return
    }
    // 앞서 보낸 확인이 서버에서 아직 진행 중 — 하이픈을 부르지 않았으므로 확인 횟수에서 뺀다.
    if (res.code === 'CONFIRM_IN_PROGRESS') {
      setConfirmAttempts((n) => Math.max(0, n - 1))
      setNotice(res.error ?? '인증 결과를 확인하는 중이에요. 잠시 후 다시 눌러 주세요.')
      setCooldown(Math.ceil(HYPHEN_CONFIRM_INTERVAL_MS / 1000))
      return
    }
    // 서버 횟수가 먼저 찼으면 화면도 맞춰 [인증 요청부터 다시 하기]를 보여 준다.
    if (res.code === 'TOO_MANY') setConfirmAttempts(MAX_HYPHEN_CONFIRM_ATTEMPTS)
    if (res.code === 'HYPHEN_NOT_CONFIGURED') {
      setConfigured(false)
      setFallbackOpen(true)
    }
    setError(res.error ?? '인증 결과를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.')
  }

  // STEP 1 동의 저장 보장 — 이미 저장됐으면 서버가 멱등하게 돌려준다. LINK_USED 면 링크 사용 처리.
  const ensureConsent = async (): Promise<boolean> => {
    const consented = await fireConsent()
    if (consented) return true
    const retry = await hyphenConsent(r, t).catch(() => ({ ok: false, code: undefined as string | undefined }))
    if (!retry.ok && retry.code === 'LINK_USED') {
      setBusy(null)
      setPhase('used')
      return false
    }
    return true
  }

  const smsIdentity = (): { r: string; t: string; name: string; ssn1: string; ssn2: string; mobileNo: string; carrier: string } => ({
    r,
    t,
    name: name.trim(),
    ssn1: digitsOnly(ssn1),
    ssn2: digitsOnly(ssn2),
    mobileNo: digitsOnly(mobileNo),
    carrier: normalizeCarrier(carrier) || carrier.trim().toUpperCase()
  })

  /** 문자(SMS) 인증 요청 — 하이픈 SMS 1차(보안문자 받기). */
  const requestSmsAuth = async (): Promise<void> => {
    if (busy) return
    setError(null)
    setNotice(null)
    const gate = canStartSmsHyphenAuth({ consent, name, ssn1, ssn2, mobileNo, carrier, busy: busy !== null })
    if (!gate.ok) {
      setError(gate.error)
      return
    }
    setBusy('start')
    if (!(await ensureConsent())) return
    const res = await hyphenSmsStart(smsIdentity())
    setBusy(null)
    if (!res.ok) {
      if (res.code === 'LINK_USED') {
        clearSensitive()
        setPhase('used')
        return
      }
      if (res.code === 'HYPHEN_NOT_CONFIGURED') {
        setConfigured(false)
        setFallbackOpen(true)
      }
      if (res.code === 'SMS_IN_PROGRESS') {
        setNotice(res.error ?? '문자 인증 요청을 보내는 중이에요. 잠시만 기다려 주세요.')
        return
      }
      if (res.code === 'NETWORK') {
        setBusy('start')
        const info = await hyphenInfo(r, t)
        setBusy(null)
        if (info.code === 'LINK_USED') {
          clearSensitive()
          setPhase('used')
          return
        }
        setNotice('연결이 잠시 끊겼어요. 잠시 뒤 다시 [문자(SMS)로 인증 요청]을 눌러 주세요.')
        return
      }
      setError(res.error ?? '문자 인증 요청을 보내지 못했어요. 잠시 후 다시 시도해 주세요.')
      return
    }
    if (res.done) {
      setResult({ count: res.count ?? 0, dxCount: res.dxCount ?? 0 })
      clearSensitive()
      setPhase('done')
      return
    }
    setSmsAttempts(0)
    setSmsInput('')
    setCooldown(0)
    if (res.next === 'captcha') {
      setSmsPhase('captcha')
      setCaptchaImage(safeCaptchaImage(res.captchaImage ?? ''))
      setNotice('아래 보안문자를 입력해 주세요.')
      return
    }
    setSmsPhase('sms')
    setCaptchaImage('')
    setNotice(`${carrierLabelOf(carrier)} 번호로 문자 인증번호를 보냈어요. 받은 인증번호를 입력해 주세요.`)
  }

  /** 문자인증 다음 단계 — 보안문자(phase captcha) 또는 문자 인증번호(phase sms). */
  const confirmSms = async (): Promise<void> => {
    if (busy || !smsPhase) return
    setError(null)
    const gate = canConfirmSmsHyphenAuth({ attempts: smsAttempts, busy: busy !== null })
    if (!gate.ok) {
      setError(gate.error)
      return
    }
    const problem = smsInputProblem(smsPhase, smsInput)
    if (problem) {
      setError(problem)
      return
    }
    if (cooldown > 0) {
      setNotice(`${cooldown}초 후에 다시 눌러 주세요.`)
      return
    }
    setBusy('confirm')
    setSmsAttempts((n) => n + 1)
    const res = await hyphenSmsConfirm({ ...smsIdentity(), input: smsInput.replace(/\s+/g, '') })
    setBusy(null)
    if (res.ok) {
      if (res.next === 'sms') {
        setSmsPhase('sms')
        setCaptchaImage('')
        setSmsInput('')
        setNotice(`${carrierLabelOf(carrier)} 번호로 문자 인증번호를 보냈어요. 받은 인증번호를 입력해 주세요.`)
        return
      }
      setResult({ count: res.count ?? 0, dxCount: res.dxCount ?? 0 })
      clearSensitive()
      setPhase('done')
      return
    }
    if (res.code === 'LINK_USED') {
      clearSensitive()
      setPhase('used')
      return
    }
    // 보안문자가 틀렸거나 새로 필요하다 — 새 이미지를 보여 주고 다시 입력받는다.
    if (res.code === 'CAPTCHA_WRONG') {
      const img = safeCaptchaImage(res.captchaImage ?? '')
      if (img) {
        setSmsPhase('captcha')
        setCaptchaImage(img)
      }
      setSmsInput('')
      setError(res.error ?? '보안문자가 일치하지 않아요. 다시 입력해 주세요.')
      setCooldown(Math.ceil(HYPHEN_CONFIRM_INTERVAL_MS / 1000))
      return
    }
    if (res.code === 'SMS_CONFIRM_IN_PROGRESS') {
      setSmsAttempts((n) => Math.max(0, n - 1))
      setNotice(res.error ?? '인증 결과를 확인하는 중이에요. 잠시 후 다시 눌러 주세요.')
      setCooldown(Math.ceil(HYPHEN_CONFIRM_INTERVAL_MS / 1000))
      return
    }
    if (res.code === 'TOO_MANY') setSmsAttempts(MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS)
    if (res.code === 'NO_SMS_SESSION') {
      setSmsPhase(null)
      setCaptchaImage('')
      setSmsInput('')
    }
    if (res.code === 'HYPHEN_NOT_CONFIGURED') {
      setConfigured(false)
      setFallbackOpen(true)
    }
    setError(res.error ?? '인증 결과를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.')
  }

  /** 보안문자 새로고침 — 저장된 보안문자 세션으로 새 이미지를 받는다. */
  const refreshCaptcha = async (): Promise<void> => {
    if (busy) return
    setError(null)
    setBusy('refresh')
    const res = await hyphenSmsRefresh(smsIdentity())
    setBusy(null)
    if (res.ok && res.next === 'captcha') {
      setCaptchaImage(safeCaptchaImage(res.captchaImage ?? ''))
      setSmsInput('')
      setNotice('보안문자를 새로 불러왔어요.')
      return
    }
    if (res.code === 'LINK_USED') {
      clearSensitive()
      setPhase('used')
      return
    }
    if (res.code === 'NO_SMS_SESSION') {
      setSmsPhase(null)
      setCaptchaImage('')
      setSmsInput('')
    }
    setError(res.error ?? '보안문자를 새로 불러오지 못했어요. 잠시 후 다시 시도해 주세요.')
  }

  const retryFromStart = (): void => {
    // 다시 STEP 2 부터 (이미 받은 step_data·문자인증 세션은 버리고 새 인증 요청)
    setStepData('')
    setError(null)
    setNotice(null)
    setCooldown(0)
    setConfirmAttempts(0)
    setSmsPhase(null)
    setCaptchaImage('')
    setSmsInput('')
    setSmsAttempts(0)
  }

  const busyAny = busy !== null
  const inConfirmStep = stepData !== ''
  const chosenLabel = stepLabelOf(normalizeStep(step) || 'kakao')
  const isSms = authMethod === 'sms'
  const smsActive = smsPhase !== null
  const isLocked = inConfirmStep || smsActive || busyAny
  const carrierCode = normalizeCarrier(carrier)
  const canPressStart = !busyAny && consent && phase === 'form' && !inConfirmStep && !smsActive
  const confirmExhausted = confirmAttempts >= MAX_HYPHEN_CONFIRM_ATTEMPTS
  const smsExhausted = smsAttempts >= MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS
  const periodText = periodMonths >= 12 && periodMonths % 12 === 0 ? `최근 ${periodMonths / 12}년` : `최근 ${periodMonths}개월`
  const primarySteps = HYPHEN_STEPS.filter((s) => s.primary)
  const moreSteps = HYPHEN_STEPS.filter((s) => !s.primary)
  const captchaSrc = safeCaptchaImage(captchaImage)

  return (
    <div className="min-h-screen bg-[#f5f8fd] px-4 pt-6 pb-24 text-[#0e1e3a]" style={{ colorScheme: 'light' }}>
      <div className="mx-auto max-w-md">
        {/* 헤더 */}
        <header className="mb-3 rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-4 text-[#0e1e3a]">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#e8f3ff]">
              <ShieldCheck className="h-6 w-6 text-[#2272eb]" />
            </span>
            <div className="min-w-0">
              <h1 className="text-[18px] font-extrabold leading-tight text-[#0e1e3a]">심평원 진료내역 1번 인증</h1>
              <p className="mt-0.5 text-[12px] text-[#64748b]">{BRAND.name} · 담당 설계사에게 안전하게 전달됩니다</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">비용 0원</span>
            <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">30초</span>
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
            <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[#fef3c7]">
              <AlertTriangle className="h-7 w-7 text-[#b45309]" />
            </span>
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
            <span className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[#d1fae5]">
              <CheckCircle2 className="h-8 w-8 text-[#059669]" />
            </span>
            <h2 className="text-[17px] font-extrabold text-[#0e1e3a]">이미 진료내역을 가져왔습니다</h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[#64748b]">
              {customerName ? `${customerName}님, ` : ''}이 링크로 진료내역이 이미 담당 설계사에게 전달되었습니다. 다시 필요하시면 담당 설계사에게 새 링크를 요청해 주세요.
            </p>
          </div>
        ) : null}

        {phase === 'done' ? (
          <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-6 text-center">
            <span className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-[#d1fae5]">
              <CheckCircle2 className="h-9 w-9 text-[#059669]" />
            </span>
            <h2 className="text-[18px] font-extrabold text-[#0e1e3a]">진료내역을 담당 설계사에게 전달했습니다</h2>
            <p className="mt-2 text-[13px] leading-relaxed text-[#475569]">
              {customerName ? `${customerName}님, ` : ''}
              {result && result.count > 0 ? (
                <>
                  진료내역 <b>{result.count}건</b>
                  {result.dxCount > 0 ? (
                    <>
                      {' '}
                      (상병코드 <b>{result.dxCount}건</b>)
                    </>
                  ) : null}
                  을 담당 설계사에게 전달했습니다.
                </>
              ) : (
                <>조회 기간 내 진료내역이 없어 0건으로 전달했습니다.</>
              )}
              <br />
              이 창은 닫으셔도 됩니다.
            </p>
          </div>
        ) : null}

        {phase === 'form' ? (
          <div className="space-y-3">
            <p className="rounded-2xl border border-[#cfe3ff] bg-[#e8f3ff] px-3.5 py-2.5 text-[13px] font-semibold leading-relaxed text-[#0e1e3a]">
              {customerName ? <b>{customerName}님, </b> : null}심평원 진료내역을 <b>1번 인증</b>으로 가져옵니다.{' '}
              <span className="font-normal text-[#475569]">비용 0원 · 30초 · {periodText}</span>
            </p>

            {!configured ? (
              <p role="status" className="rounded-2xl border border-[#fde68a] bg-[#fffbeb] px-3.5 py-2.5 text-[12.5px] font-semibold leading-relaxed text-[#92400e]">
                지금은 간편인증 자동 조회가 준비 중이에요. 아래 <b>[대신 심평원 PDF로 올리기]</b>를 이용해 주세요.
              </p>
            ) : null}

            {/* STEP 1 — 필수 동의 */}
            <section aria-labelledby="hira-auth-step1" className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
              <div className="flex items-center gap-2">
                <StepBadge n={1} done={consent} />
                <h2 id="hira-auth-step1" className="text-[15px] font-extrabold text-[#0e1e3a]">
                  민감정보 동의 (필수)
                </h2>
              </div>
              <label
                htmlFor="hira-auth-consent"
                className={`mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition ${
                  consent ? 'border-[#2272eb] bg-[#e8f3ff]' : 'border-[#cbd5e1] bg-[#f8fafc]'
                }`}
              >
                <input
                  id="hira-auth-consent"
                  type="checkbox"
                  required
                  checked={consent}
                  onChange={(e) => {
                    setConsent(e.target.checked)
                    if (e.target.checked) {
                      setError(null)
                      void fireConsent().then((ok) => {
                        if (!ok) setError('동의 저장이 지연되고 있어요. 잠시 후 [인증 요청]을 눌러 다시 시도해 주세요.')
                      })
                    }
                  }}
                  aria-describedby="hira-auth-consent-detail"
                  className="mt-0.5 h-5 w-5 shrink-0 accent-[#2272eb]"
                />
                <span className="text-[13px] font-extrabold leading-snug text-[#0f172a]">{HYPHEN_CONSENT.title}</span>
              </label>
              <div id="hira-auth-consent-detail" className="mt-2 space-y-1 rounded-xl bg-[#f8fafc] p-3 text-[11.5px] leading-relaxed text-[#475569]">
                {HYPHEN_CONSENT.details.map(([label, body]) => (
                  <p key={label}>
                    · <b>{label}</b>: {body}
                  </p>
                ))}
                <p>
                  · <b>문의</b>: 담당 설계사 · {BRAND.name}
                </p>
              </div>
            </section>

            {/* STEP 2 — 정보 입력 + 인증 방식(간편인증 / 문자 SMS) 선택 */}
            <section aria-labelledby="hira-auth-step2" className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
              <div className="flex items-center gap-2">
                <StepBadge n={2} done={inConfirmStep || smsPhase === 'sms'} />
                <h2 id="hira-auth-step2" className="text-[15px] font-extrabold text-[#0e1e3a]">
                  {isSms ? '정보 입력 · 문자(SMS) 인증' : '정보 입력 · 간편인증 요청'}
                </h2>
              </div>

              {/* 인증 방식 — 간편인증(카톡 등) / 문자(SMS) */}
              <div className="mt-3 grid grid-cols-2 gap-1.5 rounded-2xl bg-[#f1f5f9] p-1" role="tablist" aria-label="인증 방식">
                <button
                  id="hira-auth-method-easy"
                  type="button"
                  role="tab"
                  aria-selected={authMethod === 'easy'}
                  onClick={() => setAuthMethod('easy')}
                  disabled={isLocked}
                  className={[
                    'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2 text-[13.5px] font-extrabold transition',
                    authMethod === 'easy' ? 'bg-[#2272eb] text-white shadow-sm' : 'bg-transparent text-[#334155] hover:bg-white',
                    isLocked ? 'opacity-60' : ''
                  ].join(' ')}
                >
                  <MessageCircle className="h-4 w-4" /> 간편인증
                </button>
                <button
                  id="hira-auth-method-sms"
                  type="button"
                  role="tab"
                  aria-selected={authMethod === 'sms'}
                  onClick={() => setAuthMethod('sms')}
                  disabled={isLocked}
                  className={[
                    'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2 text-[13.5px] font-extrabold transition',
                    authMethod === 'sms' ? 'bg-[#2272eb] text-white shadow-sm' : 'bg-transparent text-[#334155] hover:bg-white',
                    isLocked ? 'opacity-60' : ''
                  ].join(' ')}
                >
                  <Smartphone className="h-4 w-4" /> 문자(SMS)
                </button>
              </div>

              <div className="mt-3 space-y-3">
                <div>
                  <label htmlFor="hira-auth-name" className="text-[12.5px] font-bold text-[#334155]">
                    성명
                  </label>
                  <input
                    id="hira-auth-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    disabled={!consent || isLocked}
                    autoComplete="off"
                    placeholder="홍길동"
                    className="mt-1 min-h-[48px] w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb] disabled:bg-[#f1f5f9] disabled:text-[#64748b]"
                  />
                </div>

                <div>
                  <label htmlFor="hira-auth-ssn1" className="text-[12.5px] font-bold text-[#334155]">
                    주민등록번호 <span className="font-normal text-[#64748b]">(앞 6자리 · 뒤 7자리)</span>
                  </label>
                  <div className="mt-1 flex items-center gap-1.5">
                    <input
                      id="hira-auth-ssn1"
                      value={ssn1}
                      onChange={(e) => setSsn1(digitsOnly(e.target.value).slice(0, 6))}
                      disabled={!consent || isLocked}
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={6}
                      aria-invalid={ssn1.length > 0 && ssn1Problem(ssn1) !== null}
                      placeholder="앞 6자리"
                      className="min-h-[48px] min-w-0 flex-1 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] tracking-widest text-[#0f172a] outline-none placeholder:tracking-normal placeholder:text-[#94a3b8] focus:border-[#2272eb] disabled:bg-[#f1f5f9]"
                    />
                    <span className="text-[16px] font-bold text-[#64748b]">-</span>
                    <input
                      id="hira-auth-ssn2"
                      value={ssn2}
                      onChange={(e) => setSsn2(digitsOnly(e.target.value).slice(0, 7))}
                      disabled={!consent || isLocked}
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={7}
                      aria-invalid={ssn2.length > 0 && ssn2Problem(ssn2) !== null}
                      placeholder="뒤 7자리"
                      className="min-h-[48px] min-w-0 flex-1 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] tracking-widest text-[#0f172a] outline-none placeholder:tracking-normal placeholder:text-[#94a3b8] focus:border-[#2272eb] disabled:bg-[#f1f5f9]"
                    />
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#64748b]">
                    입력한 주민등록번호는 본인확인 요청에만 쓰고, 서버 데이터베이스에 저장하지 않습니다.
                  </p>
                </div>

                <div>
                  <label htmlFor="hira-auth-mobile" className="text-[12.5px] font-bold text-[#334155]">
                    휴대폰번호{' '}
                    <span className="font-normal text-[#64748b]">
                      {isSms ? '(문자 인증번호를 받는 번호)' : '(간편인증 알림을 받는 번호)'}
                    </span>
                  </label>
                  <input
                    id="hira-auth-mobile"
                    value={mobileNo}
                    onChange={(e) => setMobileNo(digitsOnly(e.target.value).slice(0, 11))}
                    disabled={!consent || isLocked}
                    inputMode="tel"
                    autoComplete="off"
                    maxLength={11}
                    placeholder="01012345678"
                    className="mt-1 min-h-[48px] w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] tracking-wide text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb] disabled:bg-[#f1f5f9] disabled:text-[#64748b]"
                  />
                </div>

                {isSms ? (
                  <div>
                    <div className="text-[12.5px] font-bold text-[#334155]">
                      통신사 <span className="font-normal text-[#64748b]">(휴대폰번호의 통신사)</span>
                    </div>
                    <div className="mt-1.5 grid grid-cols-3 gap-1.5" role="group" aria-label="통신사">
                      {HYPHEN_CARRIERS.map((c) => (
                        <button
                          key={c.v}
                          id={`hira-auth-carrier-${c.v}`}
                          type="button"
                          onClick={() => setCarrier(c.v)}
                          disabled={isLocked}
                          aria-pressed={carrierCode === c.v}
                          className={[
                            'min-h-[44px] rounded-xl border px-2 py-2 text-[12.5px] font-extrabold transition',
                            carrierCode === c.v
                              ? 'border-[#0e1e3a] bg-[#2272eb] text-white'
                              : 'border-[#cbd5e1] bg-white text-[#0e1e3a] hover:bg-[#f1f5f9]',
                            isLocked ? 'opacity-60' : ''
                          ].join(' ')}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                    {carrier ? (
                      <p className="mt-1 text-[11px] leading-relaxed text-[#64748b]">
                        선택한 통신사: <b>{carrierLabelOf(carrierCode)}</b>
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] leading-relaxed text-[#64748b]">
                        알뜰폰(MVNO)은 쓰시는 통신망의 알뜰폰 항목을 골라 주세요.
                      </p>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="text-[12.5px] font-bold text-[#334155]">간편인증 수단</div>
                    <div className="mt-1.5 grid grid-cols-3 gap-1.5" role="group" aria-label="간편인증 수단">
                      {primarySteps.map((s) => (
                        <button
                          key={s.v}
                          id={`hira-auth-step-${s.v}`}
                          type="button"
                          onClick={() => setStep(s.v)}
                          disabled={isLocked}
                          aria-pressed={step === s.v}
                          className={[
                            'min-h-[44px] rounded-xl border px-2 py-2 text-[13px] font-extrabold transition',
                            step === s.v
                              ? 'border-[#0e1e3a] bg-[#2272eb] text-white'
                              : 'border-[#cbd5e1] bg-white text-[#0e1e3a] hover:bg-[#f1f5f9]',
                            isLocked ? 'opacity-60' : ''
                          ].join(' ')}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowMoreSteps((v) => !v)}
                      aria-expanded={showMoreSteps}
                      className="mt-1.5 min-h-[36px] text-[12px] font-semibold text-[#1b64da] underline underline-offset-2"
                    >
                      {showMoreSteps ? '다른 인증수단 접기' : '다른 인증수단 보기'}
                    </button>
                    {showMoreSteps ? (
                      <div className="mt-1 grid grid-cols-3 gap-1.5">
                        {moreSteps.map((s) => (
                          <button
                            key={s.v}
                            id={`hira-auth-step-${s.v}`}
                            type="button"
                            onClick={() => setStep(s.v)}
                            disabled={isLocked}
                            aria-pressed={step === s.v}
                            className={[
                              'min-h-[44px] rounded-xl border px-2 py-2 text-[13px] font-extrabold transition',
                              step === s.v
                                ? 'border-[#0e1e3a] bg-[#2272eb] text-white'
                                : 'border-[#cbd5e1] bg-white text-[#0e1e3a] hover:bg-[#f1f5f9]',
                              isLocked ? 'opacity-60' : ''
                            ].join(' ')}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              {!inConfirmStep && !smsActive ? (
                <>
                  <button
                    id="hira-auth-start"
                    type="button"
                    onClick={() => void (isSms ? requestSmsAuth() : requestAuth())}
                    disabled={!canPressStart || (isSms && !carrierCode)}
                    className="mt-4 inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-4 py-3.5 text-[16px] font-black text-white transition hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#334155]"
                  >
                    {busy === 'start' ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : isSms ? (
                      <Smartphone className="h-5 w-5" />
                    ) : (
                      <MessageCircle className="h-5 w-5" />
                    )}
                    {busy === 'start'
                      ? isSms
                        ? '문자 인증 요청 중…'
                        : '인증 기다리는 중…'
                      : isSms
                        ? '문자(SMS)로 인증 요청'
                        : `${chosenLabel}으로 인증 요청`}
                  </button>
                  {!consent ? (
                    <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">STEP 1 동의에 체크하면 버튼이 켜집니다.</p>
                  ) : isSms && !carrierCode ? (
                    <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">통신사를 고르면 버튼이 켜집니다.</p>
                  ) : busy === 'start' && !isSms ? (
                    <div role="status" className="mt-2 rounded-xl bg-[#e8f3ff] px-3.5 py-3 text-center" style={{ wordBreak: 'keep-all' }}>
                      <p className="text-[15px] font-extrabold leading-snug text-[#0e1e3a]">
                        📱 {chosenLabel} 알림이 오면 <span className="text-[#1b64da]">인증</span>해 주세요
                      </p>
                      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#475569]">
                        인증을 마치고 이 화면으로 돌아오면 진료내역을 자동으로 가져와요. 보통 1분 안에 끝나요.
                        <br />이 화면을 닫거나 새로고침하지 말아 주세요.
                      </p>
                    </div>
                  ) : notice && !error ? (
                    <p role="status" className="mt-2 rounded-xl bg-[#e8f3ff] px-3.5 py-2.5 text-center text-[12.5px] font-semibold leading-relaxed text-[#1b64da]">
                      {notice}
                    </p>
                  ) : isSms ? (
                    <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">
                      누르면 통신사 확인 후 보안문자 또는 문자 인증번호를 입력하게 돼요.
                    </p>
                  ) : (
                    <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">누르면 {chosenLabel} 알림이 가요. 인증까지 보통 1분 안에 끝나요.</p>
                  )}
                </>
              ) : null}
            </section>

            {/* 문자(SMS) 인증 — 보안문자 입력 (step 'captcha') */}
            {smsPhase === 'captcha' ? (
              <section
                id="hira-auth-sms-captcha"
                aria-labelledby="hira-auth-sms-captcha-title"
                className="rounded-[22px] border border-[#bfdbfe] bg-white p-4 text-[#0e1e3a]"
              >
                <div className="flex items-center gap-2">
                  <StepBadge n={3} done={false} />
                  <h2 id="hira-auth-sms-captcha-title" className="text-[15px] font-extrabold text-[#0e1e3a]">
                    보안문자 입력
                  </h2>
                </div>
                <p className="mt-2 text-[12.5px] leading-relaxed text-[#475569]">
                  {carrierLabelOf(carrierCode) ? `${carrierLabelOf(carrierCode)} · ` : ''}아래 보안문자를 입력하고 [보안문자 확인]을 눌러 주세요.
                </p>
                {captchaSrc && !captchaBroken ? (
                  <div className="mt-3 flex justify-center rounded-xl border border-[#e2e8f0] bg-white p-3">
                    <img
                      id="hira-auth-captcha-img"
                      src={captchaSrc}
                      alt="보안문자 이미지"
                      className="h-[60px] w-full max-w-full select-none object-contain"
                      draggable={false}
                      onError={() => setCaptchaBroken(true)}
                    />
                  </div>
                ) : (
                  <p
                    id="hira-auth-captcha-error"
                    role="status"
                    className="mt-3 rounded-xl border border-[#fde68a] bg-[#fffbeb] px-3.5 py-2.5 text-center text-[12.5px] font-semibold leading-relaxed text-[#92400e]"
                  >
                    보안문자 이미지를 표시하지 못했어요. [새로고침]을 눌러 다시 받아 주세요.
                  </p>
                )}
                <div className="mt-3 flex items-center gap-2">
                  <input
                    id="hira-auth-captcha"
                    value={smsInput}
                    onChange={(e) => setSmsInput(e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 12))}
                    disabled={busyAny}
                    inputMode="text"
                    autoComplete="off"
                    autoCapitalize="characters"
                    maxLength={12}
                    placeholder="보안문자 입력"
                    aria-label="보안문자"
                    className="min-h-[48px] min-w-0 flex-1 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[16px] tracking-widest text-[#0f172a] outline-none placeholder:tracking-normal placeholder:text-[#94a3b8] focus:border-[#2272eb] disabled:bg-[#f1f5f9]"
                  />
                  <button
                    id="hira-auth-captcha-refresh"
                    type="button"
                    onClick={() => void refreshCaptcha()}
                    disabled={busyAny}
                    className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-1 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-60"
                  >
                    {busy === 'refresh' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    새로고침
                  </button>
                </div>

                {error ? (
                  <p role="alert" className="mt-2 rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-[12.5px] font-semibold leading-relaxed text-[#be123c]">
                    {error}
                  </p>
                ) : null}
                {notice && !error ? (
                  <p role="status" className="mt-2 rounded-xl bg-[#e8f3ff] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#1b64da]">
                    {notice}
                  </p>
                ) : null}

                <button
                  id="hira-auth-sms-confirm"
                  type="button"
                  onClick={() => void confirmSms()}
                  disabled={busyAny || cooldown > 0 || smsExhausted}
                  className="mt-3 inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-4 py-3.5 text-[16px] font-black text-white transition hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#334155]"
                >
                  {busy === 'confirm' ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />}
                  {busy === 'confirm' ? '확인 중…' : cooldown > 0 ? `${cooldown}초 후 다시 시도` : '보안문자 확인'}
                </button>
                <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">
                  확인은 최대 {MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS}번까지 시도할 수 있어요. ({Math.min(smsAttempts, MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS)}/{MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS})
                </p>

                {smsExhausted ? (
                  <button
                    type="button"
                    onClick={retryFromStart}
                    className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[#cfe3ff] bg-white px-4 text-[13px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
                  >
                    문자 인증 요청부터 다시 하기
                  </button>
                ) : null}
              </section>
            ) : null}

            {/* 문자(SMS) 인증 — 문자 인증번호 입력 (step 'identityCheck') */}
            {smsPhase === 'sms' ? (
              <section
                id="hira-auth-sms-code"
                aria-labelledby="hira-auth-sms-code-title"
                className="rounded-[22px] border border-[#bfdbfe] bg-white p-4 text-[#0e1e3a]"
              >
                <div className="flex items-center gap-2">
                  <StepBadge n={4} done={false} />
                  <h2 id="hira-auth-sms-code-title" className="text-[15px] font-extrabold text-[#0e1e3a]">
                    문자 인증번호 입력
                  </h2>
                </div>
                <div className="mt-3 rounded-xl bg-[#e8f3ff] px-3.5 py-3 text-center">
                  <p className="text-[15px] font-extrabold leading-snug text-[#0e1e3a]" style={{ wordBreak: 'keep-all' }}>
                    📱 {carrierLabelOf(carrierCode) ? `${carrierLabelOf(carrierCode)} · ` : ''}휴대폰으로 온
                    <br />
                    <span className="text-[#1b64da]">문자 인증번호</span>를 입력해 주세요
                  </p>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-[#475569]">
                    인증번호가 오지 않으면 스팸함을 확인하시거나, [인증 요청부터 다시 하기]로 새로 요청해 주세요.
                  </p>
                </div>
                <input
                  id="hira-auth-smscode"
                  value={smsInput}
                  onChange={(e) => setSmsInput(digitsOnly(e.target.value).slice(0, 8))}
                  disabled={busyAny}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  placeholder="문자 인증번호"
                  aria-label="문자 인증번호"
                  className="mt-3 min-h-[48px] w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-center text-[18px] tracking-[0.3em] text-[#0f172a] outline-none placeholder:text-[13px] placeholder:tracking-normal placeholder:text-[#94a3b8] focus:border-[#2272eb] disabled:bg-[#f1f5f9]"
                />

                {error ? (
                  <p role="alert" className="mt-2 rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-[12.5px] font-semibold leading-relaxed text-[#be123c]">
                    {error}
                  </p>
                ) : null}
                {notice && !error ? (
                  <p role="status" className="mt-2 rounded-xl bg-[#e8f3ff] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#1b64da]">
                    {notice}
                  </p>
                ) : null}

                <button
                  id="hira-auth-sms-verify"
                  type="button"
                  onClick={() => void confirmSms()}
                  disabled={busyAny || cooldown > 0 || smsExhausted}
                  className="mt-3 inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-4 py-3.5 text-[16px] font-black text-white transition hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#334155]"
                >
                  {busy === 'confirm' ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />}
                  {busy === 'confirm' ? '확인 중…' : cooldown > 0 ? `${cooldown}초 후 다시 시도` : '인증번호 확인'}
                </button>
                <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">
                  확인은 최대 {MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS}번까지 시도할 수 있어요. ({Math.min(smsAttempts, MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS)}/{MAX_HYPHEN_SMS_CONFIRM_ATTEMPTS})
                </p>

                <button
                  type="button"
                  onClick={retryFromStart}
                  className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[#cfe3ff] bg-white px-4 text-[13px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
                >
                  인증 요청부터 다시 하기
                </button>
              </section>
            ) : null}
            {inConfirmStep ? (
              <section aria-labelledby="hira-auth-step3" className="rounded-[22px] border border-[#bfdbfe] bg-white p-4 text-[#0e1e3a]">
                <div className="flex items-center gap-2">
                  <StepBadge n={3} done={false} />
                  <h2 id="hira-auth-step3" className="text-[15px] font-extrabold text-[#0e1e3a]">
                    {chosenLabel}에서 확인하기
                  </h2>
                </div>
                <div className="mt-3 rounded-xl bg-[#e8f3ff] px-3.5 py-3 text-center">
                  <p className="text-[15px] font-extrabold leading-snug text-[#0e1e3a]" style={{ wordBreak: 'keep-all' }}>
                    📱 {chosenLabel}에 온 알림에서
                    <br />
                    <span className="text-[#1b64da]">[확인]</span>을 눌러 주세요
                  </p>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-[#475569]">
                    {chosenLabel} 확인 후 아래 버튼을 한 번 눌러 주세요. 진료내역({periodText})을 자동으로 가져옵니다.
                  </p>
                </div>

                {error ? (
                  <p role="alert" className="mt-2 rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-[12.5px] font-semibold leading-relaxed text-[#be123c]">
                    {error}
                  </p>
                ) : null}
                {notice && !error ? (
                  <p role="status" className="mt-2 rounded-xl bg-[#e8f3ff] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#1b64da]">
                    {notice}
                  </p>
                ) : null}

                <button
                  id="hira-auth-confirm"
                  type="button"
                  onClick={() => void confirmAuth()}
                  disabled={busyAny || cooldown > 0}
                  className="mt-3 inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-4 py-3.5 text-[16px] font-black text-white transition hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#334155]"
                >
                  {busy === 'confirm' ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />}
                  {busy === 'confirm'
                    ? '확인 중…'
                    : cooldown > 0
                      ? `${cooldown}초 후 다시 시도`
                      : `${chosenLabel}에서 확인했어요`}
                </button>
                <p className="mt-1.5 text-center text-[11.5px] text-[#64748b]">
                  확인은 최대 {MAX_HYPHEN_CONFIRM_ATTEMPTS}번까지 시도할 수 있어요. ({Math.min(confirmAttempts, MAX_HYPHEN_CONFIRM_ATTEMPTS)}/{MAX_HYPHEN_CONFIRM_ATTEMPTS})
                </p>

                {confirmExhausted ? (
                  <button
                    type="button"
                    onClick={retryFromStart}
                    className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[#cfe3ff] bg-white px-4 text-[13px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
                  >
                    인증 요청부터 다시 하기
                  </button>
                ) : null}
              </section>
            ) : null}

            {/* 폴백 — 대신 심평원 PDF로 올리기 */}
            <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
              <button
                id="hira-auth-fallback"
                type="button"
                onClick={() => setFallbackOpen((v) => !v)}
                aria-expanded={fallbackOpen}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#cbd5e1] bg-[#f8fafc] px-4 text-[13.5px] font-extrabold text-[#334155] hover:bg-[#f1f5f9]"
              >
                <FileUp className="h-4 w-4" />
                대신 심평원 PDF로 올리기
              </button>
              {fallbackOpen ? (
                <div className="mt-3 rounded-xl bg-[#f8fafc] p-3 text-[12.5px] leading-relaxed text-[#334155]">
                  <p className="font-extrabold text-[#0e1e3a]">간편인증이 안 되면 이렇게 하세요</p>
                  <ol className="mt-1.5 space-y-1">
                    <li>
                      1. 담당 설계사에게 카톡으로 <b>PDF 업로드 링크</b>를 요청하세요.
                    </li>
                    <li>
                      2. 받은 링크에서 심평원에서 내려받은 <b>진료정보 PDF</b>를 올리면 돼요. (0원 · 10초)
                    </li>
                  </ol>
                  <a
                    href={HIRA_OPEN_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-[#e0f2fe] px-3 text-[12.5px] font-extrabold text-[#075985] hover:brightness-95"
                  >
                    <ExternalLink className="h-4 w-4" /> 건강보험심사평가원 열기 (PDF 받는 곳)
                  </a>
                  <p className="mt-1.5 text-[11px] text-[#64748b]">
                    심평원 로그인(간편인증) → 「상병항목 표시」 체크 → 「전체 다운로드」 → PDF 저장
                  </p>
                </div>
              ) : null}
            </section>

            {error && !inConfirmStep && !smsActive ? (
              <p role="alert" className="rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-3.5 py-2.5 text-[12.5px] font-semibold leading-relaxed text-[#be123c]">
                {error}
              </p>
            ) : null}

            <p className="px-1 text-[11px] leading-relaxed text-[#64748b]">
              · 진료내역은 담당 설계사와 대표·관리자만 열람할 수 있고, 보관 기간(30일)이 지나면 파기됩니다.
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
