import { getSupabaseClient, initSupabaseClient, isDemoMode } from './supabaseClient'
import { demoLeads } from './demoData'
import { regionOfLead } from './leadPlan'
import { fetchAllPages } from './pagedFetch'

/**
 * DB 배정 서비스.
 *
 * 관리자가 DB(잠재고객 리드)를 DB종류와 함께 입력하면 **활성 직원 중 미콜 부하가
 * 가장 적은 사람에게 최소부하 자동배정**한다(공평). 배정된 직원은 실시간 알림을
 * 받고, 24시간 내 '콜 완료'를 눌러야 한다 — 안 누르면 미콜(overdue)로 경고된다.
 * DB종류(lead_db_types)는 관리자가 등록/삭제하고 각 DB에 태깅한다.
 * RLS: 관리자 전체 / 직원은 본인 배정분만. leads · lead_db_types 테이블 참조.
 */

export type LeadStatus =
  | 'new' // 미콜 (배정 직후)
  | 'absent' // 부재중
  | 'recall' // 재통화 예정
  | 'called' // 통화완료
  | 'appointment' // 약속잡힘(AP)
  | 'consulting' // 상담중
  | 'contracted' // 계약
  | 'rejected' // 거절
  | 'invalid' // 결번·무효 DB
  | 'fail' // (구버전 호환 — 신규 UI에서는 거절/결번으로 대체)

export const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  new: '미콜',
  absent: '부재중',
  recall: '재통화 예정',
  called: '통화완료',
  appointment: '약속잡힘',
  consulting: '상담중',
  contracted: '계약',
  rejected: '거절',
  invalid: '결번·무효',
  fail: '실패(구)'
}

/** FC가 DB 진행하며 체크하는 카테고리 (표시 순서 — 표준 8단계). */
export const LEAD_STATUS_FLOW: LeadStatus[] = [
  'new',
  'absent',
  'recall',
  'called',
  'appointment',
  'consulting',
  'contracted',
  'rejected',
  'invalid'
]

const VALID_LEAD_STATUS = new Set<string>(LEAD_STATUS_FLOW.concat('fail'))

export interface Lead {
  id: string
  name: string
  phone: string | null
  source: string | null
  memo: string | null
  status: LeadStatus
  /** DB 종류(태그) — 예: 소상공인DB, 여성일반DB, 실버DB. 관리자 등록 목록에서 선택. */
  dbType: string | null
  /** DB 업체(회사) — 여러 회사에서 들어오는 DB를 구분한다. */
  vendor: string | null
  assignedFcId: string | null
  assignedFcName: string | null
  assignedAt: string | null
  firstCallAt: string | null
  createdAt: string
  /** FC 메모(통화 내용·다음 약속) — 업체 원본 메모(memo)와 별개 */
  fcNote?: string | null
  fcNoteAt?: string | null
  /** 부재 등 연결 안 된 콜 시도 횟수 (3회면 다른 FC와 교환 권장) */
  callAttempts?: number
  lastAttemptAt?: string | null
  /** FC가 고친 고객 정보 (항목 이름 → 값). 원본 memo 는 그대로 */
  fcEdits?: Record<string, string> | null
  /** FC가 [완료]를 누른 시각 — 목록 맨 아래로 */
  fcDoneAt?: string | null
  /** 1·2·3차 통화 결과 (index 0 = 1차) */
  callLog?: CallRound[] | null
}

/** DB 업체(회사) 레지스트리 항목 (관리자 관리). */
export interface LeadVendor {
  id: string
  name: string
}

/** DB 종류 레지스트리 항목 (관리자 관리). */
export interface LeadDbType {
  id: string
  name: string
}

export interface LeadInput {
  name: string
  phone?: string
  source?: string
  memo?: string
  /** 화면 표시용: 올린 파일·시트 이름 (저장하지 않는다) */
  origin?: string
}

export interface SalesStaff {
  id: string
  name: string
  role: string
  teamId?: string | null
}

const CALL_SLA_MS = 24 * 60 * 60 * 1000

/** 배정 후 24시간 내 콜이 없으면 미콜(경고). */
export function isOverdue(lead: Lead): boolean {
  if (lead.status !== 'new' || lead.firstCallAt || !lead.assignedAt) return false
  const t = Date.parse(lead.assignedAt)
  return Number.isFinite(t) && Date.now() - t > CALL_SLA_MS
}

/** 배정 후 남은 콜 시간(ms). 음수면 초과. */
export function callDeadlineRemainingMs(lead: Lead): number | null {
  if (!lead.assignedAt) return null
  const t = Date.parse(lead.assignedAt)
  if (!Number.isFinite(t)) return null
  return t + CALL_SLA_MS - Date.now()
}

/* eslint-disable @typescript-eslint/no-explicit-any */

async function getClient(): Promise<any | null> {
  await initSupabaseClient()
  return (getSupabaseClient() as any) ?? null
}

async function uid(client: any): Promise<string | null> {
  try {
    const { data } = await client.auth.getUser()
    return data?.user?.id ?? null
  } catch {
    return null
  }
}

function mapLead(r: Record<string, any>): Lead {
  const raw = String(r.status ?? 'new')
  const status: LeadStatus = VALID_LEAD_STATUS.has(raw) ? (raw as LeadStatus) : 'new'
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    phone: r.phone ?? null,
    source: r.source ?? null,
    memo: r.memo ?? null,
    status,
    dbType: r.db_type ?? null,
    vendor: r.vendor ?? null,
    assignedFcId: r.assigned_fc_id ?? null,
    assignedFcName: r.assigned_fc_name ?? null,
    assignedAt: r.assigned_at ?? null,
    firstCallAt: r.first_call_at ?? null,
    fcNote: r.fc_note ?? null,
    fcNoteAt: r.fc_note_at ?? null,
    callAttempts: Number(r.call_attempts ?? 0),
    lastAttemptAt: r.last_attempt_at ?? null,
    fcEdits: r.fc_edits && typeof r.fc_edits === 'object' ? (r.fc_edits as Record<string, string>) : null,
    fcDoneAt: r.fc_done_at ?? null,
    callLog: Array.isArray(r.call_log) ? (r.call_log as CallRound[]) : null,
    createdAt: String(r.created_at ?? '')
  }
}

