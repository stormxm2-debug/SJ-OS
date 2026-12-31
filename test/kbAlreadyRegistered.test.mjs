/** 이미 등록된 고객을 다시 저장했을 때의 KB 답 — 실행: node --test test/kbAlreadyRegistered.test.mjs */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const file = join(await mkdtemp(join(tmpdir(), 'sj-already-')), 'runner.mjs')
const out = await build({
  entryPoints: [join(root, 'workers/kb-automation/src/kbRunner.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [{ name: 'stub', setup: (b) => (b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'pw', namespace: 's' })), b.onLoad({ filter: /.*/, namespace: 's' }, () => ({ contents: 'export const chromium = {}' }))) }]
})
await writeFile(file, out.outputFiles[0].text)
const { isAlreadyRegisteredMessage, isCustomerUpdatedMessage } = await import(pathToFileURL(file).href)

test('고칠 것이 없다는 답만 이미 등록된 것으로 본다', () => {
  for (const t of ['수정된 정보가 없습니다.', '변경된 내용이 없습니다']) assert.equal(isAlreadyRegisteredMessage(t), true, t)
  for (const t of ['등록된 정보가 없습니다.', '저장하지 못했습니다.', '수정된 정보를 저장할 수 없습니다.', '직업을 입력하세요']) assert.equal(isAlreadyRegisteredMessage(t), false, t)
})

test('기존 고객의 정보를 바꿨다는 답을 알아본다', () => {
  for (const t of ['주소정보를 변경하였습니다. 우편물 수령처를 다시 한 번 확인하시기 바랍니다. 확인', '고객정보가 수정되었습니다.']) assert.equal(isCustomerUpdatedMessage(t), true, t)
  for (const t of ['주소정보를 변경하시겠습니까?', '주소정보를 변경하지 못했습니다.', '우편물 수령처를 확인하시기 바랍니다.', '변경된 정보가 없습니다.']) assert.equal(isCustomerUpdatedMessage(t), false, t)
})
