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
    assert.ok(s.xf > 0 && s.xf < 1 && s.yf > 0 && s.yf < 1, s.fieldKey)
    // 칸 폭이 있으면 0보다 크고 페이지 오른쪽 밖으로 나가지 않는다
    if (s.maxWidthF !== undefined) {
      assert.ok(s.maxWidthF > 0 && s.xf + s.maxWidthF <= 1, s.fieldKey)
    }
    if (s.kind === 'signature') {
      assert.ok(s.widthF > 0 && s.heightF > 0, s.fieldKey)
      assert.ok(s.xf + s.widthF <= 1 && s.yf + s.heightF <= 1, s.fieldKey)
    }
  }
  // 글자 칸은 1페이지와, 5·6쪽 서명란 옆 '성명' 칸에만 있다(동의 체크·서명은 2쪽 이후에도 있다)
  for (const s of slots.filter((s) => !s.kind || s.kind === 'text')) assert.ok([0, 4, 5].includes(s.page), `${s.fieldKey}@${s.page}`)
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
  // 같은 페이지(0쪽)에 저장된 이름 위치가 기본값을 대신한다 — 다른 쪽(5·6쪽)의 성명 칸은 기본값으로 보충된다
  assert.equal(merged.filter((s) => s.fieldKey === 'insuredName' && s.page === 0).length, 1)
  assert.equal(merged[0].xf, 0.5)
  assert.ok(merged.some((s) => s.fieldKey === 'insuredName' && s.page === 4))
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
// 1페이지 글자 칸만(2~5쪽 동의 체크·서명·하단 작성일 슬롯은 별도 테스트)
const page0TextKeysOf = (insurer) =>
  new Set(defaultClaimTemplate(insurer).filter((s) => s.page === 0 && (!s.kind || s.kind === 'text')).map((s) => s.fieldKey))