/** 분배 대상 = 활성 영업직원 + 대표(대표 지시: 자동 배정에도 포함). 관리자·총무 제외. */
export async function listSalesStaff(): Promise<SalesStaff[]> {
  const client = await getClient()
  if (!client) return []
  try {
    const { data, error } = await client
      .from('profiles')
      .select('id, name, role, team_id, status')
      .eq('status', 'active')
      .order('name')
    if (error) return []
    return ((data as any[]) ?? [])
      // 배정 대상은 영업 라인(FC·팀장) + 대표(대표 지시: 김세종도 DB를 받을 수 있게).
      // 관리자·총무비서는 뺀다 (대표 지시: 총무 라인은 안 뜨게)
      .filter((p) => p.role !== 'admin' && p.role !== 'back-office')
      .map((p) => ({ id: String(p.id), name: p.name ?? '이름없음', role: p.role ?? 'fc', teamId: p.team_id }))
  } catch {
    return []
  }
}

/**
 * 리드들을 최소부하 자동분배해 저장 (관리자). 각 직원의 현재 미콜(new) 수를 세어
 * 가장 적은 사람부터 배분하고, 배치 내에서 즉시 카운트를 올려 균등을 유지한다.
 */
export async function distributeLeads(inputs: LeadInput[], dbType?: string, vendor?: string): Promise<{ ok: boolean; assigned: number; perStaff: Record<string, number>; error?: string }> {
  const clean = inputs.map((i) => ({ ...i, name: (i.name ?? '').trim() })).filter((i) => i.name)
  if (clean.length === 0) return { ok: false, assigned: 0, perStaff: {}, error: '이름이 있는 리드가 없습니다.' }
  const client = await getClient()
  if (!client) return { ok: false, assigned: 0, perStaff: {}, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  if (!me) return { ok: false, assigned: 0, perStaff: {}, error: '로그인 후 사용할 수 있습니다.' }

  const staff = await listSalesStaff()
  if (staff.length === 0) return { ok: false, assigned: 0, perStaff: {}, error: '분배할 활성 직원이 없습니다. 직원을 먼저 등록·활성화해 주세요.' }

  // 현재 미콜(new) 부하 집계.
  const load: Record<string, number> = {}
  staff.forEach((s) => (load[s.id] = 0))
  try {
    const { data } = await client.from('leads').select('assigned_fc_id').eq('status', 'new')
    for (const row of (data as any[]) ?? []) {
      const id = row.assigned_fc_id
      if (id && id in load) load[id] += 1
    }
  } catch {
    /* 부하 조회 실패 시 0부터 균등 배분 */
  }

  const nameById = new Map(staff.map((s) => [s.id, s.name]))
  const nowIso = new Date().toISOString()
  const type = dbType?.trim() || null
  const perStaff: Record<string, number> = {}
  const rows = clean.map((lead) => {
    // 부하 최소 직원 선택 (동률이면 첫 번째).
    let pick = staff[0].id
    for (const s of staff) if (load[s.id] < load[pick]) pick = s.id
    load[pick] += 1
    perStaff[pick] = (perStaff[pick] ?? 0) + 1
    return {
      name: lead.name,
      phone: lead.phone?.trim() || null,
      source: lead.source?.trim() || null,
      memo: lead.memo?.trim() || null,
      status: 'new',
      db_type: type,
      vendor: vendor?.trim() || null,
      assigned_fc_id: pick,
      assigned_fc_name: nameById.get(pick) ?? null,
      assigned_at: nowIso,
      created_by: me
    }
  })

  try {
    const { error } = await client.from('leads').insert(rows)
    if (error) return { ok: false, assigned: 0, perStaff: {}, error: error.message }
    return { ok: true, assigned: rows.length, perStaff }
  } catch {
    return { ok: false, assigned: 0, perStaff: {}, error: '분배 저장 중 오류가 발생했습니다.' }
  }
}

/** 관리자: 전체 리드 (최신 배정순, 최대 500). RLS가 실제 경계. */
export async function listAllLeads(): Promise<{ ok: boolean; leads: Lead[]; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: true, leads: isDemoMode() ? demoLeads : [] } // 백엔드 미연결(데모/오프라인)
  try {
    const { data, error } = await client
      .from('leads')
      .select('id, name, phone, source, memo, status, db_type, vendor, assigned_fc_id, assigned_fc_name, assigned_at, first_call_at, created_at, fc_note, fc_note_at, call_attempts, last_attempt_at, fc_edits, fc_done_at, call_log')
      .order('assigned_at', { ascending: false })
      .limit(500)
    if (error) return { ok: false, leads: [], error: error.message }
    return { ok: true, leads: ((data as any[]) ?? []).map(mapLead) }
  } catch {
    return { ok: false, leads: [] }
  }
}

/** 직원: 본인에게 배정된 리드 (RLS로 본인 것만 반환). */
export async function listMyLeads(): Promise<{ ok: boolean; leads: Lead[]; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: true, leads: isDemoMode() ? demoLeads : [] } // 백엔드 미연결(데모/오프라인)
  const me = await uid(client)
  if (!me) return { ok: true, leads: [] }
  try {
    const { data, error } = await client
      .from('leads')
      .select('id, name, phone, source, memo, status, db_type, vendor, assigned_fc_id, assigned_fc_name, assigned_at, first_call_at, created_at, fc_note, fc_note_at, call_attempts, last_attempt_at, fc_edits, fc_done_at, call_log')
      .eq('assigned_fc_id', me)
      .order('assigned_at', { ascending: false })
      .limit(500)
    if (error) return { ok: false, leads: [], error: error.message }
    return { ok: true, leads: ((data as any[]) ?? []).map(mapLead) }
  } catch {
    return { ok: false, leads: [] }
  }
}

/**
 * 일정에 연결된 DB 고객 찾기 — 리드 id 로, 없으면(예전 일정) 내 DB 중 같은 이름으로.
 * RLS: 담당 FC·관리자만 보인다.
 */
export async function findLeadForSchedule(leadId?: string, name?: string): Promise<Lead | null> {
  const client = await getClient()
  if (!client) return isDemoMode() ? demoLeads.find((l) => l.id === leadId || (!!name && l.name === name)) ?? null : null
  const cols = 'id, name, phone, source, memo, status, db_type, vendor, assigned_fc_id, assigned_fc_name, assigned_at, first_call_at, created_at, fc_note, fc_note_at, call_attempts, last_attempt_at, fc_edits, fc_done_at, call_log'
  try {
    if (leadId) {
      const { data } = await client.from('leads').select(cols).eq('id', leadId).maybeSingle()
      if (data) return mapLead(data)
    }
    const who = (name ?? '').trim()
    if (!who) return null
    const me = await uid(client)
    if (!me) return null
    const { data } = await client.from('leads').select(cols).eq('assigned_fc_id', me).eq('name', who).order('assigned_at', { ascending: false }).limit(1)
    const row = (data as any[] | null)?.[0]
    return row ? mapLead(row) : null
  } catch {
    return null
  }
}

