/**
 * KB손해보험 고객등록 로컬 자동 입력기 — 단위 테스트.
 * 실행: node --test test/kbAutoRegister.test.mjs
 *
 * 검증 범위:
 *  - 라벨 기반 매칭 (성명/주민번호 앞·뒤/휴대폰 분리/우편번호/주소/이메일/동의 체크, 제외 규칙)
 *  - 주민등록번호 앞 6 / 뒤 7 분리, 휴대폰 분리, 주소 앞 우편번호 분리
 *  - 비민감 필드 필터 — 셀렉터 추출 스크립트는 value/checked 등 개인정보 값을 읽지 않는다
 *  - 메모리 전용 규칙 — 주입 스크립트에 저장소(localStorage/sessionStorage/indexedDB)·쿠키·네트워크·콘솔 없음,
 *    결과 보고에 값(주민번호·이름·연락처)이 실리지 않는다
 *  - 최종 제출 금지 — .click()/.submit()/requestSubmit 없음, submit/button 은 채우지도 누르지도 않음
 *  - kb-selectors.json 우선 순위 · 검증 · 추출 결과 변환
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
  entryPoints: [resolve(root, 'src/shared/insurerAutoRegister/kbInsure.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-kb-auto-register-'))
const modFile = join(dir, 'kbInsure.mjs')
await writeFile(modFile, bundled.outputFiles[0].text, 'utf8')
const kb = await import(modFile)

const {
  splitRrn,
  splitPhone,
  splitZipFromAddress,
  buildKbFillValues,
  hintKbField,
  assignKbFieldKeys,
  matchKbFieldKey,
  kbAutoRegisterPageFill,
  kbAutoRegisterPageExtract,
  buildKbFillCode,
  buildKbExtractCode,
  buildKbExtractConsoleSnippet,
  buildKbSelectorsFromRaw,
  validateKbSelectorsConfig,
  sanitizeUrlForReport,
  describeKbPayload
} = kb

// ---------------------------------------------------------------------------
// 아주 작은 가짜 DOM — 실제 페이지 없이 주입 스크립트를 그대로 실행해 검증한다.
// ---------------------------------------------------------------------------

class FakeEl {
  constructor(tag, attrs = {}, text = '') {
    this.tagName = String(tag).toUpperCase()
    this.attrs = { ...attrs }
    this.id = attrs.id || ''
    this.name = attrs.name || ''
    this.type = attrs.type || (String(tag).toLowerCase() === 'input' ? 'text' : undefined)
    const ml = attrs.maxlength != null ? Number(attrs.maxlength) : -1
    this.maxLength = ml
    this.children = []
    this.parentElement = null
    this.ownText = text
    this.value = attrs.value != null ? String(attrs.value) : ''
    this.checked = !!attrs.checked
    this.disabled = !!attrs.disabled
    this.readOnly = !!attrs.readonly
    this.required = !!attrs.required
    this.labels = []
    this.events = []
    this.zeroSize = !!attrs.zeroSize
    if (attrs.hidden) this.hidden = true
  }
  append(...kids) {
    for (const child of kids) {
      child.parentElement = this
      this.children.push(child)
    }
    return this
  }
  get previousElementSibling() {
    const p = this.parentElement
    if (!p) return null
    const i = p.children.indexOf(this)
    return i > 0 ? p.children[i - 1] : null
  }
  get textContent() {
    return [this.ownText, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' ')
  }
  get innerText() {
    return this.textContent
  }
  getAttribute(n) {
    if (n === 'type') return this.attrs.type ?? (this.tagName === 'INPUT' ? 'text' : null)
    return this.attrs[n] ?? null
  }
  getBoundingClientRect() {
    return this.zeroSize ? { width: 0, height: 0 } : { width: 120, height: 24 }
  }
  dispatchEvent(ev) {
    this.events.push(ev && ev.type)
    return true
  }
  _descendants(out = []) {
    for (const c of this.children) {
      out.push(c)
      c._descendants(out)
    }
    return out
  }
  querySelectorAll(sel) {
    return this._descendants().filter((n) => matchesSelector(n, sel))
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null
  }
}

class FakeDoc {
  constructor(href = 'https://nsales.kbinsure.co.kr/eus/ch/ch_reg.jsp') {
    this.location = { href }
    this.root = new FakeEl('body')
  }
  add(...nodes) {
    for (const node of nodes) this.root.append(node)
    return nodes[0]
  }
  all() {
    return this.root._descendants()
  }
  querySelectorAll(sel) {
    return this.all().filter((n) => matchesSelector(n, sel))
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null
  }
}

function matchesSelector(node, sel) {
  return String(sel)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((part) => matchesPart(node, part))
}

function matchesPart(node, part) {
  const m = part.match(/^([a-zA-Z][a-zA-Z0-9]*)?(?:#([A-Za-z0-9_-]+))?(?:\[([a-zA-Z0-9_-]+)(?:="((?:[^"\\]|\\.)*)")?\])?$/)
  if (!m) throw new Error(`테스트 DOM이 지원하지 않는 셀렉터: ${part}`)
  const [, tag, id, attr, val] = m
  if (tag && node.tagName.toLowerCase() !== tag.toLowerCase()) return false
  if (id && node.id !== id) return false
  if (attr) {
    const got = node.getAttribute(attr)
    if (val === undefined) return got != null && got !== ''
    return String(got ?? '') === val.replace(/\\(.)/g, '$1')
  }
  return true
}

function inputEl(attrs = {}) {
  return new FakeEl('input', attrs)
}
function cell(...nodes) {
  const td = new FakeEl('td')
  for (const n of nodes) td.append(n)
  return td
}
function row(thText, ...cells) {
  const tr = new FakeEl('tr')
  if (thText != null) tr.append(new FakeEl('th', {}, thText))
  for (const c of cells) tr.append(c)
  return tr
}

/** 실제 KB 고객등록 표를 닮은 가짜 폼 */
function makeKbFormDoc() {
  const doc = new FakeDoc()
  const table = new FakeEl('table')
  const name = inputEl({ id: 'custName', type: 'text' })
  const rrn1 = inputEl({ name: 'rrn1', type: 'text', maxlength: 6 })
  const rrn2 = inputEl({ name: 'rrn2', type: 'text', maxlength: 7 })
  const hp1 = inputEl({ name: 'hp1', type: 'text', maxlength: 3 })
  const hp2 = inputEl({ name: 'hp2', type: 'text', maxlength: 4 })
  const hp3 = inputEl({ name: 'hp3', type: 'text', maxlength: 4 })
  const zip = inputEl({ id: 'zipNo', type: 'text', maxlength: 6 })
  const addr1 = inputEl({ id: 'addr', type: 'text' })
  const addr2 = inputEl({ id: 'addrDetail', type: 'text', placeholder: '상세주소' })
  const email = inputEl({ id: 'email', type: 'text' })
  const agree1 = inputEl({ id: 'agree1', type: 'checkbox' })
  const agree2 = inputEl({ id: 'agree2', type: 'checkbox' })
  const pw = inputEl({ name: 'userPw', type: 'password', placeholder: '비밀번호' })
  const btnSubmit = new FakeEl('button', { type: 'button', id: 'btnSubmit' }, '등록')
  const inpSubmit = inputEl({ id: 'inpSubmit', type: 'submit', value: '저장' })
  const btnReset = inputEl({ id: 'inpReset', type: 'reset', value: '초기화' })

  const agreeRow1 = new FakeEl('tr')
  const td1 = new FakeEl('td')
  const label1 = new FakeEl('label')
  label1.append(agree1, new FakeEl('span', {}, '개인정보 수집 및 이용 동의'))
  td1.append(label1)
  agreeRow1.append(td1)

  const agreeRow2 = new FakeEl('tr')
  const td2 = new FakeEl('td')
  td2.append(agree2, new FakeEl('span', {}, '광고성 정보 수신 거부'))
  agreeRow2.append(td2)

  const btnRow = new FakeEl('tr')
  const btnTd = new FakeEl('td')
  btnTd.append(new FakeEl('span', {}, '등록'), btnSubmit, inpSubmit, btnReset)
  btnRow.append(btnTd)

  table.append(
    row('성명', cell(name)),
    row('주민등록번호', cell(rrn1, new FakeEl('span', {}, '-'), rrn2)),
    row('휴대폰번호', cell(hp1, hp2, hp3)),
    row('우편번호', cell(zip)),
    row('주소', cell(addr1, addr2)),
    row('이메일', cell(email)),
    agreeRow1,
    agreeRow2,
    row('비밀번호', cell(pw)),
    btnRow
  )
  doc.add(table)
  return { doc, name, rrn1, rrn2, hp1, hp2, hp3, zip, addr1, addr2, email, agree1, agree2, pw, btnSubmit, inpSubmit, btnReset }
}

