/**
 * 고객용 '내 요청 한 장 링크' — 순수 규칙 테스트.
 *  - 가린 표시 이름(김○수)·개인정보 없는 링크 검사
 *  - 요청서 직렬화(base64url JSON)·주소 읽기·왕복
 *  - 3줄 안내 문구·진행률/전체 상태·FC 기록(localStorage)
 * 실행: node --test test/customerRequestHub.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  stdin: {
    contents: `export * as H from './src/renderer/src/services/customer-hub/customerRequestHub.ts'`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-customer-hub-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const { H } = await import(file)

const HIRA_AUTH = 'https://sj-invest.pages.dev/?hira-auth=1&r=11111111-2222-4333-8444-555555555555&t=tok_abc123'
const HIRA_UPLOAD = 'https://sj-invest.pages.dev/?hira-upload=1&r=11111111-2222-4333-8444-555555555555&t=tok_xyz789'
const EXTERNAL = 'https://example.com/claim-guide?step=2'

const payload = (over = {}) => ({
  id: 'h1abc2def3',
  name: '김○수',
  fc: '담당 설계사',
  createdAt: '2026-12-26',
  items: [
    { key: 'hira', state: 'todo', url: HIRA_AUTH },
    { key: 'claim', state: 'received' },
    { key: 'consent', state: 'done' }
  ],
  ...over
})

function mockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  }
  return store
}

test('가린 표시 이름 — 가운데를 가리고, 이미 가린 이름·숫자는 그대로 두지 않는다', () => {
  assert.equal(H.maskDisplayName('김세종'), '김○종')
  assert.equal(H.maskDisplayName('김○수'), '김○수')
  assert.equal(H.maskDisplayName('홍길'), '홍○')
  assert.equal(H.maskDisplayName('김'), '김')
  assert.equal(H.maskDisplayName('남궁세종'), '남○○종')
  assert.equal(H.maskDisplayName('김세종010-1234-5678'), '김○종')
  assert.equal(H.maskDisplayName('  '), '')
  assert.equal(H.maskDisplayName('01099458675'), '')
})

test('링크 개인정보 검사 — 주민번호·전화·질병·비밀번호 쿼리와 전화번호 모양을 거절한다', () => {
  assert.equal(H.linkProblem(''), null)
  assert.equal(H.linkProblem(HIRA_AUTH), null, '기존 심평원 링크(불투명 r·t)는 통과')
  assert.equal(H.linkProblem(EXTERNAL), null)
  assert.match(H.linkProblem('javascript:alert(1)'), /https:/)
  assert.match(H.linkProblem('data:text/html,hi'), /https:/)
  assert.match(H.linkProblem('not a url'), /https:/)
  assert.match(H.linkProblem('https://x.test/?phone=01012345678'), /개인정보/)
  assert.match(H.linkProblem('https://x.test/?rrn=900101-1234567'), /개인정보/)
  assert.match(H.linkProblem('https://x.test/?disease=J00'), /개인정보/)
  assert.match(H.linkProblem('https://x.test/?drug=타이레놀'), /개인정보/)
  assert.match(H.linkProblem('https://x.test/?password=1234'), /개인정보/)
  assert.match(H.linkProblem('https://x.test/?caller=01012345678'), /개인정보/)
  assert.match(H.linkProblem('https://x.test/go/010-1234-5678'), /주민등록번호|전화|개인정보/)
  assert.match(H.linkProblem('https://x.test/?v=9001011234567'), /주민등록번호|전화|개인정보/)
  assert.equal(H.isPiiQueryKey('Phone'), true)
  assert.equal(H.isPiiQueryKey('r'), false)
})

test('요청서 왕복 — base64url 로 직렬화하고 주소에서 그대로 읽는다(한글 이름 포함)', () => {
  const p = payload()
  const encoded = H.encodeHubPayload(p)
  assert.ok(/^[A-Za-z0-9_-]+$/.test(encoded), '주소에 안전한 base64url 만')
  const url = H.buildCustomerHubUrl('https://sj-invest.pages.dev/', p)
  assert.ok(url.startsWith('https://sj-invest.pages.dev/?hub=1&d='))
  const parsed = H.parseCustomerHubParams(url.slice(url.indexOf('?')))
  assert.equal(parsed.linked, true)
  assert.equal(parsed.error, null)
  assert.deepEqual(parsed.payload, p)

  // 요청서 JSON 안에는 실제 이름·전화번호가 없어야 한다
  const raw = H.fromBase64Url(encoded)
  assert.ok(raw.includes('김○수'))
  assert.ok(!raw.includes('김세종'))
  assert.ok(!/010/.test(raw), '전화번호 없음')
})

test('요청서에서 개인정보 링크는 싣지 않는다 — 심평원 링크가 비면 그 항목도 뺀다', () => {
  const p = payload({
    name: '김세종',
    items: [
      { key: 'hira', state: 'todo', url: 'https://x.test/?phone=01012345678' },
      { key: 'claim', state: 'todo', url: 'https://x.test/?password=secret' },
      { key: 'consent', state: 'todo', url: EXTERNAL }
    ]
  })
  const piiUrl = H.buildCustomerHubUrl('https://sj-invest.pages.dev', p)
  const parsed = H.parseCustomerHubParams(piiUrl.slice(piiUrl.indexOf('?')))
  assert.deepEqual(
    parsed.payload.items.map((i) => i.key),
    ['claim', 'consent'],
    '개인정보 링크가 붙은 claim 은 링크만 빠지고, 링크 필수인 hira 는 항목째 빠진다'
  )
  assert.equal(parsed.payload.items[0].url, undefined)
  assert.equal(parsed.payload.name, '김○종', '실제 이름은 넣어도 가려서 담긴다')
  const raw = H.fromBase64Url(H.encodeHubPayload(p))
  assert.ok(!raw.includes('01012345678') && !raw.includes('secret'))
})

test('주소 읽기 — 링크가 아니거나 깨진 요청서는 오류를 돌려준다', () => {
  assert.deepEqual(H.parseCustomerHubParams('?view=customer'), { linked: false, payload: null, error: null })
  const bad = H.parseCustomerHubParams('?hub=1&d=%%%not-base64')
  assert.equal(bad.linked, true)
  assert.equal(bad.payload, null)
  assert.ok(bad.error)
  const long = H.parseCustomerHubParams(`?hub=1&d=${'A'.repeat(H.HUB_MAX_URL_LENGTH + 1)}`)
  assert.equal(long.payload, null)
  assert.ok(long.error)
  // 빈 요청서(항목 0개)는 무효
  const empty = H.encodeHubPayload(payload({ items: [] }))
  assert.equal(H.parseCustomerHubParams(`?hub=1&d=${empty}`).payload, null)
})

test('항목은 고정 순서(심평원 → 보험금 → 동의서)로, 중복은 한 번만', () => {
  const norm = H.normalizeHubItems([
    { key: 'consent', state: 'todo' },
    { key: 'hira', state: 'todo', url: HIRA_UPLOAD },
    { key: 'hira', state: 'done', url: HIRA_AUTH },
    { key: 'claim', state: 'received' }
  ])
  assert.deepEqual(norm.map((i) => i.key), ['hira', 'claim', 'consent'])
  assert.equal(norm[0].state, 'todo')
  assert.equal(norm[0].url, HIRA_UPLOAD)
})

test('3줄 안내 문구 — 인사·안내·링크 세 줄, 이름은 가려서', () => {
  const url = H.buildCustomerHubUrl('https://sj-invest.pages.dev', payload())
  const text = H.buildHubShareText({ customerName: '김○수', brandName: 'SJ INVEST', url, itemCount: 3 })
  const lines = text.split('\n')
  assert.equal(lines.length, 3)
  assert.ok(lines[0].includes('[SJ INVEST] 김○수님,'))
  assert.ok(lines[1].includes('할 일 3개'))
  assert.equal(lines[2], url)
  // 실제 이름을 넣어도 문구에는 가린 이름만
  const masked = H.buildHubShareText({ customerName: '김세종', brandName: 'SJ INVEST', url, itemCount: 1 })
  assert.ok(masked.includes('김○종님,'))
  assert.ok(!masked.includes('김세종'))
  assert.ok(masked.includes('할 일 1개'))
})

test('입력 검사 — 이름·항목 수·심평원 링크 필수, 개인정보 링크 거절', () => {
  assert.equal(H.validateHubDraft({ name: '', include: { hira: true }, links: { hira: HIRA_AUTH } }).ok, false)
  assert.equal(H.validateHubDraft({ name: '김○수', include: {}, links: {} }).ok, false)
  assert.equal(H.validateHubDraft({ name: '김○수', include: { hira: true }, links: {} }).ok, false)
  assert.equal(H.validateHubDraft({ name: '김○수', include: { hira: true }, links: { hira: HIRA_AUTH } }).ok, true)
  assert.equal(H.validateHubDraft({ name: '김○수', include: { claim: true }, links: {} }).ok, true, '청구는 링크 없이도 안내 카드로')
  assert.equal(H.validateHubDraft({ name: '김○수', include: { consent: true }, links: {} }).ok, true)
  assert.equal(H.validateHubDraft({ name: '김○수', include: { claim: true }, links: { claim: 'https://x.test/?ssn=1' } }).ok, false)
  assert.equal(H.validateHubDraft({ name: '01012345678', include: { claim: true }, links: {} }).ok, false, '이름에 글자가 없으면 거절')
})

test('진행률·전체 상태 — 완료 X / 총 N, 발송 → 접수 → 완료', () => {
  const items = payload().items
  const prog = H.hubProgress(items)
  assert.equal(prog.total, 3)
  assert.equal(prog.done, 1)
  assert.equal(prog.received, 1)
  assert.equal(prog.todo, 1)
  assert.equal(prog.percent, 33)
  assert.equal(H.hubOverall(items), 'received')
  assert.equal(H.HUB_STATE_LABEL.todo, '할 일')
  assert.equal(H.HUB_STATE_LABEL.received, '접수됨')
  assert.equal(H.HUB_STATE_LABEL.done, '완료')
  assert.equal(H.hubOverall([{ key: 'claim', state: 'todo' }]), 'sent')
  assert.equal(H.HUB_OVERALL_LABEL.sent, '발송')
  assert.equal(H.HUB_OVERALL_LABEL.received, '접수')
  assert.equal(H.HUB_OVERALL_LABEL.done, '완료')
  assert.equal(H.hubOverall([{ key: 'claim', state: 'done' }, { key: 'consent', state: 'done' }]), 'done')
})

test('진행 표시 합치기 — 더 앞선 상태가 이긴다(링크 완료 > 기기 접수됨)', () => {
  const items = payload().items
  const merged = H.mergeHubProgress(items, { hira: 'received', claim: 'done', consent: 'todo' })
  assert.deepEqual(merged.map((i) => i.state), ['received', 'done', 'done'])
  assert.equal(H.nextHubState('todo'), 'received')
  assert.equal(H.nextHubState('received'), 'done')
  assert.equal(H.nextHubState('done'), 'todo')
})

test('심평원 링크 종류 구분 — 간편인증·PDF 업로드·외부 링크', () => {
  assert.equal(H.parseHiraSubLink(HIRA_AUTH).kind, 'auth')
  assert.equal(H.parseHiraSubLink(HIRA_AUTH).r, '11111111-2222-4333-8444-555555555555')
  assert.equal(H.parseHiraSubLink(HIRA_AUTH).t, 'tok_abc123')
  assert.equal(H.parseHiraSubLink(HIRA_UPLOAD).kind, 'upload')
  assert.equal(H.parseHiraSubLink(EXTERNAL).kind, 'other')
  assert.equal(H.parseHiraSubLink('').kind, 'other')
  assert.equal(H.describeSubLink(HIRA_AUTH), '하이픈 간편인증 링크')
  assert.equal(H.describeSubLink(HIRA_UPLOAD), '0원 PDF 업로드 링크')
  assert.equal(H.describeSubLink(EXTERNAL), '외부 링크')
  assert.equal(H.describeSubLink(''), '링크 없음')
})

test('FC 기록(localStorage) — 발송 기록·상태 돌리기·지우기·진행 표시', () => {
  mockLocalStorage({})
  assert.deepEqual(H.readHubTracker(), [])
  const entry = {
    id: 'h_test_1',
    name: '김○수',
    fc: '담당 설계사',
    createdAt: '2026-12-26',
    sentAt: '2026-12-26T03:00:00.000Z',
    items: [
      { key: 'hira', state: 'todo', url: HIRA_AUTH },
      { key: 'claim', state: 'todo' }
    ]
  }
  let list = H.addHubTrackerEntry(H.readHubTracker(), entry)
  H.writeHubTracker(list)
  assert.equal(H.readHubTracker().length, 1)
  assert.deepEqual(H.readHubTracker()[0].items.map((i) => i.state), ['todo', 'todo'])

  list = H.updateHubTrackerItem(list, entry.id, 'claim')
  assert.equal(list[0].items[1].state, 'received')
  list = H.updateHubTrackerItem(list, entry.id, 'claim', 'done')
  assert.equal(list[0].items[1].state, 'done')
  assert.equal(H.hubOverall(list[0].items), 'received')

  // 상태가 바뀐 기록을 링크로 다시 만들면 그 상태가 링크에 담긴다
  const url = H.buildHubTrackerUrl('https://sj-invest.pages.dev', list[0])
  const parsed = H.parseCustomerHubParams(url.slice(url.indexOf('?')))
  assert.equal(parsed.payload.items[1].state, 'done')
  assert.ok(H.buildHubTrackerShareText(list[0], 'SJ INVEST', 'https://sj-invest.pages.dev').includes(url))

  // 저장소에 개인정보 링크가 들어 있으면 읽을 때 걸러진다
  mockLocalStorage({
    'sj-os:customer-hub:tracker:v1': JSON.stringify([
      { ...entry, name: '김세종', items: [{ key: 'claim', state: 'todo', url: 'https://x.test/?phone=01012345678' }] }
    ])
  })
  const sanitized = H.readHubTracker()
  assert.equal(sanitized[0].name, '김○종')
  assert.equal(sanitized[0].items[0].url, undefined)
  assert.equal(H.readHubTracker().length, 1)

  list = H.removeHubTrackerEntry(list, entry.id)
  assert.equal(list.length, 0)

  // 고객 화면 진행 표시 — 누르면 접수됨, 완료는 유지
  mockLocalStorage({})
  H.markHubItemLocal('h1abc2def3', 'claim', 'received')
  H.markHubItemLocal('h1abc2def3', 'claim', 'todo') // 뒤로 가지 않는다
  H.markHubItemLocal('h1abc2def3', 'hira', 'done')
  assert.deepEqual(H.readHubProgress('h1abc2def3'), { claim: 'received', hira: 'done' })
  assert.deepEqual(H.readHubProgress('other'), {})
})

test('요청 id·날짜 — 개인정보 없는 무작위 id, YYYY-MM-DD', () => {
  const id = H.makeHubId(() => 0.5, Date.UTC(2026, 11, 26, 3, 0, 0))
  assert.match(id, /^h[a-z0-9]+$/)
  assert.equal(H.hubDateKey(new Date(2026, 11, 26)), '2026-12-26')
  assert.equal(H.hubDateKey(new Date(2026, 0, 5)), '2026-01-05')
})
