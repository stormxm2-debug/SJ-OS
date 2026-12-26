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

const { normalizeInsurerName, insurerNamesMatch, buildInsurerFaxMap, findInsurerFax, suggestRouting, createAndSendFax, estimateUncompressedFaxB64, checkFaxCapacity, estimateBase64Length, MAX_TOTAL_B64, defaultInsurerFaxList, mergeInsurerFaxWithDefaults, noFixedFaxNote } = mod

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

test('발송 전 팩스번호 재확인 가드 — 끝 4자리가 없으면 서버를 부르지 않고 막는다', async () => {
  const pdf = { name: '동의서.pdf', size: 1000, type: 'application/pdf' }
  const res = await createAndSendFax({
    files: [pdf],
    targets: [{ insurer: '삼성화재', fileIndexes: [0] }],
    consent: true
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'FAX_CONFIRM_REQUIRED')
  assert.match(res.error, /끝 4자리/)
  // 4자리가 아니어도 막는다
  const short = await createAndSendFax({
    files: [pdf],
    targets: [{ insurer: '삼성화재', fileIndexes: [0] }],
    consent: true,
    confirmFaxLast4: '12'
  })
  assert.equal(short.ok, false)
  assert.equal(short.code, 'FAX_CONFIRM_REQUIRED')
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

test('공식 청구 FAX 기본값 — 손보 9곳(+롯데)·생보 주요 보험사에 실제 번호가 들어 있다', () => {
  const list = defaultInsurerFaxList()
  const byName = Object.fromEntries(list.map((f) => [f.insurer, f]))
  assert.equal(byName['삼성화재'].fax, '0505-161-1166')
  assert.equal(byName['현대해상'].fax, '0507-774-6060')
  assert.equal(byName['DB손해보험'].fax, '0505-181-4862')
  assert.equal(byName['KB손해보험'].fax, '0505-136-6500')
  assert.equal(byName['메리츠화재'].fax, '0505-021-3400')
  assert.equal(byName['한화손해보험'].fax, '0502-779-1004')
  assert.equal(byName['하나손해보험'].fax, '0504-3764-0765')
  assert.equal(byName['NH농협손해보험'].fax, '0505-060-7000')
  assert.equal(byName['롯데손해보험'].fax, '0507-333-9999')
  assert.equal(byName['NH농협생명'].fax, '02-6971-6040')
  assert.equal(byName['라이나생명'].fax, '02-6944-1200')
  // 모두 숫자-하이픈 형식이며 출처·확인일이 붙어 있다
  for (const f of list) {
    assert.match(f.fax, /^0\d{1,3}-\d{3,4}-\d{4}$/, f.insurer)
    assert.ok(f.source, `${f.insurer}:source`)
    assert.match(f.updatedAt, /^2026-12-23$/)
    assert.equal(f.isDefault, true)
    assert.equal(f.id, `default:${f.insurer}`)
  }
  // 보험사 정규화 키가 중복되지 않는다
  const keys = list.map((f) => normalizeInsurerName(f.insurer))
  assert.equal(new Set(keys).size, keys.length)
  // 기본값이 같은 회사(별칭 포함)로 찾아진다
  const map = buildInsurerFaxMap(list)
  assert.equal(findInsurerFax(map, '삼성화재해상보험(주)')?.fax, '0505-161-1166')
  assert.equal(findInsurerFax(map, 'DB')?.fax, '0505-181-4862')
})

test('DB 등록분이 코드 기본값보다 우선한다 — 같은 회사는 DB 번호 하나만 남는다', () => {
  const db = [{ id: 'x', insurer: '삼성화재', fax: '02-000-0000', label: '관리자 수정', updatedAt: '' }]
  const merged = mergeInsurerFaxWithDefaults(db)
  const samsung = merged.filter((f) => normalizeInsurerName(f.insurer) === normalizeInsurerName('삼성화재'))
  assert.equal(samsung.length, 1)
  assert.equal(samsung[0].fax, '02-000-0000')
  assert.equal(samsung[0].isDefault, undefined)
  assert.ok(merged.some((f) => f.insurer === '현대해상' && f.isDefault))
  // '삼성화재해상보험(주)' 처럼 표기가 달라도 같은 회사로 본다
  const db2 = [{ id: 'y', insurer: '삼성화재해상보험(주)', fax: '02-111-2222', updatedAt: '' }]
  const merged2 = mergeInsurerFaxWithDefaults(db2)
  assert.equal(merged2.filter((f) => normalizeInsurerName(f.insurer) === normalizeInsurerName('삼성화재')).length, 1)
  assert.equal(mergeInsurerFaxWithDefaults([]).length, defaultInsurerFaxList().length)
})

test('고정 FAX 가 없는 보험사는 번호를 추측하지 않고 가상팩스 안내를 돌려준다', () => {
  assert.match(noFixedFaxNote('삼성생명') ?? '', /가상팩스/)
  assert.match(noFixedFaxNote('한화생명') ?? '', /1588-6363/)
  assert.match(noFixedFaxNote('흥국화재') ?? '', /1688-1688/)
  assert.match(noFixedFaxNote('KDB생명') ?? '', /미확인/)
  assert.equal(noFixedFaxNote('삼성화재'), undefined)
  assert.equal(noFixedFaxNote(''), undefined)
  // 고정 FAX 가 없는 곳은 기본값(fax) 에도 들어 있지 않다
  const defaultInsurers = new Set(defaultInsurerFaxList().map((f) => normalizeInsurerName(f.insurer)))
  for (const name of ['삼성생명', '한화생명', '교보생명', '신한라이프', '흥국화재', 'KDB생명']) {
    assert.ok(!defaultInsurers.has(normalizeInsurerName(name)), name)
  }
})
