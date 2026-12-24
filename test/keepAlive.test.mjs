import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function load(src) {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-keepalive-')), file = join(dir, 'module.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}
const mod = await load('src/renderer/src/navigation/keepAlive.ts')

test('작업 화면만 유지 대상이다', () => {
  assert.equal(mod.isKeepAliveRoute('insurance-analysis'), true)
  assert.equal(mod.isKeepAliveRoute('coverage-before-after'), true)
  assert.equal(mod.isKeepAliveRoute('staff-home'), false)
  assert.equal(mod.isKeepAliveRoute('attendance'), false)
})

test('숨김 해제된 보장·심사 화면도 작업 화면 유지 대상 (2026-12-23 PR 1)', () => {
  for (const k of ['pre-underwriting', 'disease-exceptions', 'coverage-analysis']) {
    assert.equal(mod.isKeepAliveRoute(k), true, k)
  }
})

test('③ 청구서 작성(claim-form)도 독립 화면으로 작업 화면 유지 대상 (2026-12-23 PR 3)', () => {
  assert.equal(mod.isKeepAliveRoute('claim-form'), true)
  assert.equal(mod.isKeepAliveRoute('claim-finder'), true)
  assert.equal(mod.isKeepAliveRoute('claim-assistant'), true)
  assert.equal(mod.isKeepAliveRoute('fc-tools'), true)
})

test('방금 연 화면이 맨 앞으로 오고 중복되지 않는다', () => {
  const a = { key: 'a' }, b = { key: 'b' }
  assert.deepEqual(mod.touchKept([a, b], { key: 'b' }).map((k) => k.key), ['b', 'a'])
})

test('상한을 넘으면 가장 오래 안 본 화면부터 닫는다', () => {
  const kept = ['d', 'c', 'b', 'a'].map((key) => ({ key }))
  assert.deepEqual(mod.touchKept(kept, { key: 'e' }, 4).map((k) => k.key), ['e', 'd', 'c', 'b'])
})
