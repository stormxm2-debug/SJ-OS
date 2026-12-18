import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus, Trash2, Pencil, Loader2, Crown, X, AlertTriangle } from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import { useAppMode } from '@renderer/navigation/AppModeContext'
import { getCompanyRevenueOverride } from '@renderer/services/commercial/displayOverrideService'
import {
  addEntry,
  updateEntry,
  deleteEntry,
  listEntriesMonth,
  listExcelMonth,
  buildEffectiveMonthly,
  weightedTotal,
  currentMonth,
  todayDate,
  monthOfDate,
  CATEGORY_LABEL,
  CHANNEL_LABEL,
  CHANNEL_OPTIONS,
  SHORT_TERM_RATE,
  summarizeChannels,
  type ContractChannel,
  type ContractEntry,
  type PerformanceEntry,
  type PerformanceCategory
} from '@renderer/services/commercial/performanceRecordsService'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'

/**
 * 모바일 실적관리 v2 — 데스크톱과 같은 실데이터(performance_entries + 관리자 엑셀
 * performance_records)로 전면 재개발. 이전 화면은 서버 미연동 MVP 스텁이었다.
 *
 * - 파란 내 매출 카드(2026-12-18 홈과 같은 단순한 스타일로 개편): 생보 + 손보 + 단기납×60% 환산
 * - 월 이동(◀ ▶), 건별 등록·삭제 (폰에서 바로 입력 — 대표 승인)
 * - 전사 평균 비교 칩 + 관리자 순위 보드(TOP, 금·은·동) — 대표 선택 기능
 */

const RT_TABLES = ['performance_entries', 'performance_records']

