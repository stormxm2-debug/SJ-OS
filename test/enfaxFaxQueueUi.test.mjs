/**
 * ③ 보험금 청구 Step 4 — 엔팩스로 보내기 2택 UI · 대기열 서비스 단위 테스트.
 * 실행: node --test test/enfaxFaxQueueUi.test.mjs
 *
 * 검증 범위:
 *  1) 2택 UI — [모바일팩스용 PDF 저장] 유지 + [📠 엔팩스로 보내기] 추가 (모바일에서 두 버튼이 2열로 붙는다)
 *  2) FAX 미확인 보험사는 [엔팩스로 보내기] 비활성 + "FAX 미확인 — PDF 저장을 이용해 주세요" 안내
 *  3) 대기열 등록 — PDF Storage 업로드(claim-fax/{uid}/enfax/…) → enfax_fax_queue(kind='claim', 공식 fax, pending)
 *  4) 상태 배지 문구 — 대기 중 → PC 발송 중 → 발송 완료 / 발송 실패
 *  5) 솔라피 유료 팩스 UI 는 계속 OFF (PAID_FAX_UI_ENABLED = false)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const entry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ClaimExportCard from './src/renderer/src/components/insurance-claim/ClaimExportCard'
import * as ws from './src/renderer/src/services/insurance-claim/claimWorkspaceStore'
import * as svc from './src/renderer/src/services/insurance-claim/enfaxFaxQueueService'
export { h, renderToStaticMarkup, ClaimExportCard, ws, svc }
`

const output = await build({
  stdin: { contents: entry, loader: 'tsx', resolveDir: root },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  tsconfig: 'tsconfig.web.json',
  jsx: 'automatic',
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"production"' },
  alias: { '@renderer': resolve(root, 'src/renderer/src'), '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      // Supabase 클라이언트는 테스트용 가짜 객체(globalThis.__SJ_FAKE_CLIENT__)로 바꾼다.
      name: 'stub-supabase-client',
      setup(b) {
        b.onResolve({ filter: /commercial\/supabaseClient$/ }, () => ({ path: 'supabase-client-stub', namespace: 'sbx' }))
        b.onLoad({ filter: /.*/, namespace: 'sbx' }, () => ({
          contents: `
            export async function initSupabaseClient() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseClient() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseClientOrNull() { return globalThis.__SJ_FAKE_CLIENT__ ?? null }
            export function getSupabaseAnonKey() { return 'anon' }
            export function getFunctionsBaseUrl() { return '' }
            export function getSupabaseConfigStatus() { return { isConfigured: Boolean(globalThis.__SJ_FAKE_CLIENT__) } }
          `,
          loader: 'js'
        }))
      }
    },
    {
      // 브라우저용 pdfFill(글꼴 ?url·지연 로드)은 이 테스트에서 쓰지 않는다.
      name: 'stub-browser-assets',
      setup(b) {
        b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'pdffill-stub', namespace: 'stub' }))
        b.onResolve({ filter: /\.ttf\?url$/ }, () => ({ path: 'ttf-stub', namespace: 'stub' }))
        b.onResolve({ filter: /\.(png|jpg|jpeg|svg)\?url$/ }, () => ({ path: 'img-stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents:
            'export const fillPdf = async () => { throw new Error("stub fillPdf") }; export const mergePdfs = async () => new Uint8Array(); export default "";',
          loader: 'js'
        }))
      }
    }
  ]
})

const bundleDir = await mkdtemp(join(tmpdir(), 'sj-enfax-queue-ui-'))
const bundleFile = join(bundleDir, 'mod.cjs')
await writeFile(bundleFile, output.outputFiles[0].text, 'utf8')
const mod = createRequire(import.meta.url)(bundleFile)
const { h, renderToStaticMarkup, ClaimExportCard, ws, svc } = mod

const VERIFIED_FAX_LIST = [
  { id: 'fax-1', insurer: '삼성화재', fax: '0505-161-1166', label: '장기보험 개인보험 접수', updatedAt: '2026-12-23' }
]

const PDF_FILE = () => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], '진단서.pdf', { type: 'application/pdf' })

function renderCard({ selected, faxList = VERIFIED_FAX_LIST, files = [], insuredName = '홍길동' } = {}) {
  ws.resetClaimWorkspace()
  ws.patchClaimBasicInfo({ insuredName })
  if (files.length > 0) ws.addClaimAttachedFiles(files)
  ws.setClaimSelectedInsurers(selected, selected[0] ?? '')
  return renderToStaticMarkup(
    h(ClaimExportCard, {
      forms: [],
      faxList,
      canManageForms: false,
      formBusy: false,
      onOpenForm: () => undefined
    })
  )
}

