import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 동의서 팩스 '보내는 중' 기록(이 PC) — 같은 서명으로 팩스를 두 번 보내지 않기 위한 두 번째 안전장치.
 *
 * 첫 번째는 서버의 요청 메모('발송 확인 필요 … (확인번호)')이고 두 PC 가 함께 본다. 그 메모를 사람이 고쳐 쓰거나
 * 저장이 늦어도, 이 PC 는 이 파일을 보고 같은 서명으로 다시 보내지 않는다.
 * 요청 ID · 확인번호 · 시각만 저장한다(고객 이름·번호·서명 없음).
 */
export const FAX_ATTEMPT_STATE_FILE = '.kb-fax-attempts.json'

/** 이보다 오래된 기록은 지운다 — 서명은 당일에만 쓰므로 넉넉하다. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000

interface FaxAttemptEntry {
  mark: string
  at: string
}

export interface FaxAttemptStore {
  /** 이 요청에서 보내기 시작한 서명의 확인번호 — 없으면 null */
  get(registrationId: string): string | null
  set(registrationId: string, mark: string): void
  clear(registrationId: string): void
}

export interface FaxAttemptStoreOptions {
  /** 상태 파일 경로 — 없으면 메모리에만 둔다(테스트용) */
  statePath?: string | null
  onWarn?: (message: string) => void
  now?: () => Date
}

export function createFaxAttemptStore(opts: FaxAttemptStoreOptions = {}): FaxAttemptStore {
  const statePath = opts.statePath || null
  const now = opts.now ?? (() => new Date())
  const entries = new Map<string, FaxAttemptEntry>()

  if (statePath && existsSync(statePath)) {
    try {
      const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as { entries?: Record<string, FaxAttemptEntry> } | null
      for (const [id, e] of Object.entries(parsed?.entries ?? {})) {
        if (e && typeof e.mark === 'string' && typeof e.at === 'string') entries.set(id, { mark: e.mark, at: e.at })
      }
    } catch (e) {
      opts.onWarn?.(
        `팩스 발송 기록 파일을 읽지 못했습니다(${statePath}) — 서버 메모로만 중복 발송을 막습니다: ${e instanceof Error ? e.message : String(e)}`
      )
    }
  }

  function save(): void {
    if (!statePath) return
    try {
      const dir = dirname(statePath)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const tmp = `${statePath}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, entries: Object.fromEntries(entries) }, null, 2), 'utf8')
      renameSync(tmp, statePath)
    } catch (e) {
      opts.onWarn?.(`팩스 발송 기록 파일을 저장하지 못했습니다(${statePath}): ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return {
    get: (id) => entries.get(id)?.mark ?? null,
    set(id, mark) {
      const t = now().getTime()
      for (const [k, e] of entries) {
        const at = Date.parse(e.at)
        if (!Number.isFinite(at) || t - at > KEEP_MS) entries.delete(k)
      }
      entries.set(id, { mark, at: new Date(t).toISOString() })
      save()
    },
    clear(id) {
      if (entries.delete(id)) save()
    }
  }
}