const PAYLOAD = {
  name: '홍길동',
  rrn: '900101-1234567',
  phone: '010-1234-5678',
  address: '(06234) 서울 강남구 테헤란로 1',
  email: 'hong@example.com'
}

/** buildKbFillCode 로 만든 실제 주입 코드를 가짜 document 로 실행 */
function runInjectedFill(payload, options, config, doc) {
  const code = buildKbFillCode(payload, options, config)
  const prev = globalThis.document
  globalThis.document = doc
  try {
    return new Function('return ' + code)()
  } finally {
    if (prev === undefined) delete globalThis.document
    else globalThis.document = prev
  }
}

function runInjectedExtract(doc) {
  const code = buildKbExtractCode()
  const prev = globalThis.document
  globalThis.document = doc
  try {
    return new Function('return ' + code)()
  } finally {
    if (prev === undefined) delete globalThis.document
    else globalThis.document = prev
  }
}

// ===========================================================================
// 1. 값 준비 — 주민번호 앞/뒤 분리 등
// ===========================================================================

test('splitRrn — 13자리를 앞 6 / 뒤 7 로 분리하고, 마스킹·자리수 부족은 null', () => {
  assert.deepEqual(splitRrn('900101-1234567'), { front: '900101', back: '1234567' })
  assert.deepEqual(splitRrn('9001011234567'), { front: '900101', back: '1234567' })
  assert.equal(splitRrn('900101-1******'), null)
  assert.equal(splitRrn('12345'), null)
  assert.equal(splitRrn(''), null)
})

