import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import {
  checkPreConsentRow,
  isKbPreConsentReady,
  KB_CONSENT_FORM_VERSION,
  type PreConsentCheck
} from '@renderer/services/insurance-claim/registrationPreConsent'

/**
 * KB 고객등록 사전 동의 저장소 (registration_pre_consents).
 * RLS: 저장=요청을 올린 담당자, 서명 조회·삭제=대표/관리자/총무. 서명 값은 로그에 남기지 않는다.
 * 동의서 문구가 준비되기 전(isKbPreConsentReady=false)에는 서버를 부르지 않는다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const TABLE = 'registration_pre_consents'
const OFFLINE = '서버 연결 후 사용할 수 있습니다.'

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

export interface SavePreConsentInput {
  registrationId: string
  signerName: string
  agreedItems: number[]
  signatureDataUrl: string
}

/** 고객이 남긴 동의·이름·서명을 저장한다. 요청 1건에 한 번만 저장된다. */
export async function savePreConsent(input: SavePreConsentInput): Promise<{ ok: boolean; error?: string }> {
  if (!isKbPreConsentReady()) return { ok: false, error: '동의서 문구가 준비되지 않아 서명을 받을 수 없습니다.' }
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: OFFLINE }
    const { error } = await client.from(TABLE).insert({
      registration_id: input.registrationId,
      signer_name: input.signerName.trim(),
      form_version: KB_CONSENT_FORM_VERSION,
      agreed_items: input.agreedItems,
      signature_png: input.signatureDataUrl
    })
    if (error?.code === '23505') return { ok: false, error: '이미 서명을 받은 요청입니다.' }
    if (error) return { ok: false, error: '서명을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '서명을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  }
}

/** 총무 화면용 — 이 요청의 사전 동의를 읽는다. 받은 서명이 없으면 check 가 null. */
export async function loadPreConsent(
  registrationId: string,
  customerName: string
): Promise<{ ok: boolean; check: PreConsentCheck | null; error?: string }> {
  if (!isKbPreConsentReady()) return { ok: true, check: null }
  try {
    const client = await getClient()
    if (!client) return { ok: false, check: null, error: OFFLINE }
    const { data, error } = await client
      .from(TABLE)
      .select('registration_id, signer_name, form_version, agreed_items, signature_png, signed_at')
      .eq('registration_id', registrationId)
      .maybeSingle()
    if (error) return { ok: false, check: null, error: '고객 서명을 불러오지 못했습니다.' }
    return { ok: true, check: data ? checkPreConsentRow(data, { customerName }) : null }
  } catch {
    return { ok: false, check: null, error: '고객 서명을 불러오지 못했습니다.' }
  }
}

/** 팩스 접수 후 또는 다시 받아야 할 때 저장된 서명을 지운다. */
export async function deletePreConsent(registrationId: string): Promise<{ ok: boolean; error?: string }> {
  const failed = { ok: false, error: '저장된 고객 서명을 지우지 못했습니다.' }
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: OFFLINE }
    // RLS 로 막히면 오류 없이 0건이 되므로, 실제로 지워진 행을 확인한다.
    const { data, error } = await client.from(TABLE).delete().eq('registration_id', registrationId).select('registration_id')
    return error || !data?.length ? failed : { ok: true }
  } catch {
    return failed
  }
}

/** 담당자 화면용 — 서명을 받은 요청 id → 받은 시각. 이름·서명은 내려오지 않는다. */
export async function loadPreConsentStatus(ids: string[]): Promise<{ ok: boolean; signedAt: Record<string, string> }> {
  if (!isKbPreConsentReady() || ids.length === 0) return { ok: true, signedAt: {} }
  try {
    const client = await getClient()
    if (!client) return { ok: false, signedAt: {} }
    const { data, error } = await client.rpc('registration_pre_consent_status', { p_ids: ids })
    if (error) return { ok: false, signedAt: {} }
    return {
      ok: true,
      signedAt: Object.fromEntries(((data as any[]) ?? []).map((r) => [String(r.registration_id), String(r.signed_at)]))
    }
  } catch {
    return { ok: false, signedAt: {} }
  }
}
