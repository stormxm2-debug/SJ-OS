import { useEffect, useMemo, useState } from 'react'
import { Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import {
  listRegistrations,
  processRegistration,
  REGISTRATION_STATUS_LABEL,
  type CustomerRegistration
} from '@renderer/services/commercial/registrationService'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { reRegisteredInsurers } from '@shared/insurance/reRegistration'
import KbRegistrationConsentPanel from '@renderer/components/customer/KbRegistrationConsentPanel'
import { hasRegistrationConsentInsurer } from '@renderer/services/insurance-claim/registrationConsentDefaults'
import { registerStopKind } from '@shared/insurance/registrationRegisterNote'

/**
 * 고객등록 관리 (관리자 전용) — 직원들의 보험사 고객등록 요청을 처리한다.
 * [완료] = customers.registered_insurers 병합 + 상태 done → 요청 직원에게 실시간
 * 알림 전송(UPDATE 이벤트). [반려] = 상태만 rejected + 알림.
 */

const RT_TABLES = ['customer_registrations']

/** 보험사 전산 등록용 한 줄 — 흰 배경에 진한 글자 명시(상속 X). 빈 값은 '미입력'. */
function RegInfo({ label, value, highlight, wide }: { label: string; value?: string; highlight?: boolean; wide?: boolean }): JSX.Element {
  const v = (value ?? '').trim()
  return (
    <div className={wide ? 'col-span-2 sm:col-span-3' : ''}>
      <div className="text-[12px] font-bold text-[#64748b]">{label}</div>
      <div className={['break-words text-[14.5px] leading-5', v ? (highlight ? 'font-extrabold text-[#0e1e3a]' : 'font-semibold text-[#0e1e3a]') : 'font-semibold text-[#c026d3]'].join(' ')}>
        {v || '미입력'}
      </div>
    </div>
  )
}

export default function RegistrationAdminPage(): JSX.Element {
  const [items, setItems] = useState<CustomerRegistration[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    const res = await listRegistrations()
    setItems(res.items)
    setError(res.ok ? undefined : res.error)
    setLoading(false)
  }
  useEffect(() => {
    void load()
  }, [])
  useRealtimeSync(RT_TABLES, load)

  const pending = useMemo(() => items.filter((i) => i.status === 'requested'), [items])
  const processed = useMemo(() => items.filter((i) => i.status !== 'requested').slice(0, 30), [items])

  const act = async (reg: CustomerRegistration, action: 'done' | 'rejected'): Promise<void> => {
    setBusyId(reg.id)
    const res = await processRegistration(reg, action)
    setBusyId(null)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setError(undefined)
    void load()
  }

  const fmt = (iso: string): string => {
    const t = Date.parse(iso)
    return Number.isNaN(t) ? '' : new Date(t).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  }

  return (
    <div className="space-y-4">
      <Card
        title={`고객등록 관리 · 대기 ${pending.length}건`}
        action={
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12.5px] font-medium text-[#334155] hover:bg-[#f8fafc]"
          >
             새로고침
          </button>
        }
      >
        <p className="text-[13.5px] text-[#64748b]">
          직원이 고객관리에서 보험사를 체크해 요청하면 여기로 모입니다. <b className="text-[#334155]">완료</b>하면 고객 카드에
          등록 배지가 붙고 요청한 직원에게 알림이 갑니다.
        </p>
        {error ? (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13.5px] text-rose-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </div>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 py-8 text-[15px] text-[#64748b]">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : pending.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-[#cbd5e1] py-8 text-center text-[13.5px] text-[#64748b]">
            대기 중인 요청이 없습니다. 👏
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            {pending.map((r) => (
              <div key={r.id} className="rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[12px] font-bold text-amber-700">대기</span>
                  <span className="text-[15px] font-bold text-[#0e1e3a]">{r.customerName || '(고객)'}</span>
                  {r.registerRequestedAt && !registerStopKind(r.note, r.registerRequestedAt) ? (
                    <span className="rounded-full bg-[#ede9fe] px-2 py-0.5 text-[12px] font-bold text-[#5b21b6]">
                      ⏳ 고객등록 진행 대기 중 · {fmt(r.registerRequestedAt)}
                    </span>
                  ) : null}
                  <span className="text-[13.5px] text-[#64748b]">{r.staffName || '(직원)'} 요청 · {fmt(r.requestedAt)}</span>
                  <span className="ml-auto flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => void act(r, 'done')}
                      disabled={busyId === r.id}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[12.5px] font-bold text-white transition hover:bg-emerald-500 disabled:opacity-60"
                    >
                      {busyId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} 완료
                    </button>
                    <button
                      type="button"
                      onClick={() => void act(r, 'rejected')}
                      disabled={busyId === r.id}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 text-[12.5px] font-medium text-[#475569] transition hover:text-rose-600 disabled:opacity-60"
                    >
                       반려
                    </button>
                  </span>
                </div>
                {r.customer ? (
                  <div className="mt-2 rounded-lg border border-amber-200 bg-white p-2">
                    <div className="mb-1 text-[12px] font-bold text-[#1b64da]">보험사 전산 등록용 정보</div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
                      <RegInfo label="주민번호" value={r.customer.rrn} highlight />
                      <RegInfo label="생년월일" value={r.customer.birthDate} />
                      <RegInfo label="연락처" value={r.customer.phone} />
                      <RegInfo label="직업" value={[r.customer.job, r.customer.jobGrade].filter(Boolean).join(' · ')} highlight />
                      <RegInfo
                        label="키 / 몸무게"
                        value={[r.customer.heightCm ? `${r.customer.heightCm}cm` : '', r.customer.weightKg ? `${r.customer.weightKg}kg` : ''].filter(Boolean).join(' / ')}
                      />
                      <RegInfo label="주소" value={r.customer.address} wide />
                      {r.customer.medicalHistory ? <RegInfo label="병력" value={r.customer.medicalHistory} wide /> : null}
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-[12.5px] font-semibold text-rose-700">
                    고객 정보를 불러오지 못했습니다. 새로고침 후에도 안 보이면 담당 FC에게 문의하세요.
                  </div>
                )}
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {r.insurers.map((ins) => (
                    <span key={ins} className="rounded-full bg-[#e8f3ff] px-2.5 py-0.5 text-[12.5px] font-semibold text-[#2272eb]">
                      {ins}
                      {reRegisteredInsurers(r, items).includes(ins) ? <b className="ml-1 text-[#92400e]">재등록</b> : null}
                    </span>
                  ))}
                </div>
                {r.note ? (
                  <p className="mt-1.5 break-words rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px] text-[#475569]">
                    📝 최근 메모: {r.note}
                  </p>
                ) : null}
                {hasRegistrationConsentInsurer(r.insurers) ? (
                  <KbRegistrationConsentPanel reg={r} allowPostFaxRegister />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="처리 이력">
        {processed.length === 0 ? (
          <p className="text-[13.5px] text-[#64748b]">아직 처리 이력이 없습니다.</p>
        ) : (
          <div className="space-y-1.5">
            {processed.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[13.5px]">
                <span
                  className={[
                    'rounded-full px-2 py-0.5 text-[12px] font-bold',
                    r.status === 'done' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                  ].join(' ')}
                >
                  {REGISTRATION_STATUS_LABEL[r.status]}
                </span>
                <span className="font-semibold text-[#0e1e3a]">{r.customerName}</span>
                <span className="text-[#64748b]">{r.insurers.join(' · ')}</span>
                {reRegisteredInsurers(r, items).length > 0 ? (
                  <span className="rounded-full bg-[#fef3c7] px-2 py-0.5 text-[12px] font-bold text-[#92400e]">재등록</span>
                ) : null}
                <span className="ml-auto text-[12.5px] text-[#64748b]">
                  {r.staffName} · {r.processedAt ? fmt(r.processedAt) : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
