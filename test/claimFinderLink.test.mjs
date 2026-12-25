/**
 * 건강기록 → ① 보험금 발굴 고객 연결(customerForHealthRecord) 단위 테스트.
 * 잘못 연결하면 다른 고객의 진료로 분석하게 되므로 '확실할 때만 고른다'를 고정한다.
 * 실행: node --test test/claimFinderLink.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  entryPoints: [resolve(root, 'src/renderer/src/services/health-record/claimFinderLink.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-link-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const { customerForHealthRecord } = await import(pathToFileURL(file).href)

const customers = [
  { id: 'A', name: '가고객' },
  { id: 'B', name: '나고객' },
  { id: 'C1', name: '김동명' },
  { id: 'C2', name: '김동명' }
]

test('기록에 연결된 고객 id 가 내 고객 목록에 있으면 그것', () => {
  const c = customerForHealthRecord({ customerId: 'B', customerName: '이름달라도' }, customers)
  assert.equal(c?.id, 'B')
})

test('이름만 있는 기록(하이픈 링크·이름으로 조회)은 같은 이름이 딱 1명일 때만 고객으로 고른다', () => {
  const c = customerForHealthRecord({ customerId: null, customerName: '가고객' }, customers)
  assert.equal(c?.id, 'A')
  // 공백 정리
  assert.equal(customerForHealthRecord({ customerName: '  가고객 ' }, customers)?.id, 'A')
})

test('동명이인·목록에 없는 이름·이름 없음은 null (다른 고객에 붙이지 않는다)', () => {
  assert.equal(customerForHealthRecord({ customerId: null, customerName: '김동명' }, customers), null)
  assert.equal(customerForHealthRecord({ customerId: null, customerName: '박모름' }, customers), null)
  assert.equal(customerForHealthRecord({ customerId: null, customerName: '' }, customers), null)
  assert.equal(customerForHealthRecord(null, customers), null)
  assert.equal(customerForHealthRecord({ customerName: '가고객' }, null), null)
})

test('id 가 내 목록에 없지만 이름이 유일하게 맞으면 이름으로 찾는다', () => {
  const c = customerForHealthRecord({ customerId: '남의id', customerName: '나고객' }, customers)
  assert.equal(c?.id, 'B')
})