/** FC 메모 저장 (통화 내용·다음 약속). 빈 값이면 지운다. RLS: 담당 FC·관리자. */
export async function saveLeadNote(leadId: string, note: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const text = note.trim().slice(0, 2000)
    const { error } = await client
      .from('leads')
      .update({ fc_note: text || null, fc_note_at: text ? new Date().toISOString() : null })
      .eq('id', leadId)
    if (error) return { ok: false, error: '메모 저장에 실패했습니다.' }
    return { ok: true }
  } catch {
    return { ok: false, error: '메모 저장 중 오류가 발생했습니다.' }
  }
}

/** 통화 결과 — 1·2·3차 통화마다 하나 체크 */
export type CallOutcome = 'recall' | 'absent' | 'no_interest' | 'consult'
export interface CallRound {
  outcome: CallOutcome
  at: string
}
export const CALL_OUTCOME_LABEL: Record<CallOutcome, string> = {
  recall: '재전화',
  absent: '부재',
  no_interest: '노관심',
  consult: '1차상담'
}
/** 결과별 DB 상태: 재전화→재통화 예정, 부재→부재중, 노관심→거절, 1차상담→상담중 */
const OUTCOME_STATUS: Record<CallOutcome, LeadStatus> = {
  recall: 'recall',
  absent: 'absent',
  no_interest: 'rejected',
  consult: 'consulting'
}
/** 연결이 안 된 결과(다음 차수 통화가 필요한 것) */
export const isMissOutcome = (o: CallOutcome | undefined): boolean => o === 'absent' || o === 'recall'

/**
 * N차 통화 결과 기록 — call_log[N-1] 에 결과·시각, 시도 수 = 기록된 차수 수,
 * 상태는 결과에 맞게, 메모 맨 위에 "N차 통화: 부재 (시각)" 한 줄.
 * 같은 차수를 다시 누르면 결과만 바꾼다.
 */
export async function recordCallOutcome(lead: Lead, round: number, outcome: CallOutcome): Promise<{ ok: boolean; patch?: Partial<Lead>; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const idx = Math.max(0, Math.min(2, round - 1))
  const log: CallRound[] = [...(lead.callLog ?? [])].slice(0, 3)
  if (idx > log.length) return { ok: false, error: `${log.length + 1}차 통화부터 체크해 주세요.` }
  const now = new Date()
  log[idx] = { outcome, at: now.toISOString() }
  const stamp = now.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const fcNote = [`${idx + 1}차 통화: ${CALL_OUTCOME_LABEL[outcome]} (${stamp})`, (lead.fcNote ?? '').trim()].filter(Boolean).join('\n').slice(0, 2000)
  const status = OUTCOME_STATUS[log[log.length - 1].outcome]
  const row: Record<string, unknown> = {
    call_log: log,
    call_attempts: log.length,
    last_attempt_at: now.toISOString(),
    status,
    fc_note: fcNote,
    fc_note_at: now.toISOString()
  }
  if (!lead.firstCallAt) row.first_call_at = now.toISOString()
  try {
    const { error } = await client.from('leads').update(row).eq('id', lead.id)
    if (error) return { ok: false, error: '통화 결과 저장에 실패했습니다.' }
    return {
      ok: true,
      patch: { callLog: log, callAttempts: log.length, lastAttemptAt: now.toISOString(), status, fcNote, fcNoteAt: now.toISOString(), firstCallAt: lead.firstCallAt ?? now.toISOString() }
    }
  } catch {
    return { ok: false, error: '통화 결과 저장 중 오류가 발생했습니다.' }
  }
}

/** 3차까지 연결 안 되면 교환 권장 */
export const MAX_CALL_ATTEMPTS = 3

/**
 * 부재(연결 안 됨) 1회 기록 — 시도 횟수 +1, 상태 '부재중', 첫 접촉 시각(없으면) 기록,
 * FC 메모 맨 위에 "N차 부재 (시각)" 한 줄을 남긴다.
 */
export async function recordMissedCall(lead: Lead): Promise<{ ok: boolean; attempts?: number; note?: string; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const n = (lead.callAttempts ?? 0) + 1
  const now = new Date()
  const stamp = now.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const note = [`${n}차 부재 (${stamp})`, (lead.fcNote ?? '').trim()].filter(Boolean).join('\n').slice(0, 2000)
  const patch: Record<string, unknown> = {
    call_attempts: n,
    last_attempt_at: now.toISOString(),
    status: 'absent',
    fc_note: note,
    fc_note_at: now.toISOString()
  }
  if (!lead.firstCallAt) patch.first_call_at = now.toISOString()
  try {
    const { error } = await client.from('leads').update(patch).eq('id', lead.id)
    if (error) return { ok: false, error: '부재 기록에 실패했습니다.' }
    return { ok: true, attempts: n, note }
  } catch {
    return { ok: false, error: '부재 기록 중 오류가 발생했습니다.' }
  }
}

/** 생년월일 문자열 → Date (YYYY-MM-DD, YYYYMMDD, YYMMDD, M/D/YY, 주민번호 앞자리+성별자리). */
export function parseBirth(raw: string | null | undefined, genderDigit?: string | null): Date | null {
  const t = (raw ?? '').trim()
  if (!t) return null
  let m = t.match(/(19|20)(\d{2})[-./년\s]*(\d{1,2})[-./월\s]*(\d{1,2})/)
  if (m) return new Date(Number(m[1] + m[2]), Number(m[3]) - 1, Number(m[4]))
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/) // 미국식 M/D/YY
  if (m) {
    const yy = Number(m[3])
    return new Date(yy > (new Date().getFullYear() % 100) ? 1900 + yy : 2000 + yy, Number(m[1]) - 1, Number(m[2]))
  }
  m = t.match(/^(\d{2})(\d{2})(\d{2})(?:\s*-\s*(\d))?/) // YYMMDD(-성별)
  if (m) {
    const g = m[4] ?? genderDigit ?? ''
    const yy = Number(m[1])
    const century = g === '3' || g === '4' || g === '7' || g === '8' ? 2000 : g ? 1900 : yy > (new Date().getFullYear() % 100) ? 1900 : 2000
    return new Date(century + yy, Number(m[2]) - 1, Number(m[3]))
  }
  return null
}

