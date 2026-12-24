import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { InsurerCategory } from '../../../src/shared/insurance/insurerCategory'
import {
  registrationInsurerDef,
  REGISTRATION_CONSENT_TARGET_SUFFIX,
  type RegistrationInsurerDef
} from '../../../src/shared/insurance/registrationInsurerRegistry'
import { registrationConsentSlotsFor } from '../../../src/renderer/src/services/insurance-claim/registrationConsentDefaults'
import type { ClaimFormTemplateSlot } from '../../../src/renderer/src/services/insurance-claim/claimFormFill'

/**
 * 멀티 보험사 워커 설정 — `insurers.config.json` 로드 + KB 하위 호환 자동 합성.
 *
 * - `insurers.config.json`(gitignored, 예시 `insurers.config.example.json`)이 있으면 그 안의
 *   `insurers[]` 중 `enabled: true` 인 보험사만 워커가 순회한다.
 * - 파일이 없으면 **기존 `.env` 의 `KB_*` + `kb-flow.json` 으로 KB손해보험 1항목을 자동 합성**한다
 *   → 세종님 PC의 기존 KB 셋업이 그대로 동작한다.
 * - 자격증명은 파일에 적지 않는다. env 이름만 적고 값은 `.env` 에서 읽는다.
 *   (KB 기본: `KB_LOGIN_ID`·`KB_LOGIN_PASSWORD`·`KB_LOGIN_BIRTH`,
 *    그 외 기본: `REG_<SLUG>_LOGIN_ID`·`REG_<SLUG>_LOGIN_PASSWORD`·`REG_<SLUG>_LOGIN_BIRTH`)
 * - `autoFax` 기본값은 **false** — 이번 PR은 동의서 PDF 파일 저장까지. 솔라피 자동 발송은 나중에.
 */

export interface InsurerCredentialsEnv {
  idEnv?: string
  passwordEnv?: string
  birthEnv?: string
}

/** `insurers.config.json` 의 insurers[] 한 항목 (원문 JSON). */
export interface InsurerConfigEntry {
  key: string
  enabled?: boolean
  flowPath?: string
  autoFax?: boolean
  loginIdEnv?: string
  loginPasswordEnv?: string
  loginBirthEnv?: string
  /** 예시 파일 호환 — `{ idEnv, passwordEnv, birthEnv }` 형태도 받는다. */
  credentials?: InsurerCredentialsEnv
  signatureFile?: string
  portalUrl?: string
  /** 양식 슬롯(ClaimFormTemplateSlot[]) 인라인 지정 */
  slots?: unknown
  /** 또는 슬롯 JSON 파일 경로 (`[{...}]` 또는 `{ "slots": [...] }`) */
  slotsPath?: string
}

export interface InsurerRuntimeConfig {
  key: string
  slug: string
  name: string
  category: InsurerCategory
  target: string
  enabled: boolean
  flowPath: string
  autoFax: boolean
  loginId: string
  loginPassword: string
  loginBirth: string
  /** 로그·오류 안내에만 쓰는 env 이름 (값 아님) */
  loginIdEnv: string
  loginPasswordEnv: string
  loginBirthEnv: string
  /** 고객 서명이 없을 때만 쓰는 로컬 서명 PNG 경로 (선택, 없으면 '') */
  signatureFile: string
  /** flow JSON 에 portalUrl 이 없을 때 쓰는 포털 주소 (선택, 없으면 '') */
  portalUrl: string
  /** 이 보험사 양식 슬롯. KB는 기존 13슬롯 기본, 나머지는 설정에서 지정해야 한다. */
  slots: ClaimFormTemplateSlot[] | null
}

export class InsurersConfigInvalidError extends Error {
  constructor(
    public readonly configPath: string,
    message: string
  ) {
    super(`insurers.config.json 설정이 올바르지 않습니다: ${message} (경로: ${configPath})`)
    this.name = 'InsurersConfigInvalidError'
  }
}

function parseBool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw
  const v = String(raw ?? '').trim().toLowerCase()
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false
  return fallback
}

