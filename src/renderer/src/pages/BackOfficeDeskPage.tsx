import { useEffect, useMemo, useState } from 'react'
import { ClipboardCheck, Loader2, AlertTriangle, CheckCircle2, XCircle, RefreshCw, MessageSquarePlus, BellRing, Copy, Check, Eye } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole, isBackOffice } from '@renderer/navigation/roleAccess'
import {
  listRegistrations,
  processRegistration,
  markRegistrationsChecked,
  reopenRegistration,
  saveRegistrationNote,
  REGISTRATION_STATUS_LABEL,
  type CustomerRegistration,
  type RegistrationCustomerInfo
} from '@renderer/services/commercial/registrationService'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { signedUrlsFor } from '@renderer/services/commercial/customerFilesStorage'
import { ensureWebPushSubscription, webPushSupported } from '@renderer/services/push/webPush'
import KbRegistrationConsentPanel from '@renderer/components/customer/KbRegistrationConsentPanel'
import { isKbNonlifeRegistration } from '@renderer/services/insurance-claim/registrationConsentDefaults'
import KbPreConsentDialog from '@renderer/components/customer/KbPreConsentDialog'
import { isKbPreConsentReady } from '@renderer/services/insurance-claim/registrationPreConsent'
import { loadPreConsentStatus } from '@renderer/services/commercial/registrationPreConsentService'
import { parseRrn } from '@renderer/services/commercial/customerValidation'

/**
 * 총무 상황판 — FC가 고객등록을 저장하면 여기에 카드로 올라온다.
 *  - 총무·대표·관리자: [완료] [메모] [반려] 로 처리한다.
 *    · 완료: 고객 보험사 반영 + 상태 완료 → 요청 FC에게 알림
 *    · 메모: 저장 시 요청 FC에게 "총무 메모 도착" 알림 (다시 연락 유도)
 *    · 반려: 상태 반려 → 요청 FC에게 알림
 *  - FC: 본인이 올린 고객등록의 진행 상황과 총무 메모를 읽기 전용으로 본다.
 *    (DB 정책상 FC는 본인 요청만 조회되므로 다른 FC 건은 보이지 않는다.)
 * 목록은 실시간 구독으로 자동 갱신된다.
 */

// customers 도 구독 — FC가 고객정보를 고치면 총무 화면에 '수정됨'이 바로 반영되게.
const RT_TABLES = ['customer_registrations', 'customers']

type NotifyPerm = NotificationPermission | 'unsupported'

const PUSH_REASON: Record<string, string> = {
  unsupported: '이 브라우저는 웹 푸시를 지원하지 않습니다.',
  permission: '알림 권한이 허용되지 않았습니다. 주소창의 사이트 설정에서 알림을 허용해 주세요.',
  login: '로그인 정보를 확인하지 못했습니다. 다시 로그인해 주세요.',
  subscription: '이 기기의 알림 구독 정보를 만들지 못했습니다.',
  save: '서버에 알림 구독을 저장하지 못했습니다.',
  error: '알림 연결 중 오류가 났습니다.'
}

function readPerm(): NotifyPerm {
  try {
    if (typeof Notification === 'undefined') return 'unsupported'
    return Notification.permission
  } catch {
    return 'unsupported'
  }
}

