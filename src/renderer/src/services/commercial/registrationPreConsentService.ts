import { getSupabaseClient, initSupabaseClient } from './supabaseClient'
import {
  buildRegistrationFaxResendNote,
  faxSignatureMark,
  humanRegistrationMemo
} from '@shared/insurance/registrationFaxNote'
import { checkPreConsentRow, type GuardianConsent, type PreConsentCheck } from '@renderer/services/insurance-claim/registrationPreConsent'

/**
 * 손해보험 11곳 고객등록 **일괄** 서명 저장소 (registration_pre_consents).
 * 요청 1건에 서명 1개 — 그 요청에 포함된 모든 손해보험사 동의서가 같은 서명을 재사용한다.
 * RLS: 저장=요청 담당자·대표/관리자/총무, 서명 조회·삭제=대표/관리자/총무. 서명 값은 로그에 남기지 않는다.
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
  /** 서명한 고객 이름 — 고객 정보의 이름을 그대로 쓴다 */
  signerName: string
  agreedItems: number[]
  /** 본인 서명 — 만 14세 미만은 비우고 guardian 을 준다 */
  signatureDataUrl?: string
  /** 만 14세 미만 고객의 법정대리인(부모) 서명 */
  guardian?: GuardianConsent
}

export type SavePreConsentCode = 'AGREED_ITEMS_LIMIT'

/**
 * 동의 항목이 10곳 이상인 보험사(농협 10 · DB 11 · 롯데·한화 12 …)의 일괄 서명은
 * 1~12를 저장해야 한다. 운영 DB 에 20261224_registration_pre_consents_max12.sql 이
 * 아직 적용되지 않았으면 이 안내를 보여 준다(조용히 덜 저장하지 않는다).
 */
export const PRE_CONSENT_MAX12_HINT =
  '동의 항목이 10곳 이상인 보험사가 포함되어 있어 저장하지 못했습니다. 운영 DB에 supabase/migrations/20261224_registration_pre_consents_max12.sql 마이그레이션을 적용한 뒤 다시 시도해 주세요. 그 전까지는 이 화면의 [서명(인)] 패드로 동의서를 채워 모바일팩스용 PDF로 저장할 수 있습니다.'

/** 고객 서명을 저장한다. 요청 1건에 한 번만 저장되며 요청의 모든 손해보험사가 함께 쓴다. */
export async function savePreConsent(
  input: SavePreConsentInput
): Promise<{ ok: boolean; error?: string; code?: SavePreConsentCode }> {
  const failed = { ok: false, error: '서명을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: OFFLINE }
    const { error } = await client.from(TABLE).insert({
      registration_id: input.registrationId,
      signer_name: input.signerName.trim(),
      agreed_items: input.agreedItems,
      signature_png: input.signatureDataUrl ?? null,
      ...(input.guardian
        ? {
            guardian_name: input.guardian.name.trim(),
            guardian_relation: input.guardian.relation,
            guardian_signature_png: input.guardian.signatureDataUrl
          }
        : {})
    })
    if (error?.code === '23505' && input.guardian) {
      // 아이 본인 서명만 받아 둔 요청 — 그 기록에 부모 서명을 더한다.
      const added = await client.rpc('registration_add_guardian_signature', {
        p_registration_id: input.registrationId,
        p_name: input.guardian.name.trim(),
        p_relation: input.guardian.relation,
        p_signature_png: input.guardian.signatureDataUrl,
        p_agreed_items: input.agreedItems
      })
      if (added.error) return failed
      return added.data === true ? { ok: true } : { ok: false, error: '이미 부모 서명을 받은 요청입니다.' }
    }
    if (error?.code === '23505') return { ok: false, error: '이미 서명을 받은 요청입니다.' }
    if (error?.code === '42501') return { ok: false, error: '이미 팩스가 접수됐거나 처리가 끝난 요청입니다.' }
    // check 제약 위반(23514) — agreed_items 가 1~9(구 제약) 밖이면 어떤 안내를 줄지 구분한다.
    if (error?.code === '23514' && /agreed_items/i.test(String(error.message ?? ''))) {
      return { ok: false, code: 'AGREED_ITEMS_LIMIT', error: PRE_CONSENT_MAX12_HINT }
    }
    return error ? failed : { ok: true }
  } catch {
    return failed
  }
}

