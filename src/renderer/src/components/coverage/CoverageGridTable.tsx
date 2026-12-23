import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { SilsonTermsModal, type SilsonEntry } from '@renderer/components/coverage/SilsonTermsModal'
import { isSilsonGen } from '@renderer/services/commercial/silsonTerms'
import { matchInsurerIndex } from '@renderer/services/commercial/insurerContact'
import { explainCoverage, explainSilsonSwitch, readSilson, type Explain } from '@renderer/services/commercial/coverageExplain'
import { CoverageExplainModal, type ExplainCompany } from '@renderer/components/coverage/CoverageExplainModal'
import { INSURER_LINKS } from '@renderer/data/insurerLinks'
import { listInsurerFax, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import { Download, Plus, Undo2, X } from 'lucide-react'
import { useIsMobile } from '@renderer/navigation/appTarget'
import type { Comparison } from '@renderer/services/commercial/beforeAfterCoverageService'
import {
  EMPTY_EDITS,
  afterValue,
  silsonGeneration,
  applyEdits,
  buildGrid,
  exportGridXlsx,
  fmtGrid,
  gridPremiumAfter,
  parseGridInput,
  parseWon,
  buildSimpleRows,
  buildSideTable,
  simpleCounts,
  fmtWonWords,
  SIMPLE_GROUPS,
  CHANGE_LABEL,
  rowGroup,
  type GridEdits,
  type CoverageGrid,
  type GridRow,
  type GridPlan,
  type GridValue
} from '@renderer/services/commercial/coverageGrid'

/**
 * 보장분석표 — 엑셀과 똑같은 격자. 기존 합계(고정) · 이후 합계(자동) · 변화 · 내가 넣은 증권별 칸(직접 고침).
 * 고친 내용은 이 기기에 문서 묶음별로 저장된다. 흰 카드 + 진한 글자(대비 규칙) 준수.
 */
interface Props {
  cmp: Comparison
  customerName: string
  staffName?: string
  /** 분석 문서 묶음 열쇠 — 고친 내용 저장 구분용 */
  docsKey: string
  /** 증권 칸 ✕ — 비교에서 뺀다(업로드한 증권) */
  onRemovePlan?: (id: string) => void
}

const STORE = 'sj_ba_grid_edits:'
function loadEdits(key: string): GridEdits {
  try {
    const raw = localStorage.getItem(STORE + key)
    if (!raw) return EMPTY_EDITS
    return { ...EMPTY_EDITS, ...(JSON.parse(raw) as Partial<GridEdits>) }
  } catch {
    return EMPTY_EDITS
  }
}
function saveEdits(key: string, e: GridEdits): void {
  try {
    localStorage.setItem(STORE + key, JSON.stringify(e))
  } catch {
    /* 저장 못 해도 화면은 동작 */
  }
}

/** 칸이 좁으니 회사 이름은 짧게 — 'DB손해보험'→'DB', '메리츠화재'→'메리츠' (생명/손해는 아래 칩으로) */
const shortInsurer = (name: string): string => name.replace(/손해보험|화재해상보험|화재해상|화재보험|화재|해상보험|해상|손보/g, '').replace(/생명보험/g, '생명').trim() || name

/** 칸 하나 — 엑셀처럼 눌러서 바로 입력. 엔터/↓ 아래 칸, ↑ 위 칸. */
/** 실비 칸에 적힌 '4세대 · 2022년 가입 · 입원 5,000만 …' 에서 세대·가입년도를 읽어 약관 상세 창용 항목으로. */
function silsonEntryFromText(title: string, v: GridValue): SilsonEntry | null {
  if (!isVal(v)) return null
  const text = String(v)
  const gen = Number(text.match(/([1-5])\s*세대/)?.[1] ?? 0)
  return { title, gen: isSilsonGen(gen) ? gen : null, contractDate: text.match(/(\d{4})[.\-년]/)?.[1] ?? null, items: [{ label: '표에 적힌 내용', amount: text }] }
}

function EditCell({ value, onCommit, col, row, money, edited }: { value: GridValue | number; onCommit: (raw: string) => void; col: string; row: number; money?: boolean; edited?: boolean }): JSX.Element {
  const shown = money ? (typeof value === 'number' && value > 0 ? value.toLocaleString('ko-KR') : '') : fmtGrid(value as GridValue)
  // 치는 동안에는 친 글자 그대로 보이고, 값은 글자마다 바로 반영된다(합계가 실시간으로 바뀜).
  const [draft, setDraft] = useState<string | null>(null)
  const orig = useRef('')
  const move = (el: HTMLInputElement, d: number): void => {
    const next = document.querySelector<HTMLInputElement>(`input[data-gcol="${col}"][data-grow="${row + d}"]`)
    if (next) {
      next.focus()
      next.select()
    } else el.blur()
  }
  return (
    <input
      data-gcol={col}
      data-grow={row}
      value={draft ?? shown}
      title={shown || undefined}
      onFocus={(e) => {
        orig.current = shown
        setDraft(shown)
        e.currentTarget.select()
      }}
      onChange={(e) => {
        setDraft(e.target.value)
        onCommit(e.target.value)
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault()
          move(e.currentTarget, 1)
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          move(e.currentTarget, -1)
        } else if (e.key === 'Escape') {
          if (draft != null && draft !== orig.current) onCommit(orig.current)
          setDraft(null)
          e.currentTarget.blur()
        }
      }}
      inputMode={money ? 'numeric' : 'text'}
      size={4}
      className={`w-full min-w-0 px-0.5 py-0.5 text-center text-[12px] text-[#1e293b] outline-none focus:bg-white focus:outline focus:outline-2 focus:outline-[#2563eb] ${edited ? 'bg-[#fef9c3] font-bold' : 'bg-transparent'}`}
    />
  )
}

