import { getSupabaseClient, initSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import type { ClaimBoxGrid, ClaimFillMask, FillItem } from '@renderer/services/files/pdfFill'

/**
 * 보험사별 공식 청구서 양식 라이브러리.
 * - 총무·관리자가 보험사 공식 양식 PDF를 등록(claim-forms 버킷 + insurer_claim_forms).
 * - FC는 그 양식을 내려받아 PDF 채우기 편집기로 작성한다.
 * - 한 번 배치한 항목 위치는 template 로 저장돼 다음부터 자동 배치된다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface TemplateSlot {
  fieldKey: string
  page: number
  xf: number
  yf: number
  sizePt?: number
  /** 텍스트가 넘지 않아야 할 칸 폭(페이지 폭 대비 비율) */
  maxWidthF?: number
  /** 최대 줄 수(기본 1). 2 이상이면 개행을 보존해 여러 줄로 그린다. */
  maxLines?: number
  /** 여러 줄 글자 블록이 넘지 않아야 할 높이(페이지 높이 비율) */
  maxHeightF?: number
  /** 박스형 글자 칸(주민번호 13칸 등) */
  boxGrid?: ClaimBoxGrid
  /** 인쇄된 안내문·라벨 자리를 흰색으로 덮는다 */
  mask?: ClaimFillMask
  /** 인쇄 라벨 접미사(병원·은행) 제거 */
  trimSuffix?: string
  kind?: 'text' | 'check' | 'signature'
  widthF?: number
  heightF?: number
}

export interface InsurerClaimForm {
  id: string
  insurer: string
  storagePath: string
  fileName: string | null
  template: TemplateSlot[]
  updatedAt: string
}

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

function mapRow(r: Record<string, any>): InsurerClaimForm {
  const tpl = Array.isArray(r.template) ? (r.template as Record<string, any>[]) : []
  return {
    id: String(r.id),
    insurer: String(r.insurer ?? ''),
    storagePath: String(r.storage_path ?? ''),
    fileName: r.file_name ?? null,
    template: tpl
      .filter((t) => typeof t.fieldKey === 'string' && Number.isFinite(Number(t.xf)) && Number.isFinite(Number(t.yf)))
      .map((t) => ({
        fieldKey: String(t.fieldKey),
        page: Number(t.page ?? 0),
        xf: Number(t.xf),
        yf: Number(t.yf),
        sizePt: t.sizePt != null ? Number(t.sizePt) : undefined,
        maxWidthF: t.maxWidthF != null && Number.isFinite(Number(t.maxWidthF)) ? Number(t.maxWidthF) : undefined,
        ...(t.maxLines != null && Number.isFinite(Number(t.maxLines)) ? { maxLines: Number(t.maxLines) } : {}),
        ...(t.maxHeightF != null && Number.isFinite(Number(t.maxHeightF)) ? { maxHeightF: Number(t.maxHeightF) } : {}),
        ...(t.boxGrid && typeof t.boxGrid === 'object' ? { boxGrid: t.boxGrid as ClaimBoxGrid } : {}),
        ...(t.mask && typeof t.mask === 'object' ? { mask: t.mask as ClaimFillMask } : {}),
        ...(typeof t.trimSuffix === 'string' && t.trimSuffix ? { trimSuffix: t.trimSuffix } : {}),
        ...(t.kind === 'check' || t.kind === 'signature' ? { kind: t.kind as 'check' | 'signature' } : {}),
        ...(t.widthF != null && Number.isFinite(Number(t.widthF)) ? { widthF: Number(t.widthF) } : {}),
        ...(t.heightF != null && Number.isFinite(Number(t.heightF)) ? { heightF: Number(t.heightF) } : {})
      })),
    updatedAt: String(r.updated_at ?? '')
  }
}

export async function listClaimForms(): Promise<InsurerClaimForm[]> {
  const c = await getClient()
  if (!c) return []
  try {
    const { data, error } = await c.from('insurer_claim_forms').select('id, insurer, storage_path, file_name, template, updated_at').order('insurer')
    if (error) return []
    return ((data as any[]) ?? []).map(mapRow)
  } catch {
    return []
  }
}

