import { execFile } from 'node:child_process'
import { join } from 'node:path'

/**
 * 워커 스스로 새 코드 받기 — 쉬는 동안만 확인하고, 받은 뒤에는 프로그램을 끝낸다.
 * start-kb-worker.bat 이 10초 뒤 새 코드로 다시 켠다(종료 코드 2 만 아니면 된다).
 */
export const SELF_UPDATE_EXIT_CODE = 75
const CHECK_EVERY_MS = 3 * 60_000
const RETRY_AFTER_FAIL_MS = 30 * 60_000

export type RunCommand = (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<string>

const runCommand: RunCommand = (file, args, cwd, timeout) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout))
    )
  })

/** 바뀐 파일을 보고 정한다 — 워커와 상관없으면 none, 창을 다시 열어야만 바뀌는 것이 있으면 manual */
export function updateKind(files: readonly string[]): 'none' | 'auto' | 'manual' {
  const mine = files.filter((f) => /^(workers\/kb-automation|src\/shared)\//.test(f))
  if (mine.length === 0) return 'none'
  return mine.some((f) => /\.(bat|cmd)$|^workers\/kb-automation\/package(-lock)?\.json$/.test(f)) ? 'manual' : 'auto'
}

export interface SelfUpdater {
  /** 새 코드를 받아 빌드까지 끝났으면 true — 워커를 끝내야 한다 */
  check(): Promise<boolean>
  /** 지금 코드의 짧은 번호 — 못 읽으면 빈 글자 */
  version(): Promise<string>
}

export function createSelfUpdater(deps: {
  /** dist 가 있는 폴더 */
  distDir: string
  say: (level: 'info' | 'warn', message: string) => void
  /** 결과를 서버에도 남긴다 — PC 를 보지 않고도 왜 안 받았는지 알 수 있게 */
  report?: (message: string) => void
  run?: RunCommand
  now?: () => number
}): SelfUpdater {
  const run = deps.run ?? runCommand
  const now = deps.now ?? Date.now
  const workerDir = join(deps.distDir, '..')
  const repo = join(workerDir, '..', '..')
  let nextAt = 0
  let told = ''
  let buildLeft = false
  const git = (args: string[], timeoutMs = 60_000): Promise<string> => run('git', args, repo, timeoutMs)
  const once = (key: string, message: string): void => {
    if (told !== key) {
      deps.say('warn', message)
      deps.report?.(message)
    }
    told = key
  }
  return {
    version: async () => (await git(['rev-parse', '--short=8', 'HEAD']).catch(() => '')).trim(),
    async check() {
      if (now() < nextAt) return false
      nextAt = now() + CHECK_EVERY_MS
      try {
        if (!buildLeft) {
          await git(['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
          const files = (await git(['diff', '--name-only', 'HEAD...origin/main'])).split('\n').map((f) => f.trim()).filter(Boolean)
          const kind = updateKind(files)
          if (kind === 'none') return false
          if (kind === 'manual') {
            once('manual', '새 코드가 있지만 시작 파일이나 설치 목록이 바뀌어 스스로 받지 않습니다 — start-kb-worker.bat 을 다시 켜 주세요.')
            return false
          }
          deps.say('info', '새 코드를 받습니다.')
          await git(['merge', '--ff-only', 'origin/main'])
          buildLeft = true
        }
        await run(process.execPath, [join(workerDir, 'scripts', 'build.mjs')], workerDir, 180_000)
        buildLeft = false
        deps.say('info', '새 코드를 받았습니다 — 10초 뒤 새 코드로 다시 시작합니다.')
        return true
      } catch (e) {
        nextAt = now() + RETRY_AFTER_FAIL_MS
        const lines = (e instanceof Error ? e.message : String(e)).split('\n').map((l) => l.trim()).filter(Boolean)
        // 첫 줄은 실행한 명령이고, 그다음 줄이 이유다. PC 폴더 이름은 남기지 않는다.
        const why = (lines.find((l) => /^(fatal|error)/i.test(l)) ?? lines[1] ?? lines[0] ?? '').replace(/[A-Za-z]:\\\S+|\/\S+/g, '(폴더)').slice(0, 160)
        once('fail', `새 코드를 받지 못해 지금 코드로 계속합니다 — ${why}`)
        return false
      }
    }
  }
}
