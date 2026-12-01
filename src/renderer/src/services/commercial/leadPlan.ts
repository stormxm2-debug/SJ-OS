import type { LeadInput } from './leadService'

/**
 * DB 배분 계획 — 순수 계산(저장·화면 없음).
 *  - 업로드한 DB의 분석 요약(건수·전화 형식·지역 분포)
 *  - 직원별 '개수 지정' 배정 계획(합계 검증 · 남는 건은 미배정으로)
 * 화면과 서버 호출은 LeadDistributionPage / leadService 가 맡는다.
 */

const SIDO: [string, string[]][] = [
  ['서울', ['서울']],
  ['부산', ['부산']],
  ['대구', ['대구']],
  ['인천', ['인천']],
  ['광주', ['광주']],
  ['대전', ['대전']],
  ['울산', ['울산']],
  ['세종', ['세종']],
  ['경기', ['경기']],
  ['강원', ['강원']],
  ['충북', ['충청북', '충북']],
  ['충남', ['충청남', '충남']],
  ['전북', ['전라북', '전북']],
  ['전남', ['전라남', '전남']],
  ['경북', ['경상북', '경북']],
  ['경남', ['경상남', '경남']],
  ['제주', ['제주']]
]

/** "광주 광산구 ○○동" → "광주", "전라남도 화순군" → "전남". 시·도를 못 알아보면 첫 단어. */
export function normalizeRegion(raw: string): string {
  const t = (raw ?? '').trim()
  if (!t) return ''
  for (const [abbr, keys] of SIDO) {
    for (const k of keys) if (t.startsWith(k)) return abbr
  }
  return t.split(/\s+/)[0].slice(0, 10)
}

// 머리글 어디에든 들어 있으면 지역 열로 본다 (희망지역·고객주소·거주지 등). '주소록'처럼 엉뚱한 건 값 검사에서 걸러진다.
const REGION_HEADER = /(지역|시도|시\/도|광역|시군구|시\/군\/구|군구|구군|시군|주소|거주|소재지|주거|사는\s*곳|동네)/

/** 지역을 나누는 단위: 시·도(전남) 또는 시·군·구(전남 화순군). */
export type RegionLevel = 'sido' | 'sigungu'

/**
 * 주소 문자열 → 지역 이름.
 *  - sido    : "전라남도 화순군 ○○읍" → "전남"
 *  - sigungu : "전라남도 화순군 ○○읍" → "전남 화순군", "광주 광산구 ○○동" → "광주 광산구"
 * 시·군·구를 못 찾으면 시·도만 돌려준다.
 */
export function regionFromText(raw: string, level: RegionLevel = 'sido'): string {
  // 앞에 붙은 우편번호 "(58100)" / "58100" 은 지운다.
  const text = (raw ?? '').trim().replace(/^[([]?\d{5}[)\]]?[\s,]*/, '')
  if (!text) return ''
  const sido = normalizeRegion(text)
  if (level === 'sido') return sido
  const tokens = text.split(/\s+/)
  // 첫 단어는 시·도(또는 알 수 없는 지역명)이므로, 그 뒤에서 시·군·구를 찾는다.
  const sigungu = tokens.slice(1).find((t) => t.length >= 2 && /[시군구]$/.test(t))
  return sigungu ? `${sido} ${sigungu}` : sido
}

