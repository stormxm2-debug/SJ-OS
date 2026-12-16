import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Loader2, MapPin, MessageSquare, Phone } from 'lucide-react'
import {
  findLeadForSchedule,
  leadFields,
  leadPersonInfo,
  parseLeadMemo,
  CALL_OUTCOME_LABEL,
  type Lead
} from '@renderer/services/commercial/leadService'

/**
 * 일정 안 'DB 고객 정보' — DB 배정에서 [상담 잡기]로 만든 일정이면 그 DB 고객 정보를 그대로 보여 준다 (2026-12-09).
 * 받은 정보(나이·주민 앞자리·주소·보험료·통화/방문 가능 시간·메모) + FC가 고친 값 + 1·2·3차 통화 결과 + FC 메모.
 */
/** 한눈에 봐야 하는 항목 — 큰 칸으로 위에 올린다. */
const KEY_RE = /보험료|통화 ?시간|방문 ?시간|상품/

export default function ScheduleLeadInfo({
  leadId,
  name,
  location,
  compactTitle,
  onResolved
}: {
  leadId?: string
  name?: string
  /** 일정의 장소 — 같은 주소를 두 번 보여 주지 않으려고 받는다 */
  location?: string
  /** 바로 위에 'DB · 이름'이 이미 보이는 곳(일정 카드·일정 창)에서는 제목에 이름·DB 표시를 다시 넣지 않는다 */
  compactTitle?: boolean
  /** DB 고객 정보를 찾았는지 알려 준다 — 찾았으면 호출한 쪽이 같은 내용의 원본 메모를 숨긴다. */
  onResolved?: (found: boolean) => void
}): JSX.Element | null {
  const [lead, setLead] = useState<Lead | null | undefined>(undefined)
  const [open, setOpen] = useState(true)

  useEffect(() => {
    let alive = true
    void findLeadForSchedule(leadId, name).then((l) => {
      if (!alive) return
      setLead(l)
      onResolved?.(!!l)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId, name])

  if (lead === undefined) {
    return (
      <div className="mt-2 flex items-center gap-1.5 text-[12px] text-[#64748b]">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> DB 고객 정보 불러오는 중…
      </div>
    )
  }
  if (lead === null) return null

  const edits = lead.fcEdits ?? {}
  const person = leadPersonInfo(parseLeadMemo(lead.memo))
  const all = leadFields(lead.memo).map((r) => ({ ...r, value: edits[r.label]?.trim() || r.value, edited: !!edits[r.label]?.trim() }))
  const gender = all.find((r) => /성별/.test(r.label))?.value
  const hasAddr = all.some((r) => r.label === '주소')
  // 위 칩·제목에 이미 나온 항목은 표에서 뺀다 (DB 배정 카드와 같은 기준)
  const rows = all.filter(
    (r) =>
      !/^(이름|성명|고객명|연락처|전화|휴대폰)/.test(r.label) &&
      !(hasAddr && (/구군|시군구/.test(r.label) || r.label === '시/도')) &&
      !(person.age != null && /나이|생년|생일|성별/.test(r.label))
  )
  const rrn = person.rrn || person.rrnFront
  const received = lead.assignedAt ? new Date(lead.assignedAt).toLocaleDateString('ko-KR') : null
  const calls = (lead.callLog ?? []).map((c, i) => (c ? `${i + 1}차 ${CALL_OUTCOME_LABEL[c.outcome] ?? ''}` : null)).filter(Boolean)
  const tel = (lead.phone ?? '').replace(/[^\d+]/g, '')
  // 표를 세 묶음으로: 주소(한 줄 크게) / 핵심 칸(보험료·통화·방문·상품) / 나머지
  const addr = rows.find((r) => r.label === '주소')
  const keyRows = rows.filter((r) => r !== addr && KEY_RE.test(r.label))
  const restRows = rows.filter((r) => r !== addr && !KEY_RE.test(r.label))
  const noteLines = (lead.fcNote ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
  // 상담 약속 줄은 따로 띠로 올리고, 나머지 메모만 아래에 둔다
  const appt = noteLines.find((l) => /^상담 약속/.test(l))
  const otherNotes = noteLines.filter((l) => l !== appt)
  const edited = (on: boolean): JSX.Element | null => (on ? <span className="ml-1 rounded bg-[#e0f2fe] px-1 text-[10px] font-bold text-[#075985]">수정</span> : null)
  // 사람 정보 한 줄: 60세 · 남 · 660423-1
  const who = [person.age != null ? `${person.age}세` : '', gender ?? '', rrn ?? ''].filter(Boolean)
  // 한 표에 모은다 — 주소는 한 줄 전체, 나머지는 두 칸씩
  // ── 같은 내용을 두 번 보여 주지 않는다 ──
  const squash = (v: string): string => v.replace(/[\s,.\-·()]/g, '')
  // 주소: 일정 장소에 이미 같은 주소가 있으면 여기서는 뺀다 (장소 줄에 길찾기 버튼이 있다)
  const loc = squash(location ?? '')
  const addrDup = !!addr && !!loc && squash(addr.value).length > 0 && (loc.includes(squash(addr.value)) || squash(addr.value).includes(loc))
  const shownAddr = addrDup ? undefined : addr
  // 날짜: 받은 날짜(맨 아래 'YYYY. M. D. 받음')와 같은 날이면 표에서 뺀다
  const md = (v: string): string => {
    const m = v.match(/(\d{1,2})\s*월\s*(\d{1,2})/) ?? v.match(/(\d{1,2})\s*[./-]\s*(\d{1,2})\s*\.?\s*$/)
    return m ? `${Number(m[1])}-${Number(m[2])}` : ''
  }
  const receivedMd = lead.assignedAt ? `${new Date(lead.assignedAt).getMonth() + 1}-${new Date(lead.assignedAt).getDate()}` : ''
  const cells = [...keyRows, ...restRows].filter((r) => !(receivedMd && /^(날짜|접수일|등록일)$/.test(r.label) && md(r.value) === receivedMd))

  return (
    <div className="mt-2 rounded-xl border border-[#fde68a] bg-[#fffbeb] p-2.5 text-[#0e1e3a]">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1.5 text-left">
        {compactTitle ? null : <span className="shrink-0 rounded-full bg-[#fef3c7] px-1.5 py-0.5 text-[10px] font-extrabold text-[#92400e]">DB</span>}
        <span className="min-w-0 flex-1 truncate">
          {compactTitle ? (
            <span className="text-[13px] font-extrabold text-[#0e1e3a]">{who.length ? who.join(' · ') : '고객 정보'}</span>
          ) : (
            <>
              <span className="text-[14px] font-extrabold">{lead.name || '이름 미상'}</span>
              {who.length ? <span className="ml-1.5 text-[13px] font-bold text-[#334155]">{who.join(' · ')}</span> : null}
            </>
          )}
        </span>
        {open ? <ChevronUp className="h-4 w-4 shrink-0 text-[#64748b]" /> : <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b]" />}
      </button>

      {open ? (
        <div className="mt-2 space-y-1.5">
          {/* ① 연락 */}
          {lead.phone ? (
            <div className="flex items-center gap-1.5">
              <a href={`tel:${tel}`} className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#0e1e3a] px-3 py-2 sm:flex-none sm:px-5 text-[15px] font-extrabold tabular-nums text-white">
                <Phone className="h-4 w-4 shrink-0" /> {lead.phone}
              </a>
              <a href={`sms:${tel}`} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-[13px] font-bold text-[#0e1e3a]">
                <MessageSquare className="h-4 w-4" /> 문자
              </a>
            </div>
          ) : null}

          {/* ② 상담 약속 — 가장 먼저 봐야 하는 한 줄 */}
          {appt ? (
            <div className="rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[13px] font-bold leading-5 text-white">
              <span className="mr-1.5 text-[#e6c877]">약속</span>
              {appt.replace(/^상담 약속\s*[:：]?\s*/, '')}
            </div>
          ) : null}

          {/* ③ 받은 정보 — 한 표에. 주소는 한 줄, 나머지는 두 칸씩 */}
          {shownAddr || cells.length ? (
            <div className="overflow-hidden rounded-lg border border-[#fde68a] bg-white">
              {shownAddr ? (
                <div className="flex items-start gap-1.5 border-b border-[#fef3c7] px-2.5 py-1.5">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#92400e]" />
                  <span className="min-w-0 flex-1 break-words text-[13px] font-bold leading-5 text-[#0e1e3a]">
                    {shownAddr.value}
                    {edited(shownAddr.edited)}
                  </span>
                </div>
              ) : null}
              <div className="grid grid-cols-2">
                {cells.map((r, i) => (
                  <div key={`${r.label}-${i}`} className={['flex items-baseline gap-1.5 border-[#fef3c7] px-2.5 py-1.5', i % 2 === 0 ? 'border-r' : '', i < cells.length - (cells.length % 2 === 0 ? 2 : 1) ? 'border-b' : ''].join(' ')}>
                    <span className="shrink-0 text-[11px] font-semibold text-[#64748b]">{r.label.replace(/ ?시간$/, '')}</span>
                    <span className="min-w-0 flex-1 break-words text-[13px] font-extrabold leading-5 text-[#0e1e3a]">
                      {r.value}
                      {edited(r.edited)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* ④ 통화 결과·메모·출처 — 작게 */}
          {calls.length || otherNotes.length ? (
            <div className="space-y-0.5 px-0.5 text-[12px] leading-5 text-[#334155]">
              {calls.length && !otherNotes.some((l) => /차 통화/.test(l)) ? <div>통화: {calls.join(' · ')}</div> : null}
              {otherNotes.map((l, i) => (
                <div key={i} className="break-words">
                  {l}
                </div>
              ))}
            </div>
          ) : null}
          <div className="px-0.5 text-[11px] text-[#64748b]">
            {[lead.vendor, lead.dbType].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ')}
            {received ? ` · ${received} 받음` : ''}
          </div>
        </div>
      ) : null}
    </div>
  )
}

