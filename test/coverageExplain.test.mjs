// 담보 설명 창 — 장점은 크게, 단점은 꼭 필요한 것만(최대 2줄).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const out = await build({ entryPoints: ['src/renderer/src/services/commercial/coverageExplain.ts'], bundle: true, format: 'esm', write: false, platform: 'node' })
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)

test('늘어난 담보 — 늘어난 금액과 배수를 크게, 단점 없음', () => {
  const e = m.explainCoverage({ group: '암 진단비', before: 3000, after: 8000 })
  assert.equal(e.kind, 'up')
  assert.equal(e.big, '+5,000만원')
  assert.equal(e.bigNote, '더 받습니다 (2.7배)')
  assert.equal(e.pros[0].title, '보장이 2.7배로')
  assert.equal(e.pros[1].title, '어디에 써도 되는 돈')
  assert.deepEqual(e.cons, [])
})

test('새로 생김 / 줄어듦 / 없어짐 / 그대로', () => {
  assert.equal(m.explainCoverage({ group: '입원비', before: null, after: 5 }).kind, 'new')
  const down = m.explainCoverage({ group: '사망', before: 20000, after: 5000 })
  assert.equal(down.kind, 'down')
  assert.deepEqual(down.cons, ['1억 5,000만원 줄어듭니다 (2억원 → 5,000만원).'])
  assert.equal(m.explainCoverage({ group: '사망', before: 5000, after: null }).kind, 'gone')
  assert.equal(m.explainCoverage({ group: '사망', before: 5000, after: 5000 }).kind, 'same')
})

test('실비 칸 글자에서 세대·가입일을 읽는다', () => {
  assert.deepEqual(m.readSilson('2세대 · 2015.03.02 가입'), { gen: 2, date: '2015-03-02' })
  assert.deepEqual(m.readSilson('4세대'), { gen: 4, date: null })
  assert.deepEqual(m.readSilson('가입'), { gen: null, date: null })
})

test('실비 2세대 → 5세대 — 장점 여러 개, 단점은 2줄까지', () => {
  const e = m.explainSilsonSwitch({ gen: 2, date: '2015-03-02' }, { gen: 5 })
  assert.equal(e.kind, 'silson')
  assert.match(e.headline, /5세대로 바꾸면/)
  const titles = e.pros.map((p) => p.title)
  assert.ok(titles.includes('보험료 부담이 줄어듭니다'))
  assert.ok(titles.includes('큰 병 비급여 연 5,000만원'))
  assert.ok(titles.includes('임신·출산 새로 보장'))
  assert.ok(titles.includes('2030년엔 어차피 바뀝니다'))
  assert.equal(e.cons.length, 2)
  assert.match(e.cons[0], /비중증 비급여/)
  assert.match(e.cons[1], /다시 가입할 수 없습니다/)
})

test('실비 — 2013.4 이전 2세대는 재가입 문구 없음, 같은 세대는 단점 없음', () => {
  const e = m.explainSilsonSwitch({ gen: 2, date: '2011-05-01' }, { gen: 5 })
  assert.ok(!e.pros.some((p) => /어차피/.test(p.title)))
  assert.deepEqual(m.explainSilsonSwitch({ gen: 5, date: null }, { gen: 5 }).cons, [])
})
