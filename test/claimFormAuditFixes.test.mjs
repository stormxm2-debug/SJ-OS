/**
 * 청구서 양식 전수 점검([상·중] 버그 + 손보 7곳) 수정 회귀 테스트.
 * - KB라이프 작성일 좌표(년·월·일 겹침), 현대해상·메리츠화재 사고경위 겹침,
 *   박스형 주민번호 13칸(boxGrid) 정렬, maxLines·maxHeight 줄바꿈 보존,
 *   캐롯손해보험 FAX 기본값, 병원·은행 접미사 중복 제거, 서명 라벨 가리기(mask).
 * 실행: node --test test/claimFormAuditFixes.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-audit-fix-'))
const alias = {
  '@renderer': resolve(root, 'src/renderer/src'),
  '@shared': resolve(root, 'src/shared')
}

async function bundle(entry, name) {
  const res = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    alias
  })
  const file = join(dir, `${name}.mjs`)
  await writeFile(file, res.outputFiles[0].text, 'utf8')
  return import(pathToFileURL(file).href)
}

const defaults = await bundle('src/renderer/src/services/insurance-claim/claimFormDefaults.ts', 'defaults')
const fill = await bundle('src/renderer/src/services/insurance-claim/claimFormFill.ts', 'fill')
const layout = await bundle('src/renderer/src/services/files/pdfTextLayout.ts', 'layout')
const fax = await bundle('src/renderer/src/services/insurance-claim/claimFaxDefaults.ts', 'fax')
const norm = await bundle('src/shared/insurance/insurerName.ts', 'norm')

const { defaultClaimTemplate, mergeClaimTemplate } = defaults
const { buildClaimFormItemsForForm } = fill
const { fitClaimText } = layout
const { DEFAULT_INSURER_FAX } = fax
const { normalizeInsurerName } = norm

const DUMMY_SIG = 'data:image/png;base64,iVBORw0KGgo='

const PAGE = {
  삼성화재: [595.28, 841.89],
  현대해상: [595.44, 841.68],
  DB손해보험: [595.28, 841.89],
  KB손해보험: [595.28, 841.89],
  메리츠화재: [595.0, 842.0],
  한화손해보험: [595.28, 841.89],
  흥국화재: [595.0, 842.0],
  하나손해보험: [595.32, 841.92],
  NH농협손해보험: [595.44, 841.68],
  캐롯손해보험: [595.28, 841.89],
  KB라이프: [595.0, 842.0],
  흥국생명: [2480.0, 3463.0],
  AIA생명: [595.0, 842.0],
  DB생명: [595.28, 841.89]
}

const LONG_DETAIL =
  '2026년 12월 3일 계단에서 넘어져 오른쪽 발목을 다쳤습니다.\n테스트 병원 응급실에서 X-ray 검사 후 인대 손상 진단을 받고 입원 및 수술 치료를 받았으며, 퇴원 후 통원 치료를 이어가고 있습니다.'

function valuesFor(insurer, extra = {}) {
  return fill.buildClaimFormValues({
    customer: { name: '홍길동', phone: '010-1234-5678', birthDate: '1990-01-01', rrn: null },
    draft: {
      insurer,
      picked: [insurer],
      insuredName: '홍길동',
      accidentDate: '2026-12-03',
      hospital: '테스트 병원',
      diagnosis: '급성 기관지염',
      detail: '테스트 병원 입원 및 수술 치료',
      bank: '테스트은행',
      account: '123-456-789012',
      accountHolder: '홍길동',
      ...extra
    },
    insurer,
    docs: [],
    claimDate: '2026-12-24',
    rrnBack: '1234567'
  })
}

function formOf(insurer) {
  return { id: `f-${insurer}`, insurer, storagePath: 'x.pdf', fileName: `${insurer}.pdf`, template: [], updatedAt: '' }
}

function itemsFor(insurer, extra, opts) {
  return buildClaimFormItemsForForm(formOf(insurer), valuesFor(insurer, extra), opts)
}

// ── [상] KB라이프 작성일: 월·일이 인쇄 '년'·'월'과 겹치지 않는다 ─────────────
test('KB라이프 작성일 — 월(claimMM)은 인쇄 년(274.8~283.8pt) 뒤·월(312.9~321.9pt) 앞, 일(claimDD)은 월 뒤·일(351.0~360.0pt) 앞 빈칸에 있다', () => {
  const [pw] = PAGE.KB라이프
  const slots = defaultClaimTemplate('KB라이프')
  const mm = slots.find((s) => s.fieldKey === 'claimMM')
  const dd = slots.find((s) => s.fieldKey === 'claimDD')
  const mmStart = mm.xf * pw
  const mmEnd = (mm.xf + mm.maxWidthF) * pw
  const ddStart = dd.xf * pw
  const ddEnd = (dd.xf + dd.maxWidthF) * pw
  assert.ok(mmStart >= 283.8 && mmEnd <= 312.9, `mm ${mmStart.toFixed(1)}~${mmEnd.toFixed(1)}`)
  assert.ok(ddStart >= 321.9 && ddEnd <= 351.0, `dd ${ddStart.toFixed(1)}~${ddEnd.toFixed(1)}`)
  // 12·24 두 자리가 각 빈칸 안에 들어간다 (9pt 숫자 약 12.1pt)
  assert.ok(mmEnd - mmStart >= 12.2)
  assert.ok(ddEnd - ddStart >= 12.2)
  // 작성일 값도 그대로 만들어진다
  const items = itemsFor('KB라이프')
  assert.equal(items.find((i) => i.fieldKey === 'claimMM')?.text, '12')
  assert.equal(items.find((i) => i.fieldKey === 'claimDD')?.text, '24')
})

// ── [상] 현대해상·메리츠화재 사고경위: 안내문을 가리고(mask) 여러 줄로 쓴다 ───
test('현대해상 사고경위 — 인쇄 안내문 영역을 mask 로 덮고, 3줄·칸 높이 제한을 갖는다', () => {
  const [pw, ph] = PAGE.현대해상
  const d = defaultClaimTemplate('현대해상').find((s) => s.fieldKey === 'detail')
  assert.ok(d.maxLines >= 3)
  assert.ok(d.maxHeightF > 0)
  assert.ok(d.mask, 'mask')
  // 인쇄 안내문 "질병 내역 기재"(175.6~238.3, 442.4~452.3)와 "(상해 사고 장소, 경위 기재)"(148.8~265.5, 454.5~464.4)를 모두 덮는다
  const m = { x0: d.mask.xf * pw, y0: d.mask.yf * ph, x1: (d.mask.xf + d.mask.widthF) * pw, y1: (d.mask.yf + d.mask.heightF) * ph }
  assert.ok(m.x0 <= 148.8 && m.x1 >= 265.5, `mask x ${m.x0.toFixed(1)}~${m.x1.toFixed(1)}`)
  assert.ok(m.y0 <= 442.4 && m.y1 >= 464.4, `mask y ${m.y0.toFixed(1)}~${m.y1.toFixed(1)}`)
  // 글자는 칸(81.1~333.6 × 437.3~469.4) 안에서 시작·끝난다
  assert.ok(d.xf * pw >= 81.1)
  assert.ok((d.xf + d.maxWidthF) * pw <= 333.6)
  assert.ok(d.yf * ph >= 437.3 && (d.yf + d.maxHeightF) * ph <= 469.4)
  // 긴 경위도 개행을 살려 여러 줄로 그려지고 말줄임 없이 칸 높이 안에 들어간다
  const items = itemsFor('현대해상', { detail: LONG_DETAIL })
  const it = items.find((i) => i.fieldKey === 'detail')
  assert.ok(it.text.includes('\n'))
  assert.equal(it.maxLines, d.maxLines)
  assert.equal(it.mask?.widthF, d.mask.widthF)
  const measure = (t, size) => Array.from(t).reduce((w, ch) => w + (ch === ' ' ? 0.28 : ch.charCodeAt(0) < 128 ? 0.55 : 0.88) * size, 0)
  const fitted = fitClaimText(it.text, {
    fontSize: it.sizePt,
    maxWidth: it.maxWidthF * pw,
    maxLines: it.maxLines,
    maxHeight: it.maxHeightF * ph,
    minFontSize: 5,
    measure
  })
  assert.equal(fitted.truncated, false)
  assert.ok(fitted.lines.length >= 2 && fitted.lines.length <= it.maxLines)
  assert.ok(fitted.size + (fitted.lines.length - 1) * fitted.lineHeight <= it.maxHeightF * ph + 0.01)
})

test('메리츠화재 사고경위 — 인쇄 "※육하원칙 작성"·예시 힌트 영역을 mask 로 덮고 3줄로 쓴다', () => {
  const [pw, ph] = PAGE.메리츠화재
  const d = defaultClaimTemplate('메리츠화재').find((s) => s.fieldKey === 'detail')
  assert.equal(d.maxLines, 3)
  assert.ok(d.maxHeightF > 0)
  assert.ok(d.mask)
  const m = { x0: d.mask.xf * pw, y0: d.mask.yf * ph, x1: (d.mask.xf + d.mask.widthF) * pw, y1: (d.mask.yf + d.mask.heightF) * ph }
  // "※육하원칙 작성"(65~113.1, 431.8~438.8) + 힌트 3줄(65~281.2, 441.8~458.8) 전체를 덮는다
  assert.ok(m.x0 <= 65 && m.x1 >= 281.2, `mask x ${m.x0.toFixed(1)}~${m.x1.toFixed(1)}`)
  assert.ok(m.y0 <= 431.8 && m.y1 >= 458.8, `mask y ${m.y0.toFixed(1)}~${m.y1.toFixed(1)}`)
  // 칸(60~312 × 431~461) 안에 들어간다
  assert.ok(m.x0 >= 60 && m.x1 <= 312 && m.y0 >= 431 && m.y1 <= 461)
  assert.ok(d.xf * pw >= 60 && (d.xf + d.maxWidthF) * pw <= 312)
  assert.ok(d.yf * ph >= 431 && (d.yf + d.maxHeightF) * ph <= 461)
})

// ── [중] 박스형 주민번호 13칸 (1칸=1글자) ────────────────────────────────────
const RRN_BOX_CASES = [
  // [보험사, 첫 칸 중심(pt), 마지막 칸 중심(pt), 페이지 폭, 페이지 높이]
  ['KB손해보험', 237.15, 547.0, 595.28, 841.89],
  ['한화손해보험', 125.3, 357.65, 595.28, 841.89],
  ['캐롯손해보험', 125.3, 357.65, 595.28, 841.89],
  ['NH농협손해보험', 358.45, 553.55, 595.44, 841.68],
  ['흥국생명', 1071.0, 2278.0, 2480.0, 3463.0]
]

test('박스형 주민번호 13칸 — 5곳 모두 boxGrid 로 1칸=1글자 가운데 정렬, 실제 인쇄 칸 중심과 1pt 안에 맞는다', () => {
  for (const [insurer, firstCenter, lastCenter, pw] of RRN_BOX_CASES) {
    const slots = defaultClaimTemplate(insurer)
    const rrn = slots.find((s) => s.fieldKey === 'insuredRrn' && (!s.kind || s.kind === 'text'))
    assert.ok(rrn, `${insurer}:insuredRrn`)
    assert.ok(rrn.boxGrid, `${insurer}:boxGrid`)
    const g = rrn.boxGrid
    assert.equal(g.cells, 13, insurer)
    assert.equal(g.hyphenAfter, 6, insurer)
    const centerOf = (i) =>
      (g.xf + i * g.pitchF + (i >= g.hyphenAfter ? g.hyphenGapF ?? 0 : 0) + g.cellWF / 2) * pw
    assert.ok(Math.abs(centerOf(0) - firstCenter) <= 1.0, `${insurer}: 첫 칸 ${centerOf(0).toFixed(1)} vs ${firstCenter}`)
    assert.ok(Math.abs(centerOf(12) - lastCenter) <= 1.0, `${insurer}: 끝 칸 ${centerOf(12).toFixed(1)} vs ${lastCenter}`)
    // 칸 중심 간격은 고르고, 6칸 뒤에만 '-' 자리 간격이 더 있다
    const step = centerOf(1) - centerOf(0)
    assert.ok(Math.abs(centerOf(6) - centerOf(5) - step - (g.hyphenGapF ?? 0) * pw) < 1e-6, insurer)
    // 슬롯 박스(폭) 안에 13칸이 모두 들어간다
    assert.ok(g.xf > 0 && g.xf + rrn.maxWidthF <= 1.0001, insurer)
    // 항목은 한 문자열 그대로 유지(그리기 단계에서 boxGrid 가 글자를 나눈다) — 기존 슬롯 100% 호환
    const items = itemsFor(insurer)
    assert.equal(items.find((i) => i.fieldKey === 'insuredRrn')?.text, '900101-1234567', insurer)
    assert.ok(items.find((i) => i.fieldKey === 'insuredRrn')?.boxGrid, insurer)
    // 뒷자리가 없으면 앞 6자리만
    const only6 = buildClaimFormItemsForForm(formOf(insurer), fill.buildClaimFormValues({ customer: { name: '홍길동', birthDate: '1990-01-01' }, insurer, claimDate: '2026-12-24' }))
    assert.equal(only6.find((i) => i.fieldKey === 'insuredRrn')?.text, '900101', insurer)
  }
})

test('한화손해보험·흥국생명 휴대폰 11칸 — 3-4-4 boxGrid(hyphenAfter [3,7])로 가운데 정렬', () => {
  const cases = [
    ['한화손해보험', 125.3, 328.9, 595.28],
    ['캐롯손해보험', 125.3, 328.9, 595.28],
    ['흥국생명', 1213.0, 2278.0, 2480.0]
  ]
  for (const [insurer, firstCenter, lastCenter, pw] of cases) {
    const phone = defaultClaimTemplate(insurer).find((s) => s.fieldKey === 'insuredPhone')
    assert.ok(phone?.boxGrid, `${insurer}:boxGrid`)
    const g = phone.boxGrid
    assert.equal(g.cells, 11, insurer)
    assert.deepEqual(g.hyphenAfter, [3, 7], insurer)
    const cntr = (i) => (g.xf + i * g.pitchF + (i >= 3 ? g.hyphenGapF[0] : 0) + (i >= 7 ? g.hyphenGapF[1] : 0) + g.cellWF / 2) * pw
    assert.ok(Math.abs(cntr(0) - firstCenter) <= 1.0, `${insurer}: 첫 칸 ${cntr(0).toFixed(1)}`)
    assert.ok(Math.abs(cntr(10) - lastCenter) <= 1.0, `${insurer}: 끝 칸 ${cntr(10).toFixed(1)}`)
    const phoneItem = itemsFor(insurer).find((i) => i.fieldKey === 'insuredPhone')
    assert.equal(phoneItem?.text, '010-1234-5678', insurer)
  }
})

// ── [중] 긴 사고경위 여러 줄 + 개행 보존 + 높이 제한 ─────────────────────────
const DETAIL_CASES = [
  ['삼성화재', 2],
  ['현대해상', 3],
  ['DB손해보험', 2],
  ['KB손해보험', 3],
  ['메리츠화재', 3],
  ['한화손해보험', 3],
  ['흥국화재', 2],
  ['하나손해보험', 2],
  ['NH농협손해보험', 3],
  ['캐롯손해보험', 3],
  ['AIA생명', 2]
]

test('긴 사고경위 11곳 — maxLines(2~3)와 maxHeightF 가 있고, 개행(\\n)이 보존된다', () => {
  for (const [insurer, lines] of DETAIL_CASES) {
    const d = defaultClaimTemplate(insurer).find((s) => s.fieldKey === 'detail')
    assert.ok(d.maxLines && d.maxLines >= 2 && d.maxLines <= 3, `${insurer}: maxLines`)
    assert.equal(d.maxLines, lines, insurer)
    assert.ok(d.maxHeightF > 0, `${insurer}: maxHeightF`)
    const it = itemsFor(insurer, { detail: LONG_DETAIL }).find((i) => i.fieldKey === 'detail')
    assert.ok(it.text.includes('\n'), `${insurer}: 개행 보존`)
    assert.equal(it.maxLines, d.maxLines, insurer)
    assert.equal(it.maxHeightF, d.maxHeightF, insurer)
  }
  // 표준 경위(한 줄)는 한 줄 그대로
  const std = itemsFor('메리츠화재').find((i) => i.fieldKey === 'detail')
  assert.equal(std.text, '테스트 병원 입원 및 수술 치료')
})

test('fitClaimText maxHeight — 줄 수 안이어도 블록 높이가 넘치면 글씨를 줄이고, minFont 아래로는 안 내려간다', () => {
  const measure = (t, size) => t.length * size // 한 글자 = 1em
  // 폭 100pt, 10pt·3글자=30pt → 2줄; maxHeight 18pt 면 2줄 높이 10+10.8=20.8 > 18 → 글씨를 줄여야 한다
  const fitted = fitClaimText('가나다라마바사아자차', {
    fontSize: 12,
    maxWidth: 100,
    maxLines: 2,
    maxHeight: 16,
    minFontSize: 5,
    measure
  })
  assert.ok(fitted.lines.length <= 2)
  assert.ok(fitted.size + (fitted.lines.length - 1) * fitted.lineHeight <= 16 + 0.01, `${fitted.size}`)
  // 개행은 여러 줄 칸에서 문단 경계로 보존된다
  const multi = fitClaimText('첫 줄\n둘째 줄', { fontSize: 10, maxWidth: 200, maxLines: 3, maxHeight: 50, minFontSize: 5, measure })
  assert.deepEqual(multi.lines, ['첫 줄', '둘째 줄'])
})

test('흥국화재 — 긴 경위가 우측 인쇄 "필수기재"(546.3pt~)를 침범하지 않는다', () => {
  const [pw, ph] = PAGE.흥국화재
  const d = defaultClaimTemplate('흥국화재').find((s) => s.fieldKey === 'detail')
  assert.ok((d.xf + d.maxWidthF) * pw <= 546.3, `${(d.xf + d.maxWidthF).toFixed(1)}pt`)
  assert.equal(d.maxLines, 2)
  assert.ok((d.yf + d.maxHeightF) * ph <= 310.5)
})

test('AIA생명 — 좁은 사고경위 칸(83.5pt)을 2줄 래핑 + 칸 높이(13.8pt) 안으로 제한한다', () => {
  const [pw, ph] = PAGE.AIA생명
  const d = defaultClaimTemplate('AIA생명').find((s) => s.fieldKey === 'detail')
  assert.equal(d.maxLines, 2)
  assert.ok(d.maxWidthF * pw <= 83.5)
  assert.ok((d.yf + d.maxHeightF) * ph <= 580)
})

// ── [하] 병원·은행 접미사 중복 방지 ─────────────────────────────────────────
test('병원·은행 접미사 중복 — 메리츠·한화·캐롯·NH병원(병원), DB생명 은행(은행)의 끝 접미사를 뗀다', () => {
  const hosp = ['메리츠화재', '한화손해보험', '캐롯손해보험', 'NH농협손해보험']
  for (const insurer of hosp) {
    const slot = defaultClaimTemplate(insurer).find((s) => s.fieldKey === 'hospital')
    assert.equal(slot.trimSuffix, '병원', insurer)
    assert.equal(itemsFor(insurer, { hospital: '테스트 병원' }).find((i) => i.fieldKey === 'hospital')?.text, '테스트', insurer)
    assert.equal(itemsFor(insurer, { hospital: '서울대학교병원' }).find((i) => i.fieldKey === 'hospital')?.text, '서울대학교', insurer)
    // 접미사가 다르면 그대로 둔다
    assert.equal(itemsFor(insurer, { hospital: '행복의원' }).find((i) => i.fieldKey === 'hospital')?.text, '행복의원', insurer)
  }
  const db = defaultClaimTemplate('DB생명').find((s) => s.fieldKey === 'bank')
  assert.equal(db.trimSuffix, '은행')
  assert.equal(itemsFor('DB생명', { bank: '테스트은행' }).find((i) => i.fieldKey === 'bank')?.text, '테스트')
  assert.equal(itemsFor('DB생명', { bank: '국민은행' }).find((i) => i.fieldKey === 'bank')?.text, '국민')
  // 다른 보험사(접미사가 인쇄되지 않은 양식)는 건드리지 않는다
  assert.equal(defaultClaimTemplate('삼성화재').find((s) => s.fieldKey === 'hospital')?.trimSuffix, undefined)
  assert.equal(itemsFor('삼성화재', { hospital: '테스트 병원' }).find((i) => i.fieldKey === 'hospital')?.text, '테스트 병원')
})

// ── [하] 캐롯손해보험 FAX 기본값 ─────────────────────────────────────────────
test('캐롯손해보험 — 한화손해보험 기본 FAX(0502-779-1004)를 상속해 DEFAULT_INSURER_FAX 에 등록돼 있다', () => {
  const carroit = DEFAULT_INSURER_FAX.find((f) => normalizeInsurerName(f.insurer) === normalizeInsurerName('캐롯손해보험'))
  const hanwha = DEFAULT_INSURER_FAX.find((f) => normalizeInsurerName(f.insurer) === normalizeInsurerName('한화손해보험'))
  assert.ok(carroit, '캐롯손해보험 기본 FAX')
  assert.equal(carroit.fax, '0502-779-1004')
  assert.equal(carroit.fax, hanwha.fax)
  assert.match(carroit.fax, /^0\d{1,3}-\d{3,4}-\d{4}$/)
  assert.ok(carroit.source)
  // 정규화 키가 서로 달라 목록에 둘 다 남는다(중복 키 없음)
  const keys = DEFAULT_INSURER_FAX.map((f) => normalizeInsurerName(f.insurer))
  assert.equal(new Set(keys).size, keys.length)
})

// ── [하] 서명 라벨 가리기(mask) ──────────────────────────────────────────────
test('서명 이미지 — 인쇄 "(서명)/(서명/인)/서명" 자리표시 라벨을 가리는 mask 가 현대 2·메리츠 4·KB 1·하나 1·NH 1곳에 붙는다', () => {
  const expected = { 현대해상: 2, 메리츠화재: 4, KB손해보험: 1, 하나손해보험: 1, NH농협손해보험: 1 }
  for (const [insurer, n] of Object.entries(expected)) {
    const sigs = defaultClaimTemplate(insurer).filter((s) => s.kind === 'signature')
    const withMask = sigs.filter((s) => s.mask)
    assert.equal(withMask.length, n, insurer)
    // mask 는 서명 칸과 같은 자리
    for (const s of withMask) {
      assert.equal(s.mask.xf, s.xf, insurer)
      assert.equal(s.mask.yf, s.yf, insurer)
      assert.equal(s.mask.widthF, s.widthF, insurer)
      assert.equal(s.mask.heightF, s.heightF, insurer)
    }
    // 서명 항목에도 mask 가 전달된다
    const items = itemsFor(insurer, {}, { consentChecks: true, signatureDataUrl: DUMMY_SIG })
    const sigItems = items.filter((i) => i.kind === 'signature')
    assert.equal(sigItems.filter((i) => i.mask).length, n, insurer)
  }
  // 메리츠 '동의 서명' 칸은 글자를 가리지 않고 칸 위쪽으로 옮겼다 — 라벨(동의 서명, y 496.2~506.2)과 안 겹친다
  const meritz = defaultClaimTemplate('메리츠화재').filter((s) => s.kind === 'signature' && s.page === 3)
  const moved = meritz.find((s) => !s.mask)
  assert.ok(moved, 'moved 동의서명 서명 칸')
  const movedBottom = (moved.yf + moved.heightF) * 842
  assert.ok(movedBottom <= 496.2, `moved bottom ${movedBottom.toFixed(1)}`)
})

// ── mergeClaimTemplate: 저장본이 있어도 새 그리기 옵션은 유지 ──────────────────
test('mergeClaimTemplate — 저장된 위치가 있어도 maxLines·maxHeightF·boxGrid·mask·trimSuffix 는 기본값에서 붙는다', () => {
  const d = defaultClaimTemplate('메리츠화재').find((s) => s.fieldKey === 'detail')
  const saved = [{ fieldKey: 'detail', page: 0, xf: d.xf, yf: d.yf, sizePt: d.sizePt, maxWidthF: d.maxWidthF }]
  const merged = mergeClaimTemplate(saved, defaultClaimTemplate('메리츠화재'))
  const m = merged.find((s) => s.fieldKey === 'detail' && s.page === 0)
  assert.equal(m.xf, d.xf) // 위치는 저장본 그대로
  assert.equal(m.maxLines, d.maxLines)
  assert.equal(m.maxHeightF, d.maxHeightF)
  assert.deepEqual(m.mask, d.mask)
  // 저장본에 자기 옵션이 있으면 그걸 우선한다
  const custom = [{ ...saved[0], maxLines: 1 }]
  const merged2 = mergeClaimTemplate(custom, defaultClaimTemplate('메리츠화재'))
  assert.equal(merged2.find((s) => s.fieldKey === 'detail' && s.page === 0).maxLines, 1)
})
