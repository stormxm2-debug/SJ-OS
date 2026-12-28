import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { PDFDocument } from 'pdf-lib'

/**
 * 이미 만들어 둔 동의서 PDF 찾기 — 동의서까지 만들고 팩스에서만 멈춘 요청은 KB 화면(로그인·인증번호·동의서 출력)을
 * 다시 거치지 않고 저장된 파일로 팩스만 보낸다.
 *
 * 다른 고객의 동의서를 보내지 않도록 처리 요약(logs/summaries)에 적힌 요청 ID 로만 찾고, 하나라도 어긋나면 쓰지 않는다.
 *   · 같은 요청 ID·보험사, 실제 실행(DRY_RUN 아님)에서 서명까지 채워진 파일
 *   · 지금 서명으로 만든 파일: consentMark 가 같다. 이 값이 없던 예전 요약은 서명한 뒤에 처리를 시작한 것만
 *   · 파일 이름의 고객 이름이 지금 고객 이름과 같고, PDF 가 열리며 쪽수가 요약과 같다
 */
export interface SavedConsent<S> {
  path: string
  stamp: S
}

interface SummaryLike<S> {
  at?: string
  dryRun?: boolean
  insurerKey?: string
  registrationId?: string
  consentMark?: string
  stamp?: S
}

export async function findSavedConsentPdf<S extends { outputPath: string; pageCount: number; signatureIncluded: boolean }>(args: {
  logDir: string
  outDir: string
  insurerKey: string
  registrationId: string
  /** 파일 이름 앞부분 — `{보험사}고객등록동의서_{고객}_` */
  filePrefix: string
  signedAt: string
  /** 지금 서명의 확인번호(faxSignatureMark) */
  mark: string
}): Promise<SavedConsent<S> | null> {
  const signedMs = Date.parse(args.signedAt)
  if (!args.registrationId || !args.mark || !Number.isFinite(signedMs)) return null
  const dir = join(args.logDir, 'summaries')
  let names: string[]
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json') && n.includes(args.registrationId))
  } catch {
    return null
  }
  const found: { at: number; stamp: S }[] = []
  for (const name of names) {
    try {
      const s = JSON.parse(readFileSync(join(dir, name), 'utf8')) as SummaryLike<S>
      const at = Date.parse(String(s.at ?? ''))
      if (s.registrationId !== args.registrationId || s.insurerKey !== args.insurerKey || s.dryRun !== false) continue
      if (!s.stamp?.signatureIncluded || !s.stamp.outputPath || !Number.isFinite(at)) continue
      if (s.consentMark ? s.consentMark !== args.mark : at <= signedMs) continue
      found.push({ at, stamp: s.stamp })
    } catch {
      // 깨진 요약은 건너뛴다
    }
  }
  found.sort((a, b) => b.at - a.at)
  for (const { stamp } of found) {
    // 요약에 적힌 폴더가 아니라 지금 설정된 저장 폴더에서만 찾는다.
    const file = basename(stamp.outputPath.replace(/\\/g, '/'))
    if (!file.startsWith(args.filePrefix) || !/^\d{8}_\d{6}\.pdf$/.test(file.slice(args.filePrefix.length))) continue
    const path = join(args.outDir, file)
    try {
      const doc = await PDFDocument.load(readFileSync(path))
      if (doc.getPageCount() !== stamp.pageCount) continue
      return { path, stamp: { ...stamp, outputPath: path } }
    } catch {
      // 지워졌거나 열리지 않는 파일은 쓰지 않는다
    }
  }
  return null
}
