/**
 * 보안(암호화)된 PDF 처리 규칙.
 *
 * pdf-lib 는 암호화된 PDF 를 복호화하지 못한다. `ignoreEncryption: true` 로 열리기는 하지만
 *  - copyPages 로 옮기면 쪽수만 맞고 내용이 빈 쪽이 되고
 *  - 위에 그려 save() 하면 열리지 않는 파일이 나온다 (둘 다 오류가 나지 않는다).
 * 그래서 pdf-lib 로 복사·채우기 전에 `isEncrypted` 를 보고 멈춘 뒤, 어느 파일인지 안내한다.
 *
 * pdf.js 로 쪽을 그림으로 바꿔 넣는 방법은 서류 합치기에는 쓰지 않는다. cMap 을 싣지 않은 지금 구성에서는
 * 폰트를 내장하지 않은 한글 PDF 가 오류 없이 빈 쪽으로 그려져 같은 사고가 난다.
 */

const PROTECTED_PDF_ERROR_NAME = 'ProtectedPdfError'
const PROTECTED_PDF_PHRASE = '보안이 걸린 PDF'

/** 보안 PDF 안내 문구 — 파일 이름을 알면 어느 파일인지 함께 알려 준다. */
export function protectedPdfMessage(fileName?: string | string[] | null): string {
  const names = (Array.isArray(fileName) ? fileName : [fileName]).filter((n): n is string => Boolean(n?.trim()))
  const subject = names.length > 0 ? `${names.map((n) => `"${n}"`).join(', ')} 파일은 ` : ''
  return `${subject}${PROTECTED_PDF_PHRASE}라 그대로 쓰면 내용이 빠지거나 파일이 깨집니다. PDF를 열어 인쇄 → "Microsoft Print to PDF"로 다시 저장한 파일을 사용해 주세요.`
}

/** 서비스가 문자열로 돌려준 오류가 보안 PDF 안내인지 (화면에서 뒤에 붙일 안내를 고를 때). */
export function isProtectedPdfMessage(text: string): boolean {
  return text.includes(PROTECTED_PDF_PHRASE)
}

export class ProtectedPdfError extends Error {
  constructor(fileName?: string | string[] | null) {
    super(protectedPdfMessage(fileName))
    this.name = PROTECTED_PDF_ERROR_NAME
  }
}

export function isProtectedPdfError(err: unknown): err is ProtectedPdfError {
  return (err as { name?: string } | null)?.name === PROTECTED_PDF_ERROR_NAME
}