/** 파일 판독이 메모에 합쳐 둔 "헤더: 값 / 헤더: 값" 에서 지역을 꺼낸다. 없으면 ''. */
export function regionOfLead(lead: LeadInput, level: RegionLevel = 'sido'): string {
  const memo = lead.memo ?? ''
  // 시도·시군구·주소처럼 지역에 관한 열이 여러 개면 순서대로 이어 붙여서 한 번에 읽는다.
  const values: string[] = []
  for (const part of memo.split(' / ')) {
    const i = part.indexOf(':')
    if (i < 0) continue
    const header = part.slice(0, i).trim()
    const value = part.slice(i + 1).trim()
    if (REGION_HEADER.test(header) && value) values.push(value)
  }
  if (values.length > 0) return regionFromText(values.join(' '), level)
  // 지역 머리글이 없으면(머리글 없는 파일·붙여넣기) 값 중에서 시·도 이름으로 시작하는 칸을 찾는다.
  const candidates = [...memo.split(' / ').map((part) => {
    const i = part.indexOf(':')
    return (i >= 0 ? part.slice(i + 1) : part).trim()
  }), (lead.source ?? '').trim()]
  for (const v of candidates) {
    const t = v.replace(/^[([]?\d{5}[)\]]?[\s,]*/, '')
    if (SIDO.some(([, keys]) => keys.some((k) => t.startsWith(k)))) return regionFromText(t, level)
  }
  return ''
}

/** 전화번호 숫자만 (+82 → 0). */
export function phoneDigits(raw?: string): string {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('82') && d.length >= 11) d = '0' + d.slice(2)
  return d
}

