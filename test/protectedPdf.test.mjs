/**
 * 보안(암호화)된 PDF 회귀 테스트 — pdf-lib 는 암호화 PDF 를 복호화하지 못해, 복사하면 빈 쪽이 되고
 * 위에 그려 저장하면 깨진 파일이 된다(둘 다 오류 없음). 성공으로 처리하지 않고 파일명을 담아 안내하는지 본다.
 * 실행: node --test test/protectedPdf.test.mjs
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, PDFRawStream } from 'pdf-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FONT_PATH = resolve(root, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf')

const bundled = await build({
  stdin: {
    contents: `
      export { mergeClaimDocuments } from './src/renderer/src/services/insurance-claim/claimPdfBundle.ts'
      export { buildInsurerClaimPdf } from './src/renderer/src/services/insurance-claim/claimPdfExport.ts'
      export { buildFilledClaimFormPdf } from './src/renderer/src/services/insurance-claim/claimFormFill.ts'
      export { fillPdf, mergePdfs } from './src/renderer/src/services/files/pdfFill.ts'
      export * from './src/renderer/src/services/files/pdfProtection.ts'
      export { readPolicyList } from './src/renderer/src/services/commercial/lifePolicyService.ts'
      export { extractCoverage } from './src/renderer/src/services/commercial/beforeAfterCoverageService.ts'
      export { shrinkPdfForReading } from './src/renderer/src/services/commercial/policyPdfShrink.ts'
      export { readDocsWithAi } from './src/renderer/src/services/health-record/healthUploadAiService.ts'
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
  },
  define: { __SJ_WEB_BUILD__: 'false', __SJ_OTHER_BRAND_BUILD__: 'false' },
  external: ['@supabase/supabase-js'],
  plugins: [
    {
      name: 'stub-env',
      setup(b) {
        const stub = (path) => () => ({ path, namespace: 'stub' })
        b.onResolve({ filter: /\?url$/ }, stub('asset-url'))
        b.onResolve({ filter: /^pdfjs-dist$/ }, stub('pdfjs'))
        b.onResolve({ filter: /supabaseClient$/ }, stub('supabase'))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({
          loader: 'js',
          contents: {
            'asset-url': 'export default "stub://asset"',
            pdfjs: 'export const GlobalWorkerOptions = {}; export const getDocument = (a) => globalThis.__fakePdfjs(a)',
            supabase: `
              const client = { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } }
              export const getFunctionsBaseUrl = () => 'https://stub.local'
              export const getSupabaseAnonKey = () => 'anon'
              export const getSupabaseClient = () => client
              export const initSupabaseClient = async () => client
              export const getSupabaseConfigStatus = () => ({ isConfigured: true })
              export const isDemoMode = () => false
            `
          }[path]
        }))
      }
    }
  ]
})
const dir = await mkdtemp(join(tmpdir(), 'sj-protected-pdf-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')

// ── 브라우저 흉내 ───────────────────────────────────────────────────────────────

globalThis.window ??= globalThis
globalThis.FileReader = class {
  readAsDataURL(blob) {
    void blob.arrayBuffer().then((b) => {
      this.result = `data:${blob.type};base64,${Buffer.from(b).toString('base64')}`
      this.onload()
    })
  }
}

/** 판독 서버로 나간 파일들. */
let sent = []
const fontBytes = await readFile(FONT_PATH)
globalThis.fetch = async (url, init) => {
  if (String(url) === 'stub://asset') return new Response(fontBytes)
  sent.push(...JSON.parse(init.body).files)
  return Response.json({
    success: true,
    contracts: [{ insurer: '삼성생명', productName: '종신보험', startDate: '2026-01-02' }],
    result: { items: [{ category: '암진단', label: '암진단비' }], resBasicTreatList: [{ resTreatStartDate: '20261003', resHospitalName: '서울의원' }] }
  })
}
beforeEach(() => {
  sent = []
})

const mod = await import(file)

// ── 테스트용 PDF ────────────────────────────────────────────────────────────────

async function makePdf(pageCount, { encrypted = false, padBytes = 0 } = {}) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pageCount; i += 1) doc.addPage([595, 842]).drawText(`PAGE ${i + 1}`, { x: 60, y: 600 })
  if (padBytes) doc.context.register(PDFRawStream.of(doc.context.obj({ Length: padBytes }), new Uint8Array(padBytes)))
  if (encrypted) doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4 })
  return new Uint8Array(await doc.save({ useObjectStreams: false }))
}
const pdfFile = (name, bytes) => new File([bytes], name, { type: 'application/pdf' })
const pageCountOf = async (b64) => (await PDFDocument.load(Buffer.from(b64, 'base64'))).getPageCount()

