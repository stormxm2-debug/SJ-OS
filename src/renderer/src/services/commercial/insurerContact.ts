/**
 * 보험사 이름으로 연락처를 찾는 순수 함수 — 증권에서 읽힌 이름은 '삼성화재해상보험(주)'처럼
 * 제각각이라 줄기(삼성·메리츠…)와 종류(생명/손해)를 맞춰 본다. 테스트에서 직접 불러 쓴다.
 */
const clean = (s: string): string => s.replace(/\s+/g, '').replace(/\(주\)|주식회사|㈜/g, '')

type Kind = '생명' | '손해' | ''
const kindOf = (s: string): Kind => (/생명|라이프|연금/.test(s) ? '생명' : /손해|화재|해상|손보/.test(s) ? '손해' : '')
const stemOf = (s: string): string => clean(s).replace(/손해보험|화재해상보험|화재해상|화재보험|해상화재보험|해상보험|생명보험|화재|해상|생명|손보|보험/g, '')

/** names 중에서 insurer 와 같은 회사의 위치를 찾는다. 없으면 -1. */
export function matchInsurerIndex(insurer: string | null | undefined, names: readonly string[]): number {
  const q = clean(insurer ?? '')
  if (!q) return -1
  const exact = names.findIndex((n) => clean(n) === q)
  if (exact >= 0) return exact
  const stem = stemOf(q)
  if (stem.length < 2) return -1
  const kind = kindOf(q)
  // 줄기가 같고 종류(생명/손해)가 어긋나지 않는 회사 — 삼성화재 ≠ 삼성생명
  return names.findIndex((n) => stemOf(n) === stem && (!kind || !kindOf(n) || kindOf(n) === kind))
}
