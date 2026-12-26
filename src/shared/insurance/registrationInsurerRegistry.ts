import { INSURER_CATALOG, type InsurerCategory } from './insurerCategory.ts'
import { normalizeInsurerName } from './insurerName.ts'

/**
 * 고객등록(가입설계) 동의서 자동화 — 보험사 구조 레지스트리.
 *
 * - `INSURER_CATALOG`(손해 16 · 생명 21 · 유사 5)를 그대로 키로 재사용해
 *   보험사 키(`normalizeInsurerName` 결과) · ASCII slug · 표시명 · 분류 · 고정 대상명을 만든다.
 * - ⚠ 이 파일에는 **팩스번호·슬롯 좌표·기본값 같은 운영 데이터를 넣지 않는다.**
 *   팩스번호는 앱/서버의 공식 자료에서 확인해 1회 등록한다. (KB손해보험 공식 번호는
 *   `registrationConsentFax.ts` 의 공개 동의서 하단 인쇄값만 둔다.)
 * - `target` 은 `claim_fax_targets.insurer` 에 기록하는 고정 대상 이름
 *   `<보험사명> 고객등록동의서` 형식이다. 엣지 함수는 이 형식으로 고객등록 동의서인지 판별한다.
 */

export const REGISTRATION_CONSENT_TARGET_SUFFIX = ' 고객등록동의서'

export interface RegistrationInsurerDef {
  /** normalizeInsurerName 결과 키 — 예: 'kb손해', '삼성손해', '삼성생명' */
  key: string
  /** env 이름·파일명·로그용 ASCII 슬러그 — 예: 'kb', 'samsung' */
  slug: string
  /** INSURER_CATALOG 표시명 — 예: 'KB손해보험', '삼성화재' */
  name: string
  category: InsurerCategory
  /** claim_fax_targets.insurer 고정 대상명 — 예: 'KB손해보험 고객등록동의서' */
  target: string
}

/**
 * 정규화 키 → ASCII 슬러그.
 * 손해/생명이 같은 브랜드인 경우(삼성·한화·흥국·하나·라이나·NH·KB·DB)는 서로 다른 슬러그를 쓴다.
 */
const INSURER_SLUGS: Record<string, string> = {
  // 손해보험
  삼성손해: 'samsung',
  현대손해: 'hyundai',
  db손해: 'db',
  kb손해: 'kb',
  메리츠손해: 'meritz',
  한화손해: 'hanwha',
  흥국손해: 'heungkuk',
  롯데손해: 'lotte',
  하나손해: 'hana',
  농협손해: 'nh',
  axa손해: 'axa',
  캐롯손해: 'carrot',
  라이나손해: 'lina',
  aig손해: 'aig',
  카카오페이손해: 'kakaopay',
  mg손해: 'mg',
  // 생명보험
  삼성생명: 'samsunglife',
  한화생명: 'hanwhalife',
  교보생명: 'kyobo',
  신한라이프: 'shinhanlife',
  농협생명: 'nhlife',
  미래에셋생명: 'miraeasset',
  동양생명: 'dongyang',
  흥국생명: 'heungkuklife',
  kb라이프: 'kblife',
  라이나생명: 'linalife',
  메트라이프생명: 'metlife',
  aia생명: 'aia',
  kdb생명: 'kdb',
  db생명: 'dblife',
  im라이프: 'imlife',
  abl생명: 'abl',
  하나생명: 'hanalife',
  ibk연금: 'ibk',
  처브라이프: 'chubb',
  카디프생명: 'cardif',
  교보라이프플래닛: 'kyobopl',
  // 유사보험(공제·우체국)
  우체국: 'epost',
  신협공제: 'shinhyup',
  새마을금고공제: 'kfcc',
  수협공제: 'suhyup',
  더케이교직원공제: 'ktcu'
}

/** 슬러그 표에 없는 키의 결정적 대체 슬러그 (FNV-1a 32bit → base36). */
function fallbackSlug(key: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `ins${hash.toString(36)}`
}

function buildRegistrationInsurerDefs(): RegistrationInsurerDef[] {
  const out: RegistrationInsurerDef[] = []
  const seen = new Set<string>()
  for (const entry of INSURER_CATALOG) {
    const key = normalizeInsurerName(entry.name)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      key,
      slug: INSURER_SLUGS[key] ?? fallbackSlug(key),
      name: entry.name,
      category: entry.category,
      target: `${entry.name}${REGISTRATION_CONSENT_TARGET_SUFFIX}`
    })
  }
  return out
}

/** 카탈로그 순서 그대로의 구조 목록 (42곳). */
export const REGISTRATION_INSURER_DEFS: readonly RegistrationInsurerDef[] = buildRegistrationInsurerDefs()

const BY_KEY = new Map<string, RegistrationInsurerDef>()
const BY_SLUG = new Map<string, RegistrationInsurerDef>()
for (const def of REGISTRATION_INSURER_DEFS) {
  BY_KEY.set(def.key, def)
  BY_SLUG.set(def.slug, def)
}

/**
 * 보험사 이름·정규화 키·대상명 중 어느 것이든 받아 구조 정의를 찾는다.
 * 예: '삼성화재해상보험(주)' · '삼성손해' · '삼성화재 고객등록동의서' → 삼성화재 정의
 */
export function registrationInsurerDef(input: string | null | undefined): RegistrationInsurerDef | undefined {
  const raw = String(input ?? '').trim()
  if (!raw) return undefined
  if (raw.endsWith(REGISTRATION_CONSENT_TARGET_SUFFIX)) {
    return registrationInsurerFromTarget(raw)
  }
  const key = normalizeInsurerName(raw)
  return key ? BY_KEY.get(key) : undefined
}

/** 슬러그('samsung')·키로도 찾는다 — `npm run record -- --insurer` 등. */
export function registrationInsurerBySlug(slug: string | null | undefined): RegistrationInsurerDef | undefined {
  const s = String(slug ?? '').trim()
  if (!s) return undefined
  return BY_SLUG.get(s) ?? BY_SLUG.get(s.toLowerCase())
}

/**
 * 보험사 → 고객등록 동의서 고정 대상명.
 * 카탈로그에 없는 임의 문자열이면 '' — 화이트리스트에 없는 대상을 만들어 내지 않는다.
 */
export function registrationTargetForInsurer(input: string | null | undefined): string {
  return registrationInsurerDef(input)?.target ?? ''
}

/**
 * 고정 대상명 → 보험사 정의.
 * `<표시명> 고객등록동의서` 형식이 정확히 일치할 때만 돌려준다(별칭·임의 변형 거부).
 */
export function registrationInsurerFromTarget(target: string | null | undefined): RegistrationInsurerDef | undefined {
  const t = String(target ?? '').trim()
  if (!t.endsWith(REGISTRATION_CONSENT_TARGET_SUFFIX)) return undefined
  const base = t.slice(0, -REGISTRATION_CONSENT_TARGET_SUFFIX.length).trim()
  if (!base) return undefined
  const def = BY_KEY.get(normalizeInsurerName(base))
  return def && def.target === t ? def : undefined
}

/** 로그·메모용 짧은 이름 — KB손해보험만 기존 'KB' 표기를 유지한다. */
export function registrationInsurerTag(input: string | null | undefined): string {
  const def = registrationInsurerDef(input)
  if (!def) return String(input ?? '').trim()
  return def.key === 'kb손해' ? 'KB' : def.name
}
