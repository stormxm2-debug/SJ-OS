import { useRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'

/**
 * 보험금 청구서 입력칸 공용 모음.
 *
 * FcQuickToolsPage 안에 있던 NfcInput·NfcTextarea(PR #490 한글 IME 핫픽스 포함)·Field 를
 * Step 1 카드(ClaimBasicInfoCard)에서도 그대로 쓰도록 꺼내 왔다.
 * NfcInput/NfcTextarea 의 IME 처리 로직은 PR #490 그대로다 — 조합 중 early return 금지.
 */

/** 낱자(호환 자모)가 섞였는지 — 한글 IME 자소 분리(예: 김세종 → 김ㅅ제ㅗㅇ) 감지. */
export function hasSplitJamo(raw: string): boolean {
  return /[\u3131-\u318E\u1100-\u11FF]/.test(raw)
}

/** 청구서 입력칸 공통 스타일 — 44px 터치 타겟 · 파랑 포커스 · 밝은 테마 고정 hex. */
export const claimInputCls =
  'min-h-[44px] w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-[15px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]'

/** 라벨 + 필수 표시(*) · 비어 있을 때만 보이는 인라인 안내(error) · 보조 설명(hint). */
export function Field({
  label,
  required = false,
  error,
  hint,
  children
}: {
  label: ReactNode
  required?: boolean
  error?: string
  hint?: ReactNode
  children: ReactNode
}): JSX.Element {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[13.5px] font-bold text-[#475569]">
        {label}
        {required ? (
          <span className="ml-0.5 text-[#be123c]" aria-hidden="true">
            *
          </span>
        ) : null}
      </span>
      {children}
      {error ? (
        <p role="alert" className="mt-1 text-[12px] font-semibold text-[#be123c]">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1 text-[12px] leading-4 text-[#64748b]">{hint}</p>
      ) : null}
    </label>
  )
}

/**
 * 한글 IME 조합이 끊기지 않게 하는 입력칸.
 * - 조합 중에도 현재 입력값을 그대로 상위 state에 반영해 제어 입력이 조합 버퍼를 되돌리지 않게 한다.
 * - 조합 중에는 NFC 정규화를 미루고, 조합이 끝나면 NFC로 정규화해 저장한다(자소 분리·NFD 방지).
 */
export function NfcInput({
  value,
  onValue,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string
  onValue: (v: string) => void
}): JSX.Element {
  const composing = useRef(false)
  return (
    <input
      {...rest}
      value={value}
      onCompositionStart={() => {
        composing.current = true
      }}
      onCompositionEnd={(e) => {
        composing.current = false
        onValue(e.currentTarget.value.normalize('NFC'))
      }}
      onChange={(e) => {
        const v = e.currentTarget.value
        onValue(composing.current || (e.nativeEvent as InputEvent).isComposing ? v : v.normalize('NFC'))
      }}
      onBlur={(e) => {
        if (composing.current) {
          composing.current = false
          onValue(e.currentTarget.value.normalize('NFC'))
        }
        rest.onBlur?.(e)
      }}
    />
  )
}

export function NfcTextarea({
  value,
  onValue,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string
  onValue: (v: string) => void
}): JSX.Element {
  const composing = useRef(false)
  return (
    <textarea
      {...rest}
      value={value}
      onCompositionStart={() => {
        composing.current = true
      }}
      onCompositionEnd={(e) => {
        composing.current = false
        onValue(e.currentTarget.value.normalize('NFC'))
      }}
      onChange={(e) => {
        const v = e.currentTarget.value
        onValue(composing.current || (e.nativeEvent as InputEvent).isComposing ? v : v.normalize('NFC'))
      }}
      onBlur={(e) => {
        if (composing.current) {
          composing.current = false
          onValue(e.currentTarget.value.normalize('NFC'))
        }
        rest.onBlur?.(e)
      }}
    />
  )
}
