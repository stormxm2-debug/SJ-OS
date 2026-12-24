import { getFunctionsBaseUrl, getSupabaseAnonKey, getSupabaseClient, initSupabaseClient } from './supabaseClient'
import { chunkRanges } from './coverageChunks'
import { ProtectedPdfError, isProtectedPdfError } from '@renderer/services/files/pdfProtection'
import { defaultItemsFor, endDate, isLifeInsurer, normalizeStart, type LifeRow, type RegisterCall } from './lifePolicyEntry'

/**
 * 생명보험 가입내역 등록 — 서버 호출.
 *  - readPolicyList: KB 보장분석표(가입시기) PDF·사진에서 계약 목록(보험사·상품·가입일)을 읽는다.
 *  - registerLifeAlarms: 직원이 확인한 줄을 담당 FC 앞으로 면책 알람에 등록한다
 *    (증권 보관함과 같은 policy-exemption-register 사용 — 총무·대표·관리자).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const MAX_MB = 20
const CHUNK_PAGES = 4

const rid = (): string => (crypto as { randomUUID?: () => string }).randomUUID?.() ?? `${Date.now()}-${Math.random()}`

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result ?? '').replace(/^data:[^,]*,/, ''))
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(blob)
  })
}

type Part = { name: string; data: string; mediaType: string }

async function partsOf(file: File): Promise<Part[]> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  if (!isPdf) return [{ name: file.name, data: await toBase64(file), mediaType: /png$/i.test(file.type) ? 'image/png' : /webp$/i.test(file.type) ? 'image/webp' : 'image/jpeg' }]
  try {
    const { PDFDocument } = await import('pdf-lib')
    const src = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true })
    const total = src.getPageCount()
    if (total > CHUNK_PAGES) {
      // 보안 PDF를 쪽별로 나누면 빈 쪽이 나가 계약이 없는 것처럼 읽힌다
      if (src.isEncrypted) throw new ProtectedPdfError(file.name)
      const parts: Part[] = []
      for (const pages of chunkRanges(total, CHUNK_PAGES)) {
        const out = await PDFDocument.create()
        ;(await out.copyPages(src, pages)).forEach((pg) => out.addPage(pg))
        parts.push({ name: file.name, data: await toBase64(new Blob([(await out.save()) as BlobPart], { type: 'application/pdf' })), mediaType: 'application/pdf' })
      }
      return parts
    }
  } catch (e) {
    if (isProtectedPdfError(e)) throw e
    /* 통째로 보낸다 */
  }
  return [{ name: file.name, data: await toBase64(file), mediaType: 'application/pdf' }]
}

/** 보장분석표 파일들 → 계약 줄. 생명보험사 줄만 기본으로 켜 둔다. */
export async function readPolicyList(files: File[], onProgress?: (done: number, total: number) => void): Promise<{ ok: boolean; rows?: LifeRow[]; error?: string }> {
  const base = getFunctionsBaseUrl()
  const anon = getSupabaseAnonKey()
  if (!base || !anon) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  for (const f of files) {
    const okType = f.type === 'application/pdf' || f.type.startsWith('image/') || /\.(pdf|jpe?g|png|webp)$/i.test(f.name)
    if (!okType) return { ok: false, error: `"${f.name}" 은 PDF 또는 사진만 됩니다.` }
    if (f.size > MAX_MB * 1024 * 1024) return { ok: false, error: `"${f.name}" 파일은 ${MAX_MB}MB 이하여야 합니다.` }
  }
  await initSupabaseClient()
  const c = getSupabaseClient() as any
  const { data: sess } = (await c?.auth?.getSession?.()) ?? {}
  const token = sess?.session?.access_token ?? anon

  const parts: Part[] = []
  try {
    for (const f of files) parts.push(...(await partsOf(f)))
  } catch (e) {
    return { ok: false, error: isProtectedPdfError(e) ? e.message : '파일을 읽지 못했습니다. 다시 골라 주세요.' }
  }

  const found: { insurer: string | null; productName: string | null; startDate: string | null }[] = []
  let done = 0
  onProgress?.(0, parts.length)
  for (const part of parts) {
    let lastErr = ''
    let got = false
    for (let attempt = 0; attempt < 2 && !got; attempt += 1) {
      try {
        const res = await fetch(`${base}/policy-list-extract`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${token}` },
          body: JSON.stringify({ files: [part] })
        })
        const data = (await res.json().catch(() => null)) as { success?: boolean; contracts?: typeof found; error?: string } | null
        if (res.ok && data?.success && Array.isArray(data.contracts)) {
          found.push(...data.contracts)
          got = true
        } else lastErr = data?.error ?? `판독 실패 (HTTP ${res.status})`
      } catch {
        lastErr = '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'
      }
    }
    if (!got) return { ok: false, error: lastErr }
    done += 1
    onProgress?.(done, parts.length)
  }

  // 같은 계약이 묶음마다 반복되면 한 번만
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const seen = new Set<string>()
  const rows: LifeRow[] = []
  for (const f of found) {
    const insurer = (f.insurer ?? '').trim()
    const productName = (f.productName ?? '').trim()
    const start = normalizeStart(f.startDate)
    const key = `${insurer.replace(/\s/g, '')}|${productName.replace(/\s/g, '')}|${start.date}`
    if (seen.has(key)) continue
    seen.add(key)
    const life = isLifeInsurer(insurer)
    // 가입한 지 2년이 넘은 계약은 걸 알람이 이미 다 지났으므로 꺼 둔다(필요하면 직원이 켠다)
    const stillRuns = !start.date || endDate(start.date, 730) > today
    const on = life && stillRuns
    rows.push({ id: rid(), on, insurer, productName, startDate: start.date, dayGuessed: start.guessed, items: on ? defaultItemsFor(productName) : [] })
  }
  if (rows.length === 0) return { ok: false, error: '자료에서 가입한 보험 계약을 찾지 못했습니다. 가입시기(계약 목록) 표가 보이는 쪽을 올리거나 아래에서 직접 입력해 주세요.' }
  return { ok: true, rows }
}

/** 확인한 줄을 담당 FC 앞으로 면책 알람에 등록한다. 등록된 알람 수를 돌려준다. */
export async function registerLifeAlarms(customerId: string, calls: RegisterCall[]): Promise<{ ok: boolean; count: number; error?: string }> {
  await initSupabaseClient()
  const c = getSupabaseClient() as any
  if (!c) return { ok: false, count: 0, error: '서버 연결 후 사용할 수 있습니다.' }
  let count = 0
  for (const call of calls) {
    try {
      const res = await c.functions.invoke('policy-exemption-register', {
        body: { customerId, startDate: call.startDate, insurer: call.insurer, productName: call.productName, items: call.items.map((it) => ({ ...it, basis: 'standard' })) }
      })
      if (res.error || !(res.data as any)?.ok) {
        let msg = (res.data as any)?.error as string | undefined
        if (!msg && res.error?.context?.json) msg = ((await res.error.context.json().catch(() => null)) as any)?.error
        return { ok: false, count, error: `${call.insurer}: ${msg ?? '면책 알람 등록에 실패했습니다.'}` }
      }
      count += call.items.length
    } catch {
      return { ok: false, count, error: `${call.insurer}: 면책 알람 등록 중 오류가 발생했습니다.` }
    }
  }
  return { ok: true, count }
}

export function blankRow(): LifeRow {
  return { id: rid(), on: true, insurer: '', productName: '', startDate: '', items: [] }
}
