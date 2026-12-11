import { useEffect, type RefObject } from 'react'

/**
 * 열려 있는 목록(드롭다운) 바깥을 누르거나 다른 칸으로 옮기면 닫는다.
 * 모바일(iOS)은 빈 곳을 눌러도 입력칸 blur 가 안 나므로 pointerdown 으로 직접 감지한다.
 */
export function useOutsideClose(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return
    const onDown = (e: Event): void => {
      const el = ref.current
      if (el && e.target instanceof Node && !el.contains(e.target)) close()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('focusin', onDown, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('focusin', onDown, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
}
