import { calendarMonthsAgo, validCareDate, type CareRecord } from './careWorkspace'

/**
 * 고지의무(계약 전 알릴의무) 정리 — 진료내역을 표준 문항별로 분류한다.
 *
 * ★ 결정론 규칙만 쓴다(AI 없음). 같은 진료내역이면 항상 같은 결과.
 * ★ 결과는 '고지 판단 참고'다. 최종 고지 여부는 설계사·고객이 청약서 문항과 대조해 확정한다.
 *   (보험사·상품마다 문항이 다르고, 심평원 내역에 없는 비급여·건강검진 소견은 여기 안 잡힌다.)
 *
 * 문항(표준형):
 *  ① 3개월 이내 — 질병확정진단·의심소견·치료·입원·수술·투약
 *  ② 1년 이내 — 추가검사(재검사)
 *  ③ 5년 이내 — 입원·수술·계속 7일 이상 치료·계속 30일 이상 투약
 *  ④ 5년 이내 중대질병 — 암·백혈병·고혈압·협심증·심근경색·심장판막증·간경화증·뇌졸중·당뇨병·에이즈
 */

export type DisclosureStatus = 'need' | 'check' | 'none'

export const DISCLOSURE_STATUS_LABEL: Record<DisclosureStatus, string> = {
  need: '고지 필요',
  check: '확인 필요',
  none: '해당 없음'
}

export interface DisclosureHit {
  /** 화면 key */
  key: string
  status: Exclude<DisclosureStatus, 'none'>
  /** 왜 걸렸는지 (예: '입원 3일', '같은 질환 통원 9회') */
  reason: string
  date: string
  hospital: string
  disease: string
}

export interface DisclosureQuestion {
  id: 'q3m' | 'q1y' | 'q5y' | 'q5yMajor'
  title: string
  detail: string
  status: DisclosureStatus
  hits: DisclosureHit[]
}

export interface DisclosureReport {
  questions: DisclosureQuestion[]
  /** 날짜를 못 읽어 기간 판정에서 빠진 기록 수 — 직접 확인 필요 */
  undatedCount: number
  totalRecords: number
}

/** 중대질병 — KCD 코드 접두 + 병명 키워드(코드 없을 때 보조). */
const MAJOR: { label: string; code: RegExp; name: RegExp }[] = [
  { label: '암', code: /^C\d{2}/i, name: /악성\s*신생물|암(?!시)|백혈병|림프종/ },
  { label: '고혈압', code: /^I1[0-5]/i, name: /고혈압/ },
  { label: '협심증', code: /^I20/i, name: /협심증/ },
  { label: '심근경색', code: /^I2[1-3]/i, name: /심근\s*경색/ },
  { label: '심장판막증', code: /^I0[5-8]|^I3[4-7]/i, name: /판막/ },
  { label: '간경화증', code: /^K74|^K70\.?3/i, name: /간\s*경[화변]/ },
  { label: '뇌졸중', code: /^I6[0-4]/i, name: /뇌졸중|뇌출혈|뇌경색/ },
  { label: '당뇨병', code: /^E1[0-4]/i, name: /당뇨/ },
  { label: '에이즈(HIV)', code: /^B2[0-4]/i, name: /HIV|후천성\s*면역\s*결핍|에이즈/i }
]

const TEST_RE = /검사|촬영|내시경|초음파|CT|MRI|조직|생검|판독/i

/** 같은 질환 묶음 키 — 코드 앞 3자리 우선, 없으면 병명. */
function groupKey(r: CareRecord): string {
  const code = r.code.replace(/\./g, '').toUpperCase()
  if (/^[A-Z]\d{2}/.test(code)) return code.slice(0, 3)
  return r.disease.trim()
}

function majorLabel(r: CareRecord): string | null {
  const code = r.code.replace(/\s/g, '')
  for (const m of MAJOR) {
    if (code && m.code.test(code)) return m.label
    if (m.name.test(r.disease)) return m.label
  }
  return null
}

const medDays = (r: CareRecord): number => r.medications.reduce((s, m) => s + (Number.isFinite(m.days) ? m.days : 0), 0)

function worst(hits: DisclosureHit[]): DisclosureStatus {
  if (hits.some((h) => h.status === 'need')) return 'need'
  return hits.length > 0 ? 'check' : 'none'
}

