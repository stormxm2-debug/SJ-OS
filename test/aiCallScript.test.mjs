// AI 전화 상담 일정 잡기 — 거절은 한 번만 다시 권하고, 연락 거부는 바로 끝내고, 상품 얘기는 하지 않는다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const out = await build({ entryPoints: ['src/renderer/src/services/commercial/aiCallScript.ts'], bundle: true, format: 'esm', write: false, platform: 'node' })
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)

// 2026-12-21 = 월요일
const today = new Date(2026, 11, 21)
const ctx = { today, customerName: '김민준', fcName: '박지현', brandName: 'SJ INVEST', objections: [] }
const run = (lines) => {
  let s = m.initialCall()
  const replies = []
  for (const l of lines) {
    const r = m.nextTurn(s, l, ctx)
    s = r.state
    replies.push(r.reply)
  }
  return { s, replies }
}

test('첫마디에 AI 안내원·녹음을 밝힌다', () => {
  const t = m.openingLine(ctx)
  assert.match(t, /AI 안내원/)
  assert.match(t, /녹음/)
  assert.match(t, /김민준 고객님/)
})

test('날짜·시간 알아듣기', () => {
  assert.deepEqual(m.parseWhen('내일 오후 2시', today), { date: '2026-12-22', time: '14:00' })
  assert.deepEqual(m.parseWhen('목요일 3시 반이요', today), { date: '2026-12-24', time: '15:30' })
  assert.deepEqual(m.parseWhen('다음 주 화요일 오전 10시', today), { date: '2026-12-29', time: '10:00' })
  assert.deepEqual(m.parseWhen('1월 5일 저녁 7시', today), { date: '2027-01-05', time: '19:00' })
  assert.deepEqual(m.parseWhen('오후가 좋아요', today), { part: 'pm' })
  assert.deepEqual(m.parseWhen('월요일', today), { date: '2026-12-28' }) // 오늘이 월요일이면 다음 월요일
})

test('바로 시간을 말하면 확인 후 예약', () => {
  const { s, replies } = run(['목요일 오후 2시요', '네'])
  assert.equal(s.outcome, 'booked')
  assert.equal(s.when.date, '2026-12-24')
  assert.equal(s.when.time, '14:00')
  assert.match(replies[0], /12\/24\(목\) 오후 2시/)
})

test('날짜만 말하면 시간을 묻고, 이어서 예약', () => {
  const { s, replies } = run(['내일이요', '4시', '좋아요'])
  assert.match(replies[0], /몇 시/)
  assert.equal(s.outcome, 'booked')
  assert.equal(s.when.time, '16:00')
})

test('첫 거절이면 한 번 다시 권하고, 그 뒤 예약될 수 있다', () => {
  const { s, replies } = run(['보험 많아서 안 할래요', '그럼 금요일 오후 3시', '네'])
  assert.match(replies[0], /겹치거나 빈 곳/)
  assert.equal(s.rebutted, 1)
  assert.equal(s.outcome, 'booked')
})

test('두 번째 거절이면 정중히 끝낸다 (더 권하지 않음)', () => {
  const { s, replies } = run(['관심 없어요', '그래도 안 해요'])
  assert.equal(s.outcome, 'refused')
  assert.equal(s.phase, 'done')
  assert.match(replies[1], /연락드리지 않겠습니다/)
  // 끝난 뒤에는 더 말하지 않는다
  assert.equal(m.nextTurn(s, '아니 잠깐만요', ctx).reply, '')
})

test('연락 거부는 첫 번째라도 바로 끝낸다', () => {
  const { s } = run(['전화하지 마세요'])
  assert.equal(s.outcome, 'do-not-call')
  assert.equal(s.rebutted, 0)
})

test('상품·보험료 질문에는 답하지 않고 일정으로 돌린다', () => {
  const { s, replies } = run(['보험료 얼마예요?'])
  assert.equal(s.phase, 'ask')
  assert.match(replies[0], /설계사가 직접/)
  assert.doesNotMatch(replies[0], /\d+원/)
})

test('지금 운전 중이면 다시 전화', () => {
  const { s } = run(['지금 운전 중이에요'])
  assert.equal(s.outcome, 'recall')
})

test('세 번 못 알아들으면 다시 전화로 넘긴다', () => {
  const { s } = run(['음', '어', '흠'])
  assert.equal(s.outcome, 'recall')
})

test('거절 대응 RP 목록에 비슷한 멘트가 있으면 그 답을 쓴다', () => {
  const objections = [{ objection: '보험료가 너무 부담돼서요.', answer: '그 부담을 줄이려고 분석을 해 드리는 거예요.' }]
  assert.equal(m.rebuttalFor('보험료가 부담돼요', objections), '그 부담을 줄이려고 분석을 해 드리는 거예요.')
})

test('보험료 얘기가 섞인 거절도 거절로 본다', () => {
  const { s } = run(['보험료 부담돼서 안 할래요'])
  assert.equal(s.rebutted, 1)
})
