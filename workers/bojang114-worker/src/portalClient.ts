import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { WorkerConfig } from './config'
import type { WorkerInput } from './inputSchema'
import type { Logger } from './logger'
import { maskBirthDate, maskId, maskJwtToken, maskSensitive, redactUrl } from './mask'
import type { PlanLookupProfile } from './planMapper'
import type { RateLimiter } from './rateLimit'
import { RateLimitExceededError, createRateLimiter } from './rateLimit'
import {
  isSearchReady,
  missingLoginSelectors,
  missingSearchSelectors,
  type SelectorConfig
} from './selectorConfig'

/**
 * 오마이매니저 / bojang114 포털 클라이언트 (Playwright 드라이버에 의존하지 않는 오케스트레이션).
 *
 * 흐름:
 *   1) BOJANG_PORTAL_URL 열기 (기본 수동 로그인 대기 — 사람이 Chrome 창에서 직접 로그인)
 *   2) POST /Common/mmlfcpjwt (쿠키 세션) 로 JWT 발급 — 응답에서 토큰만 뽑아 메모리에 둔다
 *   3) https://mmlfcp3.ohmymanager.com/index.html?token=<JWT>&path=<lifefire|fire>&device=WEB 진입
 *   4) 화면 캡처(PNG) · PDF · 마스킹된 요약 JSON 을 out/ 에 저장
 *
 * ⚠ 토큰은 어떤 로그·요약 JSON·파일 이름에도 남기지 않는다(logger.secret + redactUrl).
 * ⚠ 로그인 이후 화면 DOM·검색 API 는 아직 미검증 — 검색 셀렉터가 기록돼 있지 않으면
 *    `not_recorded` 로 표시하고 멈춘다(추측 셀렉터로 클릭하지 않음).
 */

export interface JwtIssueResult {
  ok: boolean
  token?: string
  tokenPath?: string
  status?: number
  error?: string
}

export interface SpaOpenResult {
  title: string
  finalUrl: string
}

export interface CaptureResult {
  screenshotPath: string
  pdfPath?: string
}

export interface LookupRow {
  company: string
  product: string
  premium: string
}

/** Playwright 구현(playwrightDriver.ts)과 테스트용 가짜 드라이버가 구현하는 인터페이스. */
export interface PortalDriver {
  hasAutoLogin(): boolean
  openPortal(): Promise<void>
  attemptAutoLogin(userId: string, password: string): Promise<boolean>
  issueJwt(): Promise<JwtIssueResult>
  openSpa(url: string, opts?: { waitMs?: number }): Promise<SpaOpenResult>
  capture(outDir: string, namePrefix: string): Promise<CaptureResult>
  searchOnSpa(keyword: string): Promise<LookupRow[]>
  close(): Promise<void>
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export function timestampForFile(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** 로그인 화면 주소 — login.urlPath 가 있으면 포털 주소 기준으로 합친다. */
export function resolveLoginUrl(cfg: Pick<WorkerConfig, 'portalUrl'>, sel: SelectorConfig): string {
  const p = sel.login.urlPath
  if (!p) return cfg.portalUrl
  try {
    return new URL(p, cfg.portalUrl).toString()
  } catch {
    return cfg.portalUrl
  }
}

/** 한장 비교 SPA 주소 조립 — token 은 쿼리로만 붙이고 로그에는 redactUrl 로 가린다. */
export function buildSpaUrl(baseUrl: string, token: string, spaPath: string, device: string): string {
  const u = new URL(baseUrl)
  u.searchParams.set('token', token)
  u.searchParams.set('path', spaPath)
  u.searchParams.set('device', device)
  return u.toString()
}

/** JWT 처럼 보이는 문자열인지(점 3개 구조, eyJ 시작 또는 30자 이상 토큰). */
export function looksLikeJwt(v: unknown): boolean {
  if (typeof v !== 'string') return false
  const s = v.trim()
  if (s.length < 20 || /\s/.test(s)) return false
  if (/^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s)) return true
  return s.split('.').length === 3 && s.length >= 30
}

function pickPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

/** JWT 응답(객체 또는 JSON 문자열)에서 토큰을 찾는다. 후보 경로 → 최상위 token/jwt/auth 키 순. */
export function extractJwtToken(payload: unknown, tokenPaths: string[]): { token: string; path: string } | null {
  let obj: unknown = payload
  if (typeof payload === 'string') {
    const raw = payload.trim()
    if (!raw) return null
    try {
      obj = JSON.parse(raw)
    } catch {
      return looksLikeJwt(raw) ? { token: raw, path: '(raw)' } : null
    }
  }
  for (const path of tokenPaths) {
    const v = pickPath(obj, path)
    if (typeof v === 'string' && looksLikeJwt(v)) return { token: v.trim(), path }
  }
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof v === 'string' && looksLikeJwt(v) && /token|jwt|auth/i.test(k)) return { token: v.trim(), path: k }
    }
  }
  return null
}

