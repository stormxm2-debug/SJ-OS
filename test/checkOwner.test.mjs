/**
 * 1분 무료 점검 페이지(check.html) — 담당자별 /check?owner=<slug> 단위 테스트.
 *
 * 명함 QR(/q/<slug>)이 /check?owner=<slug> 로 보내면 화면의 담당자 표시와
 * 문자(sms:)·전화(tel:) 번호가 그 명함 주인(김세종 총괄 대표 + 지점장 11명)으로 바뀌어야 한다.
 * 주소의 owner 값은 화이트리스트(OWNERS)에 정확히 있는 slug 일 때만 쓰고(없거나 모르는 값·공격 문자열이면
 * 김세종 총괄 대표 기본값), 주소값을 innerHTML 등 HTML 로 넣지 않는다(XSS 원천 차단).
 * 실행: node --test test/checkOwner.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const html = readFileSync(resolve(root, 'src/renderer/public/check.html'), 'utf8')
const card = readFileSync(resolve(root, 'src/renderer/public/card.html'), 'utf8')

// 12명 명함 정보 — downloads/team-cards-20261228/summary.json 과 같은 값이어야 한다.
const EXPECTED = {
  kimsejong: { name: '김세종', title: '총괄 대표', phone: '010-9945-8675' },
  ohchangyeon: { name: '오창연', title: '지점장', phone: '010-8466-1620' },
  parksangwon: { name: '박상원', title: '지점장', phone: '010-5084-0557' },
  choijaedong: { name: '최재동', title: '지점장', phone: '010-9372-0727' },
  leeminhyeong: { name: '이민형', title: '지점장', phone: '010-6626-5294' },
  kimkwanhun: { name: '김관훈', title: '지점장', phone: '010-4446-5399' },
  jeonyoungsoo: { name: '전영수', title: '지점장', phone: '010-7210-7849' },
  shinuijin: { name: '신의진', title: '지점장', phone: '010-2488-2583' },
  choijewoo: { name: '최제우', title: '지점장', phone: '010-9128-3970' },
  janghanyoo: { name: '장한유', title: '지점장', phone: '010-3311-1514' },
  leewoongbeom: { name: '이웅범', title: '지점장', phone: '010-4782-9759' },
  yooseonggwang: { name: '유성광', title: '지점장', phone: '010-9907-9610' }
}
const SLUGS = Object.keys(EXPECTED)

/** check.html 의 OWNERS 선언부터 resolveOwner 끝까지 떼어 내 샌드박스에서 실행한다. */
function loadResolver() {
  const start = html.indexOf('var OWNERS = {')
  const endMarker = 'function ownerFromLocation() {'
  const end = html.indexOf(endMarker)
  assert.ok(start > 0, 'check.html 에 OWNERS 선언이 없다')
  assert.ok(end > start, 'check.html 에 ownerFromLocation 이 없다')
  const block = html.slice(start, end)
  const ctx = {}
  vm.runInNewContext(`${block}\nglobalThis.__resolveOwner = resolveOwner;`, ctx)
  return ctx.__resolveOwner
}

test('담당자 12명 전원의 이름·직함·번호가 화이트리스트(OWNERS)에 그대로 있다', () => {
  const start = html.indexOf('var OWNERS = {')
  const end = html.indexOf('var DEFAULT_OWNER', start)
  assert.ok(start > 0 && end > start, 'OWNERS 블록을 찾지 못했다')
  const block = html.slice(start, end)
  const entries = new Map(
    [...block.matchAll(/^\s*([a-z]+)\s*:\s*\{\s*name:\s*'([^']+)',\s*title:\s*'([^']+)',\s*phone:\s*'([^']+)',\s*phoneDigits:\s*'([^']+)'\s*\}/gm)].map(
      (m) => [m[1], { name: m[2], title: m[3], phone: m[4], phoneDigits: m[5] }]
    )
  )
  assert.equal(entries.size, SLUGS.length, 'OWNERS 는 12명이어야 한다')
  for (const slug of SLUGS) {
    const got = entries.get(slug)
    assert.ok(got, `OWNERS 에 ${slug} 가 없다`)
    assert.equal(got.name, EXPECTED[slug].name, `${slug} 이름`)
    assert.equal(got.title, EXPECTED[slug].title, `${slug} 직함`)
    assert.equal(got.phone, EXPECTED[slug].phone, `${slug} 전화번호`)
    assert.equal(got.phoneDigits, EXPECTED[slug].phone.replace(/-/g, ''), `${slug} 숫자 번호`)
    // 이름·번호가 페이지 본문 어딘가에도 들어 있다 (문자 본문·표시용)
    assert.ok(html.includes(got.name), `${got.name} 이름 누락`)
    assert.ok(html.includes(got.phone), `${got.phone} 번호 누락`)
  }
})

test('기본값은 김세종 총괄 대표(kimsejong)다', () => {
  assert.ok(html.includes("var DEFAULT_OWNER = 'kimsejong';"))
  const resolveOwner = loadResolver()
  assert.equal(resolveOwner('').name, '김세종')
  assert.equal(resolveOwner('').phoneDigits, '01099458675')
  assert.equal(resolveOwner(null).name, '김세종')
  assert.equal(resolveOwner(undefined).name, '김세종')
})

