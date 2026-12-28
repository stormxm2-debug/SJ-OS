/**
 * 심평원 링크 고객 동의 실시간 알림 테스트.
 *  - 서버 consent 판정(1회 기록·중복 방지·완료/만료 거절)
 *  - 알림 문구·권한(링크 주인 설계사에게만)
 *  - 토스트 중복 방지(Set)·singleFlight(동의 호출 1회)
 *  - 화면·엣지 소스 불변식(실시간 구독·폴링·배지·푸시 실패가 고객 흐름을 막지 않음)
 * 실행: node --test test/hiraConsentRealtime.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  stdin: {
    contents: `
      export * as alert from './src/renderer/src/services/health-record/hiraUploadAlert.ts'
      export * as edge from './supabase/functions/health-upload-public/rules.ts'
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
  }
})
const dir = await mkdtemp(join(tmpdir(), 'sj-hira-consent-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const { alert: A, edge: E } = await import(file)

const RID = '11111111-2222-4333-8444-555555555555'
const ME = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const OTHER = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const NOW = Date.parse('2026-12-24T02:00:00.000Z')
const FUTURE = '2026-12-25T02:00:00.000Z'
const PAST = '2026-12-23T01:00:00.000Z'

test('동의 판정 — 처음엔 1회 기록, 이미 동의했으면 already(중복 알림 금지)', () => {
  const first = E.consentDecision({ status: 'awaiting_customer', link_used_at: null, link_expires_at: FUTURE, consent_at: null }, NOW)
  assert.equal(first.ok, true)
  assert.equal(first.already, false)
  assert.equal(first.consentAt, new Date(NOW).toISOString())

  const again = E.consentDecision({ status: 'consented', link_used_at: null, link_expires_at: FUTURE, consent_at: '2026-12-24T01:59:00.000Z' }, NOW)
  assert.equal(again.ok, true)
  assert.equal(again.already, true)
  assert.equal(again.consentAt, '2026-12-24T01:59:00.000Z')

  // 상태가 아직 awaiting_customer 여도 consent_at 이 이미 있으면 중복 기록하지 않는다
  const legacy = E.consentDecision({ status: 'awaiting_customer', link_used_at: null, link_expires_at: FUTURE, consent_at: '2026-12-24T01:58:00.000Z' }, NOW)
  assert.equal(legacy.ok, true)
  assert.equal(legacy.already, true)
  assert.equal(legacy.consentAt, '2026-12-24T01:58:00.000Z')
})

test('동의 판정 — 제출 끝난 링크·만료 링크는 거절(토큰 검증을 통과한 링크라도)', () => {
  const done = E.consentDecision({ status: 'completed', link_used_at: '2026-12-24T01:00:00.000Z', link_expires_at: FUTURE, consent_at: null }, NOW)
  assert.equal(done.ok, false)
  assert.equal(done.code, 'LINK_USED')
  const usedAt = E.consentDecision({ status: 'consented', link_used_at: '2026-12-24T01:00:00.000Z', link_expires_at: FUTURE, consent_at: null }, NOW)
  assert.equal(usedAt.code, 'LINK_USED')
  const expired = E.consentDecision({ status: 'awaiting_customer', link_used_at: null, link_expires_at: PAST, consent_at: null }, NOW)
  assert.equal(expired.ok, false)
  assert.equal(expired.code, 'LINK_INVALID')
  assert.equal(E.consentDecision({ status: 'expired', link_used_at: null, link_expires_at: FUTURE, consent_at: null }, NOW).code, 'LINK_INVALID')
})

test('알림 문구 — 동의 완료 / 업로드 완료(요구 문구 그대로)', () => {
  const c = E.hiraNotifyMessage('consent', '홍길동')
  assert.equal(c.title, '🔔 홍길동님 심평원 동의 완료!')
  assert.ok(c.body.includes('홍길동님이 심평원 자료 동의를 완료했습니다.'))
  const u = E.hiraNotifyMessage('upload', '홍길동')
  assert.equal(u.title, '📤 홍길동님 업로드 완료 — 바로 AI 분석 가능')
  assert.equal(E.hiraNotifyMessage('consent', '  ').title, '🔔 고객님 심평원 동의 완료!')
})

test('권한 — 링크 주인(본인 설계사)에게만 알림을 만든다', () => {
  const ownLink = { id: RID, staff_id: ME, customer_name: '홍길동', provider: 'upload-link', status: 'consented', consent_at: '2026-12-24T02:00:00.000Z', updated_at: '2026-12-24T02:00:00.000Z', request_meta: { kind: 'medical-history' } }
  const myAlert = A.hiraAlertFromRow(ownLink, ME)
  assert.equal(myAlert.kind, 'consent')
  assert.equal(myAlert.key, `consent:${RID}`)
  assert.equal(myAlert.customerName, '홍길동')
  // 다른 설계사·대표·관리자 화면(내 id 아님)에는 뜨지 않는다
  assert.equal(A.hiraAlertFromRow(ownLink, OTHER), null)
  assert.equal(A.hiraAlertFromRow(ownLink, ''), null)
  assert.equal(A.hiraAlertFromRow({ ...ownLink, staff_id: null }, ME), null)
  // 아직 동의 전·만료·제출 링크는 알림 없음
  assert.equal(A.hiraAlertFromRow({ ...ownLink, status: 'awaiting_customer' }, ME), null)
  assert.equal(A.hiraAlertFromRow({ ...ownLink, status: 'expired' }, ME), null)
  assert.equal(A.hiraAlertFromRow(null, ME), null)
})

test('업로드 알림 — 링크 행 completed 와 업로드 행 INSERT 가 같은 키로 한 번만', () => {
  const linkDone = { id: RID, staff_id: ME, customer_name: '홍길동', provider: 'upload-link', status: 'completed', consent_at: '2026-12-24T02:00:00.000Z', updated_at: '2026-12-24T02:01:00.000Z', request_meta: {} }
  const uploadRow = { id: '99999999-2222-4333-8444-555555555555', staff_id: ME, customer_name: '홍길동', provider: 'upload', status: 'completed', created_at: '2026-12-24T02:01:00.000Z', request_meta: { source: 'customer-link', linkRequestId: RID, kind: 'medical-history' } }
  const fromLink = A.hiraAlertFromRow(linkDone, ME)
  const fromUpload = A.hiraAlertFromRow(uploadRow, ME)
  assert.equal(fromLink.kind, 'upload')
  assert.equal(fromUpload.kind, 'upload')
  assert.equal(fromLink.key, fromUpload.key)
  assert.equal(fromLink.key, `upload:${RID}`)
  assert.equal(A.hiraAlertTitle(fromUpload), '📤 홍길동님 업로드 완료 — 바로 AI 분석 가능')
  // 다른 사람 업로드 행은 null
  assert.equal(A.hiraAlertFromRow(uploadRow, OTHER), null)
  // 설계사가 직접 올린 자료(source 없음)는 고객 알림이 아니다
  assert.equal(A.hiraAlertFromRow({ ...uploadRow, request_meta: { kind: 'medical-history' } }, ME), null)
  // 동의 알림 제목
  assert.equal(A.hiraAlertTitle({ kind: 'consent', customerName: '홍길동' }), '🔔 홍길동님 심평원 동의 완료!')
})

test('중복 방지(Set) — 같은 알림은 한 번만, 최신이 위, 최대 3개', () => {
  const seen = new Set()
  const base = { customerName: '홍길동', requestId: RID, at: '' }
  let list = []
  list = A.mergeHiraAlert(list, { ...base, key: `consent:${RID}`, kind: 'consent' }, seen)
  list = A.mergeHiraAlert(list, { ...base, key: `consent:${RID}`, kind: 'consent' }, seen)
  list = A.mergeHiraAlert(list, { ...base, key: `upload:${RID}`, kind: 'upload' }, seen)
  assert.equal(list.length, 2)
  assert.equal(list[0].kind, 'upload')
  list = A.mergeHiraAlert(list, { ...base, key: 'consent:2', kind: 'consent' }, seen)
  list = A.mergeHiraAlert(list, { ...base, key: 'consent:3', kind: 'consent' }, seen)
  assert.equal(list.length, 3)
  assert.equal(list[0].key, 'consent:3')
  assert.equal(A.mergeHiraAlert(list, null, seen).length, 3)
})

test('singleFlight — 동의 호출은 진행 중·성공 후 1회만, 실패하면 다시 시도', async () => {
  let calls = 0
  const ok = A.singleFlight(async () => {
    calls += 1
    return true
  }, (v) => v)
  const [a, b, c] = await Promise.all([ok(), ok(), ok()])
  assert.equal(calls, 1)
  assert.equal(a && b && c, true)
  await ok()
  assert.equal(calls, 1, '성공 후에는 다시 호출하지 않는다')

  let fails = 0
  const flaky = A.singleFlight(async () => {
    fails += 1
    return fails >= 2
  }, (v) => v)
  assert.equal(await flaky(), false)
  assert.equal(await flaky(), true)
  assert.equal(await flaky(), true)
  assert.equal(fails, 2)

  let rejects = 0
  const boom = A.singleFlight(async () => {
    rejects += 1
    if (rejects === 1) throw new Error('network')
    return true
  }, (v) => v)
  await assert.rejects(() => boom())
  assert.equal(await boom(), true)
  assert.equal(rejects, 2)
})

test('고객 화면 — STEP 1 동의 체크에서 consent 1회 호출(singleFlight), 3단계 흐름 유지', async () => {
  const page = await readFile(join(root, 'src/renderer/src/pages/HiraUploadPage.tsx'), 'utf8')
  assert.ok(page.includes('hiraUploadConsent'))
  assert.ok(page.includes('singleFlight('))
  assert.ok(page.includes('void fireConsent()'), '체크 시 동의 알림 호출')
  assert.ok(page.includes('await fireConsent()'), '제출 전 미전송분 보완')
  assert.ok(!/console\.log/.test(page))
  assert.ok(page.includes('const canPress = !busy && consent && files.length > 0'))
  assert.ok(page.includes('disabled={!canPress}'))
  assert.ok(page.includes('unlockPdf'))
  const service = await readFile(join(root, 'src/renderer/src/services/health-record/hiraUploadService.ts'), 'utf8')
  assert.ok(service.includes("mode: 'consent'"))
  assert.ok(service.includes('export async function hiraUploadConsent'))
  assert.ok(!/birth/i.test(service))
})

test('엣지 — consent 모드: 멱등 기록·본인 설계사에게만 알림·푸시 실패는 조용히 스킵', async () => {
  const fn = await readFile(join(root, 'supabase/functions/health-upload-public/index.ts'), 'utf8')
  assert.ok(fn.includes("if (mode === 'consent')"))
  assert.ok(fn.includes('consentDecision(row, Date.now())'))
  assert.ok(fn.includes('if (decision.already)'), '이미 동의한 링크는 알림 중복 발송 없이 반환')
  assert.ok(fn.includes("status: 'consented'"))
  assert.ok(fn.includes('consent_at: consentAt'))
  assert.ok(fn.includes(".eq('status', 'awaiting_customer')"), '조건부 업데이트로 1회만 기록')
  assert.ok(fn.includes("notifyStaffSafe(admin, row.staff_id, 'consent'"))
  assert.ok(fn.includes("notifyStaffSafe(admin, row.staff_id, 'upload'"))
  assert.ok(fn.includes(".eq('user_id', staffId)"), '푸시는 링크 주인 계정 구독으로만')
  assert.ok(fn.includes("if (!pub || !priv || !staffId) return"), 'VAPID 미설정 시 조용히 스킵')
  assert.ok(fn.includes('Promise.race'), '알림은 최대 1.5초 — 고객 흐름을 막지 않는다')
  assert.ok(fn.includes('try {') && fn.includes('} catch {'))
  // complete 는 consented 상태도 받아들인다
  assert.ok(fn.includes(".in('status', ['awaiting_customer', 'consented'])"))
  assert.ok(fn.includes("if (body.consent !== true) return json({ ok: false, error: '민감정보 수집·이용 동의가 필요합니다.' }, 400)"))
  assert.ok(fn.includes("row.provider !== 'upload-link'"))
  assert.ok(fn.includes("provider: 'upload'"))
  assert.ok(!/body\.birth|body\.birthday|body\.password/i.test(fn))
  // 로그에 토큰·경로·고객명 등 개인정보 금지
  const logs = fn.match(/console\.(log|error|warn)\([^\n]*/g) ?? []
  assert.ok(logs.length > 0)
  for (const line of logs) assert.ok(!/\btoken\b|\burl\b|customerName|\bpath\b/.test(line), `로그에 민감정보 금지: ${line}`)
})