function resolvePath(baseDir: string, p: string): string {
  const raw = String(p ?? '').trim()
  if (!raw) return ''
  return isAbsolute(raw) ? raw : resolve(baseDir, raw)
}

function envNameDefaults(def: RegistrationInsurerDef): { id: string; password: string; birth: string } {
  if (def.key === 'kb손해') {
    return { id: 'KB_LOGIN_ID', password: 'KB_LOGIN_PASSWORD', birth: 'KB_LOGIN_BIRTH' }
  }
  const prefix = `REG_${def.slug.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`
  return { id: `${prefix}_LOGIN_ID`, password: `${prefix}_LOGIN_PASSWORD`, birth: `${prefix}_LOGIN_BIRTH` }
}

function readEnv(env: Record<string, string | undefined>, name: string, trim: boolean): string {
  const raw = env[name]
  if (raw == null) return ''
  return trim ? String(raw).trim() : String(raw)
}

/** 슬롯 JSON 검증 — 최소 필드(fieldKey·page·xf·yf)와 좌표 범위를 확인한다. */
export function parseConsentSlots(raw: unknown, label = 'slots'): ClaimFormTemplateSlot[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).slots)
      ? ((raw as Record<string, unknown>).slots as unknown[])
      : null
  if (!arr) throw new Error(`${label}: 슬롯 목록(JSON 배열)이 아닙니다.`)
  const out: ClaimFormTemplateSlot[] = []
  arr.forEach((item, idx) => {
    if (!item || typeof item !== 'object') throw new Error(`${label}[${idx}]: 슬롯 객체가 아닙니다.`)
    const s = item as Record<string, unknown>
    const fieldKey = String(s.fieldKey ?? '').trim()
    if (!fieldKey) throw new Error(`${label}[${idx}]: fieldKey 가 비어 있습니다.`)
    const page = Number(s.page)
    const xf = Number(s.xf)
    const yf = Number(s.yf)
    if (!Number.isInteger(page) || page < 0) throw new Error(`${label}[${idx}]: page 는 0 이상의 정수여야 합니다.`)
    if (!Number.isFinite(xf) || xf < 0 || xf > 1) throw new Error(`${label}[${idx}]: xf 는 0~1 비율이어야 합니다.`)
    if (!Number.isFinite(yf) || yf < 0 || yf > 1) throw new Error(`${label}[${idx}]: yf 는 0~1 비율이어야 합니다.`)
    const kindRaw = s.kind === undefined ? 'text' : String(s.kind)
    if (kindRaw !== 'text' && kindRaw !== 'check' && kindRaw !== 'signature') {
      throw new Error(`${label}[${idx}]: kind 는 text·check·signature 중 하나여야 합니다.`)
    }
    const slot: ClaimFormTemplateSlot = { fieldKey, page, xf, yf, kind: kindRaw }
    if (s.format !== undefined) {
      const format = String(s.format).trim()
      if (!format) throw new Error(`${label}[${idx}]: format 이 비어 있습니다.`)
      if (!/^[A-Z가-힣/\-. ]+$/.test(format)) throw new Error(`${label}[${idx}]: format 형식이 올바르지 않습니다.`)
      slot.format = format
    }
    for (const numKey of ['sizePt', 'maxWidthF', 'widthF', 'heightF'] as const) {
      if (s[numKey] !== undefined) {
        const n = Number(s[numKey])
        if (!Number.isFinite(n) || n < 0) throw new Error(`${label}[${idx}]: ${numKey} 는 0 이상의 숫자여야 합니다.`)
        slot[numKey] = n
      }
    }
    out.push(slot)
  })
  if (out.length === 0) throw new Error(`${label}: 슬롯이 비어 있습니다.`)
  return out
}

