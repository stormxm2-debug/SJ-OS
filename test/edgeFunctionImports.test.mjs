/**
 * 엣지 함수(supabase/functions) 상대 import 검사.
 *
 * Deno 와 `supabase functions deploy --use-api` 는 확장자 없는 상대 경로를 찾지 못한다.
 * 화면 빌드(Vite·tsc)는 그런 경로도 통과시키므로, src/shared 를 함께 쓰는 함수가
 * 배포할 때만 깨지는 일을 여기서 미리 잡는다.
 *
 * 실행: node --test test/edgeFunctionImports.test.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const functionsDir = join(root, 'supabase/functions')

const entries = readdirSync(functionsDir)
  .map((name) => join(functionsDir, name, 'index.ts'))
  .filter((file) => existsSync(file))

/** 진입 파일에서 상대 import 를 끝까지 따라가 깨진 경로를 모은다. */
function findBrokenImports(entry) {
  const seen = new Set()
  const broken = []
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
      if (!/^\.{1,2}\//.test(fileName)) continue
      const target = resolve(dirname(file), fileName)
      if (existsSync(target) && statSync(target).isFile()) queue.push(target)
      else broken.push(`${relative(root, file)} → ${fileName}`)
    }
  }
  return broken
}

test('모든 엣지 함수의 상대 import 는 확장자까지 적힌 실제 파일을 가리킨다', () => {
  assert.ok(entries.length > 0, '엣지 함수를 하나도 찾지 못했습니다')
  const broken = [...new Set(entries.flatMap(findBrokenImports))]
  assert.deepEqual(broken, [], '확장자(.ts)를 붙이거나 경로를 고치세요')
})
