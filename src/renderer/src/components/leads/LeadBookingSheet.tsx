import { BRAND } from '@renderer/brand/brand'
import { useMemo, useState } from 'react'
import { CalendarPlus, Loader2, X, MessageCircle } from 'lucide-react'
import type { Lead } from '@renderer/services/commercial/leadService'
import { saveLeadNote, updateLeadStatus } from '@renderer/services/commercial/leadService'
import { supabaseScheduleAdapter } from '@renderer/services/commercial/supabaseScheduleAdapter'

/**
 * 상담 잡기 — 통화 중 순서대로 묻고 바로 내 일정표에 등록한다.
 *  ① 자기소개 → ② 평일/주말? → ③ 오전/오후? → ④ 날짜·시간(예: 토요일 3시)
 * 저장하면: 일정표에 'AP 또는 1차만남 · 고객명'(장소·연락처·DB 정보 메모) 추가,
 * DB 상태는 '약속잡힘', FC 메모 맨 위에 "상담 약속: 12/6(토) 오후 3:00" 기록.
 */

type DayKind = 'weekday' | 'weekend'
type Half = 'am' | 'pm'

const AM_TIMES = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']
const PM_TIMES = ['13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00']
const WD = ['일', '월', '화', '수', '목', '금', '토']

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function timeLabel(t: string): string {
  const [h, m] = t.split(':').map(Number)
  const half = h < 12 ? '오전' : '오후'
  const hh = h % 12 === 0 ? 12 : h % 12
  return `${half} ${hh}시${m ? ` ${m}분` : ''}`
}

