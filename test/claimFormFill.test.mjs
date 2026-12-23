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

test('생년월일이 없고 주민번호만 있으면 앞 6자리를 생년월일로 쓴다', () => {
  const v = buildClaimFormValues({
    customer: { name: '홍길동', rrn: '900101-1234567' },
    insurer: '삼성화재',
    claimDate: '2026-12-23'
  })
  assert.equal(v.insuredBirth, '900101')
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
  assert.deepEqual(labels, ['성명', '생년월일', '예금주', '연락처', '청구일'])
  const v2 = buildClaimFormValues({
    customer,
    insurer: '삼성화재',
    claimDate: '2026-12-23',
    docs: [{ medicalFacts: [{ date: '2026-12-01', fact: '내원' }] }]
  })
  assert.ok(filledClaimFieldLabels(samsungForm, v2).includes('사고일'))
  assert.ok(filledClaimFieldLabels(samsungForm, v2).includes('사고경위'))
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

test('buildFilledClaimFormPdf — 양식 다운로드 실패·빈 값·채우기 실패를 오류로 돌려준다', async () => {
  const v = buildClaimFormValues({ customer, insurer: '삼성화재', claimDate: '2026-12-23' })
  const noDownload = await buildFilledClaimFormPdf(samsungForm, v, {
    download: async () => ({ ok: false, error: '양식 파일을 불러오지 못했습니다.' }),
    fill: async () => new Uint8Array([1])
  })
  assert.equal(noDownload.ok, false)
  assert.match(noDownload.error, /불러오지/)

  const empty = await buildFilledClaimFormPdf(samsungForm, {}, {
    download: async () => ({ ok: true, data: new ArrayBuffer(1) }),
    fill: async () => new Uint8Array([1])
  })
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