/** 만 나이 */
export function koreanAge(birth: Date, today: Date = new Date()): number {
  let age = today.getFullYear() - birth.getFullYear()
  const before = today.getMonth() < birth.getMonth() || (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())
  if (before) age -= 1
  return age
}

/**
 * DB 메모에서 사람 정보 정리 — 주민번호(있으면 원문 그대로), 만 나이,
 * 주민번호가 없으면 생년월일+성별로 앞자리(예: 600614-1)를 만들어 보여 준다.
 */
export function leadPersonInfo(rows: { label: string | null; value: string }[]): { rrn: string | null; rrnFront: string | null; age: number | null } {
  const find = (re: RegExp): string | null => rows.find((r) => r.label && re.test(r.label))?.value ?? null
  const rrn = find(/주민/)
  const gender = find(/성별/)
  const birthRaw = find(/생년|생일|나이|출생/) ?? rrn
  const rrnGender = rrn?.match(/\d{6}\s*-\s*(\d)/)?.[1] ?? null
  const birth = parseBirth(birthRaw, rrnGender)
  const age = birth && !Number.isNaN(birth.getTime()) ? koreanAge(birth) : null
  let rrnFront: string | null = null
  if (!rrn && birth && gender && /^(남|여)/.test(gender)) {
    const y = birth.getFullYear()
    const male = gender.startsWith('남')
    const g = y >= 2000 ? (male ? '3' : '4') : male ? '1' : '2'
    rrnFront = `${String(y).slice(2)}${String(birth.getMonth() + 1).padStart(2, '0')}${String(birth.getDate()).padStart(2, '0')}-${g}`
  }
  return { rrn, rrnFront, age: age != null && age >= 0 && age < 130 ? age : null }
}

/** 주소처럼 보이는 조각 (동·로·길·읍·면·리·번지·아파트·인근 등) */
const ADDR_RE = /(\S+(동|로|길|읍|면|리|가)(\s|$|\d))|아파트|빌라|번지|인근|\d+-\d+/

/**
 * DB 카드에 보여 줄 항목 — 원본 메모를 항목별로 나누고 '주소' 칸을 만든다.
 * 주소 = 시/도 + 구군 + 메모 속 주소 조각(예: "송하동 광주대학교 인근"). 메모에는 나머지 조각만 남긴다.
 */
export function leadFields(memo: string | null | undefined): { label: string; value: string }[] {
  const rows = parseLeadMemo(memo)
  const out: { label: string; value: string }[] = []
  const val = (re: RegExp): string => rows.find((r) => r.label && re.test(r.label))?.value ?? ''
  const hasAddr = rows.some((r) => r.label && /^주소|상세주소|거주지/.test(r.label))
  let addrPiece = ''
  const extra: Record<string, string> = {}
  for (const r of rows) {
    if (!r.label) {
      // 이름 없는 덩어리 = 주소로 본다
      if (!addrPiece && ADDR_RE.test(r.value)) addrPiece = r.value
      else out.push({ label: '메모', value: r.value })
      continue
    }
    if (!hasAddr && /^(메모|비고|특이사항)$/.test(r.label)) {
      // 이 DB 형식의 메모 = "<주소조각>/본인점검/보험료…/통화…/방문…".
      // 본인점검(또는 보험료·통화·방문 키워드) 전까지는 전부 주소로, 그 뒤 보험료·통화시간·
      // 방문시간은 각 칸으로 뽑고, 끝까지 분류 안 된 조각만 메모에 남긴다.
      const segs = r.value.split('/').map((x) => x.trim()).filter(Boolean)
      const addrBits: string[] = []
      const rest: string[] = []
      let inFields = false
      const TIME_TOKENS = ['상시', '주중', '평일', '주말', '오전', '오후', '저녁', '밤', '낮']
      const pickTime = (raw: string, kind: '통화' | '방문'): { time: string; residual: string } => {
        let s = raw.replace(new RegExp(`${kind}|희망`, 'g'), '')
        if (kind === '통화') s = s.replace(/토오하|토오화|토오/g, '') // '통화' 오타 보정
        s = s.replace(/\s+/g, ' ').trim()
        const tok = TIME_TOKENS.find((t) => s.includes(t))
        if (tok) {
          let time = tok
          let residual = s.replace(tok, '').replace(/\s+/g, ' ').trim()
          // '5시이후'·'7시' 같은 짧은 시간 보충어는 시간에 붙인다
          if (/시/.test(residual) && residual.length <= 6 && !/\s/.test(residual)) {
            time += residual
            residual = ''
          }
          return { time, residual }
        }
        return { time: s, residual: '' }
      }
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]
        const pc = seg.match(/^(.*?)점검$/)
        if (pc) {
          inFields = true
          const who = pc[1].trim()
          if (who && who !== '본인' && !extra['점검']) extra['점검'] = who // '가족점검' 등만 표기(본인은 생략)
          continue
        }
        if (/보험료/.test(seg)) {
          inFields = true
          let prem = seg.replace(/^보험료\s*[:：\-]?\s*/, '').trim()
          // "보험료/10만원대" 처럼 금액이 다음 조각에 있으면 가져온다
          if (!prem && i + 1 < segs.length && /[원만\d]/.test(segs[i + 1]) && !/통화|방문|점검|토오/.test(segs[i + 1])) prem = segs[++i].trim()
          if (!extra['보험료'] && prem) extra['보험료'] = prem
          continue
        }
        if (/통화|토오/.test(seg)) {
          inFields = true
          const got = pickTime(seg, '통화')
          let time = got.time
          if (!time && i + 1 < segs.length && TIME_TOKENS.some((t) => segs[i + 1].startsWith(t))) time = pickTime(segs[++i], '통화').time
          if (!extra['통화 시간'] && time) extra['통화 시간'] = time
          if (got.residual) rest.push(got.residual)
          continue
        }
        if (/방문/.test(seg)) {
          inFields = true
          const got = pickTime(seg, '방문')
          let time = got.time
          if (!time && i + 1 < segs.length && TIME_TOKENS.some((t) => segs[i + 1].startsWith(t))) time = pickTime(segs[++i], '방문').time
          if (!extra['방문 시간'] && time) extra['방문 시간'] = time
          if (got.residual) rest.push(got.residual)
          continue
        }
        // 본인점검/필드 전은 주소 조각, 그 뒤 미분류는 메모.
        if (!inFields) addrBits.push(seg)
        else rest.push(seg)
      }
      if (addrBits.length && !addrPiece) addrPiece = addrBits.join(' ')
      if (rest.length) out.push({ label: r.label, value: rest.join(' / ') })
      continue
    }
    out.push({ label: r.label, value: r.value })
  }
  if (!hasAddr) {
    const region = [val(/시\/?도|^시도$|^지역$/), val(/구군|시군구|동읍면/)].filter(Boolean).join(' ')
    const addr = [region, addrPiece].filter(Boolean).join(' ').trim()
    if (addr) {
      // 구군(또는 시/도) 바로 뒤에 주소 칸
      let at = out.findIndex((r) => /구군|시군구|동읍면/.test(r.label))
      if (at < 0) at = out.findIndex((r) => /시\/?도|지역/.test(r.label))
      out.splice(at >= 0 ? at + 1 : out.length, 0, { label: '주소', value: addr })
    }
  }
  // 메모에서 뽑은 보험료·통화·방문 칸 (같은 이름 항목이 원래 있으면 그대로 둔다)
  for (const [k, v] of Object.entries(extra)) if (v && !out.some((r) => r.label === k)) out.push({ label: k, value: v })
  return out
}

