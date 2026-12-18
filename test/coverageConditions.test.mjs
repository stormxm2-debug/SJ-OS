/**
 * 가입제안서 담보 조건 읽기(약관 비교 1단계) 테스트.
 * 적혀 있는 조건만 읽고, 없는 건 추측하지 않는다.
 *
 * 실행: node --test test/coverageConditions.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function load() {
  const out = await build({ entryPoints: ['src/renderer/src/services/commercial/coverageConditions.ts'], bundle: true, format: 'esm', write: false, platform: 'node' })
  const dir = await mkdtemp(join(tmpdir(), 'cond-'))
  const file = join(dir, 'm.mjs')
  await writeFile(file, out.outputFiles[0].text)
  return import(file)
}
const m = await load()

test('갱신형·갱신 주기', () => {
  const c = m.readConditions('암진단비(20년갱신형)', '20년/20년')
  assert.equal(c.renewal, 'renew')
  assert.equal(c.renewYears, 20)
  assert.deepEqual(m.conditionChips(c).slice(0, 1), ['20년 갱신형'])
})

test('비갱신 표기는 갱신형으로 오인하지 않는다', () => {
  assert.equal(m.readConditions('뇌혈관질환진단비(비갱신형)', '20년납 100세만기').renewal, 'nonrenew')
})

test('세만기면 비갱신, 납기·만기 읽기', () => {
  const c = m.readConditions('허혈성심장질환진단비', '20년납/100세')
  assert.equal(c.renewal, 'nonrenew')
  assert.equal(c.payTerm, '20년납')
  assert.equal(c.maturity, '100세만기')
})

test('아무 표기도 없으면 모두 비워 둔다', () => {
  const c = m.readConditions('질병수술비', '')
  assert.equal(c.renewal, null)
  assert.equal(c.maturity, null)
  assert.deepEqual(m.conditionChips(c), [])
})

test('감액·지급 횟수·간편형', () => {
  const c = m.readConditions('유사암진단비(1년미만50%감액)(최초1회한)', '')
  assert.equal(c.reduction, '1년 50% 감액')
  assert.equal(c.payout, '최초 1회')
  assert.equal(m.readConditions('암진단비(감액없음)', '').noReduction, true)
  assert.equal(m.readConditions('간편 3.5.5 암진단비', '').simplified, true)
})

test('회사끼리 갱신형/비갱신이 다르면 아낌 문구를 막는다', () => {
  const diffs = m.conditionDiffs({
    A사: m.readConditions('암진단비(갱신형)', '20년/20년'),
    B사: m.readConditions('암진단비', '20년납/100세')
  })
  assert.ok(diffs.some((d) => d.blocksSaving && d.text.includes('갱신형')))
})

test('한쪽에만 적힌 조건은 차이로 보지 않는다', () => {
  const diffs = m.conditionDiffs({ A사: m.readConditions('암진단비(1년50%감액)', ''), B사: m.readConditions('암진단비', '') })
  assert.equal(diffs.length, 0)
})

async function loadTerms() {
  const out = await build({ entryPoints: ['src/renderer/src/services/commercial/proposalTermsText.ts'], bundle: true, format: 'esm', write: false, platform: 'node' })
  const dir = await mkdtemp(join(tmpdir(), 'terms-'))
  const file = join(dir, 'm.mjs')
  await writeFile(file, out.outputFiles[0].text)
  return import(file)
}

test('AI로 보내기 전: 담보 설명 문구 찾기와 개인정보 가리기', async () => {
  const t = await loadTerms()
  const lines = [
    '피보험자 : 홍길동 (만 45세) 010-1234-5678 800101-1234567',
    '유사암진단비 1,000만원 20년납 100세만기 1,230원',
    '[유사암진단비] 보험기간 중 유사암으로 진단확정된 경우 최초 1회에 한하여 가입금액 지급',
    '(단, 보험계약일부터 1년 미만 진단확정시 50% 지급)'
  ]
  const names = t.findPersonNames(lines)
  assert.deepEqual(names, ['홍길동'])
  const snip = t.findCoverageSnippet(lines, '유사암진단비(1년50%감액)')
  assert.ok(snip && snip.includes('진단확정'))
  const masked = t.maskPersonal(lines.join(' '), names)
  assert.ok(!masked.includes('홍길동') && !masked.includes('010-1234') && !masked.includes('1234567') && !masked.includes('45세'))
})
