import { useMemo } from 'react'
import { Cake, PhoneCall, ChevronRight } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { toBirthdays, upcomingBirthdays } from '@renderer/services/commercial/birthdayService'

/**
 * 고객 목록 위 '오늘 챙길 고객' 줄 — 내 고객 중 7일 안에 생일인 고객(누르면 상세 창)과
 * '오늘 연락할 고객' 화면 바로가기. 생일 고객이 없어도 바로가기는 보인다.
 */
export default function CustomerTodayStrip({
  customers,
  onOpen
}: {
  customers: CustomerRecord[]
  onOpen: (c: CustomerRecord) => void
}): JSX.Element {
  const { navigate } = useNavigation()
  const soon = useMemo(() => upcomingBirthdays(toBirthdays(customers), 7), [customers])

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded-2xl border border-[#e8dcc0] bg-[#fdf9f0] px-3 py-2.5">
      <div className="flex min-w-0 flex-1 basis-[220px] flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-[12px] font-extrabold text-[#8a6a1e]">
          <Cake className="h-3.5 w-3.5" /> 7일 안 생일 {soon.length}명
        </span>
        {soon.slice(0, 8).map((b) => (
          <button
            key={b.customer.id}
            type="button"
            onClick={() => onOpen(b.customer)}
            className="max-w-full truncate rounded-full border border-[#e8dcc0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0e1e3a] hover:border-[#c6982f]"
          >
            {b.customer.name} <span className="text-[#b0821f]">{b.dDay === 0 ? '오늘' : `D-${b.dDay}`}</span>
          </button>
        ))}
        {soon.length > 8 ? <span className="text-[11px] text-[#8a6a1e]">외 {soon.length - 8}명</span> : null}
      </div>
      <button
        type="button"
        onClick={() => navigate({ name: 'today-contacts' })}
        className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[#0e1e3a] px-3 py-1.5 text-[12px] font-bold text-white hover:brightness-125"
      >
        <PhoneCall className="h-3.5 w-3.5" /> 오늘 연락할 고객 <ChevronRight className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
