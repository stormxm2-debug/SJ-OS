/**
 * 상해골절 담보 나누기 — 골절진단비·골절수술비·깁스·화상진단·창상봉합은 서로 다른 상황에 나오는
 * 금액이라 한꺼번에 더하면 의미가 없다. 담보명에서 종류를 읽어 같은 종류끼리만 한 줄로 묶는다.
 *
 * 순수 함수 — test/fractureBenefit.test.mjs 로 검증.
 */
import { cleanSurgeryLabel, type SplitClass } from './surgeryBenefit'

export type FractureGroup = '골절' | '화상' | '창상' | '기타'

const BASE: Record<FractureGroup, number> = { 골절: 100, 화상: 300, 창상: 500, 기타: 900 }

function cls(group: FractureGroup, slug: string, label: string, order: number): SplitClass {
  return { key: `${group}|${slug}`, label, cause: group, order: BASE[group] + order }
}

/** 담보명 하나를 상해골절 줄로 분류. */
export function classifyFracture(label: string): SplitClass {
  const l = label.replace(/\s+/g, '')

  if (/깁스/.test(l)) return cls('골절', 'cast', '깁스치료비', 60)
  if (/철심/.test(l)) return cls('골절', 'pin', '골절 철심제거 수술비', 50)

  if (/골절/.test(l)) {
    // "5대골절진단비" 같은 N대 골절은 일반 골절과 다른 줄
    const nd = l.match(/(\d{1,2})대골절/)
    const n = nd ? Number(nd[1]) : 0
    const prefix = n ? `${n}대 골절` : '골절'
    if (/수술/.test(l)) return cls('골절', `surgery|${n}`, `${prefix} 수술비`, 30 + (n ? 5 : 0))
    if (/진단/.test(l)) return cls('골절', `diag|${n}`, `${prefix} 진단비`, n ? 10 : 0)
    return cls('골절', `etc|${cleanSurgeryLabel(label).replace(/\s+/g, '')}`, cleanSurgeryLabel(label), 80)
  }

  if (/화상/.test(l)) {
    if (/중대한|중증|부식/.test(l)) return cls('화상', 'severe', '중대한 화상·부식 진단비', 10)
    if (/수술/.test(l)) return cls('화상', 'surgery', '화상 수술비', 20)
    if (/진단/.test(l)) return cls('화상', 'diag', '화상 진단비', 0)
    return cls('화상', `etc|${cleanSurgeryLabel(label).replace(/\s+/g, '')}`, cleanSurgeryLabel(label), 80)
  }

  if (/창상|봉합/.test(l)) {
    if (/안면/.test(l)) return cls('창상', 'face', '창상봉합술 (안면부)', 10)
    return cls('창상', 'plain', '창상봉합술', 0)
  }

  const name = cleanSurgeryLabel(label)
  return cls('기타', `etc|${name.replace(/\s+/g, '')}`, name, 0)
}
