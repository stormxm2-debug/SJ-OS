/**
 * KB 고객등록 주소·직업 규칙. 실행: node --test test/kbRegisterInfo.test.mjs
 * 주소는 모두 지어낸 것이다.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-kb-info-'))
const out = await build({
  stdin: {
    contents: `export * from './src/shared/insurance/kbRegisterInfo.ts'
      export * from './src/shared/insurance/registrationRegisterNote.ts'`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
await writeFile(join(dir, 'm.mjs'), out.outputFiles[0].text)
const m = await import(pathToFileURL(join(dir, 'm.mjs')).href)

test('주소를 검색어와 동·호수로 나눈다', () => {
  const cases = [
    ['서울 강남구 새싹로 152, 101동 1001호', '새싹로 152', '101동 1001호'],
    ['(06236) 서울 강남구 새싹로 152 (햇살동, 별빛아파트) 101동 1001호', '새싹로 152', '101동 1001호'],
    ['경기 구름시 달빛로12번길 34-5 3층', '달빛로12번길 34-5', '3층'],
    ['경기 구름시 달빛로 12번길 34', '달빛로 12번길 34', ''],
    ['서울 강남구 새싹로152', '새싹로 152', ''],
    ['경기 구름시 햇살동 123-4 202호', '햇살동 123-4', '202호'],
    ['경기 구름시 별빛면 노을리 산 12-3', '노을리 산 12-3', '']
  ]
  for (const [raw, road, detail] of cases) {
    const got = m.splitSearchAddress(raw)
    assert.equal(got?.road, road, raw)
    assert.equal(got.detail, detail, raw)
  }
  assert.deepEqual(m.splitSearchAddress('경기 구름시 달빛로 3').areas, ['구름시'])
  for (const raw of ['', null, '서울 강남구', '서울 강남구 새싹로', '햇살아파트 101동 1001호']) assert.equal(m.splitSearchAddress(raw), null, String(raw))
})

test('번호와 시·군·구까지 같은 주소만 같은 것으로 본다', () => {
  const want = m.splitSearchAddress('서울 강남구 새싹로 12')
  assert.equal(m.isSameSearchAddress('06001 서울특별시 강남구 새싹로 12 (햇살동)', want), true)
  assert.equal(m.isSameSearchAddress('서울특별시 강남구 새싹로 123', want), false)
  assert.equal(m.isSameSearchAddress('서울특별시 강남구 새싹로 12-1', want), false)
  assert.equal(m.isSameSearchAddress('부산광역시 바다구 새싹로 12', want), false)
})

test('시·도를 줄여 적거나 옛 이름으로 적어도 같은 지역으로 본다', () => {
  const same = (raw, text) => m.isSameSearchAddress(text, m.splitSearchAddress(raw))
  assert.equal(same('서울시 강남구 새싹로 12', '06001 서울특별시 강남구 새싹로 12 (햇살동)'), true)
  assert.equal(same('전남 구름군 새싹9길 9', '57500 전라남도 구름군 노을면 새싹9길 9'), true)
  for (const sido of ['전라남도', '전남광주통합특별시']) {
    const raw = '전남광주시 구름군 노을면 새싹9길 9 햇살맨션 101호'
    assert.equal(same(raw, `57500 ${sido} 구름군 노을면 새싹9길 9 (햇살맨션)`), true, sido)
    assert.equal(same(raw, `57500 ${sido} 구름군 노을면 새싹9길 9-1`), false)
    assert.equal(same(raw, `57500 ${sido} 바다군 노을면 새싹9길 9`), false)
  }
  assert.equal(m.splitSearchAddress('전남광주시 구름군 노을면 새싹9길 9 햇살맨션 101호').query, '구름군 노을면 새싹9길 9')
  // 이름이 같은 구가 여러 곳에 있다 — 시·도가 다르면 고르지 않는다.
  assert.equal(same('광주시 북구 새싹로 12', '부산광역시 북구 새싹로 12'), false)
  assert.equal(same('광주시 북구 새싹로 12', '광주광역시 북구 새싹로 12'), true)
  // 경기 광주시는 시·도가 아니라 시 이름이다.
  assert.deepEqual(m.splitSearchAddress('광주시 새싹로 12').areas, ['광주시'])
  assert.deepEqual(m.splitSearchAddress('경기 광주시 새싹로 12').areas, ['광주시'])
})

test('워커가 메모에 남긴 KB 직업 후보를 SJ 가 그대로 읽는다 — 멈춤 표시도 그대로다', () => {
  const list = m.kbJobCandidatesText(['일반 사무직', '일반 사무직', '경리 [보조]'])
  const at = '2026-12-30T06:35:44Z'
  const note = m.autoRegisterExhaustedMemo('KB', at, `직업이 없습니다. ${list}`)
  assert.deepEqual(m.parseKbJobCandidates(note), ['일반 사무직', '경리 보조'])
  assert.equal(m.registerStopKind(note, at), 'stopped')
  assert.deepEqual(m.parseKbJobCandidates('다른 메모'), [])
  assert.equal(m.kbJobSettingKey(' 사무 직 '), m.kbJobSettingKey('사무직'))
})

test('주소·직업이 비면 KB 등록 요청 전에 알려 준다', () => {
  assert.deepEqual(m.missingKbRegisterInfo({ address: ' ', job: '' }), ['주소', '직업'])
  assert.deepEqual(m.missingKbRegisterInfo({ address: '서울', job: '주부' }), [])
})

test('붙여 적거나 번길의 길이 빠진 주소도 읽고, 아파트 이름을 따로 뽑는다', () => {
  const a = m.splitSearchAddress('가상3로12번5햇살아파트101동1203호')
  assert.deepEqual([a.query, a.detail, a.building], ['가상3로12번길 5', '햇살아파트 101동 1203호', '햇살아파트'])
  assert.equal(m.splitSearchAddress('경기 구름시 가상3로12번길 5 햇살아파트 101동 1203호').road, '가상3로12번길 5')
  assert.equal(m.splitSearchAddress('서울 강남구 새싹로12가온아파트 3동 4호').road, '새싹로 12')
  assert.equal(m.splitSearchAddress('서울 강남구 새싹로 12, 101동 1203호').building, '')
  const b = m.splitBuildingAddress('경기 구름시 햇살아파트 101동 1203호')
  assert.deepEqual([b.areas, b.building, b.detail], [['구름시'], '햇살아파트', '햇살아파트 101동 1203호'])
  assert.equal(m.splitBuildingAddress('서울 강남구'), null)
})

test('아파트 이름으로 찾을 때 — 이름만 같고 길도 번호도 다르거나 지역이 다르면 고르지 않는다', () => {
  const w = m.splitSearchAddress('가상3로12번5햇살아파트101동1203호')
  assert.equal(m.isSameBuildingAddress('경기도 구름시 가상3로12번길 5 (달빛동, 햇살아파트)', w), true)
  assert.equal(m.isSameBuildingAddress('경기도 구름시 가상3로12번길 7 (달빛동, 햇살아파트)', w), true, '같은 길의 같은 아파트')
  assert.equal(m.isSameBuildingAddress('부산광역시 바다구 물결로 88 (햇살아파트)', w), false)
  assert.equal(m.isSameBuildingAddress('경기도 구름시 가상3로12번길 5 (달빛동, 햇살)', w), true, 'KB 에 아파트를 빼고 적힌 곳')
  const r = m.splitSearchAddress('경기 구름시 가상3로12번길 5 햇살아파트')
  assert.equal(m.isSameBuildingAddress('부산광역시 바다구 가상3로12번길 7 (햇살아파트)', r), false)
  assert.equal(m.isSameSearchAddress('아무 주소 1', m.splitBuildingAddress('햇살아파트 1동')), false)
})