function resolveInsurerSlots(
  def: RegistrationInsurerDef,
  entry: Pick<InsurerConfigEntry, 'slots' | 'slotsPath'>,
  baseDir: string
): ClaimFormTemplateSlot[] | null {
  if (entry.slots !== undefined) return parseConsentSlots(entry.slots, `${def.name} slots`)
  if (entry.slotsPath && String(entry.slotsPath).trim()) {
    const p = resolvePath(baseDir, String(entry.slotsPath))
    if (!existsSync(p)) throw new Error(`${def.name} slotsPath 파일이 없습니다: ${p}`)
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(p, 'utf8'))
    } catch {
      throw new Error(`${def.name} slotsPath JSON 파싱 실패: ${p}`)
    }
    return parseConsentSlots(raw, `${def.name} slotsPath`)
  }
  // 슬롯 테이블이 등록된 손해보험 11곳은 slotsPath 없이도 내장 슬롯을 쓴다(KB 포함).
  const builtin = registrationConsentSlotsFor(def.name)
  if (builtin) return builtin.map((s) => ({ ...s }))
  return null
}

function buildRuntime(
  def: RegistrationInsurerDef,
  entry: InsurerConfigEntry,
  baseDir: string,
  env: Record<string, string | undefined>,
  opts: { legacyKb?: boolean } = {}
): InsurerRuntimeConfig {
  const defaults = envNameDefaults(def)
  const creds = entry.credentials ?? {}
  const idEnv = String(entry.loginIdEnv ?? creds.idEnv ?? '').trim() || defaults.id
  const passwordEnv = String(entry.loginPasswordEnv ?? creds.passwordEnv ?? '').trim() || defaults.password
  const birthEnv = String(entry.loginBirthEnv ?? creds.birthEnv ?? '').trim() || defaults.birth
  const flowDefault = def.key === 'kb손해' ? './kb-flow.json' : `./flows/${def.slug}.flow.json`
  const flowPath = resolvePath(baseDir, String(entry.flowPath ?? '').trim() || flowDefault)
  const enabled = entry.enabled !== false
  // 쓰지 않는(disabled) 보험사의 슬롯 파일이 아직 없어도 워커 시작을 막지 않는다.
  const slots = enabled ? resolveInsurerSlots(def, entry, baseDir) : null
  return {
    key: def.key,
    slug: def.slug,
    name: def.name,
    category: def.category,
    target: def.target,
    enabled,
    flowPath,
    // 신규 보험사·KB 모두 기본 OFF. 켜려면 insurers.config.json 에 "autoFax": true.
    autoFax: parseBool(entry.autoFax, false),
    loginId: readEnv(env, idEnv, true),
    loginPassword: readEnv(env, passwordEnv, false),
    loginBirth: readEnv(env, birthEnv, true),
    loginIdEnv: idEnv,
    loginPasswordEnv: passwordEnv,
    loginBirthEnv: birthEnv,
    signatureFile: resolvePath(baseDir, String(entry.signatureFile ?? '')),
    portalUrl: String(entry.portalUrl ?? '').trim(),
    slots
  }
}

/** `insurers.config.json` 문자열 → 검증된 런타임 목록. */
export function parseInsurersConfig(
  raw: unknown,
  opts: { baseDir: string; env?: Record<string, string | undefined>; configPath?: string }
): InsurerRuntimeConfig[] {
  const label = opts.configPath ?? 'insurers.config.json'
  const env = opts.env ?? process.env
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InsurersConfigInvalidError(label, '최상위가 JSON 객체가 아닙니다.')
  }
  const root = raw as Record<string, unknown>
  if (root.version !== undefined && root.version !== 1) {
    throw new InsurersConfigInvalidError(label, 'version 은 1 이어야 합니다.')
  }
  if (!Array.isArray(root.insurers)) {
    throw new InsurersConfigInvalidError(label, 'insurers 배열이 필요합니다.')
  }
  const out: InsurerRuntimeConfig[] = []
  const seenKeys = new Set<string>()
  root.insurers.forEach((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new InsurersConfigInvalidError(label, `insurers[${idx}] 가 객체가 아닙니다.`)
    }
    const entry = item as InsurerConfigEntry
    const rawKey = String(entry.key ?? '').trim()
    if (!rawKey) throw new InsurersConfigInvalidError(label, `insurers[${idx}].key 가 비어 있습니다.`)
    const def = registrationInsurerDef(rawKey)
    if (!def) {
      throw new InsurersConfigInvalidError(
        label,
        `insurers[${idx}].key '${rawKey}' 를 보험사 카탈로그에서 찾지 못했습니다. 예: kb손해 · 삼성손해 · 현대손해`
      )
    }
    if (seenKeys.has(def.key)) {
      throw new InsurersConfigInvalidError(label, `보험사 키 '${def.key}' 가 중복되었습니다.`)
    }
    seenKeys.add(def.key)
    try {
      out.push(buildRuntime(def, { ...entry, key: def.key }, opts.baseDir, env))
    } catch (e) {
      throw new InsurersConfigInvalidError(label, `insurers[${idx}](${def.name}): ${e instanceof Error ? e.message : String(e)}`)
    }
  })
  return out
}

