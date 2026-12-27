/**
 * 건강기록 조회 — 「올린 자료」·「최근 요청」 1줄 초심플 개편 불변식.
 *  - 올린 자료: 이름 + 배지 하나(결과 있음·대기·분석 전) + 짧은 날짜(12.27 02:06) + 열기/분석 + 삭제
 *  - 중간 접기 바: 「직접 간편인증」(접기/펼치기 토글 그대로)
 *  - 최근 요청: 이름·가린 번호 + 짧은 배지 + 짧은 시각 + 열기, 안내 문장·반복 서브라인 제거
 *  - HiraQuickSendBar: 중복 2줄 캡션 제거
 * 실행: node --test test/hiraSimpleLists.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

async function load(src) {
  const output = await build({
    entryPoints: [join(root, src)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    tsconfig: join(root, 'tsconfig.web.json'),
    logLevel: 'silent'
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-hira-lists-'))
  const file = join(dir, 'module.mjs')
  await writeFile(file, output.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const row = await load('src/renderer/src/services/health-record/healthUploadRow.ts')
const status = await load('src/renderer/src/services/health-record/healthStatusView.ts')

test('올린 자료 배지 — 결과 있음 / 대기 / 분석 전 하나만, 건수는 툴팁', () => {
  assert.equal(row.uploadRowBadge({ pendingAuth: true }).label, '대기')
  assert.equal(row.uploadRowBadge({ pendingUpload: true }).label, '대기')
  const hy = row.uploadRowBadge({ hyphen: true, resultCount: 14, dxCount: 6 })
  assert.equal(hy.label, '결과 있음')
  assert.match(hy.tip, /진료 14건 · 상병 6건/)
  assert.equal(row.uploadRowBadge({ analyzed: true, files: [{}, {}] }).label, '결과 있음')
  assert.equal(row.uploadRowBadge({ analyzed: false, files: [{}] }).label, '분석 전')
  assert.equal(row.uploadRowBadge({ pendingUpload: true, hyphen: true }).label, '대기', '대기 상태가 우선')
})

test('올린 자료 버튼 — 결과 있으면 열기, 없으면 분석', () => {
  assert.equal(row.uploadRowActionLabel({ hyphen: true }), '열기')
  assert.equal(row.uploadRowActionLabel({ analyzed: true }), '열기')
  assert.equal(row.uploadRowActionLabel({ analyzed: false }), '분석')
})

test('shortStamp — 12.27 02:06 형식, 잘못된 날짜는 빈 문자열', () => {
  const iso = new Date(2026, 11, 27, 2, 6).toISOString()
  assert.equal(status.shortStamp(iso), '12.27 02:06')
  assert.equal(status.shortStamp('not-a-date'), '')
})

test('HealthRecordPage — 직접 간편인증 1줄 바 + 최근 요청 1줄 행', async () => {
  const page = await readFile(join(root, 'src/renderer/src/pages/HealthRecordPage.tsx'), 'utf8')
  // 중간 접기 바 — 문구만 짧게, 토글은 그대로
  assert.ok(page.includes('직접 간편인증'))
  assert.ok(!page.includes('다른 방법: 고객 휴대폰 간편인증으로 직접 조회하기'))
  assert.ok(page.includes('onClick={() => setApiOpen((v) => !v)}'))
  assert.ok(page.includes('aria-expanded={apiShown}'))
  // 안내 문장 제거
  assert.ok(!page.includes('내가 조회한 건만 보입니다'))
  assert.ok(!page.includes('완료 결과는 {RETAIN_DAYS}일간 다시 열 수 있습니다'))
  // 1줄 행: 이름 + 가린 번호 + 짧은 배지 + 짧은 시각 + 열기
  assert.ok(page.includes('shortStamp(h.createdAt)'))
  assert.ok(page.includes('maskedHistoryPhone(h)'))
  assert.ok(page.includes('입력 대기') && page.includes('진행 중') && page.includes('완료'))
  assert.ok(!page.includes('고객 입력 대기') && !page.includes('고객 인증 중'))
  assert.ok(!page.includes('결과 열기'))
  assert.ok(!page.includes('>{act.text}</div>'), '반복 안내 서브라인 제거')
  assert.ok(!page.includes('올린 자료 · AI 판독'))
  assert.ok(page.includes('title={act.text}'), '자세한 상태는 툴팁으로만')
})

test('HiraQuickSendBar — 중복 2줄 캡션 제거, 1줄 발송 바는 그대로', async () => {
  const bar = await readFile(join(root, 'src/renderer/src/components/health-record/HiraQuickSendBar.tsx'), 'utf8')
  assert.ok(!bar.includes('이름 없이 번호만 넣어도'))
  assert.ok(!bar.includes('건당 문자 요금 발생'))
  assert.ok(!bar.includes('이름으로 발송돼요'))
  assert.ok(bar.includes('⚡ 문자로 바로 보내기'))
  assert.ok(bar.includes('id="hira-quick-phone"'))
  assert.ok(bar.includes('aria-expanded={manualOpen}'))
})
