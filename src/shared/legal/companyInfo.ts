/**
 * 회사 정보 — 고객 화면 맨 아래(사업자 정보)와 개인정보 처리방침이 함께 쓰는 단 하나의 기준.
 *
 * 아래 칸을 모두 채우고 법무 검토가 끝나 reviewedOn 을 적으면, 모든 고객 화면에
 * 처리방침 링크와 사업자 정보가 저절로 나타난다. 하나라도 비어 있으면 아무것도 보이지 않는다
 * (빈칸이 있는 처리방침을 고객에게 보여 주지 않기 위해서다).
 *
 * 화면과 빌드 설정(vite.config.web.ts)이 함께 읽으므로 다른 파일을 불러오지 않는다.
 */
export interface CompanyInfo {
  /** 상호 (사업자등록증에 적힌 이름) */
  legalName: string
  /** 대표자 이름 */
  ceoName: string
  /** 사업자등록번호 (000-00-00000) */
  bizNumber: string
  /** 사업장 주소 */
  address: string
  /** 개인정보 보호책임자 이름 */
  privacyOfficerName: string
  /** 개인정보 보호책임자 직책 */
  privacyOfficerTitle: string
  /** 열람·정정·삭제 요청을 받을 전화번호 또는 이메일 */
  privacyContact: string
  /** 주민등록번호를 처리하는 법령 근거 (법무 확인) */
  residentNumberBasis: string
  /** 고객 정보 보관 기간 (예: 상담 종료 후 N년) */
  customerRetention: string
  /** 무료 분석 신청자 정보 보관 기간 */
  applicantRetention: string
  /** 직원 정보 보관 기간 */
  staffRetention: string
  /** 처리방침 시행일 (YYYY-MM-DD) */
  effectiveOn: string
  /** 법무 검토를 마친 날 (YYYY-MM-DD) */
  reviewedOn: string
}

export const COMPANY_INFO: CompanyInfo = {
  legalName: '',
  ceoName: '',
  bizNumber: '',
  address: '',
  privacyOfficerName: '',
  privacyOfficerTitle: '',
  privacyContact: '',
  residentNumberBasis: '',
  customerRetention: '',
  applicantRetention: '',
  staffRetention: '',
  effectiveOn: '',
  reviewedOn: ''
}

export const COMPANY_INFO_LABELS: Record<keyof CompanyInfo, string> = {
  legalName: '상호',
  ceoName: '대표자 이름',
  bizNumber: '사업자등록번호',
  address: '사업장 주소',
  privacyOfficerName: '개인정보 보호책임자 이름',
  privacyOfficerTitle: '개인정보 보호책임자 직책',
  privacyContact: '개인정보 요청 연락처',
  residentNumberBasis: '주민등록번호 처리 근거(법무 확인)',
  customerRetention: '고객 정보 보관 기간',
  applicantRetention: '무료 분석 신청자 정보 보관 기간',
  staffRetention: '직원 정보 보관 기간',
  effectiveOn: '처리방침 시행일',
  reviewedOn: '법무 검토를 마친 날'
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const BIZ_RE = /^\d{3}-\d{2}-\d{5}$/

/** 아직 비었거나 모양이 틀린 칸의 이름. 빈 배열이면 게시할 수 있다. */
export function missingCompanyInfo(info: CompanyInfo = COMPANY_INFO): string[] {
  return (Object.keys(COMPANY_INFO_LABELS) as (keyof CompanyInfo)[])
    .filter((key) => {
      const value = (info[key] ?? '').trim()
      if (!value || /[[\]]/.test(value)) return true
      if (key === 'effectiveOn' || key === 'reviewedOn') return !DATE_RE.test(value)
      if (key === 'bizNumber') return !BIZ_RE.test(value)
      return false
    })
    .map((key) => COMPANY_INFO_LABELS[key])
}

export function isPrivacyPolicyReady(info: CompanyInfo = COMPANY_INFO): boolean {
  return missingCompanyInfo(info).length === 0
}

/** 처리방침 주소 — 로그인 없이 열린다. */
export const PRIVACY_POLICY_PATH = '/?privacy=1'

/** 고객 화면 맨 아래에 놓는 사업자 정보. 줄마다 따로 보여 준다. */
export function companyLines(info: CompanyInfo = COMPANY_INFO): string[] {
  return [`${info.legalName}, 대표 ${info.ceoName}`, `사업자등록번호 ${info.bizNumber}`, info.address]
}