export default function CoverageGridTable({ cmp, customerName, staffName, docsKey, onRemovePlan }: Props): JSX.Element {
  const base = useMemo(() => buildGrid(cmp), [cmp])
  const [edits, setEdits] = useState<GridEdits>(() => loadEdits(docsKey))
  const history = useRef<GridEdits[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | undefined>()

  useEffect(() => {
    setEdits(loadEdits(docsKey))
    history.current = []
  }, [docsKey])

  const lastKey = useRef<string | null>(null)
  const update = (fn: (e: GridEdits) => GridEdits, key?: string): void => {
    const merge = !!key && key === lastKey.current
    lastKey.current = key ?? null
    setEdits((prev) => {
      if (!merge) history.current = [...history.current.slice(-30), prev]
      const next = fn(prev)
      saveEdits(docsKey, next)
      return next
    })
  }
  const undo = (): void => {
    const prev = history.current.pop()
    if (!prev) return
    lastKey.current = null
    saveEdits(docsKey, prev)
    setEdits(prev)
  }

  const g = useMemo(() => applyEdits(base, edits), [base, edits])
  const after = gridPremiumAfter(g)
  const diff = after - g.beforePremium

  const setCell = (rowKey: string, planId: string, raw: string): void => update((e) => ({ ...e, cells: { ...e.cells, [`${rowKey}|${planId}`]: parseGridInput(raw) } }), `c:${rowKey}|${planId}`)
  const setPremium = (planId: string, raw: string): void => update((e) => ({ ...e, premiums: { ...e.premiums, [planId]: parseWon(raw) } }), `p:${planId}`)
  type Extra = { id: string; label: string; kind: '생명' | '손해' | '' }
  /** 직접 넣은 증권 목록(이후·기존 둘 다)을 같은 방식으로 고친다 */
  const mapExtras = (e: GridEdits, fn: (list: Extra[]) => Extra[]): GridEdits => ({ ...e, extraPlans: fn(e.extraPlans), extraBeforePlans: fn(e.extraBeforePlans ?? []) })
  const addPlan = (isBefore: boolean): void =>
    update((e) =>
      isBefore
        ? { ...e, extraBeforePlans: [...(e.extraBeforePlans ?? []), { id: `xb-${Date.now()}`, label: `기존 보험 ${(e.extraBeforePlans ?? []).length + 1}`, kind: '' }] }
        : { ...e, extraPlans: [...e.extraPlans, { id: `x-${Date.now()}`, label: `새 증권 ${e.extraPlans.length + 1}`, kind: '' }] }
    )
  /** 기존 보험에 유지/해지 표시 — 같은 걸 다시 누르면 표시를 지운다 */
  const setBeforeStatus = (id: string, st: PlanMark): void =>
    update((e) => {
      // 납입완료 — 누를 때마다 켜고 끈다 (AI가 못 읽었거나 잘못 읽은 걸 고친다)
      if (st === 'paid') {
        const cur = g.beforePlans?.find((p) => p.id === id)?.paidUp ?? g.plans.find((p) => p.id === id)?.paidUp ?? false
        return { ...e, paidUp: { ...(e.paidUp ?? {}), [id]: !cur } }
      }
      const next = { ...(e.beforeStatus ?? {}) }
      if (next[id] === st) delete next[id]
      else next[id] = st
      return { ...e, beforeStatus: next }
    })
  const removePlan = (id: string, manual?: boolean): void => {
    // '유지'로 가져온 칸의 ✕ = 유지 표시를 지운다
    if (id.startsWith('keep:')) return setBeforeStatus(id.slice(5), 'keep')
    if (manual) update((e) => mapExtras(e, (l) => l.filter((p) => p.id !== id)))
    else onRemovePlan?.(id)
  }
  const renamePlan = (id: string, label: string): void => update((e) => mapExtras(e, (l) => l.map((p) => (p.id === id ? { ...p, label: label.slice(0, 20) } : p))), `n:${id}`)
  const setPlanKind = (id: string, kind: '생명' | '손해' | ''): void => update((e) => mapExtras(e, (l) => l.map((p) => (p.id === id ? { ...p, kind } : p))))
  const [newGroup, setNewGroup] = useState<string>('기타')
  const addRow = (): void => update((e) => ({ ...e, addedRows: [...e.addedRows, { key: `m-${Date.now()}`, category: '기타', group: newGroup, label: '새 담보' }] }))
  const removeRow = (keys: string[]): void => update((e) => ({ ...e, removedRows: [...e.removedRows, ...keys] }))
  const renameRow = (key: string, label: string): void => update((e) => ({ ...e, labels: { ...e.labels, [key]: label.slice(0, 30) } }), `l:${key}`)
  const [showExtra, setShowExtra] = useState(false)
  // 실비 칸을 누르면 뜨는 약관 상세 창
  const [silsonModal, setSilsonModal] = useState<{ entries: SilsonEntry[]; initial: number } | null>(null)
  // 처음엔 고객용 '한눈에 보기', [회사별 보기]로 대표 양식 표(고치기)
  const [view, setView] = useState<'simple' | 'company'>('simple')
  const resetAll = (): void => update(() => EMPTY_EDITS)

  const download = async (): Promise<void> => {
    setBusy(true)
    setErr(undefined)
    try {
      await exportGridXlsx(g, { customerName, staffName })
    } catch {
      setErr('엑셀을 만들지 못했습니다. 다시 눌러 주세요.')
    } finally {
      setBusy(false)
    }
  }

  // 화면 줄 만들기 — 수술비 1~5종은 질병|상해 한 줄, 그 앞에 '질병 / 상해' 머리줄
  type Line = { kind: 'row'; row: GridRow } | { kind: 'pair'; a: GridRow; b?: GridRow } | { kind: 'pairHead'; group: string }
  const extraCount = g.rows.filter((r) => r.extra).length
  const visible = g.rows.filter((r) => showExtra || !r.extra)
  const lines: Line[] = []
  let pairHead = false
  for (const r of visible) {
    if (r.pairId) {
      if (r.side === 1) continue
      if (!pairHead) {
        lines.push({ kind: 'pairHead', group: rowGroup(r) })
        pairHead = true
      }
      lines.push({ kind: 'pair', a: r, b: visible.find((x) => x.pairId === r.pairId && x.side === 1) })
    } else lines.push({ kind: 'row', row: r })
  }
  const lineGroup = (l: Line): string => (l.kind === 'pairHead' ? l.group : rowGroup(l.kind === 'row' ? l.row : l.a))
  const span = new Map<string, number>()
  lines.forEach((l) => span.set(lineGroup(l), (span.get(lineGroup(l)) ?? 0) + 1))
  const seen = new Set<string>()
  const edited = Object.keys(edits.cells).length + Object.keys(edits.premiums).length + edits.addedRows.length + edits.removedRows.length + edits.extraPlans.length + (edits.extraBeforePlans?.length ?? 0) + Object.keys(edits.paidUp ?? {}).length > 0
  const groups = [...new Set(g.rows.map(rowGroup)), '기타']

  const PINK = 'bg-[#f4cccc]'
  /** 증권 한 칸의 반쪽 너비(px) — 글자보다 조금만 크게 */
  const HALF = 38
  const halfOf = (p: { manual?: boolean }): number => (p.manual ? 50 : HALF)
  const GREEN = 'bg-[#d9ead3]'
  const C = 'border border-[#7f7f7f] px-1 py-[3px] text-center text-[12px] whitespace-nowrap overflow-hidden text-ellipsis'
  // 왼쪽 = 기존 보험 증권 칸, 오른쪽 = 이후(새 설계) 증권 칸 — 한 표에 같이 보인다
  const bCols = g.beforePlans ?? []
  const aCols = g.plans
  // 실비 줄: 칸에 적힌 '4세대 · 2022년 가입 …' 에서 세대·가입년도를 읽어 약관 상세 창을 연다
  const openSilson = (r: GridRow, which: number): void => {
    const entries: SilsonEntry[] = []
    let initial = 0
    const push = (title: string, v: GridValue, me: number): void => {
      const e = silsonEntryFromText(title, v)
      if (!e) return
      if (me === which) initial = entries.length
      entries.push(e)
    }
    push('현재(이전)', r.before, -1)
    g.plans.forEach((p, i) => push(p.label || `${i + 1}안`, r.plans[i], i))
    if (entries.length) setSilsonModal({ entries, initial })
  }
  const beforeTd = (v: GridValue, colSpan?: number, key?: string, onDetail?: () => void): JSX.Element => (
    <td key={key} colSpan={colSpan} className={`${C} ${PINK} font-bold ${isVal(v) ? 'text-[#0e1e3a]' : 'text-[#c00000]'}`}>
      {onDetail && isVal(v) ? (
        <button type="button" onClick={onDetail} title="눌러서 가입 당시 약관(보장·면책) 보기" className="w-full overflow-hidden text-ellipsis text-center font-bold text-[#0e1e3a] underline decoration-dotted underline-offset-2">
          {fmtGrid(v)}
        </button>
      ) : isVal(v) ? fmtGrid(v) : '없음'}
    </td>
  )
  const afterTd = (r: GridRow | undefined, colSpan?: number, key?: string): JSX.Element => {
    const av = r ? afterValue(r) : null
    const keep = r?.label === '실비' && isVal(r.before) && !isVal(av)
    return (
      <td key={key} colSpan={colSpan} className={`${C} ${GREEN} font-extrabold text-[#0e1e3a]`}>
        {keep ? '기존 유지' : fmtGrid(av) || '0'}
      </td>
    )
  }
  type P = (typeof aCols)[number]
  const editTd = (r: GridRow | undefined, p: P, v: GridValue, li: number, half: string, colSpan?: number): JSX.Element => (
    <td key={`${p.id}${half}`} colSpan={colSpan} className={`border border-[#7f7f7f] p-0 ${p.kept ? 'bg-[#f1f5f9] text-center text-[12px] text-[#334155]' : 'bg-white'}`}>
      {p.kept ? fmtGrid(v) : r ? <EditCell value={v} col={`${p.id}${half}`} row={li} edited={`${r.key}|${p.id}` in edits.cells} onCommit={(raw) => setCell(r.key, p.id, raw)} /> : null}
    </td>
  )
  /** 한 줄의 증권 칸들 — before=true 면 기존 보험 쪽 */
  const rowCells = (before: boolean, li: number, a: GridRow, b?: GridRow | null): JSX.Element[] => {
    const list = before ? bCols : aCols
    const val = (r: GridRow | undefined | null, i: number): GridValue => (!r ? null : before ? (r.beforeBy?.[i] ?? null) : r.plans[i])
    return list.flatMap((p, i) => (b === undefined ? [editTd(a, p, val(a, i), li, ':0', 2)] : [editTd(a, p, val(a, i), li, ':0'), editTd(b ?? undefined, p, val(b, i), li, ':1')]))
  }
  const planHead = (p: P, bg: string): JSX.Element => (
    <th key={p.id} colSpan={2} className="relative overflow-hidden border border-[#7f7f7f] px-3 py-1 text-[11.5px] font-bold text-white" style={{ background: bg }}>
      {p.kept ? (
        <span className="block break-keep leading-tight" title={`${p.label} — 기존 보험 그대로 유지`}>
          {shortInsurer(p.label)}
          <span className="ml-0.5 rounded bg-white/25 px-1 text-[9.5px]">유지</span>
        </span>
      ) : p.manual ? (
        <input value={p.label} size={6} onChange={(e) => renamePlan(p.id, e.target.value)} className="w-full border-b border-white/60 bg-transparent text-center text-[11.5px] font-bold text-white outline-none" aria-label="증권 이름" />
      ) : (
        <span className="block break-keep leading-tight" title={p.label}>
          {shortInsurer(p.label)}
        </span>
      )}
      <button type="button" onClick={() => removePlan(p.id, p.manual)} className="absolute right-0.5 top-0.5 text-white/70 hover:text-white" aria-label={`${p.label} 빼기`}>
        <X className="h-3 w-3" />
      </button>
    </th>
  )
  const planSub = (p: P): JSX.Element => (
    <th key={p.id} colSpan={2} className="overflow-hidden border border-[#7f7f7f] bg-[#d9d9d9] px-1 py-0.5 text-[10.5px] font-bold text-[#c00000]">
      {p.manual && !p.kept ? (
        <select value={p.kind} onChange={(e) => setPlanKind(p.id, e.target.value as '생명' | '손해' | '')} className="bg-transparent text-[10.5px] font-bold text-[#c00000] outline-none" aria-label="생명/손해">
          <option value="">구분</option>
          <option value="생명">생명</option>
          <option value="손해">손해</option>
        </select>
      ) : (
        <span className="block truncate" title={[p.kind, p.product].filter(Boolean).join(' ')}>
          {p.product || p.kind || ' '}
        </span>
      )}
    </th>
  )
  const planCols = (list: P[]): JSX.Element[] => list.flatMap((p) => [<col key={`${p.id}a`} style={{ width: halfOf(p) }} />, <col key={`${p.id}b`} style={{ width: halfOf(p) }} />])
  const premTd = (p: P): JSX.Element => (
    <td key={p.id} colSpan={2} className={`border border-[#7f7f7f] p-0 ${p.kept ? 'bg-[#f1f5f9] text-center text-[12px]' : 'bg-white'}`}>
      {p.paidUp ? (
        <button type="button" onClick={() => setBeforeStatus(p.id, 'paid')} title="눌러서 납입완료 표시 지우기" className="w-full py-1 text-center text-[12px] font-bold text-[#475569]">
          납입완료
        </button>
      ) : p.kept ? p.premium.toLocaleString('ko-KR') : <EditCell value={p.premium} money col={`${p.id}:0`} row={lines.length} edited={p.id in edits.premiums} onCommit={(raw) => setPremium(p.id, raw)} />}
    </td>
  )
  const BEFORE_HEAD = '#b45f5f'
  const AFTER_HEAD = '#4f8a5b'

  if (view === 'simple') {
    return <SimpleView g={g} customerName={customerName} onCompany={() => setView('company')} onDownload={() => void download()} busy={busy} err={err} onStatus={setBeforeStatus} />
  }

  return (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a] shadow-sm sm:p-4">
      {silsonModal ? <SilsonTermsModal entries={silsonModal.entries} initial={silsonModal.initial} onClose={() => setSilsonModal(null)} /> : null}
      <p className="mb-2 text-[12px] font-semibold text-[#475569]">왼쪽은 <b className="text-[#7f1d1d]">기존 보험</b>, 오른쪽은 <b className="text-[#14532d]">이후 보험</b>입니다. 흰 칸을 눌러 고치면 가운데 합계가 바로 바뀝니다.</p>
      <div className="mb-3 flex flex-wrap items-center justify-end gap-1.5">
        <button type="button" onClick={() => setView('simple')} className="mr-2 inline-flex items-center gap-1 rounded-lg border-2 border-[#0e1e3a] bg-white px-2.5 py-1 text-[12px] font-extrabold text-[#0e1e3a]">
          ← 한눈에 보기
        </button>
        {edited ? (
          <button type="button" onClick={resetAll} className="mr-auto text-[11px] font-semibold text-[#64748b] underline-offset-2 hover:underline">
            고친 내용 모두 지우기
          </button>
        ) : (
          <span className="mr-auto text-[11px] text-[#64748b]">흰 칸을 눌러 바로 고치세요 · 고친 칸은 노란색 · 엔터·↑↓로 이동</span>
        )}
        <button type="button" onClick={undo} disabled={history.current.length === 0} className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12px] font-bold text-[#334155] disabled:opacity-40">
          <Undo2 className="h-3.5 w-3.5" /> 되돌리기
        </button>
        <span className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white pl-1.5 text-[12px] font-bold text-[#334155]">
          <select value={newGroup} onChange={(e) => setNewGroup(e.target.value)} className="bg-transparent py-1.5 text-[12px] text-[#334155] outline-none" aria-label="추가할 담보 분야">
            {groups.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button type="button" onClick={addRow} className="inline-flex items-center gap-1 border-l border-[#cbd5e1] px-2.5 py-1.5">
            <Plus className="h-3.5 w-3.5" /> 담보 줄 추가
          </button>
        </span>
        <button type="button" onClick={() => addPlan(true)} className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] font-bold border-[#fca5a5] bg-[#fef2f2] text-[#7f1d1d]">
          <Plus className="h-3.5 w-3.5" /> 기존 보험 넣기
        </button>
        <button type="button" onClick={() => addPlan(false)} className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] font-bold border-[#86efac] bg-[#f0fdf4] text-[#14532d]">
          <Plus className="h-3.5 w-3.5" /> 이후 보험 넣기
        </button>
        <button type="button" onClick={() => void download()} disabled={busy} className="inline-flex items-center gap-1 rounded-lg bg-[#217346] px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-60">
          <Download className="h-3.5 w-3.5" /> {busy ? '만드는 중…' : '엑셀 받기 (이 모양 그대로)'}
        </button>
      </div>
      {err ? <p className="mb-2 text-[12px] font-semibold text-[#be123c]">{err}</p> : null}

      <div className="-mx-1 overflow-x-auto px-1 pb-1">
        <div style={{ width: 44 * 2 + 70 + 118 + 46 * 2 + [...bCols, ...aCols].reduce((n, p) => n + halfOf(p) * 2, 0) }}>
          <div className="-mb-px border border-[#7f7f7f] px-2 py-1 text-[11px] text-[#334155]">
            고객 {customerName || '고객'} · 단위 만원 · 보험료 <s className="text-[#64748b]">{g.beforePremium.toLocaleString('ko-KR')}</s> → <b className="text-[#0e1e3a]">{after.toLocaleString('ko-KR')}원</b>{' '}
            {diff !== 0 ? (
              <span className={['ml-1 px-1.5 font-bold', diff < 0 ? 'bg-[#059669] text-white' : 'bg-[#ffe4e6] text-[#be123c]'].join(' ')}>
                매달 {Math.abs(diff).toLocaleString('ko-KR')}원 {diff < 0 ? '절약' : '증가'}
              </span>
            ) : null}
          </div>
          <table data-no-stack className="w-full table-fixed border-collapse text-[#0e1e3a]">
            {/* 대표 양식: 기존 합계(2칸) · 보장범위 · 담보내용 · 이후 합계(2칸) · 증권마다 2칸(수술비 질병|상해) */}
            <colgroup>
              {planCols(bCols)}
              <col style={{ width: 44 }} />
              <col style={{ width: 44 }} />
              <col style={{ width: 70 }} />
              <col style={{ width: 118 }} />
              <col style={{ width: 46 }} />
              <col style={{ width: 46 }} />
              {planCols(aCols)}
            </colgroup>
            <thead>
              <tr>
                {bCols.map((p) => planHead(p, BEFORE_HEAD))}
                <th rowSpan={2} colSpan={2} className={`${C} bg-[#fef2f2] font-bold text-[#be123c]`}>기존 합계</th>
                <th rowSpan={2} className={`${C} bg-[#e8f3ff] font-bold text-[#1d4ed8]`}>보장범위</th>
                <th rowSpan={2} className={`${C} bg-[#e8f3ff] font-bold text-[#1d4ed8]`}>담보내용</th>
                <th rowSpan={2} colSpan={2} className={`${C} bg-[#ecfdf5] font-bold text-[#065f46]`}>이후 합계</th>
                {aCols.map((p) => planHead(p, AFTER_HEAD))}
              </tr>
              <tr>
                {bCols.map(planSub)}
                {aCols.map(planSub)}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, li) => {
                const grp = lineGroup(l)
                const first = !seen.has(grp)
                seen.add(grp)
                const groupTd = first ? (
                  <td rowSpan={span.get(grp)} className="break-keep border border-[#7f7f7f] bg-white px-1 py-1 text-center text-[12px] font-extrabold leading-tight">
                    {grp}
                  </td>
                ) : null
                if (l.kind === 'pairHead') {
                  const sub = `${C} text-center text-[11px] font-bold`
                  return (
                    <tr key="pairHead">
                      {bCols.flatMap((p) => [
                        <td key={`${p.id}a`} className={`${sub} bg-[#f2f2f2]`}>질병</td>,
                        <td key={`${p.id}b`} className={`${sub} bg-[#f2f2f2]`}>상해</td>
                      ])}
                      <td className={`${sub} ${PINK}`}>질병</td>
                      <td className={`${sub} ${PINK}`}>상해</td>
                      {groupTd}
                      <td className={`${sub} bg-[#f2f2f2]`}>질병 / 상해</td>
                      <td className={`${sub} ${GREEN}`}>질병</td>
                      <td className={`${sub} ${GREEN}`}>상해</td>
                      {aCols.flatMap((p) => [
                        <td key={`${p.id}a`} className={`${sub} bg-[#f2f2f2]`}>질병</td>,
                        <td key={`${p.id}b`} className={`${sub} bg-[#f2f2f2]`}>상해</td>
                      ])}
                          </tr>
                  )
                }
                const main = l.kind === 'row' ? l.row : l.a
                const labelTd = (
                  <td className="border border-[#7f7f7f] px-1.5 py-[3px] text-center text-[12px] font-semibold leading-tight">
                    <div className="group/l relative flex items-center justify-center">
                      {main.manual ? (
                        <input value={main.label} size={8} onChange={(e) => renameRow(main.key, e.target.value)} className="w-full border-b border-[#93c5fd] bg-transparent text-center text-[12px] font-semibold text-[#0e1e3a] outline-none" aria-label="담보 이름" />
                      ) : (
                        main.key === 'silson' ? (
                          <button type="button" onClick={() => openSilson(main, -1)} title="눌러서 가입 당시 약관(보장·면책) 보기" className="break-keep font-semibold text-[#1e3a8a] underline decoration-dotted underline-offset-2">
                            {main.label} ⓘ
                          </button>
                        ) : (
                          <span className="break-keep" title={main.label}>
                            {main.label}
                          </span>
                        )
                      )}
                      <button
                        type="button"
                        onClick={() => removeRow(l.kind === 'pair' ? [l.a.key, ...(l.b ? [l.b.key] : [])] : [main.key])}
                        className="absolute right-0 text-[#cbd5e1] opacity-0 transition hover:text-[#be123c] group-hover/l:opacity-100"
                        aria-label={`${main.label} 줄 지우기`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                )
                if (l.kind === 'pair') {
                  return (
                    <tr key={l.a.key}>
                      {rowCells(true, li, l.a, l.b ?? null)}
                      {beforeTd(l.a.before, undefined, 'b0')}
                      {beforeTd(l.b?.before ?? null, undefined, 'b1')}
                      {groupTd}
                      {labelTd}
                      {afterTd(l.a, undefined, 'a0')}
                      {afterTd(l.b, undefined, 'a1')}
                      {rowCells(false, li, l.a, l.b ?? null)}
                          </tr>
                  )
                }
                return (
                  <tr key={main.key}>
                    {rowCells(true, li, main)}
                    {beforeTd(main.before, 2, undefined, main.key === 'silson' ? () => openSilson(main, -1) : undefined)}
                    {groupTd}
                    {labelTd}
                    {afterTd(main, 2)}
                    {rowCells(false, li, main)}
                      </tr>
                )
              })}
              <tr className="bg-[#e7e6e6] font-extrabold">
                {bCols.map(premTd)}
                <td colSpan={2} className={C}>{g.beforePremium.toLocaleString('ko-KR')}</td>
                <td className={`${C} text-center`}>보험료</td>
                <td className={`${C} text-center`}>보험료 합계</td>
                <td colSpan={2} className={C}>{after.toLocaleString('ko-KR')}</td>
                {aCols.map(premTd)}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#64748b]">
        {extraCount > 0 ? (
          <button type="button" onClick={() => setShowExtra((v) => !v)} className="rounded-md border border-[#cbd5e1] bg-white px-2 py-1 font-bold text-[#334155]">
            {showExtra ? '기타 담보 숨기기' : `양식에 없는 기타 담보 ${extraCount}개 보기`}
          </button>
        ) : null}
        <span>금액은 만원 단위로 넣으세요 (예: 5000, 1억, 3천). 고친 내용은 이 기기에 저장되고, 원래 판독값은 그대로 남습니다.</span>
      </div>
    </div>
  )
}

