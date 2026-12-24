/**
 * 보장·심사 허브 공용 제안서 저장소(proposalWorkspaceStore) 단위 테스트.
 *  - 메모리 전용: localStorage·sessionStorage·DB 저장 코드가 없다(제안서 PDF = 고객 정보 포함 가능).
 *  - 세 화면(보장분석표 · 제안서 담보 합산 · 최저가 복합설계)이 같은 File[] 스냅샷을 공유한다.
 *  - 같은 파일(이름·크기·수정시각)은 중복 추가하지 않는다.
 *  - 삭제 · 전체 초기화 · 구독 알림.
 * 실행: node --test test/proposalWorkspaceStore.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const entry = resolve(root, 'src/renderer/src/services/commercial/proposalWorkspaceStore.ts')
const bundled = await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  }
})
const dir = await mkdtemp(join(tmpdir(), 'sj-proposal-workspace-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(pathToFileURL(file).href)

const pdf = (name, size = 1000, lastModified = 1) => ({ name, size, lastModified, type: 'application/pdf' })
const xlsx = (name) => ({ name, size: 2000, lastModified: 1, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })

test.beforeEach(() => {
  mod.clearProposalFiles()
})

test('저장소는 메모리 전용 — localStorage·sessionStorage·indexedDB 를 쓰지 않는다', async () => {
  const src = await readFile(entry, 'utf8')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.ok(!/localStorage|sessionStorage|indexedDB|supabase/i.test(code), '영속 저장 소스가 없어야 한다')
})

test('초기 상태는 비어 있고, 추가한 제안서 PDF 를 공용 스냅샷으로 공유한다', () => {
  assert.deepEqual(mod.getProposalFiles(), [])
  const a = pdf('KB 제안서.pdf')
  const b = pdf('삼성 제안서.pdf', 2048, 2)
  const r = mod.addProposalFiles([a, b], '보장분석표')
  assert.equal(r.added, 2)
  assert.equal(r.skipped, 0)
  const snapshot = mod.getProposalFiles()
  assert.equal(snapshot.length, 2)
  assert.equal(snapshot[0].file, a)
  assert.equal(snapshot[0].source, '보장분석표')
  assert.equal(snapshot[1].file, b)
  // 변경 전까지 같은 배열 참조(useSyncExternalStore 스냅샷 안정성)
  assert.equal(mod.getProposalFiles(), snapshot)
})

test('같은 파일(이름·크기·수정시각)은 중복 추가하지 않는다', () => {
  const a = pdf('제안서.pdf', 1000, 10)
  assert.equal(mod.addProposalFiles([a]).added, 1)
  const again = mod.addProposalFiles([pdf('제안서.pdf', 1000, 10), pdf('제안서.pdf', 1000, 11), pdf('제안서.pdf', 1001, 10)])
  assert.equal(again.added, 2) // 크기·수정시각이 다르면 다른 파일
  assert.equal(again.skipped, 1)
  assert.equal(mod.getProposalFiles().length, 3)
})

test('PDF 가 아닌 파일(제안서 엑셀 등)은 저장소에 넣지 않는다', () => {
  const r = mod.addProposalFiles([xlsx('제안서.xlsx'), pdf('제안서.PDF', 500)])
  assert.equal(r.added, 1)
  assert.equal(mod.getProposalFiles().length, 1)
  assert.equal(mod.getProposalFiles()[0].file.name, '제안서.PDF')
})

test('삭제 · 전체 초기화 · 구독 알림', () => {
  let calls = 0
  const unsub = mod.subscribeProposalFiles(() => {
    calls += 1
  })
  mod.addProposalFiles([pdf('a.pdf'), pdf('b.pdf')])
  assert.equal(calls, 1)
  // 중복 추가는 변화 없음 → 알림 없음
  mod.addProposalFiles([pdf('a.pdf')])
  assert.equal(calls, 1)
  const first = mod.getProposalFiles()[0]
  mod.removeProposalFile(first.id)
  assert.equal(calls, 2)
  assert.equal(mod.getProposalFiles().length, 1)
  // 없는 id 삭제는 무시
  mod.removeProposalFile('nope')
  assert.equal(calls, 2)
  mod.clearProposalFiles()
  assert.equal(calls, 3)
  assert.deepEqual(mod.getProposalFiles(), [])
  mod.clearProposalFiles() // 이미 비었으면 알림 없음
  assert.equal(calls, 3)
  unsub()
  mod.addProposalFiles([pdf('c.pdf')])
  assert.equal(calls, 3)
})

test('손상된 입력(배열 아님·null 항목)도 안전하게 무시한다', () => {
  assert.deepEqual(mod.addProposalFiles(null), { added: 0, skipped: 0 })
  assert.deepEqual(mod.addProposalFiles([null, undefined, {}]), { added: 0, skipped: 0 })
  assert.equal(mod.getProposalFiles().length, 0)
})