/** 보험사 공식 양식 PDF 등록(같은 보험사면 교체). 대표·관리자·총무만 가능(RLS). */
export async function uploadClaimForm(insurer: string, file: File): Promise<{ ok: boolean; error?: string }> {
  const name = insurer.trim()
  if (!name) return { ok: false, error: '보험사 이름을 먼저 입력해주세요.' }
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) return { ok: false, error: 'PDF 파일만 등록할 수 있습니다.' }
  if (file.size > 15 * 1024 * 1024) return { ok: false, error: '파일이 15MB를 넘습니다.' }
  const c = await getClient()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const me = (await c.auth.getUser()).data?.user?.id ?? null
    const path = `${Date.now()}_${Math.floor(Math.random() * 1e6)}.pdf`
    const up = await c.storage.from('claim-forms').upload(path, file, { upsert: false, contentType: 'application/pdf' })
    if (up.error) return { ok: false, error: '양식 업로드에 실패했습니다. (등록은 대표·관리자·총무만 가능)' }
    // 같은 보험사 양식이 있으면 교체 — 새 PDF는 칸 위치가 다르므로 template 은 초기화한다.
    const { data: prev } = await c.from('insurer_claim_forms').select('id, storage_path').eq('insurer', name).maybeSingle()
    const row = { insurer: name, storage_path: path, file_name: file.name.slice(0, 120), template: [], updated_by: me, updated_at: new Date().toISOString() }
    const { error } = prev ? await c.from('insurer_claim_forms').update(row).eq('id', prev.id) : await c.from('insurer_claim_forms').insert(row)
    if (error) {
      await c.storage.from('claim-forms').remove([path])
      return { ok: false, error: '양식 등록에 실패했습니다. (등록은 대표·관리자·총무만 가능)' }
    }
    if (prev?.storage_path) await c.storage.from('claim-forms').remove([String(prev.storage_path)])
    return { ok: true }
  } catch {
    return { ok: false, error: '양식 등록 중 오류가 발생했습니다.' }
  }
}

export async function downloadClaimForm(form: InsurerClaimForm): Promise<{ ok: boolean; data?: ArrayBuffer; error?: string }> {
  const c = await getClient()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { data, error } = await c.storage.from('claim-forms').download(form.storagePath)
    if (error || !data) return { ok: false, error: '양식 파일을 불러오지 못했습니다.' }
    return { ok: true, data: await (data as Blob).arrayBuffer() }
  } catch {
    return { ok: false, error: '양식 파일을 불러오지 못했습니다.' }
  }
}

/**
 * 편집기에서 배치한 항목 중 글자 항목(fieldKey 있음)만 위치 템플릿으로 저장.
 * 서명 이미지(dataUrl)·체크 항목은 절대 저장하지 않는다(서명은 메모리 전용).
 */
export async function saveClaimFormTemplate(formId: string, items: FillItem[]): Promise<void> {
  const slots: TemplateSlot[] = items
    .filter((i) => (i.kind === 'text' || i.kind === undefined) && i.fieldKey && !i.signatureDataUrl)
    .map((i) => ({
      fieldKey: i.fieldKey as string,
      page: i.page,
      xf: i.xf,
      yf: i.yf,
      sizePt: i.sizePt,
      ...(typeof i.maxWidthF === 'number' && i.maxWidthF > 0 ? { maxWidthF: i.maxWidthF } : {}),
      ...(i.maxLines !== undefined ? { maxLines: i.maxLines } : {}),
      ...(i.maxHeightF !== undefined ? { maxHeightF: i.maxHeightF } : {}),
      ...(i.boxGrid ? { boxGrid: i.boxGrid } : {}),
      ...(i.mask ? { mask: i.mask } : {})
    }))
  if (slots.length === 0) return
  const c = await getClient()
  if (!c) return
  try {
    await c.from('insurer_claim_forms').update({ template: slots, updated_at: new Date().toISOString() }).eq('id', formId)
  } catch {
    /* 템플릿 저장 실패는 작성 결과에 영향 없음 */
  }
}

/** 저장된 위치 템플릿 + 현재 입력값 → 편집기 초기 항목. 값이 빈 항목은 건너뛴다. */
export function templateToItems(template: TemplateSlot[], values: Record<string, string>): FillItem[] {
  return template
    .filter((t) => (values[t.fieldKey] ?? '').trim())
    .map((t, i) => ({
      id: `tpl-${i}-${t.fieldKey}`,
      page: t.page,
      xf: t.xf,
      yf: t.yf,
      kind: 'text' as const,
      text: values[t.fieldKey].trim(),
      sizePt: t.sizePt,
      maxWidthF: t.maxWidthF,
      fieldKey: t.fieldKey
    }))
}

export async function deleteClaimForm(form: InsurerClaimForm): Promise<{ ok: boolean; error?: string }> {
  const c = await getClient()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await c.from('insurer_claim_forms').delete().eq('id', form.id)
    if (error) return { ok: false, error: '삭제에 실패했습니다.' }
    await c.storage.from('claim-forms').remove([form.storagePath])
    return { ok: true }
  } catch {
    return { ok: false, error: '삭제 중 오류가 발생했습니다.' }
  }
}
