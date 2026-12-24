/**
 * 엔팩스 팩스 대기열 워커(보험금 청구 · kind='claim') 단위 테스트.
 * 실행: node --test test/enfaxFaxQueueWorker.test.mjs
 *
 * 검증 범위:
 *  1) KB_FAX_MODE=none · solapi 면 대기열을 건드리지 않는다
 *  2) DRY_RUN=true — 선점·발송·상태변경 없이 미리보기 PDF만 out/ 에 저장
 *  3) 실전 — 원자적 선점 → Storage 다운로드 → enfaxSender 발송 → sent/failed 마감
 *  4) 실패 처리 — 다운로드 실패 · FAX 형식 오류 · 발송 실패 · 선점 오류
 *  5) 비밀번호·주민번호·OTP 는 로그와 result_note 에 남지 않는다
 *  6) sjClient 의 대기열 함수(rpc·Storage download) 연결
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const bundled = await build({
  stdin: {
    contents: `
      export * from './workers/kb-automation/src/enfaxQueueWorker.ts'
      export * from './workers/kb-automation/src/config.ts'
      export * from './workers/kb-automation/src/logger.ts'
      export * from './workers/kb-automation/src/enfaxSender.ts'
      export * from './workers/kb-automation/src/sjClient.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      name: 'stub-playwright',
      setup(b) {
        b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'playwright-stub', namespace: 'pwstub' }))
        b.onLoad({ filter: /.*/, namespace: 'pwstub' }, () => ({
          contents:
            'export const chromium = { launchPersistentContext: async () => { throw new Error("playwright stub: 브라우저 실행 안 함") } }; export default {}',
          loader: 'js'
        }))
      }
    },
    {
      name: 'stub-pdffill',
      setup(b) {
        b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'pdfFill-stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const fillPdf = async () => { throw new Error("stub fillPdf") }',
          loader: 'js'
        }))
      }
    }
  ]
})
const bundleDir = await mkdtemp(join(tmpdir(), 'sj-enfax-queue-worker-'))
const bundleFile = join(bundleDir, 'mod.mjs')
const { writeFile } = await import('node:fs/promises')
await writeFile(bundleFile, bundled.outputFiles[0].text, 'utf8')
const mod = await import(bundleFile)

const {
  runEnfaxClaimQueueOnce,
  enfaxQueueSkipReason,
  mapEnfaxQueueRow,
  buildClaimFaxOutFilename,
  buildClaimFaxSubject,
  sanitizeResultNote,
  createLogger,
  loadConfig,
  createSjClient
} = mod

const PASSWORD = 'enfax-pw-secret-77'
const RRN = '900101-1234567'

function makeCfg(over = {}) {
  return {
    dryRun: false,
    faxMode: 'enfax',
    enfax: {
      loginId: 'enfax-id',
      loginPassword: PASSWORD,
      senderNumber: '031-601-8448',
      chromeProfileDir: './.chrome-profile-enfax',
      confirmBeforeSend: true
    },
    outDir: join(bundleDir, `out-${Math.random().toString(16).slice(2)}`),
    logDir: join(bundleDir, `logs-${Math.random().toString(16).slice(2)}`),
    workerName: '사무실PC',
    browserChannel: 'chrome',
    headless: false,
    ...over
  }
}

const ITEM_ID = '11111111-1111-4111-8111-111111111111'

function makeItem(over = {}) {
  return {
    id: ITEM_ID,
    kind: 'claim',
    customerName: '홍길동',
    insurerName: '삼성화재',
    faxNumber: '0505-161-1166',
    filePath: 'u-1/enfax/a.pdf',
    fileName: '청구서류_홍길동_삼성화재_20261224.pdf',
    status: 'pending',
    requestedBy: 'u-1',
    claimedByWorker: null,
    resultNote: null,
    createdAt: '2026-12-24T07:00:00Z',
    updatedAt: null,
    sentAt: null,
    ...over
  }
}

