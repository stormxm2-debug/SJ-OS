// 보험사 이름 맞추기 — 증권에 적힌 이름이 달라도 같은 회사를 찾고, 생명/손해는 섞지 않는다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const out = await build({ entryPoints: ['src/renderer/src/services/commercial/insurerContact.ts'], bundle: true, format: 'esm', write: false, platform: 'node' })
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)
const names = ['삼성화재', '메리츠화재', 'DB손해보험', '현대해상', '삼성생명', '신한라이프', 'KB손해보험']

test('이름이 조금 달라도 같은 회사를 찾는다', () => {
  assert.equal(m.matchInsurerIndex('삼성화재해상보험(주)', names), 0)
  assert.equal(m.matchInsurerIndex('메리츠화재', names), 1)
  assert.equal(m.matchInsurerIndex('DB 손해보험', names), 2)
  assert.equal(m.matchInsurerIndex('현대해상화재보험', names), 3)
  assert.equal(m.matchInsurerIndex('삼성생명보험', names), 4)
  assert.equal(m.matchInsurerIndex('KB손보', names), 6)
})

test('생명/손해는 섞지 않고, 모르는 회사는 -1', () => {
  assert.equal(m.matchInsurerIndex('삼성생명', ['삼성화재']), -1)
  assert.equal(m.matchInsurerIndex('가상보험', names), -1)
  assert.equal(m.matchInsurerIndex('', names), -1)
  assert.equal(m.matchInsurerIndex(null, names), -1)
})
