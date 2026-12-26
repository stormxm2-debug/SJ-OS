import { useEffect, useState } from 'react'
import { CalendarClock, Check, CloudCheck, CloudOff, Copy, Link2, Loader2, ShieldCheck, Trash2, UserRound } from 'lucide-react'
import { copyText } from '@renderer/services/share/clipboard'
import {
  HUB_ITEM_ORDER,
  HUB_OVERALL_LABEL,
  HUB_STATE_LABEL,
  addHubTrackerEntry,
  buildHubTrackerShareText,
  buildHubTrackerUrl,
  defaultHubAccountability,
  defaultHubDueDate,
  describeSubLink,
  evidenceProblem,
  hubAccountabilityBadge,
  hubDateKey,
  hubItemMeta,
  hubOverall,
  linkProblem,
  makeHubId,
  maskDisplayName,
  mergeServerHubs,
  readHubTracker,
  removeHubTrackerEntry,
  setHubTrackerServerLink,
  updateHubTrackerAccountability,
  updateHubTrackerItem,
  validateHubDraft,
  writeHubTracker,
  type HubAccountabilityTone,
  type HubItem,
  type HubItemKey,
  type HubItemState,
  type HubTrackerEntry
} from '@renderer/services/customer-hub/customerRequestHub'
import {
  fetchServerHubs,
  probeHubServer,
  revokeServerHub,
  syncEntryToServer,
  type HubServerState
} from '@renderer/services/customer-hub/customerRequestHubSync'

/**
 * FC 쪽 '내 요청 한 장 링크' 생성기 + 발송/접수/완료 기록.
 *
 * - 고객 이름은 링크에 **가운데를 가린 표시 이름**으로만 들어간다(김세종 → 김○종).
 * - 포함할 항목(1~3개)을 체크하고 기존 공개 링크를 붙여넣거나 [링크 만들기]로 자동으로 채운다.
 * - [한 장 링크 만들기]를 누르면 카톡용 3줄 문구 + 링크가 만들어지고, 아래 '보낸 요청'에 기록이 남는다.
 * - 서버 표(customer_request_hubs)가 있으면 무작위 토큰 링크(?hub=1&token=…)로 서버에 동기화하고,
 *   없으면(42P01/PGRST205/404) 조용히 이 기기 localStorage 에만 저장한다 — 배지: 서버 동기화됨 / 기기 저장(임시).
 * - 건별 책임성(담당자 · 처리기한 · 완료 증빙)과 지연/미처리 배지를 보여 주고 서버에 함께 저장한다.
 */

export interface HubLinkCreatorResult {
  ok: boolean
  url?: string
  error?: string
}

export interface CustomerRequestHubPanelProps {
  brandName?: string
  staffLabel?: string
  origin?: string
  /** 심평원 간편인증 링크 자동 발급 (기존 createHyphenHealthLink) */
  onCreateHiraAuth?: (customerName: string) => Promise<HubLinkCreatorResult>
  /** 0원 PDF 업로드 링크 자동 발급 (기존 createHiraUploadLink) */
  onCreateHiraPdf?: (customerName: string) => Promise<HubLinkCreatorResult>
  initialDraft?: {
    name?: string
    fcLabel?: string
    include?: Partial<Record<HubItemKey, boolean>>
    links?: Partial<Record<HubItemKey, string>>
    assigneeStaffId?: string
    assigneeName?: string
    dueAt?: string
  }
  initialTracker?: HubTrackerEntry[]
  /** 현재 로그인한 직원 — 새 요청의 기본 담당자 */
  currentStaff?: { id: string; name: string }
  /** 담당자 고르기 목록(재직 직원) */
  staffOptions?: { id: string; name: string }[]
  /** 테스트·캡처용 초기 동기화 상태(기본 local) */
  initialSyncMode?: HubServerState
  /** false 면 localStorage 를 읽고 쓰지 않는다(SSR 테스트·캡처 하네스) */
  persist?: boolean
}

const ITEM_HINT: Record<HubItemKey, string> = {
  hira: '고객이 누를 링크가 꼭 있어야 해요 — 하이픈 간편인증 링크 또는 0원 PDF 업로드 링크.',
  claim: '링크는 선택이에요. 없어도 고객 화면에 준비물 안내 카드가 보여요.',
  consent: '링크는 선택이에요. 없어도 고객 화면에 서명 방법 안내 카드가 보여요.'
}

