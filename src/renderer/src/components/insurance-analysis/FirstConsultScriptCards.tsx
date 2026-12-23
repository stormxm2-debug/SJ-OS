import { useState } from 'react'
import { Check, Copy, Maximize2, X } from 'lucide-react'
import { copyText } from '@renderer/services/share/clipboard'
import { CONSULT_LABELS, type FirstConsultCard } from '@renderer/services/insurance-analysis-ai/firstConsultScripts'
import type { GapSeverity } from '@renderer/services/insurance-analysis-ai/insuranceAnalysisAiService'

/**
 * 첫 상담 증권분석 — 공백 담보마다 고객에게 바로 던지는 3종 카드 (2026-12-24 PR A, 대표 지시).
 *  1) 🔥 강력한 화법 (원클릭 복사)
 *  2) 💬 부드러운 화법 (원클릭 복사)
 *  3) ⚠️ 이 보장이 없으면 심각해지는 상황 — 큰 글씨 경고 카드 + [고객에게 크게 보여주기]
 */

const SEV_CHIP: Record<GapSeverity, string> = {
  high: 'border-rose-300 bg-rose-50 text-rose-700',
  medium: 'border-amber-300 bg-amber-50 text-amber-800',
  low: 'border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]'
}
const SEV_LABEL: Record<GapSeverity, string> = { high: '심각도 높음', medium: '심각도 보통', low: '심각도 낮음' }

function ScriptBox({
  tone,
  label,
  text,
  copyKey,
  copied,
  onCopy
}: {
  tone: 'strong' | 'soft'
  label: string
  text: string
  copyKey: string
  copied: boolean
  onCopy: (key: string, text: string) => void
}): JSX.Element {
  const strong = tone === 'strong'
  return (
    <div
      data-testid={`script-${tone}`}
      className={[
        'flex flex-col rounded-2xl border p-3.5',
        strong ? 'border-orange-200 bg-[#fff7ed]' : 'border-sky-200 bg-[#f0f9ff]'
      ].join(' ')}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className={['text-[13px] font-extrabold', strong ? 'text-[#9a3412]' : 'text-[#075985]'].join(' ')}>{label}</span>
        <button
          type="button"
          onClick={() => onCopy(copyKey, text)}
          className={[
            'inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-bold transition',
            copied ? 'bg-emerald-600 text-white' : strong ? 'bg-[#9a3412] text-white' : 'bg-[#075985] text-white'
          ].join(' ')}
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? '복사됨' : '복사'}
        </button>
      </div>
      <p className="whitespace-pre-wrap text-[13.5px] font-medium leading-6 text-[#0e1e3a]">{text}</p>
    </div>
  )
}

export default function FirstConsultScriptCards({ cards }: { cards: FirstConsultCard[] }): JSX.Element | null {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [presenting, setPresenting] = useState<FirstConsultCard | null>(null)

  if (cards.length === 0) return null

  const onCopy = (key: string, text: string): void => {
    void copyText(text).then((ok) => {
      if (!ok) return // 실패하면 '복사됨' 표시하지 않는다 (직접 드래그 복사)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1500)
    })
  }

  return (
    <>
      <div className="space-y-3">
        {cards.map((card) => (
          <article
            key={card.id}
            data-testid={`consult-card-${card.categoryKey}`}
            className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm sm:p-5"
          >
            <header className="flex flex-wrap items-center gap-2">
              <span className={['rounded-full border px-2 py-0.5 text-[11px] font-bold', SEV_CHIP[card.severity]].join(' ')}>
                {SEV_LABEL[card.severity]}
              </span>
              <h4 className="text-[15px] font-extrabold text-[#0e1e3a]">{card.title}</h4>
              <span className="rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[11px] font-bold text-[#64748b]">{card.categoryLabel}</span>
              <span className="ml-auto text-[10.5px] font-semibold text-[#94a3b8]">{card.source === 'ai' ? 'AI 맞춤 화법' : '기본 템플릿 화법'}</span>
            </header>
            {card.why ? <p className="mt-1.5 text-[12.5px] leading-5 text-[#64748b]">{card.why}</p> : null}

            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <ScriptBox
                tone="strong"
                label={`🔥 ${CONSULT_LABELS.strong}`}
                text={card.strong}
                copyKey={`${card.id}:strong`}
                copied={copiedKey === `${card.id}:strong`}
                onCopy={onCopy}
              />
              <ScriptBox
                tone="soft"
                label={`💬 ${CONSULT_LABELS.soft}`}
                text={card.soft}
                copyKey={`${card.id}:soft`}
                copied={copiedKey === `${card.id}:soft`}
                onCopy={onCopy}
              />
            </div>

            {/* ⚠️ 고객에게 화면 그대로 보여 줄 큰 글씨 경고 카드 */}
            <div
              data-testid="risk-scenario"
              className="mt-3 overflow-hidden rounded-2xl border-2 border-rose-300 bg-gradient-to-br from-[#7f1d1d] to-[#3b0a0a] text-white"
            >
              <div className="flex items-center justify-between gap-2 px-4 pt-3">
                <span className="text-[12px] font-bold text-[#fecdd3]">⚠️ {CONSULT_LABELS.scenario}</span>
                <button
                  type="button"
                  onClick={() => setPresenting(card)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[11.5px] font-bold text-white transition hover:bg-white/25"
                >
                  <Maximize2 className="h-3 w-3" /> 고객에게 크게 보여주기
                </button>
              </div>
              <div className="px-4 pb-4 pt-2">
                <div className="text-[20px] font-extrabold leading-snug text-white sm:text-[24px]">{card.headline}</div>
                <p className="mt-2 text-[15px] leading-7 text-rose-50 sm:text-[16px]">{card.scenario}</p>
                <div className="mt-3 rounded-xl bg-white/10 px-3 py-2.5 text-[13px] leading-6 text-[#fef3c7]">
                  <b className="text-[#fcd34d]">권장 보완 방향</b> · {card.action}
                </div>
              </div>
            </div>
          </article>
        ))}
      </div>

      {presenting ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="고객에게 보여 주는 경고 카드"
          data-testid="risk-presentation"
          onClick={() => setPresenting(null)}
          className="fixed inset-0 z-[200] flex flex-col bg-[#3b0a0a] p-5 text-white sm:p-10"
        >
          <div className="flex items-start justify-between gap-3">
            <span className="text-[13px] font-bold text-[#fecdd3]">⚠️ {CONSULT_LABELS.scenario} · {presenting.title}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setPresenting(null)
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-white/15 px-3 py-1.5 text-[13px] font-bold text-white"
            >
              <X className="h-4 w-4" /> 닫기
            </button>
          </div>
          <div className="flex flex-1 flex-col justify-center gap-5 sm:gap-7" onClick={(e) => e.stopPropagation()}>
            <div className="text-[30px] font-black leading-tight text-white sm:text-[52px]">{presenting.headline}</div>
            <p className="max-w-5xl text-[20px] leading-9 text-rose-50 sm:text-[30px] sm:leading-[1.55]">{presenting.scenario}</p>
            <div className="max-w-5xl rounded-2xl bg-white/10 px-5 py-4 text-[17px] leading-8 text-[#fef3c7] sm:text-[24px] sm:leading-10">
              <b className="text-[#fcd34d]">권장 보완 방향</b> · {presenting.action}
            </div>
          </div>
          <div className="text-center text-[12px] text-[#fda4af]">화면을 누르거나 [닫기]를 눌러 돌아갑니다</div>
        </div>
      ) : null}
    </>
  )
}
