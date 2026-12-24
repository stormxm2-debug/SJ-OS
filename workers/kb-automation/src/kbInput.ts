import type { Locator } from 'playwright'

type TypeTarget = Pick<Locator, 'click' | 'fill' | 'pressSequentially' | 'press' | 'inputValue'>

/**
 * 사람이 치는 것처럼 칸을 누르고 한 글자씩 넣은 뒤, 값이 들어갔는지 확인한다(최대 3번).
 * KB 화면은 키 입력을 받아야 값을 인식하는 칸이 있어 값만 바꿔 넣으면 빈칸으로 볼 수 있다.
 * 화면이 값을 가려서(*) 보여주면 확인할 수 없으므로 들어간 것으로 본다. 값은 로그에 남기지 않는다.
 */
export async function typeAndVerify(target: TypeTarget, value: string, settleMs = 400): Promise<boolean> {
  const plain = (s: string): string => s.replace(/[^0-9A-Za-z가-힣]/g, '')
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await target.click()
    await target.fill('')
    await target.pressSequentially(value, { delay: 40 })
    await target.press('Tab')
    await new Promise((r) => setTimeout(r, settleMs))
    const shown = await target.inputValue().catch(() => '')
    if (/[*●•]/.test(shown) || plain(shown) === plain(value)) return true
  }
  return false
}
