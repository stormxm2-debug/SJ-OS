import { maskPhone, normalizePhone, phoneProblem } from '@shared/insurance/hiraLinkSms'

/**
 * 건강기록 조회 링크 '문자로 바로 발송' 칸의 화면 상태(순수 reducer — 단독 테스트).
 *
 *   idle → (누름) → confirm(번호 확인·가린 번호 표시) → start → sending → done('발송 완료') | error
 *   - PC 워커 대기열에 들어간 경우 sending → queue('PC 워커로 보내는 중…') → done | error
 *   - 번호가 틀리면 confirm 으로 가지 않고 error(PHONE_INVALID)
 *   - 번호를 고치면 이전 확인·오류·완료 표시를 지우고 idle 로 돌아간다(보내는 중에는 유지)
 *   - sending 중에는 다시 확인을 띄우지 않는다(중복 발송·이중 과금 방지)
 */

export type HiraLinkSmsPhase = 'idle' | 'confirm' | 'sending' | 'queued' | 'sent' | 'error'

export interface HiraLinkSmsUiState {
  phase: HiraLinkSmsPhase
  phone: string
  maskedPhone: string
  error: string
  code: string
  missing: string[]
  sentTo: string
}

export function initialHiraLinkSmsUi(phone = ''): HiraLinkSmsUiState {
  return { phase: 'idle', phone, maskedPhone: '', error: '', code: '', missing: [], sentTo: '' }
}

export type HiraLinkSmsUiAction =
  | { type: 'phone'; value: string }
  | { type: 'ask' }
  | { type: 'cancel' }
  | { type: 'start' }
  | { type: 'queue'; maskedPhone?: string }
  | { type: 'done'; maskedPhone?: string }
  | { type: 'fail'; error: string; code?: string; missing?: string[] }

export function hiraLinkSmsUiReducer(state: HiraLinkSmsUiState, action: HiraLinkSmsUiAction): HiraLinkSmsUiState {
  const busy = state.phase === 'sending' || state.phase === 'queued'
  switch (action.type) {
    case 'phone':
      if (busy) return state
      return { ...state, phone: action.value, phase: 'idle', maskedPhone: '', error: '', code: '', missing: [], sentTo: '' }
    case 'ask': {
      if (busy) return state
      const problem = phoneProblem(state.phone)
      if (problem) return { ...state, phase: 'error', error: problem, code: 'PHONE_INVALID', missing: [], sentTo: '' }
      return { ...state, phase: 'confirm', maskedPhone: maskPhone(normalizePhone(state.phone)), error: '', code: '', missing: [], sentTo: '' }
    }
    case 'cancel':
      return state.phase === 'confirm' ? { ...state, phase: 'idle' } : state
    case 'start':
      return state.phase === 'confirm' ? { ...state, phase: 'sending', error: '', code: '', missing: [] } : state
    case 'queue':
      return state.phase === 'sending'
        ? { ...state, phase: 'queued', maskedPhone: action.maskedPhone || state.maskedPhone, error: '', code: '', missing: [] }
        : state
    case 'done':
      return { ...state, phase: 'sent', sentTo: action.maskedPhone || state.maskedPhone, error: '', code: '', missing: [] }
    case 'fail':
      return { ...state, phase: 'error', error: action.error, code: action.code ?? '', missing: action.missing ?? [], sentTo: '' }
    default:
      return state
  }
}