const isVal = (v: GridValue): boolean => (typeof v === 'number' ? v > 0 : typeof v === 'string' ? v.trim() !== '' : false)

/**
 * 간병인 사용일당에 더해지는 병원 추가분(상급종합병원·종합병원) — 표 뒤 '기타 담보'의 추가 일당 줄에서 읽는다.
 * 일반 종합병원과 헷갈리지 않도록 원문 용어(상급종합)를 그대로 쓴다.
 */
interface CarerExtra { label: string; before: number; after: number }
function carerExtras(g: CoverageGrid, side: '질병' | '상해'): CarerExtra[] {
  const byName = new Map<string, CarerExtra>()
  const names: [string, string][] = [
    [`간병인사용 일당(상급종합병원 추가·${side})`, '상급종합'],
    ['간병인사용 일당(상급종합병원 추가)', '상급종합'],
    [`간병인사용 일당(종합병원 추가·${side})`, '종합'],
    ['간병인사용 일당(종합병원 추가)', '종합']
  ]
  for (const [label, name] of names) {
    const r = g.rows.find((x) => x.label === label)
    if (!r) continue
    const before = typeof r.before === 'number' ? r.before : 0
    const av = afterValue(r)
    const after = typeof av === 'number' ? av : 0
    if (before <= 0 && after <= 0) continue
    const prev = byName.get(name) ?? { label: name, before: 0, after: 0 }
    prev.before += before
    prev.after += after
    byName.set(name, prev)
  }
  return [...byName.values()]
}