/** qpdf 로 소유자 암호만 건 실제 암호화 PDF 1쪽(열 때는 암호 불필요). */
const REAL_PROTECTED = {
  'RC4-128': 'JVBERi0xLjQKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NSA4NDIgXSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggNDYgL0ZpbHRlciAvRmxhdGVEZWNvZGUgPj4Kc3RyZWFtCvyqOMW7NJuOTLEi80ffrGgpLWZAIc0mKSzP7RA92a8yPAfiCYPfr8bV16dOh3wKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9CYXNlRm9udCAvSGVsdmV0aWNhIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udCA+PgplbmRvYmoKNiAwIG9iago8PCAvRmlsdGVyIC9TdGFuZGFyZCAvTGVuZ3RoIDEyOCAvTyA8NTY2ZmE4NzNlZTMzYzc5N2NkM2I5MDRmZGFkZjgxNGFmYTM0ZGY5YTM4ZjZlZDQxYjk4NGUyYzZkYTJhYTZmNT4gL1AgLTEwMjggL1IgMyAvVSA8ZjNjZGQ3YTk5MDI5NjAwYWYxMmE3NGY2OGJhZTg2Y2YwMDIxNDQ2OTkwYjllNDExNDA3MWE0ZDkxMDQ5ODRjMT4gL1YgMiA+PgplbmRvYmoKeHJlZgowIDcKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAwIG4gCjAwMDAwMDAwNjQgMDAwMDAgbiAKMDAwMDAwMDEyMyAwMDAwMCBuIAowMDAwMDAwMjUxIDAwMDAwIG4gCjAwMDAwMDAzNjggMDAwMDAgbiAKMDAwMDAwMDQzOCAwMDAwMCBuIAp0cmFpbGVyIDw8IC9Sb290IDEgMCBSIC9TaXplIDcgL0lEIFs8OWU1YjZmMTZlZTYyZDlhMTg2YjBlM2E0NzVkN2QyYTk+PDllNWI2ZjE2ZWU2MmQ5YTE4NmIwZTNhNDc1ZDdkMmE5Pl0gL0VuY3J5cHQgNiAwIFIgPj4Kc3RhcnR4cmVmCjY0OAolJUVPRgo=',
  'AES-256 + 객체 스트림': 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL09ialN0bSAvTGVuZ3RoIDE5MiAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTiAzIC9GaXJzdCAxNSA+PgpzdHJlYW0K83Q+Z0ZCBfh7JJENAtO5OHqSkFcIr55uvWKI3wrq0TBVqA7064C5StTipgbSxr7Emq5KMLOUfDWWBxsar6mnrWQxa7VgBOQKYFmg45ksy5WVzskHvQg0q/PzI5yMNdgo9Fk4gDKoSF38blTie+4L1sk1je81PASoOwv+u0kF468WX/B8xHB3ZZv84RZVwZ56v4xyZuB/zHeUtzukdVH5S/X3vrj9SuGyza/AmKg/m+74/Y2MsE59+1bAfNrRRiaOCmVuZHN0cmVhbQplbmRvYmoKNiAwIG9iago8PCAvTGVuZ3RoIDY0IC9GaWx0ZXIgL0ZsYXRlRGVjb2RlID4+CnN0cmVhbQqcltqk3CgiEfv4IA58dPG+9MW7k4ZpGmxOR1ZDiTF7d50YQe6s7rTzg5cXJhYzYFRkzV6jTTT7rpkVI6K91ZKbCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvQ0YgPDwgL1N0ZENGIDw8IC9BdXRoRXZlbnQgL0RvY09wZW4gL0NGTSAvQUVTVjMgL0xlbmd0aCAzMiA+PiA+PiAvRmlsdGVyIC9TdGFuZGFyZCAvTGVuZ3RoIDI1NiAvTyA8NmM4M2M5MmRhYmYwOGJjOTYwMzU1YWZkZmVlZmExNDI2MjBhMDJiN2UxN2YxMDNhMzE5NzgwOGRiYzlmZWUyMGRhZGRiNzEyZTlkNzIzMzQ5ZGNkZDg5Nzc1YzRhZjA0PiAvT0UgPDc1MWU4NjY5NzI1ZTMwMDViNDQ1M2ExZmJlYjJhNGFmZjMxYTc2MWQ0OTdlZjc5ZDExZDQ0NjY1ZTllMWY3MzQ+IC9QIC0xMDI4IC9QZXJtcyA8NWY0Yjc4YThkOGVlYjdjNWNhMGEyYjFjYzZkYmJiOGI+IC9SIDYgL1N0bUYgL1N0ZENGIC9TdHJGIC9TdGRDRiAvVSA8NWQwYTNlMGRkNTI4OGE3ODdkY2E0MWFjMzczOTNiZGQxNzUyNzI2ODJhNTdiM2I3ODhkNzQxMjhlYzMxYWFkNDE5OTA2ZWZiZTQ0NmM4YjI4MjU4Njg2MDExMWQ3OTU3PiAvVUUgPGU1NjdkZThkYzU5NjUwZjcwZmJmNDE1YzcyNDA2YzFhMjU4NGNiNGNkM2VlNWRlZDVlMTBlOTA1MWQxNmU2NzI+IC9WIDUgPj4KZW5kb2JqCjggMCBvYmoKPDwgL1R5cGUgL1hSZWYgL0xlbmd0aCA0MiAvRmlsdGVyIC9GbGF0ZURlY29kZSAvRGVjb2RlUGFybXMgPDwgL0NvbHVtbnMgNCAvUHJlZGljdG9yIDEyID4+IC9XIFsgMSAyIDEgXSAvUm9vdCAxIDAgUiAvU2l6ZSA5IC9JRCBbPDllNWI2ZjE2ZWU2MmQ5YTE4NmIwZTNhNDc1ZDdkMmE5Pjw5ZTViNmYxNmVlNjJkOWExODZiMGUzYTQ3NWQ3ZDJhOT5dIC9FbmNyeXB0IDcgMCBSID4+CnN0cmVhbQp4nGNiAAImRgZ+BiYGhmIQqwHEYmCEEP8Zl/5jYmBsB4oxqTEAAEUTBGwKZW5kc3RyZWFtCmVuZG9iagpzdGFydHhyZWYKMTEwOAolJUVPRgo='
}

