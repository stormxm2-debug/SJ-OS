import { PDFDocument } from 'pdf-lib'
import { loadPdfjs } from '@renderer/services/files/pdfFill'
import { ProtectedPdfError } from '@renderer/services/files/pdfProtection'
import { MAX_PDF_BYTES } from '@renderer/services/insurance-claim/claimExpertService'

/**
 * 큰 증권 PDF를 AI 판독용으로 줄인다 (2026-12-08 — 8MB 넘는 증권이 안 올라가던 문제).
 * 원본은 그대로 보관하고, 판독 서버로 보낼 사본만 만든다. 증권의 핵심 정보(피보험자·보장개시일·
 * 담보·면책)는 앞쪽 페이지에 있으므로:
 *  ① 8MB 이하면 그대로
 *  ② 앞쪽 페이지만 떼어 낸 PDF(12쪽 → 6쪽)가 8MB 이하면 그것
 *  ③ 그래도 크면(고해상도 스캔) 앞쪽 6쪽을 사진(JPEG)으로 바꿔 보낸다
 */
export const READ_PAGES = 12
export const IMAGE_PAGES = 6

export async function shrinkPdfForReading(file: File): Promise<{ files: File[]; note?: string }> {
  if (file.size <= MAX_PDF_BYTES) return { files: [file] }
  const bytes = new Uint8Array(await file.arrayBuffer())

  // ② 앞쪽 페이지만 떼어 내기
  try {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
    // 보안 PDF는 떼어 낸 쪽이 비어 버린다 → 바로 사진 변환(③)으로
    if (src.isEncrypted) throw new ProtectedPdfError(file.name)
    const total = src.getPageCount()
    for (const n of [READ_PAGES, IMAGE_PAGES]) {
      const count = Math.min(n, total)
      const out = await PDFDocument.create()
      const pages = await out.copyPages(src, Array.from({ length: count }, (_, i) => i))
      pages.forEach((p) => out.addPage(p))
      const b = await out.save()
      if (b.byteLength <= MAX_PDF_BYTES) {
        return { files: [new File([new Uint8Array(b)], file.name, { type: 'application/pdf' })], note: total > count ? `앞 ${count}쪽만 판독` : undefined }
      }
    }
  } catch {
    /* 손상·암호 PDF → 사진 변환으로 */
  }

  // ③ 앞쪽 페이지를 사진으로
  const pdfjs = await loadPdfjs()
  const doc = await pdfjs.getDocument({ data: bytes }).promise
  const count = Math.min(IMAGE_PAGES, doc.numPages)
  const images: File[] = []
  for (let i = 1; i <= count; i += 1) {
    const page = await doc.getPage(i)
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(2, 1600 / Math.max(base.width, base.height))
    const vp = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(vp.width)
    canvas.height = Math.ceil(vp.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) continue
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvasContext: ctx, viewport: vp, canvas } as Parameters<typeof page.render>[0]).promise
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.8))
    if (blob) images.push(new File([blob], `${file.name.replace(/\.pdf$/i, '')}-${i}.jpg`, { type: 'image/jpeg' }))
  }
  void doc.cleanup?.()
  if (images.length === 0) throw new Error('PDF를 읽지 못했습니다.')
  return { files: images, note: doc.numPages > count ? `앞 ${count}쪽만 판독` : undefined }
}