/**
 * 1회 실행용 레이트 리미터 — 조회 요청 상한(maxRequestsPerRun)에
 * 로그인 대기 폴링 횟수(loginWaitMs/loginPollMs)를 더해 만든다.
 * 모든 요청은 최소 간격(requestMinIntervalMs)을 지킨다.
 */
export function createRunRateLimiter(cfg: WorkerConfig, opts?: { now?: () => number; sleep?: (ms: number) => Promise<void> }): RateLimiter {
  const loginPollMax = Math.max(1, Math.ceil(cfg.loginWaitMs / Math.max(1, cfg.loginPollMs)))
  return createRateLimiter({
    minIntervalMs: cfg.requestMinIntervalMs,
    maxRequests: cfg.maxRequestsPerRun + loginPollMax,
    now: opts?.now,
    sleep: opts?.sleep
  })
}

export interface LoginAttemptResult {
  jwt: JwtIssueResult
  attempts: number
  autoLoginAttempted: boolean
}

/** 포털이 이미 열려 있다고 보고, (자동 또는 수동) 로그인 후 JWT 발급을 폴링한다. */
export async function loginAndGetJwt(
  cfg: WorkerConfig,
  logger: Logger,
  driver: PortalDriver,
  sleep: (ms: number) => Promise<void>,
  missingLogin: string[]
): Promise<LoginAttemptResult> {
  let autoLoginAttempted = false
  if (!cfg.manualLogin) {
    logger.secret(cfg.userPassword, '[비밀번호]')
    if (driver.hasAutoLogin() && cfg.userId && cfg.userPassword) {
      logger.info(`자동 로그인 시도 — 아이디=${maskId(cfg.userId)} · 비밀번호=설정됨(마스킹)`)
      autoLoginAttempted = await driver.attemptAutoLogin(cfg.userId, cfg.userPassword)
      if (!autoLoginAttempted) logger.warn('자동 로그인 입력 중 오류 — 열린 창에서 직접 로그인해 주세요.')
    } else {
      logger.warn(
        `자동 로그인 설정이 부족합니다(셀렉터: ${missingLogin.join(', ') || '없음'} · 계정: ${cfg.userId ? '있음' : '없음'} · 비밀번호: ${cfg.userPassword ? '있음' : '없음'}) — 열린 창에서 직접 로그인해 주세요.`
      )
    }
  } else {
    logger.info(
      '열린 Chrome 창에서 직접 로그인하세요 — 로그인을 감지하면 JWT 발급(/Common/mmlfcpjwt)을 자동으로 확인합니다. (Ctrl+C 로 중단)'
    )
  }

  const maxAttempts = Math.max(1, Math.ceil(cfg.loginWaitMs / Math.max(1, cfg.loginPollMs)))
  let jwt: JwtIssueResult = { ok: false, error: '아직 확인하지 않음' }
  let attempts = 0
  for (let i = 0; i < maxAttempts; i += 1) {
    attempts += 1
    try {
      jwt = await driver.issueJwt()
    } catch (e) {
      jwt = { ok: false, error: maskSensitive(e instanceof Error ? e.message : String(e)) }
    }
    if (jwt.ok && jwt.token) break
    logger.debug(
      `JWT 확인 ${attempts}/${maxAttempts}회차 — 아직 토큰 없음 (status=${jwt.status ?? '-'}${jwt.error ? `, ${jwt.error}` : ''})`
    )
    if (jwt.error && jwt.error.includes('최대 요청 수')) break
    if (i < maxAttempts - 1) await sleep(cfg.loginPollMs)
  }
  return { jwt, attempts, autoLoginAttempted }
}

export interface LoginCheckSummary {
  schema: 'sj-os.bojang114-login-check.v1'
  ok: boolean
  checkedAt: string
  portalUrl: string
  spaUrl: string | null
  autoLoginAttempted: boolean
  attempts: number
  jwt: { issued: boolean; length?: number; tokenPath?: string; status?: number }
  page?: { title: string; finalUrl: string }
  captures?: CaptureResult[]
  message?: string
  note: string
}

export interface LoginVerifyResult {
  ok: boolean
  stage: 'portal-open' | 'login' | 'spa' | 'done'
  summary: LoginCheckSummary
  summaryPath: string | null
}

