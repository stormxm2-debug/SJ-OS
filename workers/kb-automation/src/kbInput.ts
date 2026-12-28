import type { Locator } from 'playwright'
import { clickWhenLoaded } from './kbClick'

type TypeTarget = Pick<Locator, 'click' | 'fill' | 'pressSequentially' | 'press' | 'inputValue'>

/**
 * 사람이 치는 것처럼 칸을 누르고 한 글자씩 넣은 뒤, 값이 들어갔는지 확인한다(최대 3번).
 * KB 화면은 키 입력을 받아야 값을 인식하는 칸이 있어 값만 바꿔 넣으면 빈칸으로 볼 수 있다.
 * 화면이 값을 가려서(*) 보여주면 확인할 수 없으므로 들어간 것으로 본다. 값은 로그에 남기지 않는다.
 */
export async function typeAndVerify(target: TypeTarget, value: string, settleMs = 400): Promise<boolean> {
  const plain = (s: string): string => s.replace(/[^0-9A-Za-z가-힣]/g, '')
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await clickWhenLoaded(target)
    await target.fill('')
    await target.pressSequentially(value, { delay: 40 })
    await target.press('Tab')
    await new Promise((r) => setTimeout(r, settleMs))
    const shown = await target.inputValue().catch(() => '')
    if (/[*●•]/.test(shown) || plain(shown) === plain(value)) return true
  }
  return false
}

export interface NameFieldSearch {
  /** 찾은 고객명 칸의 id. 없거나 하나로 정할 수 없으면 null. */
  id: string | null
  /** 주민번호 칸과 같은 화면에 보이는 입력칸 목록(id 끝부분과 이름표만 — 값은 담지 않는다). */
  seen: string[]
}

/**
 * 주민등록번호 칸과 같은 화면에서 고객명 칸을 찾는다.
 * KB 는 이미 등록된 고객이면 이름을 스스로 띄우지만, 처음인 고객이면 이름 칸을 비워 둔다.
 * 엉뚱한 칸에 이름을 넣지 않게 두 가지를 지킨다.
 *  - 같은 팝업 안의 칸만 본다(KB 화면은 같은 팝업의 칸 id 가 같은 말로 시작한다). 뒤에 깔린 화면의 검색칸은 제외.
 *  - 주민번호 칸에서 가까운 묶음부터 넓혀 가며, 딱 하나로 정해질 때만 고른다.
 */
export async function findNameField(rrnField: Pick<Locator, 'evaluate'>): Promise<NameFieldSearch> {
  return rrnField.evaluate((rrn): { id: string | null; seen: string[] } => {
    const tidy = (s: string | null | undefined): string => (s ?? '').replace(/필수|입력|\([^)]*\)|[^0-9A-Za-z가-힣]/g, '')
    const visible = (el: Element): boolean => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }
    const tail = (el: Element): string => el.id.split('_').pop() ?? ''
    const labels = (el: HTMLInputElement): string[] => {
      const found: Array<string | null | undefined> = [el.title, el.getAttribute('aria-label'), el.placeholder]
      for (const l of Array.from(el.labels ?? [])) found.push(l.textContent)
      const by = el.getAttribute('aria-labelledby')
      if (by) found.push(el.ownerDocument.getElementById(by)?.textContent)
      // 표의 제목 칸이나 바로 앞에 놓인 글자 — 사이에 다른 입력칸이 있으면 이 칸의 이름표가 아니다.
      for (let node: Element | null = el, i = 0; node && i < 3; i += 1, node = node.parentElement) {
        const before: Element | null = node.previousElementSibling
        if (!before) continue
        if (!before.matches('input,select,textarea') && !before.querySelector('input,select,textarea')) found.push(before.textContent)
        break
      }
      return found.map(tidy).filter((s) => s !== '' && s.length <= 20)
    }
    const popup = rrn.id.slice(0, rrn.id.lastIndexOf('_') + 1)
    if (popup === '') return { id: null, seen: [] }
    const inputs = (scope: Element): HTMLInputElement[] =>
      Array.from(scope.querySelectorAll('input')).filter(
        (el) => el !== rrn && el.id.startsWith(popup) && /^(text|search|)$/.test(el.getAttribute('type') ?? '') && visible(el)
      )
    const byId = (el: HTMLInputElement): boolean => /cust(omer)?(kor)?(nm|name)$/i.test(tail(el))
    const byLabel = (el: HTMLInputElement): boolean => labels(el).some((s) => /^(고객명|(고객)?(성명|이름))(주민(등록)?번호)?$/.test(s))

    let widest: HTMLInputElement[] = []
    for (let scope = rrn.parentElement; scope; scope = scope.parentElement) {
      widest = inputs(scope)
      const labelled = widest.filter(byLabel)
      const named = widest.filter(byId)
      const both = labelled.filter(byId)
      for (const group of [both, labelled, named]) if (group.length === 1) return { id: group[0].id, seen: [] }
      // 후보가 둘 이상이면 넓혀도 하나로 줄지 않는다.
      if (labelled.length + named.length > 0) break
    }
    return { id: null, seen: widest.slice(0, 12).map((el) => `${tail(el)}(${labels(el).join('/') || '이름표 없음'})`) }
  })
}

/**
 * 고객명 칸이 비어 있을 때만 이름을 넣는다. 보험사가 띄운 이름은 바꾸지 않는다.
 *  - 'kept'    보험사가 이름을 띄웠다
 *  - 'typed'   비어 있어서 넣었다
 *  - 'locked'  비어 있는데 입력할 수 없는 칸이다
 *  - 'failed'  넣었지만 제대로 들어가지 않았다
 */
export async function fillNameIfEmpty(
  target: TypeTarget & Pick<Locator, 'isEditable'>,
  name: string,
  { lookupMs = 3000, settleMs = 400 } = {}
): Promise<'kept' | 'typed' | 'locked' | 'failed'> {
  // 주민번호로 고객을 불러오는 동안 기다린다 — 먼저 넣으면 불러온 값과 겹친다.
  const deadline = Date.now() + lookupMs
  for (;;) {
    if ((await target.inputValue()).trim() !== '') return 'kept'
    if (Date.now() >= deadline) break
    await new Promise((r) => setTimeout(r, 250))
  }
  if (!(await target.isEditable())) return 'locked'
  return (await typeAndVerify(target, name, settleMs)) ? 'typed' : 'failed'
}