function makeGateway({ pending = [], claims = [], files = {}, claimError = null, finishOk = true } = {}) {
  const calls = { listPending: [], claimNext: [], download: [], finish: [] }
  const claimQueue = [...claims]
  return {
    calls,
    async listPending(kind, limit) {
      calls.listPending.push([kind, limit])
      return pending.filter((i) => i.kind === kind).slice(0, limit)
    },
    async claimNext(kind, worker) {
      calls.claimNext.push([kind, worker])
      if (claimError) throw claimError
      return claimQueue.length ? claimQueue.shift() : null
    },
    async downloadFile(path) {
      calls.download.push(path)
      return files[path] ?? null
    },
    async finish(id, status, note) {
      calls.finish.push([id, status, note])
      return finishOk
    }
  }
}

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]) // %PDF-1.7

test('대기열 모드 가드 — KB_FAX_MODE=none · solapi 면 대기열을 건드리지 않는다', async () => {
  assert.equal(enfaxQueueSkipReason({ faxMode: 'enfax' }), null)
  assert.equal(enfaxQueueSkipReason({ faxMode: 'none' }), 'mode_none')
  assert.equal(enfaxQueueSkipReason({ faxMode: 'solapi' }), 'not_enfax')

  for (const [mode, expected] of [
    ['none', 'mode_none'],
    ['solapi', 'not_enfax']
  ]) {
    const gw = makeGateway({ claims: [makeItem()], pending: [makeItem()], files: { 'u-1/enfax/a.pdf': PDF_BYTES } })
    let sent = 0
    const logger = createLogger({ prefix: 'T' })
    const sum = await runEnfaxClaimQueueOnce({
      cfg: makeCfg({ faxMode: mode }),
      gateway: gw,
      logger,
      sendEnfax: async () => {
        sent += 1
        return { ok: true, detail: 'ok' }
      }
    })
    assert.equal(sum.skipped, expected)
    assert.equal(sum.claimed, 0)
    assert.equal(sum.dryRunPending, 0)
    assert.equal(gw.calls.listPending.length, 0, '대기열 조회도 하지 않는다')
    assert.equal(gw.calls.claimNext.length, 0)
    assert.equal(gw.calls.finish.length, 0)
    assert.equal(sent, 0)
  }
})

test('기본 안전 설정 — 저장소 기본값은 DRY_RUN=true · KB_FAX_MODE=none · ENFAX_CONFIRM_BEFORE_SEND=true', () => {
  const cfg = loadConfig({}, { baseDir: bundleDir })
  assert.equal(cfg.dryRun, true)
  assert.equal(cfg.faxMode, 'none')
  assert.equal(cfg.enfax.confirmBeforeSend, true)
})

test('DRY_RUN=true — 선점·발송·상태변경 없이 미리보기 PDF만 out/ 에 저장하고 고객 이름은 마스킹한다', async () => {
  const item = makeItem()
  const gw = makeGateway({ pending: [item], claims: [item], files: { 'u-1/enfax/a.pdf': PDF_BYTES } })
  const cfg = makeCfg({ dryRun: true })
  const logger = createLogger({ prefix: 'T' })
  let sent = 0
  const sum = await runEnfaxClaimQueueOnce({
    cfg,
    gateway: gw,
    logger,
    sendEnfax: async () => {
      sent += 1
      return { ok: true, detail: 'ok' }
    }
  })
  assert.equal(sum.dryRun, true)
  assert.equal(sum.skipped, undefined)
  assert.equal(sum.dryRunPending, 1)
  assert.equal(sum.claimed, 0)
  assert.equal(sent, 0, 'DRY_RUN 에서는 엔팩스로 보내지 않는다')
  assert.equal(gw.calls.claimNext.length, 0, 'DRY_RUN 에서는 선점하지 않는다')
  assert.equal(gw.calls.finish.length, 0, 'DRY_RUN 에서는 상태를 바꾸지 않는다')
  assert.deepEqual(gw.calls.listPending[0], ['claim', 5])
  assert.deepEqual(gw.calls.download, ['u-1/enfax/a.pdf'])
  assert.equal(sum.items[0].outcome, 'dry_run')
  assert.match(sum.items[0].faxNumber, /^05051611166$/)

  const saved = sum.items.map((it) => it.id)
  assert.equal(saved.length, 1)
  // out/ 에 _DRYRUN 파일이 생겼고 내용이 내려받은 PDF 와 같다
  const { readdirSync } = await import('node:fs')
  const files = readdirSync(cfg.outDir)
  assert.equal(files.length, 1)
  assert.match(files[0], /^삼성화재보험금청구서_홍길동_.*_DRYRUN\.pdf$/)
  assert.deepEqual(new Uint8Array(readFileSync(join(cfg.outDir, files[0]))), PDF_BYTES)

  const logs = logger.lines.join('\n')
  assert.match(logs, /\[DRY_RUN\]/)
  assert.match(logs, /\[청구 팩스 대기열\] 삼성화재 → 05051611166 · 홍\*동/, '로그의 고객 이름은 마스킹한다')
})

