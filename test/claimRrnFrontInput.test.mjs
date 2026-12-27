/**
 * 주민등록번호 앞 6자리 수기 입력(③ 보험금 청구 Step 1) 단위 테스트.
 *  - YYMMDD 파싱·숫자만 남기기·붙여넣기 분리(990419-1234567 → 앞 6 + 뒤 7)
 *  - 뒷자리 첫 글자 세기 계산(1·2·5·6 → 19xx, 3·4·7·8 → 20xx, 9·0 → 18xx · 없으면 연도로 추정)
 *  - 고객 birth_date(YYYY-MM-DD) ↔ YYMMDD 왕복 호환 (저장소·초안은 예전 그대로 YYYY-MM-DD)
 *  - 청구서 PDF 채움(insuredBirth6·insuredRrn) 호환
 *  - Step 1 카드(ClaimBasicInfoCard): 달력 입력 제거·6자리 숫자 입력·자동 이동·안내 문구
 * 실행: node --test test/claimRrnFrontInput.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-rrn-'))

async function bundle(rel, name) {
  const out = await build({
    entryPoints: [resolve(root, rel)],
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
  const file = join(dir, `${name}.mjs`)
  await writeFile(file, out.outputFiles[0].text, 'utf8')
  return import(pathToFileURL(file).href)
}

const rrn = await bundle('src/renderer/src/services/insurance-claim/claimRrnFront.ts', 'rrn')
const defaults = await bundle('src/renderer/src/services/insurance-claim/claimFormDefaults.ts', 'defaults')
const store = await bundle('src/renderer/src/services/insurance-claim/claimWorkspaceStore.ts', 'store')
const fill = await bundle('src/renderer/src/services/insurance-claim/claimFormFill.ts', 'fill')

const { parseRrnFrontInput, rrnDigitsOnly, centuryForRrn, birthDateFromRrnFront } = rrn
const { birthToYYMMDD, expandClaimValues } = defaults

const dbForm = {
  id: 'form-db',
  insurer: 'DB손해보험',
  storagePath: 'db.pdf',
  fileName: 'DB손해보험_보험금청구서.pdf',
  template: [],
  updatedAt: ''
}

test.beforeEach(() => {
  store.resetClaimWorkspace()
})

test('앞 6자리 입력 — 숫자만 남기고, 붙여넣은 주민번호는 앞 6 + 뒤 7로 나눈다', () => {
  // 글자가 섞여 들어오면 즉시 버린다
  assert.equal(rrnDigitsOnly('99041a- b'), '99041')
  assert.deepEqual(parseRrnFrontInput('99041a'), { front6: '99041', back7: '' })
  assert.deepEqual(parseRrnFrontInput('99 0419'), { front6: '990419', back7: '' })
  assert.deepEqual(parseRrnFrontInput('990419'), { front6: '990419', back7: '' })
  assert.deepEqual(parseRrnFrontInput(''), { front6: '', back7: '' })

  // 990419-1234567 붙여넣기 → 앞 6자리 + 뒷자리 7자리
  assert.deepEqual(parseRrnFrontInput('990419-1234567'), { front6: '990419', back7: '1234567' })
  assert.deepEqual(parseRrnFrontInput(' 990419 1234567 '), { front6: '990419', back7: '1234567' })
  assert.deepEqual(parseRrnFrontInput('9904191234567'), { front6: '990419', back7: '1234567' })
  // 앞뒤에 다른 글자가 섞여도 숫자만 뽑아 나눈다
  assert.deepEqual(parseRrnFrontInput('주민번호 990419-1234567'), { front6: '990419', back7: '1234567' })
  // 뒷자리가 일부만 붙여넣어지면 있는 만큼만(최대 7자리)
  assert.deepEqual(parseRrnFrontInput('990419-12'), { front6: '990419', back7: '12' })
  assert.deepEqual(parseRrnFrontInput('990419-1234567890'), { front6: '990419', back7: '1234567' })
  // 6자리를 넘는 앞자리는 앞 6자리만 쓴다
  assert.equal(parseRrnFrontInput('990419123').front6, '990419')
})

test('앞 6자리 → 생년월일: 뒷자리 첫 글자 세기 규칙(1·2·5·6 → 19xx, 3·4·7·8 → 20xx, 9·0 → 18xx)', () => {
  // 1900년대 — 내국인 남(1)·여(2), 외국인 남(5)·여(6)
  for (const g of ['1', '2', '5', '6']) {
    assert.equal(birthDateFromRrnFront('990419', g), '1999-04-19', g)
    assert.equal(birthDateFromRrnFront('050215', g), '1905-02-15', g)
  }
  // 2000년대
  for (const g of ['3', '4', '7', '8']) {
    assert.equal(birthDateFromRrnFront('050215', g), '2005-02-15', g)
    assert.equal(birthDateFromRrnFront('990419', g), '2099-04-19', g)
  }
  // 1800년대
  assert.equal(birthDateFromRrnFront('050215', '9'), '1805-02-15')
  assert.equal(birthDateFromRrnFront('050215', '0'), '1805-02-15')

  // 뒷자리가 없으면 연도 두 자리로 추정(00~26 → 2000년대, 그 밖 → 1900년대)
  assert.equal(birthDateFromRrnFront('990419', ''), '1999-04-19')
  assert.equal(birthDateFromRrnFront('050215', ''), '2005-02-15')
  assert.equal(birthDateFromRrnFront('000215', undefined), '2000-02-15')
  assert.equal(birthDateFromRrnFront('000215', null), '2000-02-15')
  assert.equal(birthDateFromRrnFront('261231', ''), '2026-12-31')
  assert.equal(birthDateFromRrnFront('270101', ''), '1927-01-01')

  // 세기 함수 직접 확인
  assert.equal(centuryForRrn(99, '1'), 1900)
  assert.equal(centuryForRrn(99, '3'), 2000)
  assert.equal(centuryForRrn(99, '9'), 1800)
  assert.equal(centuryForRrn(99, '0'), 1800)
  assert.equal(centuryForRrn(99, ''), 1900)
  assert.equal(centuryForRrn(5, ''), 2000)

  // 달력에 없는 날짜·자리 수 부족·숫자가 아닌 값은 만들지 않는다
  assert.equal(birthDateFromRrnFront('991332', '1'), '')
  assert.equal(birthDateFromRrnFront('990230', '1'), '')
  assert.equal(birthDateFromRrnFront('991301', ''), '')
  assert.equal(birthDateFromRrnFront('99041', '1'), '')
  assert.equal(birthDateFromRrnFront('abcdef', ''), '')
  assert.equal(birthDateFromRrnFront('000229', ''), '2000-02-29') // 윤년
  assert.equal(birthDateFromRrnFront('010229', ''), '') // 평년 2월 29일
  // 뒷자리에 숫자가 없으면 없는 것으로 보고 추정한다
  assert.equal(birthDateFromRrnFront('990419', 'xxxx'), '1999-04-19')
})

test('고객 birth_date(YYYY-MM-DD) ↔ YYMMDD 왕복 호환', () => {
  const pairs = [
    ['1999-04-19', '990419', '1'],
    ['1985-03-15', '850315', '2'],
    ['2005-02-15', '050215', '3'],
    ['2026-12-27', '261227', '4'],
    ['1905-02-15', '050215', '1'],
    ['1805-02-15', '050215', '9']
  ]
  for (const [iso, six, g] of pairs) {
    // 고객 생년월일(YYYY-MM-DD) → 화면에 보여 줄 앞 6자리
    assert.equal(birthToYYMMDD(iso), six, iso)
    // 앞 6자리 + 뒷자리 첫 글자 → 저장소에 넣을 생년월일(YYYY-MM-DD)
    assert.equal(birthDateFromRrnFront(six, g), iso, `${six}+${g}`)
    // 다시 6자리로 뽑아도 같다(고객 자동 채움 → 화면 표시)
    assert.equal(birthToYYMMDD(birthDateFromRrnFront(six, g)), six, iso)
  }
})

test('고객 선택·초안 왕복 — 생년월일은 예전처럼 YYYY-MM-DD 로 유지되고 뒷자리는 초안에 새지 않는다', () => {
  store.pickClaimCustomer({
    name: '홍길동',
    phone: '010-1234-5678',
    birthDate: '1999-04-19',
    rrn: '990419-1234567'
  })
  let s = store.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredBirth, '1999-04-19')
  assert.equal(s.rrnBack, '1234567')
  assert.equal(birthToYYMMDD(s.basicInfo.insuredBirth), '990419')

  // 초안은 예전 그대로 YYYY-MM-DD · 주민 뒷자리(rrnBack)는 절대 들어가지 않는다
  const draft = store.claimDraftFromWorkspace(s)
  assert.equal(draft.insuredBirth, '1999-04-19')
  assert.equal('rrnBack' in draft, false)
  assert.ok(!JSON.stringify(draft).includes('1234567'))

  // 달력 입력 시절의 옛 초안(YYYY-MM-DD)도 그대로 복원된다
  store.resetClaimWorkspace()
  store.applyClaimWorkspaceDraft({
    insuredName: '홍길동',
    insuredBirth: '1999-04-19',
    insurer: 'DB손해보험',
    picked: ['DB손해보험']
  })
  s = store.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredBirth, '1999-04-19')
  assert.equal(birthToYYMMDD(s.basicInfo.insuredBirth), '990419')
  assert.equal(s.rrnBack, '') // 뒷자리는 초안에 없으므로 메모리도 비어 있다

  // birth_date 없이 rrn(13자리)만 있는 고객 → 주민번호에서 생년월일을 계산해 YYYY-MM-DD 로 채운다
  store.resetClaimWorkspace()
  store.pickClaimCustomer({ name: '홍길동', rrn: '050215-3234567' })
  s = store.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredBirth, '2005-02-15')
  assert.equal(s.rrnBack, '3234567')

  // 저장소의 세기 계산은 공용 헬퍼와 같은 규칙이다
  assert.equal(store.birthDateFromRrnParts('990419', '1'), '1999-04-19')
  assert.equal(store.birthDateFromRrnParts('050215', '3'), '2005-02-15')
  assert.equal(store.birthDateFromRrnParts('000215', ''), '2000-02-15')
  assert.equal(store.birthDateFromRrnParts('991332', ''), '')
})

test('PDF 청구서 채움 호환 — 수기 입력 6자리에서 만든 생년월일이 insuredBirth6·insuredRrn 으로 그대로 간다', () => {
  // ① 앞 6자리 + 뒷자리 첫 글자 → 생년월일(YYYY-MM-DD)
  const iso = birthDateFromRrnFront('990419', '1')
  assert.equal(iso, '1999-04-19')

  // ② Step 4 가 저장소 값으로 만드는 입력값 — customer.birthDate·draft.insuredBirth 모두 YYYY-MM-DD
  const values = fill.buildClaimFormValues({
    customer: { name: '홍길동', phone: '010-1234-5678', birthDate: iso },
    draft: { insuredName: '홍길동', insuredBirth: iso, insurer: 'DB손해보험', picked: ['DB손해보험'] },
    insurer: 'DB손해보험',
    claimDate: '2026-12-27',
    rrnBack: '1234567'
  })
  assert.equal(values.insuredBirth, '1999-04-19')
  assert.equal(values.insuredRrnBack, '1234567')

  // ③ 공식 양식 기본 배치 — 주민번호 13자리(990419-1234567)가 그대로 들어간다
  const items = fill.buildClaimFormItemsForForm(dbForm, values)
  assert.equal(items.find((i) => i.fieldKey === 'insuredRrn')?.text, '990419-1234567')

  // 뒷자리가 없으면 앞 6자리만
  const only6 = fill.buildClaimFormValues({
    customer: { name: '홍길동', birthDate: iso },
    insurer: 'DB손해보험',
    claimDate: '2026-12-27'
  })
  assert.equal(fill.buildClaimFormItemsForForm(dbForm, only6).find((i) => i.fieldKey === 'insuredRrn')?.text, '990419')

  // ④ 파생값(expandClaimValues)도 YYYY-MM-DD 에서 6자리·전체 주민번호를 만든다
  const exp = expandClaimValues({ insuredBirth: iso, insuredRrnBack: '1234567' })
  assert.equal(exp.insuredBirth6, '990419')
  assert.equal(exp.insuredRrn, '990419-1234567')
  assert.equal(expandClaimValues({ insuredBirth: iso }).insuredBirth6, '990419')
  // 화면에 보여 주는 생년월일 표기는 예전 그대로 점 표기(YYYY.MM.DD)
  assert.equal(iso.replace(/-/g, '.'), '1999.04.19')
})

test('Step 1 카드 — 달력(date) 입력을 6자리 숫자 수기 입력으로 바꿨고 자동 이동·안내가 들어 있다', () => {
  const src = readFileSync(resolve(root, 'src/renderer/src/components/insurance-claim/ClaimBasicInfoCard.tsx'), 'utf8')
  const start = src.indexOf('id="claim-basic-birth"')
  assert.ok(start > 0, '앞 6자리 입력칸이 있어야 한다')
  const block = src.slice(start, src.indexOf('/>', start))

  // 달력 입력은 없어졌다
  assert.ok(!block.includes('type="date"'))
  assert.ok(!src.includes('생년월일을 고르세요'))
  // 6자리 숫자 수기 입력
  assert.ok(block.includes('type="text"'))
  assert.ok(block.includes('inputMode="numeric"'))
  assert.ok(block.includes('maxLength={6}'))
  assert.ok(block.includes('placeholder="앞 6자리 (예: 990419)"'))
  assert.ok(block.includes('value={birthInput}'))
  // 붙여넣기 분리(990419-1234567) — maxLength 에 잘리기 전에 클립보드 글자를 직접 읽는다
  assert.ok(block.includes("e.clipboardData.getData('text')"))
  assert.ok(src.includes('parseRrnFrontInput(text)'))
  // 6자리가 차면 뒷자리 칸으로 자동 이동
  assert.ok(src.includes("document.getElementById('claim-basic-rrn')?.focus()"))
  // 뒷자리 첫 글자가 바뀌면 세기를 다시 계산
  assert.ok(src.includes('birthDateFromRrnFront(birthInput, values.rrnBack)'))
  // 안내 문구
  assert.ok(src.includes('예: 990419 (6자리 입력하면 뒷자리로 자동 이동해요)'))
  // 뒷자리 칸은 그대로 메모리 전용(rrnBack — onChange 로만 전달)
  const rrnStart = src.indexOf('id="claim-basic-rrn"')
  const rrnBlock = src.slice(rrnStart, src.indexOf('/>', rrnStart))
  assert.ok(rrnBlock.includes('maxLength={7}'))
  assert.ok(rrnBlock.includes('value={values.rrnBack}'))
})
