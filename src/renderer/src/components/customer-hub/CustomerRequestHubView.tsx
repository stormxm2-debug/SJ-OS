import { BRAND } from '@renderer/brand/brand'
import PublicPage from '@renderer/components/public-page/PublicPage'
import { useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  HeartPulse,
  ListChecks,
  PenLine
} from 'lucide-react'
import {
  HUB_STATE_LABEL,
  hubItemMeta,
  hubProgress,
  type HubItem,
  type HubItemKey,
  type HubItemState,
  type HubPayload
} from '@renderer/services/customer-hub/customerRequestHub'

/**
 * 고객용 '내 요청 한 장' 화면 (로그인 없이 열림, 390px 우선).
 * FC 가 묶어 보낸 요청서(최대 3개)만 보여 주고, 각 카드의 큰 버튼이 이미 있는 공개 링크를 연다.
 * 링크가 없는 항목(보험금 청구·동의서 서명)은 그 자리에서 준비물·서명 방법을 펼쳐 보여 준다.
 * 서버 호출·저장은 없다 — 화면에 받은 요청서와 기기 localStorage 의 진행 표시만 쓴다.
 */

export interface CustomerRequestHubViewProps {
  /** 주소에서 읽은 요청서. 잘못된 링크면 null */
  payload: HubPayload | null
  /** 링크 상태 + 이 기기의 진행 표시를 합친 항목들 (payload 가 있으면 그 순서) */
  items: HubItem[]
  /** 링크가 잘못됐을 때 보여 줄 안내 */
  error?: string | null
  /** 고객이 항목 버튼을 눌렀을 때 (접수됨 표시) */
  onOpenItem?: (key: HubItemKey) => void
}

const ITEM_ICON: Record<HubItemKey, typeof HeartPulse> = {
  hira: HeartPulse,
  claim: ListChecks,
  consent: PenLine
}

const STATE_TEXT: Record<HubItemState, string> = {
  todo: 'text-[#475569]',
  received: 'text-[#92400e]',
  done: 'text-[#065f46]'
}

