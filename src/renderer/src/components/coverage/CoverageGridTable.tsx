import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Plus, Undo2, X } from 'lucide-react'
import type { Comparison, CoverageCategory } from '@renderer/services/commercial/beforeAfterCoverageService'
import { COVERAGE_CATEGORIES } from '@renderer/services/commercial/beforeAfterCoverageService'
import {
  EMPTY_EDITS,
  afterValue,
  applyEdits,
  buildGrid,
  changeOf,
  exportGridXlsx,
  fmtGrid,
  gridPremiumAfter,
  parseGridInput,
  parseWon,
  rowGroup,
  type GridEdits,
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

const KIND_CHIP: Record<string, string> = { 생명: 'bg-[#ede9fe] text-[#5b21b6]', 손해: 'bg-[#e0f2fe] text-[#075985]' }
/** 칸이 좁으니 회사 이름은 짧게 — 'DB손해보험'→'DB', '메리츠화재'→'메리츠' (생명/손해는 아래 칩으로) */
const shortInsurer = (name: string): string => name.replace(/손해보험|화재해상보험|화재해상|화재보험|화재|해상보험|해상|손보/g, '').replace(/생명보험/g, '생명').trim() || name
const TD = 'border border-[#a3acb9] px-1.5 py-1 text-[12px] whitespace-nowrap overflow-hidden text-ellipsis'

/** 칸 하나 — 엑셀처럼 눌러서 바로 입력. 엔터/↓ 아래 칸, ↑ 위 칸. */
function EditCell({ value, onCommit, col, row, money }: { value: GridValue | number; onCommit: (raw: string) => void; col: string; row: number; money?: boolean }): JSX.Element {
  const shown = money ? (typeof value === 'number' && value > 0 ? value.toLocaleString('ko-KR') : '') : fmtGrid(value as GridValue)
  const [draft, setDraft] = useState<string | null>(null)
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
      onFocus={(e) => {
        setDraft(shown)
        e.currentTarget.select()
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft != null && draft !== shown) onCommit(draft)
        setDraft(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault()
          move(e.currentTarget, 1)
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          move(e.currentTarget, -1)
        } else if (e.key === 'Escape') {
          setDraft(null)
          e.currentTarget.blur()
        }
      }}
      inputMode={money ? 'numeric' : 'text'}
      size={7}
      className="w-full min-w-0 bg-transparent px-1 py-0.5 text-right text-[12px] text-[#1e293b] outline-none focus:bg-white focus:outline focus:outline-2 focus:outline-[#217346]"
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

  const update = (fn: (e: GridEdits) => GridEdits): void => {
    setEdits((prev) => {
      history.current = [...history.current.slice(-30), prev]
      const next = fn(prev)
      saveEdits(docsKey, next)
      return next
    })
  }
  const undo = (): void => {
    const prev = history.current.pop()
    if (!prev) return
    saveEdits(docsKey, prev)
    setEdits(prev)
  }

  const g = useMemo(() => applyEdits(base, edits), [base, edits])
  const after = gridPremiumAfter(g)
  const diff = after - g.beforePremium

  const setCell = (rowKey: string, planId: string, raw: string): void => update((e) => ({ ...e, cells: { ...e.cells, [`${rowKey}|${planId}`]: parseGridInput(raw) } }))
  const setPremium = (planId: string, raw: string): void => update((e) => ({ ...e, premiums: { ...e.premiums, [planId]: parseWon(raw) } }))
  const addPlan = (): void =>
    update((e) => ({ ...e, extraPlans: [...e.extraPlans, { id: `x-${Date.now()}`, label: `새 증권 ${e.extraPlans.length + 1}`, kind: '' }] }))
  const removePlan = (id: string, manual?: boolean): void => {
    if (manual) update((e) => ({ ...e, extraPlans: e.extraPlans.filter((p) => p.id !== id) }))
    else onRemovePlan?.(id)
  }
  const renamePlan = (id: string, label: string): void => update((e) => ({ ...e, extraPlans: e.extraPlans.map((p) => (p.id === id ? { ...p, label: label.slice(0, 20) } : p)) }))
  const setPlanKind = (id: string, kind: '생명' | '손해' | ''): void => update((e) => ({ ...e, extraPlans: e.extraPlans.map((p) => (p.id === id ? { ...p, kind } : p)) }))
  const [newCat, setNewCat] = useState<CoverageCategory>('기타')
  const addRow = (): void => update((e) => ({ ...e, addedRows: [...e.addedRows, { key: `m-${Date.now()}`, category: newCat, label: '새 담보' }] }))
  const removeRow = (key: string): void => update((e) => ({ ...e, removedRows: [...e.removedRows, key] }))
  const renameRow = (key: string, label: string): void => update((e) => ({ ...e, labels: { ...e.labels, [key]: label.slice(0, 30) } }))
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

  // 분야별 줄 수 (분야 칸 합치기)
  const span = new Map<string, number>()
  g.rows.forEach((r) => span.set(rowGroup(r), (span.get(rowGroup(r)) ?? 0) + 1))
  const seen = new Set<string>()
  const edited = Object.keys(edits.cells).length + Object.keys(edits.premiums).length + edits.addedRows.length + edits.removedRows.length + edits.extraPlans.length > 0

  return (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a] shadow-sm sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-end gap-1.5">
        {edited ? (
          <button type="button" onClick={resetAll} className="mr-auto text-[11px] font-semibold text-[#64748b] underline-offset-2 hover:underline">
            고친 내용 모두 지우기
          </button>
        ) : (
          <span className="mr-auto text-[11px] text-[#64748b]">흰 칸(내가 넣은 증권)을 눌러 바로 고치세요 · 엔터·↑↓로 이동</span>
        )}
        <button type="button" onClick={undo} disabled={history.current.length === 0} className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12px] font-bold text-[#334155] disabled:opacity-40">
          <Undo2 className="h-3.5 w-3.5" /> 되돌리기
        </button>
        <span className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white pl-1.5 text-[12px] font-bold text-[#334155]">
          <select value={newCat} onChange={(e) => setNewCat(e.target.value as CoverageCategory)} className="bg-transparent py-1.5 text-[12px] text-[#334155] outline-none" aria-label="추가할 담보 분야">
            {COVERAGE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button type="button" onClick={addRow} className="inline-flex items-center gap-1 border-l border-[#cbd5e1] px-2.5 py-1.5">
            <Plus className="h-3.5 w-3.5" /> 담보 줄 추가
          </button>
        </span>
        <button type="button" onClick={() => void download()} disabled={busy} className="inline-flex items-center gap-1 rounded-lg bg-[#217346] px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-60">
          <Download className="h-3.5 w-3.5" /> {busy ? '만드는 중…' : '엑셀 받기 (이 모양 그대로)'}
        </button>
      </div>
      {err ? <p className="mb-2 text-[12px] font-semibold text-[#be123c]">{err}</p> : null}

      <div className="-mx-1 overflow-x-auto px-1 pb-1">
        <div className="min-w-[720px]">
          <div className="border-2 border-[#0e1e3a] py-2 text-center text-[15px] font-extrabold tracking-[0.4em] text-[#0e1e3a]">보장분석표</div>
          <div className="-mb-px border border-t-0 border-[#a3acb9] px-2 py-1 text-[11px] text-[#334155]">
            고객 {customerName || '고객'} · 단위 만원 · 월 보험료 <s className="text-[#64748b]">{g.beforePremium.toLocaleString('ko-KR')}</s> → <b className="text-[#0e1e3a]">{after.toLocaleString('ko-KR')}원</b>{' '}
            {diff !== 0 ? (
              <span className={['ml-1 px-1.5 font-bold', diff < 0 ? 'bg-[#059669] text-white' : 'bg-[#ffe4e6] text-[#be123c]'].join(' ')}>
                매달 {Math.abs(diff).toLocaleString('ko-KR')}원 {diff < 0 ? '절약' : '증가'}
              </span>
            ) : null}
          </div>
          <table data-no-stack className="w-full table-fixed border-collapse text-[#0e1e3a]">
            {/* 한 화면에 가로로 다 보이게 — 고정 칸 폭 + 나머지는 담보·증권 칸이 나눠 씀 */}
            <colgroup>
              <col style={{ width: 78 }} />
              <col style={{ width: g.plans.length >= 5 ? 140 : '20%' }} />
              <col style={{ width: 80 }} />
              <col style={{ width: 80 }} />
              <col style={{ width: 108 }} />
              {g.plans.map((p) => (
                <col key={p.id} />
              ))}
              <col style={{ width: 40 }} />
            </colgroup>
            <thead>
              <tr>
                <th rowSpan={2} className={`${TD} bg-[#e2e8f0] font-bold`}>분야</th>
                <th rowSpan={2} className={`${TD} bg-[#e2e8f0] font-bold`}>담보</th>
                <th rowSpan={2} className={`${TD} bg-[#475569] font-bold text-white`}>
                  기존 보험
                  <br />
                  합계
                </th>
                <th rowSpan={2} className={`${TD} bg-[#1e3a8a] font-bold text-white`}>
                  이후 보험
                  <br />
                  합계
                </th>
                <th rowSpan={2} className={`${TD} bg-[#e2e8f0] font-bold`}>변화</th>
                {g.plans.length ? (
                  <th colSpan={g.plans.length} className={`${TD} bg-[#3b5bab] font-bold text-white`}>
                    내가 넣은 증권 ({g.plans.length}건)
                  </th>
                ) : null}
                <th rowSpan={2} className="border border-dashed border-[#93c5fd] bg-[#f8fafc] px-0.5">
                  <button type="button" onClick={addPlan} className="flex flex-col items-center text-[11px] font-bold leading-tight text-[#1e3a8a]">
                    <Plus className="h-3.5 w-3.5" />
                    증권
                    <br />
                    넣기
                  </button>
                </th>
              </tr>
              <tr>
                {g.plans.map((p) => (
                  <th key={p.id} className="relative overflow-hidden border border-[#a3acb9] bg-[#eff6ff] px-1 pb-1 pt-1.5 text-[11px] font-bold leading-tight text-[#1e3a8a]">
                    <div className="break-keep px-2">
                      {p.manual ? (
                        <input value={p.label} size={8} onChange={(e) => renamePlan(p.id, e.target.value)} className="w-[84px] border-b border-[#93c5fd] bg-transparent text-center text-[11px] font-bold text-[#1e3a8a] outline-none" aria-label="증권 이름" />
                      ) : (
                        <span title={p.label}>{g.plans.length >= 4 ? shortInsurer(p.label) : p.label}</span>
                      )}
                      <button type="button" onClick={() => removePlan(p.id, p.manual)} className="absolute right-0.5 top-0.5 text-[#94a3b8] hover:text-[#be123c]" aria-label={`${p.label} 빼기`}>
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="mt-0.5 flex min-w-0 items-center justify-center gap-1 font-normal text-[#475569]">
                      {p.manual ? (
                        <select value={p.kind} onChange={(e) => setPlanKind(p.id, e.target.value as '생명' | '손해' | '')} className="bg-transparent text-[10px] text-[#475569] outline-none" aria-label="생명/손해">
                          <option value="">구분</option>
                          <option value="생명">생명</option>
                          <option value="손해">손해</option>
                        </select>
                      ) : p.kind ? (
                        <span className={`shrink-0 whitespace-nowrap rounded px-1 text-[10px] font-bold ${KIND_CHIP[p.kind]}`}>{p.kind}</span>
                      ) : null}
                      {p.product ? <span className="min-w-0 truncate whitespace-nowrap" title={p.product}>{p.product}</span> : null}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {g.rows.map((r, ri) => {
                const ch = changeOf(r)
                const av = afterValue(r)
                const first = !seen.has(rowGroup(r))
                seen.add(rowGroup(r))
                const hasBefore = r.before != null && r.before !== '' && r.before !== 0
                return (
                  <tr key={r.key} className="group">
                    {first ? (
                      <td rowSpan={span.get(rowGroup(r))} className="break-keep border border-[#a3acb9] bg-[#f1f5f9] px-1 py-1 text-center text-[12px] font-extrabold leading-tight">
                        {rowGroup(r)}
                      </td>
                    ) : null}
                    <td className="border border-[#a3acb9] px-1.5 py-1 text-[12px] font-semibold leading-tight">
                      <div className="flex items-center gap-1">
                        {r.manual ? (
                          <input value={r.label} size={10} onChange={(e) => renameRow(r.key, e.target.value)} className="w-[120px] border-b border-[#93c5fd] bg-transparent text-[12px] font-semibold text-[#0e1e3a] outline-none" aria-label="담보 이름" />
                        ) : (
                          <span className="break-keep" title={r.label}>{r.label}</span>
                        )}
                        <button type="button" onClick={() => removeRow(r.key)} className="ml-auto text-[#cbd5e1] opacity-0 transition hover:text-[#be123c] group-hover:opacity-100" aria-label={`${r.label} 줄 지우기`}>
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </td>
                    <td className={`${TD} bg-[#f1f5f9] text-right font-bold ${hasBefore ? 'text-[#334155]' : 'text-[11px] text-[#be123c]'}`}>{hasBefore ? fmtGrid(r.before) : '없음'}</td>
                    <td className={`${TD} bg-[#dbeafe] text-right font-extrabold text-[#0e1e3a]`}>{r.category === '실손의료비' && hasBefore && (av == null || av === '') ? '기존 유지' : fmtGrid(av)}</td>
                    <ChangeCell kind={ch.kind} text={ch.text} tag={ch.tag} />
                    {r.plans.map((v, pi) => (
                      <td key={g.plans[pi].id} className="border border-[#a3acb9] bg-white p-0">
                        <EditCell value={v} col={g.plans[pi].id} row={ri} onCommit={(raw) => setCell(r.key, g.plans[pi].id, raw)} />
                      </td>
                    ))}
                    <td className="border border-[#a3acb9] bg-[#f8fafc]" />
                  </tr>
                )
              })}
              <tr className="bg-[#fef3c7] font-extrabold">
                <td colSpan={2} className={`${TD} text-center`}>월 보험료</td>
                <td className={`${TD} text-right`}>{g.beforePremium.toLocaleString('ko-KR')}</td>
                <td className={`${TD} text-right`}>{after.toLocaleString('ko-KR')}</td>
                <td className={`${TD} ${diff < 0 ? 'bg-[#059669] text-white' : diff > 0 ? 'bg-[#ffe4e6] text-[#be123c]' : 'text-[#94a3b8]'}`}>
                  {diff < 0 ? `💰 −${Math.abs(diff).toLocaleString('ko-KR')}원` : diff > 0 ? `+${diff.toLocaleString('ko-KR')}원` : '—'}
                </td>
                {g.plans.map((p) => (
                  <td key={p.id} className="border border-[#a3acb9] bg-white p-0">
                    <EditCell value={p.premium} money col={p.id} row={g.rows.length} onCommit={(raw) => setPremium(p.id, raw)} />
                  </td>
                ))}
                <td className="border border-[#a3acb9] bg-[#f8fafc]" />
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-[#64748b]">
        같은 담보는 이름이 같으면 한 줄로 묶습니다. 금액은 만원 단위로 넣으세요 (예: 5000, 1억, 3천). 고친 내용은 이 기기에 저장되고, 원래 판독값은 그대로 남습니다.
      </p>
    </div>
  )
}

function ChangeCell({ kind, text, tag }: { kind: string; text: string; tag: string }): JSX.Element {
  if (kind === 'new') return <td className={`${TD} bg-[#059669] font-extrabold text-white`}>✨ 신규 {text}</td>
  if (kind === 'gone') return <td className={`${TD} bg-[#ffe4e6] font-extrabold text-[#be123c]`}>✕ 빠짐</td>
  if (kind === 'up' || kind === 'down') {
    const up = kind === 'up'
    return (
      <td className={`${TD} ${up ? 'bg-[#ecfdf5]' : 'bg-[#fff1f2]'}`}>
        <b className={up ? 'text-[#047857]' : 'text-[#be123c]'}>
          {up ? '▲' : '▼'} {text}
        </b>
        <span className={`ml-1.5 px-1 text-[10.5px] font-extrabold ${up ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#ffe4e6] text-[#be123c]'}`}>{tag}</span>
      </td>
    )
  }
  if (kind === 'keep') return <td className={`${TD} text-[#64748b]`}>유지</td>
  return <td className={`${TD} text-[#94a3b8]`}>—</td>
}
