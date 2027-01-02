import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Logger } from './logger'

/**
 * 동의서 자동 저장 — KB [출력] 뒤에 뜨는 별도 프로그램(오즈 리포트 뷰어)에서 사람 대신 PDF 로 저장한다.
 *
 *  - 실제 창 조작은 scripts/oz-save.ps1 이 한다(윈도우 기본 PowerShell, 추가 설치 없음).
 *  - [출력]을 누르기 **전에** 켜서 그 뒤에 새로 뜬 창만 저장한다 — 이전 고객의 창은 건드리지 않는다.
 *  - 워커는 저장 폴더에 생긴 파일로 결과를 판단한다. 여기서 실패하면 그대로 사람이 직접 저장하면 된다.
 */

/** 창·버튼 글자 (오즈 리포트 뷰어 한국어판). */
const OZ_TEXT = { viewer: '오즈 리포트 뷰어', dialog: '저장', browse: '찾기', ok: '확인' }

const FAIL_TEXT: Record<string, string> = {
  'no-window': '새 동의서 창이 뜨지 않았습니다',
  closed: '동의서 창이 닫혔습니다',
  busy: '동의서 창이 응답하지 않습니다',
  'no-focus': '동의서 창을 앞으로 가져오지 못했습니다(화면 잠금이거나 다른 창을 쓰는 중)',
  'no-dialog': '동의서 창에서 [저장] 창이 열리지 않았습니다',
  'not-pdf': '[저장] 창에서 PDF 형식을 고르지 못했습니다',
  'not-pdf-file': '저장된 파일이 PDF 가 아닙니다. 파일 형식을 PDF 로 바꿔야 합니다',
  layout: '[저장] 창의 모양이 예상과 다릅니다',
  'no-path': '[저장] 창에 저장 경로를 넣지 못했습니다',
  'no-file': '[확인]을 눌렀지만 파일이 생기지 않았습니다',
  compile: '이 PC 에서 자동 저장 도구를 실행할 수 없습니다'
}

export function describeOzFailure(code: string): string {
  return FAIL_TEXT[code] ?? `자동 저장 도구가 멈췄습니다(${code || '알 수 없음'})`
}

export interface OzAutoSave {
  /** 자동 저장이 실패했으면 이유, 아직 진행 중이거나 저장했으면 null. */
  failure(): string | null
  /** 기다려도 새 창이 아예 뜨지 않았다 — 사람이 저장할 창도 없다. */
  neverOpened(): boolean
  /** 파일을 받은 뒤 호출 — 창 닫기까지 잠시 기다리고 도구를 끝낸다. 창이 남아 있으면 false. */
  finish(): Promise<boolean>
}

export interface OzAutoSaveOptions {
  targetPath: string
  waitMs: number
  logger: Logger
  /** true 면 뷰어 없이 [저장] 창이 바로 뜨는 화면(보장분석) — 그 창만 기다린다. */
  dialogOnly?: boolean
  /** 안내에 쓰는 문서 이름(기본 동의서) */
  docName?: string
  platform?: NodeJS.Platform
  scriptPath?: string
  /** 시험용 — 실제 PowerShell 대신 실행할 프로그램. */
  command?: { file: string; args: string[] }
  readyTimeoutMs?: number
  closeTimeoutMs?: number
}

/** 도구를 켜고 준비될 때까지 기다린다. 윈도우가 아니거나 켜지 못하면 null(직접 저장). */
export async function startOzAutoSave(opts: OzAutoSaveOptions): Promise<OzAutoSave | null> {
  const { logger } = opts
  const describe = (code: string): string => describeOzFailure(code).split('동의서').join(opts.docName ?? '동의서')
  if ((opts.platform ?? process.platform) !== 'win32') return null
  let command = opts.command
  if (!command) {
    // dist/index.js 기준 (scripts/ 는 dist/ 옆 폴더)
    const script = opts.scriptPath ?? resolve(__dirname, '..', 'scripts', 'oz-save.ps1')
    if (!existsSync(script)) {
      logger.warn('동의서 자동 저장 도구 파일(scripts/oz-save.ps1)이 없습니다 — 직접 저장으로 진행합니다.')
      return null
    }
    command = { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script] }
  }

  let child: ChildProcess
  try {
    child = spawn(command.file, command.args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        SJ_OZ_VIEWER: OZ_TEXT.viewer,
        SJ_OZ_DIALOG: OZ_TEXT.dialog,
        SJ_OZ_BROWSE: OZ_TEXT.browse,
        SJ_OZ_OK: OZ_TEXT.ok,
        SJ_OZ_PATH: opts.targetPath,
        SJ_OZ_DIRECT: opts.dialogOnly ? '1' : '',
        SJ_OZ_WAIT_MS: String(opts.waitMs),
        SJ_OZ_PARENT: String(process.pid)
      }
    })
  } catch {
    logger.warn(`${describe('compile')} — 직접 저장으로 진행합니다.`)
    return null
  }

  let ready = false
  let saved = false
  let closed = false
  let failCode: string | null = null
  let ended = false
  const listeners = new Set<() => void>()
  const changed = (): void => listeners.forEach((f) => f())
  const until = (done: () => boolean, ms: number): Promise<void> =>
    new Promise((r) => {
      const stop = (): void => {
        clearTimeout(timer)
        listeners.delete(check)
        r()
      }
      const check = (): void => {
        if (done()) stop()
      }
      const timer = setTimeout(stop, ms)
      listeners.add(check)
      check()
    })

  createInterface({ input: child.stdout! }).on('line', (line) => {
    const [word, detail = ''] = line.trim().split(/\s+/)
    if (word === 'READY') ready = true
    else if (word === 'SAVED') {
      saved = true
      closed = detail === 'closed'
    } else if (word === 'FAIL') {
      failCode = detail || 'unknown'
      // 저장 창의 형식 목록(고객 정보 아님) — 어떤 형식이 있었는지 알아야 다음에 맞출 수 있다.
      const lists = line.trim().split(/\s+/).slice(2).join(' ')
      if (lists) logger.info(`저장 창의 목록: ${lists.replace(/\\u([0-9a-f]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))}`)
    }
    changed()
  })
  const kill = (): void => {
    if (!ended) child.kill()
  }
  // 워커가 꺼지면 도구도 함께 끝낸다(도구 쪽에서도 워커가 살아 있는지 확인한다).
  process.once('exit', kill)
  child.once('error', () => {
    failCode ??= 'compile'
    ended = true
    changed()
  })
  child.once('close', () => {
    ended = true
    process.removeListener('exit', kill)
    if (!saved) failCode ??= 'exit'
    changed()
  })

  await until(() => ready || failCode !== null, opts.readyTimeoutMs ?? 20000)
  if (!ready || failCode !== null) {
    kill()
    logger.warn(`${describe(failCode ?? 'compile')} — 직접 저장으로 진행합니다.`)
    return null
  }

  return {
    failure: () => (failCode === null || saved ? null : describe(failCode)),
    neverOpened: () => failCode === 'no-window' && !saved,
    finish: async () => {
      // 사람이 직접 저장했으면 도구가 할 일이 없다 — 바로 끝낸다.
      if (!failCode) await until(() => saved || failCode !== null || ended, opts.closeTimeoutMs ?? 8000)
      kill()
      return closed
    }
  }
}
