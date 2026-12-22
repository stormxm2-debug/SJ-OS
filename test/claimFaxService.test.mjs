/**
 * 청구비서 자동청구(팩스) — 보험사명 정규화 매칭 · 라우팅 · 용량/동의 가드 테스트.
 * 실행: node --test test/claimFaxService.test.mjs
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
    contents: `
      export * from './src/renderer/src/services/insurance-claim/claimFaxService.ts'
      export * from './src/shared/insurance/insurerName.ts'
      export * from './src/shared/insurance/faxLimit.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  },
  define: { __SJ_WEB_BUILD__: 'false', __SJ_OTHER_BRAND_BUILD__: 'false' },
  external: ['@supabase/supabase-js']
})
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-fax-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(file)

const { normalizeInsurerName, insurerNamesMatch, buildInsurerFaxMap, findInsurerFax, suggestRouting, createAndSendFax, estimateUncompressedFaxB64, checkFaxCapacity, estimateBase64Length, MAX_TOTAL_B64 } = mod

test('보험사명 정규화 — 법인표기·해상/화재·NH/KB/DB 표기 차이를 흡수한다', () => {
  assert.equal(normalizeInsurerName('삼성화재해상보험(주)'), normalizeInsurerName('삼성화재'))
  assert.equal(normalizeInsurerName('(주)DB손해보험'), normalizeInsurerName('DB손해보험'))
  assert.equal(normalizeInsurerName('동부화재'), normalizeInsurerName('DB손해보험'))
  assert.equal(normalizeInsurerName('KB손보'), normalizeInsurerName('KB손해보험'))
  assert.equal(normalizeInsurerName('NH농협손해보험'), normalizeInsurerName('농협손해보험'))
  assert.equal(normalizeInsurerName('NH농협손보'), normalizeInsurerName('NH농협손해보험'))
  assert.equal(normalizeInsurerName('현대해상화재보험'), normalizeInsurerName('현대해상'))
  assert.equal(normalizeInsurerName('메리츠화재해상보험'), normalizeInsurerName('메리츠화재'))
  assert.equal(insurerNamesMatch('주식회사 삼성화재', '삼성화재해상보험'), true)
  assert.equal(insurerNamesMatch('', '삼성화재'), false)
})

test('손해보험과 생명보험은 구분한다 (삼성화재 ≠ 삼성생명)', () => {
  assert.notEqual(normalizeInsurerName('삼성화재'), normalizeInsurerName('삼성생명'))
  assert.notEqual(normalizeInsurerName('한화손해보험'), normalizeInsurerName('한화생명'))
  assert.equal(normalizeInsurerName('삼성생명보험(주)'), normalizeInsurerName('삼성생명'))
})

test('등록 팩스번호 조회가 정규화 키로 일치한다 (AI 회사명 ↔ 등록명)', () => {
  const map = buildInsurerFaxMap([
    { id: '1', insurer: '삼성화재', fax: '02-111-1111', updatedAt: '' },
    { id: '2', insurer: 'NH농협손해보험', fax: '02-222-2222', updatedAt: '' }
  ])
  assert.equal(findInsurerFax(map, '삼성화재해상보험(주)')?.fax, '02-111-1111')
  assert.equal(findInsurerFax(map, '농협손해보험')?.fax, '02-222-2222')
  assert.equal(findInsurerFax(map, '없는보험사'), undefined)
})

test('suggestRouting — 증권·약관은 제외하고 담보에 맞는 서류를 배정한다', () => {
  const result = {
    companies: [{ name: '삼성화재', items: [{ coverage: '상해수술비', calc: '100만원' }] }],
    docs: [{ fileName: '진단서.pdf', docType: '진단서' }]
  }
  const plan = suggestRouting(result, ['진단서.pdf', '수술확인서.jpg', '증권.pdf'])
  assert.deepEqual(plan.fileDocTypes, ['진단서', '수술확인서', '증권'])
  assert.deepEqual(plan.faxableIndexes, [0, 1])
  assert.equal(plan.perCompany[0].insurer, '삼성화재')
  assert.deepEqual(plan.perCompany[0].fileIndexes, [0, 1])
  assert.ok(plan.perCompany[0].neededDocTypes.includes('수술확인서'))
})

test('용량 가드 — base64 합계가 MAX_TOTAL_B64를 넘으면 초과로 표시하고 큰 파일을 알려준다', () => {
  assert.equal(estimateBase64Length(3), 4)
  assert.equal(MAX_TOTAL_B64, 9_500_000)
  const over = checkFaxCapacity([
    { index: 0, name: '큰서류.pdf', b64: 7_000_000 },
    { index: 1, name: '작은서류.pdf', b64: 3_000_000 }
  ])
  assert.equal(over.overLimit, true)
  assert.equal(over.largest[0].name, '큰서류.pdf')
  assert.deepEqual(over.oversizedIndexes, [0])
  assert.equal(checkFaxCapacity([{ index: 0, name: '딱맞음.pdf', b64: MAX_TOTAL_B64 }]).overLimit, false)
})

test('동의 가드 — consent 가 false 면 서버를 호출하지 않고 거부한다', async () => {
  const res = await createAndSendFax({
    files: [{ name: '진단서.pdf', size: 1000, type: 'application/pdf' }],
    targets: [{ insurer: '삼성화재', fileIndexes: [0] }],
    consent: false
  })
  assert.equal(res.ok, false)
  assert.match(res.error, /위임/)
})

test('용량 가드 — 7MB대 PDF 는 발송 전에 큰 파일을 지목해 막는다', async () => {
  const pdf = { name: '큰진단서.pdf', size: 7_200_000, type: 'application/pdf' }
  assert.ok(estimateUncompressedFaxB64(pdf) > MAX_TOTAL_B64)
  const res = await createAndSendFax({
    files: [pdf],
    targets: [{ insurer: '삼성화재', fileIndexes: [0] }],
    consent: true
  })
  assert.equal(res.ok, false)
  assert.equal(res.overLimit, true)
  assert.match(res.error, /큰진단서\.pdf/)
  assert.match(res.error, /용량/)
})

test('발송 대상이 비면 거부한다', async () => {
  const res = await createAndSendFax({
    files: [{ name: '진단서.pdf', size: 1000, type: 'application/pdf' }],
    targets: [{ insurer: '삼성화재', fileIndexes: [99] }],
    consent: true
  })
  assert.equal(res.ok, false)
  assert.match(res.error, /보험사와 서류/)
})
