/**
 * 자동청구 팩스 안전 가드 테스트 (2026-12-26 5팀 판정 2순위).
 * 실행: node --test test/claimFaxSafety.test.mjs
 *
 * 검증 범위:
 *  1) 공용 상태 규칙(claimFaxStatus.ts): 발송 ≠ 수신 확인 ≠ 보험사 접수 ≠ 결과불명, 결과불명 잠금, 팩스 끝 4자리 재확인
 *  2) send-claim-fax 엣지 함수 실제 실행(esbuild 번들 + 가짜 supabase/솔라피 fetch — 외부 API 안 부름):
 *     - 발송 전 팩스번호 끝 4자리 재확인(없음 400 · 다름 409 → 아무것도 보내지 않음)
 *     - idempotency request_id 점유(queued/failed → sending 조건부 UPDATE, 동시 요청 중 한 번만 발송)
 *     - 결과불명(네트워크 오류·5xx·접수번호 없음) → status unknown, 총무 수신 확인 전 재발송 금지
 *     - 총무 수신 확인 완료 후 재시도 허용 / 4xx 는 확정 실패 / 이미 sent 는 재발송 안 함
 *     - 마이그레이션 전 DB(새 컬럼 없음·unknown CHECK 없음)에서도 failed + '[결과불명]' 표식으로 안전하게 동작
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-fax-safety-'))

// ── 1) 공용 상태 규칙 ─────────────────────────────────────────────────────────
const sharedBundle = await build({
  entryPoints: [join(root, 'src/shared/insurance/claimFaxStatus.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const sharedFile = join(dir, 'status.mjs')
await writeFile(sharedFile, sharedBundle.outputFiles[0].text, 'utf8')
const S = await import(pathToFileURL(sharedFile).href)

test('상태 문구: 발송·수신 확인·보험사 접수·결과불명을 서로 다른 말로 구분한다', () => {
  const labels = [S.CLAIM_FAX_STAGE_LABEL.sent, S.CLAIM_FAX_STAGE_LABEL.receipt, S.CLAIM_FAX_STAGE_LABEL.insurer, S.CLAIM_FAX_STAGE_LABEL.unknown]
  assert.deepEqual(labels, ['발송', '수신 확인', '보험사 접수', '결과불명'])
  assert.equal(new Set(labels).size, 4)
  // '발송 요청 완료'는 수신·보험사 접수와 다르다고 안내한다
  assert.match(S.CLAIM_FAX_STAGE_NOTE.sent, /수신.*보험사 접수와 다릅니다/)
  assert.match(S.CLAIM_FAX_STAGE_NOTE.insurer, /자동으로 확인되지 않습니다/)
  assert.match(S.CLAIM_FAX_STAGE_NOTE.unknown, /총무 수신 여부 확인 완료/)
  assert.equal(S.CLAIM_FAX_STATUS_LABEL.sent, '발송 요청 완료')
  assert.match(S.CLAIM_FAX_STATUS_LABEL.unknown, /결과불명/)
  assert.equal(S.CLAIM_FAX_RECEIPT_CHECKBOX_LABEL, '총무 수신 여부 확인 완료')
})

test('effectiveClaimFaxStatus — unknown 상태와 마이그레이션 전 failed+"[결과불명]" 표식을 모두 결과불명으로 읽는다', () => {
  assert.equal(S.effectiveClaimFaxStatus('unknown', ''), 'unknown')
  assert.equal(S.effectiveClaimFaxStatus('failed', '[결과불명] 네트워크 오류'), 'unknown')
  assert.equal(S.effectiveClaimFaxStatus('failed', '솔라피 팩스 오류 (HTTP 400)'), 'failed')
  assert.equal(S.effectiveClaimFaxStatus('sent', null), 'sent')
  assert.equal(S.effectiveClaimFaxStatus('queued', undefined), 'queued')
  assert.equal(S.effectiveClaimFaxStatus('sending', ''), 'sending')
  assert.equal(S.effectiveClaimFaxStatus(null, ''), 'queued')
  // 잠금: 결과불명 + 총무 확인 전만 막는다
  assert.equal(S.blocksResendUntilReceiptCheck({ status: 'unknown', error: null, receiptConfirmedAt: null }), true)
  assert.equal(S.blocksResendUntilReceiptCheck({ status: 'failed', error: '[결과불명] x', receiptConfirmedAt: null }), true)
  assert.equal(S.blocksResendUntilReceiptCheck({ status: 'unknown', error: null, receiptConfirmedAt: '2026-12-26T10:00:00Z' }), false)
  assert.equal(S.blocksResendUntilReceiptCheck({ status: 'failed', error: 'HTTP 400', receiptConfirmedAt: null }), false)
  assert.equal(S.blocksResendUntilReceiptCheck({ status: 'sent', error: null, receiptConfirmedAt: null }), false)
})

test('팩스번호 끝 4자리 재확인 — 4자리이고 실제 번호 끝 4자리와 같을 때만 통과', () => {
  assert.equal(S.faxLast4('0505-136-4943'), '4943')
  assert.equal(S.faxLast4('05051364943'), '4943')
  assert.equal(S.faxConfirmLast4Matches('4943', '0505-136-4943'), true)
  assert.equal(S.faxConfirmLast4Matches(' 49 43 ', '05051364943'), true)
  assert.equal(S.faxConfirmLast4Matches('4942', '0505-136-4943'), false)
  assert.equal(S.faxConfirmLast4Matches('494', '0505-136-4943'), false)
  assert.equal(S.faxConfirmLast4Matches('', '0505-136-4943'), false)
  assert.equal(S.faxConfirmLast4Matches('05051364943', '0505-136-4943'), false, '끝 4자리만 받는다')
})

test('상태 상세 문구 — 결과불명 미확인은 "재발송 금지", 발송 완료는 수신 확인 전·보험사 미확인으로 적는다', () => {
  assert.match(S.claimFaxTargetDetail({ status: 'unknown', receiptConfirmedAt: null }), /재발송 금지/)
  assert.match(S.claimFaxTargetDetail({ status: 'unknown', receiptConfirmedAt: '2026-12-26T10:00:00Z' }), /다시 보낼 수 있습니다/)
  assert.match(S.claimFaxTargetDetail({ status: 'sent', receiptConfirmedAt: null }), /수신 확인 전 · 보험사 접수 미확인/)
  assert.match(S.claimFaxTargetDetail({ status: 'sent', receiptConfirmedAt: '2026-12-26T10:00:00Z' }), /수신 확인 완료 · 보험사 접수는 보험사 확인/)
  assert.match(S.claimFaxTargetDetail({ status: 'failed', error: 'HTTP 400' }), /다시 보낼 수 있습니다/)
})

// ── 2) send-claim-fax 엣지 함수 실행 ──────────────────────────────────────────
const edgeBundle = await build({
  entryPoints: [join(root, 'supabase/functions/send-claim-fax/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-edge-supabase',
      setup(b) {
        b.onResolve({ filter: /^jsr:/ }, (a) => ({ path: a.path, namespace: 'edge-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'edge-stub' }, () => ({
          loader: 'js',
          contents: 'export const createClient = (url, key) => globalThis.__edgeCreateClient(url, key)'
        }))
      }
    }
  ]
})
const edgeFile = join(dir, 'edge.mjs')
await writeFile(edgeFile, edgeBundle.outputFiles[0].text, 'utf8')

const EDGE_ENV = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  SOLAPI_API_KEY: 'solapi-key',
  SOLAPI_API_SECRET: 'solapi-secret',
  SOLAPI_FAX_SENDER: '0212345678'
}
let edgeHandler = null
globalThis.Deno = { env: { get: (k) => EDGE_ENV[k] }, serve: (h) => { edgeHandler = h } }
await import(pathToFileURL(edgeFile).href)

const KB_TARGET = 'KB손해보험 고객등록동의서'
const KB_FAX = '05051364943' // 공식 동의서 인쇄값(0505-136-4943)
const SUBMISSION = 'sub-1'
const FILE_PATH = 'staff-1/group-1/doc.pdf'
const FILE_B64 = Buffer.from('%PDF-1.4 dummy').toString('base64')

/** 화면·서버가 함께 쓰는 인메모리 가짜 Supabase (체인 빌더 thenable). */
function makeBackend(opts = {}) {
  const state = {
    legacy: opts.legacy === true, // 20261226 마이그레이션 전 DB 흉내(새 컬럼 없음 · 'unknown' CHECK 없음)
    targets: (opts.targets ?? [{ id: 't-1', submission_id: SUBMISSION, insurer: KB_TARGET, status: 'queued', file_paths: [FILE_PATH], fax: '', error: null }]).map((t) => ({ ...t })),
    updates: [],
    sends: [],
    uploads: 0
  }
  class Query {
    constructor(table) {
      this.table = table
      this.op = 'select'
      this.payload = null
      this.cols = '*'
      this.filters = []
      this.single = false
      this.returning = false
    }
    select(cols = '*') { if (this.op === 'select') this.cols = cols; else this.returning = true; return this }
    update(payload) { this.op = 'update'; this.payload = payload; return this }
    insert(payload) { this.op = 'insert'; this.payload = payload; return this }
    eq(k, v) { this.filters.push(['eq', k, v]); return this }
    in(k, arr) { this.filters.push(['in', k, arr]); return this }
    maybeSingle() { this.single = true; return this }
    run() {
      if (this.table === 'claim_fax_submissions' && this.op === 'select') {
        const sub = opts.submission ?? { id: SUBMISSION, staff_id: 'staff-1', consent: true, documents: [{ path: FILE_PATH, name: 'doc.pdf' }] }
        return { data: sub, error: null }
      }
      if (this.table === 'profiles') return { data: { role: opts.role ?? 'fc' }, error: null }
      if (this.table === 'insurer_fax') return { data: opts.insurerFax ?? [], error: null }
      if (this.table === 'claim_fax_targets' && this.op === 'select') {
        if (state.legacy && String(this.cols).includes('request_id')) {
          return { data: null, error: { code: '42703', message: 'column claim_fax_targets.request_id does not exist' } }
        }
        let rows = state.targets.filter((t) => this.filters.every(([, k, v]) => t[k] === v))
        rows = rows.map((r) => ({ ...r }))
        return { data: rows, error: null }
      }
      if (this.table === 'claim_fax_targets' && this.op === 'update') {
        const patch = this.payload
        if (state.legacy && ['request_id', 'receipt_confirmed_at', 'receipt_confirmed_by'].some((k) => k in patch)) {
          return { data: null, error: { code: '42703', message: 'column claim_fax_targets.request_id does not exist' } }
        }
        if (state.legacy && patch.status === 'unknown') {
          return { data: null, error: { code: '23514', message: 'new row violates check constraint "claim_fax_targets_status_check"' } }
        }
        const matched = state.targets.filter((t) => this.filters.every(([op, k, v]) => (op === 'eq' ? t[k] === v : op === 'in' ? v.includes(t[k]) : true)))
        for (const row of matched) Object.assign(row, patch)
        state.updates.push({ filters: this.filters, patch: { ...patch }, matched: matched.map((m) => m.id) })
        return { data: this.returning ? matched.map((m) => ({ id: m.id })) : null, error: null }
      }
      return { data: null, error: null }
    }
    then(resolveFn, rejectFn) {
      try {
        return Promise.resolve(this.run()).then(resolveFn, rejectFn)
      } catch (e) {
        return Promise.reject(e).catch(rejectFn)
      }
    }
  }
  const admin = { from: (table) => new Query(table) }
  const caller = { auth: { getUser: async () => ({ data: { user: opts.callerId === null ? null : { id: 'staff-1' } } }) } }
  globalThis.__edgeCreateClient = (_url, key) => (key === 'service-key' ? admin : caller)
  return { state }
}

