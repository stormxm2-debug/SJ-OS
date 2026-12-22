/**
 * 청구비서 모바일팩스용 PDF 묶음 — 파일명 정리 · 이미지/PDF 병합 · 공유/다운로드 분기 테스트.
 * 실행: node --test test/claimPdfBundle.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'

const bundled = await build({
  entryPoints: ['src/renderer/src/services/insurance-claim/claimPdfBundle.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-claim-pdf-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const mod = await import(file)

// 1x1 PNG / 8x6 JPEG (pdf-lib 가 읽을 수 있는 실제 파일 바이트)
const PNG_1x1 = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
)
const JPEG_8x6 = new Uint8Array(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAGAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD2aiiigD//2Q==',
    'base64'
  )
)

async function makePdf(pageCount, size = [300, 400]) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pageCount; i += 1) doc.addPage(size)
  return new Uint8Array(await doc.save())
}

test('파일명 — 청구서류_{고객명}_{보험사}_{YYYYMMDD}.pdf', () => {
  const date = new Date(2026, 11, 23)
  assert.equal(
    mod.buildClaimPdfFilename({ customerName: '김세종', insurer: '삼성화재', date }),
    '청구서류_김세종_삼성화재_20261223.pdf'
  )
})

test('파일명 정리 — 금지 문자·제어문자·앞뒤 점·공백 정리, 빈 값 폴백', () => {
  assert.equal(mod.sanitizeFilenamePart(' 김/세종:*?"<>|\\ ', '고객'), '김세종')
  assert.equal(mod.sanitizeFilenamePart('  ...삼성\t화재..  ', '보험사'), '삼성화재')
  assert.equal(mod.sanitizeFilenamePart('   ', '고객'), '고객')
  assert.equal(mod.sanitizeFilenamePart(null, '고객'), '고객')
  assert.equal(mod.sanitizeFilenamePart('가'.repeat(60), '고객').length, 40)
  assert.equal(
    mod.buildClaimPdfFilename({ customerName: '', insurer: 'DB:손해*보험', date: new Date(2026, 0, 5) }),
    '청구서류_고객_DB손해보험_20260105.pdf'
  )
})

test('이미지(PNG·JPEG) + PDF를 한 PDF로 병합 — 페이지 수·순서·A4 이미지 페이지', async () => {
  const pdf = await makePdf(2, [300, 400])
  const merged = await mod.mergeClaimDocuments([
    { name: '진단서.pdf', type: 'application/pdf', bytes: pdf },
    { name: '영수증.png', type: 'image/png', bytes: PNG_1x1 },
    // MIME 이 비어 있어도 매직바이트로 JPEG 판별
    { name: '사진.jpg', type: '', bytes: JPEG_8x6 }
  ])
  const outDoc = await PDFDocument.load(merged)
  assert.equal(outDoc.getPageCount(), 4)
  assert.deepEqual(
    outDoc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]),
    [
      [300, 400],
      [300, 400],
      [595, 842],
      [595, 842]
    ]
  )
})

test('ArrayBuffer 입력도 병합한다', async () => {
  const pdf = await makePdf(1)
  const ab = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength)
  const merged = await mod.mergeClaimDocuments([{ name: 'a.pdf', bytes: ab }])
  const outDoc = await PDFDocument.load(merged)
  assert.equal(outDoc.getPageCount(), 1)
})

test('파일 종류 판별 — MIME 이 없거나 틀려도 매직바이트로 판별', () => {
  assert.equal(mod.detectClaimPdfKind({ name: 'x', bytes: PNG_1x1 }), 'png')
  assert.equal(mod.detectClaimPdfKind({ name: 'x', type: 'application/octet-stream', bytes: JPEG_8x6 }), 'jpg')
  assert.equal(
    mod.detectClaimPdfKind({ name: 'x', bytes: new TextEncoder().encode('%PDF-1.4\n%%EOF') }),
    'pdf'
  )
  assert.equal(
    mod.detectClaimPdfKind({ name: 'x.txt', type: 'text/plain', bytes: new TextEncoder().encode('hello') }),
    null
  )
})

test('빈 목록·지원하지 않는 형식·손상된 PDF는 파일명을 담은 오류', async () => {
  await assert.rejects(() => mod.mergeClaimDocuments([]), /저장할 서류가 없습니다/)
  await assert.rejects(
    () =>
      mod.mergeClaimDocuments([
        { name: '메모.hwp', type: 'application/x-hwp', bytes: new TextEncoder().encode('hwp') }
      ]),
    /메모\.hwp.*PDF·JPG·PNG/
  )
  await assert.rejects(
    () =>
      mod.mergeClaimDocuments([
        { name: '깨진.pdf', type: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.4 broken') }
      ]),
    /깨진\.pdf/
  )
})

test('모바일 공유 — 성공 시 share, 취소(AbortError)는 조용히 cancelled, 미지원이면 다운로드 폴백', async () => {
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const setNav = (value) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value })
  try {
    let shared = null
    setNav({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537.36',
      canShare: () => true,
      share: async (data) => {
        shared = data
      }
    })
    const okRes = await mod.saveClaimPdf(new Uint8Array([1, 2, 3]), '청구서류_테스트.pdf')
    assert.deepEqual(okRes, { mode: 'share' })
    assert.equal(shared.title, '청구서류_테스트.pdf')
    assert.equal(shared.files[0].name, '청구서류_테스트.pdf')
    assert.equal(shared.files[0].type, 'application/pdf')

    setNav({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537.36',
      canShare: () => true,
      share: async () => {
        const err = new Error('user cancelled')
        err.name = 'AbortError'
        throw err
      }
    })
    assert.deepEqual(await mod.saveClaimPdf(new Uint8Array([1, 2, 3]), 'a.pdf'), { mode: 'cancelled' })

    setNav({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120 Mobile Safari/537.36',
      canShare: () => false,
      share: async () => {
        throw new Error('should not be called')
      }
    })
    assert.deepEqual(await mod.saveClaimPdf(new Uint8Array([1, 2, 3]), 'b.pdf'), { mode: 'download' })
  } finally {
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav)
    else delete globalThis.navigator
  }
})