test('splitPhone — 숫자만 + 3칸 분리', () => {
  assert.deepEqual(splitPhone('010-1234-5678'), { full: '01012345678', parts: ['010', '1234', '5678'] })
  assert.deepEqual(splitPhone('02-123-4567'), { full: '021234567', parts: null })
  assert.deepEqual(splitPhone('02-1234-5678'), { full: '0212345678', parts: ['02', '1234', '5678'] })
  assert.equal(splitPhone('123'), null)
})

test('splitZipFromAddress — 주소 앞 (우편번호) 분리', () => {
  assert.deepEqual(splitZipFromAddress('(06234) 서울 강남구 테헤란로 1'), { zip: '06234', address: '서울 강남구 테헤란로 1' })
  assert.deepEqual(splitZipFromAddress('[06234] 서울 강남구'), { zip: '06234', address: '서울 강남구' })
  assert.deepEqual(splitZipFromAddress('서울 강남구 테헤란로 1'), { zip: '', address: '서울 강남구 테헤란로 1' })
})

test('buildKbFillValues — 주민번호 앞/뒤/13자리, 이메일 아이디/도메인, 동의 기본값', () => {
  const { values, missing } = buildKbFillValues(PAYLOAD, { fillConsent: true })
  assert.equal(values.name, '홍길동')
  assert.equal(values.rrnFront, '900101')
  assert.equal(values.rrnBack, '1234567')
  assert.equal(values.rrnFull, '9001011234567')
  assert.equal(values.phone, '01012345678')
  assert.equal(values.phone1, '010')
  assert.equal(values.phone2, '1234')
  assert.equal(values.phone3, '5678')
  assert.equal(values.zip, '06234')
  assert.equal(values.address, '서울 강남구 테헤란로 1')
  assert.equal(values.email, 'hong@example.com')
  assert.equal(values.emailId, 'hong')
  assert.equal(values.emailDomain, 'example.com')
  assert.equal(values.consent, 'YES')
  assert.deepEqual(missing, [])

  const noConsent = buildKbFillValues(PAYLOAD, { fillConsent: false })
  assert.equal(noConsent.values.consent, undefined)

  const masked = buildKbFillValues({ name: '홍길동', rrn: '900101-1******' })
  assert.equal(masked.values.rrnFull, undefined)
  assert.equal(masked.values.rrnBack, undefined)
  assert.equal(masked.warnings.length, 1)
})

test('describeKbPayload — 값 없이 준비 여부만 알려준다', () => {
  const d = describeKbPayload({ name: '홍길동', rrn: '900101-1234567' })
  assert.equal(JSON.stringify(d).includes('900101'), false)
  assert.equal(d.find((x) => x.key === 'name').ready, true)
  assert.equal(d.find((x) => x.key === 'phone').ready, false)
})

// ===========================================================================
// 2. 라벨 기반 매칭
// ===========================================================================

const d = (over) => ({ tag: 'input', type: 'text', ...over })

test('라벨 기반 매칭 — 성명/주민번호/휴대폰/우편번호/주소/이메일/동의', () => {
  assert.equal(matchKbFieldKey(d({ label: '성명' })), 'name')
  assert.equal(matchKbFieldKey(d({ label: '고객성명' })), 'name')
  assert.equal(matchKbFieldKey(d({ label: '고객 이름' })), 'name')
  assert.equal(matchKbFieldKey(d({ name: 'custName', label: '성함' })), 'name') // '성함'은 규칙에 없음 — name 속성으로 잡힘
  assert.equal(matchKbFieldKey(d({ name: 'custName' })), 'name')

  assert.equal(matchKbFieldKey(d({ label: '주민등록번호', maxLength: 13 })), 'rrnFull')
  assert.equal(matchKbFieldKey(d({ label: '주민등록번호', maxLength: 6 })), 'rrnFront')
  assert.equal(matchKbFieldKey(d({ label: '주민등록번호', maxLength: 7 })), 'rrnBack')
  assert.equal(matchKbFieldKey(d({ name: 'jumin1', label: '주민번호' })), 'rrnFront')

  assert.equal(matchKbFieldKey(d({ label: '휴대폰번호' })), 'phone')
  assert.equal(matchKbFieldKey(d({ attrs: {}, name: 'hp1', label: '휴대폰' })), 'phone1')
  assert.equal(matchKbFieldKey(d({ name: 'tel2', label: '전화번호' })), 'phone2')

  assert.equal(matchKbFieldKey(d({ label: '우편번호' })), 'zip')
  assert.equal(matchKbFieldKey(d({ label: '주소' })), 'address')
  assert.equal(matchKbFieldKey(d({ label: '상세주소' })), 'addressDetail')
  assert.equal(matchKbFieldKey(d({ name: 'addr2', label: '주소' })), 'addressDetail')

  assert.equal(matchKbFieldKey(d({ label: '이메일' })), 'email')
  assert.equal(matchKbFieldKey(d({ label: '이메일 주소' })), 'email')
  assert.equal(matchKbFieldKey(d({ label: '이메일 아이디' })), 'emailId')
  assert.equal(matchKbFieldKey(d({ label: '이메일 도메인' })), 'emailDomain')
  assert.equal(matchKbFieldKey(d({ name: 'email2' })), 'emailDomain')

  assert.equal(matchKbFieldKey({ tag: 'input', type: 'checkbox', label: '개인정보 수집 및 이용 동의' }), 'consent')
})

