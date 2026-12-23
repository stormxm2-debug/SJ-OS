import { app, BrowserWindow, ipcMain, session, type WebFrameMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  KB_FIELD_KEYS,
  KB_FIELD_LABEL,
  KB_PORTAL_URL,
  buildKbExtractCode,
  buildKbFillCode,
  buildKbSelectorsFromRaw,
  emptyKbSelectorsConfig,
  sanitizeUrlForReport,
  validateKbSelectorsConfig,
  type KbAutoRegisterStatus,
  type KbConfigResult,
  type KbCustomerPayload,
  type KbExtractResult,
  type KbExtractedField,
  type KbFieldKey,
  type KbFillOptions,
  type KbFillReport,
  type KbFillReportItem,
  type KbFillReportSkipItem,
  type KbFillResult,
  type KbOpenPortalResult,
  type KbSelectorsConfig
} from '@shared/insurerAutoRegister/kbInsure'

/**
 * KB손해보험 고객등록 로컬 자동 입력 — Electron MAIN 전용 브리지.
 *
 * ── 구조 ────────────────────────────────────────────────────────────────
 *  1) [KB스마트비서 열기] → SJ-OS 안에 전용 BrowserWindow 로 KB GA 포털을 연다.
 *     · 세션 파티션 `kb-auto-register` 는 **persist: 접두사 없음 = 메모리 전용**
 *       (앱을 끄면 쿠키·저장소가 사라진다 — 비밀번호/인증서를 디스크에 남기지 않음).
 *     · 로그인(MiAgent + 등록PC + 공동인증서/아이디)은 설계사가 직접 한다 — 자동화 안 함.
 *  2) [자동 입력 실행] → 열려 있는 KB 창의 **모든 프레임**(iframe 포함)에 라벨 기반 매칭 +
 *     kb-selectors.json 우선 순위로 성명·주민번호(앞6/뒤7)·휴대폰·주소·이메일·동의 체크만 채운다.
 *     · 최종 저장/등록/제출 버튼은 **절대 클릭하지 않는다** (스크립트 자체에 클릭 코드 없음).
 *     · 주민번호·비밀번호는 **메모리 전용** — 로그/파일/DB/localStorage 기록 없음.
 *  3) [셀렉터 추출] → 실제 화면의 input/select/textarea/button 구조(라벨·name·id·type)만 읽어
 *     kb-selectors.json 을 만든다. 개인정보 값은 읽지 않는다.
 *
 * SECURITY:
 *  - KB 창에는 preload 없음 · contextIsolation · sandbox · nodeIntegration off.
 *  - 외부 이동/새 창은 https 만 허용.
 *  - 렌더러에서 온 값은 길이 제한·문자 검증 후에만 사용하며, 어떤 로그에도 값(특히 주민번호)을 남기지 않는다.
 *  - IPC 응답에는 값이 아니라 '어떤 칸을 채웠는지'(키·라벨)만 돌려준다.
 */

const KB_PARTITION = 'kb-auto-register' // persist: 없음 → 메모리 전용 세션
const CONFIG_SUBDIR = 'kb-auto-register'
const CONFIG_FILENAME = 'kb-selectors.json'

let kbWindow: BrowserWindow | null = null
let lastFilledAt: string | undefined
let lastFilledCount: number | undefined

function configPath(): string {
  return join(app.getPath('userData'), CONFIG_SUBDIR, CONFIG_FILENAME)
}

function emptyConfig(): KbSelectorsConfig {
  return emptyKbSelectorsConfig()
}

function loadSelectorsConfig(): KbSelectorsConfig {
  try {
    const p = configPath()
    if (!existsSync(p)) return emptyConfig()
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    const v = validateKbSelectorsConfig(parsed)
    return v.ok && v.config ? v.config : emptyConfig()
  } catch {
    return emptyConfig()
  }
}

function writeSelectorsConfig(config: KbSelectorsConfig): void {
  const p = configPath()
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 })
}

function countConfigFields(config: KbSelectorsConfig): number {
  return Object.values(config.fields).reduce((n, arr) => n + (arr ? arr.length : 0), 0)
}

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

function isOpen(): boolean {
  return !!kbWindow && !kbWindow.isDestroyed()
}

function notifyState(): void {
  const state = getStatus()
  BrowserWindow.getAllWindows().forEach((w) => {
    // KB 전산 창(원격 페이지)에는 상태 IPC 를 보내지 않는다 — 우리 앱 창에만.
    if (w.isDestroyed() || w === kbWindow) return
    w.webContents.send('kb-auto-register:state', state)
  })
}