function reqBody(over = {}) {
  return {
    submissionId: SUBMISSION,
    requestId: 'req-00000001',
    confirmFaxLast4: '4943',
    files: [{ path: FILE_PATH, name: '동의서.pdf', mediaType: 'application/pdf', data: FILE_B64 }],
    targets: [{ insurer: KB_TARGET, filePaths: [FILE_PATH] }],
    ...over
  }
}
function edgeRequest(body, headers = { Authorization: 'Bearer staff-jwt' }) {
  return new Request('https://edge.test/send-claim-fax', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
}

/** 가짜 솔라피 — upload success, send behaviour: 'ok' | 'throw' | '500' | '400' | 'no-id' */
function installFetch(mode = 'ok') {
  const calls = { send: 0, upload: 0 }
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('/storage/v1/files')) {
      calls.upload += 1
      return { ok: true, status: 200, json: async () => ({ fileId: `file-${calls.upload}` }) }
    }
    if (u.includes('/messages/v4/send')) {
      calls.send += 1
      const body = JSON.parse(init.body)
      calls.lastSendTo = body.message.to
      if (mode === 'throw') throw new Error('network down')
      if (mode === '500') return { ok: false, status: 500, json: async () => ({ errorMessage: 'internal error' }) }
      if (mode === '400') return { ok: false, status: 400, json: async () => ({ errorMessage: 'invalid receiver' }) }
      if (mode === 'no-id') return { ok: true, status: 200, json: async () => ({}) }
      return { ok: true, status: 200, json: async () => ({ messageId: 'msg-1', groupId: 'grp-1' }) }
    }
    throw new Error(`unexpected fetch ${u}`)
  }
  return calls
}