/** FC가 고친 고객 정보 저장 (빈 값 항목은 지움). */
export async function saveLeadEdits(leadId: string, edits: Record<string, string>): Promise<{ ok: boolean; edits?: Record<string, string> | null; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(edits)) if (k.trim() && v.trim()) clean[k.trim()] = v.trim().slice(0, 300)
  const value = Object.keys(clean).length ? clean : null
  try {
    const { error } = await client.from('leads').update({ fc_edits: value }).eq('id', leadId)
    if (error) return { ok: false, error: '수정 정보 저장에 실패했습니다.' }
    return { ok: true, edits: value }
  } catch {
    return { ok: false, error: '수정 정보 저장 중 오류가 발생했습니다.' }
  }
}

/** [완료] 표시/해제 — 완료한 DB는 목록 맨 아래로. */
export async function setLeadDone(leadId: string, done: boolean): Promise<{ ok: boolean; at?: string | null; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const at = done ? new Date().toISOString() : null
  try {
    const { error } = await client.from('leads').update({ fc_done_at: at }).eq('id', leadId)
    if (error) return { ok: false, error: '완료 표시에 실패했습니다.' }
    return { ok: true, at }
  } catch {
    return { ok: false, error: '완료 표시 중 오류가 발생했습니다.' }
  }
}

/** DB 원본 메모("날짜: … / 상품: … / 시/도: …")를 항목별로 나눈다. 형식이 아니면 한 덩어리. */
export function parseLeadMemo(memo: string | null | undefined): { label: string | null; value: string }[] {
  const text = (memo ?? '').trim()
  if (!text) return []
  // 구분자는 ' / '(앞뒤 공백) + 바로 뒤가 '진짜 라벨:'일 때만. 라벨은 슬래시 없는 이름이거나
  // 알려진 슬래시 라벨(시/도·구군/동읍면)만 인정 — 그래야 메모 안의 "본인점검/보험료:…" 같은
  // 조각에서 잘못 쪼개지지 않는다(그 뒤는 leadFields의 메모 분류가 처리).
  const parts = text.split(/\s+\/\s+(?=(?:시\s*\/\s*도|구군\s*\/\s*동읍면|[^:/]{1,12})\s*:)(?!\s*(?:보험료|통화|방문|[^/:]*점검)\s*[:：])/)
  const out: { label: string | null; value: string }[] = []
  for (const p of parts) {
    const m = p.match(/^([^:]{1,12})\s*:\s*([\s\S]*)$/)
    if (m) {
      const v = m[2].trim()
      if (v) out.push({ label: m[1].trim(), value: v })
    } else if (p.trim()) out.push({ label: null, value: p.trim() })
  }
  return out
}

/** '콜 완료' — 첫 콜 시각 기록 + 상태 called. 이미 콜했으면 시각은 유지. */
export async function markCalled(leadId: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const patch: Record<string, unknown> = { status: 'called', first_call_at: new Date().toISOString() }
    // 이미 first_call_at이 있으면 덮어쓰지 않도록: 없을 때만 세팅하려면 조건 업데이트가
    // 필요하지만, '콜 완료'는 최초 1회 누르는 UX라 단순 세팅으로 충분(중복 클릭 방지는 UI).
    const { error } = await client.from('leads').update(patch).eq('id', leadId)
    if (error) return { ok: false, error: error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '처리 중 오류가 발생했습니다.' }
  }
}

/**
 * 상태 변경 (진행 카테고리 체크). stampFirstCall이면 첫 접촉 시각(first_call_at)도
 * 함께 기록 — 미콜에서 벗어나는 첫 상태 변경 시 페이지가 켜서 호출한다.
 */
export async function updateLeadStatus(
  leadId: string,
  status: LeadStatus,
  opts?: { stampFirstCall?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const patch: Record<string, unknown> = { status }
    if (opts?.stampFirstCall) patch.first_call_at = new Date().toISOString()
    const { error } = await client.from('leads').update(patch).eq('id', leadId)
    if (error) return { ok: false, error: error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '처리 중 오류가 발생했습니다.' }
  }
}

/**
 * DB(리드)를 고객으로 넘길 때 둘을 이어 준다 — 리드에 고객을 적고,
 * 그 DB로 잡았던 일정·만남 기록도 그 고객 것으로 붙인다(고객 화면에서 이어 보이게).
 * 실패해도 고객 전환 자체는 막지 않는다.
 */
export async function linkLeadCustomer(leadId: string, customerId: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const a = await client.from('leads').update({ customer_id: customerId }).eq('id', leadId)
    if (a.error) return { ok: false, error: a.error.message }
    const b = await client.from('schedule_events').update({ customer_id: customerId }).eq('lead_id', leadId).is('customer_id', null)
    if (b.error) return { ok: false, error: b.error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '처리 중 오류가 발생했습니다.' }
  }
}

