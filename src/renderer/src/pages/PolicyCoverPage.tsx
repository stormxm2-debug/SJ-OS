import { useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'qrcode'
import Card from '@renderer/components/ui/Card'
import { useSession } from '@renderer/navigation/SessionContext'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { buildApplyLink } from '@renderer/services/commercial/referralService'
import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { buildPolicyCoverHtml, defaultCoverMessage, DEFAULT_FRIEND_TALK, type FriendTalk } from '@renderer/services/commercial/policyCover'
import { loadObjections } from '@renderer/services/commercial/objectionService'
import type { CustomerRecord } from '@shared/commercial/models'

// 표지·소개·약속 그림 (Higgsfield로 만든 그림, 글자 없음) — 인쇄 창에서도 보이도록 절대 주소로 넘긴다
const HERO_IMAGE_URL = new URL('../assets/policy-cover-hero.jpg', import.meta.url).href
const REFER_IMAGE_URL = new URL('../assets/policy-cover-refer.jpg', import.meta.url).href
const PROMISE_IMAGE_URL = new URL('../assets/policy-cover-promise.jpg', import.meta.url).href

/**
 * 증권 표지 만들기 — 증권 전달 때 함께 드리는 A4 '보장 안내서'.
 * 고객을 고르고 가입 내용만 채우면 표지가 완성되고, [인쇄 · PDF 저장]으로 출력한다.
 * 표지에는 경각심(통계) · 보장 요약 · 연락 시점 안내 · 소개 요청(내 소개 QR)이 들어간다.
 */

/** 미리보기 A4 한 장 폭·높이(px) */
const PREVIEW_W = 820
const PREVIEW_H = 1180

function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const inputCls =
  'w-full rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[14.5px] text-[#0e1e3a] outline-none focus:border-[#2272eb]'

export default function PolicyCoverPage(): JSX.Element {
  const { session } = useSession()
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [customerId, setCustomerId] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [insurer, setInsurer] = useState('')
  const [productName, setProductName] = useState('')
  const [contractDate, setContractDate] = useState(todayIso())
  // 편지에 찍히는 '드린 날' — 기본은 출력일(오늘). FC가 바꿀 수 있다.
  const [issuedOn, setIssuedOn] = useState(todayIso())
  const [monthlyPremium, setMonthlyPremium] = useState('')
  const [coverages, setCoverages] = useState('')
  const [message, setMessage] = useState('')
  const [fcTitle, setFcTitle] = useState(session.position ?? '')
  const [fcPhone, setFcPhone] = useState('')
  const [qr, setQr] = useState<string | undefined>()
  // 소개 대화 페이지 — 회사 '거절 대응' 목록 중 고객용 말이 있는 것(최대 4개), 없으면 기본 대화
  const [companyTalk, setCompanyTalk] = useState<FriendTalk[]>([])
  const [includeTalk, setIncludeTalk] = useState(true)
  useEffect(() => {
    void loadObjections().then((r) =>
      setCompanyTalk(r.items.filter((i) => i.friend && i.category !== '소개 거절').slice(0, 4).map((i) => ({ objection: i.objection, reply: i.friend })))
    )
  }, [])
  const friendTalk = includeTalk ? (companyTalk.length ? companyTalk : DEFAULT_FRIEND_TALK) : []
  const frameRef = useRef<HTMLIFrameElement>(null)
  // 미리보기 크기 맞춤 — 상자 폭이 A4보다 좁으면(폰) 비율대로 줄인다
  const previewBoxRef = useRef<HTMLDivElement>(null)
  const [previewScale, setPreviewScale] = useState(1)
  useEffect(() => {
    const el = previewBoxRef.current
    if (!el) return
    const fit = (): void => setPreviewScale(Math.min(1, (el.clientWidth - 16) / PREVIEW_W))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    void listCustomers({ mineOnly: true }).then((r) => setCustomers(r.customers))
    // 내 연락처 (프로필) — 표지 하단 명함에 표시
    void (async () => {
      try {
        await initSupabaseClient()
        const client = getSupabaseClient() as unknown as {
          from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: { phone?: string | null } | null }> } } }
        } | null
        if (!client || !session.id) return
        const { data } = await client.from('profiles').select('phone').eq('id', session.id).maybeSingle()
        if (data?.phone) setFcPhone((p) => p || String(data.phone))
      } catch {
        /* 연락처는 직접 입력 가능 */
      }
    })()
  }, [session.id])

  // 내 소개 신청 링크 QR — 고객이 찍으면 나에게 배정되는 소개 신청서가 열린다
  useEffect(() => {
    if (!session.id) return
    QRCode.toDataURL(buildApplyLink(session.id, session.name), { width: 360, margin: 1, color: { dark: '#0e1e3a', light: '#ffffff' } })
      .then(setQr)
      .catch(() => setQr(undefined))
  }, [session.id, session.name])

  const sortedCustomers = useMemo(() => [...customers].sort((a, b) => a.name.localeCompare(b.name, 'ko')), [customers])

  const pickCustomer = (id: string): void => {
    setCustomerId(id)
    const c = customers.find((x) => x.id === id)
    if (!c) return
    setCustomerName(c.name)
    if (!insurer && c.registeredInsurers.length > 0) setInsurer(c.registeredInsurers.join(', '))
  }

  const html = useMemo(
    () =>
      buildPolicyCoverHtml({
        customerName,
        insurer,
        productName,
        contractDate,
        monthlyPremium,
        coverages,
        message,
        fcName: session.name,
        fcTitle,
        fcPhone,
        referralQr: qr,
        issuedOn: issuedOn || todayIso(),
        friendTalk,
        heroImageUrl: HERO_IMAGE_URL,
        referImageUrl: REFER_IMAGE_URL,
        promiseImageUrl: PROMISE_IMAGE_URL
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customerName, insurer, productName, contractDate, issuedOn, monthlyPremium, coverages, message, session.name, fcTitle, fcPhone, qr, includeTalk, companyTalk]
  )

  const print = (): void => {
    const w = frameRef.current?.contentWindow
    if (!w) return
    w.focus()
    w.print()
  }

  const reset = (): void => {
    setCustomerId('')
    setCustomerName('')
    setInsurer('')
    setProductName('')
    setContractDate(todayIso())
    setIssuedOn(todayIso())
    setMonthlyPremium('')
    setCoverages('')
    setMessage('')
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center gap-1 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[15px] font-semibold text-[#64748b] hover:text-[#0e1e3a]"
          >
             새로 쓰기
          </button>
          <button
            type="button"
            onClick={print}
            disabled={!customerName.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2272eb] px-4 py-2 text-[15px] font-bold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
          >
             인쇄 · PDF 저장
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(300px,380px)_1fr]">
        <Card title="표지 내용">
          <div className="space-y-3">
            <Field label="고객 선택 (내 고객)">
              <select value={customerId} onChange={(e) => pickCustomer(e.target.value)} className={inputCls}>
                <option value="">— 고객을 고르거나 아래에 이름을 직접 입력 —</option>
                {sortedCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.phone ? ` · ${c.phone}` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="고객 이름 *">
              <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="예) 홍길동" className={inputCls} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="보험사">
                <input value={insurer} onChange={(e) => setInsurer(e.target.value)} placeholder="예) 삼성화재" className={inputCls} />
              </Field>
              <Field label="계약일">
                <input type="date" value={contractDate} onChange={(e) => setContractDate(e.target.value)} className={inputCls} />
              </Field>
            </div>
            <Field label="편지 날짜 (드린 날) · 기본 출력일">
              <input type="date" value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} className={inputCls} />
            </Field>
            <Field label="상품명">
              <input value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="예) 무배당 건강보험" className={inputCls} />
            </Field>
            <Field label="월 보험료">
              <input value={monthlyPremium} onChange={(e) => setMonthlyPremium(e.target.value)} placeholder="예) 87,400원" className={inputCls} />
            </Field>
            <Field label="주요 보장 (한 줄에 하나)">
              <textarea
                value={coverages}
                onChange={(e) => setCoverages(e.target.value)}
                rows={5}
                placeholder={'예)\n암 진단비 5,000만원\n뇌혈관질환 진단비 2,000만원\n실손의료비'}
                className={inputCls}
              />
            </Field>
            <Field label="인사말 (비우면 기본 문구)">
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                placeholder={defaultCoverMessage(customerName || '고객')}
                className={inputCls}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="내 직함">
                <input value={fcTitle} onChange={(e) => setFcTitle(e.target.value)} placeholder="보험 전문 컨설턴트" className={inputCls} />
              </Field>
              <Field label="내 연락처">
                <input value={fcPhone} onChange={(e) => setFcPhone(e.target.value)} placeholder="010-0000-0000" className={inputCls} />
              </Field>
            </div>
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[#a7f3d0] bg-[#d1fae5] p-3">
              <input type="checkbox" checked={includeTalk} onChange={(e) => setIncludeTalk(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#065f46]" />
              <span className="text-[13.5px] leading-5 text-[#065f46]">
                <b>소개 대화 페이지 넣기</b> — 지인이 &quot;보험 이미 있어&quot;처럼 거절하면 고객이 어떻게 답하면 되는지 대화로 보여 줍니다.
                <span className="block text-[12.5px] text-[#047857]">
                  {companyTalk.length ? `회사 거절 대응 멘트 ${companyTalk.length}개 사용 (영업 → 거절 대응 RP → 멘트 관리에서 수정)` : '기본 대화 4개 사용 — 회사 멘트를 등록하면 그 내용으로 바뀝니다'}
                </span>
              </span>
            </label>
            <p className="text-[12.5px] leading-5 text-[#64748b]">
              표지 아래 QR은 <b>내 소개 신청 링크</b>입니다. 고객이 찍으면 소개 신청서가 열리고, 접수된 소개는 나에게 배정됩니다.
              인쇄 창에서 &quot;PDF로 저장&quot;을 고르면 카톡으로 보낼 파일도 만들 수 있어요.
            </p>
          </div>
        </Card>

        {/* 미리보기 — A4(약 820px) 폭으로 그리고 화면 폭에 맞춰 줄인다. 폰에서 오른쪽이 잘리던 문제(2026-12-19). 인쇄는 원래 크기 그대로. */}
        <div ref={previewBoxRef} className="overflow-hidden rounded-2xl border border-[#cbd5e1] bg-[#e9edf3] p-2">
          <div style={{ height: PREVIEW_H * previewScale }}>
            <iframe
              ref={frameRef}
              title="증권 표지 미리보기"
              srcDoc={html}
              className="rounded-xl bg-[#e9edf3]"
              style={{ width: PREVIEW_W, height: PREVIEW_H, transform: `scale(${previewScale})`, transformOrigin: 'top left' }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <label className="block">
      <span className="mb-1 block text-[12.5px] font-semibold text-[#64748b]">{label}</span>
      {children}
    </label>
  )
}
