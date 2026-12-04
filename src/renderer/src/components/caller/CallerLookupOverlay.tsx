import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Phone, X, UserRound, Inbox, HelpCircle, MapPin, Cake, StickyNote, Loader2 } from 'lucide-react'
import { lookupByPhone, type CallerLookupResult } from '@renderer/services/commercial/callerLookupService'
import { CUSTOMER_STATUS_LABEL } from '@renderer/services/commercial/customerValidation'
import { LEAD_STATUS_LABEL } from '@renderer/services/commercial/leadService'
import { getBirthInfo } from '@renderer/services/commercial/birthdayService'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { useSession } from '@renderer/navigation/SessionContext'
import type { View } from '@renderer/navigation/types'
import MapNavButtons from '@renderer/components/ui/MapNavButtons'

/**
 * 발신자 확인 창 — 전화가 오면 `?caller=<번호>`로 SJ 앱이 열리고(안드로이드 수신 감지 앱이
 * 자동으로 열어줌), 그 번호가 내 고객/내 DB(리드)인지 즉시 카드로 띄운다. 저장 안 해둔
 * 번호도 앱이 대신 "누군지" 알려준다. 매칭이 없으면 미등록(신규일 수 있음)으로 표시.
 *
 * 로그인 후(AppGate) 어느 화면 위에도 뜨도록 전역 오버레이로 마운트한다.
 */

function readCaller(): string | null {
  try {
    const q = new URLSearchParams(window.location.search).get('caller')
    return q && q.trim() ? q.trim() : null
  } catch {
    return null
  }
}

/** URL에서 caller 파라미터만 제거 (새로고침 시 다시 안 뜨게). */
function clearCallerParam(): void {
  try {
    const url = new URL(window.location.href)
    url.searchParams.delete('caller')
    window.history.replaceState(window.history.state, '', url.toString())
  } catch {
    /* ignore */
  }
}

function age(birthYear?: number): number | null {
  if (!birthYear) return null
  const a = new Date().getFullYear() - birthYear + 1 // 한국 나이 근사
  return a > 0 && a < 130 ? a : null
}

export default function CallerLookupOverlay(): JSX.Element | null {
  const { navigate } = useNavigation()
  const { session } = useSession()
  // 대표·관리자·총무는 전체 DB에서, FC·팀장은 본인 배정 DB에서 발신자를 찾는다.
  const allLeads = session.role === 'owner' || session.role === 'admin' || session.role === 'back-office'
  const [caller, setCaller] = useState<string | null>(() => readCaller())
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<CallerLookupResult | null>(null)

  // URL 변화(딥링크로 새로 들어오거나 뒤로가기) 감지
  useEffect(() => {
    const sync = (): void => setCaller(readCaller())
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  useEffect(() => {
    if (!caller) {
      setResult(null)
      return
    }
    let alive = true
    setLoading(true)
    setResult(null)
    void lookupByPhone(caller, { allLeads }).then((r) => {
      if (alive) {
        setResult(r)
        setLoading(false)
      }
    })
    return () => {
      alive = false
    }
  }, [caller, allLeads])

  const close = useCallback((): void => {
    clearCallerParam()
    setCaller(null)
    setResult(null)
  }, [])

  if (!caller) return null

  const telHref = `tel:${(result?.normalized || caller).replace(/[^0-9+]/g, '')}`

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={close}>
      <div
        className="w-full max-w-md overflow-hidden rounded-t-3xl bg-white text-[#0e1e3a] shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 헤더 */}
        <div className="flex items-center justify-between gap-2 border-b border-[#e2e8f0] bg-gradient-to-r from-indigo-600 to-blue-600 px-4 py-3 text-white">
          <div className="flex items-center gap-2">
            <Phone className="h-4 w-4" />
            <span className="text-sm font-bold">발신자 확인</span>
          </div>
          <button type="button" onClick={close} aria-label="닫기" className="rounded-full p-1 active:bg-white/20">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-4 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin" /> 조회 중…
            </div>
          ) : result ? (
            <CallerBody result={result} caller={caller} onGo={(v) => { close(); navigate(v) }} />
          ) : null}
        </div>

        {/* 전화 걸기 (공통) */}
        <div className="border-t border-[#e2e8f0] px-4 py-3">
          <a
            href={telHref}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white active:brightness-95"
          >
            <Phone className="h-4 w-4" /> {result?.normalized || caller} 전화 걸기
          </a>
        </div>
      </div>
    </div>
  )
}