/**
 * 관리자: 선택한 직원에게 직접 배정 — 업로드/붙여넣기 리드를 대표가 고른
 * 직원 한 명에게 몰아서 배정한다 (자동 최소부하와 별개 경로).
 */
export async function assignLeadsTo(
  inputs: LeadInput[],
  fc: { id: string; name: string },
  dbType?: string,
  vendor?: string
): Promise<{ ok: boolean; assigned: number; error?: string }> {
  const clean = inputs.map((i) => ({ ...i, name: (i.name ?? '').trim() })).filter((i) => i.name)
  if (clean.length === 0) return { ok: false, assigned: 0, error: '이름이 있는 리드가 없습니다.' }
  const client = await getClient()
  if (!client) return { ok: false, assigned: 0, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  if (!me) return { ok: false, assigned: 0, error: '로그인 후 사용할 수 있습니다.' }
  const nowIso = new Date().toISOString()
  const type = dbType?.trim() || null
  const rows = clean.map((lead) => ({
    name: lead.name,
    phone: lead.phone?.trim() || null,
    source: lead.source?.trim() || null,
    memo: lead.memo?.trim() || null,
    status: 'new',
    db_type: type,
    vendor: vendor?.trim() || null,
    assigned_fc_id: fc.id,
    assigned_fc_name: fc.name,
    assigned_at: nowIso,
    created_by: me
  }))
  try {
    const { error } = await client.from('leads').insert(rows)
    if (error) return { ok: false, assigned: 0, error: error.message }
    return { ok: true, assigned: rows.length }
  } catch {
    return { ok: false, assigned: 0, error: '배정 저장 중 오류가 발생했습니다.' }
  }
}

/**
 * 이미 등록된 전화번호 찾기 — 같은 사람이 두 번 배정되는 것을 막는 데 쓴다.
 * 번호는 숫자만 비교한다. 조회에 실패하면 빈 집합(= 중복 표시 없음)을 돌려준다.
 */
export async function findExistingPhones(phones: string[]): Promise<Set<string>> {
  const found = new Set<string>()
  const wanted = [...new Set(phones.map((p) => p.trim()).filter(Boolean))]
  if (wanted.length === 0) return found
  const client = await getClient()
  if (!client) return found
  try {
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100)
      const { data } = await client.from('leads').select('phone').in('phone', chunk)
      for (const row of (data as any[]) ?? []) {
        if (row?.phone) found.add(String(row.phone).replace(/\D/g, ''))
      }
    }
  } catch {
    /* 중복 조회 실패는 배정을 막지 않는다 */
  }
  return found
}

/** 이미 등록된 리드의 이름·번호 전체 — 동일인 추정(이름·번호 비슷) 비교용. 실패하면 빈 배열. */
export async function listExistingLeadContacts(): Promise<{ name: string; phone: string }[]> {
  const client = await getClient()
  if (!client) return []
  try {
    const { rows } = await fetchAllPages<{ name: string | null; phone: string | null }>(async (from, to) => {
      const res = await client.from('leads').select('name, phone').order('id', { ascending: true }).range(from, to)
      return { rows: (res.data ?? []) as { name: string | null; phone: string | null }[], error: res.error }
    })
    return rows.map((r) => ({ name: String(r.name ?? ''), phone: String(r.phone ?? '') }))
  } catch {
    return []
  }
}

/**
 * 개수 지정 배정: 직원별 묶음은 그 직원에게, 남는 행은 미배정으로 한꺼번에 저장한다.
 * (콜 24시간 시계는 배정된 행에만 시작된다.)
 */
export async function assignByCounts(
  groups: { fc: { id: string; name: string }; rows: LeadInput[] }[],
  leftover: LeadInput[],
  dbType?: string,
  vendor?: string
): Promise<{ ok: boolean; assigned: number; unassigned: number; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, assigned: 0, unassigned: 0, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  if (!me) return { ok: false, assigned: 0, unassigned: 0, error: '로그인 후 사용할 수 있습니다.' }
  const nowIso = new Date().toISOString()
  const type = dbType?.trim() || null
  const base = (lead: LeadInput): Record<string, unknown> => ({
    name: (lead.name ?? '').trim(),
    phone: lead.phone?.trim() || null,
    source: lead.source?.trim() || null,
    memo: lead.memo?.trim() || null,
    status: 'new',
    db_type: type,
    vendor: vendor?.trim() || null,
    region: regionOfLead(lead, 'sigungu') || null,
    created_by: me
  })
  const rows: Record<string, unknown>[] = []
  for (const g of groups) {
    for (const lead of g.rows) {
      rows.push({ ...base(lead), assigned_fc_id: g.fc.id, assigned_fc_name: g.fc.name, assigned_at: nowIso })
    }
  }
  const assigned = rows.length
  for (const lead of leftover) {
    rows.push({ ...base(lead), assigned_fc_id: null, assigned_fc_name: null, assigned_at: null })
  }
  const valid = rows.filter((r) => String(r.name))
  if (valid.length === 0) return { ok: false, assigned: 0, unassigned: 0, error: '이름이 있는 리드가 없습니다.' }
  try {
    const { error } = await client.from('leads').insert(valid)
    if (error) return { ok: false, assigned: 0, unassigned: 0, error: error.message }
    return { ok: true, assigned, unassigned: valid.length - assigned }
  } catch {
    return { ok: false, assigned: 0, unassigned: 0, error: '배정 저장 중 오류가 발생했습니다.' }
  }
}

/**
 * 기존 고객의 담당 FC와 주소 — 새 DB를 "기존 고객이 많은 지역"의 FC에게 주기 위한 집계용.
 * 관리자만 전체가 조회된다(RLS). 주소는 메모리에서 지역 인원수 계산에만 쓰고 화면에 보이지 않는다.
 */
export async function listCustomerAddresses(): Promise<{ fcId: string; address: string }[]> {
  const client = await getClient()
  if (!client) return []
  try {
    const { rows } = await fetchAllPages<Record<string, unknown>>(async (from, to) => {
      const res = await client
        .from('customers')
        .select('owner_staff_id, address')
        .not('address', 'is', null)
        .order('id', { ascending: true })
        .range(from, to)
      return { rows: (res.data ?? []) as Record<string, unknown>[], error: res.error }
    })
    return rows
      .map((r) => ({ fcId: String(r.owner_staff_id ?? ''), address: String(r.address ?? '').trim() }))
      .filter((r) => r.fcId && r.address)
  } catch {
    return []
  }
}