/** 이름 비교용: 공백·기호 제거. */
function nameKey(raw?: string): string {
  return (raw ?? '').replace(/[\s.,·()\-_'"`]/g, '').toLowerCase()
}

/** 두 번호가 같은 사람으로 볼 만큼 비슷한지: 같거나, 길이가 같고 1자리만 다름(오타). */
function phonesClose(a: string, b: string): boolean {
  if (a.length < 10 || b.length < 10) return false
  if (a === b) return true
  if (a.slice(-8) === b.slice(-8)) return true // 010/011 등 앞자리만 다른 경우
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++diff > 1) return false
  return true
}

export interface DupMark {
  dup: boolean
  /** 화면 표시용 사유 (예: '같은 번호 · 이미 등록(홍길동)') */
  reason?: string
}

/**
 * 동일인 추정: 이름·휴대폰이 비슷하면 같은 사람으로 본다.
 *  - 번호가 같으면 이름이 달라도 동일인 (예: 홍길동 / 홍 길동 / 홍길동님)
 *  - 이름이 같고 번호가 1자리 차이·뒤 8자리 같음이면 동일인 (오타·번호 표기 차이)
 * existing = 이미 DB에 있는 리드, rows = 이번에 올린 행(위에서부터 처음 나온 사람만 살린다).
 */
export function markDuplicates(rows: LeadInput[], existing: { name?: string; phone?: string }[]): DupMark[] {
  const ex = existing.map((e) => ({ nm: nameKey(e.name), d: phoneDigits(e.phone), name: e.name ?? '' }))
  const seen: { nm: string; d: string; name: string }[] = []
  return rows.map((r) => {
    const nm = nameKey(r.name)
    const d = phoneDigits(r.phone)
    const check = (pool: { nm: string; d: string; name: string }[]): { why: string; name: string } | null => {
      for (const o of pool) {
        if (d.length >= 10 && o.d === d) return { why: '같은 번호', name: o.name }
        if (nm.length >= 2 && nm === o.nm && phonesClose(d, o.d)) return { why: '이름 같고 번호 거의 같음', name: o.name }
      }
      return null
    }
    const inDb = check(ex)
    const inFile = inDb ? null : check(seen)
    seen.push({ nm, d, name: r.name ?? '' })
    if (inDb) return { dup: true, reason: `${inDb.why} · 이미 등록(${inDb.name || '이름없음'})` }
    if (inFile) return { dup: true, reason: `${inFile.why} · 이번 파일에 이미 있음(${inFile.name || '이름없음'})` }
    return { dup: false }
  })
}

const PHONE_OK = /^01\d-?\d{3,4}-?\d{4}$/

export interface LeadAnalysis {
  total: number
  withPhone: number
  /** 전화번호가 없거나 휴대폰 형식(01X)이 아닌 건 */
  invalidPhone: number
  /** 지역별 건수(많은 순). 지역 열이 없으면 빈 배열. */
  regions: { region: string; count: number }[]
  noRegion: number
}

export function analyzeLeads(rows: LeadInput[], level: RegionLevel = 'sido'): LeadAnalysis {
  let withPhone = 0
  let invalidPhone = 0
  let noRegion = 0
  const byRegion = new Map<string, number>()
  for (const r of rows) {
    const phone = (r.phone ?? '').trim()
    if (phone) withPhone += 1
    if (!PHONE_OK.test(phone)) invalidPhone += 1
    const region = regionOfLead(r, level)
    if (!region) noRegion += 1
    else byRegion.set(region, (byRegion.get(region) ?? 0) + 1)
  }
  const regions = [...byRegion.entries()].map(([region, count]) => ({ region, count })).sort((a, b) => b.count - a.count)
  return { total: rows.length, withPhone, invalidPhone, regions, noRegion }
}

/** 총 건수를 직원 수로 균등 분할(나머지는 앞사람부터 +1). */
export function equalCounts(total: number, ids: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  if (ids.length === 0) return out
  const base = Math.floor(total / ids.length)
  const rem = total % ids.length
  ids.forEach((id, i) => {
    out[id] = base + (i < rem ? 1 : 0)
  })
  return out
}

/** 입력칸 문자열 → 0 이상 정수 (빈칸·음수·소수·문자는 0). */
export function toCount(v: unknown): number {
  const n = Number(String(v ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export interface CountPlan {
  ok: boolean
  error?: string
  /** 직원별로 받을 행 (건수 0인 직원은 빠진다). 파일 순서대로 앞에서부터 잘라 준다. */
  groups: { fcId: string; rows: LeadInput[] }[]
  /** 어느 직원에게도 안 간 행 — 미배정으로 저장한다. */
  leftover: LeadInput[]
}

export function planByCounts(rows: LeadInput[], order: string[], counts: Record<string, unknown>): CountPlan {
  const wanted = order.map((id) => ({ id, n: toCount(counts[id]) })).filter((x) => x.n > 0)
  const sum = wanted.reduce((a, b) => a + b.n, 0)
  if (rows.length === 0) return { ok: false, error: '배정할 DB가 없습니다.', groups: [], leftover: [] }
  if (sum === 0) return { ok: false, error: '직원별 개수를 입력해 주세요.', groups: [], leftover: [] }
  if (sum > rows.length) {
    return { ok: false, error: `입력한 합계(${sum}건)가 배정할 DB(${rows.length}건)보다 많습니다.`, groups: [], leftover: [] }
  }
  const groups: { fcId: string; rows: LeadInput[] }[] = []
  let cursor = 0
  for (const w of wanted) {
    groups.push({ fcId: w.id, rows: rows.slice(cursor, cursor + w.n) })
    cursor += w.n
  }
  return { ok: true, groups, leftover: rows.slice(cursor) }
}

export interface RegionPlan {
  ok: boolean
  error?: string
  groups: { fcId: string; rows: LeadInput[] }[]
  /** 지역이 없거나 담당 FC가 없거나, FC 상한·지역 개수에 걸린 행 — 미배정으로 저장하거나 남겨 둔다. */
  leftover: LeadInput[]
  /** 지역별 전체 건수와 이번에 배정되는 건수 (지역 없는 행은 '(지역 없음)') */
  byRegion?: { region: string; total: number; assigned: number }[]
}

/**
 * 지역별 담당 FC 배정.
 *  - 행의 지역(시·도)에 담당 FC가 있으면 그 FC들에게, 현재 받은 건수가 가장 적은 사람부터 번갈아 준다.
 *  - cap(FC당 최대 건수)이 있으면 다 찬 FC는 건너뛰고, 모두 차면 미배정으로 남긴다.
 *  - 지역이 없거나 담당 FC가 없는 행은 미배정.
 */
export function planByRegion(
  rows: LeadInput[],
  mapping: Record<string, string[]>,
  cap?: number,
  level: RegionLevel = 'sido',
  limits: Record<string, number> = {}
): RegionPlan {
  if (rows.length === 0) return { ok: false, error: '배정할 DB가 없습니다.', groups: [], leftover: [] }
  const mappedRegions = Object.entries(mapping).filter(([, ids]) => ids.length > 0)
  if (mappedRegions.length === 0) return { ok: false, error: '지역별 담당 FC를 한 곳 이상 지정해 주세요.', groups: [], leftover: [] }

  const limit = cap && cap > 0 ? Math.floor(cap) : Infinity
  const received = new Map<string, LeadInput[]>()
  const leftover: LeadInput[] = []
  const totals = new Map<string, number>()
  const assignedBy = new Map<string, number>()
  for (const row of rows) {
    const region = regionOfLead(row, level)
    const label = region || '(지역 없음)'
    totals.set(label, (totals.get(label) ?? 0) + 1)
    // 지역별로 입력한 개수(파일 순서대로 앞에서부터)를 넘으면 이번에는 배정하지 않는다.
    const regionLimit = region && region in limits ? limits[region] : Infinity
    if ((assignedBy.get(label) ?? 0) >= regionLimit) {
      leftover.push(row)
      continue
    }
    const candidates = region ? mapping[region] ?? [] : []
    let pick: string | null = null
    for (const id of candidates) {
      const n = received.get(id)?.length ?? 0
      if (n >= limit) continue
      if (pick === null || n < (received.get(pick)?.length ?? 0)) pick = id
    }
    if (pick === null) {
      leftover.push(row)
      continue
    }
    const list = received.get(pick) ?? []
    list.push(row)
    received.set(pick, list)
    assignedBy.set(label, (assignedBy.get(label) ?? 0) + 1)
  }
  const byRegion = [...totals.entries()].map(([region, total]) => ({ region, total, assigned: assignedBy.get(region) ?? 0 }))
  if (received.size === 0) return { ok: false, error: '배정할 DB가 없습니다. 담당 FC가 없거나 개수가 0입니다.', groups: [], leftover: rows, byRegion }
  return { ok: true, groups: [...received.entries()].map(([fcId, r]) => ({ fcId, rows: r })), leftover, byRegion }
}

export interface AffinityRow {
  fcId: string
  address: string
}

/**
 * 기존 고객 위치 기준 담당 후보 — 지역별로 "그 지역에 기존 고객이 많은 FC" 순서.
 * 주소는 화면에 노출하지 않고 지역별 인원수만 센다.
 */
export function customerAffinity(rows: AffinityRow[], level: RegionLevel): Record<string, { fcId: string; count: number }[]> {
  const byRegion = new Map<string, Map<string, number>>()
  for (const r of rows) {
    if (!r.fcId) continue
    const region = regionFromText(r.address, level)
    if (!region) continue
    const m = byRegion.get(region) ?? new Map<string, number>()
    m.set(r.fcId, (m.get(r.fcId) ?? 0) + 1)
    byRegion.set(region, m)
  }
  const out: Record<string, { fcId: string; count: number }[]> = {}
  for (const [region, m] of byRegion) {
    out[region] = [...m.entries()]
      .map(([fcId, count]) => ({ fcId, count }))
      .sort((a, b) => b.count - a.count || a.fcId.localeCompare(b.fcId))
  }
  return out
}

/** 지역마다 기존 고객이 많은 FC 상위 n명(허용 FC 안에서만). */
export function affinityTop(
  aff: Record<string, { fcId: string; count: number }[]>,
  regions: string[],
  allowed: string[],
  n: number
): Record<string, string[]> {
  const ok = new Set(allowed)
  const out: Record<string, string[]> = {}
  for (const region of regions) {
    out[region] = (aff[region] ?? []).filter((x) => ok.has(x.fcId)).slice(0, Math.max(1, n)).map((x) => x.fcId)
  }
  return out
}