function comma(n: number): string {
  return n.toLocaleString('ko-KR')
}
function monthLabel(m: string): string {
  const [y, mm] = m.split('-')
  return `${y}년 ${Number(mm)}월`
}
function moveMonth(m: string, delta: number): string {
  const [y, mm] = m.split('-').map(Number)
  const d = new Date(y, mm - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export default function MobilePerformance(): JSX.Element {
  const { session } = useSession()
  const { mode } = useAppMode()
  // 대표 모드에서만 회사 총매출 표시 override (데모·발표용, 만료 시 자동 복구). 다른 사람엔 실제값.
  const [revOverride, setRevOverride] = useState<number | null>(null)
  useEffect(() => {
    if (mode === 'ceo') void getCompanyRevenueOverride().then(setRevOverride)
    else setRevOverride(null)
  }, [mode])
  const [month, setMonth] = useState(currentMonth())
  const [entries, setEntries] = useState<ContractEntry[]>([])
  const [excel, setExcel] = useState<PerformanceEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showAllRank, setShowAllRank] = useState(false)

  // 건별 등록 폼
  const [formOpen, setFormOpen] = useState(false)
  const [date, setDate] = useState(todayDate())
  const [category, setCategory] = useState<PerformanceCategory>('life')
  const [channel, setChannel] = useState<ContractChannel | ''>('') // 계약 출처 — 필수 선택
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  // 수정 중인 계약 건 (null 이면 새로 등록)
  const [editId, setEditId] = useState<string | null>(null)
  const formRef = useRef<HTMLDivElement | null>(null)

  const load = async (m: string = month): Promise<void> => {
    setLoading(true)
    const [en, ex] = await Promise.all([listEntriesMonth(m), listExcelMonth(m)])
    if (en.ok) {
      setEntries(en.data)
      setNotice(null)
    } else {
      setEntries([])
      setNotice(en.message)
    }
    setExcel(ex.ok ? ex.data : [])
    setLoading(false)
  }
  useEffect(() => {
    void load(month)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month])
  useRealtimeSync(RT_TABLES, () => void load())

  // 유효 실적: 관리자 엑셀 우선, 없으면 본인 건별 합산 (데스크톱과 동일 규칙)
  const effective = useMemo(() => buildEffectiveMonthly(excel, entries), [excel, entries])
  const mine = effective.find((e) => e.staffId === session.id)
  const myTotal = mine ? weightedTotal(mine) : 0
  const myEntries = useMemo(
    () => entries.filter((e) => e.staffId === session.id).sort((a, b) => b.entryDate.localeCompare(a.entryDate)),
    [entries, session.id]
  )
  const myChannels = useMemo(() => summarizeChannels(myEntries), [myEntries])
  const ranked = useMemo(() => [...effective].sort((a, b) => weightedTotal(b) - weightedTotal(a)), [effective])
  const companyTotalReal = useMemo(() => ranked.reduce((s, e) => s + weightedTotal(e), 0), [ranked])
  // 대표 모드 + override 활성 시 그 값으로 (대표 본인 화면만).
  const companyTotalShown = mode === 'ceo' && revOverride != null ? revOverride : companyTotalReal
  const avg = effective.length > 0 ? Math.round(effective.reduce((s, e) => s + weightedTotal(e), 0) / effective.length) : 0
  const diff = myTotal - avg

  const submit = async (): Promise<void> => {
    if (!channel) {
      setError('계약 출처(지인/소개/DB)를 선택해 주세요.')
      return
    }
    const amt = Number(amount.replace(/[^0-9]/g, ''))
    if (!amt) {
      setError('보험료 금액을 입력해 주세요.')
      return
    }
    setBusy(true)
    const input = { entryDate: date, category, channel, amount: amt, memo: memo.trim() || undefined }
    const r = editId ? await updateEntry(editId, input) : await addEntry(input)
    setBusy(false)
    if (!r.ok) {
      setError(r.message)
      return
    }
    setError(null)
    setChannel('') // 다음 건도 의식적으로 선택하도록 초기화
    setAmount('')
    setMemo('')
    setEditId(null)
    setFormOpen(false)
    const m = monthOfDate(date)
    if (m !== month) setMonth(m)
    else void load()
  }

  // 목록의 연필 버튼 — 등록 칸에 그 건의 내용을 채워 수정한다
  const startEdit = (e: ContractEntry): void => {
    setEditId(e.id)
    setDate(e.entryDate)
    setCategory(e.category)
    setChannel(e.channel ?? '')
    setAmount(comma(e.amount))
    setMemo(e.memo ?? '')
    setError(null)
    setFormOpen(true)
    window.setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }
  const closeForm = (): void => {
    setFormOpen(false)
    if (editId) {
      // 수정하다 닫으면 채워 둔 내용을 비운다 (다음 새 등록에 섞이지 않게)
      setEditId(null)
      setDate(todayDate())
      setChannel('')
      setAmount('')
      setMemo('')
    }
    setError(null)
  }

  const del = async (e: ContractEntry): Promise<void> => {
    if (typeof window !== 'undefined' && !window.confirm(`${e.entryDate} · ${CATEGORY_LABEL[e.category]} ${comma(e.amount)}원 건을 삭제할까요?`)) return
    const r = await deleteEntry(e.id)
    if (!r.ok) {
      setError(r.message)
      return
    }
    if (editId === e.id) closeForm()
    void load()
  }

  // 칩(분류·출처) — 홈과 같은 단순한 스타일: 고르면 파랑, 아니면 연회색
  const chip = (on: boolean): string =>
    ['rounded-full px-3.5 py-2 text-[13px] font-bold transition', on ? 'bg-[#2272eb] text-white' : 'bg-[#f1f5f9] text-[#475569]'].join(' ')

  return (
    <div className="space-y-3 text-[#0e1e3a]">
      {/* ─── 제목 + 달 이동 (홈 '오늘 한눈에'와 같은 큰 제목) ─── */}
      <div className="flex items-center justify-between gap-2 px-1">
        <h1 className="text-[22px] font-extrabold leading-snug text-[#0e1e3a]">매출현황</h1>
        <div className="flex items-center rounded-full bg-white px-1 py-0.5 ring-1 ring-[#e2e8f0]">
          <button type="button" onClick={() => setMonth((m) => moveMonth(m, -1))} aria-label="이전 달" className="rounded-full p-1.5 text-[#64748b] active:bg-[#f1f5f9]">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="px-1 text-[14px] font-bold text-[#0e1e3a]">{monthLabel(month)}</span>
          <button type="button" onClick={() => setMonth((m) => moveMonth(m, 1))} aria-label="다음 달" className="rounded-full p-1.5 text-[#64748b] active:bg-[#f1f5f9]">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {notice ? (
        <div className="flex items-start gap-2 rounded-2xl bg-[#fef3c7] px-4 py-3 text-[13px] text-[#92400e]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {notice}
        </div>
      ) : null}

      {/* ─── 내 매출 (홈 '다음 일정'과 같은 파란 카드) ─── */}
      <div className="rounded-[22px] bg-[#2272eb] p-5 text-white">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-white/85">
          <span>내 매출 · 단기납 {Math.round(SHORT_TERM_RATE * 100)}% 환산</span>
          <span className="ml-auto rounded-full bg-white/20 px-2.5 py-0.5 text-[11px] font-bold text-white">
            {mine ? (mine.source === 'excel' ? '관리자 확정' : `직접 입력 ${mine.contractCount}건`) : '입력 없음'}
          </span>
        </div>
        {loading ? (
          <div className="flex items-center gap-2 py-3 text-[15px] font-semibold text-white/85">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : (
          <>
            <div className="mt-1 text-[30px] font-extrabold tabular-nums leading-tight text-white">{comma(myTotal)}원</div>
            <div className="mt-4 space-y-1.5 border-t border-white/25 pt-3">
              {[
                { label: '생명보험', value: mine?.life ?? 0, extra: null as string | null },
                { label: '손해보험', value: mine?.nonLife ?? 0, extra: null as string | null },
                {
                  label: '단기납종신',
                  value: mine?.shortTerm ?? 0,
                  extra: mine && mine.shortTerm > 0 ? `${comma(Math.round(mine.shortTerm * SHORT_TERM_RATE))}원 반영` : null
                }
              ].map((r) => (
                <div key={r.label} className="flex items-baseline gap-2">
                  <span className="text-[14px] font-semibold text-white/85">{r.label}</span>
                  {r.extra ? <span className="text-[11px] font-semibold text-white/70">{r.extra}</span> : null}
                  <span className="ml-auto text-[16px] font-extrabold tabular-nums text-white">{comma(r.value)}원</span>
                </div>
              ))}
            </div>
            {/* 전사 평균 비교 (데이터가 2명 이상 보일 때만) */}
            {effective.length >= 2 ? (
              <div className="mt-3 rounded-xl bg-white/15 px-3 py-2 text-[13px] font-semibold text-white">
                평균({comma(avg)}원)보다 <span className="font-extrabold">{comma(Math.abs(diff))}원 {diff >= 0 ? '많아요' : '적어요'}</span>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* ─── 회사 전체 + 직원 순위 — 전 직원 상호 공개 (대표 지시) ─── */}
      {ranked.length > 0 ? (
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
          <div className="text-[13px] font-bold text-[#64748b]">회사 전체 매출</div>
          <div className="mt-0.5 text-[22px] font-extrabold tabular-nums text-[#0e1e3a]">{comma(companyTotalShown)}원</div>
          <div className="mb-1 mt-4 flex items-center gap-1 border-t border-[#e2e8f0] pt-3 text-[13px] font-bold text-[#64748b]">
            직원 순위 <span className="font-semibold">· {ranked.length}명</span>
          </div>
          {(showAllRank ? ranked : ranked.slice(0, 5)).map((e, i) => {
            const isMe = e.staffId === session.id
            return (
              <div key={e.staffId} className={['-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5', isMe ? 'bg-[#e8f3ff]' : ''].join(' ')}>
                <span className={['w-6 shrink-0 text-center text-[16px] font-extrabold tabular-nums', i < 3 ? 'text-[#2272eb]' : 'text-[#94a3b8]'].join(' ')}>
                  {i === 0 ? <Crown className="mx-auto h-4 w-4 text-[#c6982f]" /> : i + 1}
                </span>
                <span className="min-w-0 truncate text-[16px] font-bold text-[#0e1e3a]">
                  {e.staffName || '이름 미상'}
                  {isMe ? <span className="ml-1.5 text-[12px] font-bold text-[#2272eb]">나</span> : null}
                </span>
                {e.source === 'excel' ? <span className="shrink-0 text-[11px] font-semibold text-[#64748b]">확정</span> : null}
                <span className="ml-auto shrink-0 text-[15px] font-extrabold tabular-nums text-[#0e1e3a]">{comma(weightedTotal(e))}원</span>
              </div>
            )
          })}
          {ranked.length > 5 ? (
            <button type="button" onClick={() => setShowAllRank((v) => !v)} className="mt-1 w-full rounded-xl bg-[#f1f5f9] py-2.5 text-center text-[13px] font-bold text-[#2272eb]">
              {showAllRank ? '접기' : `전체 ${ranked.length}명 보기`}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* ─── 건별 등록 ─── */}
      {!formOpen ? (
        <button
          type="button"
          onClick={() => {
            setFormOpen(true)
            setError(null)
          }}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] py-3.5 text-[16px] font-extrabold text-white active:brightness-110"
        >
          <Plus className="h-5 w-5" /> 계약 실적 등록
        </button>
      ) : (
        <div ref={formRef} className={['scroll-mt-3 rounded-[22px] border bg-white px-5 py-4 text-[#0e1e3a]', editId ? 'border-[#f59e0b]' : 'border-[#e2e8f0]'].join(' ')}>
          <div className="mb-3 flex items-center justify-between">
            <div className="text-[16px] font-extrabold text-[#0e1e3a]">{editId ? '계약 실적 수정' : '계약 실적 등록'}</div>
            <button type="button" onClick={closeForm} aria-label="닫기" className="rounded-full p-1 text-[#64748b]">
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="mb-1.5 text-[13px] font-bold text-[#64748b]">종류</div>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {(Object.keys(CATEGORY_LABEL) as PerformanceCategory[]).map((c) => (
              <button key={c} type="button" onClick={() => setCategory(c)} className={chip(category === c)}>
                {CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
          <div className="mb-1.5 text-[13px] font-bold text-[#64748b]">
            계약 출처 <span className="text-[#be123c]">*</span>
          </div>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {CHANNEL_OPTIONS.map((c) => (
              <button key={c} type="button" onClick={() => setChannel(c)} className={chip(channel === c)}>
                {CHANNEL_LABEL[c]}계약
              </button>
            ))}
          </div>
          <div className="mb-2 grid grid-cols-2 gap-2">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-[14px] text-[#0e1e3a]"
            />
            <input
              inputMode="numeric"
              value={amount}
              onChange={(e) => {
                const raw = e.target.value.replace(/[^0-9]/g, '')
                setAmount(raw ? comma(Number(raw)) : '')
              }}
              placeholder="보험료 (원)"
              className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-right text-[14px] tabular-nums text-[#0e1e3a] placeholder:text-[#94a3b8]"
            />
          </div>
          <input
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="메모 (선택) — 고객명·상품명 등"
            className="mb-2 w-full rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-[14px] text-[#0e1e3a] placeholder:text-[#94a3b8]"
          />
          {category === 'short-term' ? (
            <p className="mb-2 text-[12px] text-[#92400e]">단기납종신은 총매출에 {Math.round(SHORT_TERM_RATE * 100)}%로 환산 반영됩니다.</p>
          ) : null}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] py-3 text-[15px] font-extrabold text-white active:brightness-110 disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : editId ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />} {editId ? '수정 저장' : '등록'}
          </button>
        </div>
      )}
      {error ? <p className="text-center text-[13px] font-semibold text-[#be123c]">{error}</p> : null}

      {/* ─── 내 건별 계약 목록 ─── */}
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-bold text-[#64748b]">내 계약 내역</span>
          <span className="text-[13px] font-extrabold text-[#2272eb]">{myEntries.length}건</span>
          {myEntries.length > 0 ? (
            <span className="ml-auto text-[12px] font-semibold text-[#64748b]">
              {CHANNEL_OPTIONS.map((c) => `${CHANNEL_LABEL[c]} ${myChannels[c].count}`).join(' · ')}
              {myChannels.unclassified.count > 0 ? ` · 미분류 ${myChannels.unclassified.count}` : ''}
            </span>
          ) : null}
        </div>
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-[14px] font-semibold text-[#94a3b8]">
            <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
          </div>
        ) : myEntries.length === 0 ? (
          <div className="py-4 text-[15px] font-semibold text-[#64748b]">{monthLabel(month)}에 등록한 계약이 없어요</div>
        ) : (
          <div className="mt-1 divide-y divide-[#f1f5f9]">
            {myEntries.map((e) => (
              <div key={e.id} className={['-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5', editId === e.id ? 'bg-[#fef3c7]' : ''].join(' ')}>
                <span className="w-11 shrink-0 text-[13px] font-semibold tabular-nums text-[#64748b]">{e.entryDate.slice(5).replace('-', '/')}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-extrabold tabular-nums text-[#0e1e3a]">{comma(e.amount)}원</span>
                  <span className="block truncate text-[12px] font-semibold text-[#64748b]">
                    {CATEGORY_LABEL[e.category]} · {e.channel ? CHANNEL_LABEL[e.channel] : '미분류'}
                    {e.memo ? ` · ${e.memo}` : ''}
                  </span>
                </span>
                <button type="button" onClick={() => startEdit(e)} aria-label="수정" className="shrink-0 rounded-lg p-2 text-[#64748b] active:text-[#2272eb]">
                  <Pencil className="h-4 w-4" />
                </button>
                <button type="button" onClick={() => void del(e)} aria-label="삭제" className="shrink-0 rounded-lg p-2 text-[#94a3b8] active:text-[#be123c]">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
        {mine?.source === 'excel' ? (
          <p className="mt-2 text-[12px] text-[#64748b]">이 달은 관리자 확정치가 먼저 적용돼요 (건별 내역은 참고용).</p>
        ) : null}
      </div>
    </div>
  )
}
