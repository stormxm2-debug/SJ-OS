import { demoOwnerName } from '@renderer/brand/brand'
import type { ScheduleEvent } from '@shared/commercial/models'
import type { Lead } from './leadService'
import type { PolicyDoc } from './policyVaultService'

/**
 * 데모(테스트) 모드 전용 가짜 데이터 — 일정 · DB배정(리드) · 증권.
 * 실제 서버/고객과 무관한 샘플이며, 데모 모드(로컬 목)에서만 로드된다.
 * 고객 id(c-demo-N)는 demoSeed.ts의 가짜 고객과 연결된다.
 */

function iso(dayOffset: number, hh: number, mm = 0): string {
  const d = new Date()
  d.setDate(d.getDate() + dayOffset)
  d.setHours(hh, mm, 0, 0)
  return d.toISOString()
}
function isoDate(dayOffset: number): string {
  const d = new Date()
  d.setDate(d.getDate() + dayOffset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 일정 — 대부분 일반 FC(u-fc), 일부 대표(u-kim). 오늘/다가오는 날짜. 장소는 네비 테스트용. */
export const demoSchedule: ScheduleEvent[] = [
  { id: 's-demo-1', staffId: 'u-fc', staffName: '일반 FC', customerId: 'c-demo-1', title: '김민재 증권 전달', type: 'delivery', startsAt: iso(0, 10, 30), status: 'planned', location: '서울 송파구 올림픽로 240' },
  { id: 's-demo-2', staffId: 'u-fc', staffName: '일반 FC', customerId: 'c-demo-2', title: '이수진 2차 만남', type: 'meeting-2', startsAt: iso(0, 14, 0), status: 'planned', location: '경기 성남시 분당구 정자일로 95', memo: '보장분석 결과 설명' },
  { id: 's-demo-3', staffId: 'u-fc', staffName: '일반 FC', customerId: 'c-demo-6', title: '한지민 클로징', type: 'closing', startsAt: iso(0, 17, 30), status: 'planned', location: '서울 마포구 양화로 45' },
  { id: 's-demo-4', staffId: 'u-fc', staffName: '일반 FC', customerId: 'c-demo-3', title: '박상호 자녀보험 상담', type: 'meeting-1', startsAt: iso(1, 11, 0), status: 'planned', location: '서울 강서구 화곡로 310' },
  { id: 's-demo-5', staffId: 'u-fc', staffName: '일반 FC', customerId: 'c-demo-5', title: '정우성 연금 제안', type: 'meeting-3', startsAt: iso(2, 15, 0), status: 'planned', location: '대전 서구 둔산로 100' },
  { id: 's-demo-6', staffId: 'u-kim', staffName: demoOwnerName(), customerId: 'c-demo-7', title: '오세훈 대표 법인보험 미팅', type: 'meeting-2', startsAt: iso(0, 9, 30), status: 'planned', location: '서울 강남구 테헤란로 521' },
  { id: 's-demo-8', staffId: 'u-kim', staffName: demoOwnerName(), leadId: 'l-demo-6', manualCustomerName: '한소희', title: '1차만남 · 한소희', type: 'meeting-1', startsAt: iso(0, 15, 0), status: 'planned', location: '서울 강동구 천호대로 1150', memo: 'DB 상담 약속 (평일 오후 희망)\n연락처 010-3390-2231' },
  { id: 's-demo-7', staffId: 'u-kim', staffName: demoOwnerName(), customerId: 'c-demo-8', title: '강다은 암보험 클로징', type: 'closing', startsAt: iso(1, 16, 0), status: 'planned', location: '인천 연수구 송도과학로 32' }
]

/** DB배정(리드) — 주소가 메모에 들어가 DB배정 화면에서 네비 버튼이 뜬다. */
export const demoLeads: Lead[] = [
  { id: 'l-demo-1', name: '조현우', phone: '010-3312-7788', source: '네이버광고', memo: '거주지: 서울시 노원구 상계로 123', status: 'new', dbType: '소상공인DB', vendor: '블루넷', assignedFcId: 'u-fc', assignedFcName: '일반 FC', assignedAt: iso(0, 9), firstCallAt: null, createdAt: iso(-1, 9) },
  { id: 'l-demo-2', name: '백지영', phone: '010-9921-3345', source: 'DB', memo: '희망지역: 경기 수원시 영통구 광교중앙로 145', status: 'called', dbType: '여성일반DB', vendor: '디비킹', assignedFcId: 'u-fc', assignedFcName: '일반 FC', assignedAt: iso(-1, 10), firstCallAt: iso(-1, 14), createdAt: iso(-2, 9) },
  { id: 'l-demo-3', name: '남궁민', phone: '010-5567-9980', source: '인스타', memo: '부산 해운대구 우동 센텀2로 25', status: 'appointment', dbType: '실버DB', vendor: '블루넷', assignedFcId: 'u-fc', assignedFcName: '일반 FC', assignedAt: iso(-1, 11), firstCallAt: iso(-1, 15), createdAt: iso(-3, 9) },
  { id: 'l-demo-4', name: '서예지', phone: '010-2278-1122', source: 'DB', memo: '대구 수성구 범어동 달구벌대로 2100', status: 'absent', dbType: '소상공인DB', vendor: '디비킹', assignedFcId: 'u-fc', assignedFcName: '일반 FC', assignedAt: iso(0, 8), firstCallAt: null, createdAt: iso(-1, 9) },
  { id: 'l-demo-5', name: '김래원', phone: '010-7745-6610', source: '지인소개', memo: '거주지: 인천 서구 청라대로 500', status: 'consulting', dbType: '여성일반DB', vendor: '블루넷', assignedFcId: 'u-kim', assignedFcName: demoOwnerName(), assignedAt: iso(-2, 10), firstCallAt: iso(-2, 13), createdAt: iso(-4, 9) },
  { id: 'l-demo-6', name: '한소희', phone: '010-3390-2231', source: '네이버광고', memo: '날짜: 12월 08일 / 상품: 실버 / 시/도: 서울 / 구군/동읍면: 강동구 / 나이: 1968-03-12 / 성별: 여 / 메모: 천호대로 1150 인근/본인점검/보험료:25만원대/오후통화희망/평일방문희망', status: 'appointment', fcNote: '1차 통화: 1차상담 (12/8)\n상담 약속: 오늘 오후 3시 · 고객 자택', dbType: '실버DB', vendor: '디비킹', assignedFcId: 'u-kim', assignedFcName: demoOwnerName(), assignedAt: iso(0, 9, 30), firstCallAt: null, createdAt: iso(0, 8) }
]

/** 증권 — 가짜 고객(c-demo-N)에 연결. 자사/기존, 날짜, 알릴의무 요약 포함. */
export const demoPolicies: PolicyDoc[] = [
  { id: 'p-demo-1', customerId: 'c-demo-1', customerName: '김민재', insurer: '삼성화재', product: '마이헬스파트너 종합보험', filePath: 'demo/p1.pdf', fileName: '김민재_삼성화재.pdf', policyDate: isoDate(-400), exemptionSummary: `보장개시일 ${isoDate(-400)} | 면책: 암 진단 90일 | 감액: 뇌출혈진단비 1년 50%`, exemptionEnd: isoDate(-310), policyKind: 'ours', renewalDate: null, paidupDate: isoDate(3650), maturityDate: null, createdAt: iso(-30, 9) },
  { id: 'p-demo-2', customerId: 'c-demo-1', customerName: '김민재', insurer: '메리츠화재', product: '(무)메리츠 실손의료비', filePath: 'demo/p2.pdf', fileName: '김민재_메리츠_실손.pdf', policyDate: isoDate(-200), exemptionSummary: null, exemptionEnd: null, policyKind: 'existing', renewalDate: isoDate(160), paidupDate: null, maturityDate: null, createdAt: iso(-20, 9) },
  { id: 'p-demo-3', customerId: 'c-demo-7', customerName: '오세훈', insurer: '삼성생명', product: '행복한종신보험', filePath: 'demo/p3.pdf', fileName: '오세훈_삼성생명_종신.pdf', policyDate: isoDate(-800), exemptionSummary: `보장개시일 ${isoDate(-800)} | 면책: 질병사망 2년 | 부담보: 위장 5년(~${isoDate(1025)})`, exemptionEnd: isoDate(-70), policyKind: 'ours', renewalDate: null, paidupDate: isoDate(1500), maturityDate: null, createdAt: iso(-15, 9) },
  { id: 'p-demo-4', customerId: 'c-demo-8', customerName: '강다은', insurer: '현대해상', product: '굿앤굿 어린이·여성 암보험', filePath: 'demo/p4.pdf', fileName: '강다은_현대해상_암.pdf', policyDate: isoDate(-150), exemptionSummary: `보장개시일 ${isoDate(-150)} | 면책: 유방암 진단 90일, 일반암 진단 90일 | 감액: 암진단비 1년 50%`, exemptionEnd: isoDate(-60), policyKind: 'ours', renewalDate: null, paidupDate: isoDate(5400), maturityDate: null, createdAt: iso(-10, 9) },
  { id: 'p-demo-5', customerId: 'c-demo-2', customerName: '이수진', insurer: '현대해상', product: '건강보험 간편심사', filePath: 'demo/p5.pdf', fileName: '이수진_현대해상.pdf', policyDate: isoDate(-90), exemptionSummary: `보장개시일 ${isoDate(-90)} | 면책: 암 진단 90일`, exemptionEnd: isoDate(0), policyKind: 'ours', renewalDate: null, paidupDate: null, maturityDate: null, createdAt: iso(-5, 9) }
]
