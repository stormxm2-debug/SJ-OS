import { getSupabaseClient, initSupabaseClient } from './supabaseClient'

/**
 * SJ마케팅 — 대표 PC의 SJ마케팅 서버가 Supabase에 올린 가상 회사 기록을 읽고,
 * 관리자 명령을 sj_marketing_commands 에 넣는다. 실행은 PC가 가져가서 한다.
 *
 * SECURITY: anon public client only (never service_role). RLS: owner/admin 만 읽기,
 * 명령은 status='queued' 새 행만 넣을 수 있다. 상태·결과·비용은 PC만 적는다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SjTeam { id: string; name: string; does?: string; why?: string; tools?: string[] }
export interface SjIdea { id: string; title: string; from?: string[]; status?: string; why?: string }
export interface SjTask { id: number; title: string; team: string; output?: string; status: string; idea?: string | null; note?: string }
export interface SjMeeting { id: string; date: string; title: string; file?: string; decisions?: string[]; open?: string[] }
export interface SjAsk { id: number; type: string; key: string; q: string; options?: string[]; from?: string; status: string; answer?: string; cand?: { v: string; file?: string } | null }
export interface SjFact { k: string; v: string; at?: string; by?: string }
export interface SjCompanyData {
  name?: string; kind?: string; oneLine?: string; test?: boolean; status?: string; teamPick?: string
  teams?: SjTeam[]; ideas?: SjIdea[]; tasks?: SjTask[]; meetings?: SjMeeting[]; asks?: SjAsk[]; facts?: SjFact[]
  log?: { at: string; what: string }[]
}
export interface SjCompany { id: string; name: string; data: SjCompanyData; docs: string[]; updatedAt: string }
export interface SjCatalogTeam { id: string; name: string; dept: string; does?: string }
export interface SjStatus {
  heartbeat: string | null
  info: {
    loggedIn?: boolean
    /** 로그인 필요 이유 (예: "로그인 만료 (2026-12-31)") */
    authWhy?: string | null
    /** 대표 PC의 Claude Code 로그인 만료 시각 (ISO) */
    loginExpiresAt?: string | null
    current?: { title: string; state: string; started?: string } | null
    queue?: string[]
    teams?: SjCatalogTeam[]
  }
}
export type SjCommandKind = 'company' | 'meeting' | 'work' | 'apply' | 'digest' | 'answer' | 'stop'
export interface SjCommand {
  id: string; kind: SjCommandKind; payload: Record<string, unknown>; status: string
  jobId: string | null; result: string | null; cost: number | null; createdAt: string; updatedAt: string
}
export type SjResult<T> = { ok: true; data: T } | { ok: false; message: string }

async function client(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}
const NOT_READY = 'Supabase에 연결되지 않았습니다. 로그인 상태를 확인해 주세요.'
const msg = (e: any): string => String(e?.message ?? e ?? '오류')

export const SJ_TABLES = ['sj_marketing_companies', 'sj_marketing_commands', 'sj_marketing_status']

export async function listCompanies(): Promise<SjResult<SjCompany[]>> {
  const c = await client(); if (!c) return { ok: false, message: NOT_READY }
  const { data, error } = await c.from('sj_marketing_companies').select('id, name, data, docs, updated_at').order('updated_at', { ascending: false })
  if (error) return { ok: false, message: msg(error) }
  return { ok: true, data: (data ?? []).map((r: any) => ({ id: String(r.id), name: String(r.name ?? r.id), data: (r.data ?? {}) as SjCompanyData, docs: Array.isArray(r.docs) ? r.docs.map(String) : [], updatedAt: String(r.updated_at ?? '') })) }
}

export async function readDoc(companyId: string, path: string): Promise<SjResult<string>> {
  const c = await client(); if (!c) return { ok: false, message: NOT_READY }
  const { data, error } = await c.from('sj_marketing_docs').select('content').eq('company_id', companyId).eq('path', path).maybeSingle()
  if (error) return { ok: false, message: msg(error) }
  return data ? { ok: true, data: String(data.content ?? '') } : { ok: false, message: '아직 올라오지 않은 문서입니다.' }
}

export async function getStatus(): Promise<SjResult<SjStatus>> {
  const c = await client(); if (!c) return { ok: false, message: NOT_READY }
  const { data, error } = await c.from('sj_marketing_status').select('heartbeat, info').eq('id', 1).maybeSingle()
  if (error) return { ok: false, message: msg(error) }
  return { ok: true, data: { heartbeat: data?.heartbeat ?? null, info: (data?.info ?? {}) as SjStatus['info'] } }
}

export async function listCommands(limit = 30): Promise<SjResult<SjCommand[]>> {
  const c = await client(); if (!c) return { ok: false, message: NOT_READY }
  const { data, error } = await c.from('sj_marketing_commands').select('id, kind, payload, status, job_id, result, cost, created_at, updated_at').order('created_at', { ascending: false }).limit(limit)
  if (error) return { ok: false, message: msg(error) }
  return { ok: true, data: (data ?? []).map((r: any) => ({ id: String(r.id), kind: r.kind, payload: r.payload ?? {}, status: String(r.status), jobId: r.job_id ?? null, result: r.result ?? null, cost: r.cost == null ? null : Number(r.cost), createdAt: String(r.created_at ?? ''), updatedAt: String(r.updated_at ?? '') })) }
}

export async function sendCommand(kind: SjCommandKind, payload: Record<string, unknown>): Promise<SjResult<true>> {
  const c = await client(); if (!c) return { ok: false, message: NOT_READY }
  const { data: s } = await c.auth.getSession()
  const uid = s?.session?.user?.id
  if (!uid) return { ok: false, message: '로그인이 필요합니다.' }
  const { error } = await c.from('sj_marketing_commands').insert({ kind, payload, created_by: uid })
  if (error) return { ok: false, message: msg(error) }
  return { ok: true, data: true }
}

/** PC가 1분 안에 신호를 보냈으면 연결된 것으로 본다. */
export function pcOnline(s: SjStatus | null): boolean {
  if (!s?.heartbeat) return false
  return Date.now() - new Date(s.heartbeat).getTime() < 90_000
}
