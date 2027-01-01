/**
 * AI 입력창 도우미 · 저장 전 확인 · 스스로 새 코드 받기 · 연습 요청.
 * 실행: node --test test/formAgent.test.mjs — 실제 전산·AI·서버에 접속하지 않는다. 이름·주소는 지어낸 것이다.
 */
import test from 'node:test'
import { readFile as readText } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-form-agent-'))
async function load(name) {
  const out = await build({ entryPoints: [join(root, `workers/kb-automation/src/${name}.ts`)], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent', external: ['playwright', '@supabase/supabase-js'] })
  await writeFile(join(dir, `${name}.mjs`), out.outputFiles[0].text)
  return import(pathToFileURL(join(dir, `${name}.mjs`)).href)
}
const { blockedFormItem, checkRegisterForm, formSlots, isCustomerAddress } = await load('formAgent')
const { createSelfUpdater, updateKind } = await load('selfUpdate')

const customer = { name: '가나다', rrn: '9001011234567', phone: '01022223333', address: '가상3로12번5햇살아파트101동1203호', job: '사무직' }
const field = (label, value, extra = {}) => ({ kind: 'field', label, id: '', value, required: false, ...extra })
const good = () => [
  field('성명', '가나다'),
  field('주민번호', '900101-1******'),
  field('휴대폰', '010'),
  field('휴대폰', '2222'),
  field('휴대폰', '3333'),
  field('우편번호', '12345'),
  field('자택주소', '경기도 구름시 가상3로12번길 5 (새싹동, 햇살아파트)'),
  field('자택주소', '햇살아파트 101동 1203호'),
  field('직업', '사무원')
]
const without = (at, value) => good().map((f, i) => (i === at ? { ...f, value } : f))

test('이름·주민번호·휴대폰·주소·직업이 모두 맞을 때만 저장할 수 있다', () => {
  assert.deepEqual(checkRegisterForm(good(), customer), [])
  assert.deepEqual(checkRegisterForm(without(0, '라마바'), customer), ['고객 이름'])
  assert.deepEqual(checkRegisterForm(without(1, '850505-1******'), customer), ['주민번호'])
  assert.deepEqual(checkRegisterForm(without(4, '9999'), customer), ['휴대폰 번호'])
  assert.deepEqual(checkRegisterForm(without(5, ''), customer), ['우편번호'])
  assert.deepEqual(checkRegisterForm(without(6, '부산광역시 바다구 물결로 5 (파도아파트)'), customer), ['주소'])
  assert.deepEqual(checkRegisterForm(without(7, '햇살아파트 101동 1204호'), customer), ['동·호수'])
  assert.deepEqual(checkRegisterForm(without(8, ''), customer), ['직업'])
})

test('고를 때 주소를 맞춰 봤으면 창에 길 이름이 없어도 되지만, 우편번호와 동·호수는 다시 본다', () => {
  const hidden = without(6, '경기 구름시 새싹동')
  assert.deepEqual(checkRegisterForm(hidden, customer), ['주소'])
  assert.deepEqual(checkRegisterForm(hidden, customer, true), [])
  assert.deepEqual(checkRegisterForm(hidden.map((f, i) => (i === 7 ? { ...f, value: '' } : f)), customer, true), ['동·호수'])
})

test('직장주소에 들어간 주소는 자택주소로 보지 않고, 이메일 빈칸은 막지 않는다', () => {
  const moved = good().map((f) => (f.label === '자택주소' ? { ...f, label: '직장주소' } : f))
  assert.ok(checkRegisterForm(moved, customer).includes('주소'))
  assert.deepEqual(checkRegisterForm([...good(), field('이메일', '', { required: true })], customer), [])
  assert.deepEqual(checkRegisterForm([...good(), field('취득경로', '', { required: true, kind: 'select' })], customer), ['빈칸(취득경로)'])
})

test('AI 에게는 값이 아니라 이름표를 준다', () => {
  const slots = formSlots(customer)
  assert.equal(slots.get('도로명주소'), '가상3로12번길 5')
  assert.equal(slots.get('아파트이름'), '햇살아파트')
  assert.equal(slots.get('휴대폰뒷자리'), '3333')
  assert.equal([...slots.keys()].some((k) => /이름표|주민|성명/.test(k)), false)
  assert.equal(isCustomerAddress('부산광역시 바다구 물결로 5 (파도아파트)', customer.address), false)
})

test('AI 가 골라도 저장·발송·동의·이름·주민번호·다른 주소는 건드리지 못한다', () => {
  const form = { form: true, text: '고객등록', origin: 'https://ins.test' }
  const popup = { form: false, text: '주소 찾기', origin: 'https://ins.test' }
  const item = (kind, label, id = '') => ({ ref: 1, kind, label, id, href: '', value: '', required: false, editable: true, options: [] })
  for (const label of ['저장', '등록', '닫기', '삭제', '동의서출력', '문자발송', '셀프변경', '새작업', '확인']) assert.ok(blockedFormItem(item('button', label), form, customer), label)
  for (const label of ['성명', '주민번호', '직장주소', '이메일', 'SMS 수신']) assert.ok(blockedFormItem(item('field', label), form, customer), label)
  for (const label of ['주소찾기', '직업검색']) assert.equal(blockedFormItem(item('button', label), form, customer), null, label)
  assert.equal(blockedFormItem(item('button', '확인'), popup, customer), null)
  assert.ok(blockedFormItem(item('button', '확인'), { ...popup, text: '고객에게 알림톡을 발송합니다.' }, customer))
  assert.ok(blockedFormItem(item('row', '48000 부산광역시 바다구 물결로 5 (파도아파트)'), popup, customer))
  assert.equal(blockedFormItem(item('row', '12345 경기도 구름시 가상3로12번길 5 (햇살아파트)'), popup, customer), null)
})

test('새 코드 — 워커와 상관없으면 받지 않고, 시작 파일이 바뀌면 사람에게 알린다', () => {
  assert.equal(updateKind(['src/renderer/src/App.tsx']), 'none')
  assert.equal(updateKind(['workers/kb-automation/src/index.ts']), 'auto')
  assert.equal(updateKind(['src/shared/insurance/kbRegisterInfo.ts']), 'auto')
  assert.equal(updateKind(['workers/kb-automation/src/index.ts', 'workers/kb-automation/start-kb-worker.bat']), 'manual')
  assert.equal(updateKind(['workers/kb-automation/package-lock.json']), 'manual')
})

test('쉬는 동안 실제로 새 코드를 받아 빌드하고, 빌드가 안 되면 지금 코드로 계속한다', async () => {
  const base = await mkdtemp(join(tmpdir(), 'sj-update-'))
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'pipe' }).toString()
  const main = join(base, 'main')
  const worker = join(main, 'workers/kb-automation')
  await mkdir(join(worker, 'scripts'), { recursive: true })
  const ship = async (script, name) => {
    await writeFile(join(worker, 'scripts/build.mjs'), script)
    git(main, 'add', '-A')
    git(main, 'commit', '-qm', name)
  }
  execFileSync('git', ['init', '-q', '-b', 'main', main])
  await ship('', '처음')
  git(base, 'clone', '-q', main, 'pc')
  const pc = join(base, 'pc')
  // PC 저장소의 갈래 이름이 main 이 아니어도 받는다.
  git(pc, 'checkout', '-qb', 'my-pc')
  let clock = 0
  const said = []
  const make = () => createSelfUpdater({ distDir: join(pc, 'workers/kb-automation/dist'), say: (_l, m) => said.push(m), now: () => (clock += 3_600_000) })
  assert.equal(await make().check(), false)
  await ship('process.exit(3)', '빌드 실패')
  const updater = make()
  assert.equal(await updater.check(), false)
  assert.match(said.at(-1), /지금 코드로 계속/)
  // 같은 워커가 다음에 확인할 때 빌드부터 다시 한다.
  await writeFile(join(pc, 'workers/kb-automation/scripts/build.mjs'), '')
  assert.equal(await updater.check(), true)
  assert.equal(git(pc, 'rev-parse', 'HEAD'), git(main, 'rev-parse', 'HEAD'))
})

test('쉬는 PC 는 새 코드를 받느라 다시 켜지지 않는다 — 일하던 PC 의 차례를 빼앗는다', async () => {
  const src = await readText(join(root, 'workers/kb-automation/src/index.ts'), 'utf8')
  assert.match(src, /if \(!lease\.isResting\(\) && [^\n]*updater\.check\(\)/)
})