test('설계사 화면 — 실시간 구독 + 폴링 폴백 + 우상단 토스트 + 목록 배지', async () => {
  const toast = await readFile(join(root, 'src/renderer/src/components/notifications/HiraConsentLiveToast.tsx'), 'utf8')
  assert.ok(toast.includes("table: 'health_record_requests'"))
  assert.ok(toast.includes('staff_id=eq.'), '본인 행만 구독')
  assert.ok(toast.includes('setInterval'), '폴링 폴백')
  assert.ok(toast.includes('mergeHiraAlert'), '중복 방지 Set')
  assert.ok(toast.includes('hiraAlertTitle'))
  assert.ok(toast.includes("navigate({ name: 'health-record' })"), '건강기록 열기 버튼')
  assert.ok(toast.includes('건강기록 열기'))
  assert.ok(toast.includes('fixed right-3 top-3'), '우상단 토스트')

  const appShell = await readFile(join(root, 'src/renderer/src/components/layout/AppShell.tsx'), 'utf8')
  const mobileShell = await readFile(join(root, 'src/renderer/src/components/layout/MobileShell.tsx'), 'utf8')
  assert.ok(appShell.includes('<HiraConsentLiveToast'))
  assert.ok(mobileShell.includes('<HiraConsentLiveToast'))

  const panel = await readFile(join(root, 'src/renderer/src/components/health-record/HealthUploadPanel.tsx'), 'utf8')
  assert.ok(panel.includes('useRealtimeSync(HIRA_UPLOAD_RT_TABLES'))
  assert.ok(panel.includes('uploadRowBadge'), '올린 자료 행은 짧은 배지 하나를 쓴다')
  assert.ok(!panel.includes('업로드 대기 중'))
  const uploadRow = await readFile(join(root, 'src/renderer/src/services/health-record/healthUploadRow.ts'), 'utf8')
  assert.ok(uploadRow.includes("label: '대기'"))
  assert.ok(uploadRow.includes("label: '결과 있음'"))
  const uploadSvc = await readFile(join(root, 'src/renderer/src/services/health-record/healthUploadService.ts'), 'utf8')
  assert.ok(uploadSvc.includes(".in('provider', ['upload', 'upload-link', 'hyphen', 'hyphen-link'])"))
  assert.ok(uploadSvc.includes('pendingUpload'))

  const mig = await readFile(join(root, 'supabase/migrations/20261224_hira_upload_realtime.sql'), 'utf8')
  assert.ok(mig.includes('alter publication supabase_realtime add table public.health_record_requests'))
})
