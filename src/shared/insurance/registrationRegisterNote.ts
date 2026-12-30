import { faxSignatureMark } from './registrationFaxNote'

/**
 * 팩스 접수 뒤 자동 고객등록이 멈췄을 때 워커가 요청 메모(customer_registrations.note)에 남기는 문구.
 * SJ 앱은 이 메모를 읽어 [KB 승인됨 · 고객등록 진행] 단추를 다시 보여 주고, 워커는 다른 PC 에서도 같은 요청을 다시 저장하지 않는다.
 *
 *  · unconfirmed — [저장]은 눌렀는데 완료를 확인하지 못함. 이미 등록됐을 수 있어 사람이 보험사 화면을 먼저 확인해야 한다.
 *  · stopped     — 최대 대기가 지났거나 저장 전에 실패해 자동 재시도를 멈춤.
 *
 * 메모 끝의 '확인번호'는 어느 진행 요청에서 멈췄는지 구분하는 값이다. 사람이 새로 요청하면 값이 달라져 예전 메모에 막히지 않는다.
 * ⚠ 이 파일에는 고객 이름 같은 값을 넣지 않는다 — 문구와 판별 규칙만 둔다.
 */
export type RegisterStopKind = 'unconfirmed' | 'stopped'

/** 자동 시도(요청 없음)는 '0', 수동 요청은 요청 시각(register_requested_at)을 바꾼 짧은 글자. */
function registerRequestMark(requestedAt?: string | null): string {
  return faxSignatureMark(requestedAt) || '0'
}

/** 메모 끝에 붙이는 화면 안내 — 확인번호 판별과 섞이지 않게 괄호 확인번호는 지운다. */
function screenTail(reason?: string): string {
  const text = String(reason ?? '').replace(/\(?확인번호[^)]*\)?/g, '').replace(/\s+/g, ' ').trim().slice(0, 1500)
  return text ? ` · 화면 확인: ${text}` : ''
}

/** 제출 결과 미확인 메모 — 이미 등록됐을 수 있어 바로 다시 누르지 않게 안내한다. */
export function autoRegisterUnconfirmedMemo(tag = 'KB', requestedAt?: string | null, reason?: string): string {
  return `[${tag}자동화] 고객등록 결과 확인 필요 — 이미 등록됐을 수 있으니 ${tag} 화면에서 먼저 확인하고, 등록이 안 됐을 때만 [${tag} 승인됨 · 고객등록 진행]을 눌러 주세요 (확인번호 ${registerRequestMark(requestedAt)})${screenTail(reason)}`
}

/** 자동 재시도 종료 메모 — `[KB자동화] 자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능 (확인번호 …)` */
export function autoRegisterExhaustedMemo(tag = 'KB', requestedAt?: string | null, reason?: string): string {
  return `[${tag}자동화] 자동 승인 대기 종료 — [${tag} 승인됨 · 고객등록 진행]으로 수동 재시도 가능 (확인번호 ${registerRequestMark(requestedAt)})${screenTail(reason)}`
}

/**
 * 지금 진행 요청(register_requested_at)에서 자동 고객등록이 멈췄는지. 멈추지 않았거나 그 뒤 새로 요청했으면 null.
 * 확인번호가 없는 예전 메모는 어느 요청인지 알 수 없어 지금 요청에서 멈춘 것으로 본다.
 */
export function registerStopKind(note: string | null | undefined, requestedAt?: string | null): RegisterStopKind | null {
  const raw = String(note ?? '').replace(/\s+/g, ' ')
  const m = /\[[^\]]*자동화\] (고객등록 결과 확인 필요|자동 승인 대기 종료)(.*)/.exec(raw)
  if (!m) return null
  const mark = /\(확인번호 ([0-9a-z]+)\)/.exec(m[2])?.[1]
  if (mark && mark !== registerRequestMark(requestedAt)) return null
  return m[1] === '고객등록 결과 확인 필요' ? 'unconfirmed' : 'stopped'
}

/** 이 메모 때문에 고객등록을 다시 저장하면 안 되는지 — 서버 메모를 보므로 재시작·다른 PC 에서도 같다. */
export function blocksRegisterResubmit(note: string | null | undefined, requestedAt?: string | null): boolean {
  return registerStopKind(note, requestedAt) === 'unconfirmed'
}
