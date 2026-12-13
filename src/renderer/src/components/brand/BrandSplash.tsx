import { BRAND } from '@renderer/brand/brand'

/**
 * 시작 화면 — 회사별 배포에서 로그인 전에 한 번 보여 주는 첫 화면.
 * (BRAND.slogan 이 있을 때만 쓴다. SJ INVEST 는 없으므로 바로 로그인 화면.)
 * 남색 배경 + 금색 포인트: 위 작은 글씨 · 방패 마크 · 회사 이름 · 한 줄 소개 · [시작하기].
 */
export default function BrandSplash({ onStart }: { onStart: () => void }): JSX.Element {
  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-[#0b1e3a] text-[#f5efe2]" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-8">
        <div className="pt-16 text-[13px] font-semibold uppercase tracking-[0.32em] text-[#c9a34e]">{BRAND.tagline || ' '}</div>

        <div className="flex flex-1 flex-col items-center justify-center text-center">
          {/* 방패 + 물결 마크 */}
          <svg viewBox="0 0 64 80" className="h-20 w-16" fill="none" stroke="#c9a34e" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M32 3 L61 14 V40 C61 58 47 70 32 77 C17 70 3 58 3 40 V14 Z" />
            <path d="M17 40 C22 35 26 38 30 42 C35 47 39 44 42 39 C44 36 47 35 50 33" />
          </svg>
          <h1 className="mt-7 text-[52px] font-black leading-none tracking-wide text-[#f5efe2]">{BRAND.name || '회사 이름'}</h1>
          <div className="mt-8 h-[3px] w-12 rounded-full bg-[#c9a34e]" />
          <p className="mt-7 text-[19px] font-medium text-[#f5efe2]">{BRAND.slogan}</p>
        </div>

        <div className="pb-10">
          <button
            type="button"
            onClick={onStart}
            className="w-full rounded-2xl bg-[#c9a34e] py-4 text-[17px] font-extrabold text-[#0b1e3a] transition active:brightness-95"
          >
            시작하기
          </button>
          {BRAND.footer ? <p className="mt-5 text-center text-[13px] text-[#a9b4c6]">{BRAND.footer}</p> : null}
        </div>
      </div>
    </div>
  )
}
