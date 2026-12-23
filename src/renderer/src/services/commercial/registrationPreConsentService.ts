import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import { BRAND } from '@renderer/brand/brand'
import { checkPreConsentRow, type PreConsentCheck } from '@renderer/services/insurance-claim/registrationPreConsent'

/**
 * KB 고객등록 서명 저장소 (registration_pre_consents).
 * RLS: 저장=요청 담당자·대표/관리자/총무, 서명 조회·삭제=대표/관리자/총무. 서명 값은 로그에 남기지 않는다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 서명 → KB 자동 처리는 SJ 전용이다. 다른 회사 앱(별도 DB·워커 없음)에서는 서명 화면을 띄우지 않는다. */
export const KB_PRE_CONSENT_ENABLED = BRAND.isDefault

const TABLE = 'registration_pre_consents'
const OFFLINE = '서버 연결 후 사용할 수 있습니다.'

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

export interface SavePreConsentInput {
  registrationId: string
  /** 서명한 고객 이름 — 고객 정보의 이름을 그대로 쓴다 */
  signerName: string
  agreedItems: number[]
  signatureDataUrl: string
}

/** 고객 서명을 저장한다. 요청 1건에 한 번만 저장된다. */
export async function savePreConsent(input: SavePreConsentInput): Promise<{ ok: boolean; error?: string }> {
  const failed = { ok: false, error: '서명을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: OFFLINE }
    const { error } = await client.from(TABLE).insert({
      registration_id: input.registrationId,
      signer_name: input.signerName.trim(),
      agreed_items: input.agreedItems,
      signature_png: input.signatureDataUrl
    })
    if (error?.code === '23505') return { ok: false, error: '이미 서명을 받은 요청입니다.' }
    if (error?.code === '42501') return { ok: false, error: '이미 팩스가 접수됐거나 처리가 끝난 요청입니다.' }
    return error ? failed : { ok: true }
  } catch {
    return failed
  }
}

/** 총무 화면용 — 이 요청에 저장된 서명을 읽는다. 받은 서명이 없으면 check 가 null. */
export async function loadPreConsent(
  registrationId: string,
  customerName: string
): Promise<{ ok: boolean; check: PreConsentCheck | null }> {
  if (!KB_PRE_CONSENT_ENABLED) return { ok: true, check: null }
  try {
    const client = await getClient()
    if (!client) return { ok: false, check: null }
    const { data, error } = await client
      .from(TABLE)
      .select('registration_id, signer_name, agreed_items, signature_png, signed_at')
      .eq('registration_id', registrationId)
      .maybeSingle()
    if (error) return { ok: false, check: null }
    return { ok: true, check: data ? checkPreConsentRow(data, customerName) : null }
  } catch {
    return { ok: false, check: null }
  }
}

/** 다시 서명받아야 할 때 저장된 서명을 지운다. */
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

/** 동의서 팩스 접수 표시 — 'KB 승인 대기'로 바뀌고, 저장된 서명은 DB 트리거가 지운다. */
export async function markConsentFaxed(registrationId: string): Promise<{ ok: boolean }> {
  if (!KB_PRE_CONSENT_ENABLED) return { ok: true }
  try {
    const client = await getClient()
    if (!client) return { ok: false }
    const { data, error } = await client
      .from('customer_registrations')
      .update({ consent_faxed_at: new Date().toISOString() })
      .eq('id', registrationId)
      .select('id')
    return { ok: !error && Boolean(data?.length) }
  } catch {
    return { ok: false }
  }
}

export interface PreConsentStatus {
  signedAt?: string
  faxedAt?: string
}

/** 서명 받은 시각·팩스 접수 시각. 이름·서명은 내려오지 않는다. 조회 실패면 null. */
export async function loadPreConsentStatus(registrationId: string): Promise<PreConsentStatus | null> {
  try {
    const client = await getClient()
    if (!client) return null
    const { data, error } = await client.rpc('registration_pre_consent_status', { p_ids: [registrationId] })
    if (error) return null
    const row = (data as any[] | null)?.[0]
    return { signedAt: row?.signed_at ?? undefined, faxedAt: row?.faxed_at ?? undefined }
  } catch {
    return null
  }
}