test('실전 성공 — 원자적 선점 → Storage 다운로드 → enfaxSender 발송 → sent 마감 + sent_at 은 서버가 정한다', async () => {
  const item = makeItem()
  const gw = makeGateway({ claims: [item], files: { 'u-1/enfax/a.pdf': PDF_BYTES } })
  const cfg = makeCfg()
  const logger = createLogger({ prefix: 'T' })
  const sentArgs = []
  const sum = await runEnfaxClaimQueueOnce({
    cfg,
    gateway: gw,
    logger,
    now: () => new Date(2026, 11, 24, 17, 0, 1),
    sendEnfax: async (args) => {
      sentArgs.push(args)
      return { ok: true, detail: '발송 완료 안내: 정상 접수', via: 'manual' }
    }
  })
  assert.equal(sum.claimed, 1)
  assert.equal(sum.sent, 1)
  assert.equal(sum.failed, 0)
  assert.equal(sum.error, undefined)
  assert.deepEqual(gw.calls.claimNext[0], ['claim', '사무실PC'], 'kind=claim 만 선점한다')
  assert.equal(gw.calls.claimNext.length, 2, '선점 결과가 없으면 멈춘다')

  assert.equal(sentArgs.length, 1)
  const a = sentArgs[0]
  assert.equal(a.receiverNumber, '05051611166', '하이픈을 뺀 숫자만 엔팩스로 넘긴다')
  assert.equal(a.receiverName, '삼성화재')
  assert.equal(a.subject, '삼성화재 보험금청구서')
  assert.equal(a.title, a.subject)
  assert.equal(a.config, cfg.enfax, '설정(사람 확인 게이트 포함)을 그대로 넘긴다')
  assert.equal(a.config.confirmBeforeSend, true)
  assert.equal(a.logDir, cfg.logDir)
  assert.ok(a.pdfPath.startsWith(cfg.outDir), 'out/ 에 저장한 PDF 를 첨부한다')
  assert.match(a.pdfPath, /삼성화재보험금청구서_홍길동_20261224_170001\.pdf$/)
  assert.deepEqual(new Uint8Array(readFileSync(a.pdfPath)), PDF_BYTES)

  assert.equal(gw.calls.finish.length, 1)
  const [fid, fstatus, fnote] = gw.calls.finish[0]
  assert.equal(fid, ITEM_ID)
  assert.equal(fstatus, 'sent')
  assert.match(fnote, /발송 완료/)
  assert.ok(fnote.length <= 300)

  const logs = logger.lines.join('\n')
  assert.match(logs, /엔팩스 발송 완료 — 삼성화재 → 05051611166/)
  assert.match(logs, /\[청구 팩스 삼성화재 · 홍\*동 · 11111111…\]/, '로그의 고객 이름은 마스킹한다')
  assert.ok(!logs.includes(PASSWORD))
})