export default function LeadBookingSheet({
  lead,
  address,
  details,
  myName,
  onClose,
  onBooked
}: {
  lead: Lead
  /** 만남 장소 후보 (DB 메모의 주소) */
  address: string
  /** 일정 메모에 넣을 DB 정보 한 줄 */
  details: string
  myName: string
  onClose: () => void
  onBooked: (info: { note: string }) => void
}): JSX.Element {
  // 어떤 만남으로 잡을지 — AP(첫 인사·증권 수령) 또는 1차만남(보장분석 설명)
  const [kind, setKind] = useState<'ap' | 'meeting-1'>('meeting-1')
  const [dayKind, setDayKind] = useState<DayKind | null>(null)
  const [half, setHalf] = useState<Half | null>(null)
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [place, setPlace] = useState(address)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // 앞으로 3주 — 평일/주말에 맞는 날만
  const days = useMemo(() => {
    const out: Date[] = []
    const base = new Date()
    base.setHours(0, 0, 0, 0)
    for (let i = 0; i < 21; i += 1) {
      const d = new Date(base)
      d.setDate(base.getDate() + i)
      const weekend = d.getDay() === 0 || d.getDay() === 6
      if (!dayKind || (dayKind === 'weekend') === weekend) out.push(d)
    }
    return out.slice(0, dayKind === 'weekend' ? 6 : 10)
  }, [dayKind])
  const times = half === 'am' ? AM_TIMES : half === 'pm' ? PM_TIMES : []

  const script = `안녕하세요, ${lead.name} 고객님. 저는 ${BRAND.name} ${myName}입니다. 신청해 주신 보험 점검 관련해서 연락드렸습니다.`

  const save = async (): Promise<void> => {
    if (!date || !time) {
      setErr('날짜와 시간을 골라 주세요.')
      return
    }
    setBusy(true)
    setErr('')
    const starts = new Date(`${date}T${time}:00`)
    const ends = new Date(starts.getTime() + 60 * 60 * 1000)
    const when = `${starts.getMonth() + 1}/${starts.getDate()}(${WD[starts.getDay()]}) ${timeLabel(time)}`
    const res = await supabaseScheduleAdapter.createScheduleEvent({
      title: `${kind === 'ap' ? 'AP' : '1차만남'} · ${lead.name}`,
      type: kind,
      status: 'planned',
      manualCustomerName: lead.name,
      leadId: lead.id,
      startsAt: starts.toISOString(),
      endsAt: ends.toISOString(),
      location: place.trim() || undefined,
      memo: [`DB 상담 약속 (${dayKind === 'weekend' ? '주말' : '평일'} ${half === 'am' ? '오전' : '오후'} 희망)`, lead.phone ? `연락처 ${lead.phone}` : '', details]
        .filter(Boolean)
        .join('\n')
        .slice(0, 1000)
    })
    if (!res.ok) {
      setBusy(false)
      setErr(res.message ?? '일정 등록에 실패했습니다.')
      return
    }
    const note = [`상담 약속: ${when}${place.trim() ? ` · ${place.trim()}` : ''}`, (lead.fcNote ?? '').trim()].filter(Boolean).join('\n')
    await updateLeadStatus(lead.id, 'appointment', { stampFirstCall: !lead.firstCallAt })
    await saveLeadNote(lead.id, note)
    setBusy(false)
    onBooked({ note })
  }

  const chip = (on: boolean): string =>
    ['rounded-xl border px-3 py-2.5 text-[14px] font-bold transition', on ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : 'border-[#cbd5e1] bg-white text-[#0e1e3a]'].join(' ')

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 text-[#0e1e3a] shadow-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-[16px] font-extrabold text-[#0e1e3a]">
            <CalendarPlus className="h-5 w-5 text-[#b0821f]" /> {lead.name}님 상담 잡기
          </h3>
          <button type="button" onClick={onClose} aria-label="닫기" className="rounded-lg p-1 text-[#64748b]">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* ① 자기소개 */}
        <div className="rounded-xl bg-[#fdf7ea] p-3">
          <div className="flex items-center gap-1 text-[12px] font-bold text-[#8a6a1e]">
            <MessageCircle className="h-3.5 w-3.5" /> ① 자기소개
          </div>
          <p className="mt-1 text-[14px] leading-6 text-[#0e1e3a]">{script}</p>
        </div>

        {/* 만남 종류 */}
        <div className="mt-3 text-[13px] font-bold text-[#0e1e3a]">어떤 만남으로 잡을까요?</div>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          <button type="button" className={chip(kind === 'ap')} onClick={() => setKind('ap')}>
            AP <span className="block text-[11px] font-semibold opacity-80">첫 인사·증권 받기</span>
          </button>
          <button type="button" className={chip(kind === 'meeting-1')} onClick={() => setKind('meeting-1')}>
            1차만남 <span className="block text-[11px] font-semibold opacity-80">보장분석 설명</span>
          </button>
        </div>

        {/* ② 평일/주말 */}
        <div className="mt-3 text-[13px] font-bold text-[#0e1e3a]">② "평일·주말 중 언제가 편하세요?"</div>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          <button type="button" className={chip(dayKind === 'weekday')} onClick={() => { setDayKind('weekday'); setDate('') }}>
            평일
          </button>
          <button type="button" className={chip(dayKind === 'weekend')} onClick={() => { setDayKind('weekend'); setDate('') }}>
            주말
          </button>
        </div>

        {/* ③ 오전/오후 */}
        <div className="mt-3 text-[13px] font-bold text-[#0e1e3a]">③ "오전·오후 중 언제가 좋으세요?"</div>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          <button type="button" className={chip(half === 'am')} onClick={() => { setHalf('am'); setTime('') }}>
            오전
          </button>
          <button type="button" className={chip(half === 'pm')} onClick={() => { setHalf('pm'); setTime('') }}>
            오후
          </button>
        </div>

        {/* ④ 날짜·시간 */}
        {dayKind ? (
          <>
            <div className="mt-3 text-[13px] font-bold text-[#0e1e3a]">④ 날짜</div>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {days.map((d) => {
                const v = ymd(d)
                const wk = d.getDay() === 0 || d.getDay() === 6
                return (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setDate(v)}
                    className={[
                      'rounded-xl border px-2 py-2 text-[13px] font-bold',
                      date === v ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : wk ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-[#cbd5e1] bg-white text-[#0e1e3a]'
                    ].join(' ')}
                  >
                    {d.getMonth() + 1}/{d.getDate()}({WD[d.getDay()]})
                  </button>
                )
              })}
            </div>
          </>
        ) : null}
        {half ? (
          <>
            <div className="mt-3 text-[13px] font-bold text-[#0e1e3a]">시간</div>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {times.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTime(t)}
                  className={['rounded-xl border px-2 py-2 text-[13px] font-bold', time === t ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white' : 'border-[#cbd5e1] bg-white text-[#0e1e3a]'].join(' ')}
                >
                  {timeLabel(t)}
                </button>
              ))}
            </div>
          </>
        ) : null}

        <div className="mt-3 text-[13px] font-bold text-[#0e1e3a]">장소</div>
        <input
          value={place}
          onChange={(e) => setPlace(e.target.value)}
          placeholder="예) 고객 자택 / 근처 카페"
          className="mt-1.5 w-full rounded-xl border border-[#cbd5e1] px-3 py-2.5 text-[14px] text-[#0e1e3a] outline-none focus:border-[#c6982f]"
        />

        {err ? <p className="mt-2 text-[12px] font-semibold text-rose-600">{err}</p> : null}
        <button
          type="button"
          disabled={busy || !date || !time}
          onClick={() => void save()}
          className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0e1e3a] py-3 text-[15px] font-extrabold text-[#e6c877] disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarPlus className="h-4 w-4" />}
          {date && time ? `${date.slice(5).replace('-', '/')} ${timeLabel(time)} 내 일정에 등록` : '날짜·시간을 고르면 등록'}
        </button>
        <p className="mt-1.5 text-center text-[11px] text-[#64748b]">일정표에 '{kind === 'ap' ? 'AP' : '1차만남'}'(으)로 들어가고, DB는 '약속잡힘'으로 바뀝니다.</p>
      </div>
    </div>
  )
}