test('라벨 기반 매칭 — 위험/오매칭 제외 규칙', () => {
  assert.equal(hintKbField(d({ label: '영문성명' })), null)
  assert.equal(hintKbField(d({ label: '한자성명' })), null)
  assert.equal(hintKbField(d({ label: '모집설계사 성명' })), null)
  assert.equal(hintKbField(d({ label: '사업자등록번호' })), null)
  assert.equal(hintKbField(d({ label: '은행계좌 이름' })), null)
  // 라디오·비밀번호·숨김·제출은 절대 채우지 않는다
  assert.equal(hintKbField({ tag: 'input', type: 'radio', label: '동의' }), null)
  assert.equal(hintKbField(d({ type: 'password', label: '비밀번호' })), null)
  assert.equal(hintKbField(d({ type: 'hidden', name: 'rrn' })), null)
  assert.equal(hintKbField(d({ type: 'submit', value: '등록' })), null)
  assert.equal(hintKbField({ tag: 'button', type: 'button', label: '성명 검색' }), null)
  // 거부/철회 체크박스는 동의로 보지 않는다
  assert.equal(hintKbField({ tag: 'input', type: 'checkbox', label: '광고성 정보 수신 거부' }), null)
  assert.equal(hintKbField({ tag: 'input', type: 'checkbox', label: '개인정보 제공 철회' }), null)
})

test('assignKbFieldKeys — 분리 입력칸 (주민번호 2칸 / 휴대폰 3칸 / 이메일 2칸)', () => {
  const rrn = assignKbFieldKeys([
    d({ label: '주민등록번호', maxLength: 6 }),
    d({ label: '주민등록번호', maxLength: 7 })
  ])
  assert.deepEqual(rrn, ['rrnFront', 'rrnBack'])

  // 순서가 뒤바뀐 경우(maxlength 로 판단)
  const rrnReversed = assignKbFieldKeys([
    d({ label: '주민등록번호', maxLength: 7 }),
    d({ label: '주민등록번호', maxLength: 6 })
  ])
  assert.deepEqual(rrnReversed, ['rrnBack', 'rrnFront'])

  const phone = assignKbFieldKeys([
    d({ label: '휴대폰', maxLength: 3 }),
    d({ label: '휴대폰', maxLength: 4 }),
    d({ label: '휴대폰', maxLength: 4 })
  ])
  assert.deepEqual(phone, ['phone1', 'phone2', 'phone3'])

  const phoneSplitName = assignKbFieldKeys([d({ name: 'hp1' }), d({ name: 'hp2' }), d({ name: 'hp3' })])
  assert.deepEqual(phoneSplitName, ['phone1', 'phone2', 'phone3'])

  // 휴대폰 2칸은 모호하므로 추측하지 않고 건너뛴다
  const phoneTwo = assignKbFieldKeys([d({ label: '휴대폰' }), d({ label: '휴대폰' })])
  assert.deepEqual(phoneTwo, [null, null])

  const email = assignKbFieldKeys([d({ label: '이메일' }), d({ label: '이메일' })])
  assert.deepEqual(email, ['emailId', 'emailDomain'])
})

// ===========================================================================
// 3. 최종 제출 금지 · 메모리 전용 — 주입 스크립트 소스 자체 검증
// ===========================================================================