test('발송 전 재확인 없음 → 400 FAX_CONFIRM_REQUIRED, 솔라피를 부르지 않는다', async () => {
  const { state } = makeBackend()
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest(reqBody({ confirmFaxLast4: undefined })))
  assert.equal(res.status, 400)
  const j = await res.json()
  assert.equal(j.code, 'FAX_CONFIRM_REQUIRED')
  assert.equal(calls.send, 0)
  assert.equal(calls.upload, 0)
  assert.equal(state.targets[0].status, 'queued')
})

test('발송 전 재확인 불일치 → 409 FAX_CONFIRM_MISMATCH, 상태를 바꾸거나 발송하지 않는다', async () => {
  const { state } = makeBackend()
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest(reqBody({ confirmFaxLast4: '0000' })))
  assert.equal(res.status, 409)
  const j = await res.json()
  assert.equal(j.code, 'FAX_CONFIRM_MISMATCH')
  assert.equal(calls.send, 0)
  assert.equal(state.targets[0].status, 'queued')
  assert.equal(state.updates.length, 0)
})

test('정상 발송 — 서버가 정한 번호(KB 0505-136-4943)로 보내고 request_id 를 남긴 뒤 sent 로 기록한다', async () => {
  const { state } = makeBackend()
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest(reqBody()))
  assert.equal(res.status, 200)
  const j = await res.json()
  assert.equal(j.success, true)
  assert.equal(j.requestId, 'req-00000001')
  assert.equal(j.results[0].status, 'sent')
  assert.equal(calls.send, 1)
  assert.equal(calls.lastSendTo, KB_FAX)
  // sending 점유에 request_id 가 기록됐다
  const claim = state.updates.find((u) => u.patch.status === 'sending')
  assert.ok(claim, 'sending 점유 기록')
  assert.equal(claim.patch.request_id, 'req-00000001')
  assert.equal(claim.patch.fax, KB_FAX)
  assert.equal(state.targets[0].status, 'sent')
  assert.ok(state.targets[0].sent_at)
  assert.equal(state.targets[0].error, null)
})