function getStatus(): KbAutoRegisterStatus {
  const config = loadSelectorsConfig()
  const fieldCount = countConfigFields(config)
  return {
    open: isOpen(),
    portalUrl: KB_PORTAL_URL,
    configPath: configPath(),
    hasConfig: fieldCount > 0,
    configFieldCount: fieldCount,
    configUpdatedAt: fieldCount > 0 ? config.updatedAt : undefined,
    lastFilledAt,
    lastFilledCount
  }
}

function openKbPortal(): KbOpenPortalResult {
  if (isOpen()) {
    kbWindow!.show()
    kbWindow!.focus()
    return { ok: true, open: true }
  }
  try {
    // persist: 접두사 없는 파티션 = 앱 종료 시 폐기되는 메모리 세션 (로그인 쿠키를 디스크에 남기지 않음)
    const ses = session.fromPartition(KB_PARTITION)
    const win = new BrowserWindow({
      width: 1400,
      height: 920,
      minWidth: 1024,
      minHeight: 700,
      title: 'KB손해보험 고객등록 — SJ INVEST',
      backgroundColor: '#ffffff',
      autoHideMenuBar: true,
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    })
    kbWindow = win
    win.on('closed', () => {
      kbWindow = null
      notifyState()
    })
    // 팝업(주소검색·인증서 등)은 https 만, 같은 메모리 세션으로 — 자동화 스크립트/preload 없음
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (!isHttpsUrl(url)) return { action: 'deny' }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: {
            session: ses,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
          }
        }
      }
    })
    win.webContents.on('will-navigate', (event, url) => {
      if (!isHttpsUrl(url)) event.preventDefault()
    })
    win.webContents.on('did-finish-load', () => notifyState())
    void win.loadURL(KB_PORTAL_URL)
    notifyState()
    return { ok: true, open: true }
  } catch (error) {
    kbWindow = null
    return { ok: false, open: false, error: error instanceof Error ? error.message : 'KB 창을 열지 못했습니다.' }
  }
}

function closeKbPortal(): KbOpenPortalResult {
  if (isOpen()) {
    kbWindow!.close()
    kbWindow = null
    notifyState()
  }
  return { ok: true, open: false }
}

// ---------------------------------------------------------------------------
// 입력값 검증 — 길이 제한만. 값은 여기서 로그/파일에 쓰지 않는다.
// ---------------------------------------------------------------------------

function clipStr(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined
  const s = String(v).trim().slice(0, max)
  return s ? s : undefined
}

function readPayload(raw: unknown): KbCustomerPayload {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    name: clipStr(r.name, 60),
    rrn: clipStr(r.rrn, 20),
    phone: clipStr(r.phone, 20),
    zip: clipStr(r.zip, 10),
    address: clipStr(r.address, 200),
    addressDetail: clipStr(r.addressDetail, 100),
    email: clipStr(r.email, 100)
  }
}

function readOptions(raw: unknown): KbFillOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return { fillConsent: r.fillConsent !== false, overwrite: r.overwrite === true }
}

// ---------------------------------------------------------------------------
// 프레임 순회 + 주입
// ---------------------------------------------------------------------------

interface PageFrameFillResult {
  frameUrl?: string
  filled?: unknown[]
  skipped?: unknown[]
  blocked?: unknown[]
  notes?: unknown[]
}

function collectFrames(): WebFrameMain[] {
  if (!isOpen()) return []
  try {
    return kbWindow!.webContents.mainFrame.framesInSubtree
  } catch {
    return []
  }
}

function sanitizeFilledItems(rawItems: unknown, frame: number): KbFillReportItem[] {
  if (!Array.isArray(rawItems)) return []
  const out: KbFillReportItem[] = []
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const key = String(r.key ?? '')
    if (!(KB_FIELD_KEYS as string[]).includes(key)) continue
    const source = r.source === 'config' ? 'config' : 'label'
    out.push({
      key: key as KbFieldKey,
      keyLabel: KB_FIELD_LABEL[key as KbFieldKey],
      label: String(r.label ?? '').slice(0, 60),
      tag: String(r.tag ?? '').slice(0, 12),
      type: r.type ? String(r.type).slice(0, 16) : undefined,
      source,
      frame
    })
  }
  return out
}