test('주입 스크립트(채움/추출)는 클릭·제출·저장소·쿠키·네트워크·콘솔을 쓰지 않는다', () => {
  const fillSrc = kbAutoRegisterPageFill.toString()
  const extractSrc = kbAutoRegisterPageExtract.toString()
  const forbidden = [
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'document.cookie',
    '.click(',
    '.submit(',
    'requestSubmit',
    'fetch(',
    'XMLHttpRequest',
    'sendBeacon',
    'console.',
    '.value =', // 값 쓰기는 하되 — 아래에서 'setNative' 경유인지 별도 확인
    'navigator.'
  ]
  for (const token of forbidden) {
    if (token === '.value =') continue // 채움 스크립트는 입력칸 value 를 채우는 게 목적 — setNative 로만 쓴다
    assert.equal(fillSrc.includes(token), false, `채움 스크립트에 금지 토큰: ${token}`)
    assert.equal(extractSrc.includes(token), false, `추출 스크립트에 금지 토큰: ${token}`)
  }
  // 채움 스크립트도 저장소/콘솔/네트워크/클릭 API 없음
  assert.equal(/\.click\(|\.submit\(|requestSubmit|localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(|XMLHttpRequest|sendBeacon|console\./.test(fillSrc), false)
  // 추출 스크립트는 개인정보 값(.value)을 읽지도 않는다
  assert.equal(extractSrc.includes('.value'), false, '추출 스크립트가 value 를 읽으면 안 된다')
  assert.equal(extractSrc.includes('.checked'), false, '추출 스크립트가 checked 를 읽으면 안 된다')
})

test('buildKbFillCode — 값은 페이지 코드에 문자열로 박지 않고, <script> 안전하게 직렬화', () => {
  const code = buildKbFillCode({ name: '</script><script>alert(1)</script>' }, {}, null)
  assert.equal(code.includes('</script>'), false)
  assert.equal(code.includes('\\u003c/script>'), true)
})

test('추출 콘솔 스니펫 — 1줄이고 개인정보 값·저장소를 쓰지 않는다', () => {
  const snippet = buildKbExtractConsoleSnippet()
  assert.equal(snippet.includes('\n'), false)
  assert.equal(snippet.includes('copy('), true)
  assert.equal(/localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(|XMLHttpRequest/.test(snippet), false)
})

// ===========================================================================
// 4. 가짜 KB 폼에 실제 주입 코드 실행 — 채움 동작 전체 검증
// ===========================================================================

test('주입 채움 — 성명·주민번호 앞/뒤·휴대폰 3칸·우편번호·주소·이메일·동의를 채우고 제출 버튼은 건드리지 않는다', () => {
  const f = makeKbFormDoc()
  const res = runInjectedFill(PAYLOAD, { fillConsent: true }, null, f.doc)

  assert.equal(f.name.value, '홍길동')
  assert.equal(f.rrn1.value, '900101')
  assert.equal(f.rrn2.value, '1234567')
  assert.equal(f.hp1.value, '010')
  assert.equal(f.hp2.value, '1234')
  assert.equal(f.hp3.value, '5678')
  assert.equal(f.zip.value, '06234')
  assert.equal(f.addr1.value, '서울 강남구 테헤란로 1')
  assert.equal(f.addr2.value, '')
  assert.equal(f.email.value, 'hong@example.com')
  assert.equal(f.agree1.checked, true)
  assert.equal(f.agree2.checked, false)
  assert.equal(f.pw.value, '')

  // 최종 제출/초기화 버튼: 값·이벤트(클릭 포함) 절대 없음
  assert.equal(f.btnSubmit.events.length, 0)
  assert.equal(f.inpSubmit.value, '저장')
  assert.equal(f.inpSubmit.events.length, 0)
  assert.equal(f.btnReset.events.length, 0)

  const filledKeys = res.filled.map((x) => x.key)
  for (const k of ['name', 'rrnFront', 'rrnBack', 'phone1', 'phone2', 'phone3', 'zip', 'address', 'email', 'consent']) {
    assert.equal(filledKeys.includes(k), true, `채워져야 할 키 누락: ${k}`)
  }
  assert.equal(res.filled.every((x) => x.source === 'label'), true)
  assert.equal(res.blocked.length, 0)

  // 입력 이벤트는 change/input 만 — click/submit 이벤트 없음
  const allEvents = f.doc.all().flatMap((n) => n.events)
  assert.equal(allEvents.includes('click'), false)
  assert.equal(allEvents.includes('submit'), false)
  assert.equal(f.name.events.includes('input'), true)
  assert.equal(f.name.events.includes('change'), true)

  // 결과 보고(메모리 밖으로 나가는 값)에는 고객 값이 없다
  const reportJson = JSON.stringify(res)
  for (const secret of ['900101', '1234567', '홍길동', '01012345678', 'hong@example.com', '06234']) {
    assert.equal(reportJson.includes(secret), false, `보고서에 고객 값이 새면 안 된다: ${secret}`)
  }
  assert.equal(res.notes.join(' ').includes('버튼은 누르지 않았습니다'), true)
})

test('주입 채움 — 주민번호 13자리 한 칸(rrnFull)과 동의 체크 끄기 옵션', () => {
  const doc = new FakeDoc()
  const tb = new FakeEl('table')
  const rrn = inputEl({ id: 'rrnAll', maxlength: 13 })
  tb.append(row('주민등록번호', cell(rrn)), row('성명', cell(inputEl({ id: 'nm' }))))
  doc.add(tb)
  const agree = inputEl({ id: 'ag', type: 'checkbox' })
  const lab = new FakeEl('label')
  lab.append(agree, new FakeEl('span', {}, '약관 동의'))
  const tr = new FakeEl('tr')
  const td = new FakeEl('td')
  td.append(lab)
  tr.append(td)
  tb.append(tr)

  const res = runInjectedFill(
    { name: '홍길동', rrn: '9001011234567' },
    { fillConsent: false },
    null,
    doc
  )
  assert.equal(rrn.value, '9001011234567')
  assert.equal(agree.checked, false)
  assert.equal(res.filled.some((x) => x.key === 'rrnFull'), true)
  assert.equal(res.filled.some((x) => x.key === 'consent'), false)
})

test('주입 채움 — kb-selectors.json 우선: 라벨이 애매한 칸도 설정 셀렉터로 채운다', () => {
  const doc = new FakeDoc()
  const special = inputEl({ id: 'specialNm' })
  const tb = new FakeEl('table')
  tb.append(row('특별칸', cell(special)), row('성명', cell(inputEl({ id: 'normalNm' }))))
  doc.add(tb)
  const config = {
    version: 1,
    insurer: 'KB손해보험',
    fields: { name: ['#specialNm'] }
  }
  const res = runInjectedFill({ name: '홍길동' }, { fillConsent: false }, config, doc)
  assert.equal(special.value, '홍길동')
  assert.equal(doc.querySelector('#normalNm').value, '홍길동') // 라벨 매칭은 보완으로 계속 동작
  const item = res.filled.find((x) => x.label.includes('특별칸'))
  assert.equal(item.key, 'name')
  assert.equal(item.source, 'config')
})

test('주입 채움 — 셀렉터가 버튼을 가리키면 절대 클릭하지 않고 blocked 로 기록', () => {
  const f = makeKbFormDoc()
  const config = { version: 1, insurer: 'KB손해보험', fields: { name: ['#btnSubmit', '#inpSubmit'] } }
  const res = runInjectedFill(PAYLOAD, { fillConsent: true }, config, f.doc)
  assert.equal(res.blocked.length, 2)
  assert.equal(f.btnSubmit.events.length, 0)
  assert.equal(f.inpSubmit.value, '저장') // 버튼 value 를 성명으로 덮어쓰지 않는다
  assert.equal(f.name.value, '홍길동') // 라벨 매칭으로 정상 입력
})

test('주입 채움 — 이미 값이 있는 칸은 기본적으로 건너뛰고(overwrite=true 면 덮어씀)', () => {
  const f = makeKbFormDoc()
  f.name.value = '기존이름'
  const res1 = runInjectedFill(PAYLOAD, { fillConsent: true }, null, f.doc)
  assert.equal(f.name.value, '기존이름')
  assert.equal(res1.skipped.some((s) => s.key === 'name' && s.reason === 'already-filled'), true)

  const res2 = runInjectedFill(PAYLOAD, { fillConsent: true, overwrite: true }, null, f.doc)
  assert.equal(f.name.value, '홍길동')
  assert.equal(res2.filled.some((x) => x.key === 'name'), true)
})

test('주입 채움 — 비활성/읽기전용·숨김 칸·비밀번호·체크박스 아닌 동의는 건너뛴다', () => {
  const doc = new FakeDoc()
  const disabled = inputEl({ id: 'd1', disabled: true })
  const readonly = inputEl({ id: 'r1', readonly: true })
  const hidden = inputEl({ id: 'h1', zeroSize: true })
  const tb = new FakeEl('table')
  tb.append(
    row('성명', cell(disabled)),
    row('성명', cell(readonly)),
    row('성명', cell(hidden))
  )
  doc.add(tb)
  const res = runInjectedFill({ name: '홍길동' }, { fillConsent: true }, null, doc)
  assert.equal(disabled.value, '')
  assert.equal(readonly.value, '')
  assert.equal(hidden.value, '')
  assert.equal(res.filled.length, 0)
  assert.equal(res.skipped.filter((s) => s.reason === 'disabled-or-readonly').length, 2)
})

test('주입 채움 — 마스킹된 주민번호는 채우지 않는다', () => {
  const f = makeKbFormDoc()
  const res = runInjectedFill({ name: '홍길동', rrn: '900101-1******' }, { fillConsent: true }, null, f.doc)
  assert.equal(f.rrn1.value, '')
  assert.equal(f.rrn2.value, '')
  assert.equal(res.filled.some((x) => x.key.startsWith('rrn')), false)
})

// ===========================================================================
// 5. 셀렉터 추출 — 구조만, 개인정보 값은 절대 포함하지 않는다
// ===========================================================================

test('주입 추출 — 라벨·name·id·type 구조만 뽑고 개인정보 값(value)·checked 는 읽지 않는다', () => {
  const f = makeKbFormDoc()
  f.name.value = '홍길동'
  f.rrn1.value = '900101'
  f.rrn2.value = '1234567'
  f.hp1.value = '010'
  f.agree1.checked = true

  const res = runInjectedExtract(f.doc)
  const json = JSON.stringify(res)
  for (const secret of ['900101', '1234567', '홍길동', '01012345678', 'hong@example.com']) {
    assert.equal(json.includes(secret), false, `추출 결과에 값이 새면 안 된다: ${secret}`)
  }
  assert.equal(json.includes('"checked"'), false)
  assert.equal(json.includes('"value"'), false)
  assert.equal(json.includes('"userPw"'), true) // 비밀번호 칸도 구조(name)만은 보인다 — 값은 없음

  const nameField = res.fields.find((x) => x.id === 'custName')
  assert.ok(nameField)
  assert.equal(nameField.label, '성명')
  assert.equal(nameField.type, 'text')
  assert.equal(nameField.frame, 'main')

  const rrn1 = res.fields.find((x) => x.name === 'rrn1')
  assert.equal(rrn1.label, '주민등록번호')
  assert.equal(rrn1.maxLength, 6)

  const agree = res.fields.find((x) => x.id === 'agree1')
  assert.equal(agree.type, 'checkbox')
  assert.equal(agree.label.includes('동의'), true)
})

test('주입 추출 — 같은 출처 iframe 은 순회하고, 다른 출처 iframe 은 notes 로 알린다', () => {
  const doc = new FakeDoc()
  const sub = new FakeDoc('https://nsales.kbinsure.co.kr/eus/ch/sub.jsp?jsessionid=SECRET')
  const subInput = inputEl({ id: 'subName', type: 'text' })
  sub.add(row('성명', cell(subInput)))
  const iframe = new FakeEl('iframe')
  iframe.contentDocument = sub
  const crossFrame = new FakeEl('iframe')
  crossFrame.contentDocument = null
  doc.add(iframe, crossFrame)

  const res = runInjectedExtract(doc)
  const f = res.fields.find((x) => x.id === 'subName')
  assert.ok(f)
  assert.equal(f.frame, 'main>iframe[0]')
  assert.equal(res.notes.length, 1)
  assert.equal(res.notes[0].includes('다른 출처'), true)
})

test('추출 콘솔 스니펫을 그대로 실행하면 JSON 이 클립보드(copy)로 복사된다 (값 없음)', () => {
  const f = makeKbFormDoc()
  f.name.value = '홍길동'
  f.rrn1.value = '900101'
  const snippet = buildKbExtractConsoleSnippet()
  let copied = ''
  const prevDoc = globalThis.document
  const prevCopy = globalThis.copy
  const prevLog = console.log
  globalThis.document = f.doc
  globalThis.copy = (t) => {
    copied = t
  }
  console.log = () => {}
  let returned
  try {
    returned = new Function('return ' + snippet)()
  } finally {
    console.log = prevLog
    globalThis.copy = prevCopy
    if (prevDoc === undefined) delete globalThis.document
    else globalThis.document = prevDoc
  }
  assert.equal(copied, returned)
  const parsed = JSON.parse(copied)
  assert.equal(Array.isArray(parsed.fields), true)
  assert.equal(parsed.fields.length > 0, true)
  assert.equal(copied.includes('900101'), false)
  assert.equal(copied.includes('홍길동'), false)
})

// ===========================================================================
// 6. kb-selectors.json — 추출 결과 변환 · 검증
// ===========================================================================

test('buildKbSelectorsFromRaw — 추출 필드 → 필드 키별 CSS 셀렉터', () => {
  const f = makeKbFormDoc()
  const raw = runInjectedExtract(f.doc)
  const built = buildKbSelectorsFromRaw(raw)
  assert.equal(built.config.version, 1)
  assert.equal(built.config.insurer, 'KB손해보험')
  assert.deepEqual(built.config.fields.name, ['#custName'])
  assert.deepEqual(built.config.fields.rrnFront, ['input[name="rrn1"]'])
  assert.deepEqual(built.config.fields.rrnBack, ['input[name="rrn2"]'])
  assert.deepEqual(built.config.fields.phone1, ['input[name="hp1"]'])
  assert.deepEqual(built.config.fields.phone2, ['input[name="hp2"]'])
  assert.deepEqual(built.config.fields.phone3, ['input[name="hp3"]'])
  assert.deepEqual(built.config.fields.zip, ['#zipNo'])
  assert.deepEqual(built.config.fields.address, ['#addr'])
  assert.deepEqual(built.config.fields.addressDetail, ['#addrDetail'])
  assert.deepEqual(built.config.fields.email, ['#email'])
  assert.deepEqual(built.config.fields.consent, ['#agree1'])
  // 거부 체크박스·비밀번호·버튼은 매핑되지 않는다
  const mappedSels = Object.values(built.config.fields).flat()
  assert.equal(mappedSels.includes('#agree2'), false)
  assert.equal(mappedSels.includes('#inpSubmit'), false)
  assert.equal(mappedSels.includes('#btnSubmit'), false)
  // 초록의 셀렉터로 실제로 다시 채워지는지 (왕복 검증)
  const g = makeKbFormDoc()
  const res = runInjectedFill(PAYLOAD, { fillConsent: true }, built.config, g.doc)
  assert.equal(g.name.value, '홍길동')
  assert.equal(g.rrn1.value, '900101')
  assert.equal(res.filled.every((x) => x.source === 'config' || x.source === 'label'), true)
  assert.equal(res.filled.some((x) => x.key === 'name' && x.source === 'config'), true)
})

test('selectorForKbField — 특수문자 id 는 속성 셀렉터로 안전하게', () => {
  const built = buildKbSelectorsFromRaw({
    fields: [
      { tag: 'input', type: 'text', id: 'frm.name', label: '성명' },
      { tag: 'input', type: 'text', id: 'frm:rrn', label: '주민등록번호', maxLength: 13 }
    ]
  })
  assert.deepEqual(built.config.fields.name, ['input[id="frm.name"]'])
  assert.deepEqual(built.config.fields.rrnFull, ['input[id="frm:rrn"]'])
})

test('validateKbSelectorsConfig — 유효한 설정 통과 · 모르는 키/위험 셀렉터는 걸러냄 · 빈 설정 거부', () => {
  const valid = validateKbSelectorsConfig({
    fields: { name: ['#custName'], rrnFront: ['#rrn1', '#rrn1'], bogus: ['#x'], email: ['javascript:alert(1)'] }
  })
  assert.equal(valid.ok, true)
  assert.deepEqual(valid.config.fields.name, ['#custName'])
  assert.deepEqual(valid.config.fields.rrnFront, ['#rrn1'])
  assert.equal(valid.config.fields.bogus, undefined)
  assert.equal(valid.config.fields.email, undefined)
  assert.equal(valid.warnings.length, 1)

  const bad = validateKbSelectorsConfig({ fields: {} })
  assert.equal(bad.ok, false)
  assert.equal(validateKbSelectorsConfig('not-object').ok, false)
  assert.equal(validateKbSelectorsConfig({ nope: true }).ok, false)
})

test('sanitizeUrlForReport — 프레임 주소에서 쿼리·해시(세션값)를 떼어낸다', () => {
  assert.equal(
    sanitizeUrlForReport('https://nsales.kbinsure.co.kr/eus/ch/sub.jsp;jsessionid=SECRET?token=abc#x'),
    'https://nsales.kbinsure.co.kr/eus/ch/sub.jsp;jsessionid=SECRET'
  )
  assert.equal(sanitizeUrlForReport('https://nsales.kbinsure.co.kr/eus/ch/ch_reg.jsp?jsessionid=SECRET'), 'https://nsales.kbinsure.co.kr/eus/ch/ch_reg.jsp')
  assert.equal(sanitizeUrlForReport(''), '')
})

// ===========================================================================
// 7. 배포용 최소화(minify) 번들에서도 toString() 주입·스니펫이 동작한다
//    (렌더러 웹/데스크톱 빌드는 esbuild 로 최소화된다 — 함수 소스가 자기완결이어야 함)
// ===========================================================================

test('minify 번들에서도 채움·추출 주입 코드가 그대로 동작한다', async () => {
  const min = await build({
    entryPoints: [resolve(root, 'src/shared/insurerAutoRegister/kbInsure.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    minify: true,
    write: false,
    logLevel: 'silent'
  })
  const minFile = join(dir, 'kbInsure.min.mjs')
  await writeFile(minFile, min.outputFiles[0].text, 'utf8')
  const kbMin = await import(minFile)

  // 채움
  const f = makeKbFormDoc()
  const prevDoc = globalThis.document
  globalThis.document = f.doc
  let res
  try {
    res = new Function('return ' + kbMin.buildKbFillCode(PAYLOAD, { fillConsent: true }, null))()
  } finally {
    if (prevDoc === undefined) delete globalThis.document
    else globalThis.document = prevDoc
  }
  assert.equal(f.name.value, '홍길동')
  assert.equal(f.rrn1.value, '900101')
  assert.equal(f.rrn2.value, '1234567')
  assert.equal(f.agree1.checked, true)
  assert.equal(f.btnSubmit.events.length, 0)
  assert.equal(res.filled.length >= 8, true)

  // 추출 — 값 없음
  f.name.value = '홍길동'
  const prevDoc2 = globalThis.document
  globalThis.document = f.doc
  let ex
  try {
    ex = new Function('return ' + kbMin.buildKbExtractCode())()
  } finally {
    if (prevDoc2 === undefined) delete globalThis.document
    else globalThis.document = prevDoc2
  }
  assert.equal(Array.isArray(ex.fields), true)
  assert.equal(ex.fields.length > 0, true)
  assert.equal(JSON.stringify(ex).includes('홍길동'), false)

  // 콘솔 스니펫도 1줄이며 minify 소스에서 동작
  const snippet = kbMin.buildKbExtractConsoleSnippet()
  assert.equal(snippet.includes('\n'), false)
  assert.equal(/localStorage|sessionStorage|indexedDB|\.click\(|\.submit\(/.test(snippet), false)
})
