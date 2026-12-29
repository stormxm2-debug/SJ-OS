import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Megaphone } from 'lucide-react'
import { monthMatrix, groupByDay, kstHm, kstTodayKey, kstYmd, shiftMonth, type MonthCell } from '@renderer/services/schedule/calendarMonth'
import { noticesByDayKey, truncateTitle, type CalendarNotice } from '@renderer/services/schedule/calendarNotices'
import { typeStyle } from '@renderer/services/schedule/typeColors'

/**
 * 월간 캘린더 (일요일→토요일 7열, 큰 칸, 일정 블록 + 공지 상단).
 *
 * 디자인: 화이트 배경 · 네이비 중심 · 미니멀(그림자/그라데이션 없음). 날짜·그룹핑은
 * 전부 Asia/Seoul 고정(calendarMonth) — 기기 타임존과 무관하게 같은 날짜 칸에 놓인다.
 * 표시 전용(데이터 변경 없음). 날짜 칸을 누르면 onSelectDay 로 그 날 상세로 이동한다.
 */

const NAVY = '#0e1e3a'
const DOW = ['일', '월', '화', '수', '목', '금', '토']

export interface MonthEvent {
  id: string
  startsAt: string
  title: string
  type?: string
  /** 칸에 보일 라벨(예: '2차만남 · 화순 · 정현숙'). 없으면 title. */
  label?: string
  /** 완료된 일정 — 칸 앞에 '완료' 표시를 붙인다. */
  done?: boolean
}
interface MonthViewProps {
  events: MonthEvent[]
  /** 처음 보여줄 달 기준 날짜(기본: 오늘). */
  initialDate?: Date
  /** 회사 공지 목록. 날짜 없는 공지는 자동으로 제외된다(calendarNotices). 미연동이면 [] */
  notices?: CalendarNotice[]
  /** 날짜 칸 터치 시: 그 날짜(로컬 Date)로 상세 이동. */
  onSelectDay: (date: Date) => void
  /** 일정 블록 터치 시: 그 일정 상세로. 없으면 블록 클릭도 날짜 선택으로 동작. */
  onSelectEvent?: (ev: MonthEvent) => void
  /** 칸당 표시할 최대 일정 수(초과분은 +N). 기본 3. */
  maxPerCell?: number
  /** 보고 있는 달이 바뀔 때 알림(PDF 출력 등). */
  onAnchorChange?: (year: number, monthIndex0: number) => void
  /** 평일만 기본 표시 + '주말 보기' 토글 버튼 노출(상담 집중 모드용). 기본 false → 기존 7열 동작. */
  weekdayToggle?: boolean
}