test('실전 실패 — 발송 실패 · PDF 없음 · FAX 형식 오류는 sendEnfax 를 막고 failed 로 마감한다', async () => {
  // 1) 엔팩스 발송 실패
  {
    const item = makeItem()
    const gw = makeGateway({ claims: [item], files: { 'u-1/enfax/a.pdf': PDF_BYTES } })
    const logger = createLogger({ prefix: 'T' })
    const sum = await runEnfaxClaimQueueOnce({
      cfg: makeCfg(),
      gateway: gw,
      logger,
      sendEnfax: async () => ({ ok: false, detail: '수신 팩스번호 오류로 발송하지 못했습니다.' })
    })
    assert.equal(sum.claimed, 1)
    assert.equal(sum.sent, 0)
    assert.equal(sum.failed, 1)
    assert.equal(gw.calls.finish[0][1], 'failed')
    assert.match(gw.calls.finish[0][2], /수신 팩스번호 오류/)
    assert.match(logger.lines.join('\n'), /엔팩스 발송 실패/)
  }

  // 2) Storage 에서 PDF 를 내려받지 못함 → 발송 시도 자체를 안 한다
  {
    const item = makeItem()
    const gw = makeGateway({ claims: [item], files: {} })
    let sent = 0
    const sum = await runEnfaxClaimQueueOnce({
      cfg: makeCfg(),
      gateway: gw,
      logger: createLogger({ prefix: 'T' }),
      sendEnfax: async () => {
        sent += 1
        return { ok: true, detail: 'ok' }
      }
    })
    assert.equal(sent, 0, 'PDF 가 없으면 엔팩스로 보내지 않는다')
    assert.equal(sum.failed, 1)
    assert.equal(gw.calls.finish[0][1], 'failed')
    assert.match(gw.calls.finish[0][2], /내려받지 못했습니다/)
  }

  // 3) FAX 번호가 8자리 미만 → 발송하지 않고 failed
  {
    const item = makeItem({ faxNumber: '1234' })
    const gw = makeGateway({ claims: [item], files: { 'u-1/enfax/a.pdf': PDF_BYTES } })
    let sent = 0
    const sum = await runEnfaxClaimQueueOnce({
      cfg: makeCfg(),
      gateway: gw,
      logger: createLogger({ prefix: 'T' }),
      sendEnfax: async () => {
        sent += 1
        return { ok: true, detail: 'ok' }
      }
    })
    assert.equal(sent, 0)
    assert.equal(sum.failed, 1)
    assert.equal(gw.calls.finish[0][1], 'failed')
    assert.match(gw.calls.finish[0][2], /FAX 번호/)
  }
})