function sanitizeSkippedItems(rawItems: unknown, frame: number): KbFillReportSkipItem[] {
  if (!Array.isArray(rawItems)) return []
  const out: KbFillReportSkipItem[] = []
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    out.push({
      key: String(r.key ?? '').slice(0, 30),
      label: String(r.label ?? '').slice(0, 60),
      reason: String(r.reason ?? '').slice(0, 40),
      frame
    })
  }
  return out
}

async function fillKbWindow(rawPayload: unknown, rawOptions: unknown): Promise<KbFillResult> {
  if (!isOpen()) {
    return {
      ok: false,
      error: 'KB스마트비서 창이 열려 있지 않습니다. 먼저 [KB스마트비서 열기]를 눌러 직접 로그인한 뒤 고객등록 화면에서 실행해 주세요.'
    }
  }
  const payload = readPayload(rawPayload)
  const options = readOptions(rawOptions)
  if (!payload.name && !payload.rrn && !payload.phone && !payload.address) {
    return { ok: false, error: '채울 고객 정보가 없습니다.' }
  }
  const config = loadSelectorsConfig()
  let code = ''
  try {
    code = buildKbFillCode(payload, options, config)
  } catch {
    return { ok: false, error: '자동 입력 스크립트를 만들지 못했습니다.' }
  }

  const frames = collectFrames()
  const filled: KbFillReportItem[] = []
  const skipped: KbFillReportSkipItem[] = []
  const blocked: { key: string; selector: string; frame: number }[] = []
  const notes: string[] = []
  const frameErrors: { frame: number; message: string }[] = []

  for (let i = 0; i < frames.length; i++) {
    try {
      const res = (await frames[i].executeJavaScript(code, true)) as PageFrameFillResult | null
      if (!res || typeof res !== 'object') continue
      filled.push(...sanitizeFilledItems(res.filled, i))
      skipped.push(...sanitizeSkippedItems(res.skipped, i))
      if (Array.isArray(res.blocked)) {
        for (const b of res.blocked) {
          if (!b || typeof b !== 'object') continue
          const br = b as Record<string, unknown>
          blocked.push({
            key: String(br.key ?? '').slice(0, 30),
            selector: String(br.selector ?? '').slice(0, 120),
            frame: i
          })
        }
      }
      if (Array.isArray(res.notes)) {
        for (const n of res.notes) if (typeof n === 'string') notes.push(n.slice(0, 200))
      }
    } catch (error) {
      // 오류 메시지에는 값이 없다 — 짧게 잘라서만 남긴다.
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 200)
      frameErrors.push({ frame: i, message })
    }
  }

  const dedupNotes = Array.from(new Set(notes)).slice(0, 6)
  const message =
    filled.length > 0
      ? `${filled.length}개 칸을 채웠습니다. ⚠ 저장·등록·제출 버튼은 누르지 않았습니다 — 화면에서 내용을 확인한 뒤 직접 눌러 주세요.`
      : '채운 칸이 없습니다. KB 고객등록 화면(로그인 후)에서 실행했는지, [셀렉터 추출]로 kb-selectors.json 을 저장했는지 확인해 주세요.'

  const report: KbFillReport = {
    filled,
    skipped,
    blocked,
    notes: dedupNotes,
    frameCount: frames.length,
    frameErrors,
    submitted: false,
    message
  }

  lastFilledAt = new Date().toISOString()
  lastFilledCount = filled.length
  notifyState()
  return { ok: filled.length > 0, report, error: filled.length > 0 ? undefined : message }
}

interface PageFrameExtractResult {
  frameUrl?: string
  fields?: unknown[]
  notes?: unknown[]
}

function sanitizeExtractedField(raw: unknown): KbExtractedField | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const str = (v: unknown, n: number): string => (typeof v === 'string' ? v.slice(0, n) : '')
  // ⚠ 값(value)은 extract 스크립트가 읽지도 않는다 — 여기서도 구조 필드만 통과시킨다.
  return {
    frame: str(r.frame, 60),
    frameUrl: sanitizeUrlForReport(str(r.frameUrl, 300)),
    tag: str(r.tag, 12),
    type: str(r.type, 16),
    id: str(r.id, 80),
    name: str(r.name, 80),
    label: str(r.label, 100),
    placeholder: str(r.placeholder, 80),
    ariaLabel: str(r.ariaLabel, 80),
    title: str(r.title, 80),
    autocomplete: str(r.autocomplete, 40),
    maxLength: Number.isFinite(Number(r.maxLength)) ? Number(r.maxLength) : 0,
    required: r.required === true,
    visible: r.visible !== false
  }
}

