import { useMemo, useState } from 'react'
import { Check, Search } from 'lucide-react'
import {
  INSURER_CATEGORIES,
  buildInsurerPickerGroups,
  filterInsurerGroups,
  type InsurerCategory,
  type InsurerCategoryFilter,
  type InsurerPickerItem
} from '@shared/insurance/insurerCategory'
import { normalizeInsurerName } from '@shared/insurance/insurerName'

/**
 * 보험금 청구서 — 보험사 선택 카드 그리드.
 *
 * 손해보험 / 생명보험 / 유사보험(공제·우체국) 3개 섹션으로 나눠 보여 준다.
 * 카드에는 보험사 로고(상단 [보험사] 메뉴와 같은 번들 로고, 없으면 브랜드색 모노그램) ·
 * 짧은 이름 · 선택 체크 · [공식 양식] 배지(공식 양식이 등록된 곳만)를 표시한다.
 *
 * 선택 동작(다중 선택·해제·현재 보험사 변경)은 부모가 onToggle 로 처리한다 —
 * 기존 FcQuickToolsPage 의 picked/insurer 상태와 100% 같은 규칙을 유지한다.
 */

const ALL: InsurerCategoryFilter = '전체'

const CATEGORY_META: Record<InsurerCategory, { sub: string; dot: string }> = {
  손해보험: { sub: '화재·해상·자동차·일반', dot: '#2272eb' },
  생명보험: { sub: '종신·정기·연금·저축', dot: '#7c3aed' },
  유사보험: { sub: '공제·우체국', dot: '#0d9488' }
}

/** 모노그램 — 회사명의 앞 두 글자(한글/영문/숫자). 예) 삼성화재 → 삼성, DB손해보험 → DB */
function monogram(name: string): string {
  const s = name.replace(/[^가-힣A-Za-z0-9]/g, '')
  return (s.slice(0, 2) || '?').toUpperCase()
}

/** 보험사 로고 — 번들 로고(public/insurer-logos) 우선, 실패/없음이면 브랜드색 모노그램 배지. */
function InsurerMark({ item }: { item: InsurerPickerItem }): JSX.Element {
  const [failed, setFailed] = useState(false)
  if (item.logo && !failed) {
    return (
      <img
        src={`/insurer-logos/${item.logo}`}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setFailed(true)}
        className="h-7 max-w-full shrink-0 object-contain object-left"
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-7 shrink-0 items-center justify-center rounded-lg px-1.5 text-[13px] font-extrabold leading-none"
      style={{ minWidth: 28, background: `${item.color}16`, color: item.color }}
    >
      {item.mark ?? monogram(item.name)}
    </span>
  )
}

function InsurerCard({
  item,
  selected,
  onToggle
}: {
  item: InsurerPickerItem
  selected: boolean
  onToggle: (name: string) => void
}): JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onToggle(item.name)}
      title={item.name}
      className={[
        'group flex w-full flex-col rounded-2xl border p-2.5 text-left transition',
        selected
          ? 'border-[#2272eb] bg-[#eef6ff] shadow-[0_2px_8px_rgba(34,114,235,0.14)]'
          : 'border-[#e2e8f0] bg-white hover:border-[#93c5fd] hover:bg-[#f8fbff]'
      ].join(' ')}
    >
      <span className="flex w-full items-center gap-1.5">
        <span className="flex h-7 min-w-0 flex-1 items-center overflow-hidden">
          <InsurerMark item={item} />
        </span>
        <span
          aria-hidden="true"
          className={[
            'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition',
            selected
              ? 'border-[#2272eb] bg-[#2272eb] text-white'
              : 'border-[#cbd5e1] bg-white text-transparent group-hover:border-[#93c5fd]'
          ].join(' ')}
        >
          <Check className="h-3 w-3" strokeWidth={3} />
        </span>
      </span>
      <span
        className={[
          'mt-2 block truncate text-[13.5px] font-extrabold leading-tight',
          selected ? 'text-[#1957c2]' : 'text-[#0e1e3a]'
        ].join(' ')}
      >
        {item.name}
      </span>
      <span className="mt-1 flex h-[18px] items-center gap-1">
        {item.hasForm ? (
          <span className="inline-flex items-center rounded-md border border-[#b3d4ff] bg-[#e8f3ff] px-1.5 py-0.5 text-[10.5px] font-bold leading-none text-[#1b64da]">
            공식 양식
          </span>
        ) : null}
      </span>
    </button>
  )
}

