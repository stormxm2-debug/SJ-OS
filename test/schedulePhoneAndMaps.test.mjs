/**
 * 일정 카드 — 고객 연락처 한 줄, 큰 수정·삭제 버튼, 체크한 지도만 보이기.
 * 실행: node --test test/schedulePhoneAndMaps.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const load = async (path) => {
  const out = await build({
    entryPoints: [resolve(path)], bundle: true, format: 'esm', write: false, platform: 'node', logLevel: 'silent', jsx: 'automatic',
    alias: { '@shared': resolve('src/shared'), '@renderer': resolve('src/renderer/src') },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(" + JSON.stringify(import.meta.url) + ');' }
  })
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)
}
const store = new Map()
globalThis.window = { localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) } }
const maps = await load('src/renderer/src/components/ui/mapNavPrefs.ts')
const { phoneText } = await load('src/renderer/src/components/ui/PhoneLink.tsx')
const ALL = ['kakaomap', 'kakaonavi', 'tmap', 'navermap']

test('체크한 지도만 보이고, 하나도 없으면 네 개 모두 보인다', () => {
  assert.deepEqual(maps.shownMapNavs([]), ALL)
  assert.deepEqual(maps.shownMapNavs(['tmap']), ['tmap'])
})

test('저장값은 정해진 순서로 읽고, 모르는 값·깨진 값은 버린다', () => {
  assert.deepEqual(maps.parseMapNavs('["navermap","tmap"]'), ['tmap', 'navermap'])
  assert.deepEqual(maps.parseMapNavs('["없는지도","tmap",3]'), ['tmap'])
  for (const bad of [null, '', '{', '{}', '"tmap"', '[]']) assert.deepEqual(maps.parseMapNavs(bad), [], String(bad))
})

test('체크를 누르면 저장되고 다시 누르면 풀린다', () => {
  maps.toggleMapNav('tmap')
  assert.equal(store.get('sj-map-nav-v1'), '["tmap"]')
  maps.toggleMapNav('kakaonavi')
  assert.deepEqual(maps.parseMapNavs(store.get('sj-map-nav-v1')), ['kakaonavi', 'tmap'])
  maps.toggleMapNav('tmap')
  maps.toggleMapNav('kakaonavi')
  assert.deepEqual(maps.parseMapNavs(store.get('sj-map-nav-v1')), [])
})

test('휴대폰 번호는 줄표를 넣고, 다른 번호는 적힌 그대로 보인다', () => {
  assert.equal(phoneText('01012345678'), '010-1234-5678')
  assert.equal(phoneText('+82 10-1234-5678'), '010-1234-5678')
  assert.equal(phoneText('02-123-4567'), '02-123-4567')
  assert.equal(phoneText('010-****-5678'), '010-****-5678')
})

test('일정 카드에 연락처 줄과 40px 버튼이 있고, DB 상담 일정에는 번호를 두 번 보이지 않는다', () => {
  const src = readFileSync('src/renderer/src/components/schedule/SupabaseScheduleManager.tsx', 'utf8')
  const card = src.slice(src.indexOf('function EventCard('))
  assert.ok(card.includes('event.customerPhone && (!isDbLead || leadShown === false)'))
  for (const label of ['일정 수정', '메모·주소 수정', '일정 삭제']) {
    assert.match(card, new RegExp(`aria-label="${label}"\\s+className="flex h-10 w-10 `), label)
  }
})
