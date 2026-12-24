/**
 * 생명보험 15곳 공식 청구서 기본 자동 채움 좌표 — 매칭·좌표 범위·양식에 없는 칸·손보 분리 테스트.
 * 실행: node --test test/claimFormDefaultsLife.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outdir = mkdtempSync(resolve(tmpdir(), 'claim-defaults-life-'))
await build({
  entryPoints: [resolve(root, 'src/renderer/src/services/insurance-claim/claimFormDefaults.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: resolve(outdir, 'defaults.mjs'),
  logLevel: 'silent'
})
const { defaultClaimTemplate, expandClaimValues, mergeClaimTemplate } = await import(
  pathToFileURL(resolve(outdir, 'defaults.mjs')).href
)

const fillBundle = await build({
  entryPoints: [resolve(root, 'src/renderer/src/services/insurance-claim/claimFormFill.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  }
})
const fillFile = resolve(outdir, 'fill.mjs')
await writeFile(fillFile, fillBundle.outputFiles[0].text, 'utf8')
const { buildClaimFormItemsForForm, filledClaimFieldLabels } = await import(pathToFileURL(fillFile).href)

const LIFE_INSURERS = [
  '삼성생명',
  '한화생명',
  '교보생명',
  '신한라이프',
  'NH농협생명',
  '미래에셋생명',
  '동양생명',
  '흥국생명',
  'KB라이프',
  '라이나생명',
  '메트라이프생명',
  'AIA생명',
  'KDB생명',
  'DB생명',
  'iM라이프'
]

const keysOf = (insurer) => new Set(defaultClaimTemplate(insurer).map((s) => s.fieldKey))

test('생명보험 15곳 모두 기본 위치가 있고 좌표·글자 크기·칸 폭이 페이지 안에 들어온다', () => {
  for (const insurer of LIFE_INSURERS) {
    const slots = defaultClaimTemplate(insurer)
    assert.ok(slots.length >= 12, `${insurer}: ${slots.length}`)
    for (const s of slots) {
      const where = `${insurer}:${s.fieldKey}`
      assert.equal(s.page, 0, where)
      assert.ok(s.xf > 0 && s.xf < 1 && s.yf > 0 && s.yf < 1, where)
      assert.ok((s.sizePt ?? 0) >= 8 && (s.sizePt ?? 0) <= 12, where)
      assert.ok(s.maxWidthF !== undefined && s.maxWidthF > 0 && s.xf + s.maxWidthF <= 1, where)
    }
  }
})

test('생명 15곳 모두 성명·생년월일6·연락처·경위·계좌·예금주(수익자)·사고일·청구일(있는 양식)을 담는다', () => {
  for (const insurer of LIFE_INSURERS) {
    const keys = keysOf(insurer)
    for (const k of ['insuredName', 'insuredPhone', 'detail', 'bank', 'account', 'accountHolder']) {
      assert.ok(keys.has(k), `${insurer}:${k}`)
    }
    // 주민번호 칸: 앞 6자리(insuredBirth6) 또는 13칸 박스 전체(insuredRrn — 흥국생명)
    assert.ok(keys.has('insuredBirth6') || keys.has('insuredRrn'), `${insurer}: 주민번호 칸`)
    const hasAccident = keys.has('accidentDate') || (keys.has('accidentYY') && keys.has('accidentMM') && keys.has('accidentDD'))
    assert.ok(hasAccident, `${insurer}:accident`)
  }
})

test('작성일(청구일) 칸이 없는 교보생명·KDB생명은 청구일을 넣지 않고, 나머지 13곳은 청구일을 담는다', () => {
  for (const insurer of ['교보생명', 'KDB생명']) {
    const keys = keysOf(insurer)
    for (const k of ['claimYYYY', 'claimYY', 'claimMM', 'claimDD']) assert.equal(keys.has(k), false, `${insurer}:${k}`)
  }
  for (const insurer of LIFE_INSURERS.filter((i) => !['교보생명', 'KDB생명'].includes(i))) {
    const keys = keysOf(insurer)
    for (const k of ['claimMM', 'claimDD']) assert.ok(keys.has(k), `${insurer}:${k}`)
    assert.ok(keys.has('claimYYYY') || keys.has('claimYY'), `${insurer}:claimYear`)
  }
})

test('"20" 이 인쇄된 양식은 뒤 두 자리(claimYY)를, 아니면 4자리(claimYYYY)를 쓴다', () => {
  const usesYY = ['신한라이프', '미래에셋생명', '동양생명', '흥국생명', 'iM라이프']
  for (const insurer of usesYY) {
    assert.equal(keysOf(insurer).has('claimYY'), true, insurer)
    assert.equal(keysOf(insurer).has('claimYYYY'), false, insurer)
  }
  for (const insurer of LIFE_INSURERS.filter(
    (i) => !usesYY.includes(i) && !['교보생명', 'KDB생명'].includes(i)
  )) {
    assert.equal(keysOf(insurer).has('claimYYYY'), true, insurer)
    assert.equal(keysOf(insurer).has('claimYY'), false, insurer)
  }
})

test('양식 1페이지에 없는 칸은 추측해 넣지 않는다 (증권번호·병원명·진단명)', () => {
  // 증권번호 칸은 생명보험 15곳 1페이지 어디에도 없다
  for (const insurer of LIFE_INSURERS) assert.equal(keysOf(insurer).has('policyNo'), false, insurer)

  // 병원명(초진병원) 칸은 신한라이프·KB라이프·iM라이프에만 있다
  const withHospital = ['신한라이프', 'KB라이프', 'iM라이프']
  for (const insurer of withHospital) assert.equal(keysOf(insurer).has('hospital'), true, insurer)
  for (const insurer of LIFE_INSURERS.filter((i) => !withHospital.includes(i))) {
    assert.equal(keysOf(insurer).has('hospital'), false, insurer)
  }

  // 진단명(병명) 칸은 KB라이프·라이나생명·메트라이프생명에 없다
  const withoutDiagnosis = ['KB라이프', '라이나생명', '메트라이프생명']
  for (const insurer of withoutDiagnosis) assert.equal(keysOf(insurer).has('diagnosis'), false, insurer)
  for (const insurer of LIFE_INSURERS.filter((i) => !withoutDiagnosis.includes(i))) {
    assert.equal(keysOf(insurer).has('diagnosis'), true, insurer)
  }

  // 사고일이 한 칸(accidentDate)인 양식은 한화생명·AIA생명
  const singleAccident = ['한화생명', 'AIA생명']
  for (const insurer of singleAccident) {
    assert.equal(keysOf(insurer).has('accidentDate'), true, insurer)
    assert.equal(keysOf(insurer).has('accidentYY'), false, insurer)
  }
  for (const insurer of LIFE_INSURERS.filter((i) => !singleAccident.includes(i))) {
    assert.equal(keysOf(insurer).has('accidentYY'), true, insurer)
    assert.equal(keysOf(insurer).has('accidentDate'), false, insurer)
  }
})

test('손해보험과 생명보험은 절대 섞이지 않는다 (삼성생명 ≠ 삼성화재, DB생명 ≠ DB손해보험 …)', () => {
  const pairs = [
    ['삼성생명', '삼성화재'],
    ['한화생명', '한화손해보험'],
    ['DB생명', 'DB손해보험'],
    ['KB라이프', 'KB손해보험'],
    ['NH농협생명', 'NH농협손해보험'],
    ['흥국생명', '흥국화재']
  ]
  for (const [life, nonlife] of pairs) {
    const l = defaultClaimTemplate(life)
    const n = defaultClaimTemplate(nonlife)
    assert.ok(l.length > 0, life)
    assert.ok(n.length > 0, nonlife)
    assert.notDeepEqual(l, n, `${life} vs ${nonlife}`)
  }
  // 생명보험 이름은 손해보험 별칭과도 안 붙는다
  assert.deepEqual(defaultClaimTemplate('삼성'), [])
  assert.deepEqual(defaultClaimTemplate('KB'), defaultClaimTemplate('KB손해보험'))
  assert.deepEqual(defaultClaimTemplate('DB'), defaultClaimTemplate('DB손해보험'))
  assert.deepEqual(defaultClaimTemplate('NH'), defaultClaimTemplate('NH농협손해보험'))
  assert.deepEqual(defaultClaimTemplate('흥국'), defaultClaimTemplate('흥국화재'))
})

test('생명보험 별칭(신한라이프생명·KB라이프생명·메트라이프·iM라이프생명·농협생명 등)도 같은 기본 위치로 매칭한다', () => {
  assert.deepEqual(defaultClaimTemplate('신한라이프생명'), defaultClaimTemplate('신한라이프'))
  assert.deepEqual(defaultClaimTemplate('KB라이프생명'), defaultClaimTemplate('KB라이프'))
  assert.deepEqual(defaultClaimTemplate('메트라이프'), defaultClaimTemplate('메트라이프생명'))
  assert.deepEqual(defaultClaimTemplate('iM라이프생명'), defaultClaimTemplate('iM라이프'))
  assert.deepEqual(defaultClaimTemplate('농협생명'), defaultClaimTemplate('NH농협생명'))
  assert.deepEqual(defaultClaimTemplate('NH농협생명보험'), defaultClaimTemplate('NH농협생명'))
  assert.deepEqual(defaultClaimTemplate('삼성생명보험(주)'), defaultClaimTemplate('삼성생명'))
  assert.deepEqual(defaultClaimTemplate('한화생명보험'), defaultClaimTemplate('한화생명'))
  assert.deepEqual(defaultClaimTemplate('교보생명보험'), defaultClaimTemplate('교보생명'))
  assert.deepEqual(defaultClaimTemplate('흥국생명보험'), defaultClaimTemplate('흥국생명'))
  assert.deepEqual(defaultClaimTemplate('DB생명보험'), defaultClaimTemplate('DB생명'))
  assert.deepEqual(defaultClaimTemplate('AIA생명보험'), defaultClaimTemplate('AIA생명'))
  assert.deepEqual(defaultClaimTemplate('KDB생명보험'), defaultClaimTemplate('KDB생명'))
  assert.deepEqual(defaultClaimTemplate('미래에셋생명보험'), defaultClaimTemplate('미래에셋생명'))
  assert.deepEqual(defaultClaimTemplate('동양생명보험'), defaultClaimTemplate('동양생명'))
  assert.deepEqual(defaultClaimTemplate('라이나생명보험'), defaultClaimTemplate('라이나생명'))
  assert.deepEqual(defaultClaimTemplate('메트라이프생명보험'), defaultClaimTemplate('메트라이프생명'))
})

test('생명 15곳 모두 테스트 값으로 채움 항목이 만들어지고, 저장본에 없는 항목은 기본 위치로 보충된다', () => {
  const values = {
    insuredName: '홍길동',
    insuredBirth: '900101',
    insuredPhone: '010-1234-5678',
    accidentDate: '2026-12-03',
    claimDate: '2026-12-23',
    hospital: '서울OO병원',
    diagnosis: '급성 기관지염',
    detail: '기침과 발열 증상으로 내원하여 진료받음',
    bank: '국민은행',
    account: '123456-01-234567',
    accountHolder: '홍길동'
  }
  for (const insurer of LIFE_INSURERS) {
    const form = { id: 't', insurer, storagePath: 'x.pdf', fileName: 'x.pdf', template: [], updatedAt: '' }
    const items = buildClaimFormItemsForForm(form, values)
    assert.ok(items.length >= 12, `${insurer}: ${items.length}`)
    assert.ok(items.some((i) => i.text === '홍길동'), insurer)
    assert.ok(items.some((i) => i.text === '900101'), insurer)
    assert.ok(items.some((i) => i.text === '010-1234-5678'), insurer)
    // 사고일 파생값 (한 칸 날짜 또는 YY·MM·DD)
    assert.ok(items.some((i) => ['2026-12-03', '2026', '26'].includes(i.text)), insurer)
    const labels = filledClaimFieldLabels(form, values)
    assert.ok(labels.includes('성명') && labels.includes('연락처') && labels.includes('계좌번호'), insurer)
    // mergeClaimTemplate: 저장된 위치가 있으면 기본 위치는 보충만 한다
    const saved = [{ fieldKey: 'insuredName', page: 0, xf: 0.5, yf: 0.5 }]
    const merged = mergeClaimTemplate(saved, defaultClaimTemplate(insurer))
    assert.equal(merged.filter((s) => s.fieldKey === 'insuredName').length >= 1, true, insurer)
    assert.equal(merged[0].xf, 0.5, insurer)
  }
})

test('청구일 파생값은 4자리(claimYYYY)와 뒤 두 자리(claimYY)를 함께 만든다 — 생명 양식도 같은 값을 쓴다', () => {
  const v = expandClaimValues({ claimDate: '2026-12-23', accidentDate: '2026-12-03' })
  assert.equal(v.claimYYYY, '2026')
  assert.equal(v.claimYY, '26')
  assert.equal(v.claimMM, '12')
  assert.equal(v.claimDD, '23')
  assert.equal(v.accidentYY, '26')
  assert.equal(v.accidentMM, '12')
  assert.equal(v.accidentDD, '03')
})