export interface ClaimInsurerPickerProps {
  /** 공식 청구서 양식이 등록된 보험사 이름 */
  forms: string[]
  /** 접수 팩스가 등록된 보험사 이름 */
  faxes?: string[]
  picked: string[]
  current: string
  onToggle: (name: string) => void
  className?: string
}

export default function ClaimInsurerPicker({
  forms,
  faxes = [],
  picked,
  current,
  onToggle,
  className = ''
}: ClaimInsurerPickerProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<InsurerCategoryFilter>(ALL)

  // 배열 참조가 매 렌더마다 새로 오므로 내용 기준으로만 다시 계산한다(입력 중 깜빡임 방지).
  const formKey = forms.join('|')
  const faxKey = faxes.join('|')
  const groups = useMemo(
    () => buildInsurerPickerGroups({ forms, faxes }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [formKey, faxKey]
  )
  const shown = useMemo(() => filterInsurerGroups(groups, query, filter), [groups, query, filter])

  const counts = useMemo(() => {
    const out: Record<string, number> = { [ALL]: 0 }
    for (const g of groups) {
      out[g.category] = g.items.length
      out[ALL] += g.items.length
    }
    return out
  }, [groups])

  const pickedKeys = useMemo(
    () => new Set(picked.map((p) => normalizeInsurerName(p)).filter(Boolean)),
    [picked]
  )
  const currentKey = normalizeInsurerName(current)
  // 기존 규칙 그대로: picked 에 있으면 선택, picked 가 비었을 때는 입력한 현재 보험사가 선택 표시.
  const isSelected = (name: string): boolean => {
    const key = normalizeInsurerName(name)
    if (!key) return false
    return pickedKeys.has(key) || (picked.length === 0 && currentKey === key)
  }

  return (
    <div className={['space-y-2.5', className].join(' ')}>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="text-[13.5px] font-bold text-[#475569]">보험사 선택</span>
        <span className="text-[12px] font-semibold text-[#64748b]">여러 곳 선택 가능 · 다시 누르면 해제</span>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748b]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="보험사 검색 (예: 삼성화재, 우체국)"
          aria-label="보험사 검색"
          className="w-full rounded-xl border border-[#cbd5e1] bg-white py-2 pl-9 pr-3 text-[14px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]"
        />
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="보험사 종류">
        {([ALL, ...INSURER_CATEGORIES] as InsurerCategoryFilter[]).map((c) => {
          const active = filter === c
          return (
            <button
              key={c}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(c)}
              className={[
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12.5px] font-bold transition',
                active
                  ? 'border-[#2272eb] bg-[#2272eb] text-white'
                  : 'border-[#e2e8f0] bg-[#f8fafc] text-[#334155] hover:border-[#93c5fd] hover:bg-white'
              ].join(' ')}
            >
              {c}
              <span
                className={[
                  'text-[11px] font-bold tabular-nums',
                  active ? 'text-white/80' : 'text-[#64748b]'
                ].join(' ')}
              >
                {counts[c] ?? 0}
              </span>
            </button>
          )
        })}
      </div>

      {shown.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-3 py-5 text-center text-[13px] text-[#64748b]">
          찾는 보험사가 없습니다. 목록에 없으면 아래 ‘보험사’ 칸에 직접 입력하세요.
        </div>
      ) : (
        <div className="space-y-3">
          {shown.map((g) => (
            <section key={g.category} aria-label={`${g.category} 보험사`}>
              <div className="mb-1.5 flex items-baseline gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                  style={{ background: CATEGORY_META[g.category].dot }}
                />
                <h3 className="text-[14px] font-extrabold text-[#0e1e3a]">{g.category}</h3>
                <span className="text-[12px] font-semibold tabular-nums text-[#64748b]">{g.items.length}곳</span>
                <span className="text-[11.5px] font-medium text-[#94a3b8]">{CATEGORY_META[g.category].sub}</span>
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(136px,1fr))] gap-2">
                {g.items.map((item) => (
                  <InsurerCard key={item.name} item={item} selected={isSelected(item.name)} onToggle={onToggle} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      <p className="text-[12px] leading-5 text-[#64748b]">
        <span className="mr-1 inline-flex items-center rounded-md border border-[#b3d4ff] bg-[#e8f3ff] px-1.5 py-0.5 text-[10.5px] font-bold leading-none text-[#1b64da]">
          공식 양식
        </span>
        표시는 공식 청구서 양식이 등록된 보험사입니다.
      </p>
    </div>
  )
}
