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
