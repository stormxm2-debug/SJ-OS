/**
 * 진단비·항암치료 담보 나누기 — 같은 카테고리 안에서도 보장 범위가 다르면 더하면 안 된다.
 * (뇌혈관질환진단비와 뇌출혈진단비, 암진단비와 고액암진단비, 표적항암약물과 항암방사선 등)
 *
 * 담보명에서 종류를 읽어 같은 종류끼리만 한 줄로 묶는다. 조건이 붙은 담보(특정Ⅰ·재진단·
 * 특정 부위 한정 등)나 기준을 못 찾은 담보는 담보명 그대로 한 줄씩 둔다.
 *
 * 순수 함수 — test/diagnosisBenefit.test.mjs 로 검증.
 */
import { cleanSurgeryLabel, type SplitClass, type SplitRow } from './surgeryBenefit'

export const DIAGNOSIS_CATEGORIES = ['암진단', '유사암', '뇌혈관진단', '심장진단', '항암치료'] as const
export type DiagnosisCategory = (typeof DIAGNOSIS_CATEGORIES)[number]

export const DIAGNOSIS_GROUP_LABEL: Record<DiagnosisCategory, string> = {
  암진단: '암',
  유사암: '유사암·소액암',
  뇌혈관진단: '뇌혈관',
  심장진단: '심장',
  항암치료: '항암 치료'
}

const BASE: Record<DiagnosisCategory, number> = { 암진단: 100, 유사암: 200, 뇌혈관진단: 300, 심장진단: 400, 항암치료: 500 }

export interface DiagnosisItemInput {
  label: string
  amountManwon: number | null
  category: DiagnosisCategory
}

function row(category: DiagnosisCategory, slug: string, label: string, order: number): SplitClass {
  return { key: `${category}|${slug}`, label, cause: category, order: BASE[category] + order }
}
function asIs(category: DiagnosisCategory, label: string): SplitClass {
  const name = cleanSurgeryLabel(label)
  return row(category, `etc|${name.replace(/\s+/g, '')}`, name, 80)
}

/** 범위를 좁히거나 조건을 다는 표기 — 있으면 대표 줄로 묶지 않고 담보명 그대로 둔다. */
const QUALIFIED = /특정|산정특례|중증|재진단|이차|2차|전이|수술|치료비|치료시|혈전|납입|면제|지원|\([A-Z]\d|\(Ⅰ\d|I\d\d/

/** 담보명 하나를 진단비·항암치료 줄로 분류. */
export function classifyDiagnosis(label: string, category: DiagnosisCategory): SplitClass {
  const l = label.replace(/\s+/g, '')

  if (category === '암진단') {
    if (/납입|면제|지원/.test(l)) return asIs(category, label)
    if (/재진단|이차암|2차암|전이암/.test(l)) return row(category, 're', '재진단암(2차암) 진단비', 30)
    if (/고액암|특정고액|고액치료비암/.test(l)) return row(category, 'high', '고액암 진단비', 10)
    if (/소액암/.test(l)) return row(category, 'small', '소액암 진단비', 40)
    // 특정 부위 암(간암·폐암·유방암 등)은 일반 암진단비와 다른 줄
    if (/(간|폐|위|대장|췌장|담도|식도|유방|전립선|자궁|난소|방광|신장|혈액|뇌|갑상선|남성|여성|생식기|호흡기|소화기|부인과|3대|5대|10대|특정)암/.test(l)) return asIs(category, label)
    if (/암진단/.test(l)) return row(category, 'general', '암 진단비 (유사암 제외)', 0)
    return asIs(category, label)
  }

  if (category === '유사암') {
    if (/납입|면제|지원|치료|수술/.test(l)) return asIs(category, label)
    if (/유사암진단/.test(l)) return row(category, 'similar', '유사암 진단비', 0)
    if (/소액암진단/.test(l)) return row(category, 'small', '소액암 진단비', 5)
    const kinds = ['갑상선암', '기타피부암', '제자리암', '경계성종양'].filter((k) => l.includes(k))
    if (kinds.length === 1 && /진단/.test(l)) return row(category, `one|${kinds[0]}`, `${kinds[0]} 진단비`, 10 + ['갑상선암', '기타피부암', '제자리암', '경계성종양'].indexOf(kinds[0]))
    return asIs(category, label)
  }

  if (category === '뇌혈관진단') {
    if (!/진단/.test(l) || QUALIFIED.test(l)) return asIs(category, label)
    if (/뇌혈관질환/.test(l)) return row(category, 'cvd', '뇌혈관질환 진단비', 0)
    if (/뇌졸중/.test(l)) return row(category, 'stroke', '뇌졸중 진단비', 10)
    if (/뇌출혈/.test(l)) return row(category, 'bleed', '뇌출혈 진단비', 20)
    if (/뇌경색/.test(l)) return row(category, 'infarct', '뇌경색 진단비', 30)
    return asIs(category, label)
  }

  if (category === '심장진단') {
    if (/부정맥/.test(l) && /진단/.test(l)) return row(category, 'arr', '부정맥 진단비', 30)
    if (!/진단/.test(l) || QUALIFIED.test(l)) return asIs(category, label)
    if (/허혈성?심장질환/.test(l)) return row(category, 'ihd', '허혈성심장질환 진단비', 0)
    if (/급성심근경색/.test(l)) return row(category, 'ami', '급성심근경색 진단비', 10)
    if (/심부전/.test(l)) return row(category, 'hf', '심부전 진단비', 40)
    return asIs(category, label)
  }

  // 항암치료 — 종류가 뚜렷하고 부위 한정이 없을 때만 대표 줄로 묶는다
  if (/통합치료|직접치료|주요치료|암중점|여성|남성|생식기|특정|\((?!CAR)[^)]*암\)/.test(l)) return asIs(category, label)
  const nonCovered = /비급여/.test(l)
  if (/카티|CAR-?T/i.test(l)) return row(category, 'cart', '카티(CAR-T) 항암치료비', 60)
  if (/중입자/.test(l)) return row(category, 'heavy', '항암 중입자방사선 치료비', 50)
  if (/양성자/.test(l)) return row(category, 'proton', '항암 양성자방사선 치료비', 45)
  if (/세기조절/.test(l)) return row(category, 'imrt', '항암 세기조절방사선 치료비', 40)
  if (/표적항암약물/.test(l)) return nonCovered ? row(category, 'target|non', '표적항암약물 치료비 (비급여)', 25) : row(category, 'target', '표적항암약물 치료비', 20)
  if (/호르몬/.test(l)) return row(category, 'hormone', '항암호르몬 치료비', 30)
  if (/항암방사선약물|항암약물방사선/.test(l)) return row(category, 'both', '항암방사선·약물 치료비', 0)
  if (/항암방사선/.test(l)) return row(category, 'radio', '항암방사선 치료비', 5)
  if (/항암약물/.test(l)) return row(category, 'chemo', '항암약물 치료비', 10)
  return asIs(category, label)
}

/** 열(이전·회사별)마다의 진단비·항암치료 담보 → 종류별 줄. */
export function buildDiagnosisRows(columns: DiagnosisItemInput[][]): SplitRow[] {
  const map = new Map<string, SplitRow>()
  columns.forEach((items, col) => {
    for (const it of items) {
      const c = classifyDiagnosis(it.label, it.category)
      let r = map.get(c.key)
      if (!r) {
        r = { ...c, values: columns.map(() => 0) }
        map.set(c.key, r)
      }
      r.values[col] += it.amountManwon ?? 0
    }
  })
  return Array.from(map.values()).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, 'ko'))
}
