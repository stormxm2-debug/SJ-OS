/**
 * 보험사별 청구서류 PDF 만들기(buildInsurerClaimPdf) · 일괄 저장(saveClaimPdfsBatch) 테스트.
 *  - 자동 채움 청구서 포함/실패(안내)/고객 이름 없음 · 첨부 서류만 · 빈 입력
 *  - 모바일: 다중 파일 공유 성공 / Abort(취소) / canShare false 폴백 / 공유 실패 폴백
 *  - PC: 순차 다운로드(300~400ms 간격) + 진행률·성공/실패 집계
 * 실행: node --test test/claimPdfExport.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from 'pdf-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  entryPoints: [resolve(root, 'src/renderer/src/services/insurance-claim/claimPdfExport.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  },
  external: ['@supabase/supabase-js'],
  plugins: [
    {
      name: 'stub-pdffill',
      setup(b) {
        // 실제 fillPdf 는 한글 폰트(?url) 지연 로드 — 테스트에서는 항상 deps.fillPdf 를 주입한다.
        b.onResolve({ filter: /services\/files\/pdfFill$/ }, () => ({ path: 'pdfFill-stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const fillPdf = async () => { throw new Error("stub fillPdf should not run") }',
          loader: 'js'
        }))
      }
    }
  ]
})
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-export-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(file)
const {
  buildInsurerClaimPdf,
  saveClaimPdfsBatch,
  claimPdfBatchProgressMessage,
  CLAIM_PDF_DOWNLOAD_INTERVAL_MS
} = mod

const PNG_1x1 = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
)

async function makePdf(pageCount) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pageCount; i += 1) doc.addPage([300, 400])
  return new Uint8Array(await doc.save())
}

function fakeFile(name, type, bytes) {
  const copy = bytes.slice()
  return { name, type, arrayBuffer: async () => copy.buffer }
}

const samsungForm = {
  id: 'form-1',
  insurer: '삼성화재',
  storagePath: 'x.pdf',
  fileName: '삼성화재_청구서.pdf',
  template: [],
  updatedAt: ''
}

const customer = { name: '홍길동', phone: '010-1234-5678', birthDate: '1990-01-01' }
const DATE = new Date(2026, 11, 23)

// ── buildInsurerClaimPdf ──────────────────────────────────────────────────────

test('첨부 서류만 — 인덱스 정리(중복·범위 밖 제거) + 병합 + 파일명', async () => {
  const pdf2 = await makePdf(2)
  const files = [fakeFile('영수증.png', 'image/png', PNG_1x1), fakeFile('진단서.pdf', 'application/pdf', pdf2)]
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer: { name: '홍길동' },
    docs: [],
    forms: [],
    files,
    fileIndexes: [1, 0, 1, 5, -1],
    date: DATE
  })
  assert.equal(out.ok, true)
  assert.equal(out.formIncluded, false)
  assert.equal(out.docCount, 2)
  assert.equal(out.filename, '청구서류_홍길동_삼성화재_20261223.pdf')
  assert.equal(out.error, undefined)
  const doc = await PDFDocument.load(out.bytes)
  assert.equal(doc.getPageCount(), 3) // 영수증 A4 1장 + 진단서 2장
})

test('공식 양식 자동 채움 청구서가 맨 앞장에 포함된다(성명·동의·서명 옵션 전달)', async () => {
  const filledPdf = await makePdf(1)
  const calls = { download: 0, fill: null }
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer,
    docs: [],
    forms: [samsungForm],
    includeForm: true,
    fillOpts: { consentChecks: true, signatureDataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
    files: [fakeFile('영수증.png', 'image/png', PNG_1x1)],
    fileIndexes: [0],
    date: DATE,
    deps: {
      downloadForm: async (form) => {
        calls.download += 1
        assert.equal(form.id, 'form-1')
        return { ok: true, data: new ArrayBuffer(16) }
      },
      fillPdf: async (original, items) => {
        calls.fill = items
        assert.equal(original.byteLength, 16)
        return filledPdf
      }
    }
  })
  assert.equal(out.ok, true)
  assert.equal(out.formIncluded, true)
  assert.equal(out.docCount, 1)
  assert.equal(out.filename, '청구서류_홍길동_삼성화재_20261223.pdf')
  assert.equal(calls.download, 1)
  assert.ok(Array.isArray(calls.fill) && calls.fill.length > 0)
  assert.ok(JSON.stringify(calls.fill).includes('홍길동'))
  const doc = await PDFDocument.load(out.bytes)
  assert.equal(doc.getPageCount(), 2) // 자동 채움 청구서 1장 + 영수증 1장
})

test('양식만 있고 첨부 서류 없음 — 청구서 1장 PDF로 성공', async () => {
  const filledPdf = await makePdf(1)
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer,
    forms: [samsungForm],
    includeForm: true,
    files: [],
    fileIndexes: [],
    date: DATE,
    deps: {
      downloadForm: async () => ({ ok: true, data: new ArrayBuffer(4) }),
      fillPdf: async () => filledPdf
    }
  })
  assert.equal(out.ok, true)
  assert.equal(out.formIncluded, true)
  assert.equal(out.docCount, 0)
  const doc = await PDFDocument.load(out.bytes)
  assert.equal(doc.getPageCount(), 1)
})

test('자동 채움 실패 → 안내(notice) + 첨부 서류만으로 성공', async () => {
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer,
    forms: [samsungForm],
    includeForm: true,
    files: [fakeFile('영수증.png', 'image/png', PNG_1x1)],
    fileIndexes: [0],
    date: DATE,
    deps: {
      downloadForm: async () => ({ ok: true, data: new ArrayBuffer(4) }),
      fillPdf: async () => {
        throw new Error('fill failed')
      }
    }
  })
  assert.equal(out.ok, true)
  assert.equal(out.formIncluded, false)
  assert.equal(out.docCount, 1)
  assert.equal(out.notice, '청구서 PDF를 만들지 못했습니다. 첨부 서류만 저장했습니다.')
  const doc = await PDFDocument.load(out.bytes)
  assert.equal(doc.getPageCount(), 1)
})

test('고객 이름이 없으면 자동 채움 청구서를 넣지 않고 안내한다', async () => {
  let fillCalled = false
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer: null,
    draft: null,
    forms: [samsungForm],
    includeForm: true,
    files: [fakeFile('영수증.png', 'image/png', PNG_1x1)],
    fileIndexes: [0],
    date: DATE,
    deps: {
      downloadForm: async () => ({ ok: true, data: new ArrayBuffer(4) }),
      fillPdf: async () => {
        fillCalled = true
        return makePdf(1)
      }
    }
  })
  assert.equal(out.ok, true)
  assert.equal(out.formIncluded, false)
  assert.equal(fillCalled, false)
  assert.equal(out.notice, '고객 이름이 없어 자동 채움 청구서는 넣지 않았습니다.')
})

test('includeForm=false 면 양식이 있어도 자동 채움 청구서를 넣지 않는다', async () => {
  let downloadCalled = false
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer,
    forms: [samsungForm],
    includeForm: false,
    files: [fakeFile('영수증.png', 'image/png', PNG_1x1)],
    fileIndexes: [0],
    date: DATE,
    deps: {
      downloadForm: async () => {
        downloadCalled = true
        return { ok: true, data: new ArrayBuffer(4) }
      },
      fillPdf: async () => makePdf(1)
    }
  })
  assert.equal(out.ok, true)
  assert.equal(out.formIncluded, false)
  assert.equal(downloadCalled, false)
})

test('저장할 서류·청구서가 하나도 없으면 empty=true (예외 아님)', async () => {
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer,
    forms: [],
    files: [],
    fileIndexes: []
  })
  assert.equal(out.ok, false)
  assert.equal(out.empty, true)
  assert.equal(out.error, 'PDF로 저장할 서류가 없습니다.')
})

test('지원하지 않는 파일 형식이 섞이면 error 를 돌려준다(던지지 않음)', async () => {
  const out = await buildInsurerClaimPdf({
    insurer: '삼성화재',
    forms: [],
    files: [fakeFile('메모.hwp', 'application/x-hwp', new Uint8Array([1, 2, 3, 4]))],
    fileIndexes: [0]
  })
  assert.equal(out.ok, false)
  assert.match(out.error, /메모\.hwp/)
})

// ── 진행 문구 · 간격 ─────────────────────────────────────────────────────────

test('진행 문구 — "삼성화재 PDF 만드는 중 (1/3)" / 저장 중', () => {
  assert.equal(claimPdfBatchProgressMessage('삼성화재', 1, 3, 'build'), '삼성화재 PDF 만드는 중 (1/3)')
  assert.equal(claimPdfBatchProgressMessage('삼성화재', 1, 3), '삼성화재 PDF 저장 중 (1/3)')
  assert.ok(CLAIM_PDF_DOWNLOAD_INTERVAL_MS >= 300 && CLAIM_PDF_DOWNLOAD_INTERVAL_MS <= 400)
})

// ── saveClaimPdfsBatch — 브라우저 mock ────────────────────────────────────────

const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537.36'
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'

function setNavigator(value) {
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value })
  return () => {
    if (orig) Object.defineProperty(globalThis, 'navigator', orig)
    else delete globalThis.navigator
  }
}

/** downloadClaimPdf(a.click) 를 가로채 파일명을 모은다. 30초 revoke 타이머는 무시. */
function installDownloadStub() {
  const downloads = []
  const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  const origSetTimeout = globalThis.setTimeout
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => {
        const a = { href: '', download: '', rel: '', style: {} }
        a.click = () => downloads.push(a.download)
        return a
      },
      body: { appendChild() {}, removeChild() {} }
    }
  })
  URL.createObjectURL = () => 'blob:test'
  URL.revokeObjectURL = () => {}
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (typeof ms === 'number' && ms >= 1000) return 0 // 30초 revoke 타이머 무시
    return origSetTimeout(fn, ms, ...args)
  }
  return {
    downloads,
    restore() {
      if (origDoc) Object.defineProperty(globalThis, 'document', origDoc)
      else delete globalThis.document
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
      globalThis.setTimeout = origSetTimeout
    }
  }
}

