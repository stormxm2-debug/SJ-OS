import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/commercial/leadService.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-lm-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

test('DB 메모를 항목별로 나눈다 (값 안의 / 는 유지)', () => {
  const rows = m.parseLeadMemo('날짜: 12월 02일 / 상품: 고령 / 시/도: 전남 / 구군/동읍면: 화순군 / 나이: 1957-01-27 / 성별: 여 / 메모: 한천면 가천길105 / 본인점검/보험료:20만원')
  const byLabel = Object.fromEntries(rows.map((r) => [r.label, r.value]))
  assert.equal(byLabel['날짜'], '12월 02일')
  assert.equal(byLabel['시/도'], '전남')
  assert.equal(byLabel['구군/동읍면'], '화순군')
  assert.equal(byLabel['메모'], '한천면 가천길105')
  assert.equal(byLabel['본인점검/보험료'], '20만원')
})

test('형식이 아닌 메모는 한 덩어리', () => {
  assert.deepEqual(m.parseLeadMemo('서울 강남구 역삼동'), [{ label: null, value: '서울 강남구 역삼동' }])
  assert.deepEqual(m.parseLeadMemo(''), [])
})

test('나이·주민번호: 원문 주민번호 그대로, 없으면 생년월일+성별로 앞자리', () => {
  const today = new Date()
  const a = m.leadPersonInfo(m.parseLeadMemo('나이: 1960-06-14 / 성별: 남'))
  assert.equal(a.rrn, null)
  assert.equal(a.rrnFront, '600614-1')
  assert.equal(a.age, m.koreanAge(new Date(1960, 5, 14), today))
  const b = m.leadPersonInfo(m.parseLeadMemo('주민번호: 650922-2123456 / 성별: 여'))
  assert.equal(b.rrn, '650922-2123456')
  assert.equal(b.rrnFront, null)
  assert.equal(b.age, m.koreanAge(new Date(1965, 8, 22), today))
  const c = m.leadPersonInfo(m.parseLeadMemo('나이: 9/22/65 / 성별: 남'))
  assert.equal(c.rrnFront, '650922-1')
  const d = m.leadPersonInfo(m.parseLeadMemo('나이: 1957-01-27 / 성별: 여'))
  assert.equal(d.rrnFront, '570127-2')
})

test('만 나이: 생일 전이면 한 살 적게', () => {
  assert.equal(m.koreanAge(new Date(1960, 5, 14), new Date(2026, 5, 13)), 65)
  assert.equal(m.koreanAge(new Date(1960, 5, 14), new Date(2026, 5, 14)), 66)
})

test('주소 칸: 시/도 + 구군 + 메모 속 주소 조각, 메모엔 나머지만', () => {
  const f = m.leadFields('날짜: 12월 03일 / 상품: 고령 / 시/도: 광주 / 구군/동읍면: 남구 / 나이: 1957-08-17 / 성별: 여 / 메모: 송하동 광주대학교 인근/본인점검/보험료:20만원대/오후통화희망/평일방문희망')
  const by = Object.fromEntries(f.map((r) => [r.label, r.value]))
  assert.equal(by['주소'], '광주 남구 송하동 광주대학교 인근')
  assert.equal(by['메모'], '본인점검')
  assert.equal(by['보험료'], '20만원대')
  assert.equal(by['통화 시간'], '오후통화')
  assert.equal(by['방문 시간'], '평일방문')
  assert.equal(f.findIndex((r) => r.label === '주소'), f.findIndex((r) => r.label === '구군/동읍면') + 1)
})

test('주소 칸: 메모 주소가 번지 형태여도 찾는다', () => {
  const f = m.leadFields('시/도: 광주 / 구군/동읍면: 서구 / 메모: 쌍촌동 용산아파트 인근 / 본인점검/보험료: 20만원대')
  const by = Object.fromEntries(f.map((r) => [r.label, r.value]))
  assert.equal(by['주소'], '광주 서구 쌍촌동 용산아파트 인근')
})

test('보험료·통화·방문 칸 (괄호·상시 표현)', () => {
  const by = Object.fromEntries(m.leadFields('시/도: 전남 / 구군/동읍면: 목포시 / 메모: 수문로 20번길 7-32/본인점검/보험료20만원(본인)/상시통화/상시방문').map((r) => [r.label, r.value]))
  assert.equal(by['보험료'], '20만원(본인)')
  assert.equal(by['통화 시간'], '상시통화')
  assert.equal(by['방문 시간'], '상시방문')
  assert.equal(by['주소'], '전남 목포시 수문로 20번길 7-32')
  assert.equal(by['메모'], '본인점검')
})