test('idempotency — 이미 sent 인 대상을 같은 requestId 로 다시 불러도 다시 보내지 않는다(확인값 없이도 통과)', async () => {
  const { state } = makeBackend({
    targets: [{ id: 't-1', submission_id: SUBMISSION, insurer: KB_TARGET, status: 'sent', file_paths: [FILE_PATH], fax: KB_FAX, error: null, request_id: 'req-00000001' }]
  })
  const calls = installFetch('ok')
  const res = await edgeHandler(edgeRequest(reqBody({ confirmFaxLast4: undefined })))
  assert.equal(res.status, 200)
  const j = await res.json()
  assert.equal(j.success, true)
  assert.equal(j.results[0].status, 'sent')
  assert.equal(calls.send, 0, '재발송 없음')
  assert.equal(state.updates.length, 0)
})

test('동시 클릭(같은 requestId 두 요청) — 원자적 점유로 한 번만 발송된다', async () => {
  const { state } = makeBackend()
  const calls = installFetch('ok')
  const [a, b] = await Promise.all([edgeHandler(edgeRequest(reqBody())), edgeHandler(edgeRequest(reqBody()))])
  const ja = await a.json()
  const jb = await b.json()
  assert.equal(calls.send, 1, '솔라피 발송은 1번')
  const statuses = [...(ja.results ?? []), ...(jb.results ?? [])].map((r) => r.status)
  assert.ok(statuses.includes('sent'))
  assert.equal(state.targets[0].status, 'sent')
  // 두 번째 요청은 점유 실패 → 결과불명(재발송 금지)으로 알린다
  const loser = [ja, jb].find((j) => !j.success)
  assert.ok(loser && loser.results[0].code === 'RESULT_UNKNOWN')
})

