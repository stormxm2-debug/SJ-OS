import { PDFDocument } from 'pdf-lib'
import { loadPdfjs } from '@renderer/services/files/pdfFill'

/**
 * 비밀번호 걸린 PDF 풀기 (2026-12-16).
 * 심평원·건강보험공단에서 내려받은 PDF는 비밀번호(보통 생년월일)가 걸려 있어 AI가 읽지 못한다
 * ("The PDF specified is password protected"). 올리기 전에 이 기기(브라우저) 안에서 비밀번호로 열어
 * 쪽마다 그림으로 바꾼 뒤 잠금 없는 PDF로 다시 묶는다. 비밀번호는 어디에도 보내거나 저장하지 않는다.
 */

/** 한 파일에서 바꿔 담는 최대 쪽수 — 너무 큰 파일로 AI 판독 한도를 넘지 않게. */
export const UNLOCK_MAX_PAGES = 30
const MAX_SIDE = 1500
const JPEG_QUALITY = 0.72

export type PdfLockState = 'open' | 'locked' | 'unreadable'

const isPasswordError = (e: unknown): boolean => {
  const x = e as { name?: string; message?: string } | null
  return x?.name === 'PasswordException' || /password/i.test(String(x?.message ?? ''))
}

/** 이 PDF에 열람 비밀번호가 걸려 있는지. */
export async function pdfLockState(file: File): Promise<PdfLockState> {
  try {
    const pdfjs = await loadPdfjs()
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
    void doc.cleanup?.()
    return 'open'
  } catch (e) {
    return isPasswordError(e) ? 'locked' : 'unreadable'
  }
}

export type UnlockResult = { ok: true; file: File; pages: number; totalPages: number } | { ok: false; reason: 'wrong-password' | 'error' }

/** 비밀번호로 열어 잠금 없는 PDF(쪽마다 그림)로 다시 만든다. 파일 이름은 그대로 둔다. */
export async function unlockPdf(file: File, password: string): Promise<UnlockResult> {
  let doc: Awaited<ReturnType<Awaited<ReturnType<typeof loadPdfjs>>['getDocument']>['promise']>
  try {
    const pdfjs = await loadPdfjs()
    doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), password }).promise
  } catch (e) {
    return { ok: false, reason: isPasswordError(e) ? 'wrong-password' : 'error' }
  }
  try {
    const out = await PDFDocument.create()
    const count = Math.min(UNLOCK_MAX_PAGES, doc.numPages)
    for (let i = 1; i <= count; i += 1) {
      const page = await doc.getPage(i)
      const base = page.getViewport({ scale: 1 })
      const scale = Math.min(2, MAX_SIDE / Math.max(base.width, base.height))
      const vp = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(vp.width)
      canvas.height = Math.ceil(vp.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: ctx, viewport: vp, canvas } as Parameters<typeof page.render>[0]).promise
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', JPEG_QUALITY))
      if (!blob) continue
      const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()))
      const p = out.addPage([base.width, base.height])
      p.drawImage(img, { x: 0, y: 0, width: base.width, height: base.height })
    }
    const totalPages = doc.numPages
    void doc.cleanup?.()
    if (out.getPageCount() === 0) return { ok: false, reason: 'error' }
    const bytes = await out.save()
    return { ok: true, file: new File([new Uint8Array(bytes)], file.name, { type: 'application/pdf', lastModified: Date.now() }), pages: out.getPageCount(), totalPages }
  } catch {
    return { ok: false, reason: 'error' }
  }
}
