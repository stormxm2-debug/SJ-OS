/**
 * 청구서 작업 공용 메모리 저장소(claimWorkspaceStore) 단위 테스트.
 *  - 메모리 전용(주민 뒷자리·서명·첨부서류)이 localStorage 초안으로 절대 새지 않는다
 *  - 두 화면이 같은 값(보험사 선택·기본정보·동의·서명)을 공유한다
 *  - 청구비서 결과 → 청구서 Step 4 연결(고객·보험사·진료일/진단명·서류)이 맞다
 * 실행: node --test test/claimWorkspaceStore.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  entryPoints: [resolve(root, 'src/renderer/src/services/insurance-claim/claimWorkspaceStore.ts')],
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
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-workspace-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(pathToFileURL(file).href)

const f = (name, size, type) => ({ name, size, type })

test.beforeEach(() => {
  mod.resetClaimWorkspace()
})

test('초기 상태 — 동의 일괄 V체크는 기본 켜짐, 민감 항목은 비어 있음', () => {
  const s = mod.getClaimWorkspaceState()
  assert.equal(s.consentChecked, true)
  assert.equal(s.step, 1)
  assert.equal(s.rrnBack, '')
  assert.equal(s.signatureDataUrl, null)
  assert.deepEqual(s.attachedFiles, [])
  assert.equal(s.formTabRequested, 0)
  assert.match(s.basicInfo.claimDate, /^\d{4}-\d{2}-\d{2}$/)
})

test('메모리 전용 항목(주민 뒷자리·서명·첨부서류)은 localStorage 초안에 절대 들어가지 않는다', () => {
  mod.patchClaimBasicInfo({ insuredName: '김세종', hospital: '광주병원', detail: '무릎 부상' })
  mod.setClaimRrnBack('1234567')
  mod.setClaimSignatureDataUrl('data:image/png;base64,AAAA')
  mod.addClaimAttachedFiles([f('진단서.pdf', 1000, 'application/pdf')])

  const draft = mod.claimDraftFromWorkspace(mod.getClaimWorkspaceState())
  const json = JSON.stringify(draft)
  for (const key of mod.CLAIM_MEMORY_ONLY_KEYS) {
    assert.equal(key in draft, false, `${key} 가 초안에 있으면 안 된다`)
  }
  assert.equal(json.includes('1234567'), false)
  assert.equal(json.includes('data:image/png'), false)
  assert.equal(json.includes('진단서.pdf'), false)
  assert.equal(draft.insuredName, '김세종')
  assert.equal(draft.hospital, '광주병원')
})

test('초안 복원은 비민감 항목만 반영하고 주민 뒷자리·서명·첨부서류·동의는 건드리지 않는다', () => {
  mod.setClaimRrnBack('9876543')
  mod.setClaimSignatureDataUrl('data:image/png;base64,SIG')
  mod.addClaimAttachedFiles([f('a.jpg', 10, 'image/jpeg')])
  mod.setClaimConsentChecked(false)

  mod.applyClaimWorkspaceDraft({
    insurer: '삼성화재',
    picked: ['삼성화재', '현대해상'],
    insuredName: '홍길동',
    hospital: '서울병원',
    custQuery: '홍길동',
    detail: '사고 경위'
  })

  const s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredName, '홍길동')
  assert.equal(s.basicInfo.hospital, '서울병원')
  assert.equal(s.basicInfo.detail, '사고 경위')
  assert.equal(s.insurer, '삼성화재')
  assert.deepEqual(s.selectedInsurers, ['삼성화재', '현대해상'])
  assert.equal(s.rrnBack, '9876543')
  assert.equal(s.signatureDataUrl, 'data:image/png;base64,SIG')
  assert.equal(s.attachedFiles.length, 1)
  assert.equal(s.consentChecked, false)
})

test('초안 비어 있음 판정 — 비민감 항목이 하나라도 있으면 비어 있지 않다', () => {
  const empty = mod.claimDraftFromWorkspace(mod.getClaimWorkspaceState())
  assert.equal(mod.isClaimWorkspaceDraftEmpty(empty), true)
  mod.patchClaimBasicInfo({ hospital: '병원' })
  const d = mod.claimDraftFromWorkspace(mod.getClaimWorkspaceState())
  assert.equal(mod.isClaimWorkspaceDraftEmpty(d), false)
})

test('주민 뒷자리는 숫자 7자리만, 서명·동의 설정이 공용 상태에 반영된다', () => {
  mod.setClaimRrnBack('12-34a567890')
  assert.equal(mod.getClaimWorkspaceState().rrnBack, '1234567')
  mod.setClaimSignatureDataUrl('data:image/png;base64,XYZ')
  assert.equal(mod.getClaimWorkspaceState().signatureDataUrl, 'data:image/png;base64,XYZ')
  mod.setClaimConsentChecked(false)
  assert.equal(mod.getClaimWorkspaceState().consentChecked, false)
  mod.setClaimConsentChecked(true)
  assert.equal(mod.getClaimWorkspaceState().consentChecked, true)
})

test('보험사 다중 선택 — 마지막에 누른 곳이 현재 보험사, 다시 누르면 해제', () => {
  mod.toggleClaimInsurer('삼성화재')
  mod.toggleClaimInsurer('현대해상')
  let s = mod.getClaimWorkspaceState()
  assert.deepEqual(s.selectedInsurers, ['삼성화재', '현대해상'])
  assert.equal(s.insurer, '현대해상')

  mod.toggleClaimInsurer('현대해상')
  s = mod.getClaimWorkspaceState()
  assert.deepEqual(s.selectedInsurers, ['삼성화재'])
  assert.equal(s.insurer, '삼성화재')

  // 이름 표기 변형(정규화 키)도 같은 보험사로 본다
  mod.toggleClaimInsurer('삼성화재해상보험(주)')
  s = mod.getClaimWorkspaceState()
  assert.deepEqual(s.selectedInsurers, [])
  assert.equal(s.insurer, '')
})

test('직접 입력 — 한 곳 선택은 풀고, 두 곳 이상 선택은 유지한다', () => {
  mod.toggleClaimInsurer('삼성화재')
  mod.setClaimInsurerDirect('지역농협보험')
  let s = mod.getClaimWorkspaceState()
  assert.equal(s.insurer, '지역농협보험')
  assert.deepEqual(s.selectedInsurers, [])

  mod.toggleClaimInsurer('삼성화재')
  mod.toggleClaimInsurer('현대해상')
  mod.setClaimInsurerDirect('지역농협보험')
  s = mod.getClaimWorkspaceState()
  assert.equal(s.insurer, '지역농협보험')
  assert.deepEqual(s.selectedInsurers, ['삼성화재', '현대해상'])
})

test('첨부 서류 추가는 이름:크기 중복을 제거하고, 삭제·전체 지우기가 된다', () => {
  const added = mod.addClaimAttachedFiles([
    f('진단서.pdf', 100, 'application/pdf'),
    f('진단서.pdf', 100, 'application/pdf'),
    f('영수증.jpg', 200, 'image/jpeg')
  ])
  assert.equal(added, 2)
  assert.equal(mod.getClaimWorkspaceState().attachedFiles.length, 2)

  mod.removeClaimAttachedFile(0)
  assert.deepEqual(
    mod.getClaimWorkspaceState().attachedFiles.map((x) => x.name),
    ['영수증.jpg']
  )
  mod.clearClaimAttachedFiles()
  assert.deepEqual(mod.getClaimWorkspaceState().attachedFiles, [])

  assert.equal(mod.isClaimDocFile({ type: 'application/pdf' }), true)
  assert.equal(mod.isClaimDocFile({ type: 'image/png' }), true)
  assert.equal(mod.isClaimDocFile({ type: 'text/plain' }), false)
})

test('고객 선택 — 이름·연락처·생년월일·예금주를 채우고 주민번호 13자리면 뒷자리 7자리를 메모리로 가져온다', () => {
  mod.pickClaimCustomer({ name: '김세종', phone: '010-9945-8675', birthDate: '1999-04-19', rrn: '990419-1234567' })
  let s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredName, '김세종')
  assert.equal(s.basicInfo.insuredPhone, '010-9945-8675')
  assert.equal(s.basicInfo.insuredBirth, '1999-04-19')
  assert.equal(s.basicInfo.accountHolder, '김세종')
  assert.equal(s.basicInfo.custQuery, '김세종')
  assert.equal(s.rrnBack, '1234567')

  mod.pickClaimCustomer({ name: '이영희', phone: '010-0000-0000', birthDate: '', rrn: '' })
  s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredName, '이영희')
  assert.equal(s.rrnBack, '')
})

test('고객 선택 — birthDate 가 없어도 rrn 만 있으면 생년월일(주민 앞 6자리)을 계산해 채운다 (2026-12-24 수정)', () => {
  // 앱 고객등록 화면은 rrn 만 저장하고 birth_date 는 비워 두는 경우가 많다.
  mod.pickClaimCustomer({ name: '김세종', phone: '010-9945-8675', birthDate: '', rrn: '990419-1234567' })
  let s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredBirth, '1999-04-19')
  assert.equal(s.rrnBack, '1234567')
  assert.equal(s.basicInfo.insuredName, '김세종')

  // 하이픈 없는 13자리
  mod.pickClaimCustomer({ name: '박영수', rrn: '8503151234567' })
  s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredBirth, '1985-03-15')
  assert.equal(s.rrnBack, '1234567')

  // 뒷자리가 마스킹돼 앞 6자리·성별코드만 있어도 생년월일은 계산하고, 뒷자리는 비워 둔다
  mod.pickClaimCustomer({ name: '이영희', rrn: '900101-1******' })
  s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredBirth, '1990-01-01')
  assert.equal(s.rrnBack, '')

  // 앞 6자리만 있는 경우 — 뒷자리 없이 세기를 추정한다
  assert.equal(mod.birthDateFromRrnParts('000215', '3'), '2000-02-15')
  assert.equal(mod.birthDateFromRrnParts('990419', ''), '1999-04-19')
  assert.equal(mod.birthDateFromRrnParts('991332', ''), '')
})

test('화면 이동 요청 — requestClaimFormTab(4)은 step 4로 맞추고 요청 횟수를 올린다', () => {
  mod.requestClaimFormTab(4)
  let s = mod.getClaimWorkspaceState()
  assert.equal(s.step, 4)
  assert.equal(s.formTabRequested, 1)
  mod.consumeClaimFormTabRequest()
  s = mod.getClaimWorkspaceState()
  assert.equal(s.formTabRequested, 0)
  assert.equal(s.step, 4)
  mod.requestClaimFormTab()
  assert.equal(mod.getClaimWorkspaceState().formTabRequested, 1)
  assert.equal(mod.getClaimWorkspaceState().step, 4)
})

test('청구비서 결과 변환 — 보험사(중복 제거)·진료일·진단명·사고경위·서류를 뽑는다', () => {
  const bridge = mod.buildAssistantWorkspaceBridge({
    customer: { name: '김세종', phone: '010-9945-8675', birthDate: '1999-04-19', rrn: '990419-1234567' },
    result: {
      grandTotal: 3500000,
      companies: [{ name: '삼성화재' }, { name: '삼성화재해상보험(주)' }, { name: '현대해상' }],
      docs: [
        {
          fileName: '진단서.pdf',
          docType: '진단서',
          insurer: '삼성화재',
          policyNo: 'P-1',
          medicalFacts: [
            { date: '2026-12-01', fact: '우측 무릎 골절 진단' },
            { date: '2026-12-03', fact: '수술 시행' }
          ]
        }
      ]
    },
    files: [f('진단서.pdf', 1000, 'application/pdf')]
  })
  assert.deepEqual(bridge.selectedInsurers, ['삼성화재', '현대해상'])
  assert.equal(bridge.insurer, '현대해상')
  assert.equal(bridge.basicInfo.insuredName, '김세종')
  assert.equal(bridge.basicInfo.insuredPhone, '010-9945-8675')
  assert.equal(bridge.basicInfo.insuredBirth, '1999-04-19')
  assert.equal(bridge.basicInfo.accidentDate, '2026-12-01')
  assert.equal(bridge.basicInfo.diagnosis, '우측 무릎 골절 진단')
  assert.equal(bridge.basicInfo.detail, '우측 무릎 골절 진단 / 수술 시행')
  assert.equal(bridge.rrnBack, '1234567')
  assert.equal(bridge.attachedFiles.length, 1)
  assert.equal(bridge.analysisDocs[0].docType, '진단서')
  assert.equal(bridge.analysisDocs[0].policyNo, 'P-1')
  assert.equal(bridge.analysisGrandTotal, 3500000)
})

test('applyAssistantResultToWorkspace — Step 4로 넘기고, 이미 적은 사고경위·예금주는 함부로 덮지 않는다', () => {
  mod.patchClaimBasicInfo({ detail: '내가 적어 둔 경위', accountHolder: '김세종' })
  mod.applyAssistantResultToWorkspace({
    manualName: '박영수',
    result: {
      grandTotal: 120000,
      companies: [{ name: 'DB손해보험' }],
      docs: [{ fileName: 'receipt.jpg', docType: '진료비영수증', medicalFacts: [{ fact: '2026.11.20 통원 진료' }] }]
    },
    files: [f('receipt.jpg', 50, 'image/jpeg')]
  })
  const s = mod.getClaimWorkspaceState()
  assert.equal(s.step, 4)
  assert.equal(s.basicInfo.insuredName, '박영수')
  assert.equal(s.basicInfo.detail, '내가 적어 둔 경위')
  assert.equal(s.basicInfo.accountHolder, '김세종')
  assert.equal(s.basicInfo.accidentDate, '2026-11-20')
  assert.equal(s.basicInfo.diagnosis, '2026.11.20 통원 진료')
  assert.deepEqual(s.selectedInsurers, ['DB손해보험'])
  assert.equal(s.insurer, 'DB손해보험')
  assert.equal(s.attachedFiles.length, 1)
  assert.equal(s.analysisDocs.length, 1)
  assert.equal(s.analysisGrandTotal, 120000)
})

test('applyAssistantResultToWorkspace — 예금주가 비어 있으면 고객 이름으로 채운다', () => {
  mod.applyAssistantResultToWorkspace({
    customer: { name: '최민수' },
    result: { companies: [], docs: [] },
    files: []
  })
  const s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredName, '최민수')
  assert.equal(s.basicInfo.accountHolder, '최민수')
})

test('팩스 제외 서류 — AI 판독 docType 이 증권·약관인 파일은 PDF 저장에서 빠진다', () => {
  const files = [
    f('증권.pdf', 10, 'application/pdf'),
    f('약관.pdf', 10, 'application/pdf'),
    f('진단서.pdf', 10, 'application/pdf'),
    f('사진.jpg', 10, 'image/jpeg')
  ]
  const docs = [
    { fileName: '증권.pdf', docType: '증권' },
    { fileName: '약관.pdf', docType: '약관' },
    { fileName: '진단서.pdf', docType: '진단서' }
  ]
  assert.deepEqual(
    mod.selectFaxableClaimFiles(files, docs).map((x) => x.name),
    ['진단서.pdf', '사진.jpg']
  )
  // 판독 정보가 없으면(파일 이름 매칭 없음) 전부 그대로 보낸다
  assert.equal(mod.selectFaxableClaimFiles(files, []).length, 4)
})

test('구독 — 상태가 바뀌면 알리고, 해제하면 더 이상 부르지 않는다', () => {
  let calls = 0
  const unsub = mod.subscribeClaimWorkspace(() => {
    calls += 1
  })
  mod.setClaimConsentChecked(false)
  assert.equal(calls, 1)
  mod.patchClaimBasicInfo({ hospital: 'A' })
  assert.equal(calls, 2)
  unsub()
  mod.setClaimConsentChecked(true)
  assert.equal(calls, 2)
})

test('청구비서 결과 변환 — 회사별·담보별 예상 금액(analysisCompanies)도 함께 넘긴다 (Step 4 추천 카드)', () => {
  const bridge = mod.buildAssistantWorkspaceBridge({
    customer: { name: '김세종' },
    result: {
      companies: [
        { name: '삼성화재', items: [{ coverage: '실손의료비', amount: 120000, calc: '통원 1회' }] },
        { name: '현대해상', items: [{ coverage: '골절수술비', amount: '500000' }] }
      ],
      docs: []
    }
  })
  assert.equal(bridge.analysisCompanies.length, 2)
  assert.equal(bridge.analysisCompanies[0].name, '삼성화재')
  assert.deepEqual(bridge.analysisCompanies[0].items[0], { coverage: '실손의료비', amount: 120000, calc: '통원 1회' })
  assert.deepEqual(bridge.analysisCompanies[1].items[0], { coverage: '골절수술비', amount: 500000 })
})

test('담보별 추천 카드에서 고른 보험사만 넘기면 그 목록으로 반영한다 (selectedInsurers)', () => {
  mod.applyAssistantResultToWorkspace({
    manualName: '박영수',
    result: {
      companies: [{ name: '삼성화재' }, { name: '현대해상' }],
      docs: []
    },
    selectedInsurers: ['현대해상']
  })
  const s = mod.getClaimWorkspaceState()
  assert.deepEqual(s.selectedInsurers, ['현대해상'])
  assert.equal(s.insurer, '현대해상')
  assert.equal(s.analysisCompanies.length, 2, '분석 결과 전체는 추천 카드 재구성용으로 남는다')
  assert.equal(s.step, 4)
})

test('보험금 발굴 → 워크스페이스: 고객·보험사만 넣고 이전 분석(서류·판독결과)은 비운다', () => {
  mod.patchClaimBasicInfo({ hospital: '이전병원', detail: '이전 경위' })
  mod.addClaimAttachedFiles([f('이전서류.pdf', 10, 'application/pdf')])
  mod.applyAssistantResultToWorkspace({
    manualName: '이전고객',
    result: { companies: [{ name: '이전보험사' }], docs: [{ fileName: '이전서류.pdf', docType: '진단서' }] }
  })
  mod.setClaimWorkspaceStep(4)

  mod.applyClaimFinderSelectionToWorkspace({
    customer: { name: '김세종', phone: '010-9945-8675', birthDate: '1999-04-19', rrn: '990419-1234567' },
    insurers: ['삼성화재', '삼성화재해상보험(주)', 'DB손해보험']
  })
  const s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredName, '김세종')
  assert.equal(s.basicInfo.insuredPhone, '010-9945-8675')
  assert.equal(s.basicInfo.insuredBirth, '1999-04-19')
  assert.equal(s.basicInfo.accountHolder, '김세종')
  assert.equal(s.basicInfo.hospital, '', '이전 사건의 입력값은 비운다')
  assert.equal(s.rrnBack, '1234567')
  assert.deepEqual(s.selectedInsurers, ['삼성화재', 'DB손해보험'], '같은 보험사는 정규화 키로 합친다')
  assert.equal(s.insurer, 'DB손해보험')
  assert.deepEqual(s.attachedFiles, [])
  assert.equal(s.analysisDocs.length, 0)
  assert.equal(s.analysisCompanies.length, 0)
  assert.equal(s.analysisGrandTotal, null)
})

test('보험금 발굴 → 청구서: 대표 진료 1건으로 사고일·병원·진단명·경위를 자동으로 채운다', () => {
  mod.applyClaimFinderSelectionToWorkspace({
    customer: { name: '김세종', phone: '010-9945-8675', birthDate: '1999-04-19' },
    insurers: ['삼성화재'],
    treatment: { date: '20250601', hospital: 'C병원', diagnosis: '대장암', procedure: '결장절제술', treatType: '외래' }
  })
  const b = mod.getClaimWorkspaceState().basicInfo
  assert.equal(b.accidentDate, '2025-06-01', '사고(진료)일 — input[type=date] 형식 YYYY-MM-DD')
  assert.equal(b.hospital, 'C병원')
  assert.equal(b.diagnosis, '대장암')
  assert.equal(b.detail, '2025.06.01 C병원 외래 진료 — 대장암 · 수술: 결장절제술')
})

test('보험금 발굴 진료값: 진단명이 없으면 수술명을 쓰고, 잘못된 날짜는 비운다', () => {
  const f = mod.claimFinderTreatmentFields({ date: '20250231', hospital: 'C병원', procedure: '결장절제술' })
  assert.equal(f.accidentDate, undefined, '달력에 없는 날짜는 채우지 않는다')
  assert.equal(f.diagnosis, '결장절제술')
  assert.equal(f.detail, 'C병원 — 결장절제술')
  assert.deepEqual(mod.claimFinderTreatmentFields(null), {})
  assert.equal(mod.isoDateFromYmd('20250601'), '2025-06-01')
  assert.equal(mod.isoDateFromYmd('2025-06-01'), '2025-06-01')
  assert.equal(mod.isoDateFromYmd('20251301'), '')
})

test('대표 진료 선택: 조건 확인 → 가능성 → 서류 필요 순, 같은 진료에 여러 담보가 붙어도 하나', () => {
  const events = [
    { id: 't1', date: '20250601', institution: 'A병원', diagnosisName: '위염' },
    { id: 't2', date: '20250701', institution: 'B병원', diagnosisName: '대장암' }
  ]
  const candidates = [
    { status: 'NEED_DOCUMENTS', treatmentEventIds: ['t1'] },
    { status: 'POTENTIAL', treatmentEventIds: ['t2'] },
    { status: 'POTENTIAL', treatmentEventIds: ['t2'] },
    { status: 'CONFIRMED_CONDITIONS', treatmentEventIds: ['t2'] }
  ]
  assert.equal(mod.representativeClaimTreatment(candidates, events).id, 't2')
  assert.equal(mod.representativeClaimTreatment(candidates.slice(0, 2), events).id, 't2')
  assert.equal(mod.representativeClaimTreatment(candidates.slice(0, 1), events).id, 't1')
  assert.equal(mod.representativeClaimTreatment([], events), null)
  assert.equal(mod.representativeClaimTreatment(candidates, []), null)
  assert.equal(mod.representativeClaimTreatment([{ status: 'POTENTIAL', treatmentEventIds: ['없는id'] }], events), null)
})

test('보험금 발굴(직접 입력 이름) → 워크스페이스: manualName 도 반영한다', () => {
  mod.applyClaimFinderSelectionToWorkspace({ manualName: '홍길동', insurers: [] })
  const s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredName, '홍길동')
  assert.equal(s.basicInfo.accountHolder, '홍길동')
  assert.deepEqual(s.selectedInsurers, [])
  assert.equal(s.insurer, '')
})

test('초기화 — 메모리 전용 항목까지 전부 비우고 동의는 기본 켜짐으로 돌아간다', () => {
  mod.patchClaimBasicInfo({ insuredName: '김세종', hospital: '병원', detail: '경위' })
  mod.setClaimRrnBack('1234567')
  mod.setClaimSignatureDataUrl('data:image/png;base64,S')
  mod.addClaimAttachedFiles([f('a.pdf', 1, 'application/pdf')])
  mod.setClaimConsentChecked(false)
  mod.toggleClaimInsurer('삼성화재')
  mod.setClaimWorkspaceStep(4)

  mod.resetClaimWorkspace()
  const s = mod.getClaimWorkspaceState()
  assert.equal(s.basicInfo.insuredName, '')
  assert.equal(s.basicInfo.hospital, '')
  assert.equal(s.basicInfo.detail, '')
  assert.equal(s.rrnBack, '')
  assert.equal(s.signatureDataUrl, null)
  assert.deepEqual(s.attachedFiles, [])
  assert.equal(s.consentChecked, true)
  assert.deepEqual(s.selectedInsurers, [])
  assert.equal(s.insurer, '')
  assert.equal(s.step, 1)
  assert.equal(s.analysisDocs.length, 0)
  assert.equal(s.analysisGrandTotal, null)
})
