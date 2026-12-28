import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight, Navigation } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import type { View } from '@renderer/navigation/types'
import { listScheduleEvents } from '@renderer/services/commercial/scheduleService'
import type { ScheduleWithCustomer } from '@renderer/services/commercial/supabaseScheduleAdapter'
import { SCHEDULE_TYPE_LABEL } from '@renderer/services/commercial/scheduleValidation'
import { listMyLeads } from '@renderer/services/commercial/leadService'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { listExemptions, exemptionStatus } from '@renderer/services/commercial/exemptionService'
import { toBirthdays, upcomingBirthdays } from '@renderer/services/commercial/birthdayService'
import { listEntriesMonth, listExcelMonth, buildEffectiveMonthly, weightedTotal, currentMonth } from '@renderer/services/commercial/performanceRecordsService'
import { unrecorded } from '@renderer/services/meeting/meetingRecord'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { isBackOffice } from '@renderer/navigation/roleAccess'
import { listOpportunities } from '@renderer/services/commercial/policyReferralService'
import { headline, nextEvent, todayProgress, untilLabel } from '@renderer/services/home/todayFocus'

/**
 * 홈 맨 위 '오늘 한눈에' (2026-12-18 UI 개편 D안).
 * 한 줄로 내려 읽는 구성: ① 오늘 일정 문장 ② 다음 일정 카드(파란색) ③ 오늘 할 일 ④ 이번 달.
 * 전부 "내 것"만 센다. 숫자가 0인 할 일은 줄을 숨기고, 다 0이면 "밀린 일이 없어요"를 보여 준다.
 * 색은 고정 hex (밝은 테마 대비 규칙).
 */

const RT_TABLES = ['schedule_events', 'leads', 'performance_entries', 'performance_records']

const won = (n: number): string => Math.round(n).toLocaleString('ko-KR')

interface Todo {
  key: string
  label: string
  hint?: string
  count: number
  unit: string
  view: View
}