test('손해보험 9곳 모두 기본 위치가 있고 좌표·글자 크기·칸 폭이 페이지 안에 들어온다', () => {
  for (const insurer of NONLIFE_INSURERS) {
    const slots = defaultClaimTemplate(insurer).filter((s) => s.page === 0 && (!s.kind || s.kind === 'text'))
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

test('손보 9곳 모두 성명·생년월일6(또는 주민번호 전체)·연락처·사고일·경위·계좌·청구일 칸을 담는다', () => {
  for (const insurer of NONLIFE_INSURERS) {
    const keys = page0TextKeysOf(insurer)
    for (const k of ['insuredName', 'insuredPhone', 'detail', 'bank', 'account', 'accountHolder']) {
      assert.ok(keys.has(k), `${insurer}:${k}`)
    }
    assert.ok(keys.has('insuredBirth6') || keys.has('insuredRrn'), `${insurer}: 주민번호 칸`)
    const hasAccident = keys.has('accidentDate') || (keys.has('accidentYY') && keys.has('accidentMM') && keys.has('accidentDD'))
    assert.ok(hasAccident, `${insurer}:accident`)
    const hasClaim = (keys.has('claimYYYY') || keys.has('claimYY')) && keys.has('claimMM') && keys.has('claimDD')
    assert.ok(hasClaim, `${insurer}:claim`)
  }
})

test('양식 1페이지에 없는 칸은 추측해 넣지 않는다 (증권번호·병원·진단)', () => {
  // 증권번호 칸은 메리츠화재 양식 1페이지에만 있다
  assert.equal(page0TextKeysOf('메리츠화재').has('policyNo'), true)
  for (const insurer of NONLIFE_INSURERS.filter((i) => i !== '메리츠화재')) assert.equal(page0TextKeysOf(insurer).has('policyNo'), false, insurer)
  // 진단명 칸은 현대해상·한화·롯데 양식에 없다
  for (const insurer of ['현대해상', '한화손해보험', '롯데손해보험']) assert.equal(page0TextKeysOf(insurer).has('diagnosis'), false, insurer)
  for (const insurer of NONLIFE_INSURERS.filter((i) => !['현대해상', '한화손해보험', '롯데손해보험'].includes(i))) assert.equal(page0TextKeysOf(insurer).has('diagnosis'), true, insurer)
  // 병원명 칸은 롯데 양식에 없다
  assert.equal(page0TextKeysOf('롯데손해보험').has('hospital'), false)
  for (const insurer of NONLIFE_INSURERS.filter((i) => i !== '롯데손해보험')) assert.equal(page0TextKeysOf(insurer).has('hospital'), true, insurer)
  // '20__ 년' 이 인쇄된 현대해상·하나 양식 1페이지는 뒤 두 자리(claimYY)를, 나머지는 4자리(claimYYYY)를 쓴다
  for (const insurer of ['현대해상', '하나손해보험']) {
    assert.equal(page0TextKeysOf(insurer).has('claimYY'), true, insurer)
    assert.equal(page0TextKeysOf(insurer).has('claimYYYY'), false, insurer)
  }
  for (const insurer of NONLIFE_INSURERS.filter((i) => !['현대해상', '하나손해보험'].includes(i))) {
    assert.equal(page0TextKeysOf(insurer).has('claimYYYY'), true, insurer)
    assert.equal(page0TextKeysOf(insurer).has('claimYY'), false, insurer)
  }
})

test('DB손해보험: 2~5쪽 동의함 □ 11곳 + 1·5쪽 서명란 6곳이 페이지 안에 등록되어 있다', () => {
  const db = defaultClaimTemplate('DB손해보험')
  const checks = db.filter((s) => s.kind === 'check')
  const sigs = db.filter((s) => s.kind === 'signature')
  assert.equal(checks.length, 11)
  assert.equal(sigs.length, 6)
  assert.deepEqual(checks.map((s) => s.page).sort(), [1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4])
  assert.deepEqual(sigs.map((s) => s.page).sort(), [0, 0, 0, 4, 4, 4])
  for (const s of [...checks, ...sigs]) {
    assert.ok(s.xf > 0 && s.xf < 1 && s.yf > 0 && s.yf < 1, `${s.kind}:${s.page}`)
  }
  for (const s of sigs) {
    assert.ok(s.widthF > 0 && s.heightF > 0, '서명 이미지 칸 크기')
    assert.ok(s.xf + s.widthF <= 1 && s.yf + s.heightF <= 1, '서명 칸이 페이지 안')
  }
  // 5쪽 하단에도 작성일·피보험자(성명) 글자 칸이 있다
  assert.ok(db.some((s) => s.page === 4 && s.fieldKey === 'claimYY'))
  assert.ok(db.some((s) => s.page === 4 && s.fieldKey === 'claimDD'))
  assert.ok(db.some((s) => s.page === 4 && s.fieldKey === 'insuredName'))
})

test('DB손해보험 주민번호 칸은 990419-1234567 14자를 여유 있게 수용한다', () => {
  const rrn = defaultClaimTemplate('DB손해보험').find((s) => s.fieldKey === 'insuredRrn')
  assert.ok(rrn)
  // NanumGothic 10pt 실측: 990419-1234567 = 82.41pt (페이지 폭 595.28pt의 13.8%)
  const measuredWidthPt = 82.41
  const maxWidthPt = rrn.maxWidthF * 595.28
  assert.ok(maxWidthPt >= measuredWidthPt + 20, `maxWidth ${maxWidthPt.toFixed(1)}pt vs ${measuredWidthPt}pt`)
})

test('주민번호 뒷자리: 없으면 6자리, 7자리를 주면 YYMMDD-XXXXXXX 전체(insuredRrn)', () => {
  const six = expandClaimValues({ insuredBirth: '1999-04-19' })
  assert.equal(six.insuredBirth6, '990419')
  assert.equal(six.insuredRrn, '990419')
  const full = expandClaimValues({ insuredBirth: '1999-04-19', insuredRrnBack: '1234567' })
  assert.equal(full.insuredBirth6, '990419')
  assert.equal(full.insuredRrn, '990419-1234567')
  // 13자리 주민번호를 바로 넘겨도 전체로 유지된다
  assert.equal(expandClaimValues({ insuredRrn: '990419-1234567' }).insuredRrn, '990419-1234567')
  // 자리 수가 안 맞는 뒷자리는 무시한다
  assert.equal(expandClaimValues({ insuredBirth: '1999-04-19', insuredRrnBack: '1234' }).insuredRrn, '990419')
})

test('mergeClaimTemplate — 동의 체크·서명처럼 같은 fieldKey가 여러 개면 위치 단위로 보존하고, 저장본은 페이지별로 우선한다', () => {
  const db = defaultClaimTemplate('DB손해보험')
  const saved = [
    { fieldKey: 'insuredName', page: 0, xf: 0.25, yf: 0.16 },
    { fieldKey: 'consentCheck', page: 1, xf: 0.9096, yf: 0.4814, kind: 'check' }
  ]
  const merged = mergeClaimTemplate(saved, db)
  // 저장된 이름은 1개만 유지, 5쪽 이름 기본값은 그대로 보충
  assert.equal(merged.filter((s) => s.fieldKey === 'insuredName' && !s.kind).length, 2)
  // 체크 11곳·서명 6곳 모두 유지(저장본과 같은 위치의 체크 1곳은 저장본이 대신)
  assert.equal(merged.filter((s) => s.kind === 'check').length, 11)
  assert.equal(merged.filter((s) => s.kind === 'signature').length, 6)
})

test('mergeClaimTemplate — DB손보 이전 버전 저장 템플릿(insuredBirth6)은 새 기본 배치로 갈아탄다', () => {
  const oldSaved = [
    { fieldKey: 'insuredName', page: 0, xf: 0.24, yf: 0.16 },
    { fieldKey: 'insuredBirth6', page: 0, xf: 0.48, yf: 0.16 }
  ]
  const merged = mergeClaimTemplate(oldSaved, defaultClaimTemplate('DB손해보험'))
  assert.ok(!merged.some((s) => s.fieldKey === 'insuredBirth6'))
  assert.ok(merged.some((s) => s.fieldKey === 'insuredRrn'))
  assert.equal(merged.filter((s) => s.kind === 'check').length, 11)
  assert.equal(merged.filter((s) => s.kind === 'signature').length, 6)
  // 새 저장본(insuredRrn 포함)은 그대로 우선한다
  const newSaved = [{ fieldKey: 'insuredRrn', page: 0, xf: 0.5, yf: 0.2 }]
  const mergedNew = mergeClaimTemplate(newSaved, defaultClaimTemplate('DB손해보험'))
  assert.equal(mergedNew.find((s) => s.fieldKey === 'insuredRrn')?.xf, 0.5)
})

const NONLIFE8 = ['삼성화재', '현대해상', 'KB손해보험', '메리츠화재', '한화손해보험', '흥국화재', '하나손해보험', 'NH농협손해보험']
const PAGE_W = { 삼성화재: 595.28, 현대해상: 595.44, KB손해보험: 595.28, 메리츠화재: 595.0, 한화손해보험: 595.28, 흥국화재: 595.0, 하나손해보험: 595.32, NH농협손해보험: 595.44 }
// 양식 원문 PDF 전 페이지를 직접 측정한 동의함 □ 체크 수 · 서명란 수 (2026-12-23)
const EXPECT_CHECKS = { 삼성화재: 12, 현대해상: 10, KB손해보험: 11, 메리츠화재: 11, 한화손해보험: 10, 흥국화재: 13, 하나손해보험: 11, NH농협손해보험: 11 }
const EXPECT_SIGS = { 삼성화재: 9, 현대해상: 2, KB손해보험: 5, 메리츠화재: 5, 한화손해보험: 4, 흥국화재: 5, 하나손해보험: 9, NH농협손해보험: 3 }
const EXPECT_CHECK_PAGES = {
  삼성화재: [1, 1, 1, 3, 3, 3, 3, 4, 4, 4, 5, 5],
  현대해상: [1, 1, 1, 2, 2, 2, 3, 3, 3, 3],
  KB손해보험: [1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3],
  메리츠화재: [1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3],
  한화손해보험: [1, 1, 1, 2, 2, 2, 2, 2, 2, 2],
  흥국화재: [1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 4, 4],
  하나손해보험: [1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4],
  NH농협손해보험: [1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4]
}
const EXPECT_SIG_PAGES = {
  삼성화재: [0, 0, 0, 4, 4, 4, 5, 5, 5],
  현대해상: [0, 3],
  KB손해보험: [0, 0, 3, 3, 3],
  메리츠화재: [0, 3, 3, 3, 3],
  한화손해보험: [0, 0, 2, 2],
  흥국화재: [0, 3, 3, 4, 4],
  하나손해보험: [0, 0, 0, 0, 0, 4, 4, 4, 4],
  NH농협손해보험: [0, 4, 4]
}

test('손보 8곳: 주민번호 칸이 insuredRrn 이고 990419-1234567 14자를 여유 있게 수용한다', () => {
  for (const insurer of NONLIFE8) {
    const slots = defaultClaimTemplate(insurer)
    const rrn = slots.find((s) => s.fieldKey === 'insuredRrn' && (!s.kind || s.kind === 'text'))
    assert.ok(rrn, `${insurer}:insuredRrn`)
    // 더 이상 앞 6자리 전용(insuredBirth6) 칸을 쓰지 않는다
    assert.ok(!slots.some((s) => s.fieldKey === 'insuredBirth6'), insurer)
    // NanumGothic 실측: 14자 = 82.41pt(10pt) / 74.17pt(9pt) — 칸 폭에 15pt 이상 여유
    const textPt = rrn.sizePt <= 9 ? 74.17 : 82.41
    const maxWidthPt = rrn.maxWidthF * PAGE_W[insurer]
    assert.ok(maxWidthPt >= textPt + 15, `${insurer}: ${maxWidthPt.toFixed(1)}pt vs ${textPt}pt`)
  }
})

test('손보 8곳: 동의함 □ 체크·서명란이 원문 PDF 실측 수와 페이지에 맞게 등록되어 있다', () => {
  for (const insurer of NONLIFE8) {
    const slots = defaultClaimTemplate(insurer)
    const checks = slots.filter((s) => s.kind === 'check')
    const sigs = slots.filter((s) => s.kind === 'signature')
    assert.equal(checks.length, EXPECT_CHECKS[insurer], `${insurer}:check 수`)
    assert.equal(sigs.length, EXPECT_SIGS[insurer], `${insurer}:signature 수`)
    assert.deepEqual(checks.map((s) => s.page).sort((a, b) => a - b), EXPECT_CHECK_PAGES[insurer], `${insurer}:check 페이지`)
    assert.deepEqual(sigs.map((s) => s.page).sort((a, b) => a - b), EXPECT_SIG_PAGES[insurer], `${insurer}:signature 페이지`)
    for (const s of checks) {
      assert.equal(s.fieldKey, 'consentCheck')
      assert.ok(s.xf > 0 && s.xf < 1 && s.yf > 0 && s.yf < 1, `${insurer}:check`)
      assert.ok(s.sizePt >= 4 && s.sizePt <= 20, `${insurer}:check 크기`)
    }
    for (const s of sigs) {
      assert.equal(s.fieldKey, 'signature')
      assert.ok(s.widthF > 0 && s.heightF > 0, `${insurer}:signature 칸`)
      assert.ok(s.xf + s.widthF <= 1 && s.yf + s.heightF <= 1, `${insurer}:signature 페이지 안`)
    }
  }
})

test('손보 8곳: 이전 저장 템플릿(insuredBirth6)은 주민번호 전체·동의 체크·서명이 든 새 기본 배치로 갈아탄다', () => {
  for (const insurer of NONLIFE8) {
    const oldSaved = [
      { fieldKey: 'insuredName', page: 0, xf: 0.24, yf: 0.16 },
      { fieldKey: 'insuredBirth6', page: 0, xf: 0.48, yf: 0.16 }
    ]
    const merged = mergeClaimTemplate(oldSaved, defaultClaimTemplate(insurer))
    assert.ok(!merged.some((s) => s.fieldKey === 'insuredBirth6'), insurer)
    assert.ok(merged.some((s) => s.fieldKey === 'insuredRrn'), insurer)
    assert.equal(merged.filter((s) => s.kind === 'check').length, EXPECT_CHECKS[insurer], insurer)
    assert.equal(merged.filter((s) => s.kind === 'signature').length, EXPECT_SIGS[insurer], insurer)
    // 새 저장본(insuredRrn 포함)은 저장된 위치를 그대로 우선한다
    const newSaved = [{ fieldKey: 'insuredRrn', page: 0, xf: 0.5, yf: 0.2 }]
    const mergedNew = mergeClaimTemplate(newSaved, defaultClaimTemplate(insurer))
    assert.equal(mergedNew.find((s) => s.fieldKey === 'insuredRrn')?.xf, 0.5, insurer)
  }
})

test('성명+서명 같이 — 삼성화재 1쪽 하단 3줄·5·6쪽 3줄, 현대해상 1·4쪽, NH농협 5쪽 성명 칸이 서명과 함께 채워진다', () => {
  const samsung = defaultClaimTemplate('삼성화재')
  const sNames = samsung.filter((s) => s.fieldKey === 'insuredName' && (!s.kind || s.kind === 'text'))
  assert.equal(sNames.filter((s) => s.page === 0).length, 4) // 1쪽 인적사항 1 + 하단 3줄
  assert.equal(sNames.filter((s) => s.page === 4).length, 3)
  assert.equal(sNames.filter((s) => s.page === 5).length, 3)
  // 5·6쪽 서명 칸은 이름 칸(408~458pt) 오른쪽 462~517pt — 서로 겹치지 않는다
  const sigs45 = samsung.filter((s) => s.kind === 'signature' && (s.page === 4 || s.page === 5))
  assert.equal(sigs45.length, 6)
  for (const sig of sigs45) {
    assert.ok(Math.abs(sig.xf * 595.28 - 462) < 0.01 && Math.abs(sig.widthF * 595.28 - 55) < 0.01, '5·6쪽 서명 칸 폭')
    const name = sNames.find((n) => n.page === sig.page && Math.abs(n.yf - sig.yf) < 0.01)
    assert.ok(name, `${sig.page}쪽 성명 칸`)
    assert.ok(name.xf + name.maxWidthF <= sig.xf, '이름·서명 안 겹침')
  }
  const hy = defaultClaimTemplate('현대해상')
  assert.equal(hy.filter((s) => s.fieldKey === 'insuredName').length, 3) // 1쪽 2곳(인적사항·성명 칸) + 4쪽 성명 칸
  assert.ok(hy.some((s) => s.fieldKey === 'insuredName' && s.page === 3))
  const nh = defaultClaimTemplate('NH농협손해보험')
  assert.equal(nh.filter((s) => s.fieldKey === 'insuredName' && s.page === 4).length, 2) // 자필서명 표 성명 칸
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
