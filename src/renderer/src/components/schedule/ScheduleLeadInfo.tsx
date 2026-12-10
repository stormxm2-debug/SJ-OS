import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Loader2, Phone } from 'lucide-react'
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
export default function ScheduleLeadInfo({ leadId, name }: { leadId?: string; name?: string }): JSX.Element | null {
  const [lead, setLead] = useState<Lead | null | undefined>(undefined)
  const [open, setOpen] = useState(true)

  useEffect(() => {
    let alive = true
    void findLeadForSchedule(leadId, name).then((l) => {
      if (alive) setLead(l)
    })
    return () => {
      alive = false
    }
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

  return (
    <div className="mt-2 rounded-xl border border-[#fde68a] bg-[#fffbeb] p-3 text-[#0e1e3a]">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1.5 text-left">
        <span className="rounded-full bg-[#fef3c7] px-1.5 py-0.5 text-[10px] font-extrabold text-[#92400e]">DB</span>
        <span className="text-[13px] font-extrabold">{lead.name || '이름 미상'} 고객 정보</span>
        <span className="text-[11px] text-[#64748b]">
          {[lead.vendor, lead.dbType].filter(Boolean).join(' · ')}
          {received ? ` · ${received} 받음` : ''}
        </span>
        {open ? <ChevronUp className="ml-auto h-4 w-4 text-[#64748b]" /> : <ChevronDown className="ml-auto h-4 w-4 text-[#64748b]" />}
      </button>

      {open ? (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {lead.phone ? (
              <a href={`tel:${tel}`} className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[13px] font-bold text-white">
                <Phone className="h-3.5 w-3.5" /> {lead.phone}
              </a>
            ) : null}
            {person.age != null ? <Chip label="나이" value={`${person.age}세`} /> : null}
            {rrn ? <Chip label="주민" value={rrn} /> : null}
            {gender ? <Chip label="성별" value={gender} /> : null}
            {calls.length ? <Chip label="통화" value={calls.join(' · ')} /> : null}
          </div>

          {rows.length ? (
            <div className="divide-y divide-[#fde68a] rounded-lg border border-[#fde68a] bg-white">
              {rows.map((r, i) => (
                <div key={`${r.label}-${i}`} className="flex gap-2 px-2.5 py-1.5 text-[13px] leading-5">
                  <span className="w-20 shrink-0 font-semibold text-[#64748b]">{r.label}</span>
                  <span className="min-w-0 flex-1 break-words text-[#0e1e3a]">
                    {r.value}
                    {r.edited ? <span className="ml-1 rounded bg-[#e0f2fe] px-1 text-[10px] font-bold text-[#075985]">수정</span> : null}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {lead.fcNote?.trim() ? (
            <div className="rounded-lg bg-white p-2.5 text-[12px] leading-5 text-[#334155]">
              <div className="mb-0.5 text-[11px] font-bold text-[#64748b]">FC 메모</div>
              <div className="whitespace-pre-wrap">{lead.fcNote}</div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function Chip({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2 py-1 text-[12px]">
      <span className="text-[#64748b]">{label}</span>
      <b className="text-[#0e1e3a]">{value}</b>
    </span>
  )
}