function hhmm(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** afterHeadline: 인사 문장 바로 아래에 넣을 것 (PC 홈은 AI 비서 칸) */
export default function TodayFocus({ showMonth = true, afterHeadline }: { showMonth?: boolean; afterHeadline?: ReactNode }): JSX.Element {
  const { session } = useSession()
  const { navigate } = useNavigation()
  const [events, setEvents] = useState<ScheduleWithCustomer[] | null>(null)
  const [counts, setCounts] = useState<{ leads: number; exemptions: number; birthdays: number } | null>(null)
  // 소개 받을 타이밍(7일 안) — 예전엔 홈에 따로 있던 카드를 '오늘 할 일' 한 줄로 합쳤다
  const [referrals, setReferrals] = useState(0)
  const [month, setMonth] = useState<{ total: number; life: number; nonLife: number; shortTerm: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const backOffice = isBackOffice(session.role)

  const load = async (): Promise<void> => {
    // 일정을 먼저 보여 주고, 나머지 숫자는 뒤따라 채운다(하나가 느려도 화면이 멈추지 않게).
    void listScheduleEvents().then((sch) => setEvents(sch.ok ? sch.events.filter((e) => e.staffId === session.id) : []))
    void Promise.all([listMyLeads(), listExemptions(), listCustomers({ mineOnly: true })]).then(([leads, ex, cust]) => {
      setCounts({
        leads: leads.ok ? leads.leads.filter((l) => l.status === 'new' && !l.firstCallAt).length : 0,
        exemptions: ex.items.filter((i) => exemptionStatus(i.waitingEnd).key === 'soon').length,
        birthdays: cust.ok ? upcomingBirthdays(toBirthdays(cust.customers), 7).length : 0
      })
    })
    void listOpportunities()
      .then((ops) => setReferrals(ops.filter((o) => o.status === 'pending' && o.dday <= 7).length))
      .catch(() => setReferrals(0))
    if (showMonth) {
      const ym = currentMonth()
      void Promise.all([listEntriesMonth(ym), listExcelMonth(ym)]).then(([en, ex]) => {
        const eff = buildEffectiveMonthly(ex.ok ? ex.data : [], en.ok ? en.data : [])
        // 총무는 본인 실적이 없어 회사 전체 매출을 본다(예전 '내 하루' 카드와 같은 기준)
        const rows = backOffice ? eff : eff.filter((e) => e.staffId === session.id)
        const sum = rows.reduce((a, e) => ({ life: a.life + e.life, nonLife: a.nonLife + e.nonLife, shortTerm: a.shortTerm + e.shortTerm }), { life: 0, nonLife: 0, shortTerm: 0 })
        setMonth({ ...sum, total: weightedTotal(sum) })
      })
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id])
  useRealtimeSync(RT_TABLES, () => void load())
  // "1시간 20분 뒤"가 저절로 줄어들게 1분마다 시각만 갱신
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(t)
  }, [])

  const mine = events ?? []
  const progress = useMemo(() => todayProgress(mine, now), [mine, now])
  const next = useMemo(() => nextEvent(mine, now), [mine, now])
  // 다음 일정 뒤로 이어지는 일정 2건 — 예전 '다가오는 일정' 칸을 파란 카드 아래로 합쳤다
  const after = useMemo(() => {
    if (!next) return []
    const t0 = Date.parse(next.startsAt)
    return mine
      .filter((e) => e.id !== next.id && e.status !== 'cancelled' && e.status !== 'done' && Date.parse(e.startsAt) >= t0)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      .slice(0, 2)
  }, [mine, next])
  const noRecord = useMemo(() => unrecorded(mine, now).length, [mine, now])
  // 총무는 일정 화면이 없어 일정 문장·다음 일정 대신 인사만 (예전 '내 하루'와 같은 기준)
  const parts = backOffice ? [{ text: `${session.name ?? ''}님, 오늘 할 일을 확인하세요` }] : headline(session.name ?? '', progress)

  const allTodos: Todo[] = [
    { key: 'leads', label: '미통화 신규 DB', hint: '아직 첫 통화 전', count: counts?.leads ?? 0, unit: '건', view: { name: 'leads' } },
    { key: 'record', label: '아직 안 쓴 만남 기록', count: noRecord, unit: '건', view: { name: 'schedule' } },
    { key: 'exempt', label: '면책 종료 임박 고객', hint: '7일 이내', count: counts?.exemptions ?? 0, unit: '건', view: { name: 'exemptions' } },
    { key: 'birth', label: '이번 주 생일 고객', count: counts?.birthdays ?? 0, unit: '명', view: { name: 'birthdays' } },
    { key: 'referral', label: '소개 받을 타이밍', hint: '7일 이내', count: referrals, unit: '건', view: { name: 'referral-board' } }
  ]
  const todos = allTodos.filter((t) => t.count > 0)
  const loadingTodos = events === null || counts === null

  // 한 줄에 놓을 칸 수 — 다음 일정(사무직 제외) · 오늘 할 일 · 이번 달
  const cols = (backOffice ? 0 : 1) + 1 + (showMonth ? 1 : 0)
  const nextName = next ? next.customerName || next.manualCustomerName || next.title || '일정' : ''
  const nextType = next ? (SCHEDULE_TYPE_LABEL[next.type] ?? '') : ''

  return (
    <div className="space-y-3 text-[#0e1e3a]">
        {/* ① 오늘 일정 문장 */}
        <h2 className="px-1 text-[22px] font-extrabold leading-snug text-[#0e1e3a] sm:text-[26px]">
          {events === null ? (
            <span className="text-[#64748b]">오늘 일정을 확인하고 있어요…</span>
          ) : (
            parts.map((p, i) => (
              <span key={i} className={p.strong ? 'text-[#2272eb]' : undefined}>
                {p.text}
              </span>
            ))
          )}
        </h2>

        {afterHeadline}

        {/* 넓은 화면: 다음 일정 · 오늘 할 일 · 이번 달을 한 줄에 같은 높이로 (오와 열 맞춤) */}
        <div className={`grid grid-cols-1 gap-3 lg:gap-4 ${cols === 3 ? 'lg:grid-cols-3' : cols === 2 ? 'lg:grid-cols-2' : ''}`}>
        {/* ② 다음 일정 (+ 그다음 일정 두 줄) */}
        {backOffice ? null : next ? (
          <div className="flex h-full flex-col rounded-[22px] bg-[#2272eb] p-5 text-white">
            <div className="text-[13px] font-semibold text-white">다음 일정 · {untilLabel(next.startsAt, now)}</div>
            <button type="button" onClick={() => navigate({ name: 'schedule' })} className="mt-1 block w-full text-left">
              <div className="break-words text-[20px] font-extrabold leading-snug text-white sm:text-[22px]">
                {hhmm(next.startsAt)} {nextName}
                {nextType ? <span className="ml-1.5 text-[15px] font-bold text-white">{nextType}</span> : null}
              </div>
              <div className="mt-0.5 break-words text-[13px] text-white">{next.location || '위치 미정'}</div>
            </button>
            <div className="mt-3 flex flex-wrap gap-2">
              {next.location ? (
                <a
                  href={`https://map.kakao.com/link/search/${encodeURIComponent(next.location)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl bg-white px-3.5 py-2 text-[13px] font-extrabold text-[#1b64da]"
                >
                  <Navigation className="h-3.5 w-3.5" /> 길찾기
                </a>
              ) : null}
              <button type="button" onClick={() => navigate({ name: 'schedule' })} className="rounded-xl border border-white/60 px-3.5 py-2 text-[13px] font-extrabold text-white">
                일정 보기
              </button>
            </div>
            {after.length > 0 ? (
              <div className="mt-4 space-y-1 border-t border-white/25 pt-3">
                <div className="text-[13px] font-semibold text-white">그다음 일정</div>
                {after.map((e) => (
                  <button key={e.id} type="button" onClick={() => navigate({ name: 'schedule' })} className="flex w-full items-center gap-3 py-1.5 text-left">
                    <span className="shrink-0 text-[15px] font-extrabold tabular-nums text-white">
                      {new Date(e.startsAt).toDateString() !== new Date(now).toDateString() ? (
                        <span className="mr-1 text-[13px] font-bold text-white">{untilLabel(e.startsAt, now)}</span>
                      ) : null}
                      {hhmm(e.startsAt)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[15px] font-bold text-white sm:max-w-[65%] sm:flex-none">
                      {e.customerName || e.manualCustomerName || e.title || '일정'}
                      <span className="ml-1.5 text-[13px] font-semibold text-white">{SCHEDULE_TYPE_LABEL[e.type] ?? ''}</span>
                    </span>
                    <span className="hidden min-w-0 flex-1 truncate text-right text-[13px] text-white sm:inline">{e.location || ''}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : events !== null && !backOffice ? (
          <button type="button" onClick={() => navigate({ name: 'schedule' })} className="flex h-full w-full items-center rounded-[22px] bg-[#e8f3ff] p-5 text-left text-[#1b64da]">
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-semibold">다음 일정</span>
              <span className="mt-0.5 block text-[18px] font-extrabold">잡힌 일정이 없어요. 일정을 등록해 보세요</span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0" />
          </button>
        ) : null}
        {/* ③ 오늘 할 일 */}
        <div className="h-full rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
          <div className="mb-1 text-[13px] font-bold text-[#475569]">오늘 할 일</div>
          {loadingTodos ? (
            <div className="py-3 text-[15px] font-medium text-[#64748b]">확인하는 중…</div>
          ) : todos.length === 0 ? (
            <div className="py-3 text-[15px] font-bold text-[#065f46]">밀린 일이 없어요 👍</div>
          ) : (
            todos.map((t) => (
              <button key={t.key} type="button" onClick={() => navigate(t.view)} className="flex w-full items-center gap-2 py-2.5 text-left">
                <span className="min-w-0 flex-1 text-[16px] font-bold text-[#0e1e3a]">
                  {t.label}
                  {t.hint ? <span className="ml-2 text-[13px] font-medium text-[#475569]">{t.hint}</span> : null}
                </span>
                <span className="inline-flex shrink-0 items-center text-[15px] font-extrabold text-[#1b64da]">
                  {t.count}
                  {t.unit} <ChevronRight className="h-4 w-4" />
                </span>
              </button>
            ))
          )}
        </div>

        {/* ④ 이번 달 — 다른 칸과 같은 모양(제목 → 큰 숫자 → 설명) */}
        {showMonth ? (
          <button type="button" onClick={() => navigate({ name: 'performance' })} className="flex h-full w-full flex-col rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-left text-[#0e1e3a]">
            <span className="text-[13px] font-bold text-[#475569]">이번 달 {backOffice ? '회사 매출' : '내 매출'}</span>
            <span className="mt-1.5 text-[28px] font-extrabold leading-tight tabular-nums text-[#2272eb]">{month === null ? '…' : `${won(month.total)}원`}</span>
            {month ? (
              <span className="mt-1 text-[13px] font-semibold text-[#475569]">
                생보 {won(month.life)} · 손보 {won(month.nonLife)} · 단기납 {won(month.shortTerm)}
              </span>
            ) : null}
            <span className="mt-auto inline-flex items-center pt-3 text-[13px] font-bold text-[#1b64da]">
              매출 자세히 <ChevronRight className="h-4 w-4" />
            </span>
          </button>
        ) : null}
      </div>
    </div>
  )
}
