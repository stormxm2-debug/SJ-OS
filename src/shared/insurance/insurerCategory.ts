/**
 * 보험사 카테고리 분류·선택 목록 — 보험금 청구서 화면의 보험사 선택(ClaimInsurerPicker)용.
 *
 * - 손해보험 / 생명보험 / 유사보험(공제·우체국) 3개 섹션으로 나눈다.
 * - 카탈로그에 없는 보험사(DB에 등록된 공식 양식·접수 팩스 이름 등)도
 *   classifyInsurer 로 자동 분류해 해당 섹션 끝에 합친다.
 * - 이름 매칭은 insurerName.ts 의 normalizeInsurerName 키를 쓴다
 *   (예: '삼성화재해상보험(주)' ↔ '삼성화재', '동부화재' ↔ 'DB손해보험').
 *
 * 로고 파일은 src/renderer/public/insurer-logos/ 에 번들된 공식 로고(상단 [보험사] 메뉴와 동일)를
 * 쓰고, 없는 보험사는 브랜드색 모노그램 배지로 대체한다. color 는 브랜드 근사색이다.
 */

import { normalizeInsurerName } from './insurerName.ts'

export type InsurerCategory = '손해보험' | '생명보험' | '유사보험'

export const INSURER_CATEGORIES: InsurerCategory[] = ['손해보험', '생명보험', '유사보험']

export interface InsurerCatalogEntry {
  /** 화면에 보여 주는 짧은 이름 */
  name: string
  category: InsurerCategory
  /** 브랜드 근사색 — 모노그램 배지 배경/글자색 */
  color: string
  /** public/insurer-logos/ 번들 로고 파일명 */
  logo?: string
  /** 같은 회사를 가리키는 다른 표기(매칭·검색용) */
  aliases?: string[]
  /** 로고가 없을 때 모노그램 글자(기본: 이름 앞 두 글자) */
  mark?: string
}

/** 사업자·접수 팩스 등록명이 카탈로그에 없을 때 쓰는 기본 색. */
const FALLBACK_COLOR = '#2272eb'

