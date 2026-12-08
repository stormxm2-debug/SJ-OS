import { getSupabaseClient, initSupabaseClient } from './supabaseClient'

/**
 * AI 교육자료 스튜디오 — 영상/유튜브 대본/텍스트를 AI가 세밀 분석해 FC 교육자료로.
 * - 영상: training-videos 버킷에 업로드 → training-analyze(엣지)가 Whisper 전사 + gpt-4o 분석.
 * - 생성 결과는 training_materials 에 저장(전 직원 열람 — 교육 라이브러리).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface TrainingAnalysis {
  title?: string
  oneLine?: string
  summary?: string[]
  detailed?: { heading: string; body: string }[]
  terms?: { term: string; easy: string }[]
  fieldUse?: string[]
  scripts?: string[]
  cautions?: string[]
  quiz?: { q: string; a: string }[]
  timeline?: { time: string; point: string }[]
}

export interface TrainingMaterial {
  id: string
  ownerStaffId: string
  ownerName: string | null
  title: string
  sourceType: 'video' | 'youtube' | 'text'
  sourceUrl: string | null
  storagePath: string | null
  transcript: string | null
  analysis: TrainingAnalysis | null
  createdAt: string
}

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}
async function uid(c: any): Promise<string | null> {
  try {
    return (await c.auth.getUser()).data?.user?.id ?? null
  } catch {
    return null
  }
}

function mapRow(r: Record<string, any>): TrainingMaterial {
  return {
    id: String(r.id),
    ownerStaffId: String(r.owner_staff_id ?? ''),
    ownerName: r.owner_name ?? null,
    title: String(r.title ?? ''),
    sourceType: (r.source_type as TrainingMaterial['sourceType']) ?? 'text',
    sourceUrl: r.source_url ?? null,
    storagePath: r.storage_path ?? null,
    transcript: r.transcript ?? null,
    analysis: (r.analysis as TrainingAnalysis | null) ?? null,
    createdAt: String(r.created_at ?? '')
  }
}

/** 교육자료 목록 (최신순, 전 직원 열람). */
export async function listTrainingMaterials(): Promise<{ ok: boolean; items: TrainingMaterial[]; error?: string }> {
  const c = await getClient()
  if (!c) return { ok: false, items: [], error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { data, error } = await c
      .from('training_materials')
      .select('id, owner_staff_id, owner_name, title, source_type, source_url, storage_path, transcript, analysis, created_at')
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) return { ok: false, items: [], error: '목록을 불러오지 못했습니다.' }
    return { ok: true, items: ((data as any[]) ?? []).map(mapRow) }
  } catch {
    return { ok: false, items: [], error: '목록을 불러오지 못했습니다.' }
  }
}

/** 영상 파일을 training-videos 버킷에 업로드하고 경로를 돌려준다. */
export async function uploadTrainingVideo(file: File, onProgress?: (pct: number) => void): Promise<{ ok: boolean; path?: string; error?: string }> {
  const c = await getClient()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(c)
  if (!me) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  const safe = file.name.replace(/[^\w.\-가-힣]/g, '_').slice(-60)
  const path = `${me}/${Date.now()}_${safe}`
  try {
    onProgress?.(10)
    const { error } = await c.storage.from('training-videos').upload(path, file, { upsert: false, contentType: file.type || 'video/mp4' })
    if (error) return { ok: false, error: '영상 업로드에 실패했습니다.' }
    onProgress?.(100)
    return { ok: true, path }
  } catch {
    return { ok: false, error: '영상 업로드 중 오류가 발생했습니다.' }
  }
}

export type AnalyzeInput =
  | { source: 'video'; storagePath: string; title?: string }
  | { source: 'youtube'; url: string; transcript: string; title?: string }
  | { source: 'text'; text: string; title?: string }

/** AI 분석 호출 (엣지 training-analyze). */
export async function analyzeTraining(input: AnalyzeInput): Promise<{ ok: boolean; transcript?: string; analysis?: TrainingAnalysis; error?: string; code?: string }> {
  const c = await getClient()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const res = await c.functions.invoke('training-analyze', { body: input })
    const data = (res?.data ?? {}) as { success?: boolean; transcript?: string; analysis?: TrainingAnalysis; error?: string; code?: string }
    if (res?.error && !data?.success) {
      // 엣지가 4xx/5xx면 invoke가 error를 채운다. 본문의 메시지를 우선 사용.
      let msg = '분석에 실패했습니다.'
      let code: string | undefined
      try {
        const ctx = (res.error as any)?.context
        const parsed = ctx ? JSON.parse(await ctx.text()) : null
        if (parsed?.error) msg = parsed.error
        if (parsed?.code) code = parsed.code
      } catch {
        /* ignore */
      }
      return { ok: false, error: msg, code }
    }
    if (!data?.success) return { ok: false, error: data?.error ?? '분석에 실패했습니다.', code: data?.code }
    return { ok: true, transcript: data.transcript, analysis: data.analysis }
  } catch {
    return { ok: false, error: '분석 중 오류가 발생했습니다.' }
  }
}

/** 분석 결과를 교육 라이브러리에 저장. */
export async function saveTrainingMaterial(input: {
  title: string
  sourceType: 'video' | 'youtube' | 'text'
  sourceUrl?: string
  storagePath?: string
  transcript?: string
  analysis?: TrainingAnalysis
  ownerName?: string
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const c = await getClient()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(c)
  if (!me) return { ok: false, error: '로그인 후 사용할 수 있습니다.' }
  try {
    const { data, error } = await c
      .from('training_materials')
      .insert({
        owner_staff_id: me,
        owner_name: input.ownerName ?? null,
        title: input.title.slice(0, 200),
        source_type: input.sourceType,
        source_url: input.sourceUrl ?? null,
        storage_path: input.storagePath ?? null,
        transcript: input.transcript ?? null,
        analysis: input.analysis ?? null
      })
      .select('id')
      .single()
    if (error) return { ok: false, error: '저장에 실패했습니다.' }
    return { ok: true, id: data?.id ? String(data.id) : undefined }
  } catch {
    return { ok: false, error: '저장 중 오류가 발생했습니다.' }
  }
}

export async function deleteTrainingMaterial(id: string): Promise<{ ok: boolean; error?: string }> {
  const c = await getClient()
  if (!c) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await c.from('training_materials').delete().eq('id', id)
    if (error) return { ok: false, error: '삭제에 실패했습니다.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '삭제 중 오류가 발생했습니다.' }
  }
}