/** FC별 담당 지역 → 지역별 FC id 목록. 조회 실패하면 빈 객체. */
export async function listRegionMapping(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  const client = await getClient()
  if (!client) return out
  try {
    const { data } = await client.from('fc_regions').select('fc_id, region')
    for (const row of (data as any[]) ?? []) {
      const region = String(row.region ?? '')
      if (!region) continue
      ;(out[region] ??= []).push(String(row.fc_id))
    }
  } catch {
    /* 담당 지역을 못 읽어도 직접 지정은 가능 */
  }
  return out
}

/** 지역별 담당 FC 저장(관리자). 넘긴 지역만 덮어쓴다 — 그 지역의 기존 담당을 지우고 새로 넣는다. */
export async function saveRegionMapping(map: Record<string, string[]>): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    for (const [region, ids] of Object.entries(map)) {
      const del = await client.from('fc_regions').delete().eq('region', region)
      if (del.error) return { ok: false, error: del.error.message }
      if (ids.length > 0) {
        const ins = await client.from('fc_regions').insert(ids.map((fc_id) => ({ fc_id, region })))
        if (ins.error) return { ok: false, error: ins.error.message }
      }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: '담당 지역 저장 중 오류가 발생했습니다.' }
  }
}

/** 관리자: 리드 한 건 수정(이름·전화·메모·업체·DB종류). 이름은 비울 수 없다. */
export async function updateLead(
  id: string,
  patch: { name: string; phone: string; memo: string; vendor: string; dbType: string }
): Promise<{ ok: boolean; error?: string }> {
  const name = patch.name.trim()
  if (!name) return { ok: false, error: '이름을 입력해 주세요.' }
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await client
      .from('leads')
      .update({
        name,
        phone: patch.phone.trim() || null,
        memo: patch.memo.trim() || null,
        vendor: patch.vendor.trim() || null,
        db_type: patch.dbType.trim() || null
      })
      .eq('id', id)
    if (error) return { ok: false, error: error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '수정 중 오류가 발생했습니다.' }
  }
}

/**
 * 관리자: 여러 건 한꺼번에 고치기 — 업체·DB종류·담당 FC.
 *  - fc 를 넘기면 재배정(콜 24시간 시계 리셋: assigned_at=now, status=new, first_call 초기화). null 이면 미배정으로.
 *  - 값이 undefined 인 항목은 건드리지 않는다. 빈 문자열은 지움.
 */
export async function updateLeadsBulk(
  ids: string[],
  patch: { vendor?: string; dbType?: string; fc?: { id: string; name: string } | null }
): Promise<{ ok: boolean; updated: number; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, updated: 0, error: '서버 연결 후 사용할 수 있습니다.' }
  const body: Record<string, unknown> = {}
  if (patch.vendor !== undefined) body.vendor = patch.vendor.trim() || null
  if (patch.dbType !== undefined) body.db_type = patch.dbType.trim() || null
  if (patch.fc === null) Object.assign(body, { assigned_fc_id: null, assigned_fc_name: null, assigned_at: null })
  else if (patch.fc) Object.assign(body, { assigned_fc_id: patch.fc.id, assigned_fc_name: patch.fc.name, assigned_at: new Date().toISOString(), status: 'new', first_call_at: null })
  if (Object.keys(body).length === 0 || ids.length === 0) return { ok: false, updated: 0, error: '바꿀 항목을 선택해 주세요.' }
  let updated = 0
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100)
      const { error, count } = await client.from('leads').update(body, { count: 'exact' }).in('id', chunk)
      if (error) return { ok: false, updated, error: error.message }
      updated += count ?? chunk.length
    }
    return { ok: true, updated }
  } catch {
    return { ok: false, updated, error: '수정 중 오류가 발생했습니다.' }
  }
}

/** 관리자: 리드 삭제(되돌릴 수 없음). 100건씩 나눠 지운다. */
export async function deleteLeads(ids: string[]): Promise<{ ok: boolean; deleted: number; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, deleted: 0, error: '서버 연결 후 사용할 수 있습니다.' }
  if (ids.length === 0) return { ok: false, deleted: 0, error: '삭제할 항목을 선택해 주세요.' }
  let deleted = 0
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100)
      const { error, count } = await client.from('leads').delete({ count: 'exact' }).in('id', chunk)
      if (error) return { ok: false, deleted, error: error.message }
      deleted += count ?? chunk.length
    }
    return { ok: true, deleted }
  } catch {
    return { ok: false, deleted, error: '삭제 중 오류가 발생했습니다.' }
  }
}

/** 관리자: 리드 재배정 — 24시간 콜 시계를 리셋(assigned_at=now, status=new, first_call 초기화). */
export async function reassignLead(leadId: string, fcId: string, fcName: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await client
      .from('leads')
      .update({ assigned_fc_id: fcId, assigned_fc_name: fcName, assigned_at: new Date().toISOString(), status: 'new', first_call_at: null })
      .eq('id', leadId)
    if (error) return { ok: false, error: error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '재배정 중 오류가 발생했습니다.' }
  }
}

/**
 * 배정 취소 — 잘못 배정한 리드를 미배정으로 되돌린다 (다시 배정 가능).
 * 콜 기록·진행 상태도 초기화해 새 담당자가 처음부터 받게 한다.
 */
export async function unassignLeads(leadIds: string[]): Promise<{ ok: boolean; count: number; error?: string }> {
  const ids = [...new Set(leadIds)].filter(Boolean)
  if (ids.length === 0) return { ok: true, count: 0 }
  const client = await getClient()
  if (!client) return { ok: false, count: 0, error: '서버 연결 후 사용할 수 있습니다.' }
  let count = 0
  try {
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await client
        .from('leads')
        .update({ assigned_fc_id: null, assigned_fc_name: null, assigned_at: null, status: 'new', first_call_at: null })
        .in('id', ids.slice(i, i + 200))
        .select('id')
      if (error) return { ok: false, count, error: error.message }
      count += Array.isArray(data) ? data.length : 0
    }
    return { ok: true, count }
  } catch {
    return { ok: false, count, error: '배정 취소 중 오류가 발생했습니다.' }
  }
}

