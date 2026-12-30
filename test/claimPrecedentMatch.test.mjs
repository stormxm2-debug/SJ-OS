/**
 * 판례·분쟁조정 — 이번 청구와 관련된 승인 판례만 고르기.
 * 실행: node --test test/claimPrecedentMatch.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const out = await build({ entryPoints: ['src/renderer/src/services/insurance-claim/claimPrecedentMatch.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-prec-'))
const file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(pathToFileURL(file).href)

const p = (id, keywords, extra = {}) => ({ id, issue: '쟁점', title: id, sourceType: '판례', caseNo: null, decidedAt: null, summary: '', holding: '', favorable: true, keywords, sourceUrl: null, status: 'approved', origin: 'seed', verified: true, ...extra })

test('승인된 판례 중 키워드가 맞는 것만, 많이 맞는 순으로', () => {
  const list = [
    p('thyroid', ['갑상선암', '림프절 전이', '일반암진단비']),
    p('rehab', ['요양병원', '입원일당']),
    p('pending', ['갑상선암'], { status: 'pending' }),
    p('rejected', ['갑상선암'], { status: 'rejected' }),
    p('thyroid-unfav', ['갑상선암'], { favorable: false })
  ]
  const got = m.matchPrecedents(list, ['진단서', '갑상선암(C73) 림프절전이', '일반암진단비'], 5).map((x) => x.id)
  assert.deepEqual(got, ['thyroid', 'thyroid-unfav'])
  assert.deepEqual(m.matchPrecedents(list, [], 5), [])
  assert.deepEqual(m.matchPrecedents(list, ['골절 진단'], 5), [])
})

test('같은 점수면 고객에게 유리한 것 → 원문 확인된 것 먼저, 개수 제한', () => {
  const list = [p('a', ['수술'], { favorable: false }), p('b', ['수술'], { verified: false }), p('c', ['수술'])]
  assert.deepEqual(m.matchPrecedents(list, ['담낭 수술'], 2).map((x) => x.id), ['c', 'b'])
  const prompt = m.precedentForPrompt(p('x', ['수술'], { caseNo: '대법원 2019다1', holding: '지급' }))
  assert.equal(prompt.caseNo, '대법원 2019다1')
  assert.equal(prompt.favorable, true)
})