const threeItems = () => [
  { insurer: '삼성화재', filename: '청구서류_홍길동_삼성화재_20261223.pdf', bytes: new Uint8Array([1, 2, 3]) },
  { insurer: 'DB손해보험', filename: '청구서류_홍길동_DB손해보험_20261223.pdf', bytes: new Uint8Array([4, 5, 6]) },
  { insurer: 'KB손해보험', filename: '청구서류_홍길동_KB손해보험_20261223.pdf', bytes: new Uint8Array([7, 8, 9]) }
]

test('PC — 순차 다운로드 3개 · 진행 콜백 · 보험사별 성공 집계', async () => {
  const stub = installDownloadStub()
  const restoreNav = setNavigator({ userAgent: DESKTOP_UA })
  try {
    const progress = []
    const res = await saveClaimPdfsBatch(
      threeItems(),
      (p) => progress.push(p),
      { downloadIntervalMs: 0 }
    )
    assert.deepEqual(stub.downloads, [
      '청구서류_홍길동_삼성화재_20261223.pdf',
      '청구서류_홍길동_DB손해보험_20261223.pdf',
      '청구서류_홍길동_KB손해보험_20261223.pdf'
    ])
    assert.equal(res.ok, true)
    assert.equal(res.mode, 'sequential')
    assert.equal(res.successCount, 3)
    assert.equal(res.failedCount, 0)
    assert.equal(res.cancelledCount, 0)
    assert.deepEqual(
      res.items.map((i) => [i.insurer, i.status, i.ok]),
      [
        ['삼성화재', 'saved', true],
        ['DB손해보험', 'saved', true],
        ['KB손해보험', 'saved', true]
      ]
    )
    assert.deepEqual(
      progress.map((p) => p.message),
      [
        '삼성화재 PDF 저장 중 (1/3)',
        'DB손해보험 PDF 저장 중 (2/3)',
        'KB손해보험 PDF 저장 중 (3/3)'
      ]
    )
    assert.deepEqual(progress.map((p) => [p.index, p.total, p.insurer]), [
      [1, 3, '삼성화재'],
      [2, 3, 'DB손해보험'],
      [3, 3, 'KB손해보험']
    ])
  } finally {
    restoreNav()
    stub.restore()
  }
})