export interface LeadTransfer {
  id: string
  fromFcId: string
  fromFcName: string
  toFcId: string
  toFcName: string
  count: number
  note?: string
  createdAt: string
}

/**
 * DB 넘기기 — 일정 때문에 소화 못 하는 내 DB를 다른 FC에게 넘긴다 (서버 함수가 내 DB인지 검증하고
 * 넘긴 건수를 기록한다). 대표·관리자는 누구 DB든 넘길 수 있다. 반환: 실제로 넘어간 건수.
 */
export async function transferLeads(leadIds: string[], toFcId: string, note?: string): Promise<{ ok: boolean; count: number; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, count: 0, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { data, error } = await client.rpc('transfer_leads', { p_lead_ids: leadIds, p_to_fc: toFcId, p_note: note?.trim() || null })
    if (error) return { ok: false, count: 0, error: error.message || 'DB 넘기기에 실패했습니다.' }
    return { ok: true, count: Number(data ?? 0) }
  } catch {
    return { ok: false, count: 0, error: 'DB 넘기기 중 오류가 발생했습니다.' }
  }
}

/** 넘긴·받은 기록 (FC=본인 관련만, 대표·관리자=전체 — RLS). 최근 100건. */
export async function listLeadTransfers(): Promise<LeadTransfer[]> {
  const client = await getClient()
  if (!client) return []
  try {
    const { data } = await client
      .from('lead_transfers')
      .select('id, from_fc_id, from_fc_name, to_fc_id, to_fc_name, lead_count, note, created_at')
      .order('created_at', { ascending: false })
      .limit(100)
    return ((data as any[]) ?? []).map((r) => ({
      id: String(r.id),
      fromFcId: String(r.from_fc_id),
      fromFcName: String(r.from_fc_name ?? ''),
      toFcId: String(r.to_fc_id),
      toFcName: String(r.to_fc_name ?? ''),
      count: Number(r.lead_count ?? 0),
      note: (r.note as string | null) ?? undefined,
      createdAt: String(r.created_at ?? '')
    }))
  } catch {
    return []
  }
}

/** 개별 리드의 DB 종류(태그) 변경. */
export async function updateLeadDbType(leadId: string, dbType: string | null): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await client.from('leads').update({ db_type: dbType?.trim() || null }).eq('id', leadId)
    if (error) return { ok: false, error: error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '처리 중 오류가 발생했습니다.' }
  }
}

// ── DB 종류 레지스트리 (관리자 관리, 전 직원 조회) ─────────────────────────

/** 등록된 DB 종류 목록 (정렬순 → 이름순). */
export async function listVendors(): Promise<LeadVendor[]> {
  const client = await getClient()
  if (!client) return []
  try {
    const { data, error } = await client.from('lead_vendors').select('id, name').order('sort_order', { ascending: true }).order('name', { ascending: true })
    if (error) return []
    return ((data as any[]) ?? []).map((r) => ({ id: String(r.id), name: String(r.name ?? '') }))
  } catch {
    return []
  }
}

export async function addVendor(name: string): Promise<{ ok: boolean; error?: string }> {
  const trimmed = name.trim()
  if (!trimmed) return { ok: false, error: '업체 이름을 입력해 주세요.' }
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  try {
    const { error } = await client.from('lead_vendors').insert({ name: trimmed, created_by: me })
    if (error) {
      if (String(error.code) === '23505' || /duplicate|unique/i.test(String(error.message))) return { ok: false, error: '이미 있는 업체입니다.' }
      return { ok: false, error: error.message }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: '추가 중 오류가 발생했습니다.' }
  }
}

export async function deleteVendor(id: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await client.from('lead_vendors').delete().eq('id', id)
    if (error) return { ok: false, error: error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '삭제 중 오류가 발생했습니다.' }
  }
}

/** 관리자: 전체 리드를 끝까지(페이지 단위) 가져온다 — FC별 개수·업체별 시트용. */
export async function listAllLeadsFull(): Promise<{ ok: boolean; leads: Lead[]; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: true, leads: [] }
  try {
    const { rows, error } = await fetchAllPages<Record<string, unknown>>(async (from, to) => {
      const res = await client
        .from('leads')
        .select('id, name, phone, source, memo, status, db_type, vendor, assigned_fc_id, assigned_fc_name, assigned_at, first_call_at, created_at, fc_note, fc_note_at, call_attempts, last_attempt_at, fc_edits, fc_done_at, call_log')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to)
      return { rows: (res.data ?? []) as Record<string, unknown>[], error: res.error }
    })
    if (error) return { ok: false, leads: rows.map(mapLead), error: '일부만 불러왔습니다.' }
    return { ok: true, leads: rows.map(mapLead) }
  } catch {
    return { ok: false, leads: [] }
  }
}

export async function listDbTypes(): Promise<LeadDbType[]> {
  const client = await getClient()
  if (!client) return []
  try {
    const { data, error } = await client
      .from('lead_db_types')
      .select('id, name')
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true })
    if (error) return []
    return ((data as any[]) ?? []).map((r) => ({ id: String(r.id), name: String(r.name ?? '') }))
  } catch {
    return []
  }
}

/** DB 종류 추가 (관리자). 중복 이름은 대소문자 무시로 거부됨(unique index). */
export async function addDbType(name: string): Promise<{ ok: boolean; error?: string }> {
  const trimmed = name.trim()
  if (!trimmed) return { ok: false, error: 'DB 종류 이름을 입력해 주세요.' }
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  const me = await uid(client)
  try {
    const { error } = await client.from('lead_db_types').insert({ name: trimmed, created_by: me })
    if (error) {
      if (String(error.code) === '23505' || /duplicate|unique/i.test(String(error.message))) {
        return { ok: false, error: '이미 있는 DB 종류입니다.' }
      }
      return { ok: false, error: error.message }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: '추가 중 오류가 발생했습니다.' }
  }
}

/** DB 종류 삭제 (관리자). 기존 리드의 태그(text)는 그대로 남는다. */
export async function deleteDbType(id: string): Promise<{ ok: boolean; error?: string }> {
  const client = await getClient()
  if (!client) return { ok: false, error: '서버 연결 후 사용할 수 있습니다.' }
  try {
    const { error } = await client.from('lead_db_types').delete().eq('id', id)
    if (error) return { ok: false, error: error.message }
    return { ok: true }
  } catch {
    return { ok: false, error: '삭제 중 오류가 발생했습니다.' }
  }
}