/** 총무 화면용 — 이 요청에 저장된 서명을 읽는다. 받은 서명이 없으면 check 가 null.
 * maxItems 는 저장된 동의 번호 상한(기본 12 — 일괄 서명은 보험사 공통). */
export async function loadPreConsent(
  registrationId: string,
  customerName: string,
  maxItems?: number
): Promise<{ ok: boolean; check: PreConsentCheck | null }> {
  try {
    const client = await getClient()
    if (!client) return { ok: false, check: null }
    const { data, error } = await client
      .from(TABLE)
      .select('registration_id, signer_name, agreed_items, signature_png, signed_at, guardian_name, guardian_relation, guardian_signature_png')
      .eq('registration_id', registrationId)
      .maybeSingle()
    if (error) return { ok: false, check: null }
    return { ok: true, check: data ? checkPreConsentRow(data, customerName, maxItems) : null }
  } catch {
    return { ok: false, check: null }
  }
}

/** 부모 서명까지 받았는지 — 만 14세 미만 요청에서만 부른다. 조회 실패면 null. */
export async function loadGuardianSigned(registrationId: string): Promise<boolean | null> {
  try {
    const client = await getClient()
    if (!client) return null
    const { data, error } = await client.from(TABLE).select('guardian_name').eq('registration_id', registrationId).maybeSingle()
    return error ? null : Boolean(data?.guardian_name)
  } catch {
    return null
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

/** 동의서 팩스 접수 표시 — '(보험사) 승인 대기'로 바뀌고, 저장된 서명은 DB 트리거가 지운다. */
export async function markConsentFaxed(registrationId: string): Promise<{ ok: boolean }> {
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

/**
 * 엔팩스 발송결과에서 '안 나갔음'을 확인한 뒤 다시 보내기 요청 — PC 워커가 이 서명으로 한 번 더 보낸다.
 * 요청 메모만 바꾼다(DB 함수가 요청자 본인·대표·관리자·총무만 허용).
 */
export async function requestConsentFaxResend(input: {
  registrationId: string
  signedAt: string
  note?: string | null
}): Promise<{ ok: boolean; error?: string }> {
  const failed = { ok: false, error: '다시 보내기 요청을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  const signatureMark = faxSignatureMark(input.signedAt)
  if (!signatureMark) return failed
  try {
    const client = await getClient()
    if (!client) return { ok: false, error: OFFLINE }
    const { data, error } = await client.rpc('registration_worker_mark_note', {
      p_registration_id: input.registrationId,
      p_note: buildRegistrationFaxResendNote({
        tag: 'KB자동화',
        senderLabel: '엔팩스',
        signatureMark,
        requestedAtMs: Date.now(),
        previousMemo: humanRegistrationMemo(input.note)
      })
    })
    return error || data !== true ? failed : { ok: true }
  } catch {
    return failed
  }
}

export interface PreConsentStatus {
  signedAt?: string
  faxedAt?: string
  /** KB 승인 뒤 [KB 승인됨 · 고객등록 진행]을 누른 시각 — 있으면 '고객등록 진행 대기 중' */
  registerRequestedAt?: string
  /** 다른 보험사가 섞인 요청에서 KB 등록만 끝난 시각 — 있으면 'KB 고객등록 완료'(다시 진행하지 않음) */
  kbRegisteredAt?: string
}

/** 서명 받은 시각·팩스 접수 시각·고객등록 진행 요청 시각·부분 완료 시각. 이름·서명은 내려오지 않는다. 조회 실패면 null. */
export async function loadPreConsentStatus(registrationId: string): Promise<PreConsentStatus | null> {
  try {
    const client = await getClient()
    if (!client) return null
    const { data, error } = await client.rpc('registration_pre_consent_status', { p_ids: [registrationId] })
    if (error) return null
    const row = (data as any[] | null)?.[0]
    return {
      signedAt: row?.signed_at ?? undefined,
      faxedAt: row?.faxed_at ?? undefined,
      registerRequestedAt: row?.register_requested_at ?? undefined,
      kbRegisteredAt: row?.kb_registered_at ?? undefined
    }
  } catch {
    return null
  }
}
