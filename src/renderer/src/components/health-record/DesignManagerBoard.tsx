import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ArrowRight, Check, ChevronDown, Copy, FileText, ListChecks, Lock } from 'lucide-react'
import { copyText } from '@renderer/services/share/clipboard'
import type { DisclosureReport } from '@renderer/services/health-record/disclosureCheck'
import type { CareRecord } from '@renderer/services/health-record/careWorkspace'
import {
  buildDesignManagerBoard,
  buildHandoffPayload,
  buildKakaoSummary,
  buildSendGate,
  type BoardCheckState,
  type BoardDiseaseCard,
  type BoardVisitCost
} from '@renderer/services/health-record/designManagerBoard'

/**
 * AI 설계매니저 1단계 — 한 화면 상담판.
 *   상단: 고지 후보 · 필수 확인 요약 + 건강체·간편(3.x.5) '검토 후보'(확정 아님)
 *   중앙: 질환별 카드(날짜 · 치료 · 약 · 확인된 수술 · 비용 항목명) — 원본에 없는 항목은 '자료 없음'
 *   하단: 인라인 확인 질문 · 원본 펼치기 · 카톡 3줄 요약(민감 정보 제외) · 확인값 복사 · ① 보험금 발굴 연결
 *
 * 흰 카드 + 고정 hex 색(CLAUDE.md 색상 규칙).
 */

interface Props {
  records: CareRecord[]
  disclosure: DisclosureReport
  /** 원본 응답 JSON(펼치기용, 선택) */
  rawText?: string
  customerName?: string
  /** 기존 ① 보험금 발굴 / 청구 검토 이동 버튼 */
  onOpenClaimFinder?: () => void
  /** 0원 심평원 PDF 업로드(기존 업로드 패널)로 이동 */
  onOpenUploadFallback?: () => void
  /** 다른 결과로 바뀌면 체크·복사 상태 초기화 */
  resetKey?: string
  /** 테스트용 기준일 주입 */
  today?: Date
}

const fmtYmd = (ymd: string): string =>
  /^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : '날짜 확인 필요'
const won = (n: number): string => `${n.toLocaleString('ko-KR')}원`
const cardCostText = (c: BoardVisitCost): string => {
  if (!c.hasAny) return '비용 항목 자료 없음'
  const parts = [`본인부담금 ${won(c.deductible)}`]
  if (c.total !== null) parts.push(`총진료비 ${won(c.total)}`)
  if (c.publicCharge !== null) parts.push(`공단부담금 ${won(c.publicCharge)}`)
  return parts.join(' · ')
}
const visitCostText = (c: BoardVisitCost): string => {
  if (!c.hasAny) return '비용 자료 없음'
  const parts = [`본인부담금 ${won(c.deductible)}`]
  if (c.total !== null) parts.push(`총액 ${won(c.total)}`)
  if (c.publicCharge !== null) parts.push(`공단부담 ${won(c.publicCharge)}`)
  return parts.join(' · ')
}

