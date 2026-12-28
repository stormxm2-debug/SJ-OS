/**
 * 고객등록 PC 워커 실시간 상태 — 순수 판정·문구(서버 접근 없음).
 *
 * `workers/kb-automation/src/workerLease.ts` 가 app_settings 의 회원별 한 줄
 * `registration_worker_slot:<staff_id>` 에 남기는 표시를 읽어 배지로 바꾼다.
 *   값 형식(JSON): { v:1, holder:{id,name,since}|null, busy:boolean, beat:ISO시각, next:...|null, feat?:추가 기능[] }
 *   · holder 있음 + busy      → 지금 고객 1건을 처리 중
 *   · holder 있음 + !busy     → 켜져서 대기 중 (일감 0건이어도 ~1분마다 beat 갱신)
 *   · holder 없음 / 신호 오래됨 → 꺼짐(정상 종료는 holder 를 지우고 beat 만 남긴다)
 *   · 행이 없거나 깨짐        → 기록 없음
 *
 * 표시에는 PC 이름·처리 여부만 쓴다 — 고객 정보·비밀값은 절대 넣지 않는다.
 */

export const REGISTRATION_WORKER_SLOT_PREFIX = 'registration_worker_slot'
/** 이 시간 안에 신호(beat)가 있으면 '켜짐' — 워커는 60초마다 신호를 남긴다. */
export const REGISTRATION_WORKER_ONLINE_WINDOW_MS = 3 * 60_000

export type RegistrationWorkerStatusKind = 'online-busy' | 'online-idle' | 'offline' | 'never'

export interface RegistrationWorkerSlotSnapshot {
  holder: { id: string; name: string; since: string } | null
  busy: boolean
  beat: string
}

export interface RegistrationWorkerStatus {
  kind: RegistrationWorkerStatusKind
  /** 마지막 신호 시각(ms epoch). 기록이 없으면 null */
  lastSeenAt: number | null
  /** 마지막 신호 이후 지난 시간(ms). 기록이 없으면 null */
  ageMs: number | null
  /** 슬롯에 아직 '일하는 PC'(holder) 표시가 남아 있는지 — 꺼짐일 때 '연결 안 됨'과 '꺼짐'을 가른다 */
  holderPresent: boolean
  busy: boolean
}

/** app_settings 값(JSON 문자열) → 필요한 필드만. 비었거나 깨진 값은 null(= 기록 없음). */
export function parseRegistrationWorkerSlot(raw: string | null | undefined): RegistrationWorkerSlotSnapshot | null {
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const h = parsed.holder as Record<string, unknown> | null | undefined
    const holder =
      h && typeof h === 'object' && typeof h.id === 'string' && h.id
        ? { id: h.id, name: String(h.name ?? ''), since: String(h.since ?? '') }
        : null
    const beat = typeof parsed.beat === 'string' ? parsed.beat : ''
    if (!holder && !beat) return null
    return { holder, busy: parsed.busy === true, beat }
  } catch {
    return null
  }
}

/** 이 계정의 PC 워커가 추가 기능을 할 수 있다고 적어 두었는지(꺼져 있어도 마지막 표시를 본다). */
export function registrationWorkerSupports(raw: string | null | undefined, feature: string): boolean {
  if (!raw || typeof raw !== 'string') return false
  try {
    const feat = (JSON.parse(raw) as { feat?: unknown } | null)?.feat
    return Array.isArray(feat) && feat.includes(feature)
  } catch {
    return false
  }
}

/** 워커 슬롯 값 + 지금 시각 → 상태 4종(online-busy · online-idle · offline · never). */
export function classifyRegistrationWorkerStatus(
  raw: string | null | undefined,
  nowMs: number,
  windowMs: number = REGISTRATION_WORKER_ONLINE_WINDOW_MS
): RegistrationWorkerStatus {
  const slot = parseRegistrationWorkerSlot(raw)
  const beatMs = slot ? Date.parse(slot.beat) : NaN
  if (!slot || !Number.isFinite(beatMs)) {
    return { kind: 'never', lastSeenAt: null, ageMs: null, holderPresent: false, busy: false }
  }
  // PC 시계가 조금 앞서 있어도 '방금 전'으로 본다.
  const ageMs = Math.max(0, nowMs - beatMs)
  const holderPresent = slot.holder !== null
  if (holderPresent && ageMs <= windowMs) {
    return {
      kind: slot.busy ? 'online-busy' : 'online-idle',
      lastSeenAt: beatMs,
      ageMs,
      holderPresent,
      busy: slot.busy
    }
  }
  return { kind: 'offline', lastSeenAt: beatMs, ageMs, holderPresent, busy: slot.busy }
}

/** 마지막 신호가 얼마나 지났는지 — 방금 전 · N분 전 · N시간 전 · N일 전. */
export function formatRegistrationWorkerAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 60_000) return '방금 전'
  const minutes = Math.floor(ageMs / 60_000)
  if (minutes < 60) return `${minutes}분 전`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}시간 전`
  return `${Math.floor(hours / 24)}일 전`
}

/** 배지에 그대로 쓰는 한 줄 문구. */
export function registrationWorkerStatusLabel(status: RegistrationWorkerStatus): string {
  switch (status.kind) {
    case 'online-busy':
      return '🟢 PC 워커 켜짐 · 작업 중'
    case 'online-idle':
      return `🟢 PC 워커 켜짐 · ${formatRegistrationWorkerAge(status.ageMs ?? 0)}`
    case 'offline': {
      const age = status.ageMs ?? 0
      const ago = formatRegistrationWorkerAge(age)
      // 방금 정상 종료(holder 를 지운 직후)는 '마지막 방금 전' 대신 '방금 꺼짐'.
      const tail = !status.holderPresent && ago === '방금 전' ? '방금 꺼짐' : `마지막 ${ago}`
      return status.holderPresent ? `⚪ PC 워커 연결 안 됨 (${tail})` : `⚪ PC 워커 꺼짐 (${tail})`
    }
    case 'never':
    default:
      return '⚪ PC 워커 꺼짐 (기록 없음)'
  }
}
