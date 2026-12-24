import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright'
import type { WorkerConfig } from './config'
import type { Logger } from './logger'
import { maskId, maskSensitive } from './mask'
import {
  extractJwtToken,
  resolveLoginUrl,
  type CaptureResult,
  type JwtIssueResult,
  type LookupRow,
  type PortalDriver,
  type SpaOpenResult
} from './portalClient'
import type { RateLimiter } from './rateLimit'
import { missingSearchSelectors, type SelectorConfig } from './selectorConfig'

/**
 * Playwright 구현 — Chrome 프로필(로그인 세션 유지)로 포털을 연다.
 *
 * ⚠ 모든 요청(JWT 발급·재시도·검색)은 limiter.schedule() 을 거친다(최소 간격·상한).
 * ⚠ JWT 응답 본문은 로그에 그대로 남기지 않는다 — 상태 코드와, 실패 시 마스킹된 짧은 조각만 debug 로.
 * ⚠ 검색 셀렉터가 기록돼 있지 않으면 UnverifiedLookupError 로 멈춘다(추측 클릭 금지).
 */

export class UnverifiedLookupError extends Error {
  constructor(missing: string[]) {
    super(
      `검색 셀렉터가 아직 기록되지 않았습니다(${missing.join(', ')}) — 추측으로 입력·클릭하지 않습니다. 세종님 PC에서 \`npm run record\` 로 1회 기록한 뒤 bojang-selectors.json 으로 변환해 주세요.`
    )
    this.name = 'UnverifiedLookupError'
  }
}

interface JwtFetchResult {
  status: number
  text: string
  error?: string
}