function Row({ icon, label, children }: { icon: JSX.Element; label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex items-start gap-2 py-1.5 text-[13px]">
      <span className="mt-0.5 shrink-0 text-slate-500">{icon}</span>
      <span className="w-14 shrink-0 font-semibold text-[#475569]">{label}</span>
      <span className="min-w-0 flex-1 break-words font-medium text-[#0e1e3a]">{children}</span>
    </div>
  )
}

function CallerBody({
  result,
  caller,
  onGo
}: {
  result: CallerLookupResult
  caller: string
  onGo: (view: View) => void
}): JSX.Element {
  if (result.kind === 'customer' && result.customer) {
    const c = result.customer
    const info = getBirthInfo(c)
    const a = age(info?.birthYear)
    return (
      <div>
        <div className="mb-3 flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700">
            <UserRound className="h-3.5 w-3.5" /> 내 고객
          </span>
          <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[11px] font-semibold text-[#475569]">
            {CUSTOMER_STATUS_LABEL[c.status]}
          </span>
        </div>
        <div className="text-xl font-extrabold text-[#0e1e3a]">
          {c.name || '이름 미상'}
          {c.relation ? <span className="ml-1.5 text-sm font-semibold text-slate-500">· {c.relation}</span> : null}
          {a ? <span className="ml-1.5 text-sm font-semibold text-slate-500">· {a}세</span> : null}
        </div>
        <div className="mt-2 divide-y divide-[#f1f5f9]">
          {c.registeredInsurers.length ? (
            <Row icon={<Inbox className="h-3.5 w-3.5" />} label="가입사">{c.registeredInsurers.join(', ')}</Row>
          ) : null}
          {info ? (
            <Row icon={<Cake className="h-3.5 w-3.5" />} label="생일">{`${info.month}월 ${info.day}일${info.birthYear ? ` (${info.birthYear}년생)` : ''}`}</Row>
          ) : null}
          {c.address ? (
            <Row icon={<MapPin className="h-3.5 w-3.5" />} label="주소">
              <span className="block break-words">{c.address}</span>
              <span className="mt-1 block"><MapNavButtons location={c.address} /></span>
            </Row>
          ) : null}
          {c.memo ? <Row icon={<StickyNote className="h-3.5 w-3.5" />} label="메모">{c.memo}</Row> : null}
        </div>
        <button
          type="button"
          onClick={() => onGo({ name: 'customer' })}
          className="mt-3 w-full rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm font-bold text-indigo-700 active:bg-indigo-100"
        >
          고객 화면 열기
        </button>
      </div>
    )
  }

  if (result.kind === 'lead' && result.lead) {
    const l = result.lead
    return (
      <div>
        <div className="mb-3 flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700">
            <Inbox className="h-3.5 w-3.5" /> 내 DB (배정 고객)
          </span>
          <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[11px] font-semibold text-[#475569]">
            {LEAD_STATUS_LABEL[l.status]}
          </span>
        </div>
        <div className="text-xl font-extrabold text-[#0e1e3a]">{l.name || '이름 미상'}</div>
        <div className="mt-2 divide-y divide-[#f1f5f9]">
          {l.dbType ? <Row icon={<Inbox className="h-3.5 w-3.5" />} label="DB종류">{l.dbType}</Row> : null}
          {l.vendor ? <Row icon={<Inbox className="h-3.5 w-3.5" />} label="업체">{l.vendor}</Row> : null}
          {l.source ? <Row icon={<Inbox className="h-3.5 w-3.5" />} label="출처">{l.source}</Row> : null}
          {l.fcNote ? <Row icon={<StickyNote className="h-3.5 w-3.5" />} label="내 메모">{l.fcNote}</Row> : null}
          {l.memo ? <Row icon={<StickyNote className="h-3.5 w-3.5" />} label="원본">{l.memo}</Row> : null}
        </div>
        <button
          type="button"
          onClick={() => onGo({ name: 'leads' })}
          className="mt-3 w-full rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-bold text-amber-700 active:bg-amber-100"
        >
          DB배정 화면 열기
        </button>
      </div>
    )
  }

  // 미등록
  return (
    <div className="py-2 text-center">
      <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#f1f5f9]">
        <HelpCircle className="h-7 w-7 text-[#94a3b8]" />
      </div>
      <div className="text-lg font-extrabold text-[#0e1e3a]">{result.normalized || caller}</div>
      <p className="mt-1.5 text-sm text-slate-500">
        내 고객·내 DB에 없는 번호입니다.
        <br />신규 고객일 수 있어요.
      </p>
    </div>
  )
}