test('모바일 — 다중 파일 공유창 1회(navigator.share({files:[3]}))', async () => {
  const stub = installDownloadStub()
  const shared = []
  const restoreNav = setNavigator({
    userAgent: MOBILE_UA,
    canShare: (data) => Array.isArray(data.files) && data.files.length > 0,
    share: async (data) => {
      shared.push(data)
    }
  })
  try {
    const progress = []
    const res = await saveClaimPdfsBatch(threeItems(), (p) => progress.push(p))
    assert.equal(shared.length, 1)
    assert.equal(shared[0].files.length, 3)
    assert.deepEqual(
      shared[0].files.map((f) => f.name),
      [
        '청구서류_홍길동_삼성화재_20261223.pdf',
        '청구서류_홍길동_DB손해보험_20261223.pdf',
        '청구서류_홍길동_KB손해보험_20261223.pdf'
      ]
    )
    assert.equal(shared[0].files[0].type, 'application/pdf')
    assert.equal(stub.downloads.length, 0)
    assert.equal(res.ok, true)
    assert.equal(res.mode, 'share')
    assert.equal(res.successCount, 3)
    assert.equal(res.items.every((i) => i.status === 'shared' && i.ok), true)
    assert.equal(progress.length, 1)
    assert.equal(progress[0].message, '보험사별 PDF 3개 공유 창 여는 중')
  } finally {
    restoreNav()
    stub.restore()
  }
})