export function createPlaywrightDriver(
  cfg: WorkerConfig,
  sel: SelectorConfig,
  logger: Logger,
  limiter: RateLimiter,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): PortalDriver {
  let context: BrowserContext | null = null
  let page: Page | null = null

  function ensurePage(): Page {
    if (!page) throw new Error('브라우저가 열려 있지 않습니다 — 먼저 openPortal() 을 호출하세요.')
    return page
  }

  async function fetchJwtOnce(): Promise<JwtIssueResult> {
    const p = ensurePage()
    let res: JwtFetchResult
    try {
      res = await p.evaluate(
        async ({ path, contentType, timeoutMs }) => {
          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), timeoutMs)
          try {
            const r = await fetch(path, {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': contentType, Accept: 'application/json, text/plain, */*' },
              body: contentType.includes('json') ? '{}' : '',
              signal: ctrl.signal
            })
            const text = await r.text()
            return { status: r.status, text }
          } catch (e) {
            return { status: 0, text: '', error: String((e as Error)?.message ?? e) }
          } finally {
            clearTimeout(timer)
          }
        },
        { path: sel.jwt.path, contentType: sel.jwt.contentType, timeoutMs: cfg.requestTimeoutMs }
      )
    } catch (e) {
      return { ok: false, error: maskSensitive(e instanceof Error ? e.message : String(e)) }
    }

    if (res.error) return { ok: false, status: res.status, error: maskSensitive(res.error) }
    if (res.status < 200 || res.status >= 300) {
      logger.debug(`JWT 발급 응답 status=${res.status} 본문(마스킹)=${maskSensitive(res.text.slice(0, 120))}`)
      return { ok: false, status: res.status, error: `HTTP ${res.status}` }
    }
    let payload: unknown = res.text
    try {
      payload = JSON.parse(res.text)
    } catch {
      // JSON 이 아니면 원문 문자열에서 JWT 모양만 찾는다.
    }
    const found = extractJwtToken(payload, sel.jwt.tokenPaths)
    if (!found) {
      logger.debug(`JWT 응답에서 토큰을 찾지 못함 — status=${res.status} 본문(마스킹)=${maskSensitive(res.text.slice(0, 120))}`)
      return { ok: false, status: res.status, error: '응답에서 토큰을 찾지 못했습니다' }
    }
    return { ok: true, token: found.token, tokenPath: found.path, status: res.status }
  }

  return {
    hasAutoLogin(): boolean {
      return !!(sel.login.idInput && sel.login.pwInput && sel.login.submitButton)
    },

    async openPortal(): Promise<void> {
      const loginUrl = resolveLoginUrl(cfg, sel)
      context = await chromium.launchPersistentContext(cfg.profileDir, {
        channel: cfg.browserChannel || undefined,
        headless: cfg.headless,
        viewport: { width: 1440, height: 900 },
        locale: 'ko-KR',
        acceptDownloads: false
      })
      page = context.pages()[0] ?? (await context.newPage())
      page.setDefaultTimeout(cfg.requestTimeoutMs)
      await page.goto(loginUrl, { waitUntil: 'domcontentloaded' })
      logger.debug(`포털 열기 완료 (${cfg.headless ? 'headless' : 'headed'})`)
    },

    async attemptAutoLogin(userId: string, password: string): Promise<boolean> {
      const p = ensurePage()
      try {
        if (!sel.login.idInput || !sel.login.pwInput || !sel.login.submitButton) return false
        await limiter.schedule()
        await p.fill(sel.login.idInput, userId)
        await p.fill(sel.login.pwInput, password)
        logger.debug(`로그인 입력 완료 — 아이디=${maskId(userId)} · 비밀번호=마스킹`)
        await limiter.schedule()
        await p.click(sel.login.submitButton)
        await p.waitForTimeout(1500)
        return true
      } catch (e) {
        logger.debug(`자동 로그인 시도 오류: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
        return false
      }
    },

    async issueJwt(): Promise<JwtIssueResult> {
      const maxRetries = cfg.maxRetries
      let last: JwtIssueResult = { ok: false, error: '시도하지 않음' }
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        await limiter.schedule()
        last = await fetchJwtOnce()
        if (last.ok && last.token) return last
        // 401/403 은 아직 로그인 전이라는 뜻 — 재시도하지 않고 다음 폴링에 맡긴다.
        if (last.status === 401 || last.status === 403) return last
        if (attempt < maxRetries) await sleep(cfg.retryDelayMs)
      }
      return last
    },

    async openSpa(url: string): Promise<SpaOpenResult> {
      const p = ensurePage()
      await limiter.schedule()
      try {
        await p.goto(url, { waitUntil: 'networkidle', timeout: cfg.requestTimeoutMs })
      } catch {
        await p.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.requestTimeoutMs })
      }
      await p.waitForTimeout(1500)
      return { title: await p.title(), finalUrl: p.url() }
    },

    async capture(outDir: string, namePrefix: string): Promise<CaptureResult> {
      const p = ensurePage()
      mkdirSync(outDir, { recursive: true })
      const screenshotPath = resolve(outDir, `${namePrefix}.png`)
      await p.screenshot({ path: screenshotPath, fullPage: true })
      let pdfPath: string | undefined
      try {
        pdfPath = resolve(outDir, `${namePrefix}.pdf`)
        await p.pdf({ path: pdfPath, format: 'A4', printBackground: true })
      } catch (e) {
        logger.debug(`PDF 저장 생략: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
        pdfPath = undefined
      }
      return pdfPath ? { screenshotPath, pdfPath } : { screenshotPath }
    },

    async searchOnSpa(keyword: string): Promise<LookupRow[]> {
      const missing = missingSearchSelectors(sel)
      if (missing.length > 0) throw new UnverifiedLookupError(missing)
      const p = ensurePage()
      const s = sel.search
      await limiter.schedule()
      await p.fill(s.keywordInput as string, keyword)
      await limiter.schedule()
      await p.click(s.searchButton as string)
      await p.waitForSelector(s.resultRow as string, { timeout: cfg.requestTimeoutMs })
      await p.waitForTimeout(800)
      const raw = await p.$$eval(
        s.resultRow as string,
        (els, selectors) => {
          const pick = (el: Element, q: string | null): string => {
            if (!q) return ''
            const found = el.querySelector(q)
            return (found?.textContent ?? '').replace(/\s+/g, ' ').trim()
          }
          return els.slice(0, 20).map((el) => ({
            company: pick(el, selectors.company),
            product: pick(el, selectors.product),
            premium: pick(el, selectors.premium),
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
          }))
        },
        { company: s.resultCompany, product: s.resultProduct, premium: s.resultPremium }
      )
      return raw.map((r) => {
        if (r.company || r.product || r.premium) {
          return {
            company: maskSensitive(r.company),
            product: maskSensitive(r.product),
            premium: maskSensitive(r.premium)
          }
        }
        return { company: '', product: maskSensitive(r.text), premium: '' }
      })
    },

    async close(): Promise<void> {
      try {
        await context?.close()
      } catch {
        // 이미 닫혔으면 무시
      }
      context = null
      page = null
    }
  }
}