/** 파일이 없을 때: 기존 `.env` 의 KB_* + kb-flow.json 으로 KB손해보험 1항목을 합성한다. */
export function legacyKbInsurerConfig(
  baseDir: string,
  env: Record<string, string | undefined>
): InsurerRuntimeConfig {
  const def = registrationInsurerDef('KB손해보험')
  if (!def) throw new Error('KB손해보험 레지스트리 항목을 찾지 못했습니다.')
  const entry: InsurerConfigEntry = {
    key: def.key,
    enabled: true,
    flowPath: String(env.KB_FLOW_PATH ?? '').trim() || './kb-flow.json',
    autoFax: parseBool(env.KB_AUTO_FAX, false),
    loginIdEnv: 'KB_LOGIN_ID',
    loginPasswordEnv: 'KB_LOGIN_PASSWORD',
    loginBirthEnv: 'KB_LOGIN_BIRTH'
  }
  return buildRuntime(def, entry, baseDir, env, { legacyKb: true })
}

/**
 * `insurers.config.json` 로드. 파일이 없으면 KB 하위 호환 1항목을 합성한다.
 * `INSURERS_CONFIG_PATH` 로 다른 파일을 지정할 수 있다.
 */
export function loadInsurerConfigs(
  baseDir: string,
  env: Record<string, string | undefined> = process.env
): InsurerRuntimeConfig[] {
  const configPath = resolvePath(baseDir, String(env.INSURERS_CONFIG_PATH ?? '').trim() || './insurers.config.json')
  if (!existsSync(configPath)) return [legacyKbInsurerConfig(baseDir, env)]
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch {
    throw new InsurersConfigInvalidError(configPath, 'JSON 파싱 실패 — 파일이 깨졌습니다.')
  }
  return parseInsurersConfig(raw, { baseDir, env, configPath })
}

/** `enabled: true` 인 보험사만. */
export function enabledInsurers(insurers: readonly InsurerRuntimeConfig[] | null | undefined): InsurerRuntimeConfig[] {
  return (insurers ?? []).filter((i) => i && i.enabled === true)
}

/** 로그용 안전 요약 (비밀값 없음). */
export function describeInsurer(i: InsurerRuntimeConfig): string {
  return (
    `${i.name}(${i.key}/${i.slug}) ${i.enabled ? 'ON' : 'OFF'} · autoFax=${i.autoFax ? 'ON' : 'OFF'} · ` +
    `flow=${i.flowPath} · 슬롯 ${i.slots?.length ?? 0}개 · ` +
    `계정ID=${i.loginId ? '설정됨' : '미설정'} · 인증정보=${i.loginPassword ? '설정됨' : '미설정'} · ` +
    `생년월일=${i.loginBirth ? '설정됨' : '미설정'}`
  )
}

/** 고객등록 동의서 고정 대상명인지 (엣지 함수·워커 공통 판별용). */
export function isRegistrationConsentTarget(target: string | null | undefined): boolean {
  return String(target ?? '').trim().endsWith(REGISTRATION_CONSENT_TARGET_SUFFIX)
}