export default function CustomerRequestHubView({ payload, items, error, onOpenItem }: CustomerRequestHubViewProps): JSX.Element {
  const [openGuides, setOpenGuides] = useState<Record<string, boolean>>({})

  if (!payload) {
    return (
      <PublicPage title="내 요청 한 장" testId="hub-invalid">
        <div className="rounded-[10px] border border-[#e2e8f0] bg-white p-6 text-center">
          <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-[#b45309]" />
          <h2 className="text-[17px] font-bold text-[#0e1e3a]">링크를 열 수 없어요</h2>
          <p role="alert" className="mt-2 text-[15px] leading-relaxed text-[#334155]">
            {error ?? '담당 설계사에게 받은 링크를 다시 열어 주세요.'}
          </p>
        </div>
      </PublicPage>
    )
  }

  const effective = items.length > 0 ? items : payload.items
  const prog = hubProgress(effective)
  const allDone = prog.total > 0 && prog.done === prog.total

  return (
    <PublicPage
      title="내 요청 한 장"
      lead="담당 설계사가 보낸 요청이에요"
      facts={[
        '로그인 없이 열려요',
        '비밀번호 안 받아요',
        ...(payload.name
          ? [
              <span key="name" data-testid="hub-masked-name">
                이름 가림: {payload.name}
              </span>
            ]
          : [])
      ]}
      footer={null}
    >
        {/* 인사 + 진행률 */}
        <section className="mb-3 rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]" aria-label="진행 상황">
          <p className="text-[17px] font-bold leading-snug text-[#0e1e3a]">
            {payload.name ? `${payload.name}님, ` : ''}안녕하세요.
          </p>
          <p className="mt-1 text-[15px] leading-relaxed text-[#334155]">
            아래 할 일을 누르면 바로 진행돼요. 하신 일은 상태가 바뀌어요.
          </p>
          <div className="mt-4 flex items-center gap-4 border-t border-[#e2e8f0] pt-4" data-testid="hub-progress">
            <ProgressRing percent={prog.percent} />
            <div className="min-w-0">
              <p className="text-[17px] font-bold tabular-nums text-[#1b64da]">
                완료 {prog.done} / {prog.total}
              </p>
              <p className="mt-0.5 text-[15px] tabular-nums text-[#475569]">
                {prog.done === prog.total
                  ? '모두 마쳤어요'
                  : prog.received > 0
                    ? `접수됨 ${prog.received}개 · 남은 일 ${prog.todo}개`
                    : `남은 일 ${prog.todo}개`}
              </p>
            </div>
          </div>
        </section>

        {allDone ? (
          <p
            data-testid="hub-all-done"
            className="mb-3 flex items-start gap-2 rounded-[10px] border border-[#a7f3d0] bg-[#ecfdf5] px-4 py-3 text-[15px] font-bold leading-relaxed text-[#065f46]"
          >
            <CheckCircle2 className="mt-0.5 h-[18px] w-[18px] shrink-0" />
            요청하신 일을 모두 마쳤어요. 담당 설계사가 확인하고 이어서 안내드릴게요.
          </p>
        ) : prog.done > 0 ? (
          <p
            data-testid="hub-continue-banner"
            className="mb-3 flex items-start gap-2 rounded-[10px] border border-[#cfe3ff] bg-[#e8f3ff] px-4 py-3 text-[15px] font-medium leading-relaxed text-[#1b64da]"
          >
            <CheckCircle2 className="mt-0.5 h-[17px] w-[17px] shrink-0" />
            이미 마친 {prog.done}개는 다시 하지 않아도 돼요. 남은 {prog.todo + prog.received}개만 이어서 하시면 돼요.
            완료된 항목은 이 링크를 다시 열어도 다시 제출하라고 하지 않아요.
          </p>
        ) : null}

        {/* 요청 항목 카드 (포함된 것만) */}
        <div className="space-y-3">
          {effective.map((item) => {
            const meta = hubItemMeta(item.key)
            const Icon = ITEM_ICON[item.key]
            const hasUrl = Boolean(item.url) && item.state !== 'done'
            const guideOpen = openGuides[item.key] ?? !item.url
            const showGuide = item.state !== 'done' && (guideOpen || !hasUrl)
            const canOpen = hasUrl
            return (
              <section
                key={item.key}
                data-testid={`hub-item-${item.key}`}
                data-state={item.state}
                aria-labelledby={`hub-item-title-${item.key}`}
                className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]"
              >
                <div className="flex items-start gap-3">
                  <Icon className="mt-0.5 h-5 w-5 shrink-0 text-[#2272eb]" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <h2 id={`hub-item-title-${item.key}`} className="text-[17px] font-bold leading-snug text-[#0e1e3a]">
                        {meta.label}
                      </h2>
                      <span
                        data-testid={`hub-state-${item.key}`}
                        className={`shrink-0 text-[13px] font-bold leading-6 ${STATE_TEXT[item.state]}`}
                      >
                        {HUB_STATE_LABEL[item.state]}
                      </span>
                    </div>
                    <p className="mt-1 text-[15px] leading-relaxed text-[#334155]">{meta.desc}</p>
                  </div>
                </div>

                {item.state === 'done' ? (
                  <div className="mt-3 flex items-center gap-2 text-[15px] font-medium text-[#065f46]">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    마쳤어요. 감사합니다!
                  </div>
                ) : (
                  <>
                    {canOpen ? (
                      <a
                        data-testid={`hub-go-${item.key}`}
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => onOpenItem?.(item.key)}
                        className="mt-3 flex min-h-[54px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#2272eb] px-4 py-3 text-center text-[15px] font-bold text-white transition-colors hover:bg-[#1b64da] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1b64da]"
                      >
                        <span>{meta.cta}</span>
                        <ExternalLink className="h-[18px] w-[18px] shrink-0" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        data-testid={`hub-guide-toggle-${item.key}`}
                        onClick={() => setOpenGuides((prev) => ({ ...prev, [item.key]: !guideOpen }))}
                        className="mt-3 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-[10px] border border-[#b3d4ff] bg-white px-4 py-3 text-[15px] font-bold text-[#1b64da] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1b64da]"
                        aria-expanded={guideOpen}
                      >
                        <span>{meta.ctaNoLink ?? meta.guideTitle}</span>
                        {guideOpen ? <ChevronUp className="h-[18px] w-[18px]" /> : <ChevronDown className="h-[18px] w-[18px]" />}
                      </button>
                    )}

                    {/* 링크가 있는 항목은 안내 접기/펴기, 링크가 없으면 항상 펼쳐 보여 준다 */}
                    {canOpen && item.key !== 'hira' ? (
                      <button
                        type="button"
                        data-testid={`hub-guide-toggle-${item.key}`}
                        onClick={() => setOpenGuides((prev) => ({ ...prev, [item.key]: !guideOpen }))}
                        aria-expanded={guideOpen}
                        className="mt-2 inline-flex min-h-[44px] items-center gap-1 text-[15px] font-medium text-[#475569] underline underline-offset-2"
                      >
                        {meta.ctaNoLink ?? meta.guideTitle}
                        {guideOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                    ) : null}

                    {showGuide ? (
                      <div data-testid={`hub-guide-${item.key}`} className="mt-4 text-[15px] leading-relaxed text-[#334155]">
                        <p className="mb-1 font-bold text-[#0e1e3a]">{meta.guideTitle}</p>
                        <ol className="space-y-1">
                          {meta.guide.map((line, i) => (
                            <li key={line} className="flex gap-2">
                              <span className="w-4 shrink-0 font-medium tabular-nums text-[#1b64da]">
                                {i + 1}
                              </span>
                              <span>{line}</span>
                            </li>
                          ))}
                        </ol>
                        <p className="mt-2 text-[13px] text-[#475569]">{meta.guideNote}</p>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            )
          })}
        </div>

        {/* 하단 안내 */}
        <footer className="mt-6 space-y-1.5 px-1 text-[13px] leading-relaxed text-[#475569]">
          <p>· 이 링크에는 주민등록번호·휴대폰 번호·질병명·약 이름·비밀번호를 담지 않습니다.</p>
          <p>· 각 화면에서 입력하시는 개인정보는 그 화면에서만 쓰이고 저장되지 않습니다.</p>
          <p>
            · 문의: <b className="font-bold text-[#475569]">{payload.fc || '담당 설계사'}</b> · {BRAND.name}
          </p>
          {payload.createdAt ? <p>· 보낸 날짜: {payload.createdAt}</p> : null}
        </footer>
    </PublicPage>
  )
}

/** 진행률 고리 — 완료 비율(0~100)을 파란 호로 보여 준다. */
function ProgressRing({ percent }: { percent: number }): JSX.Element {
  const r = 26
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  return (
    <span className="relative grid h-16 w-16 shrink-0 place-items-center" aria-hidden="true">
      <svg viewBox="0 0 64 64" className="h-16 w-16 -rotate-90">
        <circle cx="32" cy="32" r={r} fill="none" stroke="#e2e8f0" strokeWidth="6" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke="#2272eb"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${(c * clamped) / 100} ${c}`}
        />
      </svg>
      <span className="absolute text-[13px] font-bold tabular-nums text-[#0e1e3a]">{clamped}%</span>
    </span>
  )
}