test('실패해도 다음 대기 건은 계속 처리하고, 선점 권한 오류는 error 로 남기고 멈춘다', async () => {
  // 첫 건 실패 → 다음 건 성공
  {
    const a = makeItem({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
    const b = makeItem({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', insurerName: 'DB손해보험', faxNumber: '05051814862' })
    const gw = makeGateway({
      claims: [a, b],
      files: { 'u-1/enfax/a.pdf': PDF_BYTES, 'u-1/enfax/b.pdf': PDF_BYTES }
    })
    let n = 0
    const sum = await runEnfaxClaimQueueOnce({
      cfg: makeCfg(),
      gateway: gw,
      logger: createLogger({ prefix: 'T' }),
      sendEnfax: async () => {
        n += 1
        return n === 1 ? { ok: false, detail: '통화중' } : { ok: true, detail: '발송 완료' }
      }
    })
    assert.equal(sum.claimed, 2)
    assert.equal(sum.sent, 1)
    assert.equal(sum.failed, 1)
    assert.deepEqual(
      gw.calls.finish.map((f) => [f[0].slice(0, 1), f[1]]),
      [['a', 'failed'], ['b', 'sent']]
    )
  }

  // claimNext 가 권한 오류를 던짐 → 예외를 삼키고 error 에 남긴다
  {
    const gw = makeGateway({
      claimError: new Error('이 SJ 계정은 엔팩스 대기열을 가져갈 권한이 없습니다(대표·관리자·총무 계정 필요)')
    })
    const logger = createLogger({ prefix: 'T' })
    const sum = await runEnfaxClaimQueueOnce({
      cfg: makeCfg(),
      gateway: gw,
      logger,
      sendEnfax: async () => ({ ok: true, detail: 'ok' })
    })
    assert.equal(sum.claimed, 0)
    assert.match(sum.error, /권한이 없습니다/)
    assert.match(logger.lines.join('\n'), /선점 실패/)
  }
})

test('한 번에 maxItems 까지만 처리한다 (감시 루프가 오래 막히지 않게)', async () => {
  const items = [1, 2, 3].map((n) =>
    makeItem({ id: `${String(n).repeat(8)}-1111-4111-8111-111111111111`, filePath: `u-1/enfax/${n}.pdf` })
  )
  const gw = makeGateway({
    claims: items,
    files: { 'u-1/enfax/1.pdf': PDF_BYTES, 'u-1/enfax/2.pdf': PDF_BYTES, 'u-1/enfax/3.pdf': PDF_BYTES }
  })
  const sum = await runEnfaxClaimQueueOnce({
    cfg: makeCfg(),
    gateway: gw,
    logger: createLogger({ prefix: 'T' }),
    maxItems: 2,
    sendEnfax: async () => ({ ok: true, detail: '발송 완료' })
  })
  assert.equal(sum.claimed, 2)
  assert.equal(gw.calls.claimNext.length, 2)
  assert.equal(sum.sent, 2)
})

test('비밀번호 · 주민번호 · OTP 는 로그와 result_note(화면·DB)에 남지 않는다', async () => {
  const item = makeItem()
  const gw = makeGateway({ claims: [item], files: { 'u-1/enfax/a.pdf': PDF_BYTES } })
  const logger = createLogger({ prefix: 'T' })
  const detail = `로그인 실패: 비밀번호 ${PASSWORD} / 고객 ${RRN} / OTP: 654321 / 엔팩스 id enfax-id`
  const sum = await runEnfaxClaimQueueOnce({
    cfg: makeCfg(),
    gateway: gw,
    logger,
    sendEnfax: async () => ({ ok: false, detail })
  })
  assert.equal(sum.failed, 1)
  const note = gw.calls.finish[0][2]
  const logs = logger.lines.join('\n')
  for (const text of [note, logs]) {
    assert.ok(!text.includes(PASSWORD), '비밀번호 원문이 남으면 안 된다')
    assert.ok(!text.includes(RRN), '주민번호 원문이 남으면 안 된다')
    assert.ok(!text.includes('654321'), 'OTP 원문이 남으면 안 된다')
  }
  assert.match(note, /\[비밀값\]|\[비밀번호\]/)
  assert.match(note, /\[주민번호\]/)
  assert.match(note, /\[OTP\]/)
  assert.ok(note.length <= 300, 'result_note 는 300자 이하로 자른다')
})

test('결과 메모 정리 — 줄바꿈·긴 문장·비밀값 치환', () => {
  const out = sanitizeResultNote('첫 줄\n둘째 줄   비번 abc12345 ' + '가'.repeat(500), ['abc12345'])
  assert.ok(out.length <= 300)
  assert.ok(!out.includes('\n'))
  assert.ok(!out.includes('abc12345'))
  assert.match(out, /\[비밀번호\]|\[비밀값\]/)
  assert.equal(sanitizeResultNote(null), '')
  assert.equal(sanitizeResultNote(undefined), '')
})

test('순수 함수 — 행 매핑 · out 파일명 · 문서 제목(30자 제한)', () => {
  const row = mapEnfaxQueueRow({
    id: 'row-1',
    kind: 'claim',
    customer_name: '홍길동',
    insurer_name: '삼성화재',
    fax_number: '05051611166',
    file_path: 'u-1/enfax/a.pdf',
    file_name: '청구서류.pdf',
    status: 'pending',
    requested_by: 'u-1',
    claimed_by_worker: null,
    result_note: null,
    created_at: '2026-12-24T07:00:00Z',
    updated_at: '2026-12-24T07:00:00Z',
    sent_at: null
  })
  assert.equal(row.id, 'row-1')
  assert.equal(row.kind, 'claim')
  assert.equal(row.customerName, '홍길동')
  assert.equal(row.insurerName, '삼성화재')
  assert.equal(row.faxNumber, '05051611166')
  assert.equal(row.filePath, 'u-1/enfax/a.pdf')
  assert.equal(row.status, 'pending')

  const fn = buildClaimFaxOutFilename({ insurerName: 'DB손해보험', customerName: '김/철:수' }, new Date(2026, 0, 2, 3, 4, 5))
  assert.equal(fn, 'DB손해보험보험금청구서_김철수_20260102_030405.pdf')
  assert.match(buildClaimFaxOutFilename({ insurerName: '삼성화재', customerName: null }, new Date(2026, 0, 2), true), /_고객_.*_DRYRUN\.pdf$/)

  const long = buildClaimFaxSubject('아주아주아주아주아주아주아주아주긴보험사회사이름')
  assert.ok(long.length <= 30)
  assert.equal(buildClaimFaxSubject('삼성화재'), '삼성화재 보험금청구서')
  assert.equal(buildClaimFaxSubject(''), '보험사 보험금청구서')
})

test('sjClient 대기열 연결 — rpc 선점/마감 · Storage download · 권한 오류 안내', async () => {
  const rpcCalls = []
  const downloads = []
  const row = {
    id: ITEM_ID,
    kind: 'claim',
    customer_name: '홍길동',
    insurer_name: '삼성화재',
    fax_number: '05051611166',
    file_path: 'u-1/enfax/a.pdf',
    file_name: null,
    status: 'processing',
    requested_by: 'u-1',
    claimed_by_worker: '사무실PC',
    result_note: null,
    created_at: '2026-12-24T07:00:00Z',
    updated_at: '2026-12-24T07:00:00Z',
    sent_at: null
  }
  const client = {
    rpc: async (fn, args) => {
      rpcCalls.push([fn, args])
      if (fn === 'enfax_fax_queue_claim') return { data: [row], error: null }
      if (fn === 'enfax_fax_queue_finish') return { data: [{ id: args.p_id }], error: null }
      return { data: null, error: { message: 'unknown' } }
    },
    storage: {
      from: (bucket) => ({
        upload: async () => ({}),
        download: async (path) => {
          downloads.push([bucket, path])
          if (path === 'bad.pdf') return { data: null, error: { message: 'not found' } }
          return { data: new Blob([PDF_BYTES], { type: 'application/pdf' }), error: null }
        }
      })
    },
    from: () => {
      throw new Error('이 테스트에서는 from 을 쓰지 않는다')
    }
  }
  const sj = createSjClient({ client, dryRun: false, staffId: 'u-1', functionsUrl: 'http://x', anonKey: 'k' })

  const claimed = await sj.claimEnfaxQueue('claim', '사무실PC')
  assert.equal(claimed.id, ITEM_ID)
  assert.equal(claimed.status, 'processing')
  assert.deepEqual(rpcCalls[0], ['enfax_fax_queue_claim', { p_kind: 'claim', p_worker: '사무실PC' }])

  const bytes = await sj.downloadEnfaxQueueFile('u-1/enfax/a.pdf')
  assert.deepEqual(bytes, PDF_BYTES)
  assert.deepEqual(downloads[0], ['claim-fax', 'u-1/enfax/a.pdf'])
  assert.equal(await sj.downloadEnfaxQueueFile('bad.pdf'), null)
  assert.equal(await sj.downloadEnfaxQueueFile(''), null)

  assert.equal(await sj.finishEnfaxQueue(ITEM_ID, 'sent', '엔팩스 발송 완료'), true)
  assert.deepEqual(rpcCalls[1], [
    'enfax_fax_queue_finish',
    { p_id: ITEM_ID, p_status: 'sent', p_result_note: '엔팩스 발송 완료' }
  ])

  // 결과가 없으면 false (이미 처리된 행)
  const sjDone = createSjClient({
    client: { ...client, rpc: async () => ({ data: [], error: null }) },
    dryRun: false,
    functionsUrl: 'http://x',
    anonKey: 'k'
  })
  assert.equal(await sjDone.claimEnfaxQueue('claim', 'PC'), null)
  assert.equal(await sjDone.finishEnfaxQueue(ITEM_ID, 'sent', 'x'), false)

  // 권한 오류(42501)는 안내 문구로 바꾼다 — 선점은 재직 직원이면 자기 요청만, 마감은 요청자 본인 또는 대표·관리자·총무
  const sjForbidden = createSjClient({
    client: { ...client, rpc: async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }) },
    dryRun: false,
    staffId: 'u-1',
    functionsUrl: 'http://x',
    anonKey: 'k'
  })
  await assert.rejects(() => sjForbidden.claimEnfaxQueue('claim', 'PC'), /재직 직원 계정으로 로그인 필요/)
  await assert.rejects(() => sjForbidden.finishEnfaxQueue(ITEM_ID, 'sent', 'x'), /요청한 본인 또는 대표·관리자·총무 계정 필요/)
})

test('sjClient 대기열 — pending 목록 조회(listPendingEnfaxQueue)는 kind·status 로 걸러 최신 서버 행을 매핑한다', async () => {
  const calls = []
  const chain = {
    select: (...a) => (calls.push(['select', ...a]), chain),
    eq: (...a) => (calls.push(['eq', ...a]), chain),
    order: (...a) => (calls.push(['order', ...a]), chain),
    limit: (...a) => {
      calls.push(['limit', ...a])
      return Promise.resolve({
        data: [
          {
            id: ITEM_ID,
            kind: 'claim',
            customer_name: '홍길동',
            insurer_name: '삼성화재',
            fax_number: '05051611166',
            file_path: 'u-1/enfax/a.pdf',
            file_name: null,
            status: 'pending',
            requested_by: 'u-1',
            claimed_by_worker: null,
            result_note: null,
            created_at: '2026-12-24T07:00:00Z',
            updated_at: '2026-12-24T07:00:00Z',
            sent_at: null
          }
        ],
        error: null
      })
    }
  }
  const client = {
    from: (t) => (calls.push(['from', t]), chain),
    storage: { from: () => ({ upload: async () => ({}) }) }
  }
  const sj = createSjClient({ client, dryRun: true, staffId: 'u-1', functionsUrl: 'http://x', anonKey: 'k' })
  const rows = await sj.listPendingEnfaxQueue('claim', 50)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, ITEM_ID)
  assert.deepEqual(calls[0], ['from', 'enfax_fax_queue'])
  assert.deepEqual(calls[1], ['select', '*'])
  assert.deepEqual(calls[2], ['eq', 'kind', 'claim'])
  assert.deepEqual(calls[3], ['eq', 'status', 'pending'])
  assert.deepEqual(calls[4], ['eq', 'requested_by', 'u-1'], '미리보기 목록도 본인 요청만')
  assert.deepEqual(calls[6], ['limit', 20], 'limit 은 최대 20으로 제한')
  // staffId 없이 조회하면 거부(남의 요청 PDF 를 내려받지 않게)
  const noStaff = createSjClient({ client, dryRun: true, functionsUrl: 'http://x', anonKey: 'k' })
  await assert.rejects(() => noStaff.listPendingEnfaxQueue('claim', 5), /직원 ID\(staff_id\)/)
})

test('저장소 기본값 파일 — .env.example 은 DRY_RUN=true · KB_FAX_MODE=none · ENFAX_CONFIRM_BEFORE_SEND=true 그대로다', () => {
  const envExample = readFileSync(resolve(root, 'workers/kb-automation/.env.example'), 'utf8')
  assert.match(envExample, /^DRY_RUN=true$/m)
  assert.match(envExample, /^KB_FAX_MODE=none$/m)
  assert.match(envExample, /^ENFAX_CONFIRM_BEFORE_SEND=true$/m)
  assert.ok(existsSync(resolve(root, 'workers/kb-automation/insurers.config.example.json')))
})
