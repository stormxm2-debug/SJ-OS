/**
 * KB 전산 화면 도우미 — 맨 위 창만 읽고, 고객정보 창에서는 AI 가 아무것도 누르지 못한다.
 * 실행: node --test test/kbScreenHelp.test.mjs
 * 실제 KB·AI·서버에 접속하지 않는다(가짜 화면). 이름·번호는 모두 지어낸 것이다.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-kb-help-'))
const out = await build({
  stdin: {
    contents: `export * from './workers/kb-automation/src/kbScreenHelp.ts'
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

function frame(text, labels) {
  const clicked = []
  return {
    clicked,
    url: () => 'https://kb.test/main',
    evaluate: async () =>
      labels ? { popup: true, text, items: labels.map((t, i) => ({ ref: i + 1, text: t, id: '', href: '' })), fields: [] } : null,
    locator: (sel) => ({ first: () => ({ click: async () => void clicked.push(sel) }) })
  }
}
function helpWith(frames, decision) {
  const asked = []
  const help = m.createKbScreenHelp({
    frames: () => frames,
    helper: { decide: async (q) => (asked.push(q), { ok: true, decision }) },
    insurerName: 'KB손해보험',
    privateWords: ['가나다'],
    say: () => {}
  })
  return { help, asked }
}

test('안내창이 고객정보 창보다 먼저다 — AI 가 안내창을 닫고, 고객 이름과 번호는 가린다', async () => {
  const form = frame('고객등록', ['저장', '닫기'])
  const notice = frame('가나다 010-1234-5678 점검 안내', ['닫기'])
  const { help, asked } = helpWith([frame('', null), form, notice], { action: 'click', ref: 1, reason: '안내' })
  assert.equal((await help.top()).form, false)
  assert.equal((await help.step('시험')).kind, 'clicked')
  assert.deepEqual(notice.clicked, ['[data-sj-ai="1"]'])
  assert.deepEqual(form.clicked, [])
  assert.ok(!/가나다|1234/.test(JSON.stringify(asked)))
})

test('고객정보 창만 있으면 AI 는 읽기만 한다 — [닫기]를 골라도 누르지 않는다', async () => {
  const form = frame('고객등록 직업을 입력하세요', ['저장', '닫기'])
  const { help, asked } = helpWith([form], { action: 'click', ref: 2, reason: '닫겠습니다' })
  assert.equal((await help.step('시험')).kind, 'person')
  assert.deepEqual(form.clicked, [])
  assert.ok(asked[0].buttons.every((b) => !b.allowed))
})

test('저장을 다시 묻는 창에서만 [확인]을 누른다', () => {
  const items = [{ ref: 1, text: '확인' }, { ref: 2, text: '취소' }]
  assert.equal(m.saveQuestionConfirm({ form: false, text: '저장하시겠습니까?', items })?.ref, 1)
  for (const text of ['기존 고객정보를 덮어 저장하시겠습니까?', '삭제하고 저장하시겠습니까?', '이미 등록된 고객입니다. 등록하시겠습니까?', '출력하시겠습니까?', '저장되었습니다.']) {
    assert.equal(m.saveQuestionConfirm({ form: false, text, items }), null, text)
  }
  assert.equal(m.saveQuestionConfirm({ form: true, text: '저장하시겠습니까?', items }), null)
})

test('고객에게 문자를 보낼지 물으면 [아니오]만 고르고, 뜻이 헷갈리면 누르지 않는다', () => {
  const items = [{ ref: 1, text: '예' }, { ref: 2, text: '아니오' }]
  const real = '확인 ※ 소비자보호실태점검 금감원 권고사항 [가입설계를 위한 개인(신용)정보 처리 동의서] 서면 동의 사실에 대한 안내를 [가림] 고객님의 휴대폰번호([번호])로 문자 발송하시겠습니까? (문자 비용 회사 과금)'
  assert.equal(m.declineContactButton({ form: false, text: real, items })?.ref, 2)
  for (const text of ['문자를 발송하지 않으시겠습니까?', '문자 발송을 취소하시겠습니까?', '고객에게 문자를 발송합니다.', '저장하시겠습니까?', '문자가 발송되었습니다.']) {
    assert.equal(m.declineContactButton({ form: false, text, items }), null, text)
  }
  assert.equal(m.declineContactButton({ form: false, text: real, items: [{ ref: 1, text: '확인' }] }), null)
  assert.equal(m.declineContactButton({ form: true, text: real, items }), null)
})

test('메모에 화면 이유를 붙여도 다시 저장 막기와 확인번호 판별은 그대로다', () => {
  const at = '2026-12-29T01:00:00Z'
  const memo = m.autoRegisterUnconfirmedMemo('KB', at, '직업 칸이 비었습니다 (확인번호 abc)')
  assert.match(memo, /화면 확인: 직업 칸이 비었습니다$/)
  assert.equal(m.blocksRegisterResubmit(memo, at), true)
  assert.equal(m.blocksRegisterResubmit(memo, '2026-12-29T02:00:00Z'), false)
  assert.equal(m.registerStopKind(m.autoRegisterExhaustedMemo('KB', at, '메뉴가 없습니다'), at), 'stopped')
})

test('본 안내창과 누른 단추를 메모용으로 남긴다 — 이름과 번호는 가린다', async () => {
  const notice = frame('가나다 010-1234-5678 점검 안내', ['닫기'])
  const { help } = helpWith([notice], { action: 'click', ref: 1, reason: '안내' })
  await help.step('시험')
  assert.match(help.trail, /점검 안내" → \[닫기\] 누름/)
  assert.ok(!/가나다|1234/.test(help.trail))
})
