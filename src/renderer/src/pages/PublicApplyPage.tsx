import { BRAND } from '@renderer/brand/brand'
import PublicPage from '@renderer/components/public-page/PublicPage'
import { useMemo, useState } from 'react'
import { ShieldCheck, CheckCircle2, PhoneCall } from 'lucide-react'
import { getFunctionsBaseUrl, getSupabaseAnonKey } from '@renderer/services/commercial/supabaseClient'

/**
 * 셀프 유입 퍼널 공개 랜딩 — 로그인 없이 접근하는 "무료 보험 보장분석 신청" 페이지.
 *
 * FC 개인 QR/링크(?apply=1&fc=<프로필id>&fcn=<이름>)로 진입한다. 신청은
 * public-lead-submit 엣지 함수가 접수해 leads로 들어가고(FC 귀속 또는 자동배정),
 * 기존 DB 배정 화면·알림 흐름을 그대로 탄다.
 *
 * 이 화면은 SessionProvider 밖에서 렌더된다(App 게이트에서 분기) — 앱 상태·로그인에
 * 의존하지 않는다. 스팸 방어용 허니팟(website) 필드를 숨겨 둔다.
 */

const INTERESTS = ['보험 점검·보장분석', '보험료 절감', '신규 가입 상담', '기타'] as const

