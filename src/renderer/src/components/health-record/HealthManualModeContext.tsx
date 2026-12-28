import { createContext, useContext } from 'react'

/**
 * 건강기록 조회 — [수동 모드] 펼침 스위치 하나.
 *
 * 화면(HealthRecordPage)이 이 스위치를 하나만 들고,
 *   - 1줄 발송 바(HiraQuickSendBar) 안의 수동 패널(HiraManualModePanel — 카톡 복사 · sms: · 0원 PDF 링크)
 *   - 1·2·3 올리기 카드(HealthUploadPanel — 고객 선택 · 자료 종류 · PDF·사진 올리기)
 * 를 **함께** 연다/닫는다. 자동 화면에는 1줄 발송 바와 최근 요청·올린 자료 목록만 보인다.
 *
 * Provider 가 없으면(컴포넌트 단독 렌더·테스트) 각 컴포넌트가 자기 state 로 동작한다(기본 닫힘).
 */
export interface HealthManualModeValue {
  open: boolean
  setOpen: (open: boolean) => void
}

export const HealthManualModeContext = createContext<HealthManualModeValue | null>(null)

export function useHealthManualMode(): HealthManualModeValue | null {
  return useContext(HealthManualModeContext)
}