/** HTML 에서 라벨이 text 인 <button …> 시작 태그를 찾는다(제목·설명 문구가 아니라 버튼 본문 끝 `text</button>` 기준). */
function buttonTagBefore(html, text) {
  let idx = html.indexOf(`${text}</button>`)
  if (idx < 0) idx = html.indexOf(text)
  assert.ok(idx >= 0, `버튼 "${text}" 이 렌더되어야 한다`)
  const start = html.lastIndexOf('<button', idx)
  assert.ok(start >= 0)
  return html.slice(start, html.indexOf('>', start) + 1)
}

test('2택 UI — [모바일팩스용 PDF 저장] 그대로 + [📠 엔팩스로 보내기] 활성 (공식 FAX 확인 보험사)', () => {
  const html = renderCard({ selected: ['삼성화재'], files: [PDF_FILE()] })
  const pdfTag = buttonTagBefore(html, '모바일팩스용 PDF 저장')
  const enfaxTag = buttonTagBefore(html, '엔팩스로 보내기')

  assert.ok(!/\sdisabled(=|\s|>)/.test(pdfTag), 'PDF 저장 버튼은 첨부 서류가 있으면 활성')
  assert.match(pdfTag, /bg-\[#2272eb\]/, 'PDF 저장은 기존 파란 기본 버튼 그대로')

  assert.ok(!/\sdisabled(=|\s|>)/.test(enfaxTag), '공식 FAX 가 있으면 엔팩스로 보내기가 활성')
  assert.match(enfaxTag, /border-\[#2272eb\]/, '엔팩스 버튼은 선택형(테두리) 버튼')
  assert.match(enfaxTag, /삼성화재 공식 FAX 0505-161-1166/, 'title 에 수신 팩스번호 안내')
  assert.ok(html.includes('📠'), '📠 라벨')
  assert.ok(html.includes('flex-1 basis-[calc(50%-0.25rem)]'), '390px 에서 두 버튼이 2열로 나뉜다')
  assert.ok(!html.includes('data-enfax-unverified'), 'FAX 확인 보험사는 미확인 안내가 없다')
  assert.ok(!html.includes('FAX 미확인'), 'FAX 확인 보험사는 미확인 안내가 없다')
})

test('FAX 미확인 보험사 — [엔팩스로 보내기] 비활성 + "FAX 미확인 — PDF 저장을 이용해 주세요" 안내 (PDF 저장은 가능)', () => {
  // 삼성생명: 고정 청구 FAX 없음(가상팩스 발급) 보험사 — faxList 에 없다
  const html = renderCard({ selected: ['삼성생명'], files: [PDF_FILE()] })
  const pdfTag = buttonTagBefore(html, '모바일팩스용 PDF 저장')
  const enfaxTag = buttonTagBefore(html, '엔팩스로 보내기')

  assert.ok(!/\sdisabled(=|\s|>)/.test(pdfTag), 'PDF 저장은 그대로 가능')
  assert.match(enfaxTag, /disabled=""|disabled\s/, 'FAX 미확인이면 엔팩스 버튼은 비활성')
  assert.match(enfaxTag, /aria-disabled="true"/)
  assert.match(enfaxTag, /cursor-not-allowed/)
  assert.ok(html.includes('data-enfax-unverified="삼성생명"'))
  assert.ok(html.includes('FAX 미확인 — PDF 저장을 이용해 주세요'))
})

test('서류가 없어 PDF 저장 자체가 불가하면 엔팩스 버튼도 비활성', () => {
  const html = renderCard({ selected: ['삼성화재'], files: [], insuredName: '' })
  const enfaxTag = buttonTagBefore(html, '엔팩스로 보내기')
  assert.match(enfaxTag, /disabled=""|disabled\s/)
})

test('솔라피 유료 팩스 UI 는 계속 OFF — PAID_FAX_UI_ENABLED=false 이고 화면에 유료 팩스 버튼이 없다', async () => {
  assert.equal(svc.PAID_FAX_UI_ENABLED, false)
  const html = renderCard({ selected: ['삼성화재'], files: [PDF_FILE()] })
  for (const word of ['솔라피', '자동팩스', '유료 팩스', 'send-claim-fax']) {
    assert.ok(!html.includes(word), `화면에 "${word}" 가 없어야 한다`)
  }
  const cardSrc = await readFile(resolve(root, 'src/renderer/src/components/insurance-claim/ClaimExportCard.tsx'), 'utf8')
  assert.ok(!cardSrc.includes('createAndSendFax'), 'ClaimExportCard 는 솔라피 유료 팩스를 호출하지 않는다')
  assert.ok(!cardSrc.includes('.from(\'claim_fax_submissions\')'))
  assert.match(cardSrc, /PAID_FAX_UI_ENABLED=false/, '주석으로 유료 팩스 OFF 상태를 남긴다')
})

test('상태 배지 문구 — 대기 중 → PC 발송 중 → 발송 완료 / 발송 실패', () => {
  assert.equal(svc.enfaxStatusDisplay('pending').label, '대기 중')
  assert.equal(svc.enfaxStatusDisplay('processing').label, 'PC 발송 중')
  assert.equal(svc.enfaxStatusDisplay('sent').label, '발송 완료')
  assert.equal(svc.enfaxStatusDisplay('failed').label, '발송 실패')
  assert.equal(svc.enfaxStatusDisplay('canceled').label, '요청 취소')
  assert.equal(svc.enfaxStatusDisplay('failed').tone, 'fail')
  assert.equal(svc.enfaxStatusDisplay('sent').tone, 'ok')
  assert.ok(svc.enfaxStatusDisplay('pending').hint)
  assert.equal(svc.isEnfaxStatusPending('pending'), true)
  assert.equal(svc.isEnfaxStatusPending('processing'), true)
  assert.equal(svc.isEnfaxStatusPending('sent'), false)
  assert.equal(svc.isEnfaxStatusPending('failed'), false)
})

test('팩스번호 정규화 · 검증 — 숫자 8~15자리만 공식 확인으로 본다', () => {
  assert.equal(svc.normalizeEnfaxFaxNumber('0505-161-1166'), '05051611166')
  assert.equal(svc.isVerifiedEnfaxFax('0505-161-1166'), true)
  assert.equal(svc.isVerifiedEnfaxFax('05051611166'), true)
  assert.equal(svc.isVerifiedEnfaxFax('1234'), false)
  assert.equal(svc.isVerifiedEnfaxFax('0505-ABC'), false)
  assert.equal(svc.isVerifiedEnfaxFax(''), false)
  assert.equal(svc.isVerifiedEnfaxFax(null), false)
  assert.equal(svc.isVerifiedEnfaxFax(undefined), false)
  assert.equal(svc.isVerifiedEnfaxFax('1234567890123456'), false, '16자리 이상은 거절')
  assert.equal(svc.ENFAX_FAX_UNVERIFIED_NOTE, 'FAX 미확인 — PDF 저장을 이용해 주세요')
})

test('대기열 행 · Storage 경로 — kind=claim, 숫자만 남긴 fax, status/requested_by 는 넣지 않는다(서버 기본값)', () => {
  const row = svc.buildEnfaxQueueRow({
    insurerName: ' 삼성화재 ',
    faxNumber: '0505-161-1166',
    filePath: 'u-1/enfax/abc.pdf',
    fileName: '청구서류_홍길동_삼성화재_20261224.pdf',
    customerName: ''
  })
  assert.deepEqual(row, {
    kind: 'claim',
    customer_name: null,
    insurer_name: '삼성화재',
    fax_number: '05051611166',
    file_path: 'u-1/enfax/abc.pdf',
    file_name: '청구서류_홍길동_삼성화재_20261224.pdf'
  })
  assert.ok(!('status' in row), 'status 는 서버 기본값(pending)')
  assert.ok(!('requested_by' in row), 'requested_by 는 서버 기본값(auth.uid())')
  assert.equal(svc.buildEnfaxStoragePath('u-1', 'abc'), 'u-1/enfax/abc.pdf')
})

function fakeSupabase({ userId = 'u-1', insertResult = null, insertError = null } = {}) {
  const calls = { uploads: [], removes: [], inserts: [], tables: [] }
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: userId } } } }) },
    storage: {
      from: (bucket) => ({
        upload: async (path, body, opts) => {
          calls.uploads.push({ bucket, path, size: body?.byteLength ?? body?.length ?? 0, contentType: opts?.contentType, upsert: opts?.upsert })
          return {}
        },
        remove: async (paths) => {
          calls.removes.push(paths)
          return {}
        }
      })
    },
    from: (table) => {
      calls.tables.push(table)
      return {
        insert: (row) => {
          calls.inserts.push({ table, row })
          return {
            select: () => ({
              single: async () =>
                insertError ? { data: null, error: insertError } : { data: insertResult ?? { id: 'row-1', status: 'pending' }, error: null }
            })
          }
        }
      }
    }
  }
  return { client, calls }
}