const STATE_BADGE: Record<HubItemState, string> = {
  todo: 'bg-[#e0f2fe] text-[#075985]',
  received: 'bg-[#fef3c7] text-[#92400e]',
  done: 'bg-[#d1fae5] text-[#065f46]'
}

const OVERALL_BADGE: Record<ReturnType<typeof hubOverall>, string> = {
  sent: 'bg-[#e0f2fe] text-[#075985]',
  received: 'bg-[#fef3c7] text-[#92400e]',
  done: 'bg-[#d1fae5] text-[#065f46]'
}

const ACCOUNTABILITY_BADGE: Record<HubAccountabilityTone, string> = {
  danger: 'bg-[#fee2e2] text-[#b91c1c]',
  warn: 'bg-[#fef3c7] text-[#92400e]',
  info: 'bg-[#e0f2fe] text-[#075985]',
  good: 'bg-[#d1fae5] text-[#065f46]'
}

const inputClass =
  'mt-1 min-h-[44px] w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[14px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]'

const cardClass = 'rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] shadow-sm sm:p-5'

export default function CustomerRequestHubPanel({
  brandName = 'SJ INVEST',
  staffLabel = '담당 설계사',
  origin = '',
  onCreateHiraAuth,
  onCreateHiraPdf,
  initialDraft,
  initialTracker,
  currentStaff,
  staffOptions,
  initialSyncMode = 'local',
  persist = true
}: CustomerRequestHubPanelProps): JSX.Element {
  const [name, setName] = useState(initialDraft?.name ?? '')
  const [fcLabel, setFcLabel] = useState(initialDraft?.fcLabel ?? staffLabel)
  const [assigneeId, setAssigneeId] = useState(initialDraft?.assigneeStaffId ?? currentStaff?.id ?? '')
  const [assigneeNameInput, setAssigneeNameInput] = useState(initialDraft?.assigneeName ?? '')
  const [dueAt, setDueAt] = useState(initialDraft?.dueAt ?? defaultHubDueDate())
  const [syncMode, setSyncMode] = useState<HubServerState>(initialSyncMode)
  const [syncNote, setSyncNote] = useState<string | null>(null)
  const [evidenceDraft, setEvidenceDraft] = useState<Record<string, string>>({})
  const [include, setInclude] = useState<Record<HubItemKey, boolean>>({
    hira: initialDraft?.include?.hira ?? false,
    claim: initialDraft?.include?.claim ?? false,
    consent: initialDraft?.include?.consent ?? false
  })
  const [links, setLinks] = useState<Record<HubItemKey, string>>({
    hira: initialDraft?.links?.hira ?? '',
    claim: initialDraft?.links?.claim ?? '',
    consent: initialDraft?.links?.consent ?? ''
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'auth' | 'pdf' | null>(null)
  const [result, setResult] = useState<{ id: string; url: string; shareText: string } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [tracker, setTracker] = useState<HubTrackerEntry[]>(() =>
    initialTracker
      ? initialTracker.map((e) => ({ ...e, name: maskDisplayName(e.name) }))
      : persist
        ? readHubTracker()
        : []
  )

  const masked = maskDisplayName(name)
  const todayKey = hubDateKey()

  const updateTracker = (next: HubTrackerEntry[]): void => {
    setTracker(next)
    if (persist) writeHubTracker(next)
  }

  // 서버 표가 있으면 서버 동기화(내 허브 불러와 합치기), 없으면 기기 저장(임시) 그대로.
  useEffect(() => {
    if (!persist) return
    let cancelled = false
    void (async () => {
      const mode = await probeHubServer()
      if (cancelled) return
      setSyncMode(mode)
      if (mode !== 'server') return
      const res = await fetchServerHubs()
      if (cancelled) return
      if (!res.ok) {
        if (res.reason === 'local') setSyncMode('local')
        return
      }
      setTracker((prev) => {
        const merged = mergeServerHubs(prev, res.data)
        try {
          writeHubTracker(merged)
        } catch {
          /* ignore */
        }
        return merged
      })
    })()
    return () => {
      cancelled = true
    }
  }, [persist])

  /** 서버 동기화 한 건 밀어 넣기 — 표가 없으면 조용히 기기 저장(임시)으로 내린다(오류 배너 없음). */
  const pushEntry = async (entry: HubTrackerEntry): Promise<void> => {
    if (!persist || syncMode !== 'server') return
    const res = await syncEntryToServer(entry)
    if (res.ok) {
      setTracker((prev) => {
        const next = setHubTrackerServerLink(prev, entry.id, {
          serverId: res.data.serverId,
          serverToken: res.data.serverToken,
          updatedAt: new Date().toISOString()
        })
        if (persist) writeHubTracker(next)
        return next
      })
      if (res.data.serverToken) {
        const linked: HubTrackerEntry = {
          ...entry,
          serverId: res.data.serverId,
          serverToken: res.data.serverToken
        }
        setResult((prev) => {
          if (!prev || prev.id !== entry.id) return prev
          return { id: entry.id, url: buildHubTrackerUrl(origin, linked), shareText: buildHubTrackerShareText(linked, brandName, origin) }
        })
      }
      setSyncNote(null)
      return
    }
    if (res.reason === 'local') {
      setSyncMode('local')
      return
    }
    if (res.reason !== 'no-session' && res.reason !== 'not-configured') {
      setSyncNote(res.message ?? '서버 동기화에 실패해 이 기기에만 저장했어요.')
    }
  }

  const toggleInclude = (key: HubItemKey, on: boolean): void => {
    setInclude((prev) => ({ ...prev, [key]: on }))
    setResult(null)
  }

  const setLink = (key: HubItemKey, value: string): void => {
    setLinks((prev) => ({ ...prev, [key]: value }))
    setResult(null)
  }

  const createHiraLink = async (kind: 'auth' | 'pdf'): Promise<void> => {
    const creator = kind === 'auth' ? onCreateHiraAuth : onCreateHiraPdf
    if (!creator || busy) return
    const cname = name.trim()
    if (!masked || !cname) {
      setError('고객 이름을 먼저 넣어 주세요. 링크를 만들 때만 쓰고, 링크에는 가린 이름만 들어가요.')
      return
    }
    setBusy(kind)
    setError(null)
    try {
      const res = await creator(cname)
      if (!res.ok || !res.url) {
        setError(res.error ?? '링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.')
        return
      }
      setLinks((prev) => ({ ...prev, hira: res.url as string }))
      setInclude((prev) => ({ ...prev, hira: true }))
      setResult(null)
    } catch {
      setError('링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setBusy(null)
    }
  }

  const selectedStaff = staffOptions?.find((s) => s.id === assigneeId)
  const draftAssigneeName = assigneeId
    ? selectedStaff?.name ?? (currentStaff && currentStaff.id === assigneeId ? currentStaff.name : assigneeNameInput)
    : assigneeNameInput

  const generate = (): void => {
    const check = validateHubDraft({ name, include, links })
    if (!check.ok) {
      setError(check.error)
      setResult(null)
      return
    }
    const items: HubItem[] = HUB_ITEM_ORDER.filter((k) => include[k]).map((k) => {
      const url = links[k].trim()
      return { key: k, state: 'todo', ...(url ? { url } : {}) }
    })
    // 책임성 기본값 — 담당자 있으면 assigned, 없으면 pending_handoff(미처리), 처리기한 기본 3일 뒤.
    const acc = defaultHubAccountability({
      now: new Date(),
      assigneeStaffId: assigneeId || null,
      assigneeName: draftAssigneeName || null
    })
    const entry: HubTrackerEntry = {
      id: makeHubId(),
      name: masked,
      fc: (fcLabel.trim() || '담당 설계사').replace(/[0-9]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) || '담당 설계사',
      createdAt: hubDateKey(),
      sentAt: new Date().toISOString(),
      items,
      ...(acc.assigneeStaffId ? { assigneeStaffId: acc.assigneeStaffId } : {}),
      ...(acc.assigneeName ? { assigneeName: acc.assigneeName } : {}),
      dueAt: dueAt || acc.dueAt,
      handoffStatus: acc.assigneeStaffId || acc.assigneeName ? 'assigned' : 'pending_handoff',
      completedEvidence: ''
    }
    const url = buildHubTrackerUrl(origin, entry)
    const shareText = buildHubTrackerShareText(entry, brandName, origin)
    updateTracker(addHubTrackerEntry(tracker, entry))
    setResult({ id: entry.id, url, shareText })
    setError(null)
    setCopied(null)
    void pushEntry(entry)
  }

  const copy = async (text: string, okMessage: string): Promise<void> => {
    const ok = await copyText(text)
    setCopied(ok ? okMessage : '복사가 막혔어요. 칸을 길게 눌러 직접 복사해 주세요.')
  }

  /** 기록 한 건을 고친다 — push=true 면 서버 동기화까지(있을 때만). */
  const patchEntry = (id: string, patch: Parameters<typeof updateHubTrackerAccountability>[2], push = true): void => {
    const next = updateHubTrackerAccountability(tracker, id, patch, todayKey)
    updateTracker(next)
    if (push) {
      const changed = next.find((e) => e.id === id)
      if (changed) void pushEntry(changed)
    }
  }

  const cycleStatus = (id: string, key: HubItemKey): void => {
    const next = updateHubTrackerItem(tracker, id, key, undefined, todayKey)
    updateTracker(next)
    const changed = next.find((e) => e.id === id)
    if (changed) void pushEntry(changed)
  }

  const removeEntry = (id: string): void => {
    const target = tracker.find((e) => e.id === id)
    const synced = Boolean(target?.serverId) && syncMode === 'server'
    const question = synced
      ? '이 요청 기록을 지울까요? 고객 링크도 함께 폐기돼요.'
      : '이 요청 기록을 지울까요? 이미 보낸 링크는 그대로 열려요.'
    if (typeof window !== 'undefined' && !window.confirm(question)) return
    if (synced && target) void revokeServerHub(target)
    updateTracker(removeHubTrackerEntry(tracker, id))
  }

  return (
    <div className="space-y-4 text-[#0e1e3a]" data-testid="hub-admin">
      {/* 머리말 */}
      <section className={cardClass}>
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[#e8f3ff]">
            <Link2 className="h-5 w-5 text-[#2272eb]" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-[19px] font-extrabold leading-tight text-[#0e1e3a]">내 요청 한 장 링크</h1>
            <p className="mt-1 text-[13px] leading-relaxed text-[#475569]">
              심평원 진료내역 조회 · 보험금 청구 서류 확인 · 고객등록 동의서 서명을 고객에게 <b className="font-bold text-[#334155]">링크 한 장</b>으로
              묶어 보내세요. 고객은 로그인 없이 열고, 누르면 바로 진행돼요.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">로그인 없이 열림</span>
              <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">최대 3개</span>
              <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 text-[11.5px] font-bold text-[#065f46]">주민번호·전화번호 안 담김</span>
              <span
                data-testid="hub-sync-badge"
                data-sync-mode={syncMode}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-bold ${
                  syncMode === 'server' ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#f1f5f9] text-[#475569]'
                }`}
              >
                {syncMode === 'server' ? <CloudCheck className="h-3.5 w-3.5" /> : <CloudOff className="h-3.5 w-3.5" />}
                {syncMode === 'server' ? '서버 동기화됨' : '기기 저장(임시)'}
              </span>
            </div>
            {syncNote ? (
              <p role="status" data-testid="hub-sync-note" className="mt-1.5 text-[11.5px] font-semibold text-[#92400e]">
                {syncNote}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="space-y-4">
          {/* 1. 고객 */}
          <section className={cardClass}>
            <h2 className="text-[15px] font-extrabold text-[#0e1e3a]">1. 누구에게 보내나요?</h2>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="hub-customer-name" className="text-[12.5px] font-bold text-[#334155]">
                  고객 이름
                </label>
                <input
                  id="hub-customer-name"
                  data-testid="hub-customer-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value)
                    setResult(null)
                  }}
                  placeholder="예: 김세종"
                  autoComplete="off"
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="hub-fc-label" className="text-[12.5px] font-bold text-[#334155]">
                  담당 표시명 <span className="font-normal text-[#64748b]">(고객 화면 문의 안내)</span>
                </label>
                <input
                  id="hub-fc-label"
                  data-testid="hub-fc-label"
                  value={fcLabel}
                  onChange={(e) => setFcLabel(e.target.value)}
                  placeholder="담당 설계사"
                  autoComplete="off"
                  className={inputClass}
                />
              </div>
            </div>
            <p data-testid="hub-name-preview" className="mt-2 rounded-xl bg-[#f8fbff] px-3 py-2 text-[12.5px] text-[#475569]">
              링크에 들어가는 이름: <b className="font-extrabold text-[#1b64da]">{masked || '—'}</b>{' '}
              <span className="text-[#64748b]">— 가운데를 가려서 담아요. 실제 이름·전화번호·주민번호는 링크에 넣지 않아요.</span>
            </p>
            {/* 책임성: 담당자 · 처리기한 */}
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="hub-draft-accountability">
              <div>
                <label htmlFor="hub-assignee" className="flex items-center gap-1 text-[12.5px] font-bold text-[#334155]">
                  <UserRound className="h-3.5 w-3.5" /> 담당자
                </label>
                {staffOptions && staffOptions.length > 0 ? (
                  <select
                    id="hub-assignee"
                    data-testid="hub-assignee"
                    value={assigneeId}
                    onChange={(e) => setAssigneeId(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">미지정 (인계 대기)</option>
                    {staffOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="hub-assignee"
                    data-testid="hub-assignee-name"
                    value={assigneeNameInput}
                    onChange={(e) => setAssigneeNameInput(e.target.value)}
                    placeholder="담당 설계사 이름 (비우면 미지정)"
                    autoComplete="off"
                    className={inputClass}
                  />
                )}
              </div>
              <div>
                <label htmlFor="hub-due-date" className="flex items-center gap-1 text-[12.5px] font-bold text-[#334155]">
                  <CalendarClock className="h-3.5 w-3.5" /> 처리기한
                </label>
                <input
                  id="hub-due-date"
                  data-testid="hub-due-date"
                  type="date"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                  className={inputClass}
                />
                <p className="mt-1 text-[11.5px] leading-snug text-[#64748b]">기한이 지나도록 미완료면 [지연] 배지가 떠요. 기본 3일 뒤.</p>
              </div>
            </div>
          </section>

          {/* 2. 항목 */}
          <section className={cardClass}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-extrabold text-[#0e1e3a]">2. 무엇을 요청할까요?</h2>
              <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">1~3개 고르기</span>
            </div>
            <ul className="mt-3 space-y-2.5">
              {HUB_ITEM_ORDER.map((key) => {
                const meta = hubItemMeta(key)
                const on = include[key]
                const url = links[key]
                const problem = linkProblem(url)
                return (
                  <li
                    key={key}
                    data-testid={`hub-item-row-${key}`}
                    className={`rounded-xl border p-3 ${on ? 'border-[#93c5fd] bg-[#f8fbff]' : 'border-[#e2e8f0] bg-white'}`}
                  >
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        data-testid={`hub-include-${key}`}
                        checked={on}
                        onChange={(e) => toggleInclude(key, e.target.checked)}
                        className="mt-0.5 h-5 w-5 shrink-0 accent-[#2272eb]"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14.5px] font-extrabold leading-snug text-[#0e1e3a]">{meta.label}</span>
                        <span className="mt-0.5 block text-[12px] leading-snug text-[#475569]">{ITEM_HINT[key]}</span>
                      </span>
                    </label>

                    {on ? (
                      <div className="mt-2.5 space-y-2 pl-7">
                        <div>
                          <label htmlFor={`hub-link-${key}`} className="text-[12px] font-bold text-[#334155]">
                            고객이 누를 링크 <span className="font-normal text-[#64748b]">{key === 'hira' ? '(필수)' : '(선택)'}</span>
                          </label>
                          <input
                            id={`hub-link-${key}`}
                            data-testid={`hub-link-${key}`}
                            value={url}
                            onChange={(e) => setLink(key, e.target.value)}
                            placeholder={
                              key === 'hira'
                                ? 'https://.../?hira-auth=1&r=…&t=… 또는 ?hira-upload=1&r=…&t=…'
                                : 'https://... (안내·서류 링크가 있으면 붙여넣기)'
                            }
                            autoComplete="off"
                            className={inputClass}
                          />
                          <p data-testid={`hub-link-kind-${key}`} className="mt-1 text-[11.5px] text-[#64748b]">
                            {describeSubLink(url)}
                            {url && !problem ? ' · 개인정보 없음 확인됨' : ''}
                          </p>
                          {problem ? (
                            <p role="alert" className="mt-1 text-[11.5px] font-semibold text-[#be123c]">
                              {problem}
                            </p>
                          ) : null}
                        </div>

                        {key === 'hira' && (onCreateHiraAuth || onCreateHiraPdf) ? (
                          <div className="flex flex-wrap gap-2">
                            {onCreateHiraAuth ? (
                              <button
                                type="button"
                                data-testid="hub-create-auth"
                                onClick={() => void createHiraLink('auth')}
                                disabled={busy !== null}
                                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[#b3d4ff] bg-white px-3 text-[12.5px] font-bold text-[#1b64da] hover:bg-[#e8f3ff] disabled:opacity-60"
                              >
                                {busy === 'auth' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                                {busy === 'auth' ? '만드는 중…' : '간편인증 링크 만들기'}
                              </button>
                            ) : null}
                            {onCreateHiraPdf ? (
                              <button
                                type="button"
                                data-testid="hub-create-pdf"
                                onClick={() => void createHiraLink('pdf')}
                                disabled={busy !== null}
                                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[#b3d4ff] bg-white px-3 text-[12.5px] font-bold text-[#1b64da] hover:bg-[#e8f3ff] disabled:opacity-60"
                              >
                                {busy === 'pdf' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                                {busy === 'pdf' ? '만드는 중…' : '0원 PDF 업로드 링크 만들기'}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </section>

          {/* 3. 만들기 */}
          <section className={cardClass}>
            <h2 className="text-[15px] font-extrabold text-[#0e1e3a]">3. 한 장 링크 만들기</h2>
            <button
              type="button"
              data-testid="hub-generate"
              onClick={generate}
              className="mt-3 inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-4 py-3 text-[16px] font-black text-white transition hover:bg-[#1b64da]"
            >
              <Link2 className="h-5 w-5" />
              한 장 링크 만들기
            </button>
            {error ? (
              <p role="alert" data-testid="hub-form-error" className="mt-2 rounded-xl border border-[#fecdd3] bg-[#fff1f2] px-3 py-2.5 text-[12.5px] font-semibold leading-relaxed text-[#be123c]">
                {error}
              </p>
            ) : null}

            {result ? (
              <div data-testid="hub-result" className="mt-3 rounded-xl border border-[#a7f3d0] bg-[#ecfdf5] p-3">
                <p className="flex items-center gap-1.5 text-[13px] font-extrabold text-[#065f46]">
                  <ShieldCheck className="h-4 w-4" />
                  한 장 링크가 만들어졌어요 — 카톡에 붙여넣어 보내세요.
                </p>
                <textarea
                  data-testid="hub-share-text"
                  readOnly
                  value={result.shareText}
                  rows={6}
                  aria-label="카톡에 붙여넣을 3줄 안내 문구와 링크"
                  className="mt-2 w-full resize-none rounded-lg border border-[#cbd5e1] bg-white p-2 text-[12px] leading-relaxed text-[#0e1e3a]"
                />
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="hub-copy-share"
                    onClick={() => void copy(result.shareText, '3줄 문구와 링크를 복사했어요 — 카톡에 붙여넣으세요.')}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0e1e3a] px-3.5 text-[13px] font-bold text-white hover:opacity-90"
                  >
                    <Copy className="h-4 w-4" />
                    3줄 문구 + 링크 복사
                  </button>
                  <button
                    type="button"
                    data-testid="hub-copy-url"
                    onClick={() => void copy(result.url, '링크를 복사했어요.')}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-3.5 text-[13px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
                  >
                    링크만 복사
                  </button>
                </div>
                {copied ? (
                  <p role="status" data-testid="hub-copy-status" className="mt-1.5 flex items-center gap-1 text-[12px] font-semibold text-[#065f46]">
                    <Check className="h-3.5 w-3.5" />
                    {copied}
                  </p>
                ) : null}
                <p className="mt-1.5 text-[11px] leading-relaxed text-[#475569]">
                  3줄 = 인사 → 링크 안내 → 링크. 링크에는 가린 이름({masked || '—'})과 기존 공개 링크(불투명 토큰)만 들어가요.
                </p>
              </div>
            ) : null}
          </section>
        </div>

        {/* 보낸 요청 기록 */}
        <aside className="space-y-3">
          <section className={cardClass} data-testid="hub-tracker">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-extrabold text-[#0e1e3a]">보낸 요청</h2>
              <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[11.5px] font-bold text-[#475569]">{tracker.length}건</span>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[#64748b]">
              상태 칸을 누르면 할 일 → 접수됨 → 완료 로 바뀌어요.
            </p>
            {tracker.length === 0 ? (
              <p data-testid="hub-tracker-empty" className="mt-3 rounded-xl bg-[#f8fafc] px-3 py-4 text-center text-[12.5px] text-[#64748b]">
                아직 보낸 요청이 없어요. 왼쪽에서 첫 링크를 만들어 보세요.
              </p>
            ) : (
              <ul className="mt-3 space-y-2.5">
                {tracker.map((e) => {
                  const overall = hubOverall(e.items)
                  const accBadge = hubAccountabilityBadge(e, todayKey)
                  const draftEvidence = evidenceDraft[e.id]
                  const evidenceErr = draftEvidence !== undefined ? evidenceProblem(draftEvidence) : null
                  const evidenceValue = draftEvidence !== undefined ? draftEvidence : e.completedEvidence ?? ''
                  const selectableStaff =
                    staffOptions && staffOptions.length > 0
                      ? staffOptions
                      : e.assigneeStaffId && e.assigneeName
                        ? [{ id: e.assigneeStaffId, name: e.assigneeName }]
                        : []
                  return (
                    <li
                      key={e.id}
                      data-testid={`hub-tracker-entry-${e.id}`}
                      className={`rounded-xl border bg-white p-3 ${
                        accBadge.tone === 'danger' ? 'border-[#fca5a5]' : 'border-[#e2e8f0]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-[14px] font-extrabold text-[#0e1e3a]">{e.name || '이름 없음'}님</p>
                          <p className="mt-0.5 text-[11.5px] text-[#64748b]">
                            {e.createdAt || '—'} · {e.fc}
                          </p>
                        </div>
                        <span
                          data-testid={`hub-overall-${e.id}`}
                          className={`shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-black ${OVERALL_BADGE[overall]}`}
                        >
                          {HUB_OVERALL_LABEL[overall]}
                        </span>
                      </div>
                      {/* 책임성 배지 — 지연 · 미처리(담당자 없음) 강조 + 동기화 상태 */}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span
                          data-testid={`hub-handoff-${e.id}`}
                          data-handoff={accBadge.kind}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-black ${ACCOUNTABILITY_BADGE[accBadge.tone]}`}
                        >
                          {accBadge.label}
                        </span>
                        <span
                          data-testid={`hub-entry-sync-${e.id}`}
                          className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                            e.serverId && syncMode === 'server' ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#f1f5f9] text-[#475569]'
                          }`}
                        >
                          {e.serverId && syncMode === 'server' ? '서버 동기화됨' : '기기 저장(임시)'}
                        </span>
                        {e.revokedAt ? (
                          <span data-testid={`hub-revoked-${e.id}`} className="rounded-full bg-[#fee2e2] px-2 py-0.5 text-[10.5px] font-bold text-[#b91c1c]">
                            링크 폐기됨
                          </span>
                        ) : null}
                      </div>
                      <ul className="mt-2 space-y-1.5">
                        {e.items.map((it) => (
                          <li key={it.key} className="flex items-center justify-between gap-2">
                            <span className="text-[12.5px] font-semibold text-[#334155]">{hubItemMeta(it.key).short}</span>
                            <button
                              type="button"
                              data-testid={`hub-status-${e.id}-${it.key}`}
                              onClick={() => cycleStatus(e.id, it.key)}
                              title="눌러서 상태 바꾸기 (할 일 → 접수됨 → 완료)"
                              className={`min-h-[32px] rounded-full px-3 text-[11.5px] font-black ${STATE_BADGE[it.state]}`}
                            >
                              {HUB_STATE_LABEL[it.state]}
                            </button>
                          </li>
                        ))}
                      </ul>
                      {/* 담당자 · 처리기한 · 완료 증빙 */}
                      <div className="mt-2 space-y-2 rounded-xl bg-[#f8fbff] p-2.5 text-[12px]" data-testid={`hub-accountability-${e.id}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <label htmlFor={`hub-entry-assignee-${e.id}`} className="font-bold text-[#334155]">
                            담당자
                          </label>
                          {selectableStaff.length > 0 ? (
                            <select
                              id={`hub-entry-assignee-${e.id}`}
                              data-testid={`hub-entry-assignee-${e.id}`}
                              value={e.assigneeStaffId ?? ''}
                              onChange={(ev) => {
                                const picked = selectableStaff.find((s) => s.id === ev.target.value)
                                patchEntry(e.id, {
                                  assigneeStaffId: ev.target.value || null,
                                  assigneeName: picked?.name ?? null
                                })
                              }}
                              className="min-h-[32px] rounded-lg border border-[#cbd5e1] bg-white px-2 text-[12px] text-[#0e1e3a]"
                            >
                              <option value="">미지정(인계 대기)</option>
                              {selectableStaff.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span data-testid={`hub-entry-assignee-${e.id}`} className="font-semibold text-[#0e1e3a]">
                              {e.assigneeName || (e.assigneeStaffId ? '담당자 지정됨' : '미지정 (인계 대기)')}
                            </span>
                          )}
                          <label htmlFor={`hub-entry-due-${e.id}`} className="ml-1 font-bold text-[#334155]">
                            처리기한
                          </label>
                          <input
                            id={`hub-entry-due-${e.id}`}
                            data-testid={`hub-entry-due-${e.id}`}
                            type="date"
                            value={e.dueAt ?? ''}
                            onChange={(ev) => patchEntry(e.id, { dueAt: ev.target.value || null }, false)}
                            onBlur={() => {
                              const cur = tracker.find((x) => x.id === e.id)
                              if (cur) void pushEntry(cur)
                            }}
                            className="min-h-[32px] rounded-lg border border-[#cbd5e1] bg-white px-2 text-[12px] text-[#0e1e3a]"
                          />
                        </div>
                        <div>
                          <label htmlFor={`hub-entry-evidence-${e.id}`} className="block font-bold text-[#334155]">
                            완료 증빙 <span className="font-normal text-[#64748b]">(메모 또는 링크 · 완료 시 남겨 주세요)</span>
                          </label>
                          <input
                            id={`hub-entry-evidence-${e.id}`}
                            data-testid={`hub-entry-evidence-${e.id}`}
                            value={evidenceValue}
                            onChange={(ev) => {
                              const v = ev.target.value
                              setEvidenceDraft((prev) => ({ ...prev, [e.id]: v }))
                              if (!evidenceProblem(v)) patchEntry(e.id, { completedEvidence: v }, false)
                            }}
                            onBlur={() => {
                              setEvidenceDraft((prev) => {
                                const next = { ...prev }
                                delete next[e.id]
                                return next
                              })
                              const cur = tracker.find((x) => x.id === e.id)
                              if (cur) void pushEntry(cur)
                            }}
                            placeholder="예: 심평원 진료내역 수신 확인 · 접수 메모"
                            autoComplete="off"
                            className="mt-1 min-h-[34px] w-full rounded-lg border border-[#cbd5e1] bg-white px-2 text-[12px] text-[#0e1e3a] placeholder:text-[#94a3b8]"
                          />
                          {evidenceErr ? (
                            <p role="alert" data-testid={`hub-evidence-error-${e.id}`} className="mt-1 text-[11px] font-semibold text-[#be123c]">
                              {evidenceErr}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          data-testid={`hub-entry-copy-link-${e.id}`}
                          onClick={() => void copy(buildHubTrackerUrl(origin, e), '링크를 복사했어요.')}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#cfe3ff] bg-white px-2.5 text-[12px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          링크 복사
                        </button>
                        <button
                          type="button"
                          data-testid={`hub-entry-copy-share-${e.id}`}
                          onClick={() =>
                            void copy(buildHubTrackerShareText(e, brandName, origin), '3줄 문구와 링크를 복사했어요 — 카톡에 붙여넣으세요.')
                          }
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#cfe3ff] bg-white px-2.5 text-[12px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
                        >
                          문구 복사
                        </button>
                        <button
                          type="button"
                          data-testid={`hub-entry-remove-${e.id}`}
                          onClick={() => removeEntry(e.id)}
                          aria-label={`${e.name}님 요청 기록 지우기`}
                          className="ml-auto inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 text-[12px] font-semibold text-[#64748b] hover:text-[#be123c]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          지우기
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[11.5px] leading-relaxed text-[#64748b]">
            <p>· 상태를 바꾸면 [링크 복사]로 다시 복사하는 링크에 담겨요. 이미 보낸 링크는 그대로 열려요.</p>
            <p>· 서버 표(customer_request_hubs)가 있으면 무작위 토큰 링크로 서버에 동기화되고, 없으면 이 기기에만 저장돼요 — 위 배지로 구분해요.</p>
            <p>· 담당자·처리기한·완료 증빙은 건별 책임자 기록이에요. 기한이 지나도록 미완료면 [지연], 담당자가 없으면 [미처리] 배지가 떠요.</p>
            <p>· 심평원 링크는 24시간 1회용이에요. 지나면 새로 만들어 다시 보내 주세요.</p>
            <p>· 링크·증빙에는 주민등록번호·휴대폰 번호·질병명·약 이름·비밀번호를 담지 않아요.</p>
          </section>
        </aside>
      </div>
    </div>
  )
}
