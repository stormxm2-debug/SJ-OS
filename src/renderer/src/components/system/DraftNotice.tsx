import { History } from 'lucide-react'

/** 새로고침·재실행 뒤 이전 작업 내용을 불러왔음을 알리고, 원하면 비우고 새로 시작하게 한다. */
export default function DraftNotice({ onReset, onClose }: { onReset: () => void; onClose: () => void }): JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#bae6fd] bg-[#e0f2fe] px-3 py-2 text-[#075985]">
      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
        <History className="h-3.5 w-3.5" /> 이전에 작업하던 내용을 불러왔습니다.
      </span>
      <span className="flex items-center gap-1.5">
        <button type="button" onClick={onReset} className="rounded-lg border border-[#7dd3fc] bg-white px-2.5 py-1 text-[11px] font-bold text-[#075985]">
          비우고 새로 시작
        </button>
        <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-[11px] font-semibold text-[#075985]">
          닫기
        </button>
      </span>
    </div>
  )
}