test('결과불명(네트워크 오류) → unknown 으로 기록하고, 총무 수신 확인 전 재시도는 막힌다', async () => {
  const { state } = makeBackend()
  installFetch('throw')
  const res = await edgeHandler(edgeRequest(reqBody()))
  const j = await res.json()
  assert.equal(j.success, false)
  assert.equal(j.results[0].status, 'unknown')
  assert.equal(j.results[0].code, 'RESULT_UNKNOWN')
  assert.equal(state.targets[0].status, 'unknown')
  assert.match(state.targets[0].error, /^\[결과불명\] /)

  // 다른 requestId 로 재시도(확인값 정상) → 잠김, 솔라피 다시 안 부름
  const calls2 = installFetch('ok')
  const res2 = await edgeHandler(edgeRequest(reqBody({ requestId: 'req-00000002' })))
  const j2 = await res2.json()
  assert.equal(j2.success, false)
  assert.equal(j2.results[0].code, 'RESULT_UNKNOWN')
  assert.equal(calls2.send, 0)
  assert.equal(state.targets[0].status, 'unknown')

  // 총무 수신 확인 완료 → 이제 재시도가 발송된다(sending 점유 가능)
  state.targets[0].receipt_confirmed_at = '2026-12-26T10:00:00Z'
  const calls3 = installFetch('ok')
  const res3 = await edgeHandler(edgeRequest(reqBody({ requestId: 'req-00000003' })))
  const j3 = await res3.json()
  assert.equal(j3.success, true)
  assert.equal(j3.results[0].status, 'sent')
  assert.equal(calls3.send, 1)
  assert.equal(state.targets[0].status, 'sent')
})

test('결과불명(5xx · 접수번호 없는 200)도 같은 잠금 — 실패로 단정하지 않는다', async () => {
  for (const mode of ['500', 'no-id']) {
    const { state } = makeBackend()
    installFetch(mode)
    const j = await (await edgeHandler(edgeRequest(reqBody()))).json()
    assert.equal(j.results[0].status, 'unknown', mode)
    assert.equal(state.targets[0].status, 'unknown', mode)
    assert.match(state.targets[0].error, /^\[결과불명\] /, mode)
  }
})

test('4xx(명확한 거절)는 failed — 다시 보낼 수 있다', async () => {
  const { state } = makeBackend()
  installFetch('400')
  const j = await (await edgeHandler(edgeRequest(reqBody()))).json()
  assert.equal(j.results[0].status, 'failed')
  assert.equal(state.targets[0].status, 'failed')
  assert.equal(state.targets[0].error, 'invalid receiver')
  // 재시도 허용
  const calls2 = installFetch('ok')
  const j2 = await (await edgeHandler(edgeRequest(reqBody({ requestId: 'req-00000004' })))).json()
  assert.equal(j2.success, true)
  assert.equal(calls2.send, 1)
})

test('이전 요청이 sending 상태에서 끊긴 대상 — 결과불명으로 바꾸고 다시 보내지 않는다', async () => {
  const { state } = makeBackend({
    targets: [{ id: 't-1', submission_id: SUBMISSION, insurer: KB_TARGET, status: 'sending', file_paths: [FILE_PATH], fax: KB_FAX, error: null, request_id: 'req-old-0001' }]
  })
  const calls = installFetch('ok')
  const j = await (await edgeHandler(edgeRequest(reqBody({ requestId: 'req-old-0001' })))).json()
  assert.equal(j.success, false)
  assert.equal(j.results[0].code, 'RESULT_UNKNOWN')
  assert.equal(calls.send, 0)
  assert.equal(state.targets[0].status, 'unknown')
})

test('마이그레이션 전 DB 호환 — 새 컬럼·unknown CHECK 가 없어도 failed + "[결과불명]" 표식으로 저장하고 잠근다', async () => {
  const { state } = makeBackend({ legacy: true })
  installFetch('throw')
  const j = await (await edgeHandler(edgeRequest(reqBody()))).json()
  assert.equal(j.success, false)
  assert.equal(j.results[0].status, 'unknown')
  assert.equal(state.targets[0].status, 'failed')
  assert.match(state.targets[0].error, /^\[결과불명\] /)
  // 예전 DB 에서도 같은 표식은 결과불명으로 읽혀 재발송이 막힌다
  const calls2 = installFetch('ok')
  const j2 = await (await edgeHandler(edgeRequest(reqBody({ requestId: 'req-00000005' })))).json()
  assert.equal(j2.success, false)
  assert.equal(j2.results[0].code, 'RESULT_UNKNOWN')
  assert.equal(calls2.send, 0)
})

