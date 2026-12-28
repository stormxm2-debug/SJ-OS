/**
 * 내보험다보여(Credit4U) 아이디 찾기(in0017000779) · 비밀번호 찾기(in0017000780) —
 * 요청 본문 조립 · 단계 이어가기 · 오류 분류 · 엣지 함수 실행 · 비밀 정보 비로그 테스트.
 * 실행: node --test test/credit4uRecovery.test.mjs
 *
 * ★ 합성 더미 데이터만 사용(실고객 정보 없음). 실제 하이픈 API 는 부르지 않는다(fetch 가짜).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-credit4u-rec-'))

async function loadTs(src, tsconfig = 'tsconfig.web.json') {
  const output = await build({ entryPoints: [src], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig, logLevel: 'silent' })
  const file = join(dir, `m-${Math.random().toString(36).slice(2)}.mjs`)
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const E = await loadTs('supabase/functions/hyphen-credit4u-payout/rules.ts')

// 합성 더미 — 실고객 정보 없음
const DUMMY_NAME = '가상홍길동'
const DUMMY_BIRTH = '19900419'
const DUMMY_PHONE = '01012345678'
const DUMMY_CAPTCHA = '482913'
const DUMMY_SMS = '654321'
const DUMMY_TMP_PW = 'tmp-Pass-0001!'
const DUMMY_NEW_PW = 'new-Pass-9999!'
const DUMMY_USER_ID = 'dummycredit4uid'
const FIXED_TR = 'tr-0000-aaaa-bbbb-cccc'
const CAPTCHA_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
// 원본 JPEG base64(접두어 없음) — 하이픈 캡차 응답 회귀용 더미
const RAW_JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='

const baseId = {
  userName: DUMMY_NAME,
  birth: DUMMY_BIRTH,
  gender: '1',
  mobileCo: 'SKT',
  authType: 'mobile'
}

// ─────────────────────────────────────────────────────────────────────────────
// 통신사·방식 매핑
// ─────────────────────────────────────────────────────────────────────────────

test('통신사 코드 매핑: SKT/KTF/LGT/SKM/KTM/LGM (KT→KTF, LG/LG U+→LGT, 알뜰폰 포함)', () => {
  assert.equal(E.normalizeMobileCo('SKT'), 'SKT')
  assert.equal(E.normalizeMobileCo('KT'), 'KTF')
  assert.equal(E.normalizeMobileCo('ktf'), 'KTF')
  assert.equal(E.normalizeMobileCo('LG'), 'LGT')
  assert.equal(E.normalizeMobileCo('LG U+'), 'LGT')
  assert.equal(E.normalizeMobileCo('lgu+'), 'LGT')
  assert.equal(E.normalizeMobileCo('SKM'), 'SKM')
  assert.equal(E.normalizeMobileCo('SKT 알뜰폰'), 'SKM')
  assert.equal(E.normalizeMobileCo('KTM'), 'KTM')
  assert.equal(E.normalizeMobileCo('KT 알뜰폰'), 'KTM')
  assert.equal(E.normalizeMobileCo('LGM'), 'LGM')
  assert.equal(E.normalizeMobileCo('LG U+ 알뜰폰'), 'LGM')
  assert.equal(E.normalizeMobileCo('알수없음'), null)
  assert.equal(E.normalizeMobileCo(''), null)
  assert.deepEqual([...E.RECOVERY_MOBILE_COS], ['SKT', 'KTF', 'LGT', 'SKM', 'KTM', 'LGM'])
  // 화면 선택지 라벨은 알기 쉽게, 값은 문서 코드
  assert.deepEqual(
    E.RECOVERY_MOBILE_CO_OPTIONS.map((o) => o.value),
    ['SKT', 'KTF', 'LGT', 'SKM', 'KTM', 'LGM']
  )
  assert.equal(E.normalizeAuthType('SMS'), 'mobile')
  assert.equal(E.normalizeAuthType('pass'), 'app')
  assert.equal(E.normalizeAuthType('app'), 'app')
  assert.equal(E.normalizeAuthType('기타'), null)
  assert.equal(E.normalizeSendMethod('휴대폰'), 'mobile')
  assert.equal(E.normalizeSendMethod('email'), 'email')
  assert.equal(E.normalizeSendMethod(''), null)
  assert.equal(E.normalizeBirth('1990-04-19'), '19900419')
  assert.equal(E.normalizeBirth('19900230'), '') // 2월 30일 없음
  assert.equal(E.normalizeMobileNo('010-1234-5678'), '01012345678')
  assert.equal(E.normalizeMobileNo('1012345678'), '01012345678')
  assert.equal(E.normalizeMobileNo('12345'), '')
})

// ─────────────────────────────────────────────────────────────────────────────
// 요청 본문 조립 — 아이디 찾기
// ─────────────────────────────────────────────────────────────────────────────

test('아이디 찾기 init: 문서 필드만 — step·userName·birth·gender·mobileCo·authType, URL in0017000779, next=captcha', () => {
  const out = E.buildRecoveryRequest('find_id', { step: 'init', ...baseId, mobileCo: 'KT' }, () => FIXED_TR)
  assert.equal(out.ok, true)
  assert.equal(out.value.url, 'https://api.hyphen.im/in0017000779')
  assert.equal(out.value.step, 'init')
  assert.equal(out.value.next, 'captcha')
  assert.equal(out.value.userTrNo, FIXED_TR)
  assert.deepEqual(out.value.body, {
    step: 'init',
    userName: DUMMY_NAME,
    birth: DUMMY_BIRTH,
    gender: '1',
    mobileCo: 'KTF',
    authType: 'mobile'
  })
  // init 에는 다음 단계 전용 필드가 들어가지 않는다
  for (const k of ['mobileNo', 'step_data', 'step_input', 'proxy', 'sendMethod', 'userId', 'tmpPw', 'userPw']) {
    assert.equal(k in out.value.body, false, `init 본문에 ${k} 가 들어가면 안 됨`)
  }
})

test('아이디 찾기 captcha: mobileNo·step_data·step_input·proxy 포함 + 이전 응답 userTrNo 이어 보내기', () => {
  const out = E.buildRecoveryRequest(
    'find_id',
    { step: 'captcha', ...baseId, mobileNo: '010-1234-5678', step_data: 'SD-1', step_input: DUMMY_CAPTCHA, proxy: 'PX-1', userTrNo: FIXED_TR },
    () => 'NEW-UUID-SHOULD-NOT-BE-USED'
  )
  assert.equal(out.ok, true)
  assert.equal(out.value.userTrNo, FIXED_TR)
  assert.equal(out.value.next, 'sms')
  assert.deepEqual(out.value.body, {
    step: 'captcha',
    userName: DUMMY_NAME,
    birth: DUMMY_BIRTH,
    gender: '1',
    mobileCo: 'SKT',
    authType: 'mobile',
    mobileNo: DUMMY_PHONE,
    step_data: 'SD-1',
    step_input: DUMMY_CAPTCHA,
    proxy: 'PX-1'
  })
  // userTrNo 가 없거나 형식이 이상하면 새 거래고유번호
  const fresh = E.buildRecoveryRequest('find_id', { step: 'init', ...baseId }, () => FIXED_TR)
  assert.equal(fresh.value.userTrNo, FIXED_TR)
  const weird = E.buildRecoveryRequest('find_id', { step: 'init', ...baseId, userTrNo: 'bad value!!' }, () => FIXED_TR)
  assert.equal(weird.value.userTrNo, FIXED_TR)
})

test('아이디 찾기 sms: step_data·step_input·proxy·sendMethod 포함(문자), next=done, userId 없음', () => {
  const out = E.buildRecoveryRequest(
    'find_id',
    { step: 'sms', ...baseId, step_data: 'SD-2', step_input: DUMMY_SMS, proxy: 'PX-2', sendMethod: 'mobile', userTrNo: FIXED_TR }
  )
  assert.equal(out.ok, true)
  assert.equal(out.value.next, 'done')
  assert.deepEqual(out.value.body, {
    step: 'sms',
    userName: DUMMY_NAME,
    birth: DUMMY_BIRTH,
    gender: '1',
    mobileCo: 'SKT',
    authType: 'mobile',
    step_data: 'SD-2',
    step_input: DUMMY_SMS,
    proxy: 'PX-2',
    sendMethod: 'mobile'
  })
  assert.equal('userId' in out.value.body, false)
  // 이메일 발송도 허용
  const email = E.buildRecoveryRequest('find_id', {
    step: 'sms', ...baseId, step_data: 'SD-2', step_input: DUMMY_SMS, proxy: 'PX-2', sendMethod: 'email'
  })
  assert.equal(email.ok, true)
  assert.equal(email.value.body.sendMethod, 'email')
  // PASS(app) 는 인증번호 없이 진행할 수 있다
  const app = E.buildRecoveryRequest('find_id', {
    step: 'sms', ...baseId, authType: 'app', step_data: 'SD-2', proxy: 'PX-2', sendMethod: 'mobile'
  })
  assert.equal(app.ok, true)
  assert.equal('step_input' in app.value.body, false)
  assert.equal(app.value.body.authType, 'app')
  // 아이디 찾기는 change 단계가 없다
  const noChange = E.buildRecoveryRequest('find_id', { step: 'change', ...baseId, userId: DUMMY_USER_ID, tmpPw: DUMMY_TMP_PW, userPw: DUMMY_NEW_PW, proxy: 'PX-3' })
  assert.equal(noChange.ok, false)
  assert.equal(noChange.code, 'INPUT_INVALID')
})

// ─────────────────────────────────────────────────────────────────────────────
// 요청 본문 조립 — 비밀번호 찾기
// ─────────────────────────────────────────────────────────────────────────────

test('비밀번호 찾기: URL in0017000780, sms 는 userId 필수 · next=change', () => {
  const out = E.buildRecoveryRequest('find_pw', {
    step: 'sms', ...baseId, step_data: 'SD-2', step_input: DUMMY_SMS, proxy: 'PX-2', sendMethod: 'mobile', userId: DUMMY_USER_ID
  })
  assert.equal(out.ok, true)
  assert.equal(out.value.url, 'https://api.hyphen.im/in0017000780')
  assert.equal(out.value.next, 'change')
  assert.equal(out.value.body.userId, DUMMY_USER_ID)
  assert.equal(out.value.body.step_input, DUMMY_SMS)

  const missingUserId = E.buildRecoveryRequest('find_pw', {
    step: 'sms', ...baseId, step_data: 'SD-2', step_input: DUMMY_SMS, proxy: 'PX-2', sendMethod: 'mobile'
  })
  assert.equal(missingUserId.ok, false)
  assert.match(missingUserId.error, /아이디/)
})

test('비밀번호 찾기 change: tmpPw·userPw·userId·proxy(+있으면 step_data) — next=done', () => {
  const out = E.buildRecoveryRequest('find_pw', {
    step: 'change',
    ...baseId,
    mobileCo: 'LGM',
    userId: DUMMY_USER_ID,
    tmpPw: DUMMY_TMP_PW,
    userPw: DUMMY_NEW_PW,
    proxy: 'PX-3',
    step_data: 'SD-3',
    userTrNo: FIXED_TR
  })
  assert.equal(out.ok, true)
  assert.equal(out.value.next, 'done')
  assert.equal(out.value.userTrNo, FIXED_TR)
  assert.deepEqual(out.value.body, {
    step: 'change',
    userName: DUMMY_NAME,
    birth: DUMMY_BIRTH,
    gender: '1',
    mobileCo: 'LGM',
    authType: 'mobile',
    userId: DUMMY_USER_ID,
    tmpPw: DUMMY_TMP_PW,
    userPw: DUMMY_NEW_PW,
    proxy: 'PX-3',
    step_data: 'SD-3'
  })
  // step_data 없이도 변경 요청 가능
  const noStepData = E.buildRecoveryRequest('find_pw', {
    step: 'change', ...baseId, userId: DUMMY_USER_ID, tmpPw: DUMMY_TMP_PW, userPw: DUMMY_NEW_PW, proxy: 'PX-3'
  })
  assert.equal(noStepData.ok, true)
  assert.equal('step_data' in noStepData.value.body, false)

  for (const [label, patch] of [
    ['임시비밀번호 누락', { tmpPw: '  ' }],
    ['새 비밀번호 누락', { userPw: '' }],
    ['아이디 누락', { userId: '' }],
    ['proxy 누락', { proxy: '' }]
  ]) {
    const bad = E.buildRecoveryRequest('find_pw', {
      step: 'change', ...baseId, userId: DUMMY_USER_ID, tmpPw: DUMMY_TMP_PW, userPw: DUMMY_NEW_PW, proxy: 'PX-3', ...patch
    })
    assert.equal(bad.ok, false, label)
    assert.equal(bad.code, 'INPUT_INVALID')
  }
})

test('입력 검증: 빠진 항목마다 안내를 돌려주고, 오류 문구에 입력값을 되풀이하지 않는다', () => {
  const cases = [
    [{ ...baseId, userName: '  ' }, /성명/],
    [{ ...baseId, birth: '19900230' }, /생년월일/],
    [{ ...baseId, gender: '' }, /성별/],
    [{ ...baseId, gender: '12' }, /성별/],
    [{ ...baseId, mobileCo: '알수없음' }, /통신사/],
    [{ ...baseId, authType: '?' }, /본인인증/],
    [{ step: 'nope', ...baseId }, /단계/]
  ]
  for (const [patch, re] of cases) {
    const out = E.buildRecoveryRequest('find_id', { step: 'init', ...patch })
    assert.equal(out.ok, false)
    assert.match(out.error, re)
  }
  const secretBirth = '19909999'
  const badBirth = E.buildRecoveryRequest('find_id', { step: 'init', ...baseId, birth: secretBirth })
  assert.equal(badBirth.ok, false)
  assert.ok(!badBirth.error.includes(secretBirth), '오류 문구에 입력한 생년월일이 되풀이되면 안 됨')
  const badPhone = E.buildRecoveryRequest('find_id', { step: 'captcha', ...baseId, mobileNo: '123', step_data: 'SD', step_input: '1', proxy: 'PX' })
  assert.equal(badPhone.ok, false)
  assert.ok(!badPhone.error.includes('123'))
  // captcha 단계 필수값
  for (const patch of [{ step_data: '' }, { proxy: '' }, { step_input: '' }, { mobileNo: '' }]) {
    const bad = E.buildRecoveryRequest('find_id', {
      step: 'captcha', ...baseId, mobileNo: DUMMY_PHONE, step_data: 'SD-1', step_input: DUMMY_CAPTCHA, proxy: 'PX-1', ...patch
    })
    assert.equal(bad.ok, false)
  }
  // sms 단계 필수값
  for (const patch of [{ step_data: '' }, { proxy: '' }, { sendMethod: '' }, { step_input: '' }]) {
    const bad = E.buildRecoveryRequest('find_id', {
      step: 'sms', ...baseId, step_data: 'SD-2', step_input: DUMMY_SMS, proxy: 'PX-2', sendMethod: 'mobile', ...patch
    })
    assert.equal(bad.ok, false)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// 응답 판정
// ─────────────────────────────────────────────────────────────────────────────

test('응답 판정: init 응답 — step_data·proxy·보안문자(data URL) 정규화, 다음 단계 안내', () => {
  const ok = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: {
        common: { userTrNo: 'u1', hyphenTrNo: 'h1', errYn: '', errCd: '', errMsg: '' },
        data: { step_data: 'SD-1', captcha_img: CAPTCHA_B64, proxy: 'PX-1' }
      }
    },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(ok.kind, 'ok')
  assert.equal(ok.stepData, 'SD-1')
  assert.equal(ok.proxy, 'PX-1')
  assert.equal(ok.captchaImage, `data:image/png;base64,${CAPTCHA_B64}`)
  // data URL 그대로 와도 허용, 외부 URL 은 버린다
  const dataUri = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: { common: { errYn: 'N' }, data: { step_data: 'SD', proxy: 'PX', captcha_img: `data:image/jpg;base64,${CAPTCHA_B64}` } }
    },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(dataUri.captchaImage, `data:image/jpeg;base64,${CAPTCHA_B64}`)
  const external = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: { common: { errYn: 'N' }, data: { step_data: '', proxy: '', captcha_img: 'https://evil.example/x.png' } }
    },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(external.kind, 'error')
  assert.equal(external.code, 'NO_STEP_DATA')

  // init 인데 step_data 도 보안문자도 없음 → NO_STEP_DATA
  const empty = E.classifyRecovery(
    { ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '', payload: { common: { errYn: 'N' }, data: {} } },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(empty.kind, 'error')
  assert.equal(empty.code, 'NO_STEP_DATA')
})

test('응답 판정: 오류 코드 — 네트워크·HTML/non-JSON·HTTP·errYn, errMsg 에 섞인 개인정보는 *** 로 가린다', () => {
  const net = E.classifyRecovery({ ok: false, status: 0, contentType: '', isJson: false, jsonError: 'NETWORK', payload: null }, { action: 'find_id', step: 'init' })
  assert.equal(net.kind, 'error')
  assert.equal(net.code, 'HYPHEN_NETWORK')
  const html = E.classifyRecovery(
    { ok: false, status: 403, contentType: 'text/html', isJson: false, jsonError: 'INVALID_JSON', payload: null },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(html.code, 'HYPHEN_HTML_OR_NON_JSON')
  const http = E.classifyRecovery(
    { ok: false, status: 500, contentType: 'application/json', isJson: true, jsonError: '', payload: { common: { errCd: 'E500' } } },
    { action: 'find_pw', step: 'change' }
  )
  assert.equal(http.code, 'HYPHEN_HTTP_500')
  assert.ok(http.message.includes('비밀번호 찾기'))
  const logical = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: { common: { errYn: 'Y', errCd: 'C401', errMsg: `가입자 ${DUMMY_NAME} 연락처 ${DUMMY_PHONE} 불일치` } }
    },
    { action: 'find_pw', step: 'sms', secrets: [DUMMY_NAME, DUMMY_PHONE, DUMMY_USER_ID, DUMMY_TMP_PW, DUMMY_NEW_PW] }
  )
  assert.equal(logical.kind, 'error')
  assert.equal(logical.code, 'HYPHEN_ERROR')
  assert.ok(logical.message.includes('C401'))
  assert.ok(!logical.message.includes(DUMMY_NAME))
  assert.ok(!logical.message.includes(DUMMY_PHONE))
  assert.equal(logical.errCd, 'C401')
})

test('응답 판정: 보안문자 오답처럼 새 문제가 같이 오면 challenge 로 돌려준다', () => {
  const wrong = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: {
        common: { errYn: 'Y', errCd: 'C002', errMsg: '보안문자가 일치하지 않습니다.' },
        data: { step_data: 'SD-NEW', proxy: 'PX-NEW', captcha_img: CAPTCHA_B64 }
      }
    },
    { action: 'find_id', step: 'captcha', secrets: [DUMMY_CAPTCHA] }
  )
  assert.equal(wrong.kind, 'error')
  assert.equal(wrong.code, 'HYPHEN_ERROR')
  assert.equal(wrong.challenge.stepData, 'SD-NEW')
  assert.equal(wrong.challenge.proxy, 'PX-NEW')
  assert.equal(wrong.challenge.captchaImage, `data:image/png;base64,${CAPTCHA_B64}`)
})

test('보안문자 이미지 정규화: 원본 base64 매직 판별(PNG/JPEG/GIF/WebP/BMP), 줄바꿈·URL-safe·jpg→jpeg 정리, 위험 형식 거부', () => {
  assert.equal(E.normalizeRecoveryCaptchaImage(CAPTCHA_B64), `data:image/png;base64,${CAPTCHA_B64}`)
  assert.equal(E.normalizeRecoveryCaptchaImage(RAW_JPEG_B64), `data:image/jpeg;base64,${RAW_JPEG_B64}`)
  const withBreaks = `iVBORw0KGgo\n${CAPTCHA_B64.slice(11, 30)}\r\n${CAPTCHA_B64.slice(30)}`
  assert.equal(E.normalizeRecoveryCaptchaImage(withBreaks), `data:image/png;base64,${CAPTCHA_B64}`)
  const urlSafe = RAW_JPEG_B64.replace(/\+/g, '-').replace(/\//g, '_')
  assert.equal(E.normalizeRecoveryCaptchaImage(urlSafe), `data:image/jpeg;base64,${RAW_JPEG_B64}`)
  assert.equal(E.normalizeRecoveryCaptchaImage(`data:image/jpg;base64,${RAW_JPEG_B64}`), `data:image/jpeg;base64,${RAW_JPEG_B64}`)
  assert.equal(
    E.normalizeRecoveryCaptchaImage(`data:image/png;base64,${CAPTCHA_B64.slice(0, 20)}\n${CAPTCHA_B64.slice(20)}`),
    `data:image/png;base64,${CAPTCHA_B64}`
  )
  assert.equal(
    E.normalizeRecoveryCaptchaImage('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='),
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  )
  assert.equal(
    E.normalizeRecoveryCaptchaImage('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'),
    'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'
  )
  assert.equal(E.normalizeRecoveryCaptchaImage('Qk0eAAAAAAAAAA=='), 'data:image/bmp;base64,Qk0eAAAAAAAAAA==')
  // 위험 형식·외부 URL 은 거부한다
  for (const bad of [
    'http://evil.example/x.png',
    'https://evil.example/x.png',
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zy8+',
    '<svg onload=alert(1)>',
    'data:text/html;base64,PHNjcmlwdD4=',
    '',
    '   '
  ]) {
    assert.equal(E.normalizeRecoveryCaptchaImage(bad), '', bad)
  }
  // 매직 없는 짧은 원본 base64 는 버리고, 100자 이상이면 PNG 로 본다
  assert.equal(E.normalizeRecoveryCaptchaImage('AAAA'), '')
  const longUnknown = 'A'.repeat(104)
  assert.equal(E.normalizeRecoveryCaptchaImage(longUnknown), `data:image/png;base64,${longUnknown}`)
})

test('응답 판정: 실제 운영 시나리오 — errYn:Y + L0002-100 "캡차인증 요청 완료" + 원본 base64 보안문자는 실패가 아닌 성공', () => {
  const live = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: {
        common: { errYn: 'Y', errCd: 'L0002-100', errMsg: '캡차인증 요청 완료' },
        data: { step_data: 'SD-LIVE', proxy: 'PX-LIVE', captcha_img: RAW_JPEG_B64 }
      }
    },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(live.kind, 'ok')
  assert.equal(live.stepData, 'SD-LIVE')
  assert.equal(live.proxy, 'PX-LIVE')
  assert.equal(live.captchaImage, `data:image/jpeg;base64,${RAW_JPEG_B64}`)
  assert.equal(live.errCd, 'L0002-100')
  assert.equal(live.message, '캡차인증 요청 완료')

  // 원본 PNG base64 + '본인인증 요청 완료' 안내도 성공
  const pngLive = E.classifyRecovery(
    {
      ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '',
      payload: {
        common: { errYn: 'Y', errCd: 'L0002-100', errMsg: '본인인증 요청 완료' },
        data: { step_data: 'SD-1', proxy: 'PX-1', captcha_img: CAPTCHA_B64 }
      }
    },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(pngLive.kind, 'ok')
  assert.equal(pngLive.captchaImage, `data:image/png;base64,${CAPTCHA_B64}`)

  // captcha 단계에서 '본인인증 요청 완료 · 인증번호 발송' + 다음 step_data → 성공(captcha → sms)
  const nextStep = E.classifyRecovery(
    {
      ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '',
      payload: {
        common: { errYn: 'Y', errCd: 'L0002-200', errMsg: '인증번호 발송' },
        data: { step_data: 'SD-2', proxy: 'PX-2' }
      }
    },
    { action: 'find_id', step: 'captcha' }
  )
  assert.equal(nextStep.kind, 'ok')
  assert.equal(nextStep.stepData, 'SD-2')

  // 데이터 없이 L0002-100 만 오면 성공으로 보지 않는다
  const noData = E.classifyRecovery(
    {
      ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '',
      payload: { common: { errYn: 'Y', errCd: 'L0002-100', errMsg: '캡차인증 요청 완료' }, data: {} }
    },
    { action: 'find_id', step: 'init' }
  )
  assert.equal(noData.kind, 'error')
  assert.equal(noData.code, 'HYPHEN_ERROR')

  // 실패 문구가 섞이면 코드가 같아도 오류(보안문자 불일치) + 새 challenge 첨부
  const mismatch = E.classifyRecovery(
    {
      ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '',
      payload: {
        common: { errYn: 'Y', errCd: 'L0002-100', errMsg: '보안문자 불일치 — 다시 요청 완료' },
        data: { step_data: 'SD-NEW', proxy: 'PX-NEW', captcha_img: CAPTCHA_B64 }
      }
    },
    { action: 'find_id', step: 'captcha' }
  )
  assert.equal(mismatch.kind, 'error')
  assert.equal(mismatch.code, 'HYPHEN_ERROR')
  assert.equal(mismatch.challenge.stepData, 'SD-NEW')
  assert.equal(mismatch.challenge.captchaImage, `data:image/png;base64,${CAPTCHA_B64}`)
})

test('응답 판정: 최종 단계 — 아이디 찾기 응답에 userId 가 오면 foundId (문서 밖 필드는 버림), 없으면 빈 값', () => {
  const withId = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: { common: { errYn: 'N' }, data: { userId: DUMMY_USER_ID, step_data: 'SD-3', proxy: 'PX-3', secret: 'x' } }
    },
    { action: 'find_id', step: 'sms' }
  )
  assert.equal(withId.kind, 'ok')
  assert.equal(withId.foundId, DUMMY_USER_ID)
  const withoutId = E.classifyRecovery(
    { ok: true, status: 200, contentType: 'application/json', isJson: true, jsonError: '', payload: { common: { errYn: 'N' }, data: null } },
    { action: 'find_id', step: 'sms' }
  )
  assert.equal(withoutId.kind, 'ok')
  assert.equal(withoutId.foundId, '')
  assert.equal(withoutId.stepData, '')
  // 비밀번호 찾기에서는 data.userId 를 foundId 로 쓰지 않는다
  const pw = E.classifyRecovery(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: { common: { errYn: 'N' }, data: { userId: DUMMY_USER_ID } }
    },
    { action: 'find_pw', step: 'sms' }
  )
  assert.equal(pw.foundId, '')
})

test('로그 메타: action·step·code·상태·키 이름만 — 개인정보·본문·errMsg 는 없다', () => {
  const meta = E.recoveryLogMeta(
    {
      ok: true,
      status: 200,
      contentType: 'application/json',
      isJson: true,
      jsonError: '',
      payload: { common: { errMsg: DUMMY_PHONE }, data: { step_data: 'SD-1' } }
    },
    'find_pw',
    'change',
    'HYPHEN_ERROR',
    'C401'
  )
  assert.deepEqual(Object.keys(meta).sort(), ['action', 'code', 'contentType', 'dataKeys', 'errCd', 'status', 'step', 'topKeys'])
  const text = JSON.stringify(meta)
  for (const secret of [DUMMY_NAME, DUMMY_BIRTH, DUMMY_PHONE, DUMMY_TMP_PW, DUMMY_NEW_PW, DUMMY_USER_ID, 'SD-1']) {
    assert.ok(!text.includes(secret), `로그 메타에 ${secret} 가 들어가면 안 됨`)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// 엣지 함수 실행 (가짜 fetch·가짜 supabase auth — 실제 API 안 부름)
// ─────────────────────────────────────────────────────────────────────────────

const edgeBundle = await build({
  entryPoints: [join(root, 'supabase/functions/hyphen-credit4u-payout/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-edge-deps',
      setup(b) {
        b.onResolve({ filter: /^jsr:/ }, (a) => ({ path: a.path, namespace: 'edge-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'edge-stub' }, () => ({
          loader: 'js',
          contents: 'export const createClient = () => globalThis.__edgeClient'
        }))
      }
    }
  ]
})
const edgeFile = join(dir, 'edge.mjs')
await writeFile(edgeFile, edgeBundle.outputFiles[0].text, 'utf8')

const EDGE_ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', HYPHEN_USER_ID: 'hyphen-u', HYPHEN_HKEY: 'hyphen-h' }
let edgeHandler = null
globalThis.Deno = { env: { get: (k) => EDGE_ENV[k] }, serve: (h) => { edgeHandler = h } }
let edgeAuthOn = true
globalThis.__edgeClient = { auth: { getUser: async () => ({ data: { user: edgeAuthOn ? { id: 'staff-1' } : null } }) } }
await import(pathToFileURL(edgeFile).href)

const logs = []
const realConsoleError = console.error
const realConsoleLog = console.log
console.error = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
console.log = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))

function edgeRequest(body, { auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (auth) headers.Authorization = 'Bearer dummy-staff-jwt'
  return new Request('https://edge.test/hyphen-credit4u-payout', { method: 'POST', headers, body: JSON.stringify(body) })
}
function hyphenJson(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('엣지 실행: 로그인 없으면 401 · 하이픈을 부르지 않는다', async () => {
  edgeAuthOn = false
  let called = 0
  globalThis.fetch = async () => { called += 1; throw new Error('must not call') }
  const res = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId }))
  assert.equal(res.status, 401)
  assert.equal((await res.json()).code, 'NEED_LOGIN')
  assert.equal(called, 0)
  edgeAuthOn = true
})

test('엣지 실행: 잘못된 action·입력 누락은 400, 하이픈을 부르지 않는다', async () => {
  let called = 0
  globalThis.fetch = async () => { called += 1; throw new Error('must not call') }
  const unknown = await edgeHandler(edgeRequest({ action: 'delete_all', step: 'init', ...baseId }))
  assert.equal(unknown.status, 400)
  assert.equal((await unknown.json()).code, 'INPUT_INVALID')
  const missing = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId, userName: '' }))
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, 'INPUT_INVALID')
  const badStep = await edgeHandler(edgeRequest({ action: 'find_id', step: 'change', ...baseId, userId: DUMMY_USER_ID, tmpPw: DUMMY_TMP_PW, userPw: DUMMY_NEW_PW, proxy: 'PX' }))
  assert.equal(badStep.status, 400)
  assert.equal(called, 0)
})

test('엣지 실행: 아이디 찾기 3단계 — in0017000779, 헤더·본문 정확, step_data·proxy·userTrNo 이어 보내기', async () => {
  delete EDGE_ENV.HYPHEN_USE_TESTBED
  logs.length = 0
  const calls = []
  const payloads = [
    { common: { userTrNo: 'u1', hyphenTrNo: 'h1', errYn: 'N', errCd: '', errMsg: '' }, data: { step_data: 'SD-1', captcha_img: CAPTCHA_B64, proxy: 'PX-1' } },
    { common: { errYn: 'N', errCd: '', errMsg: '' }, data: { step_data: 'SD-2', proxy: 'PX-2' } },
    { common: { errYn: 'N', errCd: '', errMsg: '' }, data: { userId: DUMMY_USER_ID, step_data: 'SD-3', proxy: 'PX-3' } }
  ]
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return hyphenJson(payloads[calls.length - 1])
  }

  // 1) init — 통신사는 KT 표기를 보내도 KTF 코드로 나간다
  const r1 = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId, mobileCo: 'KT' }))
  const j1 = await r1.json()
  assert.equal(r1.status, 200)
  assert.equal(j1.ok, true)
  assert.equal(j1.action, 'find_id')
  assert.equal(j1.step, 'init')
  assert.equal(j1.next, 'captcha')
  assert.equal(j1.stepData, 'SD-1')
  assert.equal(j1.proxy, 'PX-1')
  assert.equal(j1.captchaImage, `data:image/png;base64,${CAPTCHA_B64}`)
  assert.match(j1.userTrNo, /^[0-9a-f-]{36}$/i)
  assert.equal(j1.testbed, false)
  assert.equal(calls[0].url, 'https://api.hyphen.im/in0017000779')
  assert.equal(calls[0].init.method, 'POST')
  const h1 = calls[0].init.headers
  assert.equal(h1['Content-Type'], 'application/json')
  assert.equal(h1['User-Id'], 'hyphen-u')
  assert.equal(h1['Hkey'], 'hyphen-h')
  assert.equal(h1['user-tr-no'], j1.userTrNo)
  assert.equal('Hyphen-Gustation' in h1, false, '운영에서는 Hyphen-Gustation 을 넣지 않는다')
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    step: 'init', userName: DUMMY_NAME, birth: DUMMY_BIRTH, gender: '1', mobileCo: 'KTF', authType: 'mobile'
  })

  // 2) captcha — 이전 응답의 step_data·proxy·userTrNo 를 그대로 이어 보낸다
  const r2 = await edgeHandler(
    edgeRequest({
      action: 'find_id', step: 'captcha', ...baseId, mobileCo: 'KTF', mobileNo: '010-1234-5678',
      step_data: j1.stepData, step_input: DUMMY_CAPTCHA, proxy: j1.proxy, userTrNo: j1.userTrNo
    })
  )
  const j2 = await r2.json()
  assert.equal(j2.ok, true)
  assert.equal(j2.next, 'sms')
  assert.equal(j2.stepData, 'SD-2')
  assert.equal(j2.proxy, 'PX-2')
  assert.equal(j2.captchaImage, '')
  assert.equal(j2.userTrNo, j1.userTrNo)
  assert.equal(calls[1].init.headers['user-tr-no'], j1.userTrNo, '거래고유번호를 이어 쓴다')
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    step: 'captcha', userName: DUMMY_NAME, birth: DUMMY_BIRTH, gender: '1', mobileCo: 'KTF', authType: 'mobile',
    mobileNo: DUMMY_PHONE, step_data: 'SD-1', step_input: DUMMY_CAPTCHA, proxy: 'PX-1'
  })

  // 3) sms — 아이디 발송
  const r3 = await edgeHandler(
    edgeRequest({
      action: 'find_id', step: 'sms', ...baseId, mobileCo: 'KTF',
      step_data: j2.stepData, step_input: DUMMY_SMS, proxy: j2.proxy, sendMethod: 'mobile', userTrNo: j2.userTrNo
    })
  )
  const j3 = await r3.json()
  assert.equal(j3.ok, true)
  assert.equal(j3.next, 'done')
  assert.equal(j3.foundId, DUMMY_USER_ID)
  assert.equal(calls[2].url, 'https://api.hyphen.im/in0017000779')
  assert.deepEqual(JSON.parse(calls[2].init.body), {
    step: 'sms', userName: DUMMY_NAME, birth: DUMMY_BIRTH, gender: '1', mobileCo: 'KTF', authType: 'mobile',
    step_data: 'SD-2', step_input: DUMMY_SMS, proxy: 'PX-2', sendMethod: 'mobile'
  })
})

test('엣지 실행: 비밀번호 찾기 — in0017000780, sms 뒤 change(tmpPw·userPw)로 새 비밀번호 변경', async () => {
  logs.length = 0
  const calls = []
  const payloads = [
    { common: { errYn: 'N' }, data: { step_data: 'PSD-1', captcha_img: CAPTCHA_B64, proxy: 'PPX-1' } },
    { common: { errYn: 'N' }, data: { step_data: 'PSD-2', proxy: 'PPX-2' } },
    { common: { errYn: 'N' }, data: { step_data: 'PSD-3', proxy: 'PPX-3' } },
    { common: { errYn: 'N', hyphenTrNo: 'DONE' }, data: null }
  ]
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return hyphenJson(payloads[calls.length - 1])
  }

  const r1 = await edgeHandler(edgeRequest({ action: 'find_pw', step: 'init', ...baseId, mobileCo: 'LGM', authType: 'app', userId: DUMMY_USER_ID }))
  const j1 = await r1.json()
  assert.equal(j1.ok, true)
  assert.equal(j1.next, 'captcha')
  assert.equal(calls[0].url, 'https://api.hyphen.im/in0017000780')
  // init 본문에는 userId 가 들어가지 않는다(sms 단계 전용)
  assert.equal('userId' in JSON.parse(calls[0].init.body), false)

  const r2 = await edgeHandler(
    edgeRequest({
      action: 'find_pw', step: 'captcha', ...baseId, mobileCo: 'LGM', authType: 'app', mobileNo: DUMMY_PHONE,
      step_data: j1.stepData, step_input: DUMMY_CAPTCHA, proxy: j1.proxy, userTrNo: j1.userTrNo
    })
  )
  const j2 = await r2.json()
  assert.equal(j2.next, 'sms')

  const r3 = await edgeHandler(
    edgeRequest({
      action: 'find_pw', step: 'sms', ...baseId, mobileCo: 'LGM', authType: 'app',
      step_data: j2.stepData, proxy: j2.proxy, sendMethod: 'email', userId: DUMMY_USER_ID, userTrNo: j2.userTrNo
    })
  )
  const j3 = await r3.json()
  assert.equal(j3.ok, true)
  assert.equal(j3.next, 'change')
  assert.equal(j3.proxy, 'PPX-3')
  assert.deepEqual(JSON.parse(calls[2].init.body), {
    step: 'sms', userName: DUMMY_NAME, birth: DUMMY_BIRTH, gender: '1', mobileCo: 'LGM', authType: 'app',
    step_data: 'PSD-2', proxy: 'PPX-2', sendMethod: 'email', userId: DUMMY_USER_ID
  })

  const r4 = await edgeHandler(
    edgeRequest({
      action: 'find_pw', step: 'change', ...baseId, mobileCo: 'LGM', authType: 'app',
      userId: DUMMY_USER_ID, tmpPw: DUMMY_TMP_PW, userPw: DUMMY_NEW_PW,
      proxy: j3.proxy, step_data: j3.stepData, userTrNo: j3.userTrNo
    })
  )
  const j4 = await r4.json()
  assert.equal(j4.ok, true)
  assert.equal(j4.next, 'done')
  assert.equal(calls[3].url, 'https://api.hyphen.im/in0017000780')
  assert.equal(calls[3].init.headers['user-tr-no'], j1.userTrNo)
  assert.deepEqual(JSON.parse(calls[3].init.body), {
    step: 'change', userName: DUMMY_NAME, birth: DUMMY_BIRTH, gender: '1', mobileCo: 'LGM', authType: 'app',
    userId: DUMMY_USER_ID, tmpPw: DUMMY_TMP_PW, userPw: DUMMY_NEW_PW, proxy: 'PPX-3', step_data: 'PSD-3'
  })
  // 응답에는 임시·새 비밀번호가 없다
  const all = JSON.stringify(j4)
  assert.ok(!all.includes(DUMMY_TMP_PW))
  assert.ok(!all.includes(DUMMY_NEW_PW))
})

test('엣지 실행: HYPHEN_USE_TESTBED=Y 일 때만 Hyphen-Gustation: Y 와 testbed 표시', async () => {
  EDGE_ENV.HYPHEN_USE_TESTBED = 'Y'
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return hyphenJson({ common: { errYn: 'N' }, data: { step_data: 'SD-1', captcha_img: CAPTCHA_B64, proxy: 'PX-1' } })
  }
  const res = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId, userTrNo: FIXED_TR }))
  const body = await res.json()
  assert.equal(res.status, 200)
  assert.equal(calls[0].init.headers['Hyphen-Gustation'], 'Y')
  assert.equal(body.testbed, true)
  assert.equal(body.userTrNo, FIXED_TR)
  delete EDGE_ENV.HYPHEN_USE_TESTBED
})

test('엣지 실행: 하이픈 errYn 오류 — 502, errMsg 의 개인정보·비밀번호를 응답·로그에 남기지 않는다', async () => {
  logs.length = 0
  globalThis.fetch = async () =>
    hyphenJson({
      common: {
        errYn: 'Y',
        errCd: 'C401',
        errMsg: `가입자 ${DUMMY_NAME} 생년월일 ${DUMMY_BIRTH} 아이디 ${DUMMY_USER_ID} 임시 ${DUMMY_TMP_PW} 새 ${DUMMY_NEW_PW} 불일치`
      }
    })
  const res = await edgeHandler(
    edgeRequest({
      action: 'find_pw', step: 'change', ...baseId, userId: DUMMY_USER_ID, tmpPw: DUMMY_TMP_PW, userPw: DUMMY_NEW_PW,
      proxy: 'PX-3', step_data: 'SD-3', userTrNo: FIXED_TR
    })
  )
  const body = await res.json()
  assert.equal(res.status, 502)
  assert.equal(body.ok, false)
  assert.equal(body.code, 'HYPHEN_ERROR')
  assert.ok(body.error.includes('C401'))
  const all = JSON.stringify(body) + '\n' + logs.join('\n')
  for (const secret of [DUMMY_NAME, DUMMY_BIRTH, DUMMY_USER_ID, DUMMY_TMP_PW, DUMMY_NEW_PW]) {
    assert.ok(!all.includes(secret), `응답·로그에 ${secret} 가 남으면 안 됨`)
  }
  assert.ok(!logs.join('\n').includes('SD-3'))
})

test('엣지 실행: 보안문자 오답 — 502 와 함께 새 보안문자·step_data·proxy 를 돌려준다(바로 재시도)', async () => {
  logs.length = 0
  globalThis.fetch = async () =>
    hyphenJson({
      common: { errYn: 'Y', errCd: 'C002', errMsg: '보안문자 불일치' },
      data: { step_data: 'SD-NEW', proxy: 'PX-NEW', captcha_img: CAPTCHA_B64 }
    })
  const res = await edgeHandler(
    edgeRequest({
      action: 'find_id', step: 'captcha', ...baseId, mobileNo: DUMMY_PHONE,
      step_data: 'SD-1', step_input: DUMMY_CAPTCHA, proxy: 'PX-1', userTrNo: FIXED_TR
    })
  )
  const body = await res.json()
  assert.equal(res.status, 502)
  assert.equal(body.code, 'HYPHEN_ERROR')
  assert.equal(body.stepData, 'SD-NEW')
  assert.equal(body.proxy, 'PX-NEW')
  assert.equal(body.captchaImage, `data:image/png;base64,${CAPTCHA_B64}`)
  assert.equal(body.userTrNo, FIXED_TR)
  const all = JSON.stringify(body) + '\n' + logs.join('\n')
  assert.ok(!all.includes(DUMMY_PHONE))
  assert.ok(!all.includes(DUMMY_CAPTCHA))
})

test('엣지 실행: WAF HTML 차단 → HYPHEN_HTML_OR_NON_JSON · HTTP 500 → HYPHEN_HTTP_500 · init 응답 비어 있으면 NO_STEP_DATA', async () => {
  globalThis.fetch = async () => new Response('<html><body>blocked</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
  const html = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId }))
  const jHtml = await html.json()
  assert.equal(html.status, 502)
  assert.equal(jHtml.code, 'HYPHEN_HTML_OR_NON_JSON')

  globalThis.fetch = async () => hyphenJson({ common: { errCd: 'E500' } }, 500)
  const http = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId }))
  const jHttp = await http.json()
  assert.equal(http.status, 502)
  assert.equal(jHttp.code, 'HYPHEN_HTTP_500')

  globalThis.fetch = async () => hyphenJson({ common: { errYn: 'N' }, data: {} })
  const empty = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId }))
  const jEmpty = await empty.json()
  assert.equal(empty.status, 502)
  assert.equal(jEmpty.code, 'NO_STEP_DATA')
})

test('엣지 실행: 실제 운영 응답(L0002-100 캡차인증 요청 완료 + 원본 JPEG base64) → 200 성공, next=captcha, 보안문자·step_data·proxy·userTrNo 반환', async () => {
  logs.length = 0
  globalThis.fetch = async () =>
    hyphenJson({
      common: { errYn: 'Y', errCd: 'L0002-100', errMsg: '캡차인증 요청 완료' },
      data: { step_data: 'SD-LIVE', proxy: 'PX-LIVE', captcha_img: RAW_JPEG_B64 }
    })
  const res = await edgeHandler(edgeRequest({ action: 'find_id', step: 'init', ...baseId, userTrNo: FIXED_TR }))
  const body = await res.json()
  assert.equal(res.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.next, 'captcha')
  assert.equal(body.stepData, 'SD-LIVE')
  assert.equal(body.proxy, 'PX-LIVE')
  assert.equal(body.captchaImage, `data:image/jpeg;base64,${RAW_JPEG_B64}`)
  assert.equal(body.userTrNo, FIXED_TR)
  assert.equal(body.error, undefined)
  // 응답에는 다음 단계 값(step_data·proxy)이 실리지만 로그에는 남지 않는다
  const logText = logs.join('\n')
  assert.ok(!logText.includes('SD-LIVE'))
  assert.ok(!logText.includes('PX-LIVE'))
  assert.ok(!logText.includes(DUMMY_NAME))
})

console.error = realConsoleError
console.log = realConsoleLog

test('전체 로그에 개인정보·비밀번호·보안문자·step_data 가 한 번도 남지 않는다', () => {
  const text = logs.join('\n')
  for (const secret of [DUMMY_NAME, DUMMY_BIRTH, DUMMY_PHONE, DUMMY_CAPTCHA, DUMMY_SMS, DUMMY_TMP_PW, DUMMY_NEW_PW, 'SD-1', 'SD-2', 'PSD-1', 'PX-1', 'PPX-1']) {
    assert.ok(!text.includes(secret), `로그에 ${secret} 가 남으면 안 됨`)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// 소스 불변식 — 비저장·비로그·문서 URL·화면 연결
// ─────────────────────────────────────────────────────────────────────────────

test('불변식: 엣지·규칙 — 문서 URL, 새 저장(DB) 없음, 로그는 안전 메타만, 비밀값 직접 출력 없음', async () => {
  const edge = await readFile(join(root, 'supabase/functions/hyphen-credit4u-payout/index.ts'), 'utf8')
  const rules = await readFile(join(root, 'supabase/functions/hyphen-credit4u-payout/rules.ts'), 'utf8')
  assert.ok(rules.includes("https://api.hyphen.im/in0017000779"))
  assert.ok(rules.includes("https://api.hyphen.im/in0017000780"))
  assert.ok(rules.includes("https://api.hyphen.im/in0017000052"))
  assert.ok(!/\.from\s*\(/.test(edge), 'DB 저장 없음')
  assert.ok(edge.includes('buildRecoveryRequest(action, body)'))
  assert.ok(edge.includes('classifyRecovery(call, { action: prep.action, step: prep.step, secrets: prep.secrets })'))
  assert.ok(edge.includes('recoveryLogMeta(call, prep.action, prep.step, cls.code, cls.errCd)'))
  assert.ok(edge.includes("actionRaw === 'find_id' || actionRaw === 'find_pw'"))
  // 로그 호출에 입력 본문·비밀번호 변수(userPw·tmpPw·userId·input 등)를 넘기지 않는다
  assert.ok(!/console\.(log|error)\([^)]*\b(userPw|tmpPw|userId|step_data|step_input|proxy|mobileNo|birth|input)\b/.test(edge))
  // 규칙: 본문에는 문서 필드만 — 허용 목록 외 키를 만들지 않는다
  for (const field of ['step', 'userName', 'birth', 'gender', 'mobileCo', 'authType', 'mobileNo', 'step_data', 'step_input', 'proxy', 'sendMethod', 'userId', 'tmpPw', 'userPw']) {
    assert.ok(rules.includes(field), `규칙에 ${field} 필드가 있어야 함`)
  }
})

test('불변식: 화면·서비스 — 탭·단계 화면·1탭 채우기, 저장소/콘솔 없음, 비밀번호 입력은 type=password·autoComplete=off', async () => {
  const comp = await readFile(join(root, 'src/renderer/src/components/health-record/DesignManagerBoard.tsx'), 'utf8')
  const svc = await readFile(join(root, 'src/renderer/src/services/health-record/credit4uPayoutService.ts'), 'utf8')
  for (const src of [comp, svc]) {
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(src), '입력값을 브라우저 저장소에 남기면 안 됨')
    assert.ok(!/console\.(log|error|warn|info)\(/.test(src), '화면·서비스에서 콘솔 로그 금지')
  }
  // 탭
  assert.ok(comp.includes('data-testid="dm-recovery-tab-find_id"'))
  assert.ok(comp.includes('data-testid="dm-recovery-tab-find_pw"'))
  assert.ok(comp.includes('아이디 찾기'))
  assert.ok(comp.includes('비밀번호 찾기'))
  // 단계별 화면
  for (const id of [
    'dm-rec-name', 'dm-rec-birth', 'dm-rec-gender', 'dm-rec-mobileco', 'dm-rec-mobileno',
    'dm-rec-authtype-mobile', 'dm-rec-authtype-app', 'dm-rec-start',
    'dm-rec-captcha-img', 'dm-rec-captcha-input', 'dm-rec-captcha-submit',
    'dm-rec-sms-input', 'dm-rec-sendmethod', 'dm-rec-sms-submit',
    'dm-rec-tmp-pw', 'dm-rec-new-pw', 'dm-rec-new-pw2', 'dm-rec-change-submit',
    'dm-rec-fill', 'dm-rec-skip', 'dm-rec-done', 'dm-rec-error', 'dm-rec-privacy'
  ]) {
    assert.ok(comp.includes(`data-testid="${id}"`), `${id} 가 있어야 함`)
  }
  assert.ok(comp.includes('로그인 화면으로 채우기'))
  assert.ok(comp.includes('입력한 정보는 저장되지 않고 요청에만 사용됩니다'))
  assert.ok(comp.includes('callCredit4uRecovery'))
  // 비밀번호 입력(임시·새 비밀번호)은 type=password · autoComplete=off
  const tmpPw = comp.match(/<input[^>]*data-testid="dm-rec-tmp-pw"[\s\S]*?\/>/)?.[0] ?? ''
  assert.ok(tmpPw.includes('type="password"') || /type="password"[\s\S]*data-testid="dm-rec-tmp-pw"/.test(comp))
  for (const id of ['dm-rec-tmp-pw', 'dm-rec-new-pw', 'dm-rec-new-pw2']) {
    const idx = comp.indexOf(`data-testid="${id}"`)
    const chunk = comp.slice(Math.max(0, idx - 400), idx)
    assert.ok(chunk.includes('type="password"'), `${id} 는 type=password`)
    assert.ok(chunk.includes('autoComplete="off"'), `${id} 는 autoComplete=off`)
  }
  // 단계 값은 응답으로 돌려받아 다음 요청에 이어 보낸다
  assert.ok(comp.includes('req.step_data = r.stepData'))
  assert.ok(comp.includes('req.proxy = r.proxy'))
  assert.ok(comp.includes('req.userTrNo = r.userTrNo'))
  // 서비스는 같은 엣지 함수에 action 을 실어 보낸다
  assert.ok(svc.includes('callCredit4uRecovery'))
  assert.ok(svc.includes('body: JSON.stringify(input)'))
  assert.ok(svc.includes('`${base}/hyphen-credit4u-payout`'))
})