test('enqueueEnfaxClaim — PDF 를 claim-fax/{uid}/enfax/ 에 올리고 enfax_fax_queue 에 pending 으로 등록한다', async () => {
  const { client, calls } = fakeSupabase()
  globalThis.__SJ_FAKE_CLIENT__ = client
  try {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
    const res = await svc.enqueueEnfaxClaim({
      insurerName: '삼성화재',
      faxNumber: '0505-161-1166',
      customerName: '홍길동',
      fileName: '청구서류_홍길동_삼성화재_20261224.pdf',
      bytes
    })
    assert.equal(res.ok, true)
    assert.equal(res.id, 'row-1')
    assert.equal(res.status, 'pending')

    assert.equal(calls.uploads.length, 1)
    const up = calls.uploads[0]
    assert.equal(up.bucket, 'claim-fax')
    assert.match(up.path, /^u-1\/enfax\/[^/]+\.pdf$/, '첫 폴더는 auth.uid() 여야 Storage RLS 를 통과한다')
    assert.equal(up.contentType, 'application/pdf')
    assert.equal(up.upsert, false)
    assert.equal(up.size, bytes.byteLength)

    assert.deepEqual(calls.tables, ['enfax_fax_queue'])
    const row = calls.inserts[0].row
    assert.equal(row.kind, 'claim')
    assert.equal(row.insurer_name, '삼성화재')
    assert.equal(row.fax_number, '05051611166')
    assert.equal(row.customer_name, '홍길동')
    assert.equal(row.file_path, up.path)
    assert.equal(row.file_name, '청구서류_홍길동_삼성화재_20261224.pdf')
    assert.ok(!('status' in row))
  } finally {
    delete globalThis.__SJ_FAKE_CLIENT__
  }
})

