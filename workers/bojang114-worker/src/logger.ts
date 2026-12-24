import { maskSensitive, type SecretMap } from './mask'

/**
 * 워커 로거 — 모든 로그 줄이 maskSensitive 를 거친다.
 * 비밀번호·JWT 는 logger.secret(token, '[JWT]') 으로 등록해 이후 모든 로그에서 가린다.
 */

export type LogSink = (line: string) => void

export interface Logger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
  debug(message: string): void
  /** 민감값을 기억해 두었다가 이후 모든 로그에서 token 으로 바꾼다. */
  secret(value: string | null | undefined, token?: string): void
  /** 지금까지 쌓인(마스킹된) 로그 줄 */
  readonly lines: readonly string[]
}

export interface CreateLoggerOptions {
  prefix?: string
  sink?: LogSink
  secrets?: Array<{ value: string; token?: string }>
  verbose?: boolean
  now?: () => Date
}

export function createLogger(opts: CreateLoggerOptions = {}): Logger {
  const secretMap = new Map<string, string>()
  const lines: string[] = []
  const now = opts.now ?? (() => new Date())
  const prefix = opts.prefix ? `[${opts.prefix}] ` : ''

  for (const s of opts.secrets ?? []) {
    if (s && typeof s.value === 'string' && s.value.length >= 4) secretMap.set(s.value, s.token ?? '[비밀값]')
  }

  function emit(level: string, message: string): void {
    const ts = now().toISOString()
    const masked = maskSensitive(`${prefix}${message}`, secretMap as SecretMap)
    const line = `[${ts}] [${level}] ${masked}`
    lines.push(line)
    opts.sink?.(line)
  }

  return {
    info: (m) => emit('INFO', m),
    warn: (m) => emit('WARN', m),
    error: (m) => emit('ERROR', m),
    debug: (m) => {
      if (opts.verbose) emit('DEBUG', m)
    },
    secret: (value, token) => {
      if (typeof value === 'string' && value.length >= 4) {
        secretMap.set(value, token ?? '[비밀값]')
      }
    },
    get lines() {
      return lines
    }
  }
}
