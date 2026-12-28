import { BRAND } from '@renderer/brand/brand'
import { Sparkles } from 'lucide-react'
import { JARVIS_UI_VISIBLE } from '@renderer/components/jarvis/jarvisVisibility'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import type { View } from '@renderer/navigation/types'
import { getWorkerById } from '@renderer/data/mockManagement'
import { jarvisService } from '@renderer/services/jarvis/JarvisService'
import InsurerLinksMenu from '@renderer/components/navigation/InsurerLinksMenu'

function titleFor(route: View): { title: string; subtitle: string } {
  switch (route.name) {
    case 'assistant':
      return { title: '경영 비서', subtitle: '한 번의 지시로 회사가 알아서 실행합니다.' }
    case 'dashboard':
      return { title: 'CEO 대시보드', subtitle: '지시 하나면, 회사 전체가 실행합니다.' }
    case 'company-board':
      return { title: '회사 상황판', subtitle: '명령부터 완료까지, 회사가 지금 어떻게 움직이는지 봅니다.' }
    case 'workers':
      return { title: 'AI 워커', subtitle: 'AI 엔지니어링 팀입니다.' }
    case 'worker': {
      const worker = getWorkerById(route.workerId)
      return { title: worker?.name ?? '워커', subtitle: worker?.title ?? '워커 상세' }
    }
    case 'projects':
      return { title: '프로젝트 매니저', subtitle: '프로젝트, 작업, 그리고 이를 만드는 팀.' }
    case 'approvals':
      return { title: '승인 센터', subtitle: 'CEO의 결정을 기다리는 항목.' }
    case 'sj-marketing':
      return { title: 'SJ마케팅', subtitle: '가상 회사를 만들고 팀 회의로 결과물을 만듭니다.' }
    default:
      return { title: BRAND.isDefault ? 'SJ AI 컴퍼니' : BRAND.name, subtitle: '' }
  }
}

export default function Topbar(): JSX.Element {
  const { route, navigate } = useNavigation()
  const { title, subtitle } = titleFor(route)

  return (
    <header className="flex items-center justify-between gap-3 border-b border-slate-800 bg-white px-6 py-4 shadow-sm">
      <div className="min-w-0">
        <h1 className="truncate text-lg font-semibold text-slate-100">{title}</h1>
        <p className="truncate text-xs text-slate-500">{subtitle}</p>
      </div>

      <div className="flex shrink-0 items-center gap-4">
        {BRAND.isDefault ? (
        <a
          href="https://www.ssfirefs.com/login"
          target="_blank"
          rel="noopener noreferrer"
          title="삼성화재 금융서비스 전산(블루넷) 열기"
          className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-[#0b5fd6] to-[#1428A0] px-3 py-2 text-sm font-bold text-white shadow-md transition hover:brightness-110"
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-md bg-white/25 text-[11px] font-black leading-none">B</span>
          블루넷
        </a>
        ) : null}

        <InsurerLinksMenu />

        {JARVIS_UI_VISIBLE ? (
        <button
          type="button"
          onClick={() => {
            jarvisService.open()
          }}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 px-3.5 py-2 text-sm font-semibold text-white shadow-md shadow-indigo-500/30 transition hover:shadow-lg hover:shadow-indigo-500/40"
          aria-label="자비스 열기"
        >
          <Sparkles className="h-4 w-4 text-[#fcd34d]" />
          자비스
        </button>
        ) : null}

      </div>
    </header>
  )
}
