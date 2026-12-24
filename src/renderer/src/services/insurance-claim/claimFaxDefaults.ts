/**
 * 보험사별 보험금 청구 공식 FAX 기본값.
 *
 * - Supabase `insurer_fax` 테이블은 관리자(대표·총무)가 등록·수정하는 값이 우선한다.
 *   이 파일은 **DB에 등록된 값이 없을 때** 화면에 보여 줄 공개 기본값이다.
 * - 각 보험사 공식 홈페이지·공식 보험금 청구서 양식에서 확인한 번호만 넣는다.
 *   (확인일 2026-12-23 · 출처 URL 을 source 에 함께 둔다)
 * - 고정 청구 FAX 가 없고 콜센터 상담 후 '가상 팩스번호'를 발급하는 보험사는
 *   번호를 추측해 넣지 않고 NO_FIXED_FAX_NOTES 에 안내문만 남긴다.
 * - 청구 종류(장기/단체/재물 등)에 따라 번호가 다르면 대표 번호를 fax 에,
 *   나머지는 memo 에 적는다. 민감한 진단서가 오가는 번호라 보내기 전 고객센터 확인이 안전하다.
 */

export interface InsurerFaxDefault {
  insurer: string
  /** 대표 보험금 청구 FAX (하이픈 포함 표기) */
  fax: string
  /** 화면에 표시할 짧은 설명 */
  label?: string
  /** 같은 회사의 다른 부서 번호·한도 등 참고 */
  memo?: string
  /** 공식 홈페이지·공식 청구서 출처 URL */
  source?: string
  /** 확인일 YYYY-MM-DD */
  verifiedAt: string
}

/** 고정 청구 FAX 가 있어 기본값으로 넣는 보험사. */
export const DEFAULT_INSURER_FAX: InsurerFaxDefault[] = [
  // ── 손해보험 ────────────────────────────────────────────────────────────────
  {
    insurer: '삼성화재',
    fax: '0505-161-1166',
    label: '장기보험(질병·상해) 개인보험 접수',
    memo: '단체보험 0505-161-5040 · 재물·배상 0505-162-0777 · 고객센터 1588-5114',
    source: 'https://m.samsungfire.com/m2/customer/paper/paper00_t2_02.html',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '현대해상',
    fax: '0507-774-6060',
    label: '장기보험 질병·상해 접수 (1,000만원 이하)',
    memo: '구 양식·여행/단체 0507-774-6155 · 고객센터 1588-5656',
    source: 'https://www.hi.co.kr/data/CL/amends01_01.pdf',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'DB손해보험',
    fax: '0505-181-4862',
    label: '보험금 청구 대표팩스',
    memo: '대리청구·200만원 초과 등 팩스 접수 · 고객센터 1588-0100',
    source: 'https://www.idbins.com/FWCLAV1076.do',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'KB손해보험',
    fax: '0505-136-6500',
    label: '장기보험 상해·질병 (100만원 이하)',
    memo: '단체보험 0505-136-6600 · 재물배상 0505-136-6700 · 고객센터 1544-0114',
    source: 'https://www.kbinsure.co.kr/CG205010001.ec',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '메리츠화재',
    fax: '0505-021-3400',
    label: '보험금 청구 FAX (100만원 이하)',
    memo: '보조 0505-021-3500 · 수신확인 1566-7711 ARS 5번',
    source: 'https://www.meritzfire.com/compensation/longterm-insurance/request.do',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '한화손해보험',
    fax: '0502-779-1004',
    label: '장기보험 청구 접수 (200만원 이하)',
    memo: '보조 0502-777-6488 · 공식 홈페이지엔 번호 표기 없이 고객센터(1566-8000) 안내 — 보내기 전 확인 권장',
    source: 'https://www.hwgeneralins.com',
    verifiedAt: '2026-12-23'
  },
  {
    // 캐롯손해보험은 한화손해보험과 같은 청구 양식을 쓰므로 접수 FAX 도 한화 번호를 상속한다.
    insurer: '캐롯손해보험',
    fax: '0502-779-1004',
    label: '장기보험 청구 접수 (한화손해보험 번호 상속 · 200만원 이하)',
    memo: '한화손해보험 양식·접수 번호와 동일 — 보내기 전 한화손해보험 고객센터(1566-8000) 확인 권장',
    source: 'https://www.hwgeneralins.com',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '하나손해보험',
    fax: '0504-3764-0765',
    label: '장기일반 보상접수 (300만원 이하)',
    memo: '고객센터 1566-3000 · 이메일 hanaclaim@hanafn.com',
    source: 'https://www.hanainsure.co.kr',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'NH농협손해보험',
    fax: '0505-060-7000',
    label: '사고접수팀 (일반 청구)',
    memo: '단체 0505-060-4100 · 공무원/일반단체 0505-060-4099 · 시군민안전 0505-060-4095 · 고객센터 1644-9000',
    source: 'https://www.nhfire.co.kr',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '롯데손해보험',
    fax: '0507-333-9999',
    label: '장기사고접수 (300만원 미만)',
    memo: '재물·배상책임 02-2094-5973 · 고객센터 1588-3344',
    source: 'https://www.lotteins.co.kr/web/C/D/C/cdc_claim_0502.jsp',
    verifiedAt: '2026-12-23'
  },
  // ── 생명보험 ────────────────────────────────────────────────────────────────
  {
    insurer: 'NH농협생명',
    fax: '02-6971-6040',
    label: '사고보험금 FAX (200만원 이하)',
    memo: '분할보험금 02-6971-6060 · 사고보험금 상담 1833-4100',
    source: 'https://www.nhlife.co.kr/ho/cc/HOCC0042M00.nhl',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '라이나생명',
    fax: '02-6944-1200',
    label: '고객 보험금 청구 FAX (500만원 이하)',
    memo: '설계사 대리접수 02-6944-1201 · 고객센터 1588-0058',
    source: 'https://m.lina.co.kr/cyber/accident/claim/guide',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'iM라이프',
    fax: '0505-083-5420',
    label: '보험금 청구 FAX (콜센터 접수 후 · 300만원 이하)',
    memo: '고객센터 1588-4770 · 가상팩스 발급은 홈페이지/콜센터',
    source: 'https://www.imlifeins.co.kr/BB/BB_D010.do',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'DB생명',
    fax: '0505-129-3134',
    label: '보험금 청구 FAX',
    memo: '16시 이전 접수분은 당일 처리 · 고객센터 1588-3131',
    source: 'DB생명 공식 보험금청구서(접수 안내면)',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'AIA생명',
    fax: '02-2021-4540',
    label: '보험금 청구 FAX',
    memo: '고객센터 1588-9898',
    source: 'AIA생명 공식 보험금청구서',
    verifiedAt: '2026-12-23'
  }
]