const samsungForm = { id: 'f1', insurer: '삼성화재', storagePath: 'x.pdf', fileName: '삼성화재_청구서.pdf', template: [], updatedAt: '' }
const TEXT_ITEM = [{ id: 'a', page: 0, xf: 0.1, yf: 0.1, kind: 'text', text: '홍길동' }]
const GUIDE = /보안이 걸린 PDF.*Microsoft Print to PDF/

test('테스트용 PDF — isEncrypted 가 기대대로 잡힌다', async () => {
  const opts = { ignoreEncryption: true }
  assert.equal((await PDFDocument.load(await makePdf(1, { encrypted: true }), opts)).isEncrypted, true)
  assert.equal((await PDFDocument.load(await makePdf(1), opts)).isEncrypted, false)
})

// ── 청구 서류 합치기 ────────────────────────────────────────────────────────────

test('청구 서류 합치기 — 보안 PDF가 있으면 합치지 않고 해당 파일을 모두 알려 준다', async () => {
  const ok = await makePdf(1)
  const locked = await makePdf(2, { encrypted: true })
  await assert.rejects(
    () =>
      mod.mergeClaimDocuments([
        { name: '영수증.pdf', bytes: ok },
        { name: '진단서.pdf', bytes: locked },
        { name: '입퇴원확인서.pdf', bytes: locked }
      ]),
    (e) => {
      assert.ok(mod.isProtectedPdfError(e))
      assert.match(e.message, GUIDE)
      assert.match(e.message, /"진단서\.pdf", "입퇴원확인서\.pdf"/)
      assert.doesNotMatch(e.message, /영수증/)
      return true
    }
  )
})

for (const [label, b64] of Object.entries(REAL_PROTECTED)) {
  test(`실제 소유자 암호 PDF(${label}) — 합치기·채우기·병합 모두 멈춘다`, async () => {
    const bytes = new Uint8Array(Buffer.from(b64, 'base64'))
    await assert.rejects(() => mod.mergeClaimDocuments([{ name: '진단서.pdf', bytes }]), /"진단서\.pdf".*보안이 걸린 PDF/)
    await assert.rejects(() => mod.fillPdf(bytes.slice().buffer, TEXT_ITEM), GUIDE)
    await assert.rejects(() => mod.mergePdfs([bytes]), GUIDE)
  })
}

test('보험사별 PDF — 첨부가 보안 PDF면 실패로 돌려주고 파일명을 담는다', async () => {
  const out = await mod.buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer: { name: '홍길동' },
    files: [pdfFile('진단서.pdf', await makePdf(1, { encrypted: true }))],
    fileIndexes: [0]
  })
  assert.equal(out.ok, false)
  assert.equal(out.bytes, undefined)
  assert.match(out.error, /"진단서\.pdf".*보안이 걸린 PDF/)
})