/** 간병인 사용일당 칸 밑에 붙는 '상급종합 50' 같은 한 줄 — 추가분이 없으면 null. */
function carerExtraNote(g: CoverageGrid, side: '질병' | '상해', which: 'before' | 'after', base: GridValue, unit = ''): string | null {
  const list = carerExtras(g, side).filter((e) => e[which] > 0)
  if (!list.length) return null
  const b = typeof base === 'number' ? base : 0
  return list.map((e) => `${e.label} ${(b + e[which]).toLocaleString('ko-KR')}${unit}`).join(' · ')
}

/** 고객용 '한눈에 보기' — 대표 확정 시안 ④ (용어는 그대로, 보기만 쉽게). 숫자 고치기는 회사별 보기에서. */
function SimpleView({ g, customerName, onCompany, onDownload, busy, err, onStatus }: { g: CoverageGrid; customerName: string; onCompany: () => void; onDownload: () => void; busy: boolean; err?: string; onStatus: (id: string, st: PlanMark) => void }): JSX.Element {
  const rows = buildSimpleRows(g)
  const after = gridPremiumAfter(g)
  const diff = after - g.beforePremium
  const cnt = simpleCounts(rows)
  // 전체(이전 보험 · 이전 합계 · 이후 합계 · 이후 보험을 한 표에) / 합계만
  const [seg, setSeg] = useState<'all' | 'sum'>('all')
  const phone = useIsMobile()
  const span = new Map<string, number>()
  rows.forEach((r) => span.set(r.group, (span.get(r.group) ?? 0) + 1))
  const seen = new Set<string>()
  const won = (n: number): string => `${n.toLocaleString('ko-KR')}원`
  // 실비 칸을 누르면 뜨는 약관 상세 창
  const [silsonModal, setSilsonModal] = useState<{ entries: SilsonEntry[]; initial: number } | null>(null)
  const openSilson = (before: GridValue, afterV: GridValue, which: 0 | 1): void => {
    const b = silsonEntryFromText('현재', before)
    const a = silsonEntryFromText('변경 후', afterV)
    const entries = [b, a].filter((e): e is SilsonEntry => !!e)
    if (entries.length) setSilsonModal({ entries, initial: which === 1 && b && a ? 1 : 0 })
  }
  // 담보 칸을 누르면 뜨는 설명 창 — 좋아지는 점은 크게, 꼭 알려야 할 점은 짧게
  const [explainKey, setExplainKey] = useState<string | null>(null)
  // 간병인 사용일당 칸 밑에 보여 줄 상급종합병원 입원 시 금액(기본 합계 + 추가분). 없으면 null
  const pairExtraNotes = (r: (typeof rows)[number], which: 'before' | 'after'): [string | null, string | null] | undefined => {
    if (r.key !== 'carer:질병' || !r.pair) return undefined
    return [carerExtraNote(g, '질병', which, r.pair[which][0], '만원'), carerExtraNote(g, '상해', which, r.pair[which][1], '만원')]
  }
  // 표 모양 — 엑셀 모드 / 변화 모드 (이 기기에 기억)
  const [fullMode, setFullModeState] = useState<FullMode>(loadFullMode)
  const setFullMode = (m: FullMode): void => {
    setFullModeState(m)
    try {
      localStorage.setItem(FULL_MODE_KEY, m)
    } catch {
      /* 저장 못 해도 화면은 동작 */
    }
  }
  const explainData = useMemo((): { title: string; explain: Explain; beforeText: string; afterText: string; companies: ExplainCompany[]; terms: SilsonEntry[] | null; extras?: { label: string; before: string; after: string }[] } | null => {
    const row = explainKey ? g.rows.find((r) => r.key === explainKey) : undefined
    if (!row) return null
    const before = row.before
    const after = afterValue(row)
    const bPlans = g.beforePlans ?? []
    const show = (v: GridValue): string => (isVal(v) ? (typeof v === 'number' ? fmtWonWords(v) : String(v)) : '')
    const companies: ExplainCompany[] = [
      ...bPlans.map((p, i) => ({ name: p.label || `기존 ${i + 1}`, value: show(row.beforeBy?.[i] ?? null), side: 'before' as const })),
      ...g.plans.map((p, i) => ({ name: p.label || `이후 ${i + 1}`, value: show(row.plans[i] ?? null), side: 'after' as const }))
    ].filter((c) => c.value)
    const label = (buildSimpleRows(g).find((x) => x.key === row.key)?.label ?? row.label) + (row.pairId ? (row.side ? ' (상해)' : ' (질병)') : '')
    if (row.key === 'silson') {
      const fromVals = [...(row.beforeBy ?? []), before]
      const from = fromVals.map(readSilson).find((x) => x.gen) ?? { gen: null, date: null }
      // 이후 쪽: 새로 넣는 보험(유지로 가져온 칸 제외). 세대를 못 읽었으면 지금 가입하는 세대로 본다.
      const newVals = row.plans.filter((_, i) => !g.plans[i]?.kept).filter(isVal)
      const toRead = newVals.map(readSilson).find((x) => x.gen)
      const toGen = toRead?.gen ?? (newVals.length ? silsonGeneration('', new Date().toISOString().slice(0, 10)) : from.gen)
      const fromText = from.gen ? `${from.gen}세대${from.date ? ` · ${from.date.replace(/-/g, '.')}` : ''}` : show(before)
      return { title: '실비', explain: explainSilsonSwitch(from, { gen: toGen }), beforeText: fromText, afterText: toGen ? `${toGen}세대${newVals.length && !toRead ? ' (지금 가입)' : ''}` : show(after), companies, terms: [{ title: '지금', gen: isSilsonGen(from.gen) ? from.gen : null, contractDate: from.date }, ...(isSilsonGen(toGen) && toGen !== from.gen ? [{ title: '바꾼 뒤', gen: toGen }] : [])] }
    }
    // 입원비·간병 칸: 상급종합병원·종합병원·중환자실·1인실에 입원하면 더 받는 돈을 함께 보여 준다
    const EXTRA: Record<string, [string, string][]> = {
      'carer:질병': [
        ['간병인사용 일당(상급종합병원 추가·질병)', '상급종합병원 입원 시 간병인 추가'],
        ['간병인사용 일당(상급종합병원 추가)', '상급종합병원 입원 시 간병인 추가 (공통)'],
        ['간병인사용 일당(종합병원 추가·질병)', '종합병원 입원 시 간병인 추가'],
        ['간병인사용 일당(종합병원 추가)', '종합병원 입원 시 간병인 추가 (공통)']
      ],
      'carer:상해': [
        ['간병인사용 일당(상급종합병원 추가·상해)', '상급종합병원 입원 시 간병인 추가'],
        ['간병인사용 일당(상급종합병원 추가)', '상급종합병원 입원 시 간병인 추가 (공통)'],
        ['간병인사용 일당(종합병원 추가·상해)', '종합병원 입원 시 간병인 추가'],
        ['간병인사용 일당(종합병원 추가)', '종합병원 입원 시 간병인 추가 (공통)']
      ],
      hospInj: [['hospGeneral', '종합병원 입원 시 추가'], ['hospIcu', '중환자실 입원 시 추가'], ['1인실 입원일당', '1인실 입원 시 추가'], ['상급병실 입원일당', '2~3인실 입원 시 추가']],
      hospSick: [['hospGeneral', '종합병원 입원 시 추가'], ['hospIcu', '중환자실 입원 시 추가'], ['1인실 입원일당', '1인실 입원 시 추가'], ['상급병실 입원일당', '2~3인실 입원 시 추가']]
    }
    const baseBefore = typeof before === 'number' ? before : 0
    const baseAfter = typeof after === 'number' ? after : 0
    const extras = (EXTRA[row.key] ?? [])
      .map(([k, l]) => {
        const r = g.rows.find((x) => x.key === k || x.label === k)
        if (!r) return null
        const eb = typeof r.before === 'number' ? r.before : 0
        const av = afterValue(r)
        const ea = typeof av === 'number' ? av : 0
        // 상급종합병원 추가분은 일반병원 합계와 헷갈리지 않게 '상급종합 합계'를 함께 적는다
        const totals: string[] = []
        if (eb > 0) totals.push(`지금 ${fmtWonWords(baseBefore + eb)}`)
        if (ea > 0) totals.push(`이후 ${fmtWonWords(baseAfter + ea)}`)
        const label = l.includes('상급종합') && totals.length ? `${l} (상급종합 ${totals.join(' → ')})` : l
        return { label, before: show(r.before), after: show(av) }
      })
      .filter((x): x is { label: string; before: string; after: string } => !!x && Boolean(x.before || x.after))
    return { title: label, explain: explainCoverage({ group: rowGroup(row), before, after }), beforeText: show(before), afterText: show(after), companies, terms: null, extras }
  }, [explainKey, g])
  return (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] shadow-sm sm:p-6">
      {silsonModal ? <SilsonTermsModal entries={silsonModal.entries} initial={silsonModal.initial} onClose={() => setSilsonModal(null)} /> : null}
      {explainData && !silsonModal ? (
        <CoverageExplainModal
          title={explainData.title}
          explain={explainData.explain}
          beforeText={explainData.beforeText}
          afterText={explainData.afterText}
          companies={explainData.companies}
          extras={explainData.extras}
          onTerms={explainData.terms ? () => setSilsonModal({ entries: explainData.terms!, initial: explainData.terms!.length - 1 }) : undefined}
          onClose={() => setExplainKey(null)}
        />
      ) : null}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-[17px] font-extrabold text-[#0e1e3a]">{customerName?.trim() ? `${customerName.trim()} 고객님 보장 비교` : '고객님 보장 비교'}</h3>
        <div className="inline-flex rounded-xl bg-[#f1f5f9] p-1 text-[13px] font-bold" role="tablist" aria-label="보기 고르기">
          {(
            [
              ['all', '전체 보기'],
              ['sum', '합계만 보기']
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={seg === k} onClick={() => setSeg(k)} className={['rounded-lg px-3 py-1 transition', seg === k ? 'bg-white text-[#2272eb] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'].join(' ')}>
              {label}
            </button>
          ))}
        </div>
        {seg === 'all' ? (
          <div className="inline-flex rounded-xl bg-[#f1f5f9] p-1 text-[13px] font-bold" role="tablist" aria-label="표 모양 고르기">
            {(
              [
                ['excel', '엑셀 모드'],
                ['change', '변화 모드']
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={fullMode === k} onClick={() => setFullMode(k)} className={['rounded-lg px-3 py-1 transition', fullMode === k ? 'bg-white text-[#2272eb] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'].join(' ')}>
                {label}
              </button>
            ))}
          </div>
        ) : null}
        <span className="mr-auto text-[12px] font-semibold text-[#64748b]">단위 만원</span>
        <button type="button" onClick={onCompany} className="rounded-xl border border-[#cfe3ff] bg-white px-3.5 py-1.5 text-[13px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]">
          회사별 보기 · 고치기
        </button>
        <button type="button" onClick={onDownload} disabled={busy} className="inline-flex items-center gap-1 rounded-xl bg-[#2272eb] px-3.5 py-1.5 text-[13px] font-bold text-white hover:bg-[#1b64da] disabled:opacity-60">
          <Download className="h-4 w-4" /> {busy ? '만드는 중…' : '엑셀 받기'}
        </button>
      </div>
      {err ? <p className="mb-2 text-[12px] font-semibold text-[#be123c]">{err}</p> : null}



      {seg !== 'sum' ? (
        <FullView g={g} onStatus={onStatus} onExplain={setExplainKey} mode={fullMode} />
      ) : (
        // 넓은 모니터에서 담보 이름과 숫자가 멀리 떨어지지 않게 — 읽기 좋은 폭으로 묶어 가운데에 둔다
        <div className="mx-auto w-full max-w-[780px]">

      {/* 표 — 가로 줄만, 색 칸·그림 없이 */}
      <div className="-mx-1 overflow-x-auto px-1">
        <table data-no-stack className={`w-full table-fixed border-collapse text-[#0e1e3a] ${phone ? '' : 'min-w-[600px]'}`}>
          <colgroup>
            {phone ? null : <col style={{ width: 92 }} />}
            <col />
            <col style={{ width: phone ? 96 : 136 }} />
            <col style={{ width: phone ? 104 : 136 }} />
            {phone ? null : <col style={{ width: 128 }} />}
          </colgroup>
          <thead>
            <tr className="bg-[#f8fafc] text-[12.5px] font-semibold text-[#64748b]">
              {phone ? null : <th className="rounded-l-xl border-b border-[#cbd5e1] px-4 py-2.5 text-left font-semibold">구분</th>}
              <th className={`border-b border-[#cbd5e1] py-2.5 text-left font-semibold ${phone ? 'rounded-l-xl px-2' : 'px-3'}`}>담보</th>
              <th className="border-b border-[#cbd5e1] px-3 py-2.5 text-right font-semibold">현재</th>
              <th className="border-b border-[#cbd5e1] px-3 py-2.5 text-right font-semibold">변경 후</th>
              {phone ? null : <th className="rounded-r-xl border-b border-[#cbd5e1] px-4 py-2.5 text-right font-semibold">변화</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const gm = SIMPLE_GROUPS[r.group] ?? SIMPLE_GROUPS['기타']
              const first = !seen.has(r.group)
              seen.add(r.group)
              const hasB = isVal(r.before)
              const hasA = isVal(r.after)
              const up = r.change.kind === 'up' || r.change.kind === 'new'
              const LINE = 'border-b border-[#e2e8f0]'
              const badge = (kind: string, text: string, tag?: string): JSX.Element | null =>
                kind === 'up' || kind === 'new' ? (
                  <span className="inline-block whitespace-nowrap rounded-lg bg-[#ecfdf5] px-2 py-1 text-[12.5px] font-bold tabular-nums text-[#047857]">
                    {kind === 'new' ? '신규' : `↑ +${text}${/\d$/.test(text) ? '만원' : text ? '원' : ''}`}
                    {tag ? ` ${tag}` : ''}
                  </span>
                ) : null
              return (
                <tr key={r.key} onClick={r.pair ? undefined : () => setExplainKey(r.key)} title={r.pair ? undefined : '눌러서 자세히 보기'} className={r.pair ? undefined : 'cursor-pointer hover:bg-[#f8fafc]'}>
                  {first && !phone ? (
                    <td rowSpan={span.get(r.group)} className={`${LINE} break-keep px-4 py-2.5 align-top text-[13.5px] font-bold text-[#334155]`}>
                      {gm.name}
                    </td>
                  ) : null}
                  <td className={`${LINE} break-keep py-2.5 text-[14px] font-medium ${phone ? 'px-2' : 'px-3'}`}>{r.label}</td>
                  {r.pair ? (
                    <>
                      <td className={`${LINE} px-3 py-1.5`}>
                        <PairCells v={r.pair.before} tone="before" notes={pairExtraNotes(r, 'before')} />
                      </td>
                      <td className={`${LINE} px-3 py-1.5`}>
                        <PairCells v={r.pair.after} tone="after" up={r.pair.change.map((c) => c.kind === 'up' || c.kind === 'new')} notes={pairExtraNotes(r, 'after')} />
                      </td>
                      {phone ? null : <td className={`${LINE} px-4 py-1.5 text-right`}>
                        {r.pair.change.some((c) => c.kind === 'up' || c.kind === 'new') ? (
                          <span className="inline-block whitespace-nowrap rounded-lg bg-[#ecfdf5] px-2 py-1 text-[12.5px] font-bold text-[#047857]">
                            ↑ {r.pair.change.map((c, i) => (c.kind === 'up' || c.kind === 'new' ? (i ? '상해' : '질병') : '')).filter(Boolean).join('·')}
                          </span>
                        ) : null}
                      </td>}
                    </>
                  ) : (
                    <>
                      <td className={`${LINE} px-3 py-2.5 text-right text-[14px] tabular-nums ${hasB ? 'font-medium text-[#334155]' : 'text-[#94a3b8]'}`}>
                        {hasB && r.key === 'silson' ? (
                          <button type="button" onClick={() => setExplainKey(r.key)} title="눌러서 가입 당시 약관(보장·면책) 보기" className="text-right font-medium text-[#334155] underline decoration-dotted underline-offset-2">
                            {fmtWonWords(r.before)} ⓘ
                          </button>
                        ) : hasB ? fmtWonWords(r.before) : '없음'}
                      </td>
                      <td className={`${LINE} px-3 py-2.5 text-right text-[14px] tabular-nums ${up ? 'font-bold text-[#059669]' : hasA || r.change.kind === 'keep' ? 'font-medium text-[#0e1e3a]' : 'text-[#94a3b8]'}`}>
                        {hasA && r.key === 'silson' ? (
                          <button type="button" onClick={() => setExplainKey(r.key)} title="눌러서 가입 당시 약관(보장·면책) 보기" className={`text-right underline decoration-dotted underline-offset-2 ${up ? 'font-bold text-[#059669]' : 'font-medium text-[#0e1e3a]'}`}>
                            {fmtWonWords(r.after)} ⓘ
                          </button>
                        ) : hasA ? fmtWonWords(r.after) : r.change.kind === 'keep' ? '기존 유지' : '없음'}
                      </td>
                      {phone ? null : <td className={`${LINE} px-4 py-2 text-right`}>{badge(r.change.kind, r.change.text.replace(/^\+/, ''))}</td>}
                    </>
                  )}
                </tr>
              )
            })}
            <tr className="text-[14.5px] font-extrabold">
              <td colSpan={phone ? 1 : 2} className={phone ? 'px-2 py-3' : 'px-4 py-3'}>
                월 보험료
              </td>
              <td className={`whitespace-nowrap py-3 text-right tabular-nums text-[#334155] ${phone ? 'px-1.5 text-[13px]' : 'px-3'}`}>{won(g.beforePremium)}</td>
              <td className={`whitespace-nowrap py-3 text-right tabular-nums ${phone ? 'px-1.5 text-[13px]' : 'px-3'} ${diff < 0 ? 'text-[#059669]' : 'text-[#0e1e3a]'}`}>{won(after)}</td>
              {phone ? null : <td className="px-4 py-3 text-right">
                {diff ? (
                  <span className={`inline-block whitespace-nowrap rounded-lg px-2 py-1 text-[12.5px] font-bold tabular-nums ${diff < 0 ? 'bg-[#ecfdf5] text-[#047857]' : 'bg-[#ffe4e6] text-[#be123c]'}`}>
                    {diff < 0 ? '↓ −' : '↑ +'}
                    {won(Math.abs(diff))}
                  </span>
                ) : null}
              </td>}
            </tr>
          </tbody>
        </table>
      </div>
        </div>
      )}
      <p className="mt-2 text-[11.5px] text-[#64748b]">숫자를 고치거나 증권을 넣고 빼려면 [회사별 보기 · 고치기]를 누르세요. 비어 있는 담보는 여기서 빠집니다.</p>
    </div>
  )
}