export const INSURER_CATALOG: InsurerCatalogEntry[] = [
  // ── 손해보험 ──
  { name: '삼성화재', category: '손해보험', color: '#1428A0', logo: 'samsunghwajae.png', aliases: ['삼성화재해상보험'] },
  { name: '현대해상', category: '손해보험', color: '#F26822', logo: 'hyundaihaesang.png', aliases: ['현대해상화재보험'] },
  { name: 'DB손해보험', category: '손해보험', color: '#009490', logo: 'dbsonbo.png', aliases: ['DB손보', '동부화재'] },
  { name: 'KB손해보험', category: '손해보험', color: '#B8860B', logo: 'kbsonbo.png', aliases: ['KB손보'] },
  { name: '메리츠화재', category: '손해보험', color: '#E60012', logo: 'meritz.png', aliases: ['메리츠화재해상보험'] },
  { name: '한화손해보험', category: '손해보험', color: '#F37321', logo: 'hanwhasonbo.png', aliases: ['한화손보'] },
  { name: '흥국화재', category: '손해보험', color: '#E6007E', logo: 'heungkukhwajae.png', aliases: ['흥국화재해상보험'] },
  { name: '롯데손해보험', category: '손해보험', color: '#DA291C', logo: 'lottesonbo.png' },
  { name: '하나손해보험', category: '손해보험', color: '#009178', aliases: ['하나손보'] },
  { name: 'NH농협손해보험', category: '손해보험', color: '#0079C1', logo: 'nhsonbo.png', aliases: ['농협손해보험', '농협손보'] },
  { name: 'AXA손해보험', category: '손해보험', color: '#00008F', mark: 'AXA' },
  { name: '캐롯손해보험', category: '손해보험', color: '#2DB400', aliases: ['캐롯'] },
  { name: '라이나손해보험', category: '손해보험', color: '#1A1A1A', logo: 'linasonbo.png' },
  { name: 'AIG손해보험', category: '손해보험', color: '#001F60', logo: 'aigsonbo.png' },
  { name: '카카오페이손해보험', category: '손해보험', color: '#F5B800', mark: 'pay' },
  { name: 'MG손해보험', category: '손해보험', color: '#1D4ED8', aliases: ['예별손해보험'] },

  // ── 생명보험 ──
  { name: '삼성생명', category: '생명보험', color: '#1428A0', logo: 'samsunglife.png' },
  { name: '한화생명', category: '생명보험', color: '#F37321', logo: 'hanwhalife.png' },
  { name: '교보생명', category: '생명보험', color: '#036B3F', logo: 'kyobolife.png' },
  { name: '신한라이프', category: '생명보험', color: '#0046FF', logo: 'shinhanlife.png', aliases: ['신한라이프생명', '신한생명', '오렌지라이프'] },
  { name: 'NH농협생명', category: '생명보험', color: '#0079C1', logo: 'nhlife.png', aliases: ['농협생명'] },
  { name: '미래에셋생명', category: '생명보험', color: '#F58220', logo: 'miraeassetlife.png' },
  { name: '동양생명', category: '생명보험', color: '#F58025' },
  { name: '흥국생명', category: '생명보험', color: '#E6007E' },
  { name: 'KB라이프', category: '생명보험', color: '#B8860B', logo: 'kblife.png', aliases: ['KB라이프생명', '푸르덴셜생명'] },
  { name: '라이나생명', category: '생명보험', color: '#111111', logo: 'linalife.png' },
  { name: '메트라이프생명', category: '생명보험', color: '#0090DA', logo: 'metlife.png', aliases: ['메트라이프'] },
  { name: 'AIA생명', category: '생명보험', color: '#D31145', logo: 'aialife.png' },
  { name: 'KDB생명', category: '생명보험', color: '#005EB8', logo: 'kdblife.png' },
  { name: 'DB생명', category: '생명보험', color: '#009490', logo: 'dblife.png' },
  { name: 'iM라이프', category: '생명보험', color: '#0E4A84', aliases: ['iM라이프생명', 'DGB생명'] },
  { name: 'ABL생명', category: '생명보험', color: '#E4032E', aliases: ['알리안츠생명'], mark: 'ABL' },
  { name: '하나생명', category: '생명보험', color: '#009178' },
  { name: 'IBK연금보험', category: '생명보험', color: '#0086D4', logo: 'ibkannuity.png' },
  { name: '처브라이프', category: '생명보험', color: '#1B2A4A', logo: 'chubblife.png' },
  { name: '카디프생명', category: '생명보험', color: '#00915A', logo: 'cardiflife.png', aliases: ['BNP파리바카디프', 'BNP파리바카디프생명'] },
  { name: '교보라이프플래닛', category: '생명보험', color: '#036B3F' },

  // ── 유사보험(공제·우체국) ──
  { name: '우체국보험', category: '유사보험', color: '#D6001C', logo: 'epostlife.png', aliases: ['우체국'] },
  { name: '신협공제', category: '유사보험', color: '#0072BC', logo: 'shinhyup.png', aliases: ['신협'] },
  { name: '새마을금고공제', category: '유사보험', color: '#1D6FB8', aliases: ['새마을금고', 'MG새마을금고', 'MG새마을금고공제'], mark: 'MG' },
  { name: '수협공제', category: '유사보험', color: '#0083CB', logo: 'suhyup.png', aliases: ['수협'] },
  { name: '더케이교직원공제', category: '유사보험', color: '#00A551', aliases: ['더케이', '교직원공제', 'KTCU'], mark: 'KTCU' }
]

export interface InsurerPickerItem {
  name: string
  category: InsurerCategory
  color: string
  logo?: string
  /** 로고가 없을 때 모노그램 글자 */
  mark?: string
  /** 검색용 — 이름·별칭을 공백 없이 소문자로 이어 붙인 문자열 */
  searchText: string
  /** 공식 청구서 양식이 등록됨 */
  hasForm: boolean
  /** 접수 팩스가 등록됨 */
  hasFax: boolean
}

export interface InsurerPickerGroup {
  category: InsurerCategory
  items: InsurerPickerItem[]
}

export interface InsurerPickerSource {
  /** 공식 양식이 등록된 보험사 이름 */
  forms?: string[]
  /** 접수 팩스가 등록된 보험사 이름 */
  faxes?: string[]
  /** 그 밖에 보여 줄 보험사 이름 */
  extra?: string[]
}

function searchable(text: string): string {
  return text.replace(/\s/g, '').toLowerCase()
}

let catalogIndexCache: Map<string, InsurerCatalogEntry> | null = null

/** 정규화 키 → 카탈로그 항목 (이름·별칭 모두). */
function catalogIndex(): Map<string, InsurerCatalogEntry> {
  if (catalogIndexCache) return catalogIndexCache
  const map = new Map<string, InsurerCatalogEntry>()
  for (const entry of INSURER_CATALOG) {
    for (const n of [entry.name, ...(entry.aliases ?? [])]) {
      const key = normalizeInsurerName(n)
      if (key && !map.has(key)) map.set(key, entry)
    }
  }
  catalogIndexCache = map
  return map
}

