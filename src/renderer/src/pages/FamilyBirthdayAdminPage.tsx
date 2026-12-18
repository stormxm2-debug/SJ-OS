import { useEffect, useMemo, useState } from 'react'
import { Cake, Loader2, Search } from 'lucide-react'
import { useRealtimeSync } from '@renderer/services/commercial/useRealtimeSync'
import { listAllFamilyBirthdays, birthdayInfo, type FamilyBirthday } from '@renderer/services/commercial/familyBirthdayService'

/**
 * 관리자 · 직원 본인/가족 생일 모아보기 (route 'family-birthdays', 관리자 전용).
 * 직원이 등록한 본인·가족 생일을 다가오는 순으로 보여준다. 3일 전~당일 알림은
 * NotificationCenter(관리자에게만 토스트)가 담당한다.
 */

const RT = ['staff_family_birthdays', 'birthday_alerts']

interface Row extends FamilyBirthday {
  md: string
  label: string
  daysUntil: number
  age?: number
}

export default function FamilyBirthdayAdminPage(): JSX.Element {
  const [items, setItems] = useState<FamilyBirthday[]>([])
  const [configured, setConfigured] = useState(true)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')

  const load = async (): Promise<void> => {
    const r = await listAllFamilyBirthdays()
    setItems(r.items)
    setConfigured(r.configured)
    setLoading(false)
  }
  useEffect(() => {
    void load()
  }, [])
  useRealtimeSync(RT, () => void load())

  const rows: Row[] = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items
      .map((it) => {
        const info = birthdayInfo(it.rrnFront)
        return { ...it, md: info?.md ?? '', label: info?.label ?? '?', daysUntil: info?.daysUntil ?? 999, age: info?.age }
      })
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.staffName.toLowerCase().includes(q))
      .sort((a, b) => a.daysUntil - b.daysUntil)
  }, [items, query])

  const upcoming = rows.filter((r) => r.daysUntil <= 7)

  return (
    <div className="space-y-4">
      <div className="px-1 text-[#0e1e3a]">
        {upcoming.length > 0 ? (
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#e8f3ff] px-3 py-1 text-[14px] font-bold text-[#1b64da]">
             이번 주 생일 {upcoming.length}건
          </div>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-1.5">
        <Search className="h-3.5 w-3.5 text-[#64748b]" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="직원/가족 이름 검색" className="w-full bg-transparent text-[13.5px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8]" />
      </div>

      {!configured ? (
        <div className="rounded-2xl border border-[#fcd34d] bg-amber-50 p-4 text-[14.5px] text-amber-800">생일 복지가 아직 설정되지 않았습니다(테이블 미적용).</div>
      ) : loading ? (
        <div className="flex items-center gap-2 p-6 text-[15px] text-[#64748b]">
          <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#cbd5e1] py-10 text-center text-[14.5px] text-[#64748b]">
          아직 등록된 생일이 없습니다. 직원들이 로그인 시 본인·가족 생일을 등록하면 여기에 모입니다.
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => {
            const soon = r.daysUntil <= 3
            return (
              <div key={r.id} className="flex items-center gap-3 rounded-[22px] border border-[#e2e8f0] bg-white p-5">
                <span className={['flex h-9 w-9 shrink-0 items-center justify-center rounded-full', soon ? 'bg-[#2272eb] text-white' : 'bg-[#f1f5f9] text-[#475569]'].join(' ')}>
                  <Cake className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-bold text-[#0e1e3a]">
                    {r.name} <span className="text-[12.5px] font-medium text-[#64748b]">· {r.relation}</span>
                  </div>
                  <div className="text-[12.5px] text-[#64748b]">
                    직원: {r.staffName || '—'} · {r.label}{r.age != null ? ` · 만 ${r.age}세` : ''}
                  </div>
                </div>
                <span className={['shrink-0 rounded-full px-2.5 py-1 text-[12.5px] font-bold', soon ? 'bg-[#2272eb] text-white' : r.daysUntil <= 7 ? 'bg-amber-50 text-amber-700' : 'bg-[#f1f5f9] text-[#64748b]'].join(' ')}>
                  {r.daysUntil === 0 ? '오늘 🎂' : `D-${r.daysUntil}`}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