test('모바일 — 공유창 닫음(AbortError)은 오류가 아니라 취소(cancelled)', async () => {
  const stub = installDownloadStub()
  const restoreNav = setNavigator({
    userAgent: MOBILE_UA,
    canShare: () => true,
    share: async () => {
      const err = new Error('user cancelled')
      err.name = 'AbortError'
      throw err
    }
  })
  try {
    const res = await saveClaimPdfsBatch(threeItems())
    assert.equal(res.ok, false)
    assert.equal(res.mode, 'cancelled')
    assert.equal(res.successCount, 0)
    assert.equal(res.failedCount, 0)
    assert.equal(res.cancelledCount, 3)
    assert.equal(res.items.every((i) => i.status === 'cancelled' && !i.ok), true)
    assert.equal(stub.downloads.length, 0)
  } finally {
    restoreNav()
    stub.restore()
  }
})

test('모바일 — canShare({files}) false 면 보험사별 순차 saveClaimPdf 폴백(다운로드)', async () => {
  const stub = installDownloadStub()
  let shareCalled = 0
  const restoreNav = setNavigator({
    userAgent: MOBILE_UA,
    canShare: () => false,
    share: async () => {
      shareCalled += 1
    }
  })
  try {
    const progress = []
    const res = await saveClaimPdfsBatch(threeItems(), (p) => progress.push(p))
    assert.equal(shareCalled, 0)
    assert.equal(stub.downloads.length, 3)
    assert.equal(res.ok, true)
    assert.equal(res.mode, 'sequential')
    assert.equal(res.successCount, 3)
    assert.equal(res.items.every((i) => i.status === 'saved'), true)
    assert.deepEqual(
      progress.map((p) => p.message),
      [
        '삼성화재 PDF 저장 중 (1/3)',
        'DB손해보험 PDF 저장 중 (2/3)',
        'KB손해보험 PDF 저장 중 (3/3)'
      ]
    )
  } finally {
    restoreNav()
    stub.restore()
  }
})

test('모바일 — 다중 공유 실패(Abort 아님) → 보험사별 순차 폴백(개별 공유 실패 후 다운로드)', async () => {
  const stub = installDownloadStub()
  const shareCalls = []
  const restoreNav = setNavigator({
    userAgent: MOBILE_UA,
    canShare: () => true,
    share: async (data) => {
      shareCalls.push(data.files.length)
      throw new Error('share not allowed') // Abort 아님 → 폴백
    }
  })
  try {
    const res = await saveClaimPdfsBatch(threeItems())
    // 1회: 다중(3) 공유 실패 → 3회: 개별(1) saveClaimPdf 시도 → 각각 다운로드 폴백
    assert.deepEqual(shareCalls, [3, 1, 1, 1])
    assert.equal(stub.downloads.length, 3)
    assert.equal(res.ok, true)
    assert.equal(res.mode, 'sequential')
    assert.equal(res.successCount, 3)
    assert.equal(res.failedCount, 0)
    assert.equal(res.items.every((i) => i.status === 'saved'), true)
  } finally {
    restoreNav()
    stub.restore()
  }
})

test('빈 목록 — empty 결과(공유·다운로드 없음)', async () => {
  const stub = installDownloadStub()
  const restoreNav = setNavigator({ userAgent: DESKTOP_UA })
  try {
    const res = await saveClaimPdfsBatch([])
    assert.equal(res.ok, false)
    assert.equal(res.mode, 'empty')
    assert.equal(res.items.length, 0)
    assert.equal(stub.downloads.length, 0)
  } finally {
    restoreNav()
    stub.restore()
  }
})