/**
 * 보험사 이름 하나를 손해보험 / 생명보험 / 유사보험으로 분류한다.
 * 카탈로그(별칭 포함) 우선 → 키워드 → 알 수 없으면 유사보험(기타).
 */
export function classifyInsurer(name: string | null | undefined): InsurerCategory {
  const raw = String(name ?? '').trim()
  if (!raw) return '유사보험'
  const key = normalizeInsurerName(raw)
  const hit = key ? catalogIndex().get(key) : undefined
  if (hit) return hit.category

  const compact = raw.replace(/\s|\(주\)|㈜|주식회사/g, '')
  if (/우체국|우정사업|공제|신협|새마을금고|수협|교직원|더케이|ktcu|kfcc/i.test(compact)) return '유사보험'
  if (/생명|라이프|연금|카디프|메트라이프|처브/i.test(compact)) return '생명보험'
  if (/손해|손보|화재|해상|캐롯|axa|카카오페이/i.test(compact)) return '손해보험'
  return '유사보험'
}

/**
 * 카탈로그 + 등록 보험사(공식 양식·접수 팩스)를 3개 카테고리 그룹으로 만든다.
 * - 순서: 손해보험 → 생명보험 → 유사보험, 각 그룹 안은 카탈로그 순서 → 동적 등록 순서.
 * - 카탈로그에 있는 회사는 다른 표기(예: '삼성화재해상보험')로 등록돼 있어도
 *   같은 카드 하나로 합치고 hasForm/hasFax 만 켠다.
 * - 카탈로그에 없는 등록 보험사는 classifyInsurer 로 분류해 그 그룹 끝에 붙인다.
 */
export function buildInsurerPickerGroups(input: InsurerPickerSource = {}): InsurerPickerGroup[] {
  const index = catalogIndex()
  const itemsByCategory: Record<InsurerCategory, InsurerPickerItem[]> = {
    손해보험: [],
    생명보험: [],
    유사보험: []
  }

  for (const entry of INSURER_CATALOG) {
    itemsByCategory[entry.category].push({
      name: entry.name,
      category: entry.category,
      color: entry.color,
      logo: entry.logo,
      mark: entry.mark,
      searchText: searchable([entry.name, ...(entry.aliases ?? [])].join(' ')),
      hasForm: false,
      hasFax: false
    })
  }

  const findItem = (name: string): InsurerPickerItem | undefined => {
    const key = normalizeInsurerName(name)
    if (!key) return undefined
    const entry = index.get(key)
    if (entry) return itemsByCategory[entry.category].find((i) => i.name === entry.name)
    for (const category of INSURER_CATEGORIES) {
      const hit = itemsByCategory[category].find((i) => normalizeInsurerName(i.name) === key)
      if (hit) return hit
    }
    return undefined
  }

  const ensureItem = (rawName: string | null | undefined): InsurerPickerItem | undefined => {
    const name = String(rawName ?? '').trim()
    if (!name) return undefined
    const found = findItem(name)
    if (found) return found
    const category = classifyInsurer(name)
    const item: InsurerPickerItem = {
      name,
      category,
      color: FALLBACK_COLOR,
      searchText: searchable(name),
      hasForm: false,
      hasFax: false
    }
    itemsByCategory[category].push(item)
    return item
  }

  for (const n of input.extra ?? []) ensureItem(n)
  for (const n of input.forms ?? []) {
    const item = ensureItem(n)
    if (item) item.hasForm = true
  }
  for (const n of input.faxes ?? []) {
    const item = ensureItem(n)
    if (item) item.hasFax = true
  }

  return INSURER_CATEGORIES.map((category) => ({ category, items: itemsByCategory[category] }))
}

export type InsurerCategoryFilter = InsurerCategory | '전체'

/** 카테고리 필터 + 검색어(이름·별칭)로 그룹을 거른다. 항목이 없는 그룹은 뺀다. */
export function filterInsurerGroups(
  groups: InsurerPickerGroup[],
  query: string,
  category: InsurerCategoryFilter = '전체'
): InsurerPickerGroup[] {
  const q = searchable(query ?? '')
  return groups
    .filter((g) => category === '전체' || g.category === category)
    .map((g) => ({ category: g.category, items: g.items.filter((it) => !q || it.searchText.includes(q)) }))
    .filter((g) => g.items.length > 0)
}