function DiseaseCard({ card: c }: { card: BoardDiseaseCard }): JSX.Element {
  const dateRange =
    c.firstDate && c.lastDate
      ? c.firstDate === c.lastDate
        ? fmtYmd(c.firstDate)
        : `${fmtYmd(c.firstDate)} ~ ${fmtYmd(c.lastDate)}`
      : '날짜 확인 필요'
  return (
    <article className="min-w-0 rounded-2xl border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a]" data-testid="dm-disease-card">
      <header className="flex flex-wrap items-center gap-1.5">
        <h5 className="min-w-0 break-words text-[15px] font-extrabold text-[#0e1e3a]">{c.disease}</h5>
        <span
          data-testid="dm-card-code"
          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${c.code ? 'bg-[#e0f2fe] text-[#075985]' : 'bg-[#fef3c7] text-[#92400e]'}`}
        >
          {c.code ? `상병코드 ${c.code}` : '상병코드 자료 없음'}
        </span>
        {c.side !== '미확인' ? (
          <span className="rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[11px] font-bold text-[#475569]">{c.side}</span>
        ) : null}
        {c.disclosureTags.map((t) => (
          <span key={t} className="rounded-full bg-[#ffe4e6] px-2 py-0.5 text-[11px] font-bold text-[#be123c]">
            고지 후보 · {t}
          </span>
        ))}
      </header>
      <p className="mt-1 text-[12px] font-semibold text-[#64748b]">
        {dateRange} · 총 {c.visitCount}회 · {c.treatmentSummary}
      </p>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12.5px] leading-5">
        <dt className="font-bold text-[#475569]">확인된 수술</dt>
        <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]">
          {c.surgeryNames.length ? c.surgeryNames.join(', ') : '자료 없음'}
        </dd>
        <dt className="font-bold text-[#475569]">약</dt>
        <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]">
          {c.medications.length
            ? c.medications.map((m) => (m.days > 0 ? `${m.name} ${m.days}일` : m.name)).join(' · ')
            : '처방약 자료 없음'}
        </dd>
        <dt className="font-bold text-[#475569]">비용</dt>
        <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]" data-testid="dm-card-cost">
          {cardCostText(c.costTotals)}
        </dd>
      </dl>
      <ul className="mt-2 space-y-1 border-t border-[#eef2f7] pt-2">
        {c.visits.map((v) => (
          <li key={v.key} className="break-words text-[12px] leading-snug text-[#334155]">
            <span className="font-bold text-[#0e1e3a]">{v.dateLabel}</span> · {v.hospital} ·{' '}
            {v.kind === '입원' ? (v.admissionDays ? `입원 ${v.admissionDays}일` : '입원 · 일수 확인 필요') : v.kind}
            {v.surgeryNames.length ? ` · 수술 ${v.surgeryNames.join(', ')}` : v.surgeryNote ? ` · ${v.surgeryNote}` : ''}
            {v.medications.length
              ? ` · 약 ${v.medications.map((m) => (m.days > 0 ? `${m.name} ${m.days}일` : m.name)).join(', ')}`
              : ''}
            {' · '}
            {visitCostText(v.cost)}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11.5px] leading-snug text-[#64748b]" data-testid="dm-card-missing">
        자료 없음(원본 미제공): {c.missingFields.join(' · ')}
      </p>
    </article>
  )
}

export default function DesignManagerBoard({
  records,
  disclosure,
  rawText,
  customerName,
  onOpenClaimFinder,
  onOpenUploadFallback,
  resetKey,
  today
}: Props): JSX.Element {
  const [checks, setChecks] = useState<BoardCheckState>({})
  const [kakaoCopied, setKakaoCopied] = useState(false)
  const [handoffCopied, setHandoffCopied] = useState(false)
  const [copyNote, setCopyNote] = useState('')

  useEffect(() => {
    setChecks({})
    setKakaoCopied(false)
    setHandoffCopied(false)
    setCopyNote('')
  }, [resetKey])

  const board = useMemo(() => buildDesignManagerBoard(records, { disclosure, today }), [records, disclosure, today])
  const gate = useMemo(() => buildSendGate(board.confirmItems, checks), [board.confirmItems, checks])
  const kakao = useMemo(() => buildKakaoSummary(board, gate), [board, gate])
  const rc = board.summary.reviewCandidate
  const progress = gate.totalBlocking ? Math.round((gate.confirmedCount / gate.totalBlocking) * 100) : 100

  const toggle = (id: string): void => setChecks((prev) => ({ ...prev, [id]: !prev[id] }))
  const copyKakao = (): void => {
    if (gate.blocked) return
    void copyText(kakao.text).then((ok) => {
      if (!ok) {
        setCopyNote('복사에 실패했습니다. 아래 3줄 요약 미리보기를 직접 선택해 복사하세요.')
        return
      }
      setKakaoCopied(true)
      setCopyNote('카톡 3줄 요약을 복사했습니다. (병명·약명·민감 진료내용 제외)')
      window.setTimeout(() => setKakaoCopied(false), 2000)
    })
  }
  const copyHandoff = (): void => {
    if (gate.blocked) return
    const text = JSON.stringify(buildHandoffPayload(board, gate, { customerName }), null, 2)
    void copyText(text).then((ok) => {
      if (!ok) {
        setCopyNote('복사에 실패했습니다.')
        return
      }
      setHandoffCopied(true)
      setCopyNote('2단계 인계용 확인값을 복사했습니다. (민감 상세 제외 최소 요약)')
      window.setTimeout(() => setHandoffCopied(false), 2000)
    })
  }
  const scrollToConfirm = (): void => {
    document.getElementById('dm-confirm-list')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  return (
    <section
      className="mt-3 space-y-3 rounded-[22px] border border-[#e2e8f0] bg-white p-3 text-[#0e1e3a] sm:p-5"
      aria-label="AI 설계매니저 1단계 한 화면 상담판"
      data-testid="dm-board"
    >
      {/* 헤더 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11px] font-black text-[#1b64da]">AI 설계매니저 · 1단계</span>
        <h3 className="text-[17px] font-black text-[#0e1e3a]">한 화면 상담판</h3>
        <span className="ml-auto text-[12px] font-bold text-[#64748b]" data-testid="dm-source-count">
          {customerName ? `${customerName} · ` : ''}진료기록 {board.summary.totalRecords}건
          {board.summary.undatedCount > 0 ? ` · 날짜 미확인 ${board.summary.undatedCount}건` : ''}
        </span>
      </div>
      <p className="text-[12.5px] leading-5 text-[#64748b]">
        진료내역 원본만으로 정리했습니다. 원본에 없는 부상병·수술코드·검사수치는 추정하지 않고 ‘자료 없음’으로 표시합니다.
      </p>

      {/* ── 상단: 고지 후보 · 필수 확인 · 검토 후보 ── */}
      <div className="grid grid-cols-1 gap-2 lg:grid-cols-3" data-testid="dm-top">
        <div className="min-w-0 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] p-3" data-testid="dm-top-disclosure">
          <div className="flex items-baseline justify-between gap-2">
            <h4 className="text-[13px] font-extrabold text-[#0e1e3a]">고지 후보</h4>
            <span className="text-[11.5px] font-bold text-[#64748b]">확인 필요 {board.summary.disclosureCheckCount}건</span>
          </div>
          <p className="mt-1">
            <strong className="text-[26px] font-black leading-none text-[#0e1e3a]" data-testid="dm-need-count">
              {board.summary.disclosureNeedCount}
            </strong>
            <span className="ml-1 text-[13px] font-bold text-[#334155]">건</span>
          </p>
          <ul className="mt-2 space-y-1">
            {board.summary.questions.map((q) => (
              <li key={q.id} className="flex items-start justify-between gap-2 text-[12px] leading-tight">
                <span className="min-w-0 font-semibold text-[#334155]">{q.title}</span>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold ${
                    q.status === 'need'
                      ? 'bg-[#ffe4e6] text-[#be123c]'
                      : q.status === 'check'
                        ? 'bg-[#fef3c7] text-[#92400e]'
                        : 'bg-[#f1f5f9] text-[#475569]'
                  }`}
                >
                  {q.statusLabel}
                  {q.status !== 'none' ? ` ${q.needCount + q.checkCount}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="min-w-0 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] p-3" data-testid="dm-top-confirm">
          <div className="flex items-baseline justify-between gap-2">
            <h4 className="text-[13px] font-extrabold text-[#0e1e3a]">필수 확인</h4>
            <span className="text-[11.5px] font-bold text-[#64748b]">총 {gate.totalBlocking}건</span>
          </div>
          <p className="mt-1">
            <strong className="text-[26px] font-black leading-none text-[#0e1e3a]" data-testid="dm-pending-count">
              {gate.pendingCount}
            </strong>
            <span className="ml-1 text-[13px] font-bold text-[#334155]">건 남음</span>
          </p>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#e2e8f0]" aria-hidden="true">
            <div
              className={`h-full rounded-full transition-all ${gate.blocked ? 'bg-[#d97706]' : 'bg-[#059669]'}`}
              style={{ width: `${progress}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11.5px] leading-snug text-[#64748b]">
            고지에 영향 주는 미확인 항목만 카톡 요약·확인값 복사를 잠급니다. 체크하면 바로 열립니다.
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] p-3" data-testid="dm-top-review">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-[13px] font-extrabold text-[#0e1e3a]">건강체·간편(3.x.5)</h4>
            <span
              className="rounded-full border border-[#93c5fd] bg-[#e0f2fe] px-2 py-0.5 text-[11px] font-black text-[#075985]"
              data-testid="dm-review-badge"
            >
              {rc.badge}
            </span>
          </div>
          <p className="mt-1 break-words text-[17px] font-black leading-tight text-[#0e1e3a]" data-testid="dm-review-grade">
            {rc.gradeLabel}
          </p>
          <p className="mt-0.5 break-words text-[12.5px] font-bold text-[#1957c2]" data-testid="dm-review-plan">
            {rc.planLabel}
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {rc.reasons.map((r) => (
              <li key={r} className="flex items-start gap-1 text-[11.5px] leading-snug text-[#334155]">
                <Check className="mt-0.5 h-3 w-3 shrink-0 text-[#1d6fe2]" aria-hidden="true" />
                <span className="min-w-0 break-words">{r}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 flex items-start gap-1 text-[11.5px] leading-snug text-[#92400e]" data-testid="dm-review-caution">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>확정 아님 · {rc.caution}.</span>
          </p>
        </div>
      </div>

      {/* ── 중앙: 질환별 카드 ── */}
      <section aria-labelledby="dm-cards-title" data-testid="dm-cards">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <h4 id="dm-cards-title" className="text-[14px] font-extrabold text-[#0e1e3a]">
            질환별 카드 <span className="text-[12px] font-bold text-[#64748b]">{board.cards.length}개 · 최근 순</span>
          </h4>
          <span className="text-[11.5px] text-[#64748b]">날짜 · 치료 · 약 · 확인된 수술 · 비용(항목명)</span>
        </div>
        {board.cards.length === 0 ? (
          <p className="mt-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[13px] text-[#64748b]">
            조회된 진료기록이 없습니다. 아래 ‘조회가 안 되거나 빠진 기록이 있을 때’에서 0원 PDF 업로드나 문답으로 상담을 이어갈 수 있습니다.
          </p>
        ) : (
          <div className="mt-2 grid grid-cols-1 gap-2 xl:grid-cols-2">
            {board.cards.map((c) => (
              <DiseaseCard key={c.id} card={c} />
            ))}
          </div>
        )}
      </section>

      {/* ── 하단: 확인 질문 · 복사 · 원본 펼치기 ── */}
      <section className="rounded-2xl border border-[#e2e8f0] bg-white p-3" aria-labelledby="dm-confirm-title" data-testid="dm-confirm">
        <div className="flex flex-wrap items-center gap-2">
          <ListChecks className="h-4 w-4 text-[#1d6fe2]" aria-hidden="true" />
          <h4 id="dm-confirm-title" className="text-[14px] font-extrabold text-[#0e1e3a]">
            확인 질문
          </h4>
          <span className="text-[12px] text-[#64748b]">고지에 영향 주는 항목만 체크하면 전송이 바로 열립니다.</span>
        </div>
        <p
          role="status"
          data-testid="dm-gate-banner"
          className={`mt-2 rounded-xl border px-3 py-2 text-[12.5px] font-semibold leading-snug ${
            gate.blocked ? 'border-[#fcd34d] bg-[#fffbeb] text-[#92400e]' : 'border-[#6ee7b7] bg-[#ecfdf5] text-[#065f46]'
          }`}
        >
          {gate.blocked
            ? `고지에 영향 주는 미확인 항목 ${gate.pendingCount}건이 있어 카톡 요약·확인값 복사를 잠갔습니다. 아래 항목을 체크하면 바로 열립니다.`
            : '필수 확인을 마쳤습니다 — 카톡 3줄 요약과 확인값 복사가 열렸습니다.'}
        </p>

        <ul id="dm-confirm-list" className="mt-2 space-y-1.5">
          {board.confirmItems.map((item) => {
            const on = checks[item.id] === true
            return (
              <li key={item.id}>
                <label
                  className={`flex cursor-pointer items-start gap-2 rounded-xl border p-2.5 ${
                    on ? 'border-[#93c5fd] bg-[#eff6ff]' : 'border-[#e2e8f0] bg-[#f8fafc] hover:border-[#93c5fd]'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-5 w-5 shrink-0 accent-[#1d6fe2]"
                    checked={on}
                    onChange={() => toggle(item.id)}
                    data-testid={`dm-confirm-${item.id}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[13px] font-bold leading-snug text-[#0e1e3a]">{item.label}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                          item.affectsDisclosure ? 'bg-[#fef3c7] text-[#92400e]' : 'bg-[#f1f5f9] text-[#475569]'
                        }`}
                      >
                        {item.affectsDisclosure ? '고지 영향 · 차단' : '참고 · 차단 아님'}
                      </span>
                      <span className="min-w-0 break-words text-[11.5px] leading-snug text-[#64748b]">{item.reason}</span>
                    </span>
                  </span>
                </label>
              </li>
            )
          })}
        </ul>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={copyKakao}
            disabled={gate.blocked}
            data-testid="dm-copy-kakao"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-[#1d6fe2] px-3.5 py-2 text-[13px] font-extrabold text-white shadow-[0_2px_10px_rgba(29,111,226,0.22)] hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#64748b] disabled:shadow-none"
          >
            {gate.blocked ? <Lock className="h-4 w-4" aria-hidden="true" /> : kakaoCopied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            {kakaoCopied ? '복사됨!' : '카톡 3줄 요약 복사'}
          </button>
          <button
            type="button"
            onClick={copyHandoff}
            disabled={gate.blocked}
            data-testid="dm-copy-handoff"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[#cfe3ff] bg-white px-3.5 py-2 text-[13px] font-bold text-[#1957c2] hover:border-[#1d6fe2] disabled:cursor-not-allowed disabled:border-[#e2e8f0] disabled:bg-[#f1f5f9] disabled:text-[#94a3b8]"
          >
            {gate.blocked ? <Lock className="h-4 w-4" aria-hidden="true" /> : handoffCopied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
            {handoffCopied ? '복사됨!' : '확인값 복사 (2단계 인계)'}
          </button>
          {onOpenClaimFinder ? (
            <button
              type="button"
              onClick={onOpenClaimFinder}
              data-testid="dm-open-claim-finder"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-3.5 py-2 text-[13px] font-bold text-[#0e1e3a] hover:bg-[#f8fafc]"
            >
              ① 보험금 발굴·청구 검토
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {gate.blocked ? (
          <p className="mt-1.5 text-[11.5px] font-semibold text-[#92400e]" data-testid="dm-gate-note">
            미확인 {gate.pendingCount}건(고지 영향)을 확인하면 두 복사 버튼이 바로 열립니다. 참고 항목은 차단하지 않습니다.
          </p>
        ) : null}
        {copyNote ? (
          <p role="status" className="mt-1.5 text-[12px] font-semibold text-[#065f46]" data-testid="dm-copy-note">
            {copyNote}
          </p>
        ) : null}

        <div className="mt-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
          <p className="text-[11.5px] font-bold text-[#475569]">카톡 3줄 요약 미리보기 — 병명·약명·민감 진료내용 제외</p>
          <ol className="mt-1 space-y-0.5 text-[12.5px] leading-snug text-[#334155]" data-testid="dm-kakao-preview">
            {kakao.lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
        </div>

        <details className="mt-2 rounded-xl border border-[#e2e8f0] px-3" data-testid="dm-source">
          <summary className="flex min-h-11 cursor-pointer items-center gap-1.5 text-[13px] font-bold text-[#334155]">
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
            원본 펼치기 — 고지 문항별 근거 · 원본 자료
          </summary>
          <div className="space-y-2 pb-2">
            {board.summary.questions.map((q) => (
              <div key={q.id}>
                <p className="text-[12.5px] font-bold text-[#0e1e3a]">
                  {q.title} · {q.statusLabel}
                  {q.hits.length ? ` (${q.hits.length}건)` : ''}
                </p>
                {q.hits.length ? (
                  <ul className="mt-0.5 space-y-0.5">
                    {q.hits.map((h) => (
                      <li key={h.key} className="break-words text-[12px] leading-snug text-[#475569]">
                        {h.date ? fmtYmd(h.date) : '날짜 미확인'} · {h.hospital} · {h.disease} — {h.reason}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-[#64748b]">걸린 기록 없음</p>
                )}
              </div>
            ))}
            {rawText ? (
              <details>
                <summary className="min-h-9 cursor-pointer text-[12.5px] font-bold text-[#334155]">원본 JSON 펼치기</summary>
                <pre className="mt-1 max-h-80 overflow-auto rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2 text-[11.5px] leading-5 text-[#334155]">
                  {rawText}
                </pre>
              </details>
            ) : null}
          </div>
        </details>

        <div className="mt-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5" data-testid="dm-fallback">
          <p className="text-[12.5px] font-extrabold text-[#0e1e3a]">조회가 안 되거나 빠진 기록이 있을 때</p>
          <ul className="mt-1 space-y-1.5 text-[12px] leading-snug text-[#334155]">
            {board.fallback.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 flex-1">
                  <b className="text-[#0e1e3a]">{f.title}</b> — {f.description}
                </span>
                {f.id === 'pdf' && onOpenUploadFallback ? (
                  <button
                    type="button"
                    onClick={onOpenUploadFallback}
                    data-testid="dm-open-upload"
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[12px] font-bold text-[#0e1e3a]"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    업로드로 이동
                  </button>
                ) : null}
                {f.id === 'qa' ? (
                  <button
                    type="button"
                    onClick={scrollToConfirm}
                    data-testid="dm-open-qa"
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[12px] font-bold text-[#0e1e3a]"
                  >
                    확인 질문으로 이동
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <p className="text-[11.5px] leading-snug text-[#64748b]" data-testid="dm-disclaimer">
        {board.disclaimer}
      </p>
    </section>
  )
}
