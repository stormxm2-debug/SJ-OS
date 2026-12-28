import { AlertTriangle } from 'lucide-react'
import { STAFF_COLUMNS, agoText, kindLabel, kstTimeText, won, type StaffCell, type StaffColumn, type StaffItem, type StuckItem } from '@renderer/services/company-board/boardModel'
import LaneHead from './LaneHead'
import { FOCUS } from './ui'

const time = (iso: string): string => kstTimeText(new Date(iso).getTime())

function Row({ it }: { it: StaffItem }): JSX.Element {
  return (
    <li className="min-w-0 text-[13px] leading-snug">
      <span className="flex items-baseline justify-between gap-2">
        <b className="truncate font-extrabold text-[#0e1e3a]">{it.staff || '담당 없음'}</b>
        <span className="shrink-0 tabular-nums text-[#64748b]">{time(it.at)}</span>
      </span>
      <span className="block truncate text-[#475569]">{it.amount != null ? `${kindLabel(it.kind)} ${won(it.amount)}` : `${it.label} ${kindLabel(it.kind)}`}</span>
    </li>
  )
}

function FullList({ column, cell, stuck, now }: { column: string; cell: StaffCell; stuck: StuckItem[]; now: number }): JSX.Element {
  const rows = [...cell.upcoming.map((it) => ({ it, next: true })).reverse(), ...cell.passed.map((it) => ({ it, next: false }))]
  return (
    <div className="mt-4 border-t border-[#e2e8f0] pt-4">
      <h3 className="text-[14.5px] font-extrabold text-[#0e1e3a]">{column} 전체</h3>
      {stuck.length ? (
        <ul className="mt-2 space-y-1 rounded-xl bg-[#ffe4e6] px-3 py-2.5 text-[13.5px] text-[#be123c]">
          {stuck.map((s) => (
            <li key={`${s.refId}-${s.kind}`}><b className="font-extrabold">{s.staff || '담당 없음'}</b> {s.label} {kindLabel(s.kind)}, {agoText(new Date(s.since).getTime(), now)}째</li>
          ))}
        </ul>
      ) : null}
      {rows.length ? (
        <div className="mt-2 max-h-[320px] overflow-auto">
          <table className="w-full min-w-[420px] text-left text-[13.5px] text-[#334155]">
            <thead className="sticky top-0 bg-white text-[13px] text-[#64748b]">
              <tr><th className="py-1.5 pr-3 font-bold">시각</th><th className="py-1.5 pr-3 font-bold">직원</th><th className="py-1.5 pr-3 font-bold">고객</th><th className="py-1.5 font-bold">내용</th></tr>
            </thead>
            <tbody>
              {rows.map(({ it, next }) => (
                <tr key={`${it.refId}-${it.kind}-${it.at}`} className="border-t border-[#e2e8f0]">
                  <td className="whitespace-nowrap py-1.5 pr-3 tabular-nums">{time(it.at)}{next ? <span className="ml-1.5 text-[12.5px] font-bold text-[#075985]">예정</span> : null}</td>
                  <td className="whitespace-nowrap py-1.5 pr-3 font-bold text-[#0e1e3a]">{it.staff || '담당 없음'}</td>
                  <td className="whitespace-nowrap py-1.5 pr-3">{it.label || '-'}</td>
                  <td className="py-1.5">{kindLabel(it.kind)}{it.amount != null ? ` ${won(it.amount)}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="mt-2 text-[13.5px] text-[#64748b]">이 시각까지 기록이 없습니다.</p>}
    </div>
  )
}

export default function StaffLane({ board, stuck, now, vertical, open, onOpen }: {
  board: Record<StaffColumn, StaffCell>
  /** 지금 막혀 있는 일 — 되돌려 보는 중에는 빈 배열 */
  stuck: StuckItem[]
  now: number
  vertical: boolean
  open: StaffColumn | null
  onOpen: (c: StaffColumn | null) => void
}): JSX.Element {
  const openCol = STAFF_COLUMNS.find((c) => c.key === open)
  return (
    <div>
      <div className={vertical ? 'divide-y divide-[#e2e8f0]' : 'grid grid-cols-6 gap-3'}>
        {STAFF_COLUMNS.map((c, i) => {
          const cell = board[c.key]
          const late = stuck.filter((s) => s.stage === c.key).length
          const total = cell.passed.length + cell.upcoming.length
          return (
            <section key={c.key} aria-label={`${c.label} ${cell.passed.length}건`} className={vertical ? 'py-3 first:pt-0 last:pb-0' : 'min-w-0'}>
              <LaneHead
                label={c.label}
                count={cell.passed.length}
                tone={cell.passed.length ? (c.key === 'contract' ? 'done' : 'busy') : 'idle'}
                last={i === STAFF_COLUMNS.length - 1}
                tag={cell.amount ? won(cell.amount) : cell.upcoming.length ? `예정 ${cell.upcoming.length}건` : cell.passed.length ? '' : '아직 없음'}
                vertical={vertical}
              />
              {late ? <p className="mt-1.5 flex items-center gap-1 text-[13px] font-bold text-[#be123c]"><AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />24시간 넘음 {late}건</p> : null}
              {cell.passed.length ? <ul className="mt-2 space-y-1.5">{cell.passed.slice(0, vertical ? 2 : 3).map((it) => <Row key={`${it.refId}-${it.kind}-${it.at}`} it={it} />)}</ul> : null}
              {total || late ? (
                <button type="button" aria-expanded={open === c.key} onClick={() => onOpen(open === c.key ? null : c.key)} className={`mt-1.5 rounded-lg px-1.5 py-1 text-[13px] font-bold text-[#1b64da] hover:bg-[#f1f5f9] ${FOCUS}`}>
                  {open === c.key ? '접기' : '전체 보기'}
                </button>
              ) : null}
            </section>
          )
        })}
      </div>
      {openCol ? <FullList column={openCol.label} cell={board[openCol.key]} stuck={stuck.filter((s) => s.stage === openCol.key)} now={now} /> : null}
    </div>
  )
}
