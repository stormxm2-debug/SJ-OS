/**
 * KB손해보험 고객등록에 꼭 필요한 주소·직업 규칙 — SJ 웹과 PC 워커가 함께 쓴다.
 *
 *  · 주소: KB 는 '도로명(동·리) + 번호'로 검색해 목록에서 고른다. 동·호수는 따로 넣는다.
 *  · 직업: KB 직업 이름은 SJ 에 적은 직업과 다를 수 있다. 관리자가 한 번 골라 두면 app_settings 에 남아 다음부터 그대로 쓴다.
 * ⚠ 이 파일과 설정에는 고객 정보를 넣지 않는다 — 직업 이름만 다룬다.
 */
export interface SearchAddress {
  /** 검색어 — 시·군·구부터 번호까지 */
  query: string
  /** '테헤란로 152' 처럼 목록에서 똑같아야 하는 부분 */
  road: string
  /** 시·군·구 이름(목록에서 같은 이름의 다른 지역을 고르지 않게) */
  areas: string[]
  /** 번호 뒤의 동·호수 */
  detail: string
}

/** 주소를 검색용으로 나눈다. 번호가 없어 검색할 수 없으면 null. */
export function splitSearchAddress(address: string | null | undefined): SearchAddress | null {
  const raw = String(address ?? '')
    .replace(/^\s*[([]?\d{5}[)\]]?\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
  // '중앙로 12번길 3' 처럼 길 이름에 번호가 들어간 주소까지 한 덩어리로 본다.
  const m =
    /^(.*?)([가-힣A-Za-z0-9·]*(?:로|길)(?:\s?\d+(?:번)?[가-힣]?길)?)\s*((?:지하\s*)?\d+(?:-\d+)?)(?![\d번가-힣])(.*)$/.exec(raw) ??
    /^(.*?)([가-힣0-9]*[가-힣](?:동|리|가))\s*((?:산\s*)?\d+(?:-\d+)?)(?:번지)?(?![\d가-힣])(.*)$/.exec(raw)
  if (!m) return null
  const head = m[1].trim()
  const road = `${m[2].trim()} ${m[3].trim()}`.replace(/\s+/g, ' ')
  return {
    query: `${head} ${road}`.trim(),
    road,
    areas: head.split(' ').filter((w) => /^[가-힣]+(시|군|구)$/.test(w)),
    detail: m[4].replace(/\([^)]*\)/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').replace(/\s+/g, ' ')
  }
}

const squash = (s: string): string => s.replace(/\s+/g, '')

/** 목록에 적힌 글이 이 주소인지 — 번호까지 똑같고('12'와 '123'은 다름) 시·군·구도 같아야 한다. */
export function isSameSearchAddress(text: string, want: SearchAddress): boolean {
  const t = squash(text)
  const road = squash(want.road)
  for (let at = t.indexOf(road); at >= 0; at = t.indexOf(road, at + 1)) {
    if (/^(?:\d|-\d)/.test(t.slice(at + road.length))) continue
    const before = t.slice(0, at)
    if (want.areas.every((a) => before.includes(a))) return true
  }
  return false
}

export const normalizeJob = (job: string | null | undefined): string => String(job ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
export const sameJobName = (a: string, b: string): boolean => squash(a) === squash(b)

const KB_JOB_KEY = 'kb_job_name:'
/** SJ 직업 → KB 직업 이름을 두는 app_settings 키 */
export const kbJobSettingKey = (job: string): string => KB_JOB_KEY + squash(normalizeJob(job))

const CANDIDATES = 'KB 직업 후보:'
/** 워커가 메모에 남기는 후보 목록 — SJ 웹이 단추로 보여 준다. */
export function kbJobCandidatesText(names: readonly string[]): string {
  const list = [...new Set(names.map((n) => n.replace(/[|[\]]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean))]
  return list.length ? `${CANDIDATES} [${list.slice(0, 8).join(' | ')}]` : ''
}
export function parseKbJobCandidates(note: string | null | undefined): string[] {
  const m = /KB 직업 후보: \[([^\]]+)\]/.exec(String(note ?? ''))
  return m ? m[1].split('|').map((s) => s.trim()).filter(Boolean) : []
}

/** KB 등록 요청 전에 채워야 하는 정보. 없으면 빈 배열. */
export function missingKbRegisterInfo(c: { address?: string | null; job?: string | null }): ('주소' | '직업')[] {
  return [...(String(c.address ?? '').trim() ? [] : (['주소'] as const)), ...(normalizeJob(c.job) ? [] : (['직업'] as const))]
}
