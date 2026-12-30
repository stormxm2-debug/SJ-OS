import type { MouseEvent, ReactNode } from 'react'
import { formatPhone } from '@shared/insurance/hiraLinkSms'

/**
 * 전화번호를 누르면 바로 전화가 걸리는 링크 (휴대폰: 전화 앱, PC: 연결된 전화 앱).
 * 가려진 번호(010-****-1234)나 너무 짧은 값은 링크 없이 글자만 보여준다.
 */
export function telHrefOf(phone: string | null | undefined): string | null {
  const raw = String(phone ?? '').trim()
  if (!raw || raw.includes('*')) return null
  const digits = raw.replace(/[^0-9+]/g, '')
  return digits.replace(/\D/g, '').length >= 8 ? `tel:${digits}` : null
}

/** 화면에 보일 번호 — 휴대폰 11자리는 010-1234-5678 꼴로, 그 밖(지역번호·가려진 번호)은 적힌 그대로. */
export function phoneText(phone: string): string {
  const nice = formatPhone(phone)
  return !phone.includes('*') && /^\d{3}-\d{4}-\d{4}$/.test(nice) ? nice : phone.trim()
}

export function PhoneLink({
  phone,
  className = '',
  children
}: {
  phone: string | null | undefined
  className?: string
  children?: ReactNode
}): JSX.Element | null {
  const label = children ?? phone ?? ''
  const href = telHrefOf(phone)
  if (!href) return label ? <span className={className}>{label}</span> : null
  return (
    <a
      href={href}
      title="눌러서 전화 걸기"
      // 목록 행·카드의 클릭(상세 열기 등)으로 번지지 않게 한다
      onClick={(e: MouseEvent) => e.stopPropagation()}
      className={[className, 'underline decoration-dotted underline-offset-2'].join(' ')}
    >
      {label}
    </a>
  )
}
