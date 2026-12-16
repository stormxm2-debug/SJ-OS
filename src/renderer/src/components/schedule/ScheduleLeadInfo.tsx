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
  onResolved
}: {
  leadId?: string
  name?: string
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
  const edited = (on: boolean): JSX.Element | null => (on ? <span className="ml-1 rounded bg-[#e0f2fe] px-1 text-[10px] font-bold text-[#075985]">수정</span> : null)

  return (
    <div className="mt-2 rounded-xl border border-[#fde68a] bg-[#fffbeb] p-3 text-[#0e1e3a]">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full flex-wrap items-center gap-1.5 text-left">
        <span className="rounded-full bg-[#fef3c7] px-1.5 py-0.5 text-[10px] font-extrabold text-[#92400e]">DB</span>
        <span className="text-[14px] font-extrabold">{lead.name || '이름 미상'} 고객 정보</span>
        <span className="text-[11px] text-[#64748b]">
          {[lead.vendor, lead.dbType].filter(Boolean).join(' · ')}
          {received ? ` · ${received} 받음` : ''}
        </span>
        {open ? <ChevronUp className="ml-auto h-4 w-4 text-[#64748b]" /> : <ChevronDown className="ml-auto h-4 w-4 text-[#64748b]" />}
      </button>

      {open ? (
        <div className="mt-2.5 space-y-2">
          {/* ① 연락 + 사람 정보 */}
          <div className="flex flex-wrap items-center gap-1.5">
            {lead.phone ? (
              <>
                <a href={`tel:${tel}`} className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-3 py-1.5 text-[14px] font-extrabold tabular-nums text-white">
                  <Phone className="h-3.5 w-3.5" /> {lead.phone}
                </a>
                <a href={`sms:${tel}`} className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[12px] font-bold text-[#0e1e3a]">
                  <MessageSquare className="h-3.5 w-3.5" /> 문자
                </a>
              </>
            ) : null}
            {person.age != null ? <Chip label="나이" value={`${person.age}세`} /> : null}
            {gender ? <Chip label="성별" value={gender} /> : null}
            {rrn ? <Chip label="주민" value={rrn} /> : null}
            {calls.length ? <Chip label="통화" value={calls.join(' · ')} /> : null}
          </div>

          {/* ② 주소 — 한 줄 크게 */}
          {addr ? (
            <div className="flex items-start gap-1.5 rounded-lg border border-[#fde68a] bg-white px-2.5 py-2">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#92400e]" />
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold text-[#64748b]">주소</div>
                <div className="break-words text-[14px] font-bold text-[#0e1e3a]">
                  {addr.value}
                  {edited(addr.edited)}
                </div>
              </div>
            </div>
          ) : null}

          {/* ③ 핵심 칸 — 보험료·통화 시간·방문 시간·상품 */}
          {keyRows.length ? (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {keyRows.map((r, i) => (
                <div key={`${r.label}-${i}`} className="rounded-lg border border-[#fde68a] bg-white px-2.5 py-2">
                  <div className="text-[11px] font-semibold text-[#64748b]">{r.label}</div>
                  <div className="break-words text-[14px] font-extrabold text-[#0e1e3a]">
                    {r.value}
                    {edited(r.edited)}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {/* ④ 나머지 받은 정보 — 작게 */}
          {restRows.length ? (
            <div className="grid grid-cols-1 gap-x-4 gap-y-1 rounded-lg bg-white px-2.5 py-2 sm:grid-cols-2">
              {restRows.map((r, i) => (
                <div key={`${r.label}-${i}`} className="flex gap-2 text-[12px] leading-5">
                  <span className="w-16 shrink-0 font-semibold text-[#64748b]">{r.label}</span>
                  <span className="min-w-0 flex-1 break-words text-[#334155]">
                    {r.value}
                    {edited(r.edited)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {/* ⑤ FC 메모 — 한 줄씩, 상담 약속 줄은 진하게 */}
          {noteLines.length ? (
            <div className="rounded-lg bg-white px-2.5 py-2">
              <div className="mb-1 text-[11px] font-bold text-[#64748b]">FC 메모</div>
              <div className="space-y-0.5">
                {noteLines.map((l, i) => (
                  <div key={i} className={['flex gap-1.5 text-[12px] leading-5', /^상담 약속/.test(l) ? 'font-extrabold text-[#0e1e3a]' : 'text-[#334155]'].join(' ')}>
                    <span className="shrink-0 text-[#94a3b8]">•</span>
                    <span className="min-w-0 flex-1 break-words">{l}</span>
                  </div>
                ))}
              </div>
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
