/** 막힌 화면 보고에 고객 정보가 남지 않는지. 실행: node --test test/kbScreenReport.test.mjs */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-kb-report-'))
const out = await build({ entryPoints: [join(root, 'workers/kb-automation/src/screenReport.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
await writeFile(join(dir, 'm.mjs'), out.outputFiles[0].text)
const { maskShape } = await import(pathToFileURL(join(dir, 'm.mjs')).href)

test('화면 안내말만 남기고 이름·주소·번호는 가린다', () => {
  assert.equal(maskShape('검색 결과가 없습니다.'), '검색 결과가 없습니다.')
  assert.equal(maskShape('가나다'), 'ㅁㅁㅁ')
  assert.equal(maskShape('010-2222-3333'), '999-9999-9999')
  assert.equal(maskShape('57501 전라남도 구름군 새싹9길 9 (햇살맨션)', '새싹9길'), '99999 ㅁㅁㅁㅁ ㅁㅁㅁ ★ 9 (ㅁㅁㅁㅁ)')
  assert.equal(maskShape('hong@test.com'), 'ㅁㅁㅁㅁ@ㅁㅁㅁㅁ.ㅁㅁㅁ')
})

test('KB 직업에 없는 이름은 짧은 말로 후보를 찾는다', async () => {
  const b = await build({ entryPoints: [join(root, 'workers/kb-automation/src/kbAddressJob.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
  await writeFile(join(dir, 'j.mjs'), b.outputFiles[0].text)
  const { jobSearchWords } = await import(pathToFileURL(join(dir, 'j.mjs')).href)
  assert.deepEqual(jobSearchWords('생산직'), ['생산', '제조'])
  assert.deepEqual(jobSearchWords('의사'), [])
  assert.deepEqual(jobSearchWords('식품 생산직'), ['식품', '생산', '제조'])
})