export default function BackOfficeDeskPage(): JSX.Element {
  const { session } = useSession()
  // 처리 권한: 대표·관리자·총무비서. 그 외(FC·팀장)는 본인 건을 읽기 전용으로 본다.
  const canProcess = isAdminRole(session.role) || isBackOffice(session.role)

  const [items, setItems] = useState<CustomerRegistration[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>()
  // 담당자 본인의 KB 요청 중 고객 서명을 받은 것 (요청 id → 받은 시각). 조회 실패면 null.
  const [signedAt, setSignedAt] = useState<Record<string, string> | null>({})
  const [consentFor, setConsentFor] = useState<CustomerRegistration | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [memoId, setMemoId] = useState<string | null>(null)
  const [memoText, setMemoText] = useState('')
  // 처리 이력에서 고객정보를 펼쳐 볼 요청 id (대기로 되돌리지 않고 바로 확인)
  const [infoId, setInfoId] = useState<string | null>(null)
  const [perm, setPerm] = useState<NotifyPerm>(() => readPerm())
  // 이 기기의 웹 푸시 연결 상태 (앱을 닫아도 알림이 오도록 서버에 구독을 저장했는지)
  const [pushState, setPushState] = useState<{ ok: boolean; text: string } | null>(null)
  const [pushBusy, setPushBusy] = useState(false)

  const connectPush = async (): Promise<void> => {
    setPushBusy(true)
    const res = await ensureWebPushSubscription()
    setPushBusy(false)
    setPushState(
      res.ok
        ? { ok: true, text: '이 기기: 백그라운드 알림 연결됨 ✓' }
        : { ok: false, text: PUSH_REASON[res.reason ?? 'error'] ?? PUSH_REASON.error }
    )
  }
  useEffect(() => {
    void connectPush()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const load = async (): Promise<void> => {
    const res = await listRegistrations()
    setItems(res.items)
    setError(res.ok ? undefined : res.error)
    setLoading(false)
    if (!canProcess && isKbPreConsentReady()) {
      const kbIds = res.items.filter((i) => i.status === 'requested' && isKbNonlifeRegistration(i.insurers)).map((i) => i.id)
      const st = await loadPreConsentStatus(kbIds)
      setSignedAt(st.ok ? st.signedAt : null)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  useRealtimeSync(RT_TABLES, load)

  const pending = useMemo(() => items.filter((i) => i.status === 'requested'), [items])
  const processed = useMemo(() => items.filter((i) => i.status !== 'requested').slice(0, 30), [items])

  const unchecked = useMemo(() => pending.filter((i) => !i.checkedAt), [pending])

  // 총무 확인 표시 — 요청한 FC·팀장에게 '총무 확인 · 처리중'으로 보이게 한다.
  const markChecked = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return
    setBusyId(ids.length === 1 ? ids[0] : 'all')
    const res = await markRegistrationsChecked(ids)
    setBusyId(null)
    setError(res.ok ? undefined : res.error)
    if (res.ok) void load()
  }

  const reopen = async (reg: CustomerRegistration): Promise<void> => {
    setBusyId(reg.id)
    const res = await reopenRegistration(reg)
    setBusyId(null)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setError(undefined)
    void load()
  }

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

  const saveMemo = async (reg: CustomerRegistration): Promise<void> => {
    setBusyId(reg.id)
    const res = await saveRegistrationNote(reg, memoText)
    setBusyId(null)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setError(undefined)
    setMemoId(null)
    setMemoText('')
    void load()
  }

  const askNotify = (): void => {
    try {
      void Notification.requestPermission().then((p) => setPerm(p))
    } catch {
      setPerm('unsupported')
    }
  }

  const fmt = (iso: string): string => {
    const t = Date.parse(iso)
    return Number.isNaN(t) ? '' : new Date(t).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  }

  return (
    <div className="space-y-4">
      {consentFor ? (
        <KbPreConsentDialog
          key={consentFor.id}
          registrationId={consentFor.id}
          customerName={consentFor.customerName}
          onClose={(saved) => {
            setConsentFor(null)
            if (saved) void load()
          }}
        />
      ) : null}
      <Card
        title={
          canProcess
            ? `총무 상황판 · 대기 ${pending.length}건${unchecked.length ? ` (미확인 ${unchecked.length})` : ''}`
            : `내 고객등록 현황 · 총무 확인 ${pending.length - unchecked.length}건 · 확인 전 ${unchecked.length}건`
        }
        icon={<ClipboardCheck className="h-4 w-4 text-indigo-600" />}
        action={
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-950"
          >
            <RefreshCw className="h-3 w-3" /> 새로고침
          </button>
        }
      >
        <p className="text-[12px] text-slate-500">
          {canProcess ? (
            <>
              FC가 고객등록을 저장하면 여기에 카드가 올라옵니다. <b className="text-slate-300">완료</b>하면 고객 보험사에 반영되고,{' '}
              <b className="text-slate-300">메모</b>를 남기면(처리된 건 포함) 요청한 FC에게 알림이 가서 다시 연락을 받습니다.
            </>
          ) : (
            <>
              내가 등록한 고객의 진행 상황입니다. 총무가 남긴 <b className="text-slate-300">메모</b>는 여기서 확인하고, 필요한 연락은
              총무와 직접 나누세요.
            </>
          )}
        </p>

        {canProcess && perm !== 'granted' && perm !== 'unsupported' ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
            <BellRing className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">
              {perm === 'denied'
                ? 'PC 알림이 차단되어 있습니다. 브라우저 주소창 옆 설정에서 알림을 허용해 주세요.'
                : '이 PC에서 새 등록 요청 알림(OS 팝업)이 꺼져 있습니다.'}
            </span>
            {perm === 'default' ? (
              <button type="button" onClick={askNotify} className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-500">
                알림 켜기
              </button>
            ) : null}
          </div>
        ) : null}

        {pushState ? (
          <div
            className={[
              'mt-2 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-[12px]',
              pushState.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700'
            ].join(' ')}
          >
            <span className="min-w-0 flex-1">{pushState.text}</span>
            {!pushState.ok && webPushSupported() ? (
              <button
                type="button"
                onClick={() => void connectPush()}
                disabled={pushBusy}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-60"
              >
                {pushBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null} 다시 연결
              </button>
            ) : null}
          </div>
        ) : null}

        {canProcess && unchecked.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#bae6fd] bg-[#e0f2fe] px-3 py-2 text-[#075985]">
            <span className="text-[12px] font-semibold">확인 표시 안 한 요청 {unchecked.length}건 — 확인하면 팀장·FC 화면에 "총무 확인 · 처리중"으로 보입니다.</span>
            <button
              type="button"
              onClick={() => void markChecked(unchecked.map((u) => u.id))}
              disabled={busyId === 'all'}
              className="inline-flex items-center gap-1 rounded-lg bg-[#0369a1] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-60"
            >
              {busyId === 'all' ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} 모두 확인함
            </button>
          </div>
        ) : null}
        {!canProcess && pending.length > 0 ? (
          <p className="mt-2 rounded-xl border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2 text-[12px] text-[#334155]">
            <b className="text-[#075985]">✓ 총무 확인 · 처리중</b>이 뜨면 총무가 요청을 본 것입니다. 따로 연락해서 확인하지 않으셔도 됩니다.
          </p>
        ) : null}

        {error ? (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
          </div>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : pending.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-slate-700 py-8 text-center text-[12px] text-slate-500">
            {canProcess ? '대기 중인 고객등록이 없습니다. 👏' : '대기 중인 고객등록이 없습니다.'}
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            {pending.map((r) => {
              const editing = canProcess && memoId === r.id
              // 요청 후 FC가 고객정보를 고쳤는지 — 고객 최종수정시각 > 요청시각(2초 여유)
              const edited =
                !!r.customer?.updatedAt && Date.parse(r.customer.updatedAt) > Date.parse(r.requestedAt) + 2000
              return (
                <div key={r.id} className="rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {r.checkedAt ? (
                      <span title={`총무 확인 ${fmt(r.checkedAt)}`} className="rounded-full bg-[#e0f2fe] px-2 py-0.5 text-[10px] font-bold text-[#075985]">
                        ✓ 총무 확인 · 처리중
                      </span>
                    ) : (
                      <span className="rounded-full bg-[#fef3c7] px-2 py-0.5 text-[10px] font-bold text-[#92400e]">{canProcess ? '대기 · 미확인' : '총무 확인 전'}</span>
                    )}
                    <span className="text-sm font-bold text-slate-100">{r.customerName || '(고객)'}</span>
                    {edited ? (
                      <span
                        title={`요청 이후 고객정보가 수정됨 (${fmt(r.customer!.updatedAt!)})`}
                        className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-600"
                      >
                        ✎ 수정됨 · {fmt(r.customer!.updatedAt!)}
                      </span>
                    ) : null}
                    <span className="text-[12px] text-slate-500">
                      {canProcess ? `${r.staffName || '(FC)'} 등록` : '내가 등록'} · {fmt(r.requestedAt)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {r.insurers.map((ins) => (
                      <span key={ins} className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-600">
                        {ins}
                      </span>
                    ))}
                  </div>
                  {canProcess && isKbNonlifeRegistration(r.insurers) ? (
                    <KbRegistrationConsentPanel registrationId={r.id} customerId={r.customerId} customerName={r.customerName} />
                  ) : null}
                  {!canProcess && isKbPreConsentReady() && isKbNonlifeRegistration(r.insurers) ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
                      {signedAt === null ? (
                        <span className="font-semibold text-[#92400e]">고객 서명 여부를 불러오지 못했습니다. 새로고침해 주세요.</span>
                      ) : signedAt[r.id] ? (
                        <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 font-bold text-[#065f46]">✓ KB 고객 서명 받음 · {fmt(signedAt[r.id])}</span>
                      ) : (parseRrn(r.customer?.rrn)?.age ?? 19) < 19 ? (
                        <span className="font-semibold text-[#92400e]">미성년 고객은 본인 서명만으로 받을 수 없습니다. 총무에게 문의해 주세요.</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConsentFor(r)}
                          className="rounded-lg bg-[#1b64da] px-3 py-2 font-bold text-white hover:bg-[#1557c0]"
                        >
                          KB 고객 서명 받기
                        </button>
                      )}
                    </div>
                  ) : null}
                  {canProcess ? <CustomerInfoBox info={r.customer} /> : null}
                  {r.note && !editing ? (
                    <p className="mt-1.5 rounded-lg bg-white px-2.5 py-1.5 text-[12px] text-slate-300">📝 {canProcess ? '최근 메모' : '총무 메모'}: {r.note}</p>
                  ) : null}

                  {editing ? (
                    <div className="mt-2 space-y-1.5">
                      <textarea
                        value={memoText}
                        onChange={(e) => setMemoText(e.target.value)}
                        rows={2}
                        maxLength={300}
                        placeholder="예) 보험사 로그인 완료, 서류 1장 더 필요 — FC 연락 바람"
                        className="w-full rounded-lg border border-slate-700 bg-white px-2.5 py-2 text-[12px] text-slate-100 outline-none focus:border-indigo-400"
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setMemoId(null)
                            setMemoText('')
                          }}
                          className="rounded-lg border border-slate-800 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-400"
                        >
                          취소
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveMemo(r)}
                          disabled={busyId === r.id || !memoText.trim()}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-500 disabled:opacity-60"
                        >
                          {busyId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : null} 저장 · FC에게 알림
                        </button>
                      </div>
                    </div>
                  ) : canProcess ? (
                    <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                      {!r.checkedAt ? (
                        <button
                          type="button"
                          onClick={() => void markChecked([r.id])}
                          disabled={busyId === r.id}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#7dd3fc] bg-white px-3 py-1.5 text-[11px] font-bold text-[#075985] disabled:opacity-60"
                        >
                          <CheckCircle2 className="h-3 w-3" /> 확인함
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setMemoId(r.id)
                          setMemoText(r.note ?? '')
                        }}
                        disabled={busyId === r.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-[11px] font-medium text-indigo-600 transition hover:bg-indigo-50 disabled:opacity-60"
                      >
                        <MessageSquarePlus className="h-3 w-3" /> 메모
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(r, 'rejected')}
                        disabled={busyId === r.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-400 transition hover:text-rose-600 disabled:opacity-60"
                      >
                        <XCircle className="h-3 w-3" /> 반려
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(r, 'done')}
                        disabled={busyId === r.id}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white transition hover:bg-emerald-500 disabled:opacity-60"
                      >
                        {busyId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} 완료
                      </button>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </Card>

      <Card title={canProcess ? '처리 이력' : '처리된 요청'} icon={<ClipboardCheck className="h-4 w-4 text-emerald-600" />}>
        {processed.length === 0 ? (
          <p className="text-[12px] text-slate-500">아직 처리 이력이 없습니다.</p>
        ) : (
          <div className="space-y-1.5">
            {processed.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-white px-3 py-2 text-[12px]">
                <span
                  className={[
                    'rounded-full px-2 py-0.5 text-[10px] font-bold',
                    r.status === 'done' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                  ].join(' ')}
                >
                  {REGISTRATION_STATUS_LABEL[r.status]}
                </span>
                <span className="font-semibold text-slate-100">{r.customerName}</span>
                <span className="text-slate-500">{r.insurers.join(' · ')}</span>
                <span className="ml-auto text-[11px] text-slate-500">
                  {canProcess ? r.staffName : ''} {r.processedAt ? `· ${fmt(r.processedAt)}` : ''}
                </span>
                {r.note && memoId !== r.id ? <span className="basis-full text-[11px] text-slate-500">📝 {r.note}</span> : null}
                {canProcess && memoId === r.id ? (
                  <div className="basis-full space-y-1.5">
                    <textarea
                      value={memoText}
                      onChange={(e) => setMemoText(e.target.value)}
                      rows={2}
                      maxLength={300}
                      placeholder="예) 보험사 등록 완료됐어요, 고객에게 안내 부탁 — FC 연락 바람"
                      className="w-full rounded-lg border border-slate-700 bg-white px-2.5 py-2 text-[12px] text-slate-100 outline-none focus:border-indigo-400"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setMemoId(null)
                          setMemoText('')
                        }}
                        className="rounded-lg border border-slate-800 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-400"
                      >
                        취소
                      </button>
                      <button
                        type="button"
                        onClick={() => void saveMemo(r)}
                        disabled={busyId === r.id || !memoText.trim()}
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-500 disabled:opacity-60"
                      >
                        {busyId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : null} 저장 · FC에게 알림
                      </button>
                    </div>
                  </div>
                ) : canProcess ? (
                  <span className="ml-auto flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setInfoId((v) => (v === r.id ? null : r.id))}
                      aria-pressed={infoId === r.id}
                      className={[
                        'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition',
                        infoId === r.id ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-indigo-200 bg-white text-indigo-600 hover:bg-indigo-50'
                      ].join(' ')}
                    >
                      <Eye className="h-3 w-3" /> {infoId === r.id ? '고객정보 닫기' : '고객정보'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMemoId(r.id)
                        setMemoText(r.note ?? '')
                      }}
                      disabled={busyId === r.id}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-60"
                    >
                      <MessageSquarePlus className="h-3 w-3" /> 메모
                    </button>
                    <button
                      type="button"
                      onClick={() => void reopen(r)}
                      disabled={busyId === r.id}
                      className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-60"
                    >
                      대기로 되돌리기
                    </button>
                  </span>
                ) : null}
                {canProcess && infoId === r.id ? (
                  <div className="basis-full">
                    <CustomerInfoBox info={r.customer} />
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}

/** FC가 입력한 고객 정보 전부 — 보험사 전산 등록용. 값마다 [복사], 첨부는 바로 열기. */
function CustomerInfoBox({ info }: { info?: RegistrationCustomerInfo }): JSX.Element {
  const [copied, setCopied] = useState<string | null>(null)
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  const attachments = info?.attachments ?? []
  useEffect(() => {
    if (attachments.length === 0) return
    let active = true
    void signedUrlsFor(attachments).then((m) => {
      if (active) setUrls(m)
    })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachments.map((a) => a.path).join('|')])
  if (!info) {
    return <p className="mt-2 text-[12px] text-rose-600">고객 정보를 불러오지 못했습니다. 새로고침해 주세요.</p>
  }
  const body = [info.heightCm ? `${info.heightCm}cm` : '', info.weightKg ? `${info.weightKg}kg` : ''].filter(Boolean).join(' / ')
  const rows: { label: string; value?: string; copy?: boolean }[] = [
    { label: '주민번호', value: info.rrn, copy: true },
    { label: '생년월일', value: info.birthDate, copy: true },
    { label: '연락처', value: info.phone, copy: true },
    { label: '주소', value: info.address, copy: true },
    { label: '직업', value: info.job, copy: true },
    { label: '키/몸무게', value: body || undefined },
    { label: '관계', value: info.relation },
    { label: '유입경로', value: info.source },
    { label: '병력', value: info.medicalHistory, copy: true },
    { label: '메모', value: info.memo, copy: true }
  ]
  const copy = (label: string, value: string): void => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(label)
      window.setTimeout(() => setCopied((c) => (c === label ? null : c)), 1500)
    })
  }
  return (
    <div className="mt-2 grid gap-1 rounded-lg border border-amber-200 bg-white px-2.5 py-2 text-[12px]">
      {rows.map((r) => (
        <div key={r.label} className="flex items-start gap-2">
          <span className="w-16 shrink-0 font-semibold text-slate-500">{r.label}</span>
          {r.value ? (
            <>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-all font-medium text-[#0e1e3a]">{r.value}</span>
              {r.copy ? (
                <button
                  type="button"
                  onClick={() => copy(r.label, r.value as string)}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-[#cbd5e1] px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 hover:text-[#0e1e3a]"
                  aria-label={`${r.label} 복사`}
                >
                  {copied === r.label ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                  {copied === r.label ? '복사됨' : '복사'}
                </button>
              ) : null}
            </>
          ) : (
            <span className="text-slate-500">미입력</span>
          )}
        </div>
      ))}
      {attachments.length > 0 ? (
        <div className="flex items-start gap-2">
          <span className="w-16 shrink-0 font-semibold text-slate-500">첨부</span>
          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {attachments.map((a) => {
              const url = urls.get(a.path)
              return url ? (
                a.kind === 'image' ? (
                  <a key={a.path} href={url} target="_blank" rel="noopener noreferrer" title={a.name}>
                    <img src={url} alt={a.name} className="h-16 w-16 rounded-md border border-[#cbd5e1] object-cover" />
                  </a>
                ) : (
                  <a
                    key={a.path}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-md border border-[#cbd5e1] px-2 py-1 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50"
                  >
                    {a.kind === 'pdf' ? '📄' : '🎙'} {a.name}
                  </a>
                )
              ) : (
                <span key={a.path} className="rounded-md border border-dashed border-[#cbd5e1] px-2 py-1 text-[11px] text-slate-500">
                  {a.name}
                </span>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
