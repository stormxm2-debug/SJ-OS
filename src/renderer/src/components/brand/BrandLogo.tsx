/**
 * SJ INVEST brand lockup — gold "SJ" monogram (누끼 PNG) + gold serif wordmark
 * + optional tagline. The monogram is the client's real mark (extracted with a
 * transparent background); the wordmark/tagline are set in gold so the lockup scales
 * cleanly. Import via `new URL(...)` so the asset path resolves in both the web build
 * (base '/') and the Electron build (base './').
 */

import { BRAND } from '@renderer/brand/brand'

const DEFAULT_MARK = new URL('../../assets/sj-mark.png', import.meta.url).href
// 회사별 배포는 VITE_BRAND_MARK 로 자기 마크를 준다. 없으면 SJ 마크.
const MARK = BRAND.markUrl || DEFAULT_MARK
const GOLD_TEXT = 'linear-gradient(180deg,#f0da91 0%,#d9b23f 42%,#b3861f 78%,#9a6f16 100%)'

export default function BrandLogo({
  markClassName = 'h-9',
  showMark = true,
  showWordmark = true,
  showTagline = false,
  wordmarkClassName = 'text-xl',
  className = '',
  onClick,
  title
}: {
  markClassName?: string
  showMark?: boolean
  showWordmark?: boolean
  showTagline?: boolean
  wordmarkClassName?: string
  className?: string
  /** 주면 로고 전체가 버튼이 된다 (예: 클릭 시 홈 이동). */
  onClick?: () => void
  title?: string
}): JSX.Element {
  const inner = (
    <>
      {showMark ? (
        <img
          src={MARK}
          alt={BRAND.name}
          draggable={false}
          className={[markClassName, 'w-auto shrink-0 select-none object-contain'].join(' ')}
        />
      ) : null}
      {showWordmark ? (
        <div className="leading-none">
          <div
            className={['font-serif font-bold tracking-wide', wordmarkClassName].join(' ')}
            style={{ backgroundImage: GOLD_TEXT, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}
          >
            {BRAND.name}
          </div>
          {showTagline && BRAND.tagline ? (
            <div className="mt-1 text-[8.5px] font-semibold uppercase tracking-[0.22em] text-[#b0862a]">
              {BRAND.tagline}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title ?? '홈으로'}
        aria-label={title ?? '홈으로'}
        className={['flex items-center gap-2.5 rounded-lg transition active:opacity-80', className].join(' ')}
      >
        {inner}
      </button>
    )
  }

  return <div className={['flex items-center gap-2.5', className].join(' ')}>{inner}</div>
}