test('마이그레이션 전 DB 호환 — 정상 발송은 request_id 컬럼 없이도 sent 로 저장된다', async () => {
  const { state } = makeBackend({ legacy: true })
  const calls = installFetch('ok')
  const j = await (await edgeHandler(edgeRequest(reqBody()))).json()
  assert.equal(j.success, true)
  assert.equal(calls.send, 1)
  assert.equal(state.targets[0].status, 'sent')
})

test('로그에 팩스번호·파일 경로 같은 값이 남지 않는다', async () => {
  const { state } = makeBackend({
    targets: [{ id: 't-1', submission_id: SUBMISSION, insurer: KB_TARGET, status: 'sent', file_paths: [FILE_PATH], fax: KB_FAX, error: null, request_id: 'req-00000001' }]
  })
  const logs = []
  const origLog = console.log
  console.log = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
  try {
    await edgeHandler(edgeRequest(reqBody()))
  } finally {
    console.log = origLog
  }
  const all = logs.join('\n')
  assert.ok(all.includes('[send-claim-fax]'), '요약 로그 한 줄만 남긴다')
  assert.equal(all.includes('05051364943'), false)
  assert.equal(all.includes('0505-136-4943'), false)
  assert.equal(all.includes(FILE_PATH), false)
  assert.equal(all.includes(FILE_B64), false)
  assert.equal(state.targets[0].status, 'sent')
})

test('화면(고객등록 동의서 패널) — 발송 전 끝 4자리 재확인 · 결과불명 잠금/총무 확인 체크 · 상태 구분이 붙어 있다(소스 불변식)', async () => {
  const { readFile } = await import('node:fs/promises')
  const panel = await readFile(join(root, 'src/renderer/src/components/customer/KbRegistrationConsentPanel.tsx'), 'utf8')
  // 상태 문구 구분 + 결과불명 안내
  assert.ok(panel.includes('data-testid="kb-fax-status-guide"'))
  assert.ok(panel.includes('CLAIM_FAX_STAGE_LABEL.sent') && panel.includes('CLAIM_FAX_STAGE_LABEL.receipt'))
  assert.ok(panel.includes('CLAIM_FAX_STAGE_LABEL.insurer') && panel.includes('CLAIM_FAX_STAGE_LABEL.unknown'))
  // 발송 전 팩스번호 재확인 — 끝 4자리 입력칸과 재확인 전 발송 차단
  assert.ok(panel.includes('data-testid="kb-fax-confirm-last4"'))
  assert.ok(panel.includes('data-testid="kb-fax-confirm-send"'))
  assert.ok(panel.includes('faxConfirmLast4Matches(confirmLast4, fax)'))
  assert.ok(panel.includes('confirmFaxLast4'))
  assert.ok(!panel.includes('보내시겠어요?'), 'window.confirm 대신 화면 안의 재확인 단계(끝 4자리 입력)를 쓴다')
  // 결과불명 — 체크 전 재발송·PDF 대체 발송 버튼 잠금
  assert.ok(panel.includes('data-testid="kb-fax-unknown-block"'))
  assert.ok(panel.includes('data-testid="kb-fax-receipt-check"'))
  assert.ok(panel.includes('blocksResendUntilReceiptCheck'))
  assert.ok(panel.includes('markFaxReceiptConfirmed'))
  assert.ok(/disabled=\{!pdfFile \|\| Boolean\(busy\) \|\| !faxConfirmed \|\| blockedByUnknown\}/.test(panel), '솔라피 발송 버튼이 결과불명에 잠긴다')
  assert.ok(/disabled=\{!pdfFile \|\| Boolean\(busy\) \|\| blockedByUnknown\}/.test(panel), 'PDF 대체 발송 버튼이 결과불명에 잠긴다')
  // 결과불명 응답이면 접수 표시(markConsentFaxed)를 하지 않는다
  assert.ok(panel.includes('res.ok && !res.uncertain && insurerCount === 1'))
})