export interface NoFixedFaxNote {
  insurer: string
  /** 화면에 보여 줄 안내 (고정 FAX 대신 쓰는 접수 방법) */
  note: string
  source?: string
  verifiedAt: string
}

/**
 * 고정 청구 FAX 가 없어 기본값으로 넣지 않는 보험사.
 * 공식 안내가 '콜센터 상담 후 가상 팩스번호 발급'이거나 출처가 상충해 확인하지 못한 곳이다.
 */
export const NO_FIXED_FAX_NOTES: NoFixedFaxNote[] = [
  {
    insurer: '삼성생명',
    note: '고정 FAX 없음 — 사고보험금 1577-4118 상담 후 가상팩스 발급 (500만원 이하)',
    source: 'https://www.samsunglife.com',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '한화생명',
    note: '고정 FAX 없음 — 1588-6363 본인 확인 후 팩스번호 안내 (100만원 이하)',
    source: 'https://hanwhalife.com/main/customerCenter/callCenterArs/CU_CSARS00_P10000.do',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '교보생명',
    note: '고정 FAX 없음 — 사고보험금 1588-1810 에서 팩스번호 발급 (1,000만원 이하)',
    source: 'https://www.kyobo.com',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '신한라이프',
    note: '고정 FAX 없음 — 1588-5580 콜센터에서 1일 가상팩스번호 발급 (1,000만원 이하)',
    source: 'https://www.shinhanlife.co.kr/hp/cdhf0010.do',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '미래에셋생명',
    note: '고정 FAX 없음 — 1588-0220 상담 후 1회성 가상팩스 발급 (500만원 이하)',
    source: 'https://life.miraeasset.com/home/index.do',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '동양생명',
    note: '고정 FAX 없음 — 1577-1004 상담 후 가상팩스 또는 모바일 청구 (100만원 이하)',
    source: 'https://www.myangel.co.kr',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '흥국생명',
    note: '고정 FAX 없음 — 1588-2288 상담 후 1회성 가상팩스 발급 (500만원 이하)',
    source: 'https://www.heungkuklife.co.kr',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'KB라이프',
    note: '고정 FAX 번호 미공개 — 담당 라이프파트너·Agency 또는 1588-3374 안내 (100만원 이하)',
    source: 'https://www.kblife.co.kr/customer-center/benefitClaimMethod.do',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '메트라이프생명',
    note: '고정 FAX 미확인 — 1588-9600 콜센터에서 가상팩스번호 안내 (100만원 이하)',
    source: 'https://www.metlife.co.kr',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: 'KDB생명',
    note: '출처 상충으로 미확인 — 02-2669-6500·02-2669-7930 두 번호가 안내됨 · 고객센터 1588-4040 확인 필요',
    source: 'https://www.kdb-life.co.kr',
    verifiedAt: '2026-12-23'
  },
  {
    insurer: '흥국화재',
    note: '질병·상해 고정 FAX 없음 — 1688-1688 상담 후 가상팩스 발급 (단체 0504-800-0303 · 배상책임 0504-800-0071)',
    source: 'https://www.heungkukfire.co.kr/FRW/compensation/accidentInfo.do',
    verifiedAt: '2026-12-23'
  }
]
