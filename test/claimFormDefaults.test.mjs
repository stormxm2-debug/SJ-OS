import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outdir = mkdtempSync(resolve(tmpdir(), 'claim-defaults-'))
await build({
  entryPoints: [resolve(root, 'src/renderer/src/services/insurance-claim/claimFormDefaults.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: resolve(outdir, 'm.mjs'),
  logLevel: 'silent'
})
const { defaultClaimTemplate, expandClaimValues, mergeClaimTemplate, inferInsurerFromFileName, birthToYYMMDD } = await import(pathToFileURL(resolve(outdir, 'm.mjs')).href)

test('삼성화재는 기본 위치가 있고, 좌표는 모두 페이지 안(0~1)이다', () => {
  const slots = defaultClaimTemplate('삼성 화재')
  assert.ok(slots.length >= 10)
  for (const s of slots) {
    assert.equal(s.page, 0)
    assert.ok(s.xf > 0 && s.xf < 1 && s.yf > 0 && s.yf < 1, s.fieldKey)
    // 칸 폭이 있으면 0보다 크고 페이지 오른쪽 밖으로 나가지 않는다
    if (s.maxWidthF !== undefined) {
      assert.ok(s.maxWidthF > 0 && s.xf + s.maxWidthF <= 1, s.fieldKey)
    }
  }
})

test('기본 위치가 없는 보험사는 빈 배열', () => {
  assert.deepEqual(defaultClaimTemplate('아무보험'), [])
  assert.deepEqual(defaultClaimTemplate(''), [])
})

test('날짜를 양식 칸 모양(년/월/일, 주민번호 앞자리)으로 나눈다', () => {
  const v = expandClaimValues({ accidentDate: '2026.12.3', claimDate: '2026-12-10', insuredBirth: '1990.01.05', insuredName: '홍길동' })
  assert.equal(v.accidentYY, '26')
  assert.equal(v.accidentMM, '12')
  assert.equal(v.accidentDD, '03')
  assert.equal(v.claimYYYY, '2026')
  assert.equal(v.claimMM, '12')
  assert.equal(v.claimDD, '10')
  assert.equal(v.insuredBirth6, '900105')
  assert.equal(v.insuredName, '홍길동')
})

test('날짜가 비어 있으면 파생 값을 만들지 않는다', () => {
  const v = expandClaimValues({ accidentDate: '', claimDate: '' })
  assert.equal(v.accidentYY, undefined)
  assert.equal(v.claimYYYY, undefined)
  assert.equal(v.claimYY, undefined)
})

test('생년월일은 6자리 YYMMDD·8자리·주민번호 입력도 6자리로 바꾼다', () => {
  assert.equal(expandClaimValues({ insuredBirth: '900101' }).insuredBirth6, '900101')
  assert.equal(expandClaimValues({ insuredBirth: '1990-01-05' }).insuredBirth6, '900105')
  assert.equal(expandClaimValues({ insuredBirth: '19900105' }).insuredBirth6, '900105')
  assert.equal(expandClaimValues({ insuredBirth: '900101-1234567' }).insuredBirth6, '900101')
  assert.equal(birthToYYMMDD('90.01.01'), '900101')
  // 월·일이 말이 안 되면 만들지 않는다
  assert.equal(expandClaimValues({ insuredBirth: '901301' }).insuredBirth6, undefined)
  assert.equal(expandClaimValues({ insuredBirth: 'abc' }).insuredBirth6, undefined)
})

test('저장된 위치가 우선이고, 없는 항목만 기본 위치로 보충한다', () => {
  const saved = [{ fieldKey: 'insuredName', page: 0, xf: 0.5, yf: 0.5 }]
  const merged = mergeClaimTemplate(saved, defaultClaimTemplate('삼성화재'))
  assert.equal(merged.filter((s) => s.fieldKey === 'insuredName').length, 1)
  assert.equal(merged[0].xf, 0.5)
  assert.ok(merged.some((s) => s.fieldKey === 'hospital'))
  assert.deepEqual(mergeClaimTemplate(saved, []), saved)
})

test('파일 이름에서 보험사를 찾는다', () => {
  assert.equal(inferInsurerFromFileName('삼성화재_보험금청구서-설계사닷컴.pdf'), '삼성화재')
  assert.equal(inferInsurerFromFileName('db 손해보험 청구서.PDF'), 'DB손해보험')
  assert.equal(inferInsurerFromFileName('우리회사전용_청구서.pdf', ['우리회사전용']), '우리회사전용')
  assert.equal(inferInsurerFromFileName('청구서.pdf'), undefined)
})

const NONLIFE_INSURERS = ['현대해상', 'DB손해보험', 'KB손해보험', '메리츠화재', '한화손해보험', '흥국화재', '롯데손해보험', '하나손해보험', 'NH농협손해보험']
const keysOf = (insurer) => new Set(defaultClaimTemplate(insurer).map((s) => s.fieldKey))

test('손해보험 9곳 모두 기본 위치가 있고 좌표·글자 크기·칸 폭이 페이지 안에 들어온다', () => {
  for (const insurer of NONLIFE_INSURERS) {
    const slots = defaultClaimTemplate(insurer)
    assert.ok(slots.length >= 12, insurer)
    for (const s of slots) {
      const where = `${insurer}:${s.fieldKey}`
      assert.equal(s.page, 0, where)
      assert.ok(s.xf > 0 && s.xf < 1 && s.yf > 0 && s.yf < 1, where)
      assert.ok((s.sizePt ?? 0) >= 8 && (s.sizePt ?? 0) <= 12, where)
      assert.ok(s.maxWidthF !== undefined && s.maxWidthF > 0 && s.xf + s.maxWidthF <= 1, where)
    }
  }
})

test('손보 9곳 모두 성명·생년월일6·연락처·사고일·경위·계좌·청구일 칸을 담는다', () => {
  for (const insurer of NONLIFE_INSURERS) {
    const keys = keysOf(insurer)
    for (const k of ['insuredName', 'insuredBirth6', 'insuredPhone', 'detail', 'bank', 'account', 'accountHolder']) {
      assert.ok(keys.has(k), `${insurer}:${k}`)
    }
    const hasAccident = keys.has('accidentDate') || (keys.has('accidentYY') && keys.has('accidentMM') && keys.has('accidentDD'))
    assert.ok(hasAccident, `${insurer}:accident`)
    const hasClaim = (keys.has('claimYYYY') || keys.has('claimYY')) && keys.has('claimMM') && keys.has('claimDD')
    assert.ok(hasClaim, `${insurer}:claim`)
  }
})

test('양식 1페이지에 없는 칸은 추측해 넣지 않는다 (증권번호·병원·진단)', () => {
  // 증권번호 칸은 메리츠화재 양식에만 있다
  assert.equal(keysOf('메리츠화재').has('policyNo'), true)
  for (const insurer of NONLIFE_INSURERS.filter((i) => i !== '메리츠화재')) assert.equal(keysOf(insurer).has('policyNo'), false, insurer)
  // 진단명 칸은 현대해상·한화·롯데 양식에 없다
  for (const insurer of ['현대해상', '한화손해보험', '롯데손해보험']) assert.equal(keysOf(insurer).has('diagnosis'), false, insurer)
  for (const insurer of NONLIFE_INSURERS.filter((i) => !['현대해상', '한화손해보험', '롯데손해보험'].includes(i))) assert.equal(keysOf(insurer).has('diagnosis'), true, insurer)
  // 병원명 칸은 롯데 양식에 없다
  assert.equal(keysOf('롯데손해보험').has('hospital'), false)
  for (const insurer of NONLIFE_INSURERS.filter((i) => i !== '롯데손해보험')) assert.equal(keysOf(insurer).has('hospital'), true, insurer)
  // '20__ 년' 이 인쇄된 현대해상·하나 양식은 뒤 두 자리(claimYY)를, 나머지는 4자리(claimYYYY)를 쓴다
  for (const insurer of ['현대해상', '하나손해보험']) {
    assert.equal(keysOf(insurer).has('claimYY'), true, insurer)
    assert.equal(keysOf(insurer).has('claimYYYY'), false, insurer)
  }
  for (const insurer of NONLIFE_INSURERS.filter((i) => !['현대해상', '하나손해보험'].includes(i))) {
    assert.equal(keysOf(insurer).has('claimYYYY'), true, insurer)
    assert.equal(keysOf(insurer).has('claimYY'), false, insurer)
  }
})

test('보험사 별칭(DB·KB·NH·동부화재·캐롯 등)도 같은 기본 위치로 매칭한다', () => {
  assert.deepEqual(defaultClaimTemplate('DB'), defaultClaimTemplate('DB손해보험'))
  assert.deepEqual(defaultClaimTemplate('동부화재'), defaultClaimTemplate('DB손해보험'))
  assert.deepEqual(defaultClaimTemplate('KB'), defaultClaimTemplate('KB손해보험'))
  assert.deepEqual(defaultClaimTemplate('NH'), defaultClaimTemplate('NH농협손해보험'))
  assert.deepEqual(defaultClaimTemplate('농협손보'), defaultClaimTemplate('NH농협손해보험'))
  assert.deepEqual(defaultClaimTemplate('캐롯손해보험'), defaultClaimTemplate('한화손해보험'))
  assert.deepEqual(defaultClaimTemplate('현대'), defaultClaimTemplate('현대해상'))
  assert.deepEqual(defaultClaimTemplate('메리츠'), defaultClaimTemplate('메리츠화재'))
  assert.deepEqual(defaultClaimTemplate('흥국'), defaultClaimTemplate('흥국화재'))
  assert.deepEqual(defaultClaimTemplate('롯데'), defaultClaimTemplate('롯데손해보험'))
  assert.deepEqual(defaultClaimTemplate('하나'), defaultClaimTemplate('하나손해보험'))
  assert.deepEqual(defaultClaimTemplate('삼성화재해상보험(주)'), defaultClaimTemplate('삼성화재'))
  // 생명보험은 손해보험 양식과 섞지 않는다 — 생명보험은 자기 양식(claimFormDefaultsLife)을 쓴다
  assert.notDeepEqual(defaultClaimTemplate('삼성생명'), defaultClaimTemplate('삼성화재'))
  assert.notDeepEqual(defaultClaimTemplate('한화생명'), defaultClaimTemplate('한화손해보험'))
  assert.notDeepEqual(defaultClaimTemplate('KB라이프'), defaultClaimTemplate('KB손해보험'))
  assert.ok(defaultClaimTemplate('삼성생명').length > 0)
})

test('청구일은 4자리 연도(claimYYYY)와 뒤 두 자리(claimYY)를 함께 만든다 — "20__ 년" 인쇄 양식용', () => {
  const v = expandClaimValues({ claimDate: '2026-12-23' })
  assert.equal(v.claimYYYY, '2026')
  assert.equal(v.claimYY, '26')
  assert.equal(v.claimMM, '12')
  assert.equal(v.claimDD, '23')
  assert.equal(expandClaimValues({ claimDate: '' }).claimYY, undefined)
})
