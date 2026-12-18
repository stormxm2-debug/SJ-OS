import type { ReactNode } from 'react'

interface CardProps {
  title?: string
  icon?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}

/**
 * Panel container used by every dashboard section.
 * 2026-12-18 UI 개편(D안): 둥근 흰 칸 + 굵은 제목, 그림자·제목 밑줄 없이 단순하게. 글자색은 컨테이너에 명시.
 */
export default function Card({
  title,
  icon,
  action,
  children,
  className
}: CardProps): JSX.Element {
  return (
    <section
      className={[
        'rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a]',
        className ?? ''
      ].join(' ')}
    >
      {(title || action) && (
        <header className="flex items-center justify-between gap-2 px-5 pb-1 pt-4">
          <div className="flex items-center gap-2">
            {icon && <span className="text-[#64748b]">{icon}</span>}
            {title && (
              <h2 className="text-[15px] font-extrabold tracking-tight text-[#0e1e3a]">{title}</h2>
            )}
          </div>
          {action}
        </header>
      )}
      <div className={title || action ? 'px-5 pb-5 pt-3' : 'p-5'}>{children}</div>
    </section>
  )
}
