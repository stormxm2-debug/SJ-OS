/**
 * 공식 청구서 양식 자동 채움 공통 유틸 — 보험사 매칭 · 고객/초안/판독값 조합 · 항목 생성 테스트.
 * 실행: node --test test/claimFormFill.test.mjs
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
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-fill-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(file)
const { findClaimForm, buildClaimFormValues, buildClaimFormItemsForForm, buildFilledClaimFormPdf, filledClaimFieldLabels } = mod

const samsungForm = {
  id: 'form-1',
  insurer: '삼성화재',
  storagePath: 'x.pdf',
  fileName: '삼성화재_청구서.pdf',
  template: [],
  updatedAt: ''
}

const dbForm = {
  id: 'form-db',
  insurer: 'DB손해보험',
  storagePath: 'db.pdf',
  fileName: 'DB손해보험_보험금청구서.pdf',
  template: [],
  updatedAt: ''
}

const DUMMY_SIG = 'data:image/png;base64,iVBORw0KGgo='

const customer = {
  name: '홍길동',
  phone: '010-1234-5678',
  birthDate: '1990-01-01'
}

test('findClaimForm — 보험사 표기가 달라도 정규화해서 같은 양식을 찾는다', () => {
  assert.equal(findClaimForm([samsungForm], '삼성화재해상보험(주)')?.id, 'form-1')
  assert.equal(findClaimForm([samsungForm], '삼성 화재')?.id, 'form-1')
  assert.equal(findClaimForm([samsungForm], 'KB손해보험'), undefined)
  assert.equal(findClaimForm([samsungForm], ''), undefined)
  // 생명보험은 손해보험과 구분한다
  assert.equal(findClaimForm([samsungForm], '삼성생명'), undefined)
  // 임의 보험사 이름은 공백만 다르면 찾는다
  assert.equal(findClaimForm([{ ...samsungForm, insurer: '우리회사전용' }], '우리회사 전용')?.insurer, '우리회사전용')
})

test('고객 정보만으로 성명·생년월일·연락처·예금주·청구일을 채운다', () => {
  const v = buildClaimFormValues({ customer, insurer: '삼성화재', claimDate: '2026-12-23' })
  assert.equal(v.insuredName, '홍길동')
  assert.equal(v.insuredBirth, '1990-01-01')
  assert.equal(v.insuredPhone, '010-1234-5678')
  assert.equal(v.accountHolder, '홍길동')
  assert.equal(v.claimDate, '2026-12-23')
  assert.equal(v.hospital, undefined)
})

test('같은 고객의 빠른도구 초안이 있으면 병원·진단·사고경위·계좌를 가져온다', () => {
  const draft = {
    insurer: '삼성화재',
    picked: ['삼성화재'],
    policyNo: '2020-1234567',
    insuredName: '홍길동',
    accidentDate: '2026-12-01',
    hospital: '광주OO병원',
    diagnosis: '급성 기관지염',
    detail: '야외 활동 중 넘어져 내원',
    bank: '국민은행',
    account: '123456-01-234567',
    accountHolder: '홍길동'
  }
  const v = buildClaimFormValues({ customer, draft, insurer: '삼성화재해상보험(주)', claimDate: '2026-12-23' })
  assert.equal(v.accidentDate, '2026-12-01')
  assert.equal(v.hospital, '광주OO병원')
  assert.equal(v.diagnosis, '급성 기관지염')
  assert.equal(v.detail, '야외 활동 중 넘어져 내원')
  assert.equal(v.bank, '국민은행')
  assert.equal(v.account, '123456-01-234567')
  assert.equal(v.policyNo, '2020-1234567')
})

test('다른 고객 이름의 초안은 쓰지 않는다 — 남의 값이 섞이지 않는다', () => {
  const draft = {
    insurer: '삼성화재',
    picked: ['삼성화재'],
    policyNo: '2020-1234567',
    insuredName: '김다른',
    hospital: '다른병원',
    detail: '다른 사람 사고',
    bank: '우리은행',
    account: '999-999'
  }
  const v = buildClaimFormValues({ customer, draft, insurer: '삼성화재', claimDate: '2026-12-23' })
  assert.equal(v.insuredName, '홍길동')
  assert.equal(v.hospital, undefined)
  assert.equal(v.detail, undefined)
  assert.equal(v.bank, undefined)
  assert.equal(v.policyNo, undefined)
})

test('증권번호는 해당 보험사와 일치할 때만 초안에서 가져온다', () => {
  const draft = { insurer: 'KB손해보험', picked: ['KB손해보험'], policyNo: 'KB-123', insuredName: '홍길동' }
  const v = buildClaimFormValues({ customer, draft, insurer: '삼성화재', claimDate: '2026-12-23' })
  assert.equal(v.policyNo, undefined)
  const v2 = buildClaimFormValues({ customer, draft, insurer: 'KB손해보험', claimDate: '2026-12-23' })
  assert.equal(v2.policyNo, 'KB-123')
})

test('청구비서 판독 문서 — 같은 보험사 증권번호와 진료 사실로 사고일·사고경위를 보충한다', () => {
  const docs = [
    { insurer: '삼성화재', policyNo: 'POL-1', medicalFacts: [] },
    {
      insurer: null,
      medicalFacts: [
        { date: '2026-12-01', fact: '우측 손목 염좌로 내원' },
        { date: '2026-12-05', fact: '물리치료 3회' },
        { date: '2026-12-09', fact: '약물치료' },
        { date: '2026-12-12', fact: '넷째 사실은 안 넣음' }
      ]
    }
  ]
  const v = buildClaimFormValues({ customer, docs, insurer: '삼성화재', claimDate: '2026-12-23' })
  assert.equal(v.policyNo, 'POL-1')
  assert.equal(v.accidentDate, '2026-12-01')
  assert.equal(v.detail, '우측 손목 염좌로 내원 / 물리치료 3회 / 약물치료')
})

test('생년월일이 없고 주민번호만 있으면 주민번호에서 생년월일을 계산한다', () => {
  const v = buildClaimFormValues({
    customer: { name: '홍길동', rrn: '900101-1234567' },
    insurer: '삼성화재',
    claimDate: '2026-12-23'
  })
  assert.equal(v.insuredBirth, '1990-01-01')
})

test('양식 항목 생성 — 삼성화재 기본 위치 + 파생값(사고일·청구일·생년월일6) + 칸 폭 포함', () => {
  const v = buildClaimFormValues({
    customer,
    insurer: '삼성화재',
    claimDate: '2026-12-23',
    docs: [{ medicalFacts: [{ date: '2026-12-01', fact: '내원' }] }]
  })
  const items = buildClaimFormItemsForForm(samsungForm, v)
  const byText = (t) => items.find((i) => i.text === t)
  assert.ok(byText('홍길동'))
  assert.ok(byText('900101')) // 1990-01-01 → 900101
  assert.ok(byText('26'))
  assert.ok(byText('12'))
  assert.ok(byText('01'))
  assert.ok(byText('2026'))
  assert.ok(byText('23'))
  // detail 칸은 최대 폭(페이지 비율)이 함께 넘어간다
  const detail = items.find((i) => i.fieldKey === 'detail')
  assert.equal(detail.text, '내원')
  assert.ok(detail.maxWidthF > 0 && detail.maxWidthF < 1)
  // 모든 text 항목에 개행이 없고 maxWidthF 가 있으면 페이지 안이다
  for (const it of items) {
    assert.ok(!/[\r\n]/.test(it.text))
    if (it.maxWidthF !== undefined) assert.ok(it.xf + it.maxWidthF <= 1, it.fieldKey)
  }
})

test('손해보험 기본 양식(메리츠화재·하나)도 보험사 이름으로 자동 배치 항목을 만든다', () => {
  const v = buildClaimFormValues({
    customer,
    insurer: '메리츠화재',
    claimDate: '2026-12-23',
    draft: { insurer: '메리츠화재', picked: ['메리츠화재'], policyNo: '202612345678', insuredName: '홍길동' },
    docs: [{ medicalFacts: [{ date: '2026-12-03', fact: '기침으로 내원' }] }]
  })
  const meritzItems = buildClaimFormItemsForForm({ ...samsungForm, insurer: '메리츠화재' }, v)
  assert.equal(meritzItems.find((i) => i.fieldKey === 'policyNo')?.text, '202612345678')
  assert.equal(meritzItems.find((i) => i.fieldKey === 'accidentYY')?.text, '26')
  assert.equal(meritzItems.find((i) => i.fieldKey === 'claimYYYY')?.text, '2026')
  assert.equal(meritzItems.find((i) => i.fieldKey === 'claimDD')?.text, '23')
  assert.ok(meritzItems.some((i) => i.fieldKey === 'detail' && i.text === '기침으로 내원'))

  // "20__ 년" 이 인쇄된 하나 양식은 청구일 연도를 뒤 두 자리(claimYY)로 넣는다
  const hanaItems = buildClaimFormItemsForForm({ ...samsungForm, insurer: '하나' }, v)
  assert.equal(hanaItems.find((i) => i.fieldKey === 'claimYY')?.text, '26')
  assert.equal(hanaItems.find((i) => i.fieldKey === 'claimYYYY'), undefined)
})

test('미리보기 라벨 — 채워지는 항목 이름만 중복 없이 나온다', () => {
  const v = buildClaimFormValues({ customer, insurer: '삼성화재', claimDate: '2026-12-23' })
  const labels = filledClaimFieldLabels(samsungForm, v)
  // 삼성화재도 주민번호 전체(insuredRrn)·동의 체크(기본 ON)가 들어간다
  assert.deepEqual(labels, ['성명', '주민번호', '예금주', '연락처', '청구일', '동의서 V체크'])
  const v2 = buildClaimFormValues({
    customer,
    insurer: '삼성화재',
    claimDate: '2026-12-23',
    docs: [{ medicalFacts: [{ date: '2026-12-01', fact: '내원' }] }]
  })
  assert.ok(filledClaimFieldLabels(samsungForm, v2).includes('사고일'))
  assert.ok(filledClaimFieldLabels(samsungForm, v2).includes('사고경위'))
})

test('주민번호 뒷자리(rrnBack)를 메모리에서 받아 14자 전체를 채우고, 없으면 앞 6자리만 유지한다', () => {
  const full = buildClaimFormValues({ customer, insurer: 'DB손해보험', claimDate: '2026-12-23', rrnBack: '1234567' })
  assert.equal(full.insuredBirth, '1990-01-01')
  assert.equal(full.insuredRrnBack, '1234567')
  const dbItems = buildClaimFormItemsForForm(dbForm, full)
  const rrn = dbItems.find((i) => i.fieldKey === 'insuredRrn')
  assert.equal(rrn?.text, '900101-1234567')
  // 뒷자리가 없으면 앞 6자리만
  const only6 = buildClaimFormValues({ customer, insurer: 'DB손해보험', claimDate: '2026-12-23' })
  assert.equal(only6.insuredRrnBack, undefined)
  assert.equal(buildClaimFormItemsForForm(dbForm, only6).find((i) => i.fieldKey === 'insuredRrn')?.text, '900101')
  // 고객 레코드의 rrn 이 13자리면 그 뒷자리도 쓴다
  const fromCustomer = buildClaimFormValues({
    customer: { name: '홍길동', rrn: '900101-7654321' },
    insurer: 'DB손해보험',
    claimDate: '2026-12-23'
  })
  assert.equal(fromCustomer.insuredRrnBack, '7654321')
  assert.equal(buildClaimFormItemsForForm(dbForm, fromCustomer).find((i) => i.fieldKey === 'insuredRrn')?.text, '900101-7654321')
  // 잘못된 자리 수의 rrnBack 은 무시한다
  const bad = buildClaimFormValues({ customer, insurer: 'DB손해보험', claimDate: '2026-12-23', rrnBack: '12' })
  assert.equal(bad.insuredRrnBack, undefined)
})

test('동의서 일괄 V체크(기본 ON, 끌 수 있음)와 서명 이미지(있을 때만) 배치', () => {
  const v = buildClaimFormValues({
    customer,
    insurer: 'DB손해보험',
    claimDate: '2026-12-23',
    draft: { insurer: 'DB손해보험', picked: ['DB손해보험'], insuredName: '홍길동' }
  })
  const on = buildClaimFormItemsForForm(dbForm, v, { consentChecks: true, signatureDataUrl: DUMMY_SIG })
  const checks = on.filter((i) => i.kind === 'check')
  const sigs = on.filter((i) => i.kind === 'signature')
  assert.equal(checks.length, 11)
  assert.equal(sigs.length, 6)
  assert.deepEqual(checks.map((i) => i.page).sort(), [1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4])
  assert.deepEqual(sigs.map((i) => i.page).sort(), [0, 0, 0, 4, 4, 4])
  for (const s of sigs) {
    assert.equal(s.signatureDataUrl, DUMMY_SIG)
    assert.ok(s.widthF > 0 && s.heightF > 0)
  }
  assert.ok(checks.every((c) => c.page !== 5 && c.page !== 6)) // 6~7쪽 안내문에는 체크 없음

  // 동의 체크 기본값은 ON, 명시적으로 끄면 체크 항목이 빠진다
  assert.equal(buildClaimFormItemsForForm(dbForm, v).filter((i) => i.kind === 'check').length, 11)
  assert.equal(buildClaimFormItemsForForm(dbForm, v, { consentChecks: false }).filter((i) => i.kind === 'check').length, 0)
  // 서명 이미지가 없으면 서명란을 비워 둔다
  assert.equal(buildClaimFormItemsForForm(dbForm, v, { consentChecks: true, signatureDataUrl: null }).filter((i) => i.kind === 'signature').length, 0)
  // png 가 아닌 값은 서명으로 넣지 않는다
  assert.equal(buildClaimFormItemsForForm(dbForm, v, { signatureDataUrl: 'javascript:alert(1)' }).filter((i) => i.kind === 'signature').length, 0)
})

test('미리보기 라벨 — 동의 체크·서명도 옵션에 따라 이름이 붙는다', () => {
  const v = buildClaimFormValues({ customer, insurer: 'DB손해보험', claimDate: '2026-12-23', rrnBack: '1234567' })
  const withOpts = filledClaimFieldLabels(dbForm, v, { consentChecks: true, signatureDataUrl: DUMMY_SIG })
  assert.ok(withOpts.includes('주민번호'))
  assert.ok(withOpts.includes('동의서 V체크'))
  assert.ok(withOpts.includes('서명'))
  const off = filledClaimFieldLabels(dbForm, v, { consentChecks: false, signatureDataUrl: null })
  assert.ok(!off.includes('동의서 V체크'))
  assert.ok(!off.includes('서명'))
})

test('손보 8곳 모두 — 주민번호 뒷자리(14자)·동의서 V체크·서명 항목이 만들어지고, 뒷자리 없으면 6자리만 나온다', () => {
  const insurers = ['삼성화재', '현대해상', 'KB손해보험', '메리츠화재', '한화손해보험', '흥국화재', '하나손해보험', 'NH농협손해보험']
  for (const insurer of insurers) {
    const form = { ...samsungForm, id: `form-${insurer}`, insurer, fileName: `${insurer}_보험금청구서.pdf` }
    const v = buildClaimFormValues({ customer, insurer, claimDate: '2026-12-23', rrnBack: '1234567' })
    const items = buildClaimFormItemsForForm(form, v, { consentChecks: true, signatureDataUrl: DUMMY_SIG })
    const rrn = items.find((i) => i.fieldKey === 'insuredRrn')
    assert.equal(rrn?.text, '900101-1234567', insurer)
    assert.ok(items.filter((i) => i.kind === 'check').length >= 10, insurer)
    assert.ok(items.filter((i) => i.kind === 'signature').length >= 2, insurer)
    // 서명 이미지가 없으면 서명란은 비워 둔다
    assert.equal(buildClaimFormItemsForForm(form, v).filter((i) => i.kind === 'signature').length, 0, insurer)
    // 뒷자리 없으면 앞 6자리만
    const only6 = buildClaimFormValues({ customer, insurer, claimDate: '2026-12-23' })
    assert.equal(buildClaimFormItemsForForm(form, only6).find((i) => i.fieldKey === 'insuredRrn')?.text, '900101', insurer)
  }
})

test('한글 자소 분리(NFD) 입력도 NFC 완성형으로 정규화해 값을 만들고 그린다 (예금주 김세종 깨짐 방지)', () => {
  const nfdName = '홍길동'.normalize('NFD')
  const nfdHolder = '김세종'.normalize('NFD')
  const v = buildClaimFormValues({
    customer: { ...customer, name: nfdName },
    draft: { insurer: 'DB손해보험', picked: ['DB손해보험'], insuredName: nfdName, accountHolder: nfdHolder },
    insurer: 'DB손해보험',
    claimDate: '2026-12-23'
  })
  assert.equal(v.insuredName, '홍길동')
  assert.equal(v.accountHolder, '김세종')
  assert.equal(v.insuredName, v.insuredName.normalize('NFC'))
  const items = buildClaimFormItemsForForm(dbForm, v)
  const holder = items.find((i) => i.fieldKey === 'accountHolder')
  assert.equal(holder?.text, '김세종')
  assert.equal(holder?.text, holder?.text.normalize('NFC'))
})

test('buildFilledClaimFormPdf — 양식을 내려받아 항목을 채운 PDF 바이트를 돌려준다', async () => {
  const v = buildClaimFormValues({ customer, insurer: '삼성화재', claimDate: '2026-12-23' })
  let downloadedForm = null
  let filledItems = null
  const res = await buildFilledClaimFormPdf(samsungForm, v, {
    download: async (form) => {
      downloadedForm = form
      return { ok: true, data: new ArrayBuffer(4) }
    },
    fill: async (_original, items) => {
      filledItems = items
      return new Uint8Array([1, 2, 3])
    }
  })
  assert.equal(res.ok, true)
  assert.deepEqual([...res.bytes], [1, 2, 3])
  assert.equal(downloadedForm.id, 'form-1')
  assert.ok(filledItems.length > 0)
  assert.equal(res.itemCount, filledItems.length)
})

test('buildFilledClaimFormPdf — 동의 체크·서명 옵션을 fill 에 넘긴다', async () => {
  const v = buildClaimFormValues({ customer, insurer: 'DB손해보험', claimDate: '2026-12-23' })
  let items = null
  const res = await buildFilledClaimFormPdf(
    dbForm,
    v,
    {
      download: async () => ({ ok: true, data: new ArrayBuffer(4) }),
      fill: async (_original, it) => {
        items = it
        return new Uint8Array([1])
      }
    },
    { consentChecks: true, signatureDataUrl: DUMMY_SIG }
  )
  assert.equal(res.ok, true)
  assert.equal(items.filter((i) => i.kind === 'check').length, 11)
  assert.equal(items.filter((i) => i.kind === 'signature').length, 6)
})

test('buildFilledClaimFormPdf — 양식 다운로드 실패·빈 값·채우기 실패를 오류로 돌려준다', async () => {
  const v = buildClaimFormValues({ customer, insurer: '삼성화재', claimDate: '2026-12-23' })
  const noDownload = await buildFilledClaimFormPdf(samsungForm, v, {
    download: async () => ({ ok: false, error: '양식 파일을 불러오지 못했습니다.' }),
    fill: async () => new Uint8Array([1])
  })
  assert.equal(noDownload.ok, false)
  assert.match(noDownload.error, /불러오지/)

  // 값이 하나도 없으면(동의 체크도 끄면) 채울 항목이 없어 오류를 돌려준다
  const empty = await buildFilledClaimFormPdf(
    samsungForm,
    {},
    {
      download: async () => ({ ok: true, data: new ArrayBuffer(1) }),
      fill: async () => new Uint8Array([1])
    },
    { consentChecks: false }
  )
  assert.equal(empty.ok, false)
  assert.match(empty.error, /채울 항목/)

  const fillFails = await buildFilledClaimFormPdf(samsungForm, v, {
    download: async () => ({ ok: true, data: new ArrayBuffer(1) }),
    fill: async () => {
      throw new Error('pdf error')
    }
  })
  assert.equal(fillFails.ok, false)
  assert.match(fillFails.error, /PDF/)
})