export default function MonthView({ events, initialDate, notices = [], onSelectDay, onSelectEvent, maxPerCell = 3, onAnchorChange, weekdayToggle = false }: MonthViewProps): JSX.Element {
  const init = kstYmd(initialDate ?? new Date())
  const [anchor, setAnchor] = useState<{ year: number; monthIndex0: number }>({
    year: Number.isNaN(init.y) ? new Date().getFullYear() : init.y,
    monthIndex0: Number.isNaN(init.m) ? new Date().getMonth() : init.m
  })

  useEffect(() => {
    onAnchorChange?.(anchor.year, anchor.monthIndex0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor])
  // 평일만 보기(기본) ↔ 주말 포함. weekdayToggle 이 아닐 땐 항상 주말 포함(기존 동작).
  // 처음 보여줄 날짜(initialDate)가 주말이면 그 칸이 보이도록 주말을 펴고 시작한다.
  const [showWeekend, setShowWeekend] = useState(() => !!initialDate && [0, 6].includes(new Date(init.y, init.m, init.d).getDay()))
  const weekendsVisible = weekdayToggle ? showWeekend : true
  const shownDows = weekendsVisible ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]
  const gridColsClass = weekendsVisible ? 'grid-cols-7' : 'grid-cols-5'
  const cells = useMemo(() => monthMatrix(anchor.year, anchor.monthIndex0), [anchor])
  const visibleCells = useMemo(() => (weekendsVisible ? cells : cells.filter((c) => c.dow !== 0 && c.dow !== 6)), [cells, weekendsVisible])
  const byDay = useMemo(() => groupByDay(events, (e) => e.startsAt), [events])
  // 보이는 날짜 칸에 해당하는 공지만 계산 (날짜 없는 공지는 noticesByDayKey 가 제외)
  const noticesByDay = useMemo(() => noticesByDayKey(notices, cells.map((c) => c.key)), [notices, cells])
  const todayKey = kstTodayKey()

  const go = (delta: number): void => setAnchor((a) => shiftMonth(a.year, a.monthIndex0, delta))
  const goToday = (): void => {
    const t = kstYmd(new Date())
    setAnchor({ year: t.y, monthIndex0: t.m })
  }

  // 좌우 스와이프로 월 이동 (모바일)
  const touchX = useRef<number | null>(null)
  const onTouchStart = (e: React.TouchEvent): void => {
    touchX.current = e.changedTouches[0]?.clientX ?? null
  }
  const onTouchEnd = (e: React.TouchEvent): void => {
    if (touchX.current === null) return
    const dx = (e.changedTouches[0]?.clientX ?? 0) - touchX.current
    touchX.current = null
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1) // 왼쪽으로 밀면 다음 달
  }

  const dowColor = (dow: number): string => (dow === 0 ? 'text-rose-500' : dow === 6 ? 'text-sky-600' : 'text-[#64748b]')

  const renderCell = (c: MonthCell): JSX.Element => {
    const dayEvents = byDay.get(c.key) ?? []
    const dayNotices = noticesByDay.get(c.key) ?? []
    const isToday = c.key === todayKey
    // 날짜 숫자색: 이번 달은 일=빨강·토=파랑·평일=네이비. 다른 달(넘어간 날)은 흐린
    // 회색으로 낮추되 주말 색감은 살짝 남긴다.
    const dateNumColor = !c.inMonth
      ? c.dow === 0
        ? 'text-rose-300'
        : c.dow === 6
          ? 'text-sky-300'
          : 'text-[#94a3b8]'
      : c.dow === 0
        ? 'text-rose-500'
        : c.dow === 6
          ? 'text-sky-600'
          : 'text-[#0e1e3a]'
    // 칸 배경: 이번 달 흰색(주말은 빨강/파랑 옅은 틴트), 다른 달은 확실히 더 어두운 회색.
    const cellBg = !c.inMonth
      ? 'bg-[#e6ebf2] hover:bg-[#dbe2ec]'
      : c.dow === 0
        ? 'bg-rose-50/70 hover:bg-rose-100/70'
        : c.dow === 6
          ? 'bg-sky-50/70 hover:bg-sky-100/70'
          : 'bg-white hover:bg-[#f8fafc]'
    const visibleEvents = dayEvents.slice(0, Math.max(0, maxPerCell - Math.min(dayNotices.length, 1)))
    const hiddenCount = dayEvents.length - visibleEvents.length
    return (
      <button
        key={c.key}
        data-day={c.key}
        type="button"
        onClick={() => onSelectDay(new Date(c.y, c.m, c.d))}
        aria-label={`${c.y}년 ${c.m + 1}월 ${c.d}일, 일정 ${dayEvents.length}건${dayNotices.length ? `, 공지 ${dayNotices.length}건` : ''}`}
        // items-stretch: PC 앱의 브라우저 엔진은 button 의 기본 정렬이 달라, 없으면 긴 일정이 글자 길이만큼 늘어나 칸 끝에서 잘린다.
        className={[
          'flex min-h-[86px] flex-col items-stretch gap-0.5 border-b border-r border-[#e2e8f0] p-1 text-left align-top transition sm:min-h-[112px]',
          cellBg
        ].join(' ')}
      >
        <div className="flex items-center justify-between">
          <span
            className={[
              'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-semibold tabular-nums sm:text-[12px]',
              isToday ? 'bg-[#0e1e3a] text-white' : dateNumColor
            ].join(' ')}
          >
            {c.d}
          </span>
        </div>

        {/* 회사 공지 — 날짜 칸 최상단, 네이비 블록 + 아이콘 */}
        {dayNotices.slice(0, 1).map((n) => (
          <span
            key={n.id}
            title={n.title}
            className="flex items-center gap-0.5 truncate rounded px-1 py-[1px] text-[10px] font-semibold text-white sm:text-[11px]"
            style={{ backgroundColor: NAVY }}
          >
            <Megaphone className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">{truncateTitle(n.title)}</span>
          </span>
        ))}
        {dayNotices.length > 1 ? <span className="px-1 text-[9px] font-medium text-[#0e1e3a]">공지 +{dayNotices.length - 1}</span> : null}

        {/* 일반 일정 — 공지 아래, 제목 직사각형 블록 */}
        {visibleEvents.map((ev) => {
          const st = typeStyle(ev.type)
          const clickable = !!onSelectEvent
          return (
          <span
            key={ev.id}
            title={ev.title}
            role={clickable ? 'button' : undefined}
            tabIndex={clickable ? 0 : undefined}
            onClick={clickable ? (e) => { e.stopPropagation(); onSelectEvent!(ev) } : undefined}
            onKeyDown={
              clickable
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      e.stopPropagation()
                      onSelectEvent!(ev)
                    }
                  }
                : undefined
            }
            // sm:block: 두 줄 표시(line-clamp)를 꺼야 PC 앱에서도 한 줄 말줄임(…)이 나온다.
            className={[
              'line-clamp-2 break-all rounded border px-1 py-[2px] text-[11px] leading-[1.25] sm:block sm:truncate sm:py-[1px] sm:text-[11px]',
              clickable ? 'cursor-pointer hover:brightness-95' : ''
            ].join(' ')}
            style={{ backgroundColor: st.bg, borderColor: st.border, color: st.text }}
          >
            {/* 모바일(좁은 칸)에선 제목 우선 — 시간은 sm+에서만 표시해 제목이 읽히게 한다. */}
            {ev.done ? <span className="mr-1 inline-block whitespace-nowrap break-normal rounded bg-[#065f46] px-1 align-[1px] text-[9px] font-extrabold leading-[1.4] text-white">완료</span> : null}
            <span className="hidden font-semibold tabular-nums text-[#64748b] sm:inline">{kstHm(ev.startsAt)} </span>
            {ev.label ?? ev.title}
          </span>
          )
        })}
        {hiddenCount > 0 ? <span className="px-1 text-[10px] font-semibold text-indigo-600">+{hiddenCount}건</span> : null}
      </button>
    )
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-[#cbd5e1] bg-white" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      {/* 월 이동 헤더 */}
      <div className="flex items-center justify-between border-b border-[#e2e8f0] px-3 py-2.5">
        <button type="button" onClick={() => go(-1)} aria-label="이전 달" className="rounded-lg p-1.5 text-[#64748b] transition hover:bg-[#f1f5f9] hover:text-[#0e1e3a]">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <span className="whitespace-nowrap text-[15px] font-bold tabular-nums text-[#0e1e3a]">
            {anchor.year}년 {anchor.monthIndex0 + 1}월
          </span>
          <button type="button" onClick={goToday} className="whitespace-nowrap rounded-full border border-[#cbd5e1] px-2 py-0.5 text-[11px] font-semibold text-[#64748b] transition hover:border-[#0e1e3a] hover:text-[#0e1e3a]">
            오늘
          </button>
          {weekdayToggle ? (
            <button
              type="button"
              onClick={() => setShowWeekend((v) => !v)}
              aria-pressed={showWeekend}
              className={[
                'whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-bold transition',
                showWeekend ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : 'border-[#cbd5e1] text-[#64748b] hover:border-[#0e1e3a] hover:text-[#0e1e3a]'
              ].join(' ')}
            >
              {showWeekend ? '평일만' : '주말 보기'}
            </button>
          ) : null}
        </div>
        <button type="button" onClick={() => go(1)} aria-label="다음 달" className="rounded-lg p-1.5 text-[#64748b] transition hover:bg-[#f1f5f9] hover:text-[#0e1e3a]">
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {/* 요일 헤더 (평일만 보기면 월→금, 아니면 일→토) */}
      <div className={['grid border-b border-[#e2e8f0] bg-[#f8fafc]', gridColsClass].join(' ')}>
        {shownDows.map((i) => (
          <div
            key={i}
            className={[
              'py-1.5 text-center text-[11px] font-bold sm:text-[12px]',
              dowColor(i),
              i === 0 ? 'bg-rose-50' : i === 6 ? 'bg-sky-50' : ''
            ].join(' ')}
          >
            {DOW[i]}
          </div>
        ))}
      </div>

      {/* 6주 x (5|7)열 — 왼쪽/위 테두리는 칸의 border-r/b 로 그린다 */}
      <div className={['grid border-l border-t border-[#e2e8f0]', gridColsClass].join(' ')}>{visibleCells.map(renderCell)}</div>
    </div>
  )
}
