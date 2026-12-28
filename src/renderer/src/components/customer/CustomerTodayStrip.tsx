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
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-3 text-[#0e1e3a] sm:px-5">
      <div className="flex min-w-0 flex-1 basis-[220px] flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center mr-1 gap-1.5 text-[15px] font-bold text-[#0e1e3a]">
          <Cake className="h-4 w-4 text-[#64748b]" /> 7일 안 생일 {soon.length}명
        </span>
        {soon.slice(0, 8).map((b) => (
          <button
            key={b.customer.id}
            type="button"
            onClick={() => onOpen(b.customer)}
            className="max-w-full truncate rounded-full bg-[#f1f5f9] px-3 py-1.5 text-[13px] font-medium text-[#0e1e3a] hover:bg-[#e8f3ff]"
          >
            {b.customer.name} <span className="font-bold text-[#1b64da]">{b.dDay === 0 ? '오늘' : `D-${b.dDay}`}</span>
          </button>
        ))}
        {soon.length > 8 ? <span className="text-[13px] text-[#475569]">외 {soon.length - 8}명</span> : null}
      </div>
      <button
        type="button"
        onClick={() => navigate({ name: 'today-contacts' })}
        className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap w-full justify-center rounded-xl bg-[#e8f3ff] px-4 py-2.5 text-[15px] font-bold text-[#1b64da] transition hover:bg-[#d6e9ff] sm:w-auto"
      >
        <PhoneCall className="h-4 w-4" /> 오늘 연락할 고객 <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  )
}
