/**
 * KB 동의서 자동 저장(오즈 리포트 뷰어) 테스트.
 * 실행: node --test test/kbConsentAutoSave.test.mjs
 *
 * 창 조작 자체는 윈도우에서만 확인할 수 있어, 여기서는 워커 쪽 약속을 확인한다.
 *  1) 저장 도구가 실패하거나 없으면 언제나 '직접 저장'으로 넘어간다
 *  2) 저장 도구는 [출력] 전에 켜고, 끝나면 남기지 않는다
 *  3) 쪽이 모자란 PDF 로는 동의서를 만들지 않는다
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from 'pdf-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const worker = join(root, 'workers/kb-automation')
const built = await build({
  stdin: {
    contents: `
      export * from './workers/kb-automation/src/ozAutoSave.ts'
      export { stampConsentPdf } from './workers/kb-automation/src/pdfStamp.ts'
      export { loadConfig, describeConfig } from './workers/kb-automation/src/config.ts'
      export { createLogger } from './workers/kb-automation/src/logger.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      name: 'stub-pdffill',
      setup(b) {
        b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const fillPdf = async () => {}', loader: 'js' }))
      }
    }
  ]
})
const bundlePath = join(await mkdtemp(join(tmpdir(), 'sj-oz-')), 'bundle.mjs')
await writeFile(bundlePath, built.outputFiles[0].text)
const { startOzAutoSave, describeOzFailure, stampConsentPdf, loadConfig, describeConfig, createLogger } = await import(bundlePath)

/** 저장 도구 흉내 — PowerShell 대신 node 로 정해진 줄을 내보낸다. */
async function start(script, extra = {}) {
  const logger = createLogger({ prefix: 'T' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-oz-'))
  const targetPath = join(dir, 'kb-consent-raw.pdf')
  const auto = await startOzAutoSave({
    targetPath,
    waitMs: 5000,
    logger,
    platform: 'win32',
    command: { file: process.execPath, args: ['-e', script] },
    closeTimeoutMs: 1500,
    ...extra
  })
  return { auto, logger, targetPath, text: () => logger.lines.join('\n') }
}
const later = (ms) => new Promise((r) => setTimeout(r, ms))

test('자동 저장 — 준비 신호 뒤에만 시작하고, 저장 경로·창 이름을 한글 그대로 넘긴다', async () => {
  const { auto, targetPath } = await start(`
    const e = process.env
    require('fs').writeFileSync(e.SJ_OZ_PATH, JSON.stringify([e.SJ_OZ_VIEWER, e.SJ_OZ_DIALOG, e.SJ_OZ_BROWSE, e.SJ_OZ_OK, e.SJ_OZ_PARENT]))
    console.log('READY 0'); setTimeout(() => console.log('SAVED closed'), 200)`)
  assert.ok(auto)
  assert.equal(auto.failure(), null)
  assert.equal(await auto.finish(), true)
  assert.equal(auto.failure(), null, '저장이 끝나면 실패로 보지 않는다')
  assert.deepEqual(JSON.parse(await readFile(targetPath, 'utf8')), ['오즈 리포트 뷰어', '저장', '찾기', '확인', String(process.pid)])
})

test('자동 저장 — 보장분석처럼 저장 창만 바로 뜨는 화면은 그 방식으로 켜고, 안내에 문서 이름을 쓴다', async () => {
  const script = `require('fs').writeFileSync(process.env.SJ_OZ_PATH, process.env.SJ_OZ_DIRECT); console.log('READY 0'); setTimeout(() => console.log('FAIL no-window'), 100)`
  const direct = await start(script, { dialogOnly: true, docName: '보장분석표' })
  await later(600)
  assert.equal(await readFile(direct.targetPath, 'utf8'), '1')
  assert.match(direct.auto.failure(), /보장분석표 창이 뜨지 않았습니다/)
  await direct.auto.finish()
  const consent = await start(script)
  await later(600)
  assert.equal(await readFile(consent.targetPath, 'utf8'), '')
  assert.match(consent.auto.failure(), /동의서 창이 뜨지 않았습니다/)
  await consent.auto.finish()
})

test('자동 저장 — 도중에 실패하면 이유를 알려 주고(직접 저장 안내용), 저장됐지만 창이 남으면 구분한다', async () => {
  const failed = await start(`console.log('READY 1'); setTimeout(() => console.log('FAIL no-dialog'), 100)`)
  await later(600)
  assert.match(failed.auto.failure(), /\[저장\] 창이 열리지 않았습니다/)
  assert.equal(await failed.auto.finish(), false)

  const noPdf = await start(`console.log('READY 0'); setTimeout(() => console.log('FAIL not-pdf [\\\\uc5d1\\\\uc140(*.xls)] 1: a; '), 100)`)
  await later(600)
  assert.match(noPdf.auto.failure(), /PDF 형식을 고르지 못했습니다/)
  assert.match(noPdf.text(), /저장 창의 목록: \[엑셀\(\*\.xls\)\] 1: a;/, '다음에 맞출 수 있게 형식 목록을 남긴다')

  const crashed = await start(`console.log('READY 0'); setTimeout(() => process.exit(9), 100)`)
  await later(600)
  assert.match(crashed.auto.failure(), /멈췄습니다/)

  const open = await start(`console.log('READY 0'); console.log('SAVED open')`)
  assert.equal(await open.auto.finish(), false)
  assert.equal(open.auto.failure(), null)
})

test('자동 저장 — 창이 아예 안 뜬 것과 도중에 막힌 것을 구분한다', async () => {
  for (const [code, never] of [['no-window', true], ['no-dialog', false]]) {
    const { auto } = await start(`console.log('READY 0');setTimeout(()=>console.log('FAIL ${code}'),200)`)
    for (let i = 0; i < 40 && !auto.failure(); i += 1) await later(50)
    assert.equal(auto.neverOpened(), never, code)
    await auto.finish()
  }
})

test('자동 저장 — 켜지지 않으면 null 을 돌려줘 직접 저장으로 넘어간다', async () => {
  const compile = await start(`console.log('FAIL compile')`)
  assert.equal(compile.auto, null)
  assert.match(compile.text(), /직접 저장으로 진행/)

  const silent = await start(`setTimeout(() => {}, 60000)`, { readyTimeoutMs: 400 })
  assert.equal(silent.auto, null)

  const missing = await start('', { command: { file: join(tmpdir(), '없는-프로그램.exe'), args: [] } })
  assert.equal(missing.auto, null)

  const noScript = await start('', { command: undefined, scriptPath: join(tmpdir(), '없는-도구.ps1') })
  assert.equal(noScript.auto, null)
  assert.match(noScript.text(), /직접 저장으로 진행/)

  const mac = await start(`console.log('READY 0')`, { platform: 'darwin' })
  assert.equal(mac.auto, null)
  assert.equal(mac.text(), '')
})

test('자동 저장 — 사람이 먼저 저장해도 도구를 남기지 않는다', async () => {
  const { auto, targetPath } = await start(`
    console.log('READY 0'); setInterval(() => require('fs').writeFileSync(process.env.SJ_OZ_PATH, String(Date.now())), 50)`)
  const began = Date.now()
  await auto.finish()
  assert.ok(Date.now() - began < 3000)
  await later(300)
  const last = await readFile(targetPath, 'utf8')
  await later(300)
  assert.equal(await readFile(targetPath, 'utf8'), last, '끝낸 뒤에는 도구가 더 움직이지 않는다')
})

test('자동 저장 도구 파일 — 영문만 쓰고(윈도우 글자 깨짐 방지), 모든 실패 이유에 한국어 안내가 있다', async () => {
  const path = join(worker, 'scripts/oz-save.ps1')
  assert.ok(existsSync(path))
  const text = await readFile(path, 'utf8')
  assert.equal(/[^\x00-\x7f]/.test(text), false)
  const codes = new Set([...text.matchAll(/FAIL ([a-z-]+)/g)].map((m) => m[1]))
  assert.ok(codes.size >= 9)
  for (const code of codes) if (code !== 'settings') assert.doesNotMatch(describeOzFailure(code), /멈췄습니다/, code)
})

test('자동 저장 연결 — [출력]을 누르기 전에 켜고, KB_AUTO_SAVE_PDF=false 로 끌 수 있다', async () => {
  const src = await readFile(join(worker, 'src/kbRunner.ts'), 'utf8')
  const started = src.indexOf('await startOzAutoSave(')
  assert.ok(started > 0 && started < src.indexOf('await clickWhenLoaded(dlBtn.locator'))
  assert.match(src, /dlStep\.manualSave && config\.autoSavePdf/)

  const on = loadConfig({}, { baseDir: worker })
  assert.equal(on.autoSavePdf, true)
  assert.match(describeConfig(on), /동의서자동저장=ON/)
  assert.equal(on.dryRun, true, '시험 모드 기본값은 그대로다')
  assert.equal(loadConfig({ KB_AUTO_SAVE_PDF: 'false' }, { baseDir: worker }).autoSavePdf, false)
})

test('쪽이 모자란 동의서 PDF 는 거절한다 — 서명·체크가 빠진 동의서를 만들지 않는다', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([595.28, 841.89])
  const fontPath = join(root, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf')
  await assert.rejects(async () => stampConsentPdf(await doc.save(), { fontPath }), /1쪽뿐입니다\(3쪽 필요\)/)
})