// ── 양식 채우기 · 병합 ──────────────────────────────────────────────────────────

test('fillPdf·mergePdfs — 보안 PDF는 거부, 일반 PDF는 그대로 동작', async () => {
  const locked = await makePdf(1, { encrypted: true })
  const ok = await makePdf(2)
  await assert.rejects(() => mod.fillPdf(locked.buffer, TEXT_ITEM), GUIDE)
  await assert.rejects(() => mod.mergePdfs([ok, locked]), GUIDE)
  const filled = await mod.fillPdf(ok.slice().buffer, TEXT_ITEM)
  assert.equal((await PDFDocument.load(await mod.mergePdfs([filled, ok]))).getPageCount(), 4)
})

test('공식 양식이 보안 PDF — 청구서는 빼고 첨부만 저장하며 어느 양식인지 알려 준다', async () => {
  const out = await mod.buildInsurerClaimPdf({
    insurer: '삼성화재',
    customer: { name: '홍길동', phone: '010-1234-5678', birthDate: '1990-01-01' },
    forms: [samsungForm],
    files: [pdfFile('영수증.pdf', await makePdf(1))],
    fileIndexes: [0],
    deps: { downloadForm: async () => ({ ok: true, data: (await makePdf(1, { encrypted: true })).buffer }) }
  })
  assert.equal(out.ok, true)
  assert.equal(out.formIncluded, false)
  assert.match(out.notice, /"삼성화재_청구서\.pdf".*보안이 걸린 PDF.*첨부 서류만 저장/)
  assert.equal((await PDFDocument.load(out.bytes)).getPageCount(), 1)
})

// ── AI 판독용 쪽 나누기 ─────────────────────────────────────────────────────────

const READERS = {
  '생명보험 가입내역(readPolicyList)': (f) => mod.readPolicyList([f]),
  '보장분석(extractCoverage)': (f) => mod.extractCoverage(f),
  '건강자료(readDocsWithAi)': (f) => mod.readDocsWithAi([{ name: f.name, blob: f, mediaType: f.type }])
}

for (const [label, read] of Object.entries(READERS)) {
  test(`${label} — 긴 보안 PDF는 빈 쪽을 보내지 않고 파일명과 함께 안내한다`, async () => {
    const res = await read(pdfFile('긴자료.pdf', await makePdf(10, { encrypted: true })))
    assert.equal(res.ok, false)
    assert.match(res.error, /"긴자료\.pdf".*보안이 걸린 PDF/)
    assert.equal(sent.length, 0, '판독 서버로 아무것도 보내지 않는다')
  })

  test(`${label} — 긴 일반 PDF는 전처럼 나눠 보낸다`, async () => {
    const res = await read(pdfFile('긴자료.pdf', await makePdf(10)))
    assert.equal(res.ok, true, res.error)
    assert.ok(sent.length > 1)
    const counts = await Promise.all(sent.map((p) => pageCountOf(p.data)))
    assert.equal(counts.reduce((a, b) => a + b, 0), 10)
  })

  test(`${label} — 짧은 보안 PDF는 나누지 않으므로 원본 그대로 보낸다`, async () => {
    const bytes = await makePdf(2, { encrypted: true })
    await read(pdfFile('짧은자료.pdf', bytes))
    assert.equal(sent.length, 1)
    assert.equal(sent[0].data, Buffer.from(bytes).toString('base64'))
  })
}

test('큰 증권 줄이기 — 보안 PDF는 빈 쪽을 떼어 내지 않고 사진 변환으로 넘어간다', async () => {
  const PAD = 9 * 1024 * 1024
  const plain = await mod.shrinkPdfForReading(pdfFile('증권.pdf', await makePdf(3, { padBytes: PAD })))
  assert.deepEqual(plain.files.map((f) => f.type), ['application/pdf'])

  const page = { getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }), render: () => ({ promise: Promise.resolve() }) }
  globalThis.__fakePdfjs = () => ({ promise: Promise.resolve({ numPages: 3, getPage: async () => page }) })
  globalThis.document = {
    createElement: () => ({ getContext: () => ({ fillRect() {} }), toBlob: (cb, type) => cb(new Blob(['jpg'], { type })) })
  }
  try {
    const locked = await mod.shrinkPdfForReading(pdfFile('증권.pdf', await makePdf(3, { encrypted: true, padBytes: PAD })))
    assert.deepEqual(locked.files.map((f) => f.type), ['image/jpeg', 'image/jpeg', 'image/jpeg'])
  } finally {
    delete globalThis.document
    delete globalThis.__fakePdfjs
  }
})
