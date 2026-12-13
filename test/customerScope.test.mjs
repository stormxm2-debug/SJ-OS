import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const output = await build({ entryPoints: ['src/renderer/src/services/commercial/customerScope.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-scope-')), file = join(dir, 'module.mjs')
await writeFile(file, output.outputFiles[0].text)
const mod = await import(pathToFileURL(file).href)

test('범위를 안 주면 기본 범위를 따른다 (대표의 직원 모드 = 내 고객만)', () => {
  assert.equal(mod.resolveMineOnly(undefined, true), true)
  assert.equal(mod.resolveMineOnly(undefined, false), false)
})
test('호출부가 범위를 명시하면 그 값이 우선한다', () => {
  assert.equal(mod.resolveMineOnly(false, true), false, '대표 모드 고객 화면은 전체')
  assert.equal(mod.resolveMineOnly(true, false), true)
})
test('기본 범위는 셸이 맞춘 값을 그대로 돌려준다', () => {
  mod.setCustomerOwnOnlyDefault(true)
  assert.equal(mod.customerOwnOnlyDefault(), true)
  mod.setCustomerOwnOnlyDefault(false)
  assert.equal(mod.customerOwnOnlyDefault(), false)
})