async function extractKbSelectors(): Promise<KbExtractResult> {
  if (!isOpen()) {
    return {
      ok: false,
      error: 'KB스마트비서 창이 열려 있지 않습니다. 먼저 [KB스마트비서 열기] → 로그인 → 고객등록 화면으로 이동한 뒤 추출해 주세요.'
    }
  }
  const frames = collectFrames()
  const all: KbExtractedField[] = []
  const notes: string[] = []
  let okFrames = 0
  let code = ''
  try {
    code = buildKbExtractCode()
  } catch {
    return { ok: false, error: '셀렉터 추출 스크립트를 만들지 못했습니다.' }
  }
  for (let i = 0; i < frames.length; i++) {
    try {
      const res = (await frames[i].executeJavaScript(code, true)) as PageFrameExtractResult | null
      if (!res || typeof res !== 'object') continue
      okFrames++
      if (Array.isArray(res.fields)) {
        for (const f of res.fields.slice(0, 500)) {
          const clean = sanitizeExtractedField(f)
          if (clean) all.push(clean)
        }
      }
      if (Array.isArray(res.notes)) {
        for (const n of res.notes) if (typeof n === 'string') notes.push(n.slice(0, 200))
      }
    } catch {
      /* 접근 불가 프레임은 건너뛴다 */
    }
  }
  if (all.length === 0) {
    return { ok: false, error: 'KB 고객등록 화면에서 입력칸을 찾지 못했습니다. 로그인 후 고객등록 화면을 열어 둔 상태에서 다시 시도해 주세요.' }
  }
  const built = buildKbSelectorsFromRaw(all)
  const config: KbSelectorsConfig = {
    ...built.config,
    notes: Array.from(new Set(notes)).slice(0, 3).join(' / ').slice(0, 500) || undefined
  }
  const configText = JSON.stringify(config, null, 2)
  let saved = false
  if (built.mappedCount > 0) {
    try {
      writeSelectorsConfig(config)
      saved = true
    } catch {
      saved = false
    }
  }
  notifyState()
  return {
    ok: built.mappedCount > 0,
    frameCount: okFrames,
    fieldCount: all.length,
    mappedCount: built.mappedCount,
    unmapped: built.unmapped.slice(0, 40),
    config,
    configText,
    saved,
    path: configPath(),
    error: built.mappedCount > 0 ? undefined : '라벨로 자동 매핑된 필드가 없습니다. 아래 JSON 에서 셀렉터를 직접 지정해 저장해 주세요.'
  }
}

function getConfigResult(): KbConfigResult {
  const config = loadSelectorsConfig()
  const text = JSON.stringify(config, null, 2)
  return { ok: true, config, text, path: configPath() }
}

function saveSelectorsFromText(text: unknown): KbConfigResult {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: '저장할 kb-selectors.json 내용이 비어 있습니다.' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: 'JSON 형식이 올바르지 않습니다. (추출 결과를 그대로 붙여넣어 주세요)' }
  }
  const v = validateKbSelectorsConfig(parsed)
  if (!v.ok || !v.config) {
    return { ok: false, error: v.error ?? '셀렉터 설정을 읽지 못했습니다.', warnings: v.warnings, path: configPath() }
  }
  const config: KbSelectorsConfig = { ...v.config, updatedAt: new Date().toISOString() }
  try {
    writeSelectorsConfig(config)
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '셀렉터 설정을 저장하지 못했습니다.',
      path: configPath()
    }
  }
  notifyState()
  return { ok: true, config, text: JSON.stringify(config, null, 2), path: configPath(), warnings: v.warnings }
}

/** Electron 메인 시작 시 1회 호출 — kb-auto-register:* IPC 핸들러 등록. */
export function registerKbAutoRegisterIpc(): void {
  ipcMain.handle('kb-auto-register:status', () => getStatus())
  ipcMain.handle('kb-auto-register:open-portal', () => openKbPortal())
  ipcMain.handle('kb-auto-register:close-portal', () => closeKbPortal())
  ipcMain.handle('kb-auto-register:fill', (_event, payload: unknown, options: unknown) =>
    fillKbWindow(payload, options)
  )
  ipcMain.handle('kb-auto-register:extract', () => extractKbSelectors())
  ipcMain.handle('kb-auto-register:get-config', () => getConfigResult())
  ipcMain.handle('kb-auto-register:save-config', (_event, text: unknown) => saveSelectorsFromText(text))
}
