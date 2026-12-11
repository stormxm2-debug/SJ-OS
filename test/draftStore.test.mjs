import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function load(src) {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
  const dir = await mkdtemp(join(tmpdir(), 'sj-draft-')), file = join(dir, 'module.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}
const mod = await load('src/renderer/src/services/draft/draftStore.ts')
const now = 1_800_000_000_000
const env = (o) => JSON.stringify({ owner: 'u1', at: now, data: { a: 1 }, ...o })

test('같은 계정·기한 안이면 초안을 돌려준다', () => {
  assert.deepEqual(mod.readEnvelope(env({}), 'u1', now + 1000), { a: 1 })
})
test('다른 계정이면 돌려주지 않는다', () => {
  assert.equal(mod.readEnvelope(env({}), 'u2', now + 1000), null)
  assert.equal(mod.readEnvelope(env({}), '', now + 1000), null)
})
test('12시간이 지나면 버린다', () => {
  assert.equal(mod.readEnvelope(env({}), 'u1', now + mod.DRAFT_TTL_MS + 1), null)
  assert.deepEqual(mod.readEnvelope(env({}), 'u1', now + mod.DRAFT_TTL_MS - 1), { a: 1 })
})
test('깨진 값·빈 값은 null', () => {
  assert.equal(mod.readEnvelope('{oops', 'u1', now), null)
  assert.equal(mod.readEnvelope(null, 'u1', now), null)
})