export interface VerifyLoginOptions {
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  /** out 폴더 대신 다른 폴더(테스트) */
  outDir?: string
}

/**
 * `--verify-login` — 로그인 → JWT 확보 → 한장 비교 SPA 진입 → 화면 캡처·PDF·요약 JSON 저장.
 * 고객 정보 입력·보험료 조회는 하지 않는다.
 */
export async function verifyLogin(
  cfg: WorkerConfig,
  sel: SelectorConfig,
  logger: Logger,
  driver: PortalDriver,
  opts: VerifyLoginOptions = {}
): Promise<LoginVerifyResult> {
  const now = opts.now ?? (() => new Date())
  const sleep = opts.sleep ?? defaultSleep
  const outDir = opts.outDir ?? cfg.outDir
  const stamp = timestampForFile(now())
  const missingLogin = missingLoginSelectors(sel)

  function finish(summary: LoginCheckSummary, stage: LoginVerifyResult['stage'], write = true): LoginVerifyResult {
    let summaryPath: string | null = null
    if (write) {
      try {
        mkdirSync(outDir, { recursive: true })
        summaryPath = resolve(outDir, `verify-login-${stamp}.json`)
        writeFileSync(summaryPath, JSON.stringify(summary, null, 2), 'utf8')
      } catch (e) {
        logger.warn(`로그인 확인 요약을 저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return { ok: summary.ok, stage, summary, summaryPath }
  }

  logger.info(`로그인 확인 시작 — 포털: ${redactUrl(cfg.portalUrl)}`)
  try {
    await driver.openPortal()
  } catch (e) {
    const message = maskSensitive(e instanceof Error ? e.message : String(e))
    logger.error(`포털을 열지 못했습니다: ${message}`)
    return finish(
      {
        schema: 'sj-os.bojang114-login-check.v1',
        ok: false,
        checkedAt: now().toISOString(),
        portalUrl: redactUrl(cfg.portalUrl),
        spaUrl: null,
        autoLoginAttempted: false,
        attempts: 0,
        jwt: { issued: false },
        message,
        note: '토큰 값은 저장하지 않았습니다.'
      },
      'portal-open'
    )
  }

  const login = await loginAndGetJwt(cfg, logger, driver, sleep, missingLogin)
  if (!login.jwt.ok || !login.jwt.token) {
    const message = `로그인 또는 JWT 발급(/Common/mmlfcpjwt)에서 토큰을 받지 못했습니다 (${login.attempts}회 확인${login.jwt.status ? `, 마지막 status=${login.jwt.status}` : ''}). .env 계정·로그인 화면 기록을 확인하세요.`
    logger.error(message)
    return finish(
      {
        schema: 'sj-os.bojang114-login-check.v1',
        ok: false,
        checkedAt: now().toISOString(),
        portalUrl: redactUrl(cfg.portalUrl),
        spaUrl: null,
        autoLoginAttempted: login.autoLoginAttempted,
        attempts: login.attempts,
        jwt: { issued: false, status: login.jwt.status },
        message,
        note: '토큰 값은 저장하지 않았습니다.'
      },
      'login'
    )
  }

  const token = login.jwt.token
  logger.secret(token, '[JWT]')
  logger.info(`JWT 확보 — ${maskJwtToken(token)} (응답 경로: ${login.jwt.tokenPath ?? '?'})`)

  const spaUrl = buildSpaUrl(sel.spa.url, token, sel.spa.defaultPath, sel.spa.device)
  logger.info(`한장 비교 화면 진입: ${redactUrl(spaUrl)}`)

  let opened: SpaOpenResult
  try {
    opened = await driver.openSpa(spaUrl)
  } catch (e) {
    const message = maskSensitive(e instanceof Error ? e.message : String(e))
    logger.error(`한장 비교 화면을 열지 못했습니다: ${message}`)
    return finish(
      {
        schema: 'sj-os.bojang114-login-check.v1',
        ok: false,
        checkedAt: now().toISOString(),
        portalUrl: redactUrl(cfg.portalUrl),
        spaUrl: redactUrl(spaUrl),
        autoLoginAttempted: login.autoLoginAttempted,
        attempts: login.attempts,
        jwt: { issued: true, length: token.length, tokenPath: login.jwt.tokenPath, status: login.jwt.status },
        message,
        note: '토큰 값은 저장하지 않았습니다.'
      },
      'spa'
    )
  }

  let captures: CaptureResult[] = []
  try {
    const cap = await driver.capture(outDir, `verify-login-${stamp}`)
    captures = [cap]
  } catch (e) {
    logger.warn(`화면 캡처를 저장하지 못했습니다: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
  }

  const summary: LoginCheckSummary = {
    schema: 'sj-os.bojang114-login-check.v1',
    ok: true,
    checkedAt: now().toISOString(),
    portalUrl: redactUrl(cfg.portalUrl),
    spaUrl: redactUrl(spaUrl),
    autoLoginAttempted: login.autoLoginAttempted,
    attempts: login.attempts,
    jwt: { issued: true, length: token.length, tokenPath: login.jwt.tokenPath, status: login.jwt.status },
    page: { title: opened.title, finalUrl: redactUrl(opened.finalUrl) },
    captures,
    note: '토큰 값은 저장하지 않았습니다. 캡처·요약은 out/ 폴더에만 저장되며 .gitignore 대상입니다.'
  }
  const res = finish(summary, 'done')
  logger.info(`로그인 확인 완료 — 화면 제목="${opened.title}" · 캡처=${captures.map((c) => c.screenshotPath).join(', ') || '없음'}`)
  if (res.summaryPath) logger.info(`요약 JSON: ${res.summaryPath}`)
  if (!sel.verified) {
    logger.info('참고: 로그인 화면·검색 셀렉터는 아직 실측 기록 전입니다(수동 로그인 + JWT 감지로 확인). `npm run record` 로 1회 기록하면 자동 로그인·검색까지 켜집니다.')
  }
  return res
}

export interface LookupProfileResult {
  planCode: string
  planLabel: string
  searchKeyword: string
  status: 'ok' | 'skipped' | 'not_recorded' | 'error'
  rows: LookupRow[]
  note: string
}

export interface LookupSummary {
  schema: 'sj-os.bojang114-lookup-result.v1'
  ok: boolean
  reason: LookupRunResult['reason']
  generatedAt: string
  dryRun: false
  portalUrl: string
  customer: { birthYear: string | null; gender: string | null }
  profiles: Array<{ planCode: string; planLabel: string; mode: string; searchKeyword: string; lookupRecommended: boolean }>
  results: LookupProfileResult[]
  captures: CaptureResult[]
  caution: string
  note: string
}

export interface LookupRunResult {
  ok: boolean
  reason: 'OK' | 'LOGIN_FAILED' | 'ADAPTER_NOT_RECORDED' | 'RATE_LIMITED' | 'ERROR'
  results: LookupProfileResult[]
  summary: LookupSummary | null
  resultPath: string | null
}

export interface LookupOptions {
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  outDir?: string
}

/**
 * 실제 조회(DRY_RUN=false + --input) — 로그인 → JWT → 플랜별 SPA 진입 → (기록된 셀렉터가 있을 때만) 검색.
 * 검색 셀렉터가 없으면 추측으로 누르지 않고 `not_recorded` / ADAPTER_NOT_RECORDED 로 끝낸다.
 */
export async function lookupOnce(
  cfg: WorkerConfig,
  sel: SelectorConfig,
  input: WorkerInput,
  profiles: readonly PlanLookupProfile[],
  logger: Logger,
  driver: PortalDriver,
  opts: LookupOptions = {}
): Promise<LookupRunResult> {
  const now = opts.now ?? (() => new Date())
  const sleep = opts.sleep ?? defaultSleep
  const outDir = opts.outDir ?? cfg.outDir
  const stamp = timestampForFile(now())
  const results: LookupProfileResult[] = []
  const captures: CaptureResult[] = []
  let reason: LookupRunResult['reason'] = 'OK'

  function finish(): LookupRunResult {
    const ok = reason === 'OK'
    const summary: LookupSummary = {
      schema: 'sj-os.bojang114-lookup-result.v1',
      ok,
      reason,
      generatedAt: now().toISOString(),
      dryRun: false,
      portalUrl: redactUrl(cfg.portalUrl),
      customer: {
        birthYear: input.customer.birthDate ? input.customer.birthDate.slice(0, 4) : null,
        gender: input.customer.gender
      },
      profiles: profiles.map((p) => ({
        planCode: p.planCode,
        planLabel: p.planLabel,
        mode: p.mode,
        searchKeyword: p.searchKeyword,
        lookupRecommended: p.lookupRecommended
      })),
      results: results.map((r) => ({
        ...r,
        rows: r.rows.map((row) => ({
          company: maskSensitive(row.company),
          product: maskSensitive(row.product),
          premium: maskSensitive(row.premium)
        })),
        note: maskSensitive(r.note)
      })),
      captures,
      caution: input.uwClass.caution,
      note: '토큰 값은 저장하지 않았습니다. 검색 어댑터는 기록된 셀렉터가 있을 때만 동작합니다(미검증 화면은 추측하지 않음).'
    }
    let resultPath: string | null = null
    try {
      mkdirSync(outDir, { recursive: true })
      resultPath = resolve(outDir, `lookup-${stamp}.json`)
      writeFileSync(resultPath, JSON.stringify(summary, null, 2), 'utf8')
    } catch (e) {
      logger.warn(`조회 결과를 저장하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`)
    }
    return { ok, reason, results: summary.results, summary, resultPath }
  }

  logger.info(`조회 시작 — 포털: ${redactUrl(cfg.portalUrl)} · 플랜 ${profiles.length}개 · 생년월일=${maskBirthDate(input.customer.birthDate)} · 성별=${input.customer.gender ?? '-'}`)
  try {
    await driver.openPortal()
  } catch (e) {
    logger.error(`포털을 열지 못했습니다: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    reason = 'ERROR'
    return finish()
  }

  const login = await loginAndGetJwt(cfg, logger, driver, sleep, missingLoginSelectors(sel))
  if (!login.jwt.ok || !login.jwt.token) {
    logger.error(`로그인/JWT 실패 — ${login.attempts}회 확인 후 토큰 없음 (status=${login.jwt.status ?? '-'})`)
    reason = 'LOGIN_FAILED'
    return finish()
  }
  const token = login.jwt.token
  logger.secret(token, '[JWT]')
  logger.info(`JWT 확보 — ${maskJwtToken(token)} (응답 경로: ${login.jwt.tokenPath ?? '?'})`)

  const searchReady = isSearchReady(sel)
  const missingSearch = missingSearchSelectors(sel)
  if (!searchReady) {
    logger.warn(
      `검색 셀렉터 미기록(${missingSearch.join(', ')}) — 추측으로 입력·클릭하지 않습니다. 각 플랜을 not_recorded 로 표시합니다. \`npm run record\` 후 bojang-selectors.json 에 적으세요.`
    )
  }

  const seenKeywords = new Set<string>()
  let captured = false
  for (const profile of profiles) {
    if (!profile.lookupRecommended) {
      results.push({
        planCode: profile.planCode,
        planLabel: profile.planLabel,
        searchKeyword: profile.searchKeyword,
        status: 'skipped',
        rows: [],
        note: profile.notes.join(' ')
      })
      continue
    }
    if (!searchReady) {
      results.push({
        planCode: profile.planCode,
        planLabel: profile.planLabel,
        searchKeyword: profile.searchKeyword,
        status: 'not_recorded',
        rows: [],
        note: `검색 셀렉터 미기록(${missingSearch.join(', ')}) — npm run record 후 bojang-selectors.json 에 적어 주세요.`
      })
      reason = 'ADAPTER_NOT_RECORDED'
      continue
    }
    if (seenKeywords.has(profile.searchKeyword)) {
      results.push({
        planCode: profile.planCode,
        planLabel: profile.planLabel,
        searchKeyword: profile.searchKeyword,
        status: 'skipped',
        rows: [],
        note: '같은 검색어 중복 — 1회만 조회합니다.'
      })
      continue
    }
    seenKeywords.add(profile.searchKeyword)

    try {
      const spaUrl = buildSpaUrl(sel.spa.url, token, profile.mode, sel.spa.device)
      logger.info(`[${profile.planCode}] ${redactUrl(spaUrl)} → 검색어 "${profile.searchKeyword}"`)
      const opened = await driver.openSpa(spaUrl)
      const rows = await driver.searchOnSpa(profile.searchKeyword)
      results.push({
        planCode: profile.planCode,
        planLabel: profile.planLabel,
        searchKeyword: profile.searchKeyword,
        status: 'ok',
        rows,
        note: `조회 완료 — 화면 제목="${opened.title}" · 결과 ${rows.length}건(최대 20건)`
      })
      logger.info(`[${profile.planCode}] 결과 ${rows.length}건`)
      if (!captured) {
        const cap = await driver.capture(outDir, `lookup-${stamp}-${profile.planCode}`)
        captures.push(cap)
        captured = true
      }
    } catch (e) {
      const message = maskSensitive(e instanceof Error ? e.message : String(e))
      logger.error(`[${profile.planCode}] 조회 오류: ${message}`)
      results.push({
        planCode: profile.planCode,
        planLabel: profile.planLabel,
        searchKeyword: profile.searchKeyword,
        status: 'error',
        rows: [],
        note: message
      })
      if (e instanceof RateLimitExceededError) {
        reason = 'RATE_LIMITED'
        break
      }
      if (reason === 'OK') reason = 'ERROR'
    }
  }

  const res = finish()
  if (res.resultPath) logger.info(`조회 결과 JSON: ${res.resultPath}`)
  return res
}
