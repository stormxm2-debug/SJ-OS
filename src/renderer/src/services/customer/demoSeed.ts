import { demoOwnerName } from '@renderer/brand/brand'
import type { CustomerRecord, CustomerStatus } from '@shared/commercial/models'

/**
 * 데모(테스트) 모드 전용 가짜 고객 데이터.
 * 실제 서버/고객정보와 전혀 무관한 샘플이며, 데모 모드(로컬 목)에서만 로드된다.
 * 주민번호 등은 형식만 맞춘 가짜 값(실존 인물 아님).
 */

type Seed = {
  name: string
  owner: 'fc' | 'kim'
  phone: string
  rrn: string
  job: string
  address: string
  status: CustomerStatus
  tags: string[]
  medical?: string
  h?: number
  w?: number
  insurers?: string[]
  memo?: string
  source?: string
}

const OWNERS = {
  fc: { id: 'u-fc', name: '일반 FC' },
  kim: { id: 'u-kim', name: demoOwnerName() }
} as const

const SEEDS: Seed[] = [
  { name: '김민재', owner: 'fc', phone: '010-2341-5582', rrn: '880312-1000000', job: '회사원(사무직)', address: '서울 송파구 올림픽로 240', status: 'contracted', tags: ['실손', '우량'], h: 176, w: 74, insurers: ['삼성화재', '메리츠화재'], source: '지인소개' },
  { name: '이수진', owner: 'fc', phone: '010-8812-3390', rrn: '920705-2000000', job: '간호사', address: '경기 성남시 분당구 정자일로 95', status: 'consulting', tags: ['암보험', '여성'], medical: '갑상선 결절(경과관찰)', h: 162, w: 53, insurers: ['현대해상'], source: 'DB' },
  { name: '박상호', owner: 'fc', phone: '010-5567-1120', rrn: '750920-1000000', job: '자영업(요식업)', address: '서울 강서구 화곡로 310', status: 'proposal', tags: ['종신', '사업자'], h: 180, w: 88, memo: '2월 자녀 보험 추가 상담 예정', source: '네이버광고' },
  { name: '최유나', owner: 'fc', phone: '010-3390-7745', rrn: '990214-2000000', job: '대학생', address: '부산 해운대구 센텀중앙로 55', status: 'new', tags: ['실손', '신규'], h: 165, w: 50, source: 'DB' },
  { name: '정우성', owner: 'fc', phone: '010-7781-2234', rrn: '830519-1000000', job: '공무원', address: '대전 서구 둔산로 100', status: 'contacted', tags: ['연금', '우량'], h: 178, w: 72, insurers: ['교보생명'], source: '지인소개' },
  { name: '한지민', owner: 'fc', phone: '010-4420-9981', rrn: '950801-2000000', job: '디자이너(프리랜서)', address: '서울 마포구 양화로 45', status: 'closing', tags: ['암보험', '프리랜서'], medical: '편두통', h: 167, w: 55, insurers: ['DB손해보험'], memo: '이번 주 청약 예정', source: '인스타' },
  { name: '오세훈', owner: 'kim', phone: '010-6612-3345', rrn: '700112-1000000', job: '법인대표', address: '서울 강남구 테헤란로 521', status: 'contracted', tags: ['CEO', 'VIP', '종신'], h: 174, w: 80, insurers: ['삼성생명', '한화생명', '메리츠화재'], memo: '법인 단체보험 검토', source: '대표소개' },
  { name: '강다은', owner: 'kim', phone: '010-2278-6640', rrn: '911103-2000000', job: '약사', address: '인천 연수구 송도과학로 32', status: 'consulting', tags: ['여성', '암보험', '우량'], h: 160, w: 48, insurers: ['현대해상'], source: '지인소개' },
  { name: '서동현', owner: 'fc', phone: '010-9934-1120', rrn: '860727-1000000', job: '건설현장 기술자', address: '경기 김포시 김포한강로 1200', status: 'proposal', tags: ['상해', '위험직'], medical: '허리 디스크 수술(2022)', h: 182, w: 85, memo: '직업급수 확인 필요', source: 'DB' },
  { name: '윤아름', owner: 'fc', phone: '010-3345-7789', rrn: '970509-2000000', job: '승무원', address: '서울 강동구 천호대로 1000', status: 'contacted', tags: ['실손', '여성'], h: 169, w: 54, source: '네이버광고' },
  { name: '임재혁', owner: 'fc', phone: '010-5590-2231', rrn: '820303-1000000', job: '택시운전', address: '대구 수성구 달구벌대로 2450', status: 'lost', tags: ['상해', '위험직'], medical: '고혈압 약 복용', h: 171, w: 79, memo: '보류 — 6개월 후 재접촉', source: 'DB' },
  { name: '노을', owner: 'fc', phone: '010-7723-9980', rrn: '011218-3000000', job: '중학생', address: '서울 송파구 올림픽로 240', status: 'contracted', tags: ['어린이', '실손'], h: 158, w: 47, memo: '김민재 고객 자녀', source: '가족' }
]

function build(): CustomerRecord[] {
  const base = Date.parse('2026-11-01T09:00:00.000Z')
  return SEEDS.map((s, i) => {
    const o = OWNERS[s.owner]
    const yy = Number(s.rrn.slice(0, 2))
    const genderDigit = s.rrn.slice(7, 8)
    const century = genderDigit === '3' || genderDigit === '4' ? 2000 : 1900
    const birthDate = `${century + yy}-${s.rrn.slice(2, 4)}-${s.rrn.slice(4, 6)}`
    const ts = new Date(base + i * 36e5).toISOString()
    return {
      id: `c-demo-${i + 1}`,
      ownerStaffId: o.id,
      ownerStaffName: o.name,
      teamId: '1팀',
      name: s.name,
      phone: s.phone,
      birthDate,
      address: s.address,
      source: s.source,
      status: s.status,
      tags: s.tags,
      memo: s.memo,
      rrn: s.rrn,
      medicalHistory: s.medical,
      job: s.job,
      heightCm: s.h,
      weightKg: s.w,
      registeredInsurers: s.insurers ?? [],
      attachments: [],
      createdAt: ts,
      updatedAt: ts
    }
  })
}

export const demoCustomers: CustomerRecord[] = build()
