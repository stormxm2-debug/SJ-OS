import type { ReactNode } from 'react'
import { BRAND } from '@renderer/brand/brand'
import CompanyNotice from './CompanyNotice'

/**
 * 고객용 공개 페이지(로그인 없이 여는 링크) 공통 틀 — 흰 머리글 + 밝은 본문, 누르는 곳은 파랑(#2272eb).
 * 글자로 쓰는 파랑은 더 진한 #1b64da 를 쓴다(흰 바탕·연한 파랑 바탕에서 모두 또렷한 색).
 *
 * - 글씨: 13(보조) · 15(본문) · 17(소제목·큰 버튼) · 20/26(제목), 입력칸은 16 (아이폰이 화면을 확대하지 않는 크기)
 * - 한국어 단어 중간에서 줄이 끊기지 않게 하고(break-keep), 가운데 정렬 문장은 줄 길이를 고르게 나눈다.
 */
export interface PublicPageProps {
  title: ReactNode
  lead?: ReactNode
  /** 제목 아래 한 줄로 나란히 놓는 짧은 안내 */
  facts?: ReactNode[]
  /** 첫 화면이 곧 홍보인 신청 페이지는 제목을 크게 */
  largeTitle?: boolean
  /** 본문 맨 아래 문의 줄 — 안내가 본문 안에 따로 있으면 null */
  footer?: ReactNode
  mainClassName?: string
  testId?: string
  children: ReactNode
}

export default function PublicPage({
  title,
  lead,
  facts = [],
  largeTitle = false,
  footer = `문의: 담당 설계사 · ${BRAND.name}`,
  mainClassName = 'pb-12',
  testId,
  children
}: PublicPageProps): JSX.Element {
  return (
    <div
      className="min-h-screen break-keep bg-[#f5f8fd] text-[#0e1e3a] [overflow-wrap:anywhere] [&_.lucide]:[stroke-width:1.75] [&_.text-center]:[text-wrap:balance]"
      style={{ colorScheme: 'light' }}
      data-testid={testId}
    >
      <header className="border-b border-[#e2e8f0] bg-white">
        <div className={`mx-auto max-w-md px-5 ${largeTitle ? 'pb-8 pt-6' : 'pb-6 pt-5'}`}>
          <p className="text-[13px] font-bold text-[#1b64da]">{BRAND.name}</p>
          <h1 className={largeTitle ? 'mt-4 text-[26px] font-bold leading-[1.36]' : 'mt-2 text-[20px] font-bold leading-snug'}>{title}</h1>
          {lead ? <p className={`${largeTitle ? 'mt-3' : 'mt-1'} text-[15px] leading-relaxed text-[#475569]`}>{lead}</p> : null}
          {facts.length > 0 ? (
            // 줄이 바뀌어도 줄 맨 앞에는 구분선이 보이지 않게, 왼쪽으로 밀어 잘라 낸다.
            <div className="mt-3 overflow-hidden">
              <ul className="-ml-[13px] flex flex-wrap gap-y-1 text-[13px] leading-5 text-[#475569]">
                {facts.map((fact, i) => (
                  <li key={i} className="border-l border-[#cbd5e1] px-3">
                    {fact}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </header>
      <main className={`mx-auto max-w-md px-4 pt-4 ${mainClassName}`}>
        {children}
        {footer ? <footer className="mt-6 text-center text-[13px] text-[#475569]">{footer}</footer> : null}
        <CompanyNotice />
      </main>
    </div>
  )
}
