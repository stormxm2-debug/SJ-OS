/**
 * 심평원 고객 업로드 링크 — 설계사 실시간 알림 순수 규칙(화면·테스트 공용).
 *
 * 고객이 링크에서 STEP 1 동의를 체크하면 링크 행(provider='upload-link')이
 * status='consented'·consent_at 기록으로 UPDATE 되고, PDF 업로드를 마치면
 * provider='upload' 행이 INSERT 된다. 설계사 화면은 이 두 변화를 실시간 구독
 * (+폴링 폴백)으로 받아 **그 링크의 주인(staff_id === 나)** 에게만 토스트를 띄운다.
 *
 *  - 동의 알림 키: consent:<링크 id>
 *  - 업로드 알림 키: upload:<링크 id>  (업로드 행의 request_meta.linkRequestId 로 링크와 묶는다)
 * 같은 키는 한 번만 — Set 으로 중복을 막는다.
 */

export type HiraAlertKind = 'consent' | 'upload'

export interface HiraAlert {
  key: string
  kind: HiraAlertKind
  customerName: string
  requestId: string
  at: string
  /** 하이픈 간편인증으로 받아온 진료내역 알림이면 true (제목 문구를 '진료내역 도착'으로). */
  hyphen?: boolean
}

export interface HiraRequestRow {
  id?: string | null
  staff_id?: string | null
  customer_name?: string | null
  provider?: string | null
  status?: string | null
  consent_at?: string | null
  created_at?: string | null
  updated_at?: string | null
  request_meta?: Record<string, unknown> | null
}

/** 조회 컬럼 — 토스트 구독·폴링이 함께 쓴다. */
export const HIRA_ALERT_COLUMNS = 'id, staff_id, customer_name, provider, status, consent_at, created_at, updated_at, request_meta'

/**
 * 행 하나 → 알림 1개(또는 null).
 *  - 본인(staff_id === meId)의 행이 아니면 절대 알림을 만들지 않는다(대표·관리자 계정에도 남의 알림 금지).
 *  - 링크 행이 consented → 동의 알림 / completed → 업로드 알림
 *  - 업로드 행(provider='upload', source='customer-link') → 업로드 알림
 */
export function hiraAlertFromRow(row: HiraRequestRow | null | undefined, meId: string): HiraAlert | null {
  if (!row || typeof row !== 'object') return null
  const me = String(meId ?? '').trim()
  if (!me || String(row.staff_id ?? '') !== me) return null
  const id = String(row.id ?? '')
  const name = String(row.customer_name ?? '').trim() || '고객'
  const meta = (row.request_meta && typeof row.request_meta === 'object' ? row.request_meta : {}) as Record<string, unknown>

  if (row.provider === 'upload-link') {
    if (row.status === 'consented') {
      return {
        key: `consent:${id}`,
        kind: 'consent',
        customerName: name,
        requestId: id,
        at: String(row.consent_at ?? row.updated_at ?? '')
      }
    }
    if (row.status === 'completed') {
      return {
        key: `upload:${id}`,
        kind: 'upload',
        customerName: name,
        requestId: id,
        at: String(row.updated_at ?? row.consent_at ?? '')
      }
    }
    return null
  }

  if (row.provider === 'upload' && meta.source === 'customer-link') {
    const linkId = String(meta.linkRequestId ?? id)
    return {
      key: `upload:${linkId}`,
      kind: 'upload',
      customerName: name,
      requestId: id,
      at: String(row.created_at ?? '')
    }
  }

  // 하이픈 간편인증 링크(provider='hyphen-link') 동의 / 결과 행(provider='hyphen')
  if (row.provider === 'hyphen-link') {
    if (row.status === 'consented') {
      return {
        key: `consent:${id}`,
        kind: 'consent',
        customerName: name,
        requestId: id,
        at: String(row.consent_at ?? row.updated_at ?? ''),
        hyphen: true
      }
    }
    return null
  }
  if (row.provider === 'hyphen' && meta.source === 'customer-link') {
    const linkId = String(meta.linkRequestId ?? id)
    return {
      key: `upload:${linkId}`,
      kind: 'upload',
      customerName: name,
      requestId: id,
      at: String(row.created_at ?? ''),
      hyphen: true
    }
  }
  return null
}

/** 토스트 제목 — 요구 문구 그대로. */
export function hiraAlertTitle(a: Pick<HiraAlert, 'kind' | 'customerName' | 'hyphen'>): string {
  if (a.kind === 'consent') return `🔔 ${a.customerName}님 심평원 동의 완료!`
  if (a.hyphen) return `📤 ${a.customerName}님 심평원 진료내역 도착 — 상병코드 포함`
  return `📤 ${a.customerName}님 업로드 완료 — 바로 AI 분석 가능`
}

export function hiraAlertBody(a: Pick<HiraAlert, 'kind' | 'hyphen'>): string {
  if (a.kind === 'consent') {
    return a.hyphen
      ? '동의가 접수됐습니다. 고객이 카톡에서 확인하면 진료내역이 바로 도착합니다.'
      : '동의가 접수됐습니다. 고객이 PDF를 올리면 다시 알려 드릴게요.'
  }
  return a.hyphen ? '지금 건강기록에서 진료내역(상병코드 포함)을 확인할 수 있습니다.' : '지금 건강기록에서 AI 분석을 바로 시작할 수 있습니다.'
}

/** 중복 방지(Set) + 최신 우선 최대 max 개. 이미 본 키면 그대로 돌려준다. */
export function mergeHiraAlert(list: readonly HiraAlert[], alert: HiraAlert | null, seen: Set<string>, max = 3): HiraAlert[] {
  if (!alert || !alert.key) return [...list]
  if (seen.has(alert.key)) return [...list]
  seen.add(alert.key)
  return [alert, ...list.filter((x) => x.key !== alert.key)].slice(0, max)
}

/**
 * 같은 작업을 "성공할 때까지 한 번만" 실행하는 단일 실행기.
 *  - 진행 중이면 같은 약속을 돌려주고(중복 호출 없음)
 *  - 성공(isOk)하면 이후에도 재호출하지 않고 캐시된 결과를 돌려준다
 *  - 실패면 다음 호출에서 한 번 더 시도할 수 있게 초기화한다
 */
export function singleFlight<T>(task: () => Promise<T>, isOk: (value: T) => boolean): () => Promise<T> {
  let running: Promise<T> | null = null
  let done = false
  return () => {
    if (running) return running
    running = task().then(
      (value) => {
        if (isOk(value)) done = true
        else running = null
        return value
      },
      (err) => {
        running = null
        throw err
      }
    )
    return running
  }
}
