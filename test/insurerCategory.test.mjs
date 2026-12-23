/**
 * 보험금 청구서 보험사 선택 — 손해·생명·유사보험 분류와 선택 목록 테스트.
 *
 * 실행: node --test test/insurerCategory.test.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

async function load() {
  const out = await build({
    entryPoints: ['src/shared/insurance/insurerCategory.ts'],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'node',
    alias: { '@shared': resolve('src/shared') }
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-insurer-category-'))
  const file = join(dir, 'mod.mjs')
  await writeFile(file, out.outputFiles[0].text, 'utf8')
  return import(file)
}

const {
  INSURER_CATEGORIES,
  INSURER_CATALOG,
  classifyInsurer,
  buildInsurerPickerGroups,
  filterInsurerGroups
} = await load()

test('보험사 분류 — 생명·손해·유사보험', () => {
  const cases = [
    // 생명
    ['삼성생명', '생명보험'],
    ['한화생명', '생명보험'],
    ['교보생명', '생명보험'],
    ['신한라이프', '생명보험'],
    ['신한라이프생명', '생명보험'],
    ['NH농협생명', '생명보험'],
    ['농협생명', '생명보험'],
    ['미래에셋생명', '생명보험'],
    ['동양생명', '생명보험'],
    ['흥국생명', '생명보험'],
    ['KB라이프', '생명보험'],
    ['KB라이프생명', '생명보험'],
    ['라이나생명', '생명보험'],
    ['메트라이프생명', '생명보험'],
    ['메트라이프', '생명보험'],
    ['AIA생명', '생명보험'],
    ['KDB생명', '생명보험'],
    ['DB생명', '생명보험'],
    ['iM라이프', '생명보험'],
    ['ABL생명', '생명보험'],
    ['하나생명', '생명보험'],
    ['IBK연금보험', '생명보험'],
    ['처브라이프', '생명보험'],
    ['카디프생명', '생명보험'],
    ['BNP파리바카디프', '생명보험'],
    // 손해
    ['삼성화재', '손해보험'],
    ['삼성화재해상보험(주)', '손해보험'],
    ['현대해상', '손해보험'],
    ['DB손해보험', '손해보험'],
    ['DB손보', '손해보험'],
    ['동부화재', '손해보험'],
    ['KB손해보험', '손해보험'],
    ['KB손보', '손해보험'],
    ['메리츠화재', '손해보험'],
    ['한화손해보험', '손해보험'],
    ['흥국화재', '손해보험'],
    ['롯데손해보험', '손해보험'],
    ['하나손해보험', '손해보험'],
    ['NH농협손해보험', '손해보험'],
    ['농협손해보험', '손해보험'],
    ['농협손보', '손해보험'],
    ['AXA손해보험', '손해보험'],
    ['캐롯손해보험', '손해보험'],
    ['라이나손해보험', '손해보험'],
    ['AIG손해보험', '손해보험'],
    ['카카오페이손해보험', '손해보험'],
    ['예별손해보험', '손해보험'],
    // 유사보험(공제·우체국)
    ['우체국보험', '유사보험'],
    ['우체국', '유사보험'],
    ['신협공제', '유사보험'],
    ['새마을금고', '유사보험'],
    ['새마을금고공제', '유사보험'],
    ['MG새마을금고 공제', '유사보험'],
    ['수협공제', '유사보험'],
    ['더케이(교직원공제)', '유사보험'],
    // 카탈로그에 없는 이름도 종류 표기로 자동 분류
    ['한빛화재', '손해보험'],
    ['한빛생명', '생명보험'],
    ['한빛공제', '유사보험'],
    ['알수없는보험사', '유사보험']
  ]
  for (const [name, expected] of cases) {
    assert.equal(classifyInsurer(name), expected, `${name} → ${expected}`)
  }
})

test('삼성화재와 삼성생명, 농협손해보험과 농협생명은 섞이지 않는다', () => {
  assert.notEqual(classifyInsurer('삼성화재'), classifyInsurer('삼성생명'))
  assert.equal(classifyInsurer('NH농협손해보험'), '손해보험')
  assert.equal(classifyInsurer('NH농협생명'), '생명보험')
})

test('카탈로그 — 3개 카테고리와 주요 보험사가 모두 있다', () => {
  assert.deepEqual(INSURER_CATEGORIES, ['손해보험', '생명보험', '유사보험'])
  const names = new Set(INSURER_CATALOG.map((e) => e.name))
  for (const n of [
    '삼성화재', '현대해상', 'DB손해보험', 'KB손해보험', '메리츠화재', '한화손해보험', '흥국화재', '롯데손해보험',
    '하나손해보험', 'NH농협손해보험', 'AXA손해보험', '캐롯손해보험',
    '삼성생명', '한화생명', '교보생명', '신한라이프', 'NH농협생명', '미래에셋생명', '동양생명', '흥국생명',
    'KB라이프', '라이나생명', '메트라이프생명', 'AIA생명', 'KDB생명', 'DB생명', 'iM라이프', 'ABL생명', '하나생명',
    '우체국보험', '신협공제', '새마을금고공제', '수협공제'
  ]) {
    assert.ok(names.has(n), `카탈로그에 ${n} 이(가) 있어야 한다`)
  }
  for (const e of INSURER_CATALOG) {
    assert.ok(e.name.length > 0)
    assert.ok(e.color.startsWith('#'), `${e.name} 색상`)
  }
})

test('buildInsurerPickerGroups — 등록 양식·팩스가 카탈로그 카드 하나로 합쳐진다', () => {
  const groups = buildInsurerPickerGroups({
    forms: ['삼성화재해상보험(주)', 'NH농협생명'],
    faxes: ['삼성화재', '우체국보험', '신한라이프생명'],
    extra: ['한빛화재']
  })
  assert.deepEqual(groups.map((g) => g.category), ['손해보험', '생명보험', '유사보험'])

  const flat = groups.flatMap((g) => g.items)
  const samsungFire = flat.filter((i) => i.name === '삼성화재')
  assert.equal(samsungFire.length, 1, '삼성화재 카드는 하나만')
  assert.equal(samsungFire[0].category, '손해보험')
  assert.equal(samsungFire[0].hasForm, true)
  assert.equal(samsungFire[0].hasFax, true)
  assert.equal(samsungFire[0].logo, 'samsunghwajae.png')

  const nhLife = flat.find((i) => i.name === 'NH농협생명')
  assert.equal(nhLife.category, '생명보험')
  assert.equal(nhLife.hasForm, true)

  const epost = flat.find((i) => i.name === '우체국보험')
  assert.equal(epost.category, '유사보험')
  assert.equal(epost.hasFax, true)
  assert.equal(epost.hasForm, false)

  const shinhan = flat.find((i) => i.name === '신한라이프')
  assert.equal(shinhan.hasFax, true)
  assert.equal(shinhan.category, '생명보험')

  // 카탈로그에 없는 등록 보험사는 자동 분류돼 해당 그룹 끝에 붙는다
  const hanbit = flat.find((i) => i.name === '한빛화재')
  assert.ok(hanbit, '한빛화재 카드가 있어야 한다')
  assert.equal(hanbit.category, '손해보험')
  assert.equal(groups[0].items[groups[0].items.length - 1].name, '한빛화재')
  // '삼성화재해상보험(주)' 같은 별칭이 별도 카드로 또 생기지 않는다
  assert.ok(!flat.some((i) => i.name === '삼성화재해상보험(주)'))
})

test('buildInsurerPickerGroups — 손해·생명·유사 섹션에 카탈로그 보험사가 모두 들어간다', () => {
  const groups = buildInsurerPickerGroups()
  const byCat = Object.fromEntries(groups.map((g) => [g.category, g.items.map((i) => i.name)]))
  for (const n of ['삼성화재', '현대해상', 'DB손해보험', 'KB손해보험', '메리츠화재', 'NH농협손해보험', 'AXA손해보험', '캐롯손해보험']) {
    assert.ok(byCat['손해보험'].includes(n), `손해보험에 ${n}`)
  }
  for (const n of ['삼성생명', '한화생명', '교보생명', '신한라이프', 'NH농협생명', '미래에셋생명', '동양생명', '흥국생명', 'KB라이프', '라이나생명', '메트라이프생명', 'AIA생명', 'KDB생명', 'DB생명', 'iM라이프', 'ABL생명', '하나생명']) {
    assert.ok(byCat['생명보험'].includes(n), `생명보험에 ${n}`)
  }
  for (const n of ['우체국보험', '신협공제', '새마을금고공제', '수협공제']) {
    assert.ok(byCat['유사보험'].includes(n), `유사보험에 ${n}`)
  }
  // 손해보험/생명보험/유사보험카드의 이름은 모두 다르다
  const all = groups.flatMap((g) => g.items.map((i) => i.name))
  assert.equal(new Set(all).size, all.length)
})

test('filterInsurerGroups — 카테고리 필터와 검색', () => {
  const groups = buildInsurerPickerGroups({ forms: ['삼성화재', '삼성생명'] })

  const onlyLife = filterInsurerGroups(groups, '', '생명보험')
  assert.deepEqual(onlyLife.map((g) => g.category), ['생명보험'])

  const samsung = filterInsurerGroups(groups, '삼성', '전체')
  const names = samsung.flatMap((g) => g.items.map((i) => i.name))
  assert.deepEqual(names, ['삼성화재', '삼성생명'])

  // 별칭 검색: 동부화재 → DB손해보험
  const db = filterInsurerGroups(groups, '동부화재', '전체').flatMap((g) => g.items.map((i) => i.name))
  assert.deepEqual(db, ['DB손해보험'])

  // 띄어쓰기 무시
  const epost = filterInsurerGroups(groups, '우체국', '유사보험').flatMap((g) => g.items.map((i) => i.name))
  assert.deepEqual(epost, ['우체국보험'])

  // 없는 검색어 → 빈 결과
  assert.equal(filterInsurerGroups(groups, '존재하지않는보험사', '전체').length, 0)
})