const FULL_MODE_KEY = 'sj_ba_full_mode'
type FullMode = 'excel' | 'change'
function loadFullMode(): FullMode {
  try {
    return localStorage.getItem(FULL_MODE_KEY) === 'change' ? 'change' : 'excel'
  } catch {
    return 'excel'
  }
}

/**
 * 전체 보기 — 이전 보험(회사별) · 이전 합계 · 이후 합계 · 이후 보험(회사별)을 한 표에.
 * 엑셀 모드(칸 테두리 + 분홍·초록 합계 칸)와 변화 모드(가운데 변화 칸, 합계만 진하게) 중에 고른다.
 */
/** 기존 보험 칸 표시 — 유지·해지·납입완료(완납) */
type PlanMark = 'keep' | 'cancel' | 'paid'

function FullView({ g, onStatus, onExplain, mode }: { g: CoverageGrid; onStatus: (id: string, st: PlanMark) => void; onExplain: (key: string) => void; mode: FullMode }): JSX.Element {
  // 폰에서는 옆으로 밀지 않아도 보이는 간단한 표가 기본 — 회사별 칸은 [회사별 표로 보기]로 연다
  const phone = useIsMobile()
  const [wide, setWide] = useState(false)
  const tb = buildSideTable(g, 'before')
  const ta = buildSideTable(g, 'after')
  const bMap = new Map(tb.rows.map((r) => [r.key, r]))
  const aMap = new Map(ta.rows.map((r) => [r.key, r]))
  const rows = g.rows.filter((r) => bMap.has(r.key) || aMap.has(r.key)).map((r) => ({ key: r.key, b: bMap.get(r.key), a: aMap.get(r.key) }))
  if (rows.length === 0) return <p className="rounded-2xl bg-[#f8fafc] px-4 py-8 text-center text-[14px] font-semibold text-[#64748b]">보여 줄 보장이 없습니다. [증권 올리기]에서 증권을 올려 주세요.</p>
  const groupOf = (x: (typeof rows)[number]): string => (x.b ?? x.a)!.group
  const span = new Map<string, number>()
  rows.forEach((x) => span.set(groupOf(x), (span.get(groupOf(x)) ?? 0) + 1))
  const seen = new Set<string>()
  const excel = mode === 'excel'
  // 칸 너비는 글자에 맞춰 좁게 — 표는 화면을 꽉 채우지 않고 필요한 만큼만
  const W = 78
  const W_GROUP = 70
  const W_LABEL = 138
  const W_TOTAL = 90
  const W_CHANGE = 92
  const width = W_GROUP + W_LABEL + (tb.plans.length + ta.plans.length) * W + W_TOTAL * 2 + (excel ? 0 : 48)
  const dash = <span className="text-[#94a3b8]">–</span>
  const val = (v: GridValue | undefined): JSX.Element => (v != null && isVal(v) ? <>{fmtGrid(v)}</> : dash)
  const won = (n: number): JSX.Element => (n ? <>{n.toLocaleString('ko-KR')}원</> : dash)
  const num = (v: GridValue): number => (typeof v === 'number' && v > 0 ? v : 0)
  const chip = (text: string): JSX.Element => <span className="ml-1.5 inline-block whitespace-nowrap rounded-md bg-[#059669] px-1 py-px text-[11.5px] font-extrabold tabular-nums text-white">{text}</span>
  // 간병인 사용일당 줄 밑에 상급종합병원 입원 시 금액(기본 합계 + 추가분)을 작게 보여 준다
  const extraNote = (key: string, which: 'before' | 'after', base: GridValue): JSX.Element | null => {
    const side = key === 'carer:질병' ? '질병' : key === 'carer:상해' ? '상해' : null
    if (!side) return null
    const note = carerExtraNote(g, side, which, base)
    return note ? (
      <div className="whitespace-nowrap text-[10.5px] font-bold leading-tight text-[#075985]" title="상급종합병원에 입원하면 받는 금액 (일반병원 합계 + 추가분)">
        {note}
      </div>
    ) : null
  }

  // 칸 모양 — 엑셀 모드는 칸마다 얇은 테두리, 변화 모드는 가로 줄만. 색은 두 모드 같음(밝은 머리 · 이전 회색 · 이후 연초록)
  const LINE = 'border-[#cbd5e1]'
  const BOX = excel ? `border ${LINE}` : ''
  const TH = `${excel ? BOX : `border-b ${LINE}`} bg-[#e2e8f0] px-2 py-1.5 text-[12.5px] font-extrabold text-[#0e1e3a]`
  const TD_BASE = 'overflow-hidden text-ellipsis whitespace-nowrap px-2 py-1.5 text-right text-[13.5px] tabular-nums'
  const tdPlan = `${TD_BASE} ${BOX} font-semibold text-[#1e293b]`
  const B_BG = 'bg-[#e2e8f0]'
  const A_BG = 'bg-[#d1fae5]'
  const tdBefore = `${TD_BASE} ${BOX} ${B_BG} !text-[14.5px] font-extrabold text-[#0e1e3a]`
  const tdAfter = (up: boolean): string => `${TD_BASE} ${BOX} ${A_BG} !text-[14.5px] font-extrabold ${up ? 'text-[#065f46]' : 'text-[#0e1e3a]'}`
  const rowLine = (first: boolean): string => (excel ? '' : first ? 'border-t-2 border-[#94a3b8]' : `border-t ${LINE}`)
  const chipBtn = (p: GridPlan, st: PlanMark, light = !excel): JSX.Element => {
    const on = st === 'paid' ? !!p.paidUp : p.status === st
    const onCls = st === 'keep' ? 'border-[#059669] bg-[#059669] text-white' : st === 'paid' ? 'border-[#475569] bg-[#475569] text-white' : 'border-[#be123c] bg-[#be123c] text-white'
    const offCls = 'border-[#cbd5e1] bg-white text-[#64748b] hover:border-[#64748b]'
    void light
    return (
      <button type="button" aria-pressed={on} onClick={() => onStatus(p.id, st)} title={st === 'keep' ? '이 보험을 그대로 유지 — 이후 보험에도 들어갑니다' : st === 'paid' ? '납입이 끝난 보험 — 월 보험료 합계에서 뺍니다' : '해지할 보험으로 표시 — 아래에 연락처가 나옵니다'} className={`whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-bold leading-none ${on ? onCls : offCls}`}>
        {st === 'keep' ? '유지' : st === 'paid' ? '완납' : '해지'}
      </button>
    )
  }
  const planTh = (p: GridPlan, i: number, fallback: string, before: boolean): JSX.Element => (
    <th key={p.id} className={`${TH} text-right align-bottom`}>
      {before ? (
        <div className="mb-1 flex flex-wrap justify-end gap-1">
          {chipBtn(p, 'keep')}
          {chipBtn(p, 'cancel')}
          {chipBtn(p, 'paid')}
        </div>
      ) : p.kept ? (
        <div className="mb-1 flex justify-end">
          <span className="whitespace-nowrap rounded border border-[#059669] bg-[#059669] px-1.5 py-0.5 text-[11px] font-bold leading-none text-white">유지</span>
        </div>
      ) : null}
      <div className={`truncate ${before && p.status === 'cancel' ? 'line-through opacity-70' : ''}`} title={[p.label, p.product].filter(Boolean).join(' · ')}>
        {p.label || `${fallback} ${i + 1}`}
      </div>
    </th>
  )
  const cancelled = tb.plans.filter((p) => p.status === 'cancel')
  const premDiff = ta.premium - tb.premium
  if (phone && !wide) {
    const seenP = new Set<string>()
    return (
      <div>
        <div className="mb-3 flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[#64748b]">단위 만원 · 합계 기준</span>
          <button type="button" onClick={() => setWide(true)} className="rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1 text-[12.5px] font-bold text-[#0e1e3a]">
            회사별 표로 보기
          </button>
        </div>
        {tb.plans.length ? (
          <div className="mb-3 rounded-xl bg-[#f8fafc] p-2.5">
            <div className="mb-1.5 text-[12px] font-bold text-[#64748b]">지금 가입한 보험 — 유지할지 해지할지 고르세요</div>
            <div className="space-y-1.5">
              {tb.plans.map((p, i) => (
                <div key={p.id} className="flex items-center gap-2">
                  <div className={`min-w-0 flex-1 truncate text-[13.5px] font-bold text-[#0e1e3a] ${p.status === 'cancel' ? 'line-through opacity-60' : ''}`}>{p.label || `이전 보험 ${i + 1}`}</div>
                  {p.paidUp ? <div className="shrink-0 text-[12px] font-bold text-[#475569]">납입완료</div> : p.premium ? <div className="shrink-0 text-[12px] font-semibold tabular-nums text-[#64748b]">{p.premium.toLocaleString('ko-KR')}원</div> : null}
                  <div className="flex shrink-0 gap-1">
                    {chipBtn(p, 'keep', true)}
                    {chipBtn(p, 'cancel', true)}
                    {chipBtn(p, 'paid', true)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <table data-no-stack className="w-full table-fixed border-collapse text-[#0e1e3a]">
          <colgroup>
            <col />
            <col style={{ width: 76 }} />
            <col style={{ width: 92 }} />
          </colgroup>
          <thead>
            <tr className="text-[12px] font-bold text-[#64748b]">
              <th className="border-b-2 border-[#0e1e3a] px-1.5 py-2 text-left">담보</th>
              <th className="border-b-2 border-[#0e1e3a] px-1.5 py-2 text-right">지금</th>
              <th className="border-b-2 border-[#0e1e3a] px-1.5 py-2 text-right">바꾼 뒤</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => {
              const grp = groupOf(x)
              const first = !seenP.has(grp)
              seenP.add(grp)
              const bt = x.b?.total ?? null
              const at = x.a?.total ?? null
              const diff = num(at) - num(bt)
              const up = isVal(at) && (!isVal(bt) || diff > 0)
              const cell = (v: GridValue): JSX.Element => {
                if (!isVal(v)) return x.key === 'waiver' ? <span className="text-[#94a3b8]">없음</span> : dash
                if (x.key === 'silson' && typeof v === 'string' && v.includes(' · ')) return <>{v.split(' · ')[0]}</>
                return <>{fmtGrid(v)}</>
              }
              return (
                <Fragment key={x.key}>
                  {first ? (
                    <tr>
                      <td colSpan={3} className="bg-[#f1f5f9] px-1.5 py-1 text-[12.5px] font-extrabold text-[#334155]">
                        {(SIMPLE_GROUPS[grp] ?? SIMPLE_GROUPS['기타']).name}
                      </td>
                    </tr>
                  ) : null}
                  <tr onClick={() => onExplain(x.key)} className="cursor-pointer border-b border-[#e2e8f0] active:bg-[#f8fafc]">
                    <td className="break-keep px-1.5 py-2 text-[13.5px] font-bold leading-snug">{(x.b ?? x.a)!.label}</td>
                    <td className="px-1.5 py-2 text-right text-[13.5px] font-medium tabular-nums text-[#334155]">
                      {cell(bt)}
                      {extraNote(x.key, 'before', bt)}
                    </td>
                    <td className={`px-1.5 py-2 text-right text-[14px] font-extrabold tabular-nums ${up ? 'text-[#059669]' : 'text-[#0e1e3a]'}`}>
                      {cell(at)}
                      {extraNote(x.key, 'after', at)}
                      {up ? <div className="text-[11px] font-bold">{diff > 0 && isVal(bt) ? `+${fmtGrid(diff)}` : '신규'}</div> : null}
                    </td>
                  </tr>
                </Fragment>
              )
            })}
            <tr className="border-t-2 border-[#0e1e3a] font-extrabold">
              <td className="px-1.5 py-2.5 text-[13.5px]">월 보험료</td>
              <td className="whitespace-nowrap px-1 py-2.5 text-right text-[12px] tabular-nums">{won(tb.premium)}</td>
              <td className={`whitespace-nowrap px-1 py-2.5 text-right text-[12.5px] tabular-nums ${premDiff < 0 ? 'text-[#059669]' : ''}`}>{won(ta.premium)}</td>
            </tr>
          </tbody>
        </table>
        <p className="mt-2 text-[11.5px] font-semibold text-[#64748b]">담보 줄을 누르면 회사별 금액과 바꾼 뒤 좋아지는 점이 뜹니다.</p>
        {cancelled.length ? <CancelList plans={cancelled} /> : null}
      </div>
    )
  }
  return (
    <div>
      {phone ? (
        <div className="mb-2 flex justify-end">
          <button type="button" onClick={() => setWide(false)} className="rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1 text-[12.5px] font-bold text-[#0e1e3a]">
            한눈에 보기
          </button>
        </div>
      ) : null}
      <div className="overflow-x-auto rounded-[18px] border border-[#94a3b8]">
        <table data-no-stack className="w-full table-fixed border-collapse text-[#0e1e3a]" style={{ minWidth: width }}>
          <colgroup>
            <col style={{ width: W_GROUP }} />
            <col style={{ width: W_LABEL }} />
            {tb.plans.map((p) => (
              <col key={p.id} style={{ width: W }} />
            ))}
            <col style={{ width: W_TOTAL }} />
            <col style={{ width: excel ? W_TOTAL : W_TOTAL + 48 }} />
            {ta.plans.map((p) => (
              <col key={p.id} style={{ width: W }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th rowSpan={2} colSpan={2} className={`${TH} text-left align-middle`}>구분 / 보장 담보</th>
              {tb.plans.length ? <th colSpan={tb.plans.length} className={`${TH} text-center`}>기존 보험</th> : null}
              <th rowSpan={2} className={`${TH} !bg-[#cbd5e1] text-right align-middle !text-[#0e1e3a]`}>이전 합계</th>
              <th rowSpan={2} className={`${TH} !bg-[#a7f3d0] text-right align-middle !text-[#064e3b]`}>이후 합계</th>
              {ta.plans.length ? <th colSpan={ta.plans.length} className={`${TH} text-center`}>변경 후</th> : null}
            </tr>
            <tr>
              {tb.plans.map((p, i) => planTh(p, i, '이전 보험', true))}
              {ta.plans.map((p, i) => planTh(p, i, '이후 보험', false))}
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => {
              const grp = groupOf(x)
              const first = !seen.has(grp)
              seen.add(grp)
              const bt = x.b?.total ?? null
              const at = x.a?.total ?? null
              const diff = num(at) - num(bt)
              const up = isVal(at) && (!isVal(bt) || diff > 0)
              // 납입면제 줄은 있음/없음으로만
              const cv = (v: GridValue | undefined): JSX.Element => {
                if (x.key === 'waiver' && !(v != null && isVal(v))) return <span className="text-[#94a3b8]">없음</span>
                // 실비는 칸이 좁아도 다 보이게 두 줄로 — '2세대' / '2015.03.02'
                if (x.key === 'silson' && typeof v === 'string' && v.includes(' · ')) {
                  const [gen, date] = v.split(' · ')
                  return (
                    <span title={v}>
                      <span className="block">{gen}</span>
                      <span className="block text-[11px] font-semibold opacity-80">{date.replace(/\s*가입$/, '')}</span>
                    </span>
                  )
                }
                return val(v)
              }
              return (
                <tr key={x.key} onClick={() => onExplain(x.key)} title="눌러서 자세히 보기" className={`${rowLine(first)} cursor-pointer hover:brightness-95 [&>td]:transition`}>
                  {first ? (
                    <td rowSpan={span.get(grp)} className={`${BOX} break-keep px-2 py-2 text-center align-middle`}>
                      <span className="inline-block rounded-full bg-[#e2e8f0] px-2 py-0.5 text-[12.5px] font-extrabold text-[#0e1e3a]">{(SIMPLE_GROUPS[grp] ?? SIMPLE_GROUPS['기타']).name}</span>
                    </td>
                  ) : null}
                  <td className={`${BOX} break-keep px-2 py-1.5 text-[13.5px] font-bold leading-tight`}>
                    <span className="underline decoration-[#94a3b8] decoration-dotted underline-offset-4">{(x.b ?? x.a)!.label}</span>
                  </td>
                  {tb.plans.map((p, i) => (
                    <td key={p.id} className={tdPlan}>
                      {cv(x.b?.values[i])}
                    </td>
                  ))}
                  <td className={tdBefore}>
                    {cv(bt)}
                    {extraNote(x.key, 'before', bt)}
                  </td>
                  <td className={tdAfter(up)}>
                    {cv(at)}
                    {excel ? null : up && diff > 0 ? chip(`+${fmtGrid(diff)}`) : up ? chip('신규') : null}
                    {extraNote(x.key, 'after', at)}
                  </td>
                  {ta.plans.map((p, i) => (
                    <td key={p.id} className={tdPlan}>
                      {cv(x.a?.values[i])}
                    </td>
                  ))}
                </tr>
              )
            })}
            <tr className={`bg-[#f1f5f9] font-extrabold ${excel ? '' : 'border-t-2 border-[#94a3b8]'}`}>
              <td colSpan={2} className={`${BOX} px-2 py-1.5 text-[13px]`}>
                월 보험료
              </td>
              {tb.plans.map((p) => (
                <td key={p.id} className={`${TD_BASE} ${BOX} text-[13px]`}>
                  {p.paidUp ? <span className="text-[12px] font-bold text-[#475569]">납입완료</span> : won(p.premium)}
                </td>
              ))}
              <td className={`${TD_BASE} ${BOX} ${B_BG} text-[13.5px]`}>{won(tb.premium)}</td>
              <td className={`${TD_BASE} ${BOX} ${A_BG} text-[13.5px] ${premDiff < 0 ? 'text-[#047857]' : ''}`}>
                {won(ta.premium)}
                {!excel && premDiff < 0 ? chip(`−${Math.abs(premDiff).toLocaleString('ko-KR')}원`) : null}
              </td>
              {ta.plans.map((p) => (
                <td key={p.id} className={`${TD_BASE} ${BOX} text-[13px]`}>
                  {p.paidUp ? <span className="text-[12px] font-bold text-[#475569]">납입완료</span> : won(p.premium)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11.5px] font-semibold text-[#64748b]">담보 줄을 누르면 바꾼 뒤 좋아지는 점이 뜹니다. 기존 보험 이름 위의 [유지]를 누르면 이후 보험에 그대로 들어가고, [해지]를 누르면 아래에 해지할 보험과 연락처가 나옵니다.</p>
      {cancelled.length ? <CancelList plans={cancelled} /> : null}
    </div>
  )
}

/** 해지할 보험 — 보험사 콜센터 번호와 앱에 등록된 팩스번호 */
function CancelList({ plans }: { plans: GridPlan[] }): JSX.Element {
  const [faxes, setFaxes] = useState<InsurerFax[]>([])
  useEffect(() => {
    let alive = true
    listInsurerFax()
      .then((r) => alive && setFaxes(r.items))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  const names = INSURER_LINKS.map((l) => l.name)
  const total = plans.reduce((s, p) => s + (p.premium || 0), 0)
  return (
    <div className="mt-4 rounded-2xl border border-[#fecdd3] bg-[#fff1f2] p-3.5 text-[#0e1e3a] sm:p-4">
      <div className="mb-2.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h4 className="text-[15px] font-extrabold text-[#be123c]">해지할 보험 {plans.length}건</h4>
        {total > 0 ? <span className="text-[13px] font-bold text-[#334155]">해지하면 매달 {total.toLocaleString('ko-KR')}원이 줄어듭니다</span> : null}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {plans.map((p) => {
          const link = INSURER_LINKS[matchInsurerIndex(p.label, names)]
          const fax = faxes[matchInsurerIndex(p.label, faxes.map((f) => f.insurer))]
          return (
            <div key={p.id} className="rounded-xl border border-[#e2e8f0] bg-white p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[14.5px] font-extrabold">{p.label || '보험사 미상'}</div>
                  {p.product ? <div className="truncate text-[12px] font-medium text-[#64748b]">{p.product}</div> : null}
                </div>
                {p.premium ? <div className="shrink-0 text-[13px] font-bold tabular-nums text-[#334155]">월 {p.premium.toLocaleString('ko-KR')}원</div> : null}
              </div>
              <dl className="mt-2 grid grid-cols-[52px_1fr] gap-x-2 gap-y-1 text-[13px]">
                <dt className="font-semibold text-[#64748b]">콜센터</dt>
                <dd className="font-bold tabular-nums">
                  {link ? (
                    <a href={`tel:${link.csPhone.replace(/[^0-9]/g, '')}`} className="text-[#1d4ed8] underline underline-offset-2">
                      {link.csPhone}
                    </a>
                  ) : (
                    <span className="font-medium text-[#94a3b8]">등록된 번호 없음</span>
                  )}
                </dd>
                <dt className="font-semibold text-[#64748b]">팩스</dt>
                <dd className="font-bold tabular-nums">
                  {fax ? (
                    <>
                      {fax.fax}
                      {fax.label ? <span className="ml-1 text-[11.5px] font-medium text-[#64748b]">({fax.label})</span> : null}
                    </>
                  ) : (
                    <span className="font-medium text-[#94a3b8]">등록된 번호 없음 — 콜센터에 해지 팩스번호를 물어보세요</span>
                  )}
                </dd>
                {link?.ars ? (
                  <>
                    <dt className="font-semibold text-[#64748b]">ARS</dt>
                    <dd className="break-keep text-[12px] font-medium leading-snug text-[#475569]">{link.ars}</dd>
                  </>
                ) : null}
              </dl>
            </div>
          )
        })}
      </div>
      <p className="mt-2 text-[11.5px] font-medium text-[#64748b]">팩스는 보험금 청구용으로 앱에 등록해 둔 번호입니다. 해지 접수용 번호는 보험사마다 다를 수 있으니 콜센터에서 한 번 확인하세요.</p>
    </div>
  )
}

/** 수술비 1~5종·간병인 사용일당·통합간호간병 — 한 칸 안에 질병 | 상해 가로로 */
function PairCells({ v, tone, up, notes }: { v: [GridValue, GridValue]; tone: 'before' | 'after'; up?: boolean[]; notes?: [string | null, string | null] }): JSX.Element {
  return (
    <div className="flex justify-end gap-3 text-right">
      {v.map((x, i) => (
        <div key={i}>
          <div className="text-[10.5px] font-semibold text-[#94a3b8]">{i ? '상해' : '질병'}</div>
          <div className={`text-[13.5px] tabular-nums ${!isVal(x) ? 'text-[#94a3b8]' : up?.[i] ? 'font-bold text-[#059669]' : tone === 'after' ? 'font-medium text-[#0e1e3a]' : 'font-medium text-[#334155]'}`}>{isVal(x) ? fmtWonWords(x) : '없음'}</div>
          {notes?.[i] ? (
            <div className="whitespace-nowrap text-[10.5px] font-bold leading-tight text-[#075985]" title="상급종합병원에 입원하면 받는 금액 (일반병원 합계 + 추가분)">
              {notes[i]}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
}