export default function PublicApplyPage(): JSX.Element {
  const params = useMemo(() => new URLSearchParams(window.location.search), [])
  const fcCode = params.get('fc') ?? ''
  const fcName = (params.get('fcn') ?? '').slice(0, 20)

  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [interest, setInterest] = useState<string>(INTERESTS[0])
  const [memo, setMemo] = useState('')
  const [consent, setConsent] = useState(false)
  const [website, setWebsite] = useState('') // 허니팟 — 사람은 볼 수 없음
  const [state, setState] = useState<'idle' | 'submitting' | 'done'>('idle')
  const [doneMessage, setDoneMessage] = useState('')
  const [error, setError] = useState<string | null>(null)

  const phoneOk = /^010[-\s]?\d{3,4}[-\s]?\d{4}$/.test(phone.trim())
  const canSubmit = name.trim().length >= 2 && phoneOk && consent && state !== 'submitting'

  const submit = async (): Promise<void> => {
    if (!canSubmit) return
    const base = getFunctionsBaseUrl()
    const anon = getSupabaseAnonKey()
    if (!base || !anon) {
      setError('일시적으로 접수가 어렵습니다. 잠시 후 다시 시도해 주세요.')
      return
    }
    setState('submitting')
    setError(null)
    try {
      const res = await fetch(`${base}/public-lead-submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
        body: JSON.stringify({ name: name.trim(), phone: phone.trim(), interest, memo, consent, fcCode, website })
      })
      const data = (await res.json().catch(() => null)) as { success?: boolean; message?: string; error?: string } | null
      if (!res.ok || !data?.success) {
        setError(data?.error ?? '접수 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')
        setState('idle')
        return
      }
      setDoneMessage(data.message ?? '신청이 접수되었습니다. 담당 설계사가 곧 연락드립니다.')
      setState('done')
    } catch {
      setError('접수 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')
      setState('idle')
    }
  }

  const input =
    'min-h-[48px] w-full rounded-[10px] border border-[#cbd5e1] bg-white px-3 text-[16px] text-[#0e1e3a] placeholder:text-[#64748b] focus:border-[#2272eb] focus:outline-none'

  return (
    <PublicPage
      largeTitle
      title={
        <>
          무료 보험 보장분석
          <br />
          신청하기
        </>
      }
      lead={
        <>
          가입 권유 없이, 지금 보험이 잘 되어 있는지
          <br />
          전문가가 무료로 꼼꼼히 점검해 드립니다.
        </>
      }
      facts={fcName ? [<b key="fc" className="font-bold text-[#1b64da]">담당 설계사 · {fcName}</b>] : []}
      footer={`${BRAND.name} — 고객의 보장을 먼저 생각합니다.`}
    >
        <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4">
          {state === 'done' ? (
            <div className="py-8 text-center">
              <CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-[#059669]" />
              <p className="text-[17px] font-bold text-[#0e1e3a]">신청 완료!</p>
              <p className="mt-2 text-[15px] leading-relaxed text-[#334155]">{doneMessage}</p>
              <p className="mt-4 inline-flex items-center gap-1.5 text-[13px] text-[#475569]">
                <PhoneCall className="h-4 w-4 shrink-0" /> 영업일 기준 1일 내 연락드립니다.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <label htmlFor="apply-name" className="mb-2 block text-[15px] font-medium text-[#0e1e3a]">성함 *</label>
                <input id="apply-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="홍길동" autoComplete="name" className={input} />
              </div>
              <div>
                <label htmlFor="apply-phone" className="mb-2 block text-[15px] font-medium text-[#0e1e3a]">휴대폰 번호 *</label>
                <input
                  id="apply-phone"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="010-0000-0000"
                  inputMode="tel"
                  autoComplete="tel"
                  aria-describedby="apply-phone-hint"
                  className={input}
                />
                {phone.trim() && !phoneOk ? <p id="apply-phone-hint" className="mt-2 text-[13px] text-[#be123c]">010으로 시작하는 휴대폰 번호를 입력해 주세요.</p> : null}
              </div>
              <div>
                <span id="apply-interest-label" className="mb-2 block text-[15px] font-medium text-[#0e1e3a]">무엇이 궁금하세요?</span>
                <div role="group" aria-labelledby="apply-interest-label" className="grid grid-cols-2 gap-2">
                  {INTERESTS.map((it) => (
                    <button
                      key={it}
                      type="button"
                      onClick={() => setInterest(it)}
                      aria-pressed={interest === it}
                      className={[
                        'min-h-[48px] rounded-[10px] border px-2 text-[15px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1b64da]',
                        interest === it ? 'border-[#2272eb] bg-[#2272eb] font-bold text-white' : 'border-[#cbd5e1] bg-white font-medium text-[#0e1e3a] hover:bg-[#e8f3ff]'
                      ].join(' ')}
                    >
                      {it}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="apply-memo" className="mb-2 block text-[15px] font-medium text-[#0e1e3a]">남기실 말씀 (선택)</label>
                <input id="apply-memo" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="예: 저녁에 연락 부탁드려요" className={input} />
              </div>

              {/* 허니팟 — 화면에 보이지 않음. 봇만 채운다. */}
              <div className="hidden" aria-hidden="true">
                <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="website" />
              </div>

              {/* 필수 동의 — 체크 전에는 신청 버튼 비활성화 */}
              <div className="border-t border-[#e2e8f0] pt-4">
                <label htmlFor="apply-consent" className="flex cursor-pointer items-start gap-2">
                  <input
                    id="apply-consent"
                    type="checkbox"
                    required
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    aria-describedby="apply-consent-detail"
                    className="mt-0.5 h-5 w-5 shrink-0 accent-[#2272eb]"
                  />
                  <span className="text-[15px] leading-snug">
                    <b className="text-[#0e1e3a]">[필수] 개인정보 수집·이용에 동의합니다</b>
                  </span>
                </label>
                <div id="apply-consent-detail" className="mt-3 space-y-1.5 text-[13px] leading-relaxed text-[#475569]">
                  <p>· <b>수집·이용 목적</b>: 무료 보험 보장분석 상담 및 상담 연락</p>
                  <p>· <b>수집 항목</b>: 성함, 휴대폰 번호, 관심 분야, 남기실 말씀(선택)</p>
                  <p>· <b>보유·이용 기간</b>: 상담 목적 달성 시까지 보유하며, 상담 종료 또는 동의 철회 시 지체 없이 파기합니다.</p>
                  <p>· <b>동의 거부 권리 및 불이익</b>: 동의를 거부하실 수 있으나, 거부 시 무료 보장분석 신청이 접수되지 않습니다.</p>
                  <p>· <b>담당·문의</b>: {fcName ? `담당 설계사 ${fcName}` : '담당 설계사'} · {BRAND.name} (수집·이용 및 철회 요청 문의)</p>
                </div>
              </div>

              {error ? <p role="alert" className="rounded-[10px] border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-center text-[15px] font-medium leading-relaxed text-[#be123c]">{error}</p> : null}

              <button
                type="button"
                onClick={() => void submit()}
                disabled={!canSubmit}
                className="min-h-[56px] w-full rounded-[10px] bg-[#2272eb] px-4 py-3 text-[17px] font-bold text-white transition-colors hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:bg-[#e2e8f0] disabled:text-[#475569] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1b64da]"
              >
                {state === 'submitting' ? '접수 중…' : '무료 보장분석 신청하기'}
              </button>

              <p className="flex items-center justify-center gap-1.5 text-center text-[13px] text-[#475569]">
                <ShieldCheck className="h-4 w-4 shrink-0" /> 신청 즉시 담당 설계사에게만 전달됩니다.
              </p>
            </div>
          )}
        </div>
    </PublicPage>
  )
}
