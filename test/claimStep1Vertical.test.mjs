/**
 * ③ 보험금 청구 Step 1 세로형 개편(2026-12-28) 단위 테스트.
 *
 * - 상단 설명문 제거 · 상해/질병 토글 · 계약자=피보험자 · 담당자(FC) 연락처 자동 · 당사 자동이체계좌 토글
 * - 저장소 기본값·초안 왕복·옛 초안 호환, 청구서 PDF(공식 양식 자동 채움) 값 매핑
 * - Step 1 카드가 세로형 구조(1~2칸 가로)로 바뀌고 `필수` 배지가 성명 하나로 줄었는지 소스 계약 확인
 * 실행: node --test test/claimStep1Vertical.test.mjs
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
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-vertical-'))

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

const store = await bundle('src/renderer/src/services/insurance-claim/claimWorkspaceStore.ts', 'store')
const fill = await bundle('src/renderer/src/services/insurance-claim/claimFormFill.ts', 'fill')

test.beforeEach(() => {
  store.resetClaimWorkspace()
})

test('초기값 — 상해/질병 미선택 · 계약자=피보험자 켜짐 · 계좌는 당사 자동이체계좌', () => {
  const b = store.getClaimWorkspaceState().basicInfo
  assert.equal(b.claimType, '')
  assert.equal(store.claimTypeLabel(b.claimType), '')
  assert.equal(b.policyholderSameAsInsured, true)
  assert.equal(b.policyholderName, '')
  assert.equal(b.fcPhone, '')
  assert.equal(b.accountMode, 'company')
})

test('상해 / 질병 라벨', () => {
  assert.equal(store.claimTypeLabel('injury'), '상해')
  assert.equal(store.claimTypeLabel('disease'), '질병')
  assert.equal(store.claimTypeLabel(''), '')
})

test('계약자 — 동일 체크면 피보험자 성명, 해제하면 직접 적은 계약자 성명', () => {
  store.patchClaimBasicInfo({ insuredName: '홍길동', policyholderName: '홍판서' })
  let s = store.getClaimWorkspaceState().basicInfo
  assert.equal(store.effectivePolicyholderName(s), '홍길동', '동일 체크 상태에서는 피보험자 성명')

  store.patchClaimBasicInfo({ policyholderSameAsInsured: false })
  s = store.getClaimWorkspaceState().basicInfo
  assert.equal(store.effectivePolicyholderName(s), '홍판서', '해제하면 계약자 칸 값')
})

test('고객 선택 — 계약자가 동일 체크일 때만 계약자 이름도 함께 맞춘다', () => {
  store.pickClaimCustomer({ name: '홍길동', phone: '010-0000-0000', birthDate: '1999-04-19' })
  let b = store.getClaimWorkspaceState().basicInfo
  assert.equal(b.insuredName, '홍길동')
  assert.equal(store.effectivePolicyholderName(b), '홍길동')

  // 계약자를 따로 적어 둔 경우에는 고객을 골라도 계약자를 덮지 않는다
  store.resetClaimWorkspace()
  store.patchClaimBasicInfo({ policyholderSameAsInsured: false, policyholderName: '홍판서' })
  store.pickClaimCustomer({ name: '홍길동' })
  b = store.getClaimWorkspaceState().basicInfo
  assert.equal(b.policyholderName, '홍판서')
  assert.equal(store.effectivePolicyholderName(b), '홍판서')
})

test('당사 자동이체계좌 — 청구서 값은 은행·계좌번호·예금주 3칸을 비운다', () => {
  store.patchClaimBasicInfo({ bank: '국민은행', account: '000-000000-00-000', accountHolder: '홍길동' })
  let b = store.getClaimWorkspaceState().basicInfo
  assert.deepEqual(store.effectiveClaimAccount(b), { bank: '', account: '', accountHolder: '' })

  store.patchClaimBasicInfo({ accountMode: 'manual' })
  b = store.getClaimWorkspaceState().basicInfo
  assert.deepEqual(store.effectiveClaimAccount(b), {
    bank: '국민은행',
    account: '000-000000-00-000',
    accountHolder: '홍길동'
  })
})

test('초안 왕복 — 상해/질병·계약자·FC 연락처·계좌 방식이 저장되고, 자동이체면 계좌 3칸은 비어 나간다', () => {
  store.patchClaimBasicInfo({
    claimType: 'injury',
    insuredName: '홍길동',
    policyholderSameAsInsured: false,
    policyholderName: '홍판서',
    fcPhone: '010-1111-2222',
    bank: '국민은행',
    account: '000-000000-00-000',
    accountHolder: '홍길동'
  })
  const draft = store.claimDraftFromWorkspace(store.getClaimWorkspaceState())
  assert.equal(draft.claimType, 'injury')
  assert.equal(draft.policyholderName, '홍판서')
  assert.equal(draft.policyholderSameAsInsured, false)
  assert.equal(draft.fcPhone, '010-1111-2222')
  assert.equal(draft.accountMode, 'company')
  assert.equal(draft.bank, '')
  assert.equal(draft.account, '')
  assert.equal(draft.accountHolder, '')

  // 직접 입력으로 바꾸면 계좌 값이 그대로 초안에 실린다(저장소에 값은 남아 있다)
  store.patchClaimBasicInfo({ accountMode: 'manual' })
  const manualDraft = store.claimDraftFromWorkspace(store.getClaimWorkspaceState())
  assert.equal(manualDraft.accountMode, 'manual')
  assert.equal(manualDraft.bank, '국민은행')
  assert.equal(manualDraft.account, '000-000000-00-000')

  // 복원 — 계좌 방식·계약자 동일 여부까지 되살아난다
  store.resetClaimWorkspace()
  store.applyClaimWorkspaceDraft(draft)
  const b = store.getClaimWorkspaceState().basicInfo
  assert.equal(b.claimType, 'injury')
  assert.equal(b.policyholderSameAsInsured, false)
  assert.equal(b.policyholderName, '홍판서')
  assert.equal(b.fcPhone, '010-1111-2222')
  assert.equal(b.accountMode, 'company')
})

test('옛 초안(계좌 방식 없음) — 계좌 값이 있으면 직접 입력으로 복원한다(기존 사용자 화면 그대로)', () => {
  store.applyClaimWorkspaceDraft({
    insuredName: '홍길동',
    bank: '신한은행',
    account: '110-000-000000',
    accountHolder: '홍길동'
  })
  const b = store.getClaimWorkspaceState().basicInfo
  assert.equal(b.accountMode, 'manual')
  assert.equal(b.bank, '신한은행')
  assert.deepEqual(store.effectiveClaimAccount(b), {
    bank: '신한은행',
    account: '110-000-000000',
    accountHolder: '홍길동'
  })

  // 계좌 값이 없는 옛 초안은 기본값(당사 자동이체계좌)을 유지한다
  store.resetClaimWorkspace()
  store.applyClaimWorkspaceDraft({ insuredName: '홍길동', hospital: '서울병원' })
  assert.equal(store.getClaimWorkspaceState().basicInfo.accountMode, 'company')
})

test('초안 비어 있음 판정 — 상해/질병만 골라도 비어 있지 않다', () => {
  const empty = store.claimDraftFromWorkspace(store.getClaimWorkspaceState())
  assert.equal(store.isClaimWorkspaceDraftEmpty(empty), true)
  store.patchClaimBasicInfo({ claimType: 'disease' })
  assert.equal(store.isClaimWorkspaceDraftEmpty(store.claimDraftFromWorkspace(store.getClaimWorkspaceState())), false)
})

test('청구서 PDF 값 — 상해/질병·계약자·FC 연락처가 채워지고, 자동이체면 계좌 3칸은 빠진다', () => {
  store.patchClaimBasicInfo({
    claimType: 'disease',
    insuredName: '홍길동',
    policyholderSameAsInsured: false,
    policyholderName: '홍판서',
    fcPhone: '010-1111-2222',
    insuredPhone: '010-0000-0000',
    bank: '국민은행',
    account: '000-000000-00-000',
    accountHolder: '홍길동'
  })
  const ws = store.getClaimWorkspaceState()
  const values = fill.buildClaimFormValues({
    customer: { name: ws.basicInfo.insuredName, phone: ws.basicInfo.insuredPhone },
    draft: store.claimDraftFromWorkspace(ws),
    insurer: 'DB손해보험',
    claimDate: '2026-12-28'
  })
  assert.equal(values.claimType, '질병')
  assert.equal(values.policyholderName, '홍판서')
  assert.equal(values.fcPhone, '010-1111-2222')
  // 당사 자동이체계좌 선택 — 은행·계좌번호·예금주는 청구서에 쓰지 않는다(고객 이름 폴백도 하지 않음)
  assert.equal('bank' in values, false)
  assert.equal('account' in values, false)
  assert.equal('accountHolder' in values, false)

  // 직접 입력으로 바꾸면 예전 그대로 3칸이 채워진다
  store.patchClaimBasicInfo({ accountMode: 'manual' })
  const manual = fill.buildClaimFormValues({
    customer: { name: '홍길동' },
    draft: store.claimDraftFromWorkspace(store.getClaimWorkspaceState()),
    insurer: 'DB손해보험',
    claimDate: '2026-12-28'
  })
  assert.equal(manual.bank, '국민은행')
  assert.equal(manual.account, '000-000000-00-000')
  assert.equal(manual.accountHolder, '홍길동')

  // 옛 초안(계좌 방식 없음)도 예금주 폴백을 포함해 기존 그대로
  const legacy = fill.buildClaimFormValues({
    customer: { name: '홍길동' },
    draft: { insuredName: '홍길동', bank: '신한은행', account: '110-000-000000' },
    insurer: 'DB손해보험',
    claimDate: '2026-12-28'
  })
  assert.equal(legacy.accountHolder, '홍길동')
})

test('Step 1 카드 — 세로형 구조 · 상해/질병 토글 · 계약자 동일 · FC 연락처 · 계좌 토글 · 사고내용 접힘', () => {
  const src = readFileSync(resolve(root, 'src/renderer/src/components/insurance-claim/ClaimBasicInfoCard.tsx'), 'utf8')

  // 상해 / 질병 큰 토글 버튼
  assert.ok(src.includes('id="claim-basic-type-injury"'))
  assert.ok(src.includes('id="claim-basic-type-disease"'))
  assert.ok(src.includes('role="radiogroup" aria-label="청구 종류 (상해 / 질병)"'))
  assert.ok(src.includes("onChange({ claimType: values.claimType === t ? '' : t })"))

  // 계약자 = 피보험자와 동일 체크
  assert.ok(src.includes('id="claim-basic-same-policyholder"'))
  assert.ok(src.includes('피보험자와 동일'))
  assert.ok(src.includes('id="claim-basic-policyholder"'))

  // 담당자(FC) 연락처 자동 채움 칸
  assert.ok(src.includes('id="claim-basic-fc-phone"'))
  assert.ok(src.includes('담당자(FC) 연락처'))

  // 수령 계좌 — 당사 자동이체계좌 / 직접 입력 토글, 자동이체면 3칸 숨김
  assert.ok(src.includes('id="claim-basic-account-company"'))
  assert.ok(src.includes('id="claim-basic-account-manual"'))
  assert.ok(src.includes('당사 자동이체계좌'))
  assert.ok(src.includes("values.accountMode === 'company' ? ("))
  assert.ok(src.includes('id="claim-basic-bank"'))
  assert.ok(src.includes('id="claim-basic-account"'))
  assert.ok(src.includes('id="claim-basic-holder"'))

  // 사고 내용은 접힘 — 값이 있으면 자동으로 펼친다(데이터가 숨지 않게)
  assert.ok(src.includes('사고 내용 입력하기'))
  assert.ok(src.includes('const [accidentOpen, setAccidentOpen] = useState<boolean>(hasAccidentInfo)'))
  assert.ok(src.includes('if (hasAccidentInfo && !prevHasAccident.current) setAccidentOpen(true)'))

  // `필수` 배지 — 꼭 필요한 성명 한 곳에만
  const requiredBadges = src.match(/required(?:\s|=|\n|>)/g) ?? []
  assert.ok(src.includes('required ? requiredBoxCls'), '필수 틴트는 유지')
  const requiredFieldUses = src.match(/required(?:\s+|\n\s*)error=/g) ?? []
  assert.equal(requiredFieldUses.length, 2, '성명 칸 2가지 배치(동일 체크 / 분리)에만 필수 표시')
  assert.equal((src.match(/label="[^"]*" required/g) ?? []).length, 2)
  assert.ok(requiredBadges.length > 0)

  // 가로 3~4칸 나열은 사라지고 1~2칸(계약자·은행 짝꿍)만 남는다
  assert.ok(!src.includes('grid-cols-2 items-start gap-2 lg:grid-cols-4'))
  assert.ok(!src.includes('gap-2 lg:grid-cols-3'))
  assert.ok(src.includes('grid-cols-1 gap-3 sm:grid-cols-2'))

  // 글자·포인트 키움 — 큰 입력칸(52px, 16.5px) 유지
  assert.ok(src.includes('min-h-[52px]'))
  assert.ok(src.includes('text-[16.5px]'))
  // 주민번호 수기 입력(PR #560) 로직은 그대로
  assert.ok(src.includes('placeholder="앞 6자리 (예: 990419)"'))
  assert.ok(src.includes("document.getElementById('claim-basic-rrn')?.focus()"))
})

test('③ 보험금 청구 헤더 — 제목 줄에 단계 칩 + 오른쪽 청구 요약 칸', () => {
  const src = readFileSync(resolve(root, 'src/renderer/src/pages/ClaimFormPage.tsx'), 'utf8')
  assert.ok(!src.includes('청구비서·보험금 발굴에서 넘어온'))
  assert.ok(src.includes('<ClaimStepBar step={step} onStepChange={setClaimWorkspaceStep}'))
  assert.ok(src.includes('<ClaimSummaryAside'))
  assert.ok(src.includes('lg:grid-cols-[minmax(0,1fr)_300px]'))
  const bar = readFileSync(resolve(root, 'src/renderer/src/components/insurance-claim/ClaimStepBar.tsx'), 'utf8')
  for (const label of ['고객·사고', '보험사', '서류', '서명·PDF']) assert.ok(bar.includes(`label: '${label}'`))
  // 담당자(FC) 연락처 자동 채움 — 로그인 직원 프로필 번호
  assert.ok(src.includes('fetchMyStaffPhone'))
  assert.ok(src.includes('patchClaimBasicInfo({ fcPhone: phone })'))
})

test('FC 연락처 조회 — 실패·빈 값이면 빈 문자열(안전 폴백)', async () => {
  const mod = await bundle('src/renderer/src/services/insurance-claim/claimStaffPhone.ts', 'staffphone')
  assert.equal(await mod.fetchMyStaffPhone(''), '')
  assert.equal(await mod.fetchMyStaffPhone(null), '')
  // 데모 모드(서버 설정 없음)에서는 던지지 않고 빈 문자열
  assert.equal(await mod.fetchMyStaffPhone('u-kim'), '')
})
