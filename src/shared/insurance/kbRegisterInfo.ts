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
  /** 시·도를 부르는 이름들 — 목록에 이 중 하나는 있어야 한다. 비어 있으면 보지 않는다. */
  sido: string[]
  /** 번호 뒤의 동·호수 */
  detail: string
}

/**
 * 시·도 이름은 적는 법이 여러 가지다(서울·서울시·서울특별시, 전남·전라남도·전남광주통합특별시).
 * 목록과 글자가 달라도 같은 곳으로 보도록 부르는 이름을 모아 둔다.
 */
const SIDO: { re: RegExp; short: string; names: string[] }[] = [
  { re: /^전남\s?광주(통합)?(특별)?시?$/, short: '', names: ['전남', '전라남도', '광주'] },
  { re: /^(전남|전라남도)$/, short: '전남', names: ['전남', '전라남도'] },
  { re: /^(전북|전라북도|전북특별자치도)$/, short: '전북', names: ['전북', '전라북도'] },
  { re: /^(경남|경상남도)$/, short: '경남', names: ['경남', '경상남도'] },
  { re: /^(경북|경상북도)$/, short: '경북', names: ['경북', '경상북도'] },
  { re: /^(충남|충청남도)$/, short: '충남', names: ['충남', '충청남도'] },
  { re: /^(충북|충청북도)$/, short: '충북', names: ['충북', '충청북도'] },
  { re: /^경기도?$/, short: '경기', names: ['경기'] },
  { re: /^강원(특별자치)?도?$/, short: '강원', names: ['강원'] },
  { re: /^제주(특별자치)?도?$/, short: '제주', names: ['제주'] },
  ...['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종'].map((n) => ({
    re: new RegExp(`^${n}(특별|광역|특별자치)?시?$`),
    short: n,
    names: [n]
  }))
]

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
  const words = head.split(' ').filter(Boolean)
  const isArea = (w: string): boolean => /^[가-힣]+(시|군|구)$/.test(w)
  // '광주시 경안로 1'(경기 광주시)처럼 뒤에 시·군·구가 없으면 시·도가 아니라 그 시의 이름으로 본다.
  const top = words.length > 0 && (words.slice(1).some(isArea) || !isArea(words[0]) || /(특별|광역|자치)시$/.test(words[0])) ? SIDO.find((s) => s.re.test(words[0])) : undefined
  const rest = top ? words.slice(1) : words
  return {
    query: [top?.short, ...rest, road].filter(Boolean).join(' '),
    road,
    areas: rest.filter(isArea),
    sido: top?.names ?? [],
    detail: m[4].replace(/\([^)]*\)/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').replace(/\s+/g, ' ')
  }
}

const squash = (s: string): string => s.replace(/\s+/g, '')

/** 목록에 적힌 글에 길 이름과 번호가 똑같이 있는지 본다. '12'와 '123'은 다르다. 지역은 보지 않는다. */
export function hasSameRoad(text: string, want: SearchAddress): boolean {
  return isSameSearchAddress(text, { ...want, areas: [], sido: [] })
}

/** 목록에 적힌 글이 이 주소인지 — 번호까지 똑같고('12'와 '123'은 다름) 시·도와 시·군·구도 같아야 한다. */
export function isSameSearchAddress(text: string, want: SearchAddress): boolean {
  const t = squash(text)
  const road = squash(want.road)
  for (let at = t.indexOf(road); at >= 0; at = t.indexOf(road, at + 1)) {
    if (/^(?:\d|-\d)/.test(t.slice(at + road.length))) continue
    const before = t.slice(0, at)
    if (want.areas.every((a) => before.includes(a)) && (want.sido.length === 0 || want.sido.some((n) => before.includes(n)))) return true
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
  return list.length ? `${CANDIDATES} [${list.slice(0, 12).join(' | ')}]` : ''
}
export function parseKbJobCandidates(note: string | null | undefined): string[] {
  const m = /KB 직업 후보: \[([^\]]+)\]/.exec(String(note ?? ''))
  return m ? m[1].split('|').map((s) => s.trim()).filter(Boolean) : []
}

/** KB 등록 요청 전에 채워야 하는 정보. 없으면 빈 배열. */
export function missingKbRegisterInfo(c: { address?: string | null; job?: string | null }): ('주소' | '직업')[] {
  return [...(String(c.address ?? '').trim() ? [] : (['주소'] as const)), ...(normalizeJob(c.job) ? [] : (['직업'] as const))]
}
