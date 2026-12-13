/**
 * 브랜드 설정 — 같은 앱을 회사별(이름·마크·서버)로 따로 배포하기 위한 단일 기준.
 *
 * 값은 빌드할 때 환경변수(VITE_BRAND_*)로 정한다. 아무것도 주지 않으면 SJ INVEST 그대로다.
 * 화면·문자 문구에 회사 이름을 직접 쓰지 말고 반드시 BRAND 를 쓴다.
 *
 *   VITE_BRAND_ID            배포 구분용 영문 id (예: sj, acme)
 *   VITE_BRAND_NAME          회사 이름 (화면·문자·인쇄물에 쓰는 이름)
 *   VITE_BRAND_TAGLINE       로고 아래 한 줄 (없으면 숨김)
 *   VITE_BRAND_CEO_TITLE     증권 표지 서명 직함 (예: 총괄대표)
 *   VITE_BRAND_CEO_NAME      증권 표지 서명 이름
 *   VITE_BRAND_SLOGAN         시작 화면 한 줄 (있으면 로그인 전에 시작 화면을 보여 준다)
 *   VITE_BRAND_FOOTER         시작 화면 맨 아래 작은 글씨
 *   VITE_BRAND_MARK          마크 이미지 주소 (예: /brand/mark.png). 없으면 SJ 마크
 *   VITE_BRAND_SUPABASE_URL / VITE_BRAND_SUPABASE_ANON_KEY   이 회사 전용 서버 (공개 anon 키)
 */

export interface BrandConfig {
  id: string
  name: string
  tagline: string
  ceoTitle: string
  ceoName: string
  /** 시작 화면 한 줄 — 비어 있으면 시작 화면 없이 바로 로그인 화면 */
  slogan: string
  /** 시작 화면 맨 아래 작은 글씨 */
  footer: string
  /** 마크 이미지 주소 — 비어 있으면 기본(SJ) 마크를 쓴다. */
  markUrl: string
  supabaseUrl: string
  supabaseAnonKey: string
  /** SJ INVEST 본 배포인지 (SJ 전용 문구·기능을 켤 때 쓴다) */
  isDefault: boolean
}

export const DEFAULT_BRAND = {
  id: 'sj',
  name: 'SJ INVEST',
  tagline: 'WEALTH · INSURANCE · FUTURE',
  ceoTitle: '총괄대표',
  ceoName: '김세종'
} as const

/** 환경변수 묶음 → 브랜드 설정 (순수 함수 — 테스트용으로 분리). */
export function resolveBrand(env: Record<string, string | undefined>): BrandConfig {
  const v = (k: string): string => (env[k] ?? '').trim()
  const id = v('VITE_BRAND_ID') || DEFAULT_BRAND.id
  const isDefault = id === DEFAULT_BRAND.id
  const name = v('VITE_BRAND_NAME') || (isDefault ? DEFAULT_BRAND.name : id)
  return {
    id,
    name,
    // 다른 회사는 따로 주지 않으면 SJ 문구를 물려받지 않는다.
    tagline: v('VITE_BRAND_TAGLINE') || (isDefault ? DEFAULT_BRAND.tagline : ''),
    ceoTitle: v('VITE_BRAND_CEO_TITLE') || (isDefault ? DEFAULT_BRAND.ceoTitle : '대표'),
    ceoName: v('VITE_BRAND_CEO_NAME') || (isDefault ? DEFAULT_BRAND.ceoName : ''),
    slogan: v('VITE_BRAND_SLOGAN'),
    footer: v('VITE_BRAND_FOOTER'),
    markUrl: v('VITE_BRAND_MARK'),
    supabaseUrl: v('VITE_BRAND_SUPABASE_URL'),
    supabaseAnonKey: v('VITE_BRAND_SUPABASE_ANON_KEY'),
    isDefault
  }
}

function readEnv(): Record<string, string | undefined> {
  try {
    return ((import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}) as Record<string, string | undefined>
  } catch {
    return {}
  }
}

export const BRAND: BrandConfig = resolveBrand(readEnv())