/** 진료내역 → 문항별 고지 판단 참고 리포트. today 는 테스트용 주입. */
export function buildDisclosureReport(records: CareRecord[], today = new Date()): DisclosureReport {
  const dated = records.filter((r) => validCareDate(r.date))
  const undatedCount = records.length - dated.length
  const from3m = calendarMonthsAgo(3, today)
  const from1y = calendarMonthsAgo(12, today)
  const from5y = calendarMonthsAgo(60, today)
  const within = (r: CareRecord, from: string): boolean => r.date >= from

  const hit = (r: CareRecord, status: DisclosureHit['status'], reason: string, tag: string): DisclosureHit => ({
    key: `${tag}:${r.key}`,
    status,
    reason,
    date: r.date,
    hospital: r.hospital || '기관 미확인',
    disease: r.disease
  })

  // ① 3개월 이내 — 진료 자체가 문항 대상. 입원·수술·투약이 있으면 고지 필요, 단순 통원은 확인 필요.
  const q3m: DisclosureHit[] = []
  for (const r of dated.filter((x) => within(x, from3m))) {
    const reasons: string[] = []
    if (r.kind === '입원') reasons.push(r.admissionDays ? `입원 ${r.admissionDays}일` : '입원')
    if (r.surgery) reasons.push('수술')
    if (r.medications.length > 0) reasons.push(`투약 ${medDays(r) || '?'}일`)
    q3m.push(reasons.length > 0 ? hit(r, 'need', reasons.join(' · '), 'q3m') : hit(r, 'check', '진찰·치료(통원)', 'q3m'))
  }

  // ② 1년 이내 추가검사(재검사) — 내역만으로 '재검사'인지 확정 못 하므로 검사성 기록을 확인 필요로.
  const q1y: DisclosureHit[] = []
  for (const r of dated.filter((x) => within(x, from1y))) {
    const tests = r.procedures.filter((p) => TEST_RE.test(p))
    if (tests.length > 0) q1y.push(hit(r, 'check', `검사 기록: ${tests.slice(0, 2).join(', ')}`, 'q1y'))
  }

  // ③ 5년 이내 — 입원·수술은 건별, 7일 이상 치료·30일 이상 투약은 같은 질환 묶음 합산.
  const in5y = dated.filter((x) => within(x, from5y))
  const q5y: DisclosureHit[] = []
  for (const r of in5y) {
    if (r.kind === '입원') q5y.push(hit(r, 'need', r.admissionDays ? `입원 ${r.admissionDays}일` : '입원', 'q5y-adm'))
    if (r.surgery) q5y.push(hit(r, 'need', '수술', 'q5y-op'))
  }
  const groups = new Map<string, CareRecord[]>()
  for (const r of in5y) {
    const k = groupKey(r)
    if (!k || /상병 정보 없음|상병 연결 미확인/.test(k)) continue
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  for (const [, list] of groups) {
    // 서열과 무관하게 그 질환의 가장 최근 진료일을 대표 날짜로 쓴다(분류기 단계 판정에 쓰임).
    const latest = [...list].sort((a, b) => b.date.localeCompare(a.date))[0]
    const visitDays = new Set(list.map((r) => r.date)).size
    const totalMed = list.reduce((s, r) => s + medDays(r), 0)
    if (visitDays >= 7) q5y.push(hit(latest, 'need', `같은 질환 치료 ${visitDays}회(7일 이상)`, 'q5y-visit'))
    if (totalMed >= 30) q5y.push(hit(latest, 'need', `같은 질환 투약 합계 ${totalMed}일(30일 이상)`, 'q5y-med'))
  }

  // ④ 5년 이내 중대질병 — 진단·치료·입원·수술·투약 어느 것이든.
  const q5yMajor: DisclosureHit[] = []
  const seenMajor = new Set<string>()
  for (const r of in5y) {
    const label = majorLabel(r)
    if (!label) continue
    const k = `${label}:${groupKey(r)}`
    if (seenMajor.has(k)) continue
    seenMajor.add(k)
    const count = in5y.filter((x) => majorLabel(x) === label && groupKey(x) === groupKey(r)).length
    q5yMajor.push(hit(r, 'need', `${label} — 진료 ${count}건`, 'q5ym'))
  }

  const questions: DisclosureQuestion[] = [
    { id: 'q3m', title: '최근 3개월 이내', detail: '질병확정진단 · 의심소견 · 치료 · 입원 · 수술 · 투약', status: worst(q3m), hits: q3m },
    { id: 'q1y', title: '최근 1년 이내', detail: '추가검사(재검사)를 받은 사실', status: worst(q1y), hits: q1y },
    { id: 'q5y', title: '최근 5년 이내', detail: '입원 · 수술 · 계속 7일 이상 치료 · 계속 30일 이상 투약', status: worst(q5y), hits: q5y },
    { id: 'q5yMajor', title: '최근 5년 이내 중대질병', detail: '암 · 백혈병 · 고혈압 · 협심증 · 심근경색 · 심장판막증 · 간경화증 · 뇌졸중 · 당뇨병 · 에이즈', status: worst(q5yMajor), hits: q5yMajor }
  ]
  return { questions, undatedCount, totalRecords: records.length }
}
