/**
 * 건강기록 조회 — 자동 / 수동 완전 분리 불변식 (2026-12-28).
 *
 *  - 기본(자동) 화면: 맨 위 1줄 발송 바(HiraQuickSendBar) → 최근 요청 → 올린 자료 목록만.
 *    HealthUploadPanel 의 1·2·3 올리기 카드(고객 선택·자료 종류·PDF·사진 올리기)는 접혀 있다(hidden).
 *  - [수동 모드]를 누르면(또는 발송 실패로 수동 모드가 자동으로 열리면) HiraManualModePanel 과
 *    1·2·3 올리기 카드가 **함께** 펼쳐진다 — 스위치 하나(HealthManualModeContext)를 화면이 제어.
 *  - Provider 가 없으면(컴포넌트 단독 렌더) 수동 모드는 기본 닫힘 — 기존 단독 렌더 동작 그대로.
 * 실행: node --test test/hiraAutoManualSeparate.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const stubPlugin = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /SessionContext$/ }, () => ({ path: 'session', namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `export function useSession() { return { session: { id: 'u1', name: '김세종', role: 'fc', isLoggedIn: true } } }`,
      loader: 'js'
    }))
  }
}

const entry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import HiraQuickSendBar from './src/renderer/src/components/health-record/HiraQuickSendBar'
import HealthUploadPanel from './src/renderer/src/components/health-record/HealthUploadPanel'
import { HealthManualModeContext } from './src/renderer/src/components/health-record/HealthManualModeContext'
const barProps = { customerName: '', customerPhone: '', kind: 'medical-history' }
export const renderBar = (open) =>
  open === undefined
    ? renderToStaticMarkup(h(HiraQuickSendBar, barProps))
    : renderToStaticMarkup(h(HealthManualModeContext.Provider, { value: { open, setOpen: () => {} } }, h(HiraQuickSendBar, barProps)))
export const renderPanel = (open) =>
  renderToStaticMarkup(h(HealthManualModeContext.Provider, { value: { open, setOpen: () => {} } },
    h(HealthUploadPanel, { customers: [] }, h('div', { 'data-testid': 'slot-child' }, '최근 요청 자리'))))
export const renderPanelNoProvider = () =>
  renderToStaticMarkup(h(HealthUploadPanel, { customers: [] }))
`
const out = await build({
  stdin: { contents: entry, loader: 'tsx', resolveDir: root },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  tsconfig: join(root, 'tsconfig.web.json'),
  jsx: 'automatic',
  logLevel: 'silent',
  loader: { '.ttf': 'text', '.png': 'text', '.jpg': 'text', '.svg': 'text' },
  plugins: [stubPlugin],
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }
})
const dir = await mkdtemp(join(tmpdir(), 'sj-hira-sep-'))
const file = join(dir, 'module.cjs')
await writeFile(file, out.outputFiles[0].text)
const { renderBar, renderPanel, renderPanelNoProvider } = createRequire(import.meta.url)(file)

const HIDDEN_FORM = /id="hira-upload-form"[^>]*hidden/

test('자동(기본) — 1줄 발송 바만 열리고 수동 패널·1·2·3 올리기 카드는 접혀 있다', () => {
  const bar = renderBar(undefined)
  assert.ok(bar.includes('data-testid="hira-quick-send-bar"'))
  assert.ok(bar.includes('aria-expanded="false"'))
  assert.ok(!bar.includes('id="hira-manual-panel"'), '단독 렌더 기본은 수동 패널 닫힘')

  const closed = renderBar(false)
  assert.ok(closed.includes('aria-expanded="false"'))
  assert.ok(!closed.includes('id="hira-manual-panel"'), '화면 스위치가 닫혀 있으면 수동 패널도 닫힘')

  const panel = renderPanel(false)
  assert.match(panel, HIDDEN_FORM, '1·2·3 올리기 카드는 hidden — 자동 화면에 보이지 않는다')
  assert.ok(panel.includes('class="hidden"'))
})

test('[수동 모드] — 수동 패널과 1·2·3 올리기 카드가 함께 펼쳐진다', () => {
  const bar = renderBar(true)
  assert.ok(bar.includes('aria-expanded="true"'))
  assert.ok(bar.includes('id="hira-manual-panel"'), '수동 패널(카톡 복사 · sms: · 0원 PDF 링크)이 펼쳐진다')
  assert.ok(bar.includes('data-testid="hira-manual-panel"'))

  const panel = renderPanel(true)
  assert.ok(!HIDDEN_FORM.test(panel), '1·2·3 올리기 카드가 펼쳐진다')
  assert.ok(panel.includes('1. 고객 선택') && panel.includes('2. 자료 종류') && panel.includes('3. PDF·사진 올리기'))
})

test('화면 조립 순서 — 1줄 발송 바 → 최근 요청 자리(children) → 올린 자료 목록', () => {
  const html = renderPanel(false)
  const bar = html.indexOf('data-testid="hira-quick-send-bar"')
  const slot = html.indexOf('data-testid="slot-child"')
  const list = html.indexOf('올린 자료')
  assert.ok(bar >= 0 && slot > bar, '최근 요청 자리는 발송 바 아래에 붙는다')
  assert.ok(list > slot, '올린 자료 목록은 그 아래에 이어진다')
})

test('Provider 가 없으면(단독 렌더) 1·2·3 올리기 카드는 기본 닫힘 — 기존 동작 보존', () => {
  const html = renderPanelNoProvider()
  assert.match(html, HIDDEN_FORM)
  assert.ok(html.includes('data-testid="hira-quick-send-bar"'))
})

test('소스 불변식 — 스위치 하나(HealthManualModeContext)로 화면·바·카드가 함께 움직인다', async () => {
  const page = await readFile(join(root, 'src/renderer/src/pages/HealthRecordPage.tsx'), 'utf8')
  assert.ok(page.includes('const [manualMode, setManualMode] = useState(false)'), '자동이 기본값')
  assert.ok(page.includes('<HealthManualModeContext.Provider value={manualModeValue}>'))
  assert.ok(page.includes('const manualModeValue = useMemo(() => ({ open: manualMode, setOpen: setManualMode }), [manualMode])'))
  // 최근 요청은 HealthUploadPanel 의 children(발송 바 바로 아래)으로 들어갔다
  const panelOpen = page.indexOf('<HealthUploadPanel')
  const history = page.indexOf('aria-labelledby="hr-history"')
  const panelClose = page.indexOf('</HealthUploadPanel>')
  assert.ok(panelOpen >= 0 && history > panelOpen && history < panelClose, '최근 요청이 발송 바 바로 아래에 있다')
  // 자동이 기본: 직접 간편인증·결과 보기는 그대로 남아 있다
  assert.ok(page.includes('직접 간편인증'))
  assert.ok(page.includes('onClick={() => setApiOpen((v) => !v)}'))
  // 결과 화면의 PDF·사진 올리기 안내는 수동 모드를 열고 그 자리로 내려간다
  assert.ok(page.includes('onOpenUploadFallback={openManualWithForm}'))
  assert.ok(page.includes('const openManualWithForm = (): void => {'))
  assert.ok(page.includes('setManualMode(true)'))
  assert.ok(!/console\.log/.test(page))

  const bar = await readFile(join(root, 'src/renderer/src/components/health-record/HiraQuickSendBar.tsx'), 'utf8')
  assert.ok(bar.includes('useHealthManualMode()'))
  assert.ok(bar.includes('manualMode.setOpen(open)'), '화면 스위치를 함께 켜고 끈다')
  assert.ok(bar.includes('aria-expanded={manualOpen}'))
  assert.ok(bar.includes('setManualOpen(true)'), '발송 실패·18초 초과면 수동 모드(카드까지)가 함께 열린다')
  assert.ok(bar.includes('onClick={() => setManualOpen(!manualOpen)}'))
  assert.ok(bar.includes('onClose={() => setManualOpen(false)}'))
  assert.ok(!/console\.log/.test(bar))

  const panelSrc = await readFile(join(root, 'src/renderer/src/components/health-record/HealthUploadPanel.tsx'), 'utf8')
  assert.ok(panelSrc.includes('useContext(HealthManualModeContext)'))
  assert.ok(panelSrc.includes('const manualOpen = manualMode?.open ?? false'))
  assert.ok(panelSrc.includes('id="hira-upload-form"') && panelSrc.includes('hidden={!manualOpen}'))
  assert.ok(panelSrc.includes('{children}'), '최근 요청(children)은 발송 바 바로 아래, 올린 자료 위에 온다')
  assert.ok(panelSrc.indexOf('{children}') < panelSrc.indexOf('{/* 올린 자료 */}'))
  // 문구 교체 PR 과 충돌 없도록 1줄 바 호출은 그대로 둔다
  assert.ok(panelSrc.includes('<HiraQuickSendBar customerName={customerName} customerId={customerId} customerPhone={customerPhone} kind={kind} />'))
  assert.ok(!/console\.log/.test(panelSrc))
})
