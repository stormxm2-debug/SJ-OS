import { existsSync, readFileSync } from 'node:fs'
import { DEFAULT_JWT_PATH, DEFAULT_SPA_DEVICE, DEFAULT_SPA_PATH, DEFAULT_SPA_URL, type WorkerConfig } from './config'

/**
 * 화면 셀렉터·엔드포인트 설정.
 *
 * ★ 로그인 이후 실제 화면(DOM)·API 응답은 계정 없이 검증할 수 없다.
 *   그래서 **추측 셀렉터를 기본값으로 넣지 않는다** — 기본 상태는 로그인 셀렉터 null,
 *   검색 셀렉터 null(수동 로그인 → JWT 감지 → 화면 캡처까지 동작).
 * ★ 세종님 PC에서 `npm run record` 로 1회 기록한 뒤 `bojang-selectors.json`
 *   (bojang-selectors.example.json 구조, .gitignore 대상)에 적으면 자동 로그인·검색이 켜진다.
 * ★ 조사로 확인된 값(JWT 경로 /Common/mmlfcpjwt, SPA 주소)은 기본값으로 두되
 *   `verified: false` 로 표시하고 README·로그에 미검증 항목을 명시한다.
 */

export interface SelectorConfig {
  version: 1
  /** 실제 계정으로 1회 확인된 기록인지 */
  verified: boolean
  login: {
    /** 로그인 화면 경로 — null 이면 포털 주소 그대로 */
    urlPath: string | null
    idInput: string | null
    pwInput: string | null
    submitButton: string | null
  }
  jwt: {
    /** JWT 발급 경로 (조사 기준 POST /Common/mmlfcpjwt) */
    path: string
    method: 'POST'
    contentType: 'application/json' | 'application/x-www-form-urlencoded'
    /** 응답 JSON 에서 토큰을 찾을 점 표기 경로 후보 */
    tokenPaths: string[]
  }
  spa: {
    /** 한장 보험료 비교 SPA 기본 주소 (토큰 쿼리는 붙이기 전) */
    url: string
    /** SPA path 파라미터 기본값 (lifefire = 생명+손해 통합) */
    defaultPath: string
    device: string
  }
  search: {
    keywordInput: string | null
    searchButton: string | null
    resultRow: string | null
    resultCompany: string | null
    resultProduct: string | null
    resultPremium: string | null
  }
}

export const DEFAULT_TOKEN_PATHS = ['token', 'data.token', 'jwt', 'data.jwt', 'accessToken', 'data.accessToken', 'result.token']

export function defaultSelectorConfig(cfg?: Partial<Pick<WorkerConfig, 'jwtPath' | 'spaUrl'>>): SelectorConfig {
  return {
    version: 1,
    verified: false,
    login: { urlPath: null, idInput: null, pwInput: null, submitButton: null },
    jwt: {
      path: cfg?.jwtPath || DEFAULT_JWT_PATH,
      method: 'POST',
      contentType: 'application/json',
      tokenPaths: [...DEFAULT_TOKEN_PATHS]
    },
    spa: {
      url: cfg?.spaUrl || DEFAULT_SPA_URL,
      defaultPath: DEFAULT_SPA_PATH,
      device: DEFAULT_SPA_DEVICE
    },
    search: {
      keywordInput: null,
      searchButton: null,
      resultRow: null,
      resultCompany: null,
      resultProduct: null,
      resultPremium: null
    }
  }
}

function str(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s ? s : null
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 기록 파일(bojang-selectors.json) 내용을 기본 설정 위에 덮어쓴다. 알 수 없는 값은 무시. */
export function mergeSelectorConfig(base: SelectorConfig, raw: unknown): SelectorConfig {
  if (!isObj(raw)) return base
  const out: SelectorConfig = {
    version: 1,
    verified: raw.verified === true,
    login: { ...base.login },
    jwt: { ...base.jwt, tokenPaths: [...base.jwt.tokenPaths] },
    spa: { ...base.spa },
    search: { ...base.search }
  }
  if (isObj(raw.login)) {
    out.login.urlPath = str(raw.login.urlPath) ?? out.login.urlPath
    out.login.idInput = str(raw.login.idInput) ?? out.login.idInput
    out.login.pwInput = str(raw.login.pwInput) ?? out.login.pwInput
    out.login.submitButton = str(raw.login.submitButton) ?? out.login.submitButton
  }
  if (isObj(raw.jwt)) {
    out.jwt.path = str(raw.jwt.path) ?? out.jwt.path
    if (raw.jwt.contentType === 'application/x-www-form-urlencoded' || raw.jwt.contentType === 'application/json') {
      out.jwt.contentType = raw.jwt.contentType
    }
    if (Array.isArray(raw.jwt.tokenPaths)) {
      const list = raw.jwt.tokenPaths.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
      if (list.length > 0) out.jwt.tokenPaths = list.map((p) => p.trim())
    }
  }
  if (isObj(raw.spa)) {
    out.spa.url = str(raw.spa.url) ?? out.spa.url
    out.spa.defaultPath = str(raw.spa.defaultPath) ?? out.spa.defaultPath
    out.spa.device = str(raw.spa.device) ?? out.spa.device
  }
  if (isObj(raw.search)) {
    out.search.keywordInput = str(raw.search.keywordInput) ?? out.search.keywordInput
    out.search.searchButton = str(raw.search.searchButton) ?? out.search.searchButton
    out.search.resultRow = str(raw.search.resultRow) ?? out.search.resultRow
    out.search.resultCompany = str(raw.search.resultCompany) ?? out.search.resultCompany
    out.search.resultProduct = str(raw.search.resultProduct) ?? out.search.resultProduct
    out.search.resultPremium = str(raw.search.resultPremium) ?? out.search.resultPremium
  }
  return out
}

/** 파일이 있으면 읽어 합친다. 파일이 없거나 JSON 이 깨지면 기본값 + 경고 문구를 돌려준다. */
export function loadSelectorConfig(
  cfg: Pick<WorkerConfig, 'selectorsPath' | 'jwtPath' | 'spaUrl'>
): { selectors: SelectorConfig; warning: string | null } {
  const base = defaultSelectorConfig(cfg)
  if (!existsSync(cfg.selectorsPath)) return { selectors: base, warning: null }
  try {
    const raw = JSON.parse(readFileSync(cfg.selectorsPath, 'utf8'))
    return { selectors: mergeSelectorConfig(base, raw), warning: null }
  } catch (e) {
    return {
      selectors: base,
      warning: `셀렉터 파일을 읽지 못했습니다(${cfg.selectorsPath}) — 기본값(수동 로그인)으로 진행: ${e instanceof Error ? e.message : String(e)}`
    }
  }
}

/** 자동 로그인에 필요한 셀렉터 중 빠진 것. */
export function missingLoginSelectors(sel: SelectorConfig): string[] {
  const missing: string[] = []
  if (!sel.login.idInput) missing.push('login.idInput')
  if (!sel.login.pwInput) missing.push('login.pwInput')
  if (!sel.login.submitButton) missing.push('login.submitButton')
  return missing
}

/** 검색(보험료 조회)에 필요한 셀렉터 중 빠진 것. */
export function missingSearchSelectors(sel: SelectorConfig): string[] {
  const missing: string[] = []
  if (!sel.search.keywordInput) missing.push('search.keywordInput')
  if (!sel.search.searchButton) missing.push('search.searchButton')
  if (!sel.search.resultRow) missing.push('search.resultRow')
  return missing
}

export function isSearchReady(sel: SelectorConfig): boolean {
  return missingSearchSelectors(sel).length === 0
}
