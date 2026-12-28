import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { JobStage } from '@renderer/services/company-board/boardModel'

export const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2272eb]'
export const BTN = `inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-4 text-[14.5px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS}`
export const BTN_MAIN = `${BTN} bg-[#2272eb] text-white hover:bg-[#1b64da]`
export const BTN_SUB = `${BTN} border border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f1f5f9]`
export const BTN_BAD = `${BTN} border border-[#fecdd3] bg-white text-[#be123c] hover:bg-[#ffe4e6]`
export const FIELD = `rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[14.5px] text-[#0e1e3a] outline-none placeholder:text-[#64748b] focus:border-[#2272eb] ${FOCUS}`

export const STAGE_TONE: Record<JobStage, string> = {
  intake: 'bg-[#e0f2fe] text-[#075985]',
  asking: 'bg-[#fef3c7] text-[#92400e]',
  planning: 'bg-[#e0f2fe] text-[#075985]',
  approval: 'bg-[#fef3c7] text-[#92400e]',
  working: 'bg-[#e0f2fe] text-[#075985]',
  done: 'bg-[#d1fae5] text-[#065f46]',
  stopped: 'bg-[#f1f5f9] text-[#475569]',
  failed: 'bg-[#ffe4e6] text-[#be123c]'
}

/**
 * 카드가 옆 칸으로 옮겨 갈 때 미끄러지듯 보이게 한다. 안의 [data-flip] 요소가 대상.
 * '움직임 줄이기'를 켠 기기에서는 움직이지 않는다.
 */
export function useFlip(signature: string): RefObject<HTMLDivElement> {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef(new Map<string, { x: number; y: number }>())
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const base = el.getBoundingClientRect()
    const next = new Map<string, { x: number; y: number }>()
    el.querySelectorAll<HTMLElement>('[data-flip]').forEach((node) => {
      node.getAnimations().forEach((a) => a.cancel())
      const r = node.getBoundingClientRect()
      const id = node.dataset.flip ?? ''
      const pos = { x: r.left - base.left, y: r.top - base.top }
      next.set(id, pos)
      const old = last.current.get(id)
      if (!old || still) return
      const dx = old.x - pos.x
      const dy = old.y - pos.y
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return
      node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 450, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' })
    })
    last.current = next
  }, [signature])
  return box
}
