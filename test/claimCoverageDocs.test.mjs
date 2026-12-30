// 보험금 청구비서 — 보장분석표·증권(가입 내역)을 병원 서류와 구분하고 담보를 옮겨 담기 (2026-12-30)
// 청구서류와 KB 보장분석을 같이 올렸는데 보장분석의 담보가 하나도 안 읽혀 "증권 없음" 안내만 나오던 문제.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const out = await build({ entryPoints: ['src/renderer/src/services/insurance-claim/claimCoverageDocs.ts'], bundle: true, format: 'esm', write: false, platform: 'node' })
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)

test('파일 이름으로 가입 내역(보장분석·증권)과 병원 서류를 가른다', () => {
  assert.equal(m.guessClaimFileKind('홍길동_KB보장분석.pdf'), 'coverage')
  assert.equal(m.guessClaimFileKind('보장 분석 결과.png'), 'coverage')
  assert.equal(m.guessClaimFileKind('메리츠 보험증권.pdf'), 'coverage')
  assert.equal(m.guessClaimFileKind('가입내역조회.jpg'), 'coverage')
  // 병원 서류는 '내역'이 들어 있어도 병원 서류
  assert.equal(m.guessClaimFileKind('진료비 세부내역서.pdf'), 'medical')
  assert.equal(m.guessClaimFileKind('진단서.jpg'), 'medical')
  assert.equal(m.guessClaimFileKind('입퇴원확인서.pdf'), 'medical')
  // 이름으로 알 수 없으면 병원 서류(화면에서 손으로 바꾼다)
  assert.equal(m.guessClaimFileKind('KakaoTalk_20261230_1.jpg'), 'medical')
  assert.equal(m.guessClaimFileKind(''), 'medical')
})

test('보장분석 판독 결과 → 계약마다 증권 한 건, 금액은 만원에서 원으로', () => {
  const docs = m.coveragePoliciesToClaimDocs(
    [
      {
        insurer: '메리츠화재',
        product: '알파Plus보장보험',
        contractDate: '2019-03-15',
        paidUp: false,
        items: [
          { category: '입원비', label: '질병입원일당(1일이상)', amountText: '3만원/일', amountManwon: 3 },
          { category: '수술비', label: '질병수술비', amountText: '30만원', amountManwon: 30 },
          { category: '기타', label: '', amountText: '', amountManwon: null }
        ]
      },
      { insurer: 'KB손해보험', product: null, items: [{ label: '실손의료비(급여)', amountText: '5천만원', amountManwon: 5000 }] },
      // 담보가 없는 계약은 버린다
      { insurer: '삼성생명', product: '종신', items: [] }
    ],
    'KB보장분석.pdf'
  )
  assert.equal(docs.length, 2)
  assert.deepEqual(docs.map((d) => d.docType), ['증권', '증권'])
  assert.deepEqual(docs.map((d) => d.index), [1, 2])
  assert.equal(docs[0].insurer, '메리츠화재')
  assert.equal(docs[0].productName, '알파Plus보장보험')
  assert.equal(docs[0].fileName, 'KB보장분석.pdf')
  assert.equal(docs[0].coverages.length, 2)
  assert.deepEqual(docs[0].coverages[0], { name: '질병입원일당(1일이상)', amount: 30000, payRule: '가입금액 3만원/일' })
  assert.equal(docs[0].coverages[1].amount, 300000)
  assert.match(docs[0].notes, /계약일 2019-03-15/)
  assert.equal(docs[1].coverages[0].amount, 50000000)
  assert.deepEqual(docs[1].medicalFacts, [])
})

test('금액을 못 읽은 담보도 이름은 남긴다 (담보가 통째로 빠지지 않게)', () => {
  const docs = m.coveragePoliciesToClaimDocs([{ insurer: 'DB손해보험', product: null, items: [{ label: '상해수술비', amountText: '', amountManwon: null }] }], 'a.png')
  assert.deepEqual(docs[0].coverages, [{ name: '상해수술비' }])
})

test('가입 내역 서류 종류는 보험사에 보내지 않는 서류로 본다', () => {
  assert.equal(m.isCoverageDocType('증권'), true)
  assert.equal(m.isCoverageDocType('보장분석'), true)
  assert.equal(m.isCoverageDocType('진단서'), false)
  assert.equal(m.isCoverageDocType(null), false)
})

test('가입 내역 요약 — 회사 수와 담보 수', () => {
  const s = m.coverageDocSummary([
    { index: 1, docType: '증권', insurer: '메리츠화재', coverages: [{ name: 'a' }, { name: 'b' }], medicalFacts: [] },
    { index: 2, docType: '증권', insurer: '메리츠화재', coverages: [{ name: 'c' }], medicalFacts: [] },
    { index: 3, docType: '진단서', insurer: null, coverages: [], medicalFacts: [{ fact: '입원' }] }
  ])
  assert.deepEqual(s, { insurers: ['메리츠화재'], coverageCount: 3 })
})