test('enqueueEnfaxClaim — FAX 미확인 번호는 서버를 부르지도 않고 거절한다', async () => {
  const { client, calls } = fakeSupabase()
  globalThis.__SJ_FAKE_CLIENT__ = client
  try {
    const res = await svc.enqueueEnfaxClaim({
      insurerName: '삼성생명',
      faxNumber: '',
      customerName: '홍길동',
      fileName: 'x.pdf',
      bytes: new Uint8Array([1, 2, 3])
    })
    assert.equal(res.ok, false)
    assert.equal(res.error, 'FAX 미확인 — PDF 저장을 이용해 주세요')
    assert.equal(calls.uploads.length, 0)
    assert.equal(calls.inserts.length, 0)
  } finally {
    delete globalThis.__SJ_FAKE_CLIENT__
  }
})

test('enqueueEnfaxClaim — 행 저장 실패 시 올린 PDF 를 지우고, 테이블 미설치(42P01)는 SQL 안내를 돌려준다', async () => {
  const { client, calls } = fakeSupabase({ insertError: { code: '42P01', message: 'relation "public.enfax_fax_queue" does not exist' } })
  globalThis.__SJ_FAKE_CLIENT__ = client
  try {
    const res = await svc.enqueueEnfaxClaim({
      insurerName: '삼성화재',
      faxNumber: '05051611166',
      customerName: '홍길동',
      fileName: 'x.pdf',
      bytes: new Uint8Array([1, 2, 3])
    })
    assert.equal(res.ok, false)
    assert.match(res.error, /20261224_enfax_fax_queue\.sql/)
    assert.equal(calls.uploads.length, 1)
    assert.equal(calls.removes.length, 1, '고아 PDF 를 지운다')
    assert.deepEqual(calls.removes[0], [calls.uploads[0].path])
  } finally {
    delete globalThis.__SJ_FAKE_CLIENT__
  }
})

test('enqueueEnfaxClaim — 로그인 세션이 없으면 거절한다', async () => {
  globalThis.__SJ_FAKE_CLIENT__ = null
  const res = await svc.enqueueEnfaxClaim({
    insurerName: '삼성화재',
    faxNumber: '05051611166',
    bytes: new Uint8Array([1])
  })
  assert.equal(res.ok, false)
  assert.match(res.error, /서버 연결/)
  const { client } = fakeSupabase({ userId: '' })
  client.auth.getSession = async () => ({ data: { session: null } })
  globalThis.__SJ_FAKE_CLIENT__ = client
  try {
    const res2 = await svc.enqueueEnfaxClaim({ insurerName: '삼성화재', faxNumber: '05051611166', bytes: new Uint8Array([1]) })
    assert.equal(res2.ok, false)
    assert.match(res2.error, /로그인/)
  } finally {
    delete globalThis.__SJ_FAKE_CLIENT__
  }
})
