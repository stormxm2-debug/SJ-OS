import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import {
  SILSON_COMMON_EXCLUDED,
  SILSON_DISCLAIMER,
  SILSON_TERMS,
  silsonPeriodNote,
  type SilsonGen
} from '@renderer/services/commercial/silsonTerms'

/** 실비 칸 하나 (이전 / 회사별) — 세대를 못 읽었으면 gen 은 null (창에서 직접 고른다). */
export interface SilsonEntry {
  /** 예: '이전(기존)', '현대해상' */
  title: string
  gen: SilsonGen | null
  contractDate?: string | null
  /** 이 증권에서 읽은 실손 담보 */
  items?: { label: string; amount: string }[]
}

const GENS: SilsonGen[] = [1, 2, 3, 4, 5]

function Section({ title, tone, items }: { title: string; tone: 'plain' | 'good' | 'bad' | 'warn'; items: string[] }): JSX.Element | null {
  if (!items.length) return null
  const style = {
    plain: { box: 'border-[#e2e8f0] bg-[#f8fafc]', head: 'text-[#0e1e3a]', dot: 'text-[#64748b]' },
    good: { box: 'border-[#a7f3d0] bg-[#ecfdf5]', head: 'text-[#065f46]', dot: 'text-[#059669]' },
    bad: { box: 'border-[#fecdd3] bg-[#fff1f2]', head: 'text-[#be123c]', dot: 'text-[#e11d48]' },
    warn: { box: 'border-[#fde68a] bg-[#fffbeb]', head: 'text-[#92400e]', dot: 'text-[#d97706]' }
  }[tone]
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${style.box}`}>
      <div className={`mb-1 text-[13px] font-extrabold ${style.head}`}>{title}</div>
      <ul className="space-y-1">
        {items.map((t, i) => (
          <li key={i} className="flex gap-1.5 text-[12.5px] leading-relaxed text-[#334155]">
            <span className={`shrink-0 font-bold ${style.dot}`}>·</span>
            <span className="min-w-0 break-keep">{t}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 실비 칸을 누르면 뜨는 창 — 그 세대 약관 기준으로 보장되는 것·면책을 보여 준다. */
export function SilsonTermsModal({ entries, initial = 0, onClose }: { entries: SilsonEntry[]; initial?: number; onClose: () => void }): JSX.Element | null {
  const [idx, setIdx] = useState(Math.min(Math.max(0, initial), Math.max(0, entries.length - 1)))
  const [picked, setPicked] = useState<Record<number, SilsonGen>>({})

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const entry = entries[idx]
  if (!entry) return null
  const gen = picked[idx] ?? entry.gen
  const terms = gen ? SILSON_TERMS[gen] : null
  const periodNote = gen ? silsonPeriodNote(gen, entry.contractDate) : ''

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label="실손 약관 상세">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white text-[#0e1e3a] shadow-2xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-start gap-2 border-b border-[#dbe6f5] bg-[#f5f9ff] px-4 py-3 text-[#0f172a]">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-bold text-[#1d4ed8]">실손의료비 — 가입 당시 약관 기준</div>
            <div className="truncate text-[16px] font-extrabold">{terms ? terms.name : '세대를 확인해 주세요'}</div>
            {terms ? <div className="text-[12px] text-[#475569]">{terms.period}{entry.contractDate ? ` · 이 계약: ${entry.contractDate}` : ''}</div> : null}
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-[#475569] hover:bg-white hover:text-[#0f172a]" aria-label="닫기">
            <X className="h-5 w-5" />
          </button>
        </div>

        {entries.length > 1 ? (
          <div className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-[#e2e8f0] bg-[#f8fafc] px-3 py-2">
            {entries.map((e, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setIdx(i)}
                className={`shrink-0 rounded-full border px-3 py-1 text-[12px] font-bold ${i === idx ? 'border-[#1d6fe2] bg-[#1d6fe2] text-white' : 'border-[#cbd5e1] bg-white text-[#334155]'}`}
              >
                {e.title || '이름 없음'}
                {picked[i] ?? e.gen ? ` · ${picked[i] ?? e.gen}세대` : ''}
              </button>
            ))}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] font-bold text-[#475569]">{entry.gen ? '세대' : '서류에서 세대·계약일을 읽지 못했습니다. 세대를 골라 주세요:'}</span>
            {GENS.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setPicked((p) => ({ ...p, [idx]: g }))}
                className={`rounded-lg border px-2 py-0.5 text-[12px] font-bold ${gen === g ? 'border-[#4338ca] bg-[#ede9fe] text-[#5b21b6]' : 'border-[#e2e8f0] bg-white text-[#64748b]'}`}
              >
                {g}세대
              </button>
            ))}
          </div>

          {entry.items && entry.items.length > 0 ? (
            <div className="rounded-xl border border-[#bae6fd] bg-[#f0f9ff] px-3 py-2.5">
              <div className="mb-1 text-[13px] font-extrabold text-[#075985]">이 증권에서 읽은 실손 담보</div>
              {entry.items.map((it, i) => (
                <div key={i} className="flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span className="min-w-0 flex-1 break-words text-[#334155]">{it.label || '담보명 미상'}</span>
                  <span className="shrink-0 font-bold text-[#0e1e3a]">{it.amount || '—'}</span>
                </div>
              ))}
              <p className="mt-1 text-[11px] text-[#64748b]">입원 한도와 통원 한도는 서로 다른 한도라 더하지 않습니다.</p>
            </div>
          ) : null}

          {terms ? (
            <>
              <p className="rounded-xl bg-[#f1f5f9] px-3 py-2 text-[13px] font-semibold leading-relaxed text-[#0e1e3a]">{terms.summary}</p>
              {periodNote ? <p className="rounded-xl border border-[#c7d2fe] bg-[#eef2ff] px-3 py-2 text-[12.5px] font-semibold text-[#3730a3]">{periodNote}</p> : null}
              <Section title="✅ 보장되는 것" tone="good" items={terms.covered} />
              <Section title="⛔ 이 세대에서 보장 안 되는 것 (면책)" tone="bad" items={terms.excluded} />
              <Section title="⛔ 모든 세대 공통 면책" tone="bad" items={SILSON_COMMON_EXCLUDED} />
              <Section title="내가 내는 몫 (자기부담)" tone="plain" items={terms.selfPay} />
              <Section title="보장 한도" tone="plain" items={terms.limits} />
              <Section title="갱신 · 재가입" tone="plain" items={terms.renewal} />
              <Section title="상담할 때 주의" tone="warn" items={terms.notes} />
            </>
          ) : null}

          <p className="text-[11px] leading-relaxed text-[#64748b]">{SILSON_DISCLAIMER}</p>
        </div>
      </div>
    </div>
  )
}
