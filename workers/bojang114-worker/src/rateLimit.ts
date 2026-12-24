/**
 * 과도한 요청 방지 — 최소 간격 + 1회 실행 요청 상한.
 *
 * ★ 사이트에 부담을 주지 않도록 모든 요청(JWT 발급·재시도·검색)은 schedule() 을 거친다.
 * ★ 상한을 넘으면 RateLimitExceededError 로 멈춘다(자동으로 더 보내지 않음).
 */

export class RateLimitExceededError extends Error {
  readonly maxRequests: number
  constructor(maxRequests: number) {
    super(`1회 실행 최대 요청 수(${maxRequests}회)를 넘어 중단했습니다 — 과도한 요청 방지.`)
    this.name = 'RateLimitExceededError'
    this.maxRequests = maxRequests
  }
}

export interface RateLimiter {
  /** 요청 직전 호출 — 최소 간격만큼 기다린 뒤(ms) 반환. 상한을 넘으면 예외. */
  schedule(): Promise<number>
  /** 지금까지 허가된 요청 수 */
  readonly count: number
  readonly maxRequests: number
  readonly minIntervalMs: number
}

export interface RateLimiterOptions {
  minIntervalMs: number
  maxRequests: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export function createRateLimiter(opts: RateLimiterOptions): RateLimiter {
  const now = opts.now ?? (() => Date.now())
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const minIntervalMs = Math.max(0, Math.floor(Number(opts.minIntervalMs) || 0))
  const maxRequests = Math.max(1, Math.floor(Number(opts.maxRequests) || 1))
  let count = 0
  let lastAt: number | null = null

  return {
    async schedule(): Promise<number> {
      if (count >= maxRequests) throw new RateLimitExceededError(maxRequests)
      count += 1
      let waited = 0
      if (lastAt !== null && minIntervalMs > 0) {
        const elapsed = now() - lastAt
        if (elapsed < minIntervalMs) {
          waited = minIntervalMs - elapsed
          await sleep(waited)
        }
      }
      lastAt = now()
      return waited
    },
    get count() {
      return count
    },
    maxRequests,
    minIntervalMs
  }
}