test('?owner=<slug> 12명 전부가 각자의 담당자로 바뀐다', () => {
  const resolveOwner = loadResolver()
  for (const slug of SLUGS) {
    const owner = resolveOwner(slug)
    assert.equal(owner.name, EXPECTED[slug].name, `${slug} → ${EXPECTED[slug].name}`)
    assert.equal(owner.title, EXPECTED[slug].title, `${slug} 직함`)
    assert.equal(owner.phone, EXPECTED[slug].phone, `${slug} 전화번호`)
    assert.equal(owner.phoneDigits, EXPECTED[slug].phone.replace(/-/g, ''), `${slug} sms 숫자`)
  }
})

test('화이트리스트 밖 owner 값·공격 문자열·프로토타입 키는 전부 김세종 기본값으로 떨어진다 (XSS 차단)', () => {
  const resolveOwner = loadResolver()
  const attacks = [
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'hasOwnProperty',
    'KIMSEJONG', // 소문자로만 맞춘다
    'ohchangyeon2',
    '"><script>alert(1)</script>',
    "'><img src=x onerror=alert(1)>",
    'ohchangyeon<script>',
    '<svg/onload=alert(1)>',
    '../../etc/passwd'
  ]
  for (const raw of attacks) {
    const owner = resolveOwner(raw)
    assert.equal(owner.name, '김세종', `공격/모르는 값 ${JSON.stringify(raw)} 은 기본값이어야 한다`)
    assert.equal(owner.phoneDigits, '01099458675')
  }
  // 대소문자/앞뒤 공백만 있는 올바른 slug 는 같은 사람으로 받아 준다 (화이트리스트 조회라 안전)
  assert.equal(resolveOwner(' OhChangYeon ').name, '오창연')
})

test('owner 파싱은 URLSearchParams.get("owner") + hasOwnProperty 로만 한다', () => {
  assert.ok(html.includes("new URLSearchParams(window.location.search).get('owner')"))
  assert.ok(html.includes('Object.prototype.hasOwnProperty.call(OWNERS, slug)'))
  // 주소값을 HTML 로 넣는 코드가 없다
  assert.ok(!/innerHTML\s*=\s*[^;]*(owner|currentOwner|location|search)/i.test(html), 'owner 값을 innerHTML 로 넣으면 안 된다')
  assert.equal(/document\.write\s*\(/.test(html), false, 'document.write 를 쓰지 않는다')
  assert.equal(/\beval\s*\(/.test(html), false, 'eval 을 쓰지 않는다')
  // 화면 반영은 textContent 로만 한다
  assert.ok(html.includes("nameEl.textContent = ownerLabel()"))
  assert.ok(html.includes("phoneEl.textContent = currentOwner.phone"))
})

test('문자(sms:)·전화(tel:) 링크와 본문이 현재 담당자 번호·이름으로 만들어진다', () => {
  assert.ok(html.includes("'sms:' + currentOwner.phoneDigits"), 'sms: 링크는 담당자 숫자 번호로 만든다')
  assert.ok(html.includes("'tel:' + currentOwner.phoneDigits"), 'tel: 링크는 담당자 숫자 번호로 만든다')
  assert.ok(html.includes("lines.push(ownerLabel() + '님께 무료 점검 신청합니다.')"), '빈 결과 문자에 담당자 이름')
  assert.ok(html.includes("lines.push('담당: ' + ownerLabel())"), '문자 본문에 담당자 표시')
  assert.ok(html.includes("lines.push('이 결과로 무료 점검 부탁드립니다. (' + currentOwner.phone + ')')"), '문자 본문에 담당자 번호')
  // 예전 고정 번호 하드코딩이 남아 있으면 안 된다 (OWNERS 의 김세종 값 1곳만 허용)
  assert.equal((html.match(/01099458675/g) || []).length, 1, '01099458675 하드코딩은 OWNERS 의 김세종 값 한 곳만')
  assert.equal((html.match(/010-9945-8675/g) || []).length, 1, '010-9945-8675 하드코딩은 OWNERS 의 김세종 값 한 곳만')
  // 담당자 표시 요소가 상단과 하단에 있다
  assert.ok(html.includes('id="ownerBadge"'))
  assert.ok(html.includes('id="ownerName"'))
  assert.ok(html.includes('id="ownerPhone"'))
  assert.ok(html.includes('id="phoneNote"'))
  assert.ok(html.includes('id="callBtn"'))
  assert.ok(html.includes('id="callPhone"'))
})

test('연락처 페이지(card.html)의 담당자 명단·찾는 방법이 점검 페이지와 똑같다', () => {
  const block = (text) => text.slice(text.indexOf('var OWNERS = {'), text.indexOf('function ownerFromLocation() {')).trim()
  assert.ok(block(card).length > 100, 'card.html 에 OWNERS 선언이 없다')
  assert.equal(block(card), block(html))
  assert.ok(card.includes("'tel:' + owner.phoneDigits"))
  assert.ok(card.includes("'sms:' + owner.phoneDigits"))
})

test('연락처 페이지는 이름·직함·번호만 보여 준다 — 홍보 문구·외부 요청·HTML 삽입 없음', () => {
  const body = card.slice(card.indexOf('<body'), card.indexOf('<script>')).replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ')
  for (const word of ['무료', '점검', '상담', '신청', '보험료', '절감', '혜택', '보장']) {
    assert.equal(body.includes(word), false, `홍보로 읽힐 말이 있다: ${word}`)
  }
  assert.equal(/<script[^>]+\bsrc\s*=|<link[^>]+stylesheet|@import\s|url\(\s*["']?https?:/.test(card), false)
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|document\.cookie/.test(card), false)
  assert.equal(/innerHTML|document\.write|\beval\s*\(/.test(card), false)
  assert.ok(card.includes('<!-- company-notice -->'))
})
