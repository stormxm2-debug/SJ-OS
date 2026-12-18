import { useEffect, useMemo, useRef, useState } from 'react'
import { BellRing, CheckCircle2, FileUp, Loader2, Plus, Search, Trash2 } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { ALARM_PRESETS, buildRegisterCalls, endDate, type AlarmItem, type LifeRow } from '@renderer/services/commercial/lifePolicyEntry'
import { blankRow, readPolicyList, registerLifeAlarms } from '@renderer/services/commercial/lifePolicyService'

/**
 * 생명보험 가입내역 등록 — 증권 PDF를 내려받을 수 없는 생명보험사용.
 * KB 보장분석표(가입시기)를 올리거나 손으로 보험사·상품·가입일을 넣으면,
 * 줄마다 고른 면책·감액종료 알람을 담당 FC 앞으로 건다.
 */

const todayStr = (): string => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const inputCls = 'w-full min-w-0 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-2 text-[13.5px] text-[#0e1e3a] placeholder:text-[#94a3b8] outline-none focus:border-[#0e1e3a]'

export default function LifePolicyPanel(): JSX.Element {
  const { navigate } = useNavigation()
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [customerId, setCustomerId] = useState('')
  const [query, setQuery] = useState('')
  const [pickOpen, setPickOpen] = useState(false)
  const [rows, setRows] = useState<LifeRow[]>([])
  const [reading, setReading] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; lines: string[] } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void listCustomers({ mineOnly: false }).then((r) => setCustomers(r.customers ?? []))
  }, [])

  const matches = useMemo(() => {
    const q = query.trim()
    const list = [...customers].sort((a, b) => a.name.localeCompare(b.name, 'ko'))
    return (q ? list.filter((c) => c.name.includes(q) || (c.phone ?? '').includes(q)) : list).slice(0, 8)
  }, [customers, query])
  const picked = customers.find((c) => c.id === customerId)

  const patch = (id: string, p: Partial<LifeRow>): void => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...p } : r)))
  const toggleItem = (r: LifeRow, it: AlarmItem): void => {
    const has = r.items.some((x) => x.coverage === it.coverage)
    patch(r.id, { items: has ? r.items.filter((x) => x.coverage !== it.coverage) : [...r.items, it] })
  }

  const onFiles = async (list: FileList | null): Promise<void> => {
    const files = Array.from(list ?? [])
    if (files.length === 0 || reading) return
    setMsg(null)
    setReading('보장분석표를 읽는 중…')
    const res = await readPolicyList(files, (d, t) => setReading(t > 1 ? `보장분석표를 읽는 중… ${d}/${t}` : '보장분석표를 읽는 중…'))
    setReading('')
    if (!res.ok || !res.rows) return setMsg({ ok: false, lines: [res.error ?? '판독에 실패했습니다.'] })
    const read = res.rows
    setRows((prev) => [...prev.filter((r) => r.insurer || r.productName || r.startDate), ...read])
    const life = read.filter((r) => r.on).length
    setMsg({ ok: true, lines: [`계약 ${read.length}건을 읽었습니다. 알람을 걸 수 있는 생명보험 ${life}건만 켜 두었어요(손해보험·가입 2년 지난 계약은 꺼 둠). 가입일과 알람을 확인한 뒤 등록해 주세요.`] })
  }

  const register = async (): Promise<void> => {
    if (saving) return
    if (!customerId) return setMsg({ ok: false, lines: ['① 누구 보험인지 고객을 골라 주세요. (목록에서 눌러 선택)'] })
    if (rows.filter((r) => r.on).length === 0) return setMsg({ ok: false, lines: ['등록할 계약이 없습니다. 보장분석표를 올리거나 [계약 직접 추가]를 눌러 주세요.'] })
    const built = buildRegisterCalls(rows, todayStr())
    if (built.problems.length > 0) return setMsg({ ok: false, lines: built.problems })
    if (built.calls.length === 0) return setMsg({ ok: false, lines: ['고른 알람이 모두 이미 지난 날짜입니다(면책·감액 기간이 끝난 계약). 등록할 알람이 없습니다.'] })
    setSaving(true)
    setMsg(null)
    const res = await registerLifeAlarms(customerId, built.calls)
    setSaving(false)
    if (!res.ok) return setMsg({ ok: false, lines: [res.error ?? '등록에 실패했습니다.', res.count > 0 ? `(앞의 ${res.count}건은 등록됐습니다)` : ''].filter(Boolean) })
    setRows([])
    setMsg({
      ok: true,
      lines: [
        `${picked?.name ?? '고객'}님 면책 알람 ${res.count}건을 담당 FC 앞으로 등록했습니다. 종료 7일 전과 당일에 알림이 갑니다.`,
        built.skipped > 0 ? `이미 기간이 끝난 알람 ${built.skipped}건은 넣지 않았습니다.` : ''
      ].filter(Boolean)
    })
  }

  const stepNo = 'grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#0e1e3a] text-[14px] font-black text-[#e6c877]'
  const today = todayStr()

  return (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <BellRing className="h-4 w-4 text-[#b0821f]" />
        <h3 className="text-[15px] font-extrabold text-[#0e1e3a]">생명보험 가입내역 등록</h3>
        <span className="text-[12.5px] text-[#64748b]">증권 PDF가 없을 때 — KB 보장분석표(가입시기)를 올리거나 직접 입력하면 면책 알람이 등록됩니다</span>
      </div>

      {/* ① 고객 */}
      <div className="mt-4 flex items-start gap-3">
        <span className={stepNo}>1</span>
        <div className="relative min-w-0 flex-1">
          <div className="text-[14px] font-extrabold text-[#0e1e3a]">누구 보험인가요?</div>
          <div className="relative mt-1.5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              id="life-policy-customer"
              value={picked ? picked.name : query}
              autoComplete="off"
              onChange={(e) => {
                setQuery(e.target.value)
                setCustomerId('')
                setPickOpen(true)
              }}
              onFocus={() => setPickOpen(true)}
              onBlur={() => window.setTimeout(() => setPickOpen(false), 150)}
              placeholder="고객 이름 검색"
              className="w-full rounded-xl border border-[#cbd5e1] bg-white py-2.5 pl-9 pr-9 text-[14.5px] font-semibold text-[#0e1e3a] placeholder:font-normal placeholder:text-[#94a3b8] outline-none focus:border-[#0e1e3a]"
            />
            {picked ? <CheckCircle2 className="absolute right-3 top-1/2 h-5 w-5 -translate-y-1/2 text-[#059669]" /> : null}
          </div>
          {pickOpen && !picked ? (
            <ul className="absolute left-0 right-0 z-20 mt-1 max-h-64 overflow-y-auto rounded-xl border border-[#cbd5e1] bg-white py-1 text-[#0e1e3a] shadow-lg">
              {matches.length === 0 ? <li className="px-3 py-2.5 text-[13px] text-[#64748b]">맞는 고객이 없습니다. 고객관리에 먼저 등록해 주세요.</li> : null}
              {matches.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setCustomerId(c.id)
                      setPickOpen(false)
                    }}
                    className="flex w-full flex-wrap items-center gap-x-2 px-3 py-2.5 text-left text-[14px] hover:bg-[#f1f5f9]"
                  >
                    <b className="text-[#0e1e3a]">{c.name || '이름 미상'}</b>
                    {c.phone ? <span className="text-[12px] text-[#64748b]">{c.phone}</span> : null}
                    <span className="ml-auto text-[12px] text-[#64748b]">담당 {c.ownerStaffName || '미지정'}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {picked ? <p className="mt-1 text-[12px] text-[#64748b]">알람은 담당 FC({picked.ownerStaffName || '미지정'}) 앞으로 등록됩니다.</p> : null}
        </div>
      </div>

      {/* ② 계약 넣기 */}
      <div className="mt-4 flex items-start gap-3 border-t border-[#eef2f7] pt-4">
        <span className={stepNo}>2</span>
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-extrabold text-[#0e1e3a]">가입한 보험을 넣어 주세요</div>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={Boolean(reading)}
              className="inline-flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#c6982f] bg-[#fffaf0] px-3 py-3 text-[14px] font-extrabold text-[#0e1e3a] hover:bg-[#fdf3dc] disabled:opacity-60"
            >
              {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4 text-[#b0821f]" />} {reading || 'KB 보장분석표(가입시기) 올리기'}
            </button>
            <button
              type="button"
              onClick={() => setRows((prev) => [...prev, blankRow()])}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#cbd5e1] bg-white px-3 py-3 text-[14px] font-extrabold text-[#0e1e3a] hover:bg-[#f1f5f9]"
            >
              <Plus className="h-4 w-4" /> 계약 직접 추가
            </button>
            <input
              ref={fileRef}
              id="life-policy-files"
              type="file"
              multiple
              accept="application/pdf,image/*"
              className="hidden"
              onChange={(e) => {
                void onFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </div>
          <p className="mt-1.5 text-[12px] text-[#64748b]">보장분석표는 PDF·사진 모두 됩니다. 손해보험 계약은 읽어 오되 꺼 둡니다(증권 PDF로 올리는 쪽이 정확합니다).</p>

          {rows.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {rows.map((r) => (
                <li key={r.id} className={['rounded-xl border p-2.5', r.on ? 'border-[#cbd5e1] bg-[#f8fafc]' : 'border-[#e2e8f0] bg-white'].join(' ')}>
                  <div className="flex items-center gap-2">
                    <input
                      id={`life-row-on-${r.id}`}
                      type="checkbox"
                      checked={r.on}
                      onChange={(e) => patch(r.id, { on: e.target.checked })}
                      aria-label="이 계약 등록"
                      className="h-4 w-4 shrink-0 accent-[#0e1e3a]"
                    />
                    <div className={['grid min-w-0 flex-1 grid-cols-1 gap-1.5 sm:grid-cols-[1fr_1.6fr_150px]', r.on ? '' : 'opacity-50'].join(' ')}>
                      <input value={r.insurer} onChange={(e) => patch(r.id, { insurer: e.target.value })} placeholder="보험사 (예: 삼성생명)" aria-label="보험사" className={inputCls} />
                      <input value={r.productName} onChange={(e) => patch(r.id, { productName: e.target.value })} placeholder="상품명 (예: 무배당 암보험)" aria-label="상품명" className={inputCls} />
                      <input
                        type="date"
                        value={r.startDate}
                        max={today}
                        onChange={(e) => patch(r.id, { startDate: e.target.value, dayGuessed: false })}
                        aria-label="가입일"
                        className={[inputCls, r.dayGuessed || !r.startDate ? 'border-[#f59e0b] bg-[#fffbeb]' : ''].join(' ')}
                      />
                    </div>
                    <button type="button" onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))} aria-label="이 줄 지우기" className="shrink-0 rounded p-1 text-[#64748b] hover:text-[#be123c]">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  {r.on ? (
                    <div className="mt-2 pl-6">
                      {r.dayGuessed ? <p className="mb-1.5 text-[12px] font-bold text-[#92400e]">자료에 가입 연·월만 있어 그 달 말일로 넣었습니다. 정확한 가입일로 고쳐 주세요.</p> : null}
                      {!r.startDate ? <p className="mb-1.5 text-[12px] font-bold text-[#92400e]">가입일을 넣어 주세요.</p> : null}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12px] font-bold text-[#475569]">알람</span>
                        {ALARM_PRESETS.map((it) => {
                          const sel = r.items.some((x) => x.coverage === it.coverage)
                          const end = r.startDate ? endDate(r.startDate, it.waitingDays) : ''
                          const past = Boolean(end) && end <= today
                          return (
                            <button
                              key={it.coverage}
                              type="button"
                              onClick={() => toggleItem(r, it)}
                              aria-pressed={sel}
                              title={it.waitingRule}
                              className={[
                                'rounded-full border px-2.5 py-1 text-[12px] font-bold transition',
                                sel ? (past ? 'border-[#94a3b8] bg-[#e2e8f0] text-[#475569]' : 'border-[#0e1e3a] bg-[#0e1e3a] text-white') : 'border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f1f5f9]'
                              ].join(' ')}
                            >
                              {it.coverage}
                              {end ? <span className="ml-1 font-semibold opacity-80">{past ? '· 이미 지남' : `· ${end.slice(2).replace(/-/g, '.')}`}</span> : null}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      <button
        type="button"
        onClick={() => void register()}
        disabled={saving || Boolean(reading)}
        className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0e1e3a] py-3 text-[15px] font-black text-[#e6c877] hover:brightness-125 disabled:opacity-60"
      >
        {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <BellRing className="h-5 w-5" />} {saving ? '등록하는 중…' : '면책 알람 등록'}
      </button>
      {msg ? (
        <div className={['mt-2 rounded-lg px-3 py-2 text-[13px] font-semibold', msg.ok ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#ffe4e6] text-[#be123c]'].join(' ')}>
          {msg.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
          {msg.ok && rows.length === 0 ? (
            <button type="button" onClick={() => navigate({ name: 'exemptions' })} className="mt-1 underline underline-offset-2">
              면책 알람 화면에서 보기
            </button>
          ) : null}
        </div>
      ) : null}
      <p className="mt-2 text-[11.5px] leading-5 text-[#64748b]">
        증권이 없어 면책·감액 기간은 표준 기준입니다. 상품마다 다를 수 있으니 고른 알람이 맞는지 확인해 주세요. 이미 기간이 끝난 알람은 등록하지 않습니다.
      </p>
    </div>
  )
}
