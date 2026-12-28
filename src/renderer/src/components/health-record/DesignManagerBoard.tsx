import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Download,
  FileText,
  ListChecks,
  Loader2,
  Lock,
  MessageCircle,
  ShieldCheck,
  X
} from 'lucide-react'
import { copyText } from '@renderer/services/share/clipboard'
import type { DisclosureReport } from '@renderer/services/health-record/disclosureCheck'
import type { CareRecord } from '@renderer/services/health-record/careWorkspace'
import {
  BOARD_PERIOD_OPTIONS,
  CREDIT4U_SIGNUP_GUIDE,
  CREDIT4U_SIGNUP_URL,
  DEFAULT_BOARD_FILTER,
  buildBoardHeroStats,
  buildDisclosureHospitals,
  buildFcQuote,
  buildFcScript,
  buildSimpleUwCard,
  buildDesignManagerBoard,
  buildHandoffPayload,
  buildKakaoSummary,
  buildSendGate,
  buildVisitTableCsv,
  buildVisitTableRows,
  filterDiseaseCards,
  isBoardFilterActive,
  sortVisitTableRows,
  type BoardCheckState,
  type BoardDiseaseCard,
  type BoardDisclosureHospital,
  type BoardFilterState,
  type BoardPeriodFilter,
  type BoardTableSortKey,
  type FcScript,
  type BoardVisit,
  type BoardVisitCost
} from '@renderer/services/health-record/designManagerBoard'
import {
  CREDIT4U_FIXED_BENEFIT_NOTE,
  CREDIT4U_MANUAL_FALLBACK,
  CREDIT4U_ONLY_NOTICE,
  CREDIT4U_PAYOUT_DISCLAIMER,
  buildCredit4uPayoutMatch,
  safeCredit4uErrorMessage,
  describeCredit4uSummary,
  type Credit4uCardMatch,
  type Credit4uPayoutRecord,
  type Credit4uVisitMatch
} from '@renderer/services/health-record/credit4uPayoutMatcher'
import {
  callCredit4uRecovery,
  fetchCredit4uPayout,
  type Credit4uPayoutLookupResult,
  type Credit4uRecoveryAction,
  type Credit4uRecoveryRequestInput,
  type Credit4uRecoveryResult,
  type Credit4uRecoveryStep
} from '@renderer/services/health-record/credit4uPayoutService'
import { fcScriptKey, loadFcScriptPrefs, saveFcScriptPrefs } from '@renderer/services/health-record/fcScriptStore'

/** FC 바로 읽기 시트 상태 — 병원 줄을 누르면 이 병원의 예시 문구·저장값을 연다. */
interface FcScriptModalState {
  target: BoardDisclosureHospital
  script: FcScript
  saveKey: string
  plan: string
  premium: number
}

/**
 * AI 설계매니저 1단계 — 한 화면 상담판 (C안 = A+B 하이브리드).
 *   상단 히어로: 이름·진료/질환·병원·입원·수술·처방약·고지대상 칩 + 한 줄 빠른 필터(전체/3개월/1년/5년 · 입원·수술 · 고지 후보)
 *                + KPI 4칸(총 진료/질환 · 본인부담 합계 · 고지 후보 · 필수 확인) + 건강체·간편(3.x.5) '검토 후보'(확정 아님) + 진행 바
 *   본문: [질환 카드 (추천)] (기본) — 카드마다 처치·수술·약·비용, 펼치면 방문 타임라인
 *         [전체 진료표 (FC용)] — 정렬 가능한 12열 표(실손지급 열 포함) + CSV 다운로드(390px에서는 표 안에서만 가로 스크롤)
 *   실손 지급 대조: 히어로 [실손 지급내역 자동 대조] → 내보험다보여(Credit4U) 아이디·비밀번호 입력(저장 없음·제출 즉시 폐기)
 *         → 같은 패널 안 [아이디 찾기]·[비밀번호 찾기] 탭(하이픈 in0017000779/in0017000780 · 문자 SMS/PASS → 보안문자 → 인증번호 → 새 비밀번호)
 *         → 실손형 보장 지급내역만 대조(정액형은 '정액 별도 확인') → 카드·표에 지급 확인/지급기록 없음/미대조 배지
 *   하단: 인라인 확인 질문 · 잠금/해제 배너 · 카톡 3줄 요약(민감 정보 제외) · 확인값 복사(2단계 인계) · 원본 펼치기 · 조회 실패 대안
 *
 * 흰 카드 + 고정 hex 색(CLAUDE.md 색상 규칙). 원본에 없는 값은 '자료 없음'/'—' 로만 표시한다.
 */

interface Props {
  records: CareRecord[]
  disclosure: DisclosureReport
  /** 원본 응답 JSON(펼치기용, 선택) */
  rawText?: string
  customerName?: string
  /** 기존 ① 보험금 발굴 / 청구 검토 이동 버튼 */
  onOpenClaimFinder?: () => void
  /** 0원 심평원 PDF 업로드(기존 업로드 패널)로 이동 */
  onOpenUploadFallback?: () => void
  /** 다른 결과로 바뀌면 체크·복사 상태 초기화 */
  resetKey?: string
  /** 테스트용 기준일 주입 */
  today?: Date
  /** 첫 화면 보기(기본 'cards' — 질환 카드 추천) */
  initialView?: 'cards' | 'table'
  /** 테스트·미리보기용 초기 실손 지급 대조 결과(없거나 null 이면 '미대조') */
  initialPayoutRecords?: Credit4uPayoutRecord[] | null
  /** 테스트·미리보기용 조회 함수 주입 — 기본은 hyphen-credit4u-payout 엣지함수 호출 */
  payoutLookup?: (input: { userId: string; userPw: string }) => Promise<Credit4uPayoutLookupResult>
  /** 테스트용: 실손 지급 대조 입력 패널을 처음부터 열어 둠 */
  initialPayoutOpen?: boolean
  /** 테스트·미리보기용 아이디·비밀번호 찾기 요청 함수 주입 — 기본은 hyphen-credit4u-payout 엣지함수 호출 */
  payoutRecovery?: (input: Credit4uRecoveryRequestInput) => Promise<Credit4uRecoveryResult>
  /** 테스트·미리보기용: 내보험다보여 아이디·비밀번호 찾기 화면을 특정 단계부터 열어 둠 */
  initialRecovery?: Credit4uRecoverySeed
  /** 테스트·미리보기용 초기 기간 필터(기본 전체) */
  initialPeriod?: BoardPeriodFilter
  /** 테스트·미리보기용 실손 확인 시트 첫 탭(기본 기존 아이디 고객) */
  initialPayoutTab?: 'existing' | 'signup'
  /** 테스트·미리보기용: 처음부터 펼쳐 둔 질환 카드 id (기본은 모두 접힘) */
  initialExpandedCardIds?: string[]
}

const fmtYmd = (ymd: string): string =>
  /^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6)}` : '날짜 확인 필요'
const won = (n: number): string => `${n.toLocaleString('ko-KR')}원`
const cardCostText = (c: BoardVisitCost): string => {
  if (!c.hasAny) return '비용 항목 자료 없음'
  const parts = [`본인부담금 ${won(c.deductible)}`]
  if (c.total !== null) parts.push(`총진료비 ${won(c.total)}`)
  if (c.publicCharge !== null) parts.push(`공단부담금 ${won(c.publicCharge)}`)
  return parts.join(' · ')
}
const medsText = (meds: { name: string; days: number }[]): string =>
  meds.map((m) => (m.days > 0 ? `${m.name} ${m.days}일` : m.name)).join(' · ')

const TABLE_COLUMNS: { key: BoardTableSortKey; label: string; align?: 'right' }[] = [
  { key: 'date', label: '진료일' },
  { key: 'hospital', label: '병원' },
  { key: 'department', label: '진료과' },
  { key: 'kind', label: '구분' },
  { key: 'disease', label: '병명' },
  { key: 'procedures', label: '처치/수술' },
  { key: 'medicationDays', label: '처방일수', align: 'right' },
  { key: 'total', label: '총진료비', align: 'right' },
  { key: 'deductible', label: '본인부담금', align: 'right' },
  { key: 'publicCharge', label: '공단부담금', align: 'right' },
  { key: 'disclosure', label: '고지상태' },
  { key: 'payout', label: '실손지급' }
]

function kindTone(kind: CareRecord['kind']): string {
  if (kind === '입원') return 'bg-[#e0f2fe] text-[#075985]'
  if (kind === '통원') return 'bg-[#e8eef8] text-[#334155]'
  return 'bg-[#fef3c7] text-[#92400e]'
}

/** 실손 지급 대조 배지 색 — paid(초록) · near(주황) · unmatched(빨강 계열) · not_checked(회색). */
function payoutTone(status: Credit4uCardMatch['status'], match: Credit4uCardMatch['match']): string {
  if (status === 'paid') return match === 'exact' ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#fef3c7] text-[#92400e]'
  if (status === 'unmatched') return 'bg-[#fee2e2] text-[#991b1b]'
  return 'bg-[#f1f5f9] text-[#475569]'
}

const payoutIcon = (m: { status: Credit4uCardMatch['status']; match: Credit4uCardMatch['match'] }): string =>
  m.status === 'paid' ? (m.match === 'exact' ? '✅ ' : '⚠️ ') : m.status === 'unmatched' ? '🔍 ' : ''

/** 입력 패널을 닫을 때 아이디·비밀번호를 모두 비운다(자격증명은 어디에도 저장하지 않는다). */
const EMPTY_PAYOUT_INPUT = { id: '', pw: '' }

// ─────────────────────────────────────────────────────────────────────────────
// 내보험다보여(Credit4U) 아이디 찾기 · 비밀번호 찾기 — 하이픈 in0017000779 / in0017000780
//  정보 입력 → 보안문자 → 인증번호(문자/PASS) → (비밀번호 찾기) 새 비밀번호 변경 → 완료
//  입력값·단계 값(step_data · proxy · userTrNo)은 화면 상태(메모리)에만 두고 저장·기록하지 않는다.
// ─────────────────────────────────────────────────────────────────────────────

type RecoveryAction = Credit4uRecoveryAction
type RecoveryStage = 'form' | 'captcha' | 'sms' | 'change' | 'done'

interface RecoveryState {
  action: RecoveryAction
  stage: RecoveryStage
  userName: string
  birth: string
  gender: string
  mobileCo: string
  authType: 'mobile' | 'app'
  mobileNo: string
  userId: string
  sendMethod: 'mobile' | 'email'
  stepInput: string
  stepData: string
  proxy: string
  userTrNo: string
  captchaImage: string
  tmpPw: string
  newPw: string
  newPwConfirm: string
  foundId: string
  receivedId: string
  guide: string
}

interface Credit4uRecoverySeed {
  action: RecoveryAction
  stage: RecoveryStage
  userName?: string
  birth?: string
  gender?: string
  mobileCo?: string
  authType?: 'mobile' | 'app'
  mobileNo?: string
  userId?: string
  sendMethod?: 'mobile' | 'email'
  captchaImage?: string
  stepData?: string
  proxy?: string
  userTrNo?: string
  foundId?: string
  receivedId?: string
  guide?: string
  error?: string
}

/** 통신사 코드 — 문서상 SKT/KTF/LGT/SKM/KTM/LGM (KT·LG 가 아니라 KTF·LGT). */
const RECOVERY_MOBILE_CO_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'SKT', label: 'SKT' },
  { value: 'KTF', label: 'KT' },
  { value: 'LGT', label: 'LG U+' },
  { value: 'SKM', label: 'SKT 알뜰폰' },
  { value: 'KTM', label: 'KT 알뜰폰' },
  { value: 'LGM', label: 'LG U+ 알뜰폰' }
]

/** 주민번호 뒷자리 첫 번째 자리(성별). */
const RECOVERY_GENDER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '1', label: '1 · 1900년대 남' },
  { value: '2', label: '2 · 1900년대 여' },
  { value: '3', label: '3 · 2000년대 남' },
  { value: '4', label: '4 · 2000년대 여' },
  { value: '5', label: '5 · 외국인 남' },
  { value: '6', label: '6 · 외국인 여' },
  { value: '7', label: '7 · 외국인 남(2000년대)' },
  { value: '8', label: '8 · 외국인 여(2000년대)' }
]

const RECOVERY_STEPS: Record<RecoveryAction, ReadonlyArray<{ stage: RecoveryStage; label: string }>> = {
  find_id: [
    { stage: 'form', label: '1 정보 입력' },
    { stage: 'captcha', label: '2 보안문자' },
    { stage: 'sms', label: '3 인증번호' },
    { stage: 'done', label: '4 완료' }
  ],
  find_pw: [
    { stage: 'form', label: '1 정보 입력' },
    { stage: 'captcha', label: '2 보안문자' },
    { stage: 'sms', label: '3 인증번호' },
    { stage: 'change', label: '4 새 비밀번호' },
    { stage: 'done', label: '5 완료' }
  ]
}

const REC_INPUT =
  'mt-1 block min-h-10 w-full min-w-0 rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#0e1e3a] outline-none focus:border-[#2272eb]'
const REC_BTN =
  'inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-3.5 text-[12.5px] font-extrabold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#64748b] sm:w-auto'

function seedToRecovery(seed?: Credit4uRecoverySeed): RecoveryState | null {
  if (!seed) return null
  return {
    action: seed.action,
    stage: seed.stage,
    userName: seed.userName ?? '',
    birth: seed.birth ?? '',
    gender: seed.gender ?? '',
    mobileCo: seed.mobileCo ?? 'SKT',
    authType: seed.authType ?? 'mobile',
    mobileNo: seed.mobileNo ?? '',
    userId: seed.userId ?? '',
    sendMethod: seed.sendMethod ?? 'mobile',
    stepInput: '',
    stepData: seed.stepData ?? '',
    proxy: seed.proxy ?? '',
    userTrNo: seed.userTrNo ?? '',
    captchaImage: seed.captchaImage ?? '',
    tmpPw: '',
    newPw: '',
    newPwConfirm: '',
    foundId: seed.foundId ?? '',
    receivedId: seed.receivedId ?? '',
    guide: seed.guide ?? ''
  }
}

function VisitBox({ visit: v, payout }: { visit: BoardVisit; payout?: Credit4uVisitMatch }): JSX.Element {
  return (
    <div className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[12.5px] leading-5" data-testid="dm-visit">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[13px] font-extrabold text-[#0e1e3a]">{v.dateLabel}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${kindTone(v.kind)}`}>
          {v.kind}
          {v.kind === '입원' && v.admissionDays ? ` · ${v.admissionDays}일` : ''}
        </span>
        <span className="break-words font-bold text-[#0e1e3a]">{v.hospital}</span>
        {v.department ? <span className="text-[#64748b]">{v.department}</span> : null}
        <span className="ml-auto shrink-0 text-[11.5px] font-bold text-[#64748b]">
          {v.admissionDays
            ? `${v.admissionDays}일`
            : v.kind === '입원'
              ? '일수 확인 필요'
              : ''}
        </span>
      </div>
      {v.procedures.length || v.medications.length || v.surgeryNote ? (
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
          {v.procedures.length || v.surgeryNote ? (
            <>
              <dt className="shrink-0 self-start rounded-md bg-[#eef3fa] px-1.5 py-0.5 text-[11px] font-bold text-[#475569]">처치</dt>
              <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]">
                {v.procedures.length ? v.procedures.join(' · ') : v.surgeryNote}
              </dd>
            </>
          ) : null}
          {v.medications.length ? (
            <>
              <dt className="shrink-0 self-start rounded-md bg-[#eef3fa] px-1.5 py-0.5 text-[11px] font-bold text-[#475569]">처방약</dt>
              <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]">{medsText(v.medications)}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {v.cost.hasAny ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] font-semibold text-[#475569]">
          {v.cost.total !== null ? (
            <span>
              총액 <b className="text-[#0e1e3a]">{won(v.cost.total)}</b>
            </span>
          ) : null}
          <span>
            본인부담 <b className="text-[#1b64da]">{won(v.cost.deductible)}</b>
          </span>
          {v.cost.publicCharge !== null ? (
            <span>
              공단부담 <b className="text-[#0e1e3a]">{won(v.cost.publicCharge)}</b>
            </span>
          ) : null}
        </p>
      ) : null}
      {payout && payout.status !== 'not_checked' ? (
        <p className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5" data-testid="dm-visit-payout">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${payoutTone(payout.status, payout.match)}`}>
            {payoutIcon(payout)}
            {payout.label}
          </span>
          {payout.details.length > 0 ? (
            <span className="text-[11px] font-semibold text-[#64748b]">
              {[...new Set(payout.details.map((d) => d.insurerName).filter(Boolean))].slice(0, 2).join(' · ') || '보험사 확인 필요'}
            </span>
          ) : null}
        </p>
      ) : null}
    </div>
  )
}

function DiseaseCard({
  card: c,
  expanded,
  showAllVisits,
  onToggle,
  onToggleVisits,
  payout,
  visitPayouts
}: {
  card: BoardDiseaseCard
  expanded: boolean
  showAllVisits: boolean
  onToggle: () => void
  onToggleVisits: () => void
  payout?: Credit4uCardMatch
  visitPayouts?: Record<string, Credit4uVisitMatch>
}): JSX.Element {
  const dateRange =
    c.firstDate && c.lastDate
      ? c.firstDate === c.lastDate
        ? fmtYmd(c.firstDate)
        : `${fmtYmd(c.firstDate)} ~ ${fmtYmd(c.lastDate)}`
      : '날짜 확인 필요'
  const hospitals = [...new Set(c.visits.map((v) => v.hospital))].filter(Boolean)
  const departments = [...new Set(c.visits.map((v) => v.department).filter(Boolean))]
  const procedures = [...new Set(c.visits.flatMap((v) => v.procedures))]
  const inpatient = c.visits.filter((v) => v.kind === '입원')
  const inpatientDays = inpatient.reduce((s, v) => s + (v.admissionDays ?? 0), 0)
  const outpatientCount = c.visits.filter((v) => v.kind === '통원').length
  const surgeryMarked = c.visits.filter((v) => v.surgeryNames.length > 0 || !!v.surgeryNote).length
  const visibleVisits = showAllVisits ? c.visits : c.visits.slice(0, 2)

  return (
    <article
      className={`min-w-0 rounded-2xl border bg-white p-4 transition-shadow ${
        expanded ? 'border-[#bcd5ff] shadow-[0_2px_14px_rgba(34,114,235,0.09)]' : 'border-[#e2e8f0] hover:border-[#bcd5ff]'
      }`}
      data-testid="dm-disease-card"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            data-testid="dm-card-code"
            className={`rounded-md px-1.5 py-0.5 text-[11px] font-black ${
              c.code ? 'bg-[#e8eef8] text-[#0e1e3a]' : 'bg-[#fef3c7] text-[#92400e]'
            }`}
          >
            {c.code ? `상병코드 ${c.code}` : '상병코드 자료 없음'}
          </span>
          <h5 className="min-w-0 break-words text-[16px] font-extrabold leading-snug text-[#0e1e3a]">{c.disease}</h5>
          {c.side !== '미확인' ? (
            <span className="rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[11px] font-bold text-[#475569]">{c.side}</span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          data-testid="dm-card-toggle"
          className="inline-flex min-h-9 shrink-0 items-center gap-0.5 rounded-full bg-[#e8f3ff] px-2.5 text-[11.5px] font-extrabold text-[#1957c2] hover:bg-[#dbeafe]"
        >
          방문 {c.visitCount}회
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {inpatient.length ? (
          <span className="rounded-full bg-[#e8f3ff] px-2 py-0.5 text-[11px] font-bold text-[#1957c2]">
            입원 {inpatient.length}회{inpatientDays > 0 ? ` · ${inpatientDays}일` : ''}
          </span>
        ) : null}
        {outpatientCount ? (
          <span className="rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[11px] font-bold text-[#475569]">통원 {outpatientCount}회</span>
        ) : null}
        {surgeryMarked ? (
          <span className="rounded-full bg-[#fef3c7] px-2 py-0.5 text-[11px] font-bold text-[#92400e]">
            {c.surgeryNames.length ? `수술 ${surgeryMarked}회` : '수술 표기 · 수술명 자료 없음'}
          </span>
        ) : null}
        {c.disclosureTags.map((t) => (
          <span key={t} className="rounded-full bg-[#ede9fe] px-2 py-0.5 text-[11px] font-bold text-[#5b21b6]">
            고지 후보 · {t}
          </span>
        ))}
        {payout ? (
          <span
            data-testid="dm-card-payout"
            data-status={payout.status}
            data-match={payout.match}
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${payoutTone(payout.status, payout.match)}`}
          >
            {payout.status === 'not_checked' ? `실손 지급 ${payout.label}` : `${payoutIcon(payout)}${payout.label}`}
          </span>
        ) : null}
        {payout?.fixedBenefit ? (
          <span
            data-testid="dm-card-fixed-benefit"
            title={CREDIT4U_FIXED_BENEFIT_NOTE}
            className="rounded-full border border-[#fcd34d] bg-[#fffbeb] px-2 py-0.5 text-[11px] font-bold text-[#92400e]"
          >
            {payout.fixedBenefitLabel}
          </span>
        ) : null}
      </div>

      <p className="mt-1.5 break-words text-[12.5px] font-semibold text-[#64748b]">
        {hospitals.join(' · ') || '기관 확인 필요'}
        {departments.length ? ` · ${departments.join(' · ')}` : ''} · {dateRange}
      </p>

      {procedures.length || c.surgeryNames.length || c.medications.length ? (
        <dl className="mt-2.5 space-y-1.5 text-[13px] leading-5">
          {procedures.length ? (
            <div className="flex min-w-0 items-start gap-2">
              <dt className="shrink-0 self-start rounded-md bg-[#eef3fa] px-1.5 py-0.5 text-[11px] font-bold text-[#475569]">받은 처치</dt>
              <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]">{procedures.join(' · ')}</dd>
            </div>
          ) : null}
          {c.surgeryNames.length ? (
            <div className="flex min-w-0 items-start gap-2">
              <dt className="shrink-0 self-start rounded-md bg-[#eef3fa] px-1.5 py-0.5 text-[11px] font-bold text-[#475569]">확인된 수술</dt>
              <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]">{c.surgeryNames.join(', ')}</dd>
            </div>
          ) : null}
          {c.medications.length ? (
            <div className="flex min-w-0 items-start gap-2">
              <dt className="shrink-0 self-start rounded-md bg-[#eef3fa] px-1.5 py-0.5 text-[11px] font-bold text-[#475569]">처방약</dt>
              <dd className="min-w-0 break-words font-semibold text-[#0e1e3a]">{medsText(c.medications)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {c.costTotals.hasAny ? (
        <div className="mt-2.5 flex flex-wrap items-end justify-between gap-x-3 gap-y-1 border-t border-[#eef2f7] pt-2.5">
          <p className="min-w-0 break-words text-[11.5px] font-semibold leading-snug text-[#64748b]" data-testid="dm-card-cost">
            {cardCostText(c.costTotals)}
          </p>
          <p className="shrink-0 text-[12px] font-bold text-[#475569]">
            본인부담 합계{' '}
            <span className="text-[15px] font-black text-[#1b64da]" data-testid="dm-card-deductible">
              {won(c.costTotals.deductible)}
            </span>
          </p>
        </div>
      ) : null}

      {expanded ? (
        <div className="mt-3 space-y-2" data-testid="dm-card-timeline">
          {visibleVisits.map((v) => (
            <VisitBox key={v.key} visit={v} payout={visitPayouts?.[v.key]} />
          ))}
          {c.visits.length > 2 ? (
            <button
              type="button"
              onClick={onToggleVisits}
              data-testid="dm-card-more-visits"
              className="min-h-10 w-full rounded-xl bg-[#f1f5f9] px-3 text-[12.5px] font-extrabold text-[#1957c2] hover:bg-[#e8eef8]"
            >
              {showAllVisits ? '방문 타임라인 접기 ▲' : `나머지 ${c.visits.length - 2}회 방문 타임라인 보기 ▼`}
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

export default function DesignManagerBoard({
  records,
  disclosure,
  rawText,
  customerName,
  onOpenClaimFinder,
  onOpenUploadFallback,
  resetKey,
  today,
  initialView = 'cards',
  initialPayoutRecords = null,
  payoutLookup,
  initialPayoutOpen = false,
  payoutRecovery,
  initialRecovery,
  initialPeriod = 'all',
  initialPayoutTab = 'existing',
  initialExpandedCardIds
}: Props): JSX.Element {
  const [checks, setChecks] = useState<BoardCheckState>({})
  const [kakaoCopied, setKakaoCopied] = useState(false)
  const [handoffCopied, setHandoffCopied] = useState(false)
  const [copyNote, setCopyNote] = useState('')
  const [view, setView] = useState<'cards' | 'table'>(initialView)
  const [filter, setFilter] = useState<BoardFilterState>(() => ({ ...DEFAULT_BOARD_FILTER, period: initialPeriod }))
  // 실손 확인 · 가입 열기 시트 — 기존 아이디 고객 / 신규·미가입 고객
  const [payoutTab, setPayoutTab] = useState<'existing' | 'signup'>(initialPayoutTab)
  const [signupQr, setSignupQr] = useState('')
  const [signupCopied, setSignupCopied] = useState(false)
  // 병원 줄 탭 → FC 바로 읽기 시트
  const [fcScript, setFcScript] = useState<FcScriptModalState | null>(null)
  const [fcCopied, setFcCopied] = useState(false)
  const [showAllCards, setShowAllCards] = useState(false)
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>(() =>
    Object.fromEntries((initialExpandedCardIds ?? []).map((id) => [id, true]))
  )
  const [showAllVisitsByCard, setShowAllVisitsByCard] = useState<Record<string, boolean>>({})
  const [sortKey, setSortKey] = useState<BoardTableSortKey>('date')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [csvNote, setCsvNote] = useState('')
  // 실손형 보장 지급 대조 — 자격증명(아이디·비밀번호)은 상태에만 쓰고 제출 즉시 비밀번호를 버린다.
  const [payoutRecords, setPayoutRecords] = useState<Credit4uPayoutRecord[] | null>(initialPayoutRecords)
  const [payoutOpen, setPayoutOpen] = useState(initialPayoutOpen === true)
  const [payoutId, setPayoutId] = useState(EMPTY_PAYOUT_INPUT.id)
  const [payoutPw, setPayoutPw] = useState(EMPTY_PAYOUT_INPUT.pw)
  const [payoutBusy, setPayoutBusy] = useState(false)
  const [payoutError, setPayoutError] = useState('')
  const [payoutNote, setPayoutNote] = useState('')
  const [payoutTestbed, setPayoutTestbed] = useState(false)
  // 내보험다보여 아이디 찾기 · 비밀번호 찾기 — 입력값은 상태(메모리)에만 두고 저장·기록하지 않는다.
  const [recovery, setRecovery] = useState<RecoveryState | null>(() => seedToRecovery(initialRecovery))
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryError, setRecoveryError] = useState(initialRecovery?.error ?? '')

  useEffect(() => {
    setChecks({})
    setKakaoCopied(false)
    setHandoffCopied(false)
    setCopyNote('')
    setView(initialView)
    setFilter({ ...DEFAULT_BOARD_FILTER, period: initialPeriod })
    setPayoutTab(initialPayoutTab)
    setSignupQr('')
    setSignupCopied(false)
    setFcScript(null)
    setFcCopied(false)
    setShowAllCards(false)
    setExpandedCards(Object.fromEntries((initialExpandedCardIds ?? []).map((id) => [id, true])))
    setShowAllVisitsByCard({})
    setSortKey('date')
    setSortDir('desc')
    setCsvNote('')
    setPayoutRecords(initialPayoutRecords)
    setPayoutOpen(initialPayoutOpen === true)
    setPayoutId(EMPTY_PAYOUT_INPUT.id)
    setPayoutPw(EMPTY_PAYOUT_INPUT.pw)
    setPayoutBusy(false)
    setPayoutError('')
    setPayoutNote('')
    setPayoutTestbed(false)
    setRecovery(seedToRecovery(initialRecovery))
    setRecoveryBusy(false)
    setRecoveryError(initialRecovery?.error ?? '')
    // initialPayoutRecords·initialPayoutOpen 은 결과(resetKey)가 바뀔 때만 새로 읽는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, initialView])

  const todayDate = useMemo(() => today ?? new Date(), [today])
  const board = useMemo(() => buildDesignManagerBoard(records, { disclosure, today }), [records, disclosure, today])
  const gate = useMemo(() => buildSendGate(board.confirmItems, checks), [board.confirmItems, checks])
  const kakao = useMemo(() => buildKakaoSummary(board, gate), [board, gate])
  const rc = board.summary.reviewCandidate
  const progress = gate.totalBlocking ? Math.round((gate.confirmedCount / gate.totalBlocking) * 100) : 100

  const filterActive = isBoardFilterActive(filter)
  const filteredCards = useMemo(() => filterDiseaseCards(board.cards, filter, todayDate), [board.cards, filter, todayDate])
  const hero = useMemo(() => buildBoardHeroStats(filteredCards), [filteredCards])
  const visibleCards = showAllCards ? filteredCards : filteredCards.slice(0, 6)
  // 2026-12-28 첫 화면 1→2→3 — 기존 분류·고지 리포트에서만 뽑은 쉬운 요약
  const simpleUw = useMemo(() => buildSimpleUwCard(board), [board])
  const disclosureHospitals = useMemo(() => buildDisclosureHospitals(filteredCards), [filteredCards])
  const shownHospitalCount = new Set(disclosureHospitals.map((h) => h.hospital)).size
  const restHospitalCount = Math.max(0, hero.hospitalCount - shownHospitalCount)
  const periodSummaryLabel =
    filter.period === 'all' ? '전체' : `최근 ${BOARD_PERIOD_OPTIONS.find((o) => o.value === filter.period)?.label ?? ''}`
  const fcQuote = fcScript ? buildFcQuote(fcScript.premium) : ''
  const payoutMatch = useMemo(
    () =>
      buildCredit4uPayoutMatch(
        board.cards.map((c) => ({
          id: c.id,
          visits: c.visits.map((v) => ({
            key: v.key,
            date: v.date,
            fixedBenefit: v.kind === '입원' || v.surgeryNames.length > 0 || !!v.surgeryNote
          }))
        })),
        payoutRecords
      ),
    [board.cards, payoutRecords]
  )
  const tableRows = useMemo(
    () => sortVisitTableRows(buildVisitTableRows(filteredCards, payoutMatch), sortKey, sortDir),
    [filteredCards, payoutMatch, sortKey, sortDir]
  )

  const toggle = (id: string): void => setChecks((prev) => ({ ...prev, [id]: !prev[id] }))
  const toggleCard = (id: string, current: boolean): void =>
    setExpandedCards((prev) => ({ ...prev, [id]: !current }))
  const toggleVisits = (id: string): void =>
    setShowAllVisitsByCard((prev) => ({ ...prev, [id]: !prev[id] }))
  const resetFilter = (): void => setFilter(DEFAULT_BOARD_FILTER)
  const onSort = (key: BoardTableSortKey): void => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
      return
    }
    setSortKey(key)
    setSortDir(['date', 'medicationDays', 'total', 'deductible', 'publicCharge'].includes(key) ? 'desc' : 'asc')
  }

  const downloadCsv = (): void => {
    try {
      const csv = buildVisitTableCsv(tableRows)
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `sj-os-care-table-${todayDate.getFullYear()}${String(todayDate.getMonth() + 1).padStart(2, '0')}${String(
        todayDate.getDate()
      ).padStart(2, '0')}.csv`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      setCsvNote(`진료표 ${tableRows.length}건을 CSV로 내려받았습니다.`)
      window.setTimeout(() => setCsvNote(''), 3000)
    } catch {
      setCsvNote('CSV 다운로드에 실패했습니다.')
    }
  }

  const copyKakao = (): void => {
    if (gate.blocked) return
    void copyText(kakao.text).then((ok) => {
      if (!ok) {
        setCopyNote('복사에 실패했습니다. 아래 3줄 요약 미리보기를 직접 선택해 복사하세요.')
        return
      }
      setKakaoCopied(true)
      setCopyNote('카톡 3줄 요약을 복사했습니다. (병명·약명·민감 진료내용 제외)')
      window.setTimeout(() => setKakaoCopied(false), 2000)
    })
  }
  const copyHandoff = (): void => {
    if (gate.blocked) return
    const text = JSON.stringify(buildHandoffPayload(board, gate, { customerName }), null, 2)
    void copyText(text).then((ok) => {
      if (!ok) {
        setCopyNote('복사에 실패했습니다.')
        return
      }
      setHandoffCopied(true)
      setCopyNote('2단계 인계용 확인값을 복사했습니다. (민감 상세 제외 최소 요약)')
      window.setTimeout(() => setHandoffCopied(false), 2000)
    })
  }
  const scrollToConfirm = (): void => {
    document.getElementById('dm-confirm-list')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const closePayoutPanel = (): void => {
    setPayoutOpen(false)
    setPayoutId(EMPTY_PAYOUT_INPUT.id)
    setPayoutPw(EMPTY_PAYOUT_INPUT.pw)
    setPayoutError('')
    setRecovery(null)
    setRecoveryError('')
    setRecoveryBusy(false)
    setPayoutTab(initialPayoutTab)
    setSignupCopied(false)
  }

  // 신규·미가입 고객용 가입 QR — 고객 정보 없는 고정 주소(https://www.credit4u.or.kr)만 로컬 생성
  useEffect(() => {
    if (!payoutOpen || payoutTab !== 'signup' || signupQr) return
    let alive = true
    void QRCode.toDataURL(CREDIT4U_SIGNUP_URL, {
      width: 220,
      margin: 1,
      color: { dark: '#0e1e3a', light: '#ffffff' }
    })
      .then((url) => {
        if (alive) setSignupQr(url)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [payoutOpen, payoutTab, signupQr])

  // Esc 닫기 — 열린 시트만 닫는다(FC 시트 → 실손 시트 순)
  useEffect(() => {
    if (!payoutOpen && !fcScript) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (fcScript) {
        setFcScript(null)
        return
      }
      setPayoutOpen(false)
      setPayoutId(EMPTY_PAYOUT_INPUT.id)
      setPayoutPw(EMPTY_PAYOUT_INPUT.pw)
      setPayoutError('')
      setRecovery(null)
      setRecoveryError('')
      setRecoveryBusy(false)
      setPayoutTab(initialPayoutTab)
      setSignupCopied(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [payoutOpen, fcScript, initialPayoutTab])

  const copySignupLink = (): void => {
    void copyText(CREDIT4U_SIGNUP_URL).then((ok) => {
      if (!ok) return
      setSignupCopied(true)
      window.setTimeout(() => setSignupCopied(false), 2000)
    })
  }

  const openFcScript = (target: BoardDisclosureHospital): void => {
    const script = buildFcScript({
      hospital: target.hospital,
      date: target.date,
      disease: target.disease,
      badge: target.badge,
      procedures: target.procedures,
      surgeryNames: target.surgeryNames,
      surgeryNote: target.surgeryNote
    })
    const saveKey = fcScriptKey([customerName ?? '', target.date, target.hospital])
    const saved = loadFcScriptPrefs(saveKey)
    setFcScript({
      target,
      script,
      saveKey,
      plan: saved.plan ?? script.defaultPlan,
      premium: typeof saved.premium === 'number' ? saved.premium : script.defaultPremium
    })
    setFcCopied(false)
  }

  const patchFcScript = (patch: Partial<Pick<FcScriptModalState, 'plan' | 'premium'>>): void => {
    if (!fcScript) return
    const next = { ...fcScript, ...patch }
    setFcScript(next)
    saveFcScriptPrefs(next.saveKey, { plan: next.plan, premium: next.premium })
    setFcCopied(false)
  }

  const copyFcQuote = (): void => {
    if (!fcScript) return
    void copyText(buildFcQuote(fcScript.premium)).then((ok) => {
      if (!ok) return
      setFcCopied(true)
      window.setTimeout(() => setFcCopied(false), 2000)
    })
  }

  const runPayoutLookup = (): void => {
    const userId = payoutId.trim()
    const userPw = payoutPw
    // 비밀번호는 조회 즉시 폐기 — 실패하든 성공하든 상태에 남기지 않는다.
    setPayoutPw(EMPTY_PAYOUT_INPUT.pw)
    if (payoutBusy) return
    if (!userId || !userPw.trim()) {
      setPayoutError('내보험다보여 아이디와 비밀번호를 모두 입력해 주세요.')
      return
    }
    setPayoutBusy(true)
    setPayoutError('')
    setPayoutNote('')
    const lookup = payoutLookup ?? fetchCredit4uPayout
    void lookup({ userId, userPw })
      .then((res) => {
        if (!res.ok) {
          // 오류 배너에는 계정 정보(아이디·비밀번호)를 남기지 않는다 — 섞여 오면 가리고 200자로 줄인다.
          setPayoutError(safeCredit4uErrorMessage(res.error || '실손 지급내역을 조회하지 못했습니다.', [userId, userPw]))
          return
        }
        const list = Array.isArray(res.payouts) ? res.payouts : []
        setPayoutRecords(list)
        setPayoutTestbed(res.testbed === true)
        setPayoutId(EMPTY_PAYOUT_INPUT.id)
        setPayoutOpen(false)
        setPayoutNote(
          `실손 지급내역 ${res.entryCount ?? list.length}건(지급 상세 ${res.detailCount ?? 0}건)을 받아 진료일과 대조했습니다.`
        )
      })
      .catch(() => {
        setPayoutError('서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.')
      })
      .finally(() => {
        setPayoutPw(EMPTY_PAYOUT_INPUT.pw)
        setPayoutBusy(false)
      })
  }

  // ── 내보험다보여 아이디 찾기 · 비밀번호 찾기 ────────────────────────────────
  const wipeRecovery = (): void => {
    // 단계 값과 입력값을 모두 비운다(비밀번호류 포함 — 상태에서 즉시 지움).
    setRecovery(null)
    setRecoveryError('')
    setRecoveryBusy(false)
  }

  const openRecovery = (action: RecoveryAction): void => {
    setPayoutError('')
    setRecoveryError('')
    setRecoveryBusy(false)
    setRecovery({
      action,
      stage: 'form',
      userName: '',
      birth: '',
      gender: '',
      mobileCo: 'SKT',
      authType: 'mobile',
      mobileNo: '',
      userId: '',
      sendMethod: 'mobile',
      stepInput: '',
      stepData: '',
      proxy: '',
      userTrNo: '',
      captchaImage: '',
      tmpPw: '',
      newPw: '',
      newPwConfirm: '',
      foundId: '',
      receivedId: '',
      guide: ''
    })
  }

  const patchRecovery = (patch: Partial<RecoveryState>): void =>
    setRecovery((prev) => (prev ? { ...prev, ...patch } : prev))

  const restartRecovery = (): void => {
    const action = recovery?.action
    if (action) openRecovery(action)
  }

  const submitRecovery = (step: Credit4uRecoveryStep): void => {
    const r = recovery
    if (!r || recoveryBusy) return
    const action = r.action
    // 입력 확인 — 오류 문구에 입력값을 되풀이하지 않는다.
    if (step === 'init') {
      if (!r.userName.trim()) return setRecoveryError('성명을 입력해 주세요.')
      if (!/^\d{8}$/.test(r.birth.replace(/[^0-9]/g, ''))) return setRecoveryError('생년월일 8자리(YYYYMMDD)를 입력해 주세요.')
      if (!r.gender) return setRecoveryError('성별(주민번호 뒷자리 첫 번째 자리)을 선택해 주세요.')
      if (!r.mobileNo.replace(/[^0-9]/g, '')) return setRecoveryError('휴대폰번호를 입력해 주세요.')
      if (action === 'find_pw' && !r.userId.trim()) return setRecoveryError('내보험다보여 아이디를 입력해 주세요.')
    }
    if (step === 'captcha' && !r.stepInput.trim()) return setRecoveryError('보안문자를 입력해 주세요.')
    if (step === 'sms' && r.authType === 'mobile' && !r.stepInput.trim()) return setRecoveryError('인증번호를 입력해 주세요.')
    if (step === 'change') {
      if (!r.tmpPw.trim()) return setRecoveryError('임시비밀번호를 입력해 주세요.')
      if (!r.newPw.trim()) return setRecoveryError('새 비밀번호를 입력해 주세요.')
      if (r.newPw !== r.newPwConfirm) return setRecoveryError('새 비밀번호 두 칸이 서로 다릅니다.')
    }

    const req: Credit4uRecoveryRequestInput = {
      action,
      step,
      userName: r.userName.trim(),
      birth: r.birth.replace(/[^0-9]/g, ''),
      gender: r.gender,
      mobileCo: r.mobileCo,
      authType: r.authType
    }
    if (step === 'captcha') {
      req.mobileNo = r.mobileNo.replace(/[^0-9]/g, '')
      req.step_data = r.stepData
      req.step_input = r.stepInput.trim()
      req.proxy = r.proxy
      if (r.userTrNo) req.userTrNo = r.userTrNo
    }
    if (step === 'sms') {
      req.step_data = r.stepData
      if (r.stepInput.trim()) req.step_input = r.stepInput.trim()
      req.proxy = r.proxy
      req.sendMethod = r.sendMethod
      if (r.userTrNo) req.userTrNo = r.userTrNo
      if (action === 'find_pw') req.userId = r.userId.trim()
    }
    if (step === 'change') {
      req.userId = r.userId.trim()
      req.tmpPw = r.tmpPw
      req.userPw = r.newPw
      req.proxy = r.proxy
      if (r.stepData) req.step_data = r.stepData
      if (r.userTrNo) req.userTrNo = r.userTrNo
    }

    // 비밀번호류는 요청을 보내는 순간 상태에서 지운다(성공했을 때만 새 비밀번호를 메모리에 다시 둠).
    if (step === 'change') patchRecovery({ tmpPw: '', newPw: '', newPwConfirm: '' })
    setRecoveryError('')
    setRecoveryBusy(true)
    const call = payoutRecovery ?? callCredit4uRecovery
    void call(req)
      .then((res) => {
        if (!res.ok) {
          if (res.captchaImage) {
            // 보안문자 오답 등 — 새 문제로 바로 다시 시도
            setRecovery((prev) =>
              prev
                ? {
                    ...prev,
                    stage: 'captcha',
                    captchaImage: res.captchaImage as string,
                    stepData: res.stepData ?? prev.stepData,
                    proxy: res.proxy ?? prev.proxy,
                    userTrNo: res.userTrNo ?? prev.userTrNo,
                    stepInput: ''
                  }
                : prev
            )
          } else if (res.stepData || res.proxy || res.userTrNo) {
            // 다음 단계 값이 같이 왔으면 이어 둔다(단계는 그대로 — 인증번호 오류 등은 같은 화면에서 다시 시도)
            setRecovery((prev) =>
              prev
                ? {
                    ...prev,
                    stepData: res.stepData ?? prev.stepData,
                    proxy: res.proxy ?? prev.proxy,
                    userTrNo: res.userTrNo ?? prev.userTrNo
                  }
                : prev
            )
          }
          setRecoveryError(res.error || '요청을 처리하지 못했습니다.')
          return
        }
        if (step === 'init') {
          setRecovery((prev) =>
            prev
              ? {
                  ...prev,
                  stage: 'captcha',
                  captchaImage: res.captchaImage ?? '',
                  stepData: res.stepData ?? '',
                  proxy: res.proxy ?? '',
                  userTrNo: res.userTrNo ?? prev.userTrNo,
                  stepInput: '',
                  guide: ''
                }
              : prev
          )
          return
        }
        if (step === 'captcha') {
          setRecovery((prev) =>
            prev
              ? {
                  ...prev,
                  stage: 'sms',
                  stepData: res.stepData ?? prev.stepData,
                  proxy: res.proxy || prev.proxy,
                  userTrNo: res.userTrNo ?? prev.userTrNo,
                  captchaImage: '',
                  stepInput: '',
                  guide: ''
                }
              : prev
          )
          return
        }
        if (step === 'sms') {
          if (action === 'find_id') {
            setRecovery((prev) =>
              prev
                ? {
                    ...prev,
                    stage: 'done',
                    foundId: res.foundId ?? '',
                    guide:
                      res.message ||
                      (r.sendMethod === 'email'
                        ? '가입된 아이디를 이메일로 보냈습니다.'
                        : '가입된 아이디를 휴대폰 문자로 보냈습니다.'),
                    stepInput: '',
                    stepData: res.stepData ?? prev.stepData,
                    proxy: res.proxy || prev.proxy,
                    userTrNo: res.userTrNo ?? prev.userTrNo
                  }
                : prev
            )
            return
          }
          setRecovery((prev) =>
            prev
              ? {
                  ...prev,
                  stage: 'change',
                  guide:
                    res.message ||
                    (r.sendMethod === 'email'
                      ? '임시비밀번호를 이메일로 보냈습니다.'
                      : '임시비밀번호를 휴대폰 문자로 보냈습니다.'),
                  stepInput: '',
                  stepData: res.stepData ?? prev.stepData,
                  proxy: res.proxy || prev.proxy,
                  userTrNo: res.userTrNo ?? prev.userTrNo
                }
              : prev
          )
          return
        }
        // change 완료 — 새 비밀번호는 로그인 칸으로 채울 때까지만 상태에 둔다.
        setRecovery((prev) =>
          prev
            ? {
                ...prev,
                stage: 'done',
                guide: res.message || '비밀번호가 변경되었습니다.',
                newPw: r.newPw,
                tmpPw: '',
                newPwConfirm: '',
                stepData: '',
                proxy: '',
                userTrNo: '',
                captchaImage: ''
              }
            : prev
        )
      })
      .catch(() => setRecoveryError('서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'))
      .finally(() => setRecoveryBusy(false))
  }

  /** 1탭으로 로그인 칸에 채운다 — 아이디·새 비밀번호는 React 상태(입력칸)에만 들어간다. */
  const fillLoginFromRecovery = (): void => {
    const r = recovery
    if (!r) return
    if (r.action === 'find_id') {
      const found = (r.foundId || r.receivedId).trim()
      if (!found) {
        setRecoveryError('문자·이메일로 받은 아이디를 입력해 주세요.')
        return
      }
      setPayoutId(found)
      setPayoutPw(EMPTY_PAYOUT_INPUT.pw)
      setPayoutError('')
      setPayoutNote('아이디를 로그인 칸에 채웠습니다. 비밀번호를 입력하고 [조회해서 대조]를 눌러 주세요.')
      wipeRecovery()
      return
    }
    if (!r.userId.trim() || !r.newPw.trim()) {
      setRecoveryError('새 비밀번호로 변경을 마친 뒤 채울 수 있습니다.')
      return
    }
    setPayoutId(r.userId.trim())
    setPayoutPw(r.newPw)
    setPayoutError('')
    setPayoutNote('아이디와 새 비밀번호를 로그인 칸에 채웠습니다. [조회해서 대조]를 눌러 주세요.')
    wipeRecovery()
  }

  return (
    <section
      className="mt-2 min-w-0 max-w-full space-y-3 rounded-[22px] text-[#0e1e3a] sm:mt-3"
      aria-label="고객 건강 체크"
      data-testid="dm-board"
    >
      {/* ── 헤더 — [고객명] 건강 체크 + 기간 선택(선택 기간과 집계 수치 일치) ── */}
      <header className="min-w-0">
        <h3 className="break-words text-[21px] font-black leading-tight tracking-[-0.02em] text-[#0e1e3a] sm:text-[23px]" data-testid="dm-health-title">
          <span data-testid="dm-customer-name">{customerName || '고객'}</span>
          <span> 건강 체크</span>
        </h3>
        <div
          className="mt-2.5 flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto pb-0.5"
          role="group"
          aria-label="기간 선택"
          data-testid="dm-quick-filter"
        >
          {BOARD_PERIOD_OPTIONS.map((p) => {
            const on = filter.period === p.value
            return (
              <button
                key={p.value}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter((f) => ({ ...f, period: p.value }))}
                data-testid={`dm-filter-period-${p.value}`}
                className={`min-h-9 shrink-0 whitespace-nowrap rounded-full px-3.5 text-[13px] font-bold ${
                  on ? 'bg-[#2272eb] text-white shadow-sm' : 'bg-[#f1f5f9] text-[#334155] hover:bg-[#e8eef8]'
                }`}
              >
                {p.label}
              </button>
            )
          })}
        </div>
        <p className="mt-1.5 text-[12px] font-semibold text-[#64748b]" data-testid="dm-period-summary">
          {periodSummaryLabel} · 진료 <b className="font-extrabold text-[#334155]">{hero.totalVisits}건</b>
        </p>
      </header>

      {/* ── 1번 파란 카드: 받을 돈 있나요? ── */}
      <section
        className="min-w-0 rounded-[20px] border border-[#cfe3ff] bg-[#eef6ff] p-4 sm:p-5"
        aria-labelledby="dm-card1-title"
        data-testid="dm-card-money"
      >
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#2272eb] text-[13px] font-black text-white" aria-hidden="true">1</span>
          <h4 id="dm-card1-title" className="text-[17px] font-black leading-tight text-[#0e1e3a]">받을 돈 있나요?</h4>
        </div>
        <div className="mt-3 grid min-w-0 grid-cols-3 gap-2">
          <span className="rounded-xl border border-[#cbd9ee] bg-white px-1 py-2.5 text-center text-[13.5px] font-extrabold text-[#0e1e3a]" data-testid="dm-chip-surgery">
            수술 {hero.surgeryCount}회
          </span>
          <span className="rounded-xl border border-[#cbd9ee] bg-white px-1 py-2.5 text-center text-[13.5px] font-extrabold text-[#0e1e3a]" data-testid="dm-chip-inpatient">
            입원 {hero.inpatientCount}회
          </span>
          <span className="rounded-xl border border-[#cbd9ee] bg-white px-1 py-2.5 text-center text-[13.5px] font-extrabold text-[#0e1e3a]" data-testid="dm-chip-outpatient">
            통원 {hero.outpatientCount}회
          </span>
        </div>
        <p className="mt-4 text-[19px] font-black leading-snug tracking-[-0.01em] text-[#0e1e3a] sm:text-[20px]">
          여기서 얼마 받으셨어요?
        </p>
        <button
          type="button"
          onClick={() => setPayoutOpen(true)}
          aria-expanded={payoutOpen}
          aria-controls="dm-payout-drawer"
          data-testid="dm-payout-open"
          className="mt-3 inline-flex min-h-12 w-full items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-4 text-[15px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.24)] hover:brightness-110"
        >
          실손 확인 · 가입 열기
        </button>
      </section>

        {/* 실손 확인 · 가입 열기 — 1화면 시트(기존 아이디 고객 3탭 / 신규·미가입 고객 QR·링크) */}
        {payoutOpen ? (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-[#0e1e3a]/45 sm:items-center"
            data-testid="dm-payout-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="실손 확인 · 가입 열기"
            onClick={(e) => {
              if (e.target === e.currentTarget) closePayoutPanel()
            }}
          >
            <div className="max-h-[92vh] w-full max-w-[560px] overflow-y-auto rounded-t-[24px] bg-white p-4 shadow-2xl sm:rounded-[24px]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[16px] font-black text-[#0e1e3a]">실손 확인 · 가입 열기</h3>
                <button
                  type="button"
                  onClick={closePayoutPanel}
                  data-testid="dm-payout-close"
                  aria-label="실손 확인 · 가입 열기 닫기"
                  className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-lg border border-[#cbd5e1] bg-white text-[#475569] hover:bg-[#f1f5f9]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div
                className="mt-3 grid grid-cols-2 gap-1.5 rounded-xl bg-[#eef3fa] p-1"
                role="tablist"
                aria-label="실손 확인 대상"
                data-testid="dm-payout-kind-tabs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={payoutTab === 'existing'}
                  onClick={() => setPayoutTab('existing')}
                  data-testid="dm-payout-tab-existing"
                  className={`min-h-10 rounded-lg px-2 text-[12.5px] font-extrabold ${
                    payoutTab === 'existing' ? 'bg-white text-[#1957c2] shadow-sm' : 'text-[#475569]'
                  }`}
                >
                  기존 아이디 고객
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={payoutTab === 'signup'}
                  onClick={() => setPayoutTab('signup')}
                  data-testid="dm-payout-tab-signup"
                  className={`min-h-10 rounded-lg px-2 text-[12.5px] font-extrabold ${
                    payoutTab === 'signup' ? 'bg-white text-[#1957c2] shadow-sm' : 'text-[#475569]'
                  }`}
                >
                  신규·미가입 고객
                </button>
              </div>
              {payoutTab === 'signup' ? (
                <div className="mt-3 min-w-0 rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] p-3.5" data-testid="dm-signup-panel">
                  <p className="text-[13.5px] font-extrabold text-[#0e1e3a]">신규·미가입 고객 — 내보험다보여 회원가입</p>
                  <div className="mt-3 flex flex-col items-center gap-2.5">
                    {signupQr ? (
                      <img
                        src={signupQr}
                        alt="내보험다보여 가입 QR"
                        data-testid="dm-signup-qr"
                        className="h-44 w-44 rounded-xl border border-[#dbe6f5] bg-white p-2"
                      />
                    ) : (
                      <div
                        data-testid="dm-signup-qr-placeholder"
                        className="flex h-44 w-44 items-center justify-center rounded-xl border border-dashed border-[#cbd5e1] bg-white px-2 text-center text-[11.5px] text-[#64748b]"
                      >
                        QR 준비 중…
                      </div>
                    )}
                    <a
                      href={CREDIT4U_SIGNUP_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="dm-signup-link"
                      className="break-all text-[13px] font-extrabold text-[#1957c2] underline"
                    >
                      {CREDIT4U_SIGNUP_URL}
                    </a>
                    <button
                      type="button"
                      onClick={copySignupLink}
                      data-testid="dm-signup-copy"
                      className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-4 text-[13.5px] font-extrabold text-white hover:brightness-110"
                    >
                      {signupCopied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                      {signupCopied ? '복사됨!' : '가입 링크 복사'}
                    </button>
                  </div>
                  <ol className="mt-3 space-y-1.5 rounded-xl bg-white p-3 text-[12.5px] font-semibold leading-snug text-[#334155]" data-testid="dm-signup-guide">
                    {CREDIT4U_SIGNUP_GUIDE.map((line, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#e8f3ff] text-[10.5px] font-black text-[#1957c2]" aria-hidden="true">{i + 1}</span>
                        <span className="min-w-0 break-words">{line}</span>
                      </li>
                    ))}
                  </ol>
                  <p className="mt-2 text-[11px] leading-snug text-[#64748b]">※ QR·링크에는 고객 정보가 들어가지 않아요. (고정 주소)</p>
                </div>
              ) : null}
              {payoutTab === 'existing' ? (
          <div
            id="dm-payout-drawer"
            data-testid="dm-payout-drawer"
            className="mt-3 min-w-0 rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] p-3.5"
          >
            <div className="min-w-0">
              <h4 className="text-[13.5px] font-extrabold text-[#0e1e3a]">실손 지급내역 자동 대조 — 내보험다보여(Credit4U) 조회</h4>
              <p className="mt-1 text-[11.5px] leading-snug text-[#475569]">
                고객의 내보험다보여 아이디·비밀번호로 실손형 보장 지급내역을 조회해 진료일과 대조합니다.
              </p>
            </div>
            {/* 탭: 로그인 · 아이디 찾기 · 비밀번호 찾기 (내보험다보여 공식 찾기 — 하이픈 본인인증: 문자 SMS / PASS) */}
            <div
              data-testid="dm-recovery-tabs"
              role="tablist"
              aria-label="내보험다보여 로그인·찾기"
              className="mt-2.5 flex min-w-0 items-center gap-1 rounded-xl bg-[#e8eef8] p-1 text-[11.5px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={recovery === null}
                onClick={wipeRecovery}
                data-testid="dm-recovery-tab-login"
                className={`min-h-9 flex-1 whitespace-nowrap rounded-lg px-2 font-extrabold ${
                  recovery === null ? 'bg-white text-[#0e1e3a] shadow-sm' : 'text-[#475569] hover:bg-[#f1f5f9]'
                }`}
              >
                로그인
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={recovery?.action === 'find_id'}
                onClick={() => {
                  if (recovery?.action !== 'find_id') openRecovery('find_id')
                }}
                data-testid="dm-recovery-tab-find_id"
                className={`min-h-9 flex-1 whitespace-nowrap rounded-lg px-2 font-extrabold ${
                  recovery?.action === 'find_id' ? 'bg-white text-[#1957c2] shadow-sm' : 'text-[#475569] hover:bg-[#f1f5f9]'
                }`}
              >
                아이디 찾기
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={recovery?.action === 'find_pw'}
                onClick={() => {
                  if (recovery?.action !== 'find_pw') openRecovery('find_pw')
                }}
                data-testid="dm-recovery-tab-find_pw"
                className={`min-h-9 flex-1 whitespace-nowrap rounded-lg px-2 font-extrabold ${
                  recovery?.action === 'find_pw' ? 'bg-white text-[#1957c2] shadow-sm' : 'text-[#475569] hover:bg-[#f1f5f9]'
                }`}
              >
                비밀번호 찾기
              </button>
            </div>
            {recovery === null ? (
              <>
                <form
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault()
                    runPayoutLookup()
                  }}
                  className="mt-2 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
                >
                  <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                    내보험다보여 아이디
                    <input
                      type="text"
                      value={payoutId}
                      onChange={(e) => setPayoutId(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="off"
                      placeholder="아이디"
                      data-testid="dm-payout-id"
                      className="mt-1 block min-h-11 w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                    />
                  </label>
                  <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                    내보험다보여 비밀번호
                    <input
                      type="password"
                      value={payoutPw}
                      onChange={(e) => setPayoutPw(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="dm-payout-pw"
                      className="mt-1 block min-h-11 w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={payoutBusy || !payoutId.trim() || !payoutPw.trim()}
                    data-testid="dm-payout-submit"
                    className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-4 text-[13px] font-extrabold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#64748b] sm:w-auto"
                  >
                    {payoutBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                    {payoutBusy ? '조회 중…' : '조회해서 대조'}
                  </button>
                </form>
                <p data-testid="dm-payout-pw-notice" className="mt-2 text-[11.5px] font-bold text-[#065f46]">
                  비밀번호는 저장되지 않고 조회 즉시 폐기됩니다
                </p>
                {payoutNote && payoutRecords === null ? (
                  <p
                    role="status"
                    data-testid="dm-payout-fill-note"
                    className="mt-1.5 rounded-lg border border-[#a7f3d0] bg-[#ecfdf5] px-2.5 py-1.5 text-[11.5px] font-semibold text-[#065f46]"
                  >
                    {payoutNote}
                  </p>
                ) : null}
              </>
            ) : (
              <div data-testid="dm-recovery" className="mt-2 min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span data-testid="dm-rec-title" className="rounded-full bg-[#0e1e3a] px-2 py-0.5 text-[11px] font-black text-white">
                    {recovery.action === 'find_id' ? '아이디 찾기' : '비밀번호 찾기'}
                  </span>
                  <span className="min-w-0 text-[11px] font-bold text-[#64748b]">
                    내보험다보여(Credit4U) · 하이픈 본인인증(문자 SMS / PASS)
                  </span>
                </div>
                <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1" data-testid="dm-rec-steps" aria-label="찾기 단계">
                  {RECOVERY_STEPS[recovery.action].map((s, i) => {
                    const cur = RECOVERY_STEPS[recovery.action].findIndex((x) => x.stage === recovery.stage)
                    const tone =
                      i < cur
                        ? 'bg-[#d1fae5] text-[#065f46]'
                        : i === cur
                          ? 'bg-[#2272eb] text-white'
                          : 'bg-[#f1f5f9] text-[#64748b]'
                    return (
                      <span
                        key={s.stage}
                        data-testid={`dm-rec-step-${s.stage}`}
                        aria-current={i === cur ? 'step' : undefined}
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${tone}`}
                      >
                        {s.label}
                      </span>
                    )
                  })}
                </div>

                {recovery.stage === 'form' ? (
                  <form
                    autoComplete="off"
                    className="mt-2 grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3"
                    onSubmit={(e) => {
                      e.preventDefault()
                      submitRecovery('init')
                    }}
                  >
                    <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                      성명
                      <input
                        type="text"
                        value={recovery.userName}
                        onChange={(e) => patchRecovery({ userName: e.target.value })}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="이름"
                        data-testid="dm-rec-name"
                        className={REC_INPUT}
                      />
                    </label>
                    <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                      생년월일 8자리
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        value={recovery.birth}
                        onChange={(e) => patchRecovery({ birth: e.target.value })}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="19900419"
                        data-testid="dm-rec-birth"
                        className={REC_INPUT}
                      />
                    </label>
                    <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                      성별 (주민번호 뒷자리)
                      <select
                        value={recovery.gender}
                        onChange={(e) => patchRecovery({ gender: e.target.value })}
                        data-testid="dm-rec-gender"
                        className={REC_INPUT}
                      >
                        <option value="">선택</option>
                        {RECOVERY_GENDER_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                      통신사
                      <select
                        value={recovery.mobileCo}
                        onChange={(e) => patchRecovery({ mobileCo: e.target.value })}
                        data-testid="dm-rec-mobileco"
                        className={REC_INPUT}
                      >
                        {RECOVERY_MOBILE_CO_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="col-span-2 min-w-0 text-[11.5px] font-bold text-[#475569] sm:col-span-1">
                      휴대폰번호
                      <input
                        type="tel"
                        inputMode="numeric"
                        value={recovery.mobileNo}
                        onChange={(e) => patchRecovery({ mobileNo: e.target.value })}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="01012345678"
                        data-testid="dm-rec-mobileno"
                        className={REC_INPUT}
                      />
                    </label>
                    <div className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                      본인인증
                      <div className="mt-1 grid grid-cols-2 gap-1.5" role="group" aria-label="본인인증 방식">
                        <button
                          type="button"
                          aria-pressed={recovery.authType === 'mobile'}
                          onClick={() => patchRecovery({ authType: 'mobile' })}
                          data-testid="dm-rec-authtype-mobile"
                          className={`min-h-10 rounded-xl border px-2 text-[12px] font-extrabold ${
                            recovery.authType === 'mobile'
                              ? 'border-[#2272eb] bg-[#e8f3ff] text-[#1957c2]'
                              : 'border-[#cbd5e1] bg-white text-[#475569]'
                          }`}
                        >
                          문자 SMS
                        </button>
                        <button
                          type="button"
                          aria-pressed={recovery.authType === 'app'}
                          onClick={() => patchRecovery({ authType: 'app' })}
                          data-testid="dm-rec-authtype-app"
                          className={`min-h-10 rounded-xl border px-2 text-[12px] font-extrabold ${
                            recovery.authType === 'app'
                              ? 'border-[#2272eb] bg-[#e8f3ff] text-[#1957c2]'
                              : 'border-[#cbd5e1] bg-white text-[#475569]'
                          }`}
                        >
                          PASS 앱
                        </button>
                      </div>
                    </div>
                    {recovery.action === 'find_pw' ? (
                      <label className="col-span-2 min-w-0 text-[11.5px] font-bold text-[#475569] sm:col-span-1">
                        내보험다보여 아이디
                        <input
                          type="text"
                          value={recovery.userId}
                          onChange={(e) => patchRecovery({ userId: e.target.value })}
                          autoComplete="off"
                          spellCheck={false}
                          autoCapitalize="off"
                          placeholder="아이디"
                          data-testid="dm-rec-userid"
                          className={REC_INPUT}
                        />
                      </label>
                    ) : null}
                    <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2 sm:col-span-3">
                      <button type="submit" disabled={recoveryBusy} data-testid="dm-rec-start" className={REC_BTN}>
                        {recoveryBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                        {recoveryBusy ? '요청 중…' : '보안문자 받기'}
                      </button>
                    </div>
                  </form>
                ) : null}

                {recovery.stage === 'captcha' ? (
                  <form
                    autoComplete="off"
                    className="mt-2 min-w-0 rounded-xl border border-[#dbe6f5] bg-white p-2.5"
                    onSubmit={(e) => {
                      e.preventDefault()
                      submitRecovery('captcha')
                    }}
                  >
                    <p className="text-[11.5px] font-bold text-[#334155]">보안문자 이미지의 숫자를 입력해 주세요.</p>
                    {recovery.captchaImage ? (
                      <img
                        src={recovery.captchaImage}
                        alt="보안문자"
                        data-testid="dm-rec-captcha-img"
                        className="mt-2 block h-14 w-auto max-w-full rounded-lg border border-[#cbd5e1] bg-white"
                      />
                    ) : (
                      <p className="mt-2 text-[11.5px] font-semibold text-[#92400e]">
                        보안문자 이미지를 불러오지 못했습니다. 다시 요청해 주세요.
                      </p>
                    )}
                    <div className="mt-2 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                      <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                        보안문자 숫자
                        <input
                          type="text"
                          inputMode="numeric"
                          value={recovery.stepInput}
                          onChange={(e) => patchRecovery({ stepInput: e.target.value })}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="이미지의 숫자"
                          data-testid="dm-rec-captcha-input"
                          className={REC_INPUT}
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={recoveryBusy || !recovery.stepInput.trim()}
                        data-testid="dm-rec-captcha-submit"
                        className={REC_BTN}
                      >
                        {recoveryBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                        {recoveryBusy
                          ? '확인 중…'
                          : recovery.authType === 'app'
                            ? '확인하고 PASS 인증 요청'
                            : '확인하고 인증번호 받기'}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={restartRecovery}
                      data-testid="dm-rec-restart"
                      className="mt-2 text-[11.5px] font-bold text-[#1957c2] underline"
                    >
                      정보 다시 입력
                    </button>
                  </form>
                ) : null}

                {recovery.stage === 'sms' ? (
                  <form
                    autoComplete="off"
                    className="mt-2 min-w-0 rounded-xl border border-[#dbe6f5] bg-white p-2.5"
                    onSubmit={(e) => {
                      e.preventDefault()
                      submitRecovery('sms')
                    }}
                  >
                    <p className="text-[11.5px] font-bold text-[#334155]">
                      {recovery.authType === 'app'
                        ? 'PASS 앱에서 인증을 완료한 뒤 아래 버튼을 눌러 주세요.'
                        : `${
                            recovery.mobileNo.replace(/[^0-9]/g, '').replace(/^(\d{3})\d+(\d{4})$/, '$1****$2') || '휴대폰'
                          }으로 받은 인증번호를 입력해 주세요.`}
                    </p>
                    {recovery.action === 'find_pw' ? (
                      <p className="mt-1 text-[11.5px] font-semibold text-[#64748b]">
                        아이디 <b className="text-[#0e1e3a]">{recovery.userId}</b> ·{' '}
                        {recovery.sendMethod === 'email' ? '이메일' : '휴대폰'}로 임시비밀번호를 보내 드립니다.
                      </p>
                    ) : null}
                    <div className="mt-2 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 sm:items-end">
                      {recovery.authType === 'mobile' ? (
                        <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                          인증번호
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={8}
                            value={recovery.stepInput}
                            onChange={(e) => patchRecovery({ stepInput: e.target.value })}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="문자로 받은 번호"
                            data-testid="dm-rec-sms-input"
                            className={REC_INPUT}
                          />
                        </label>
                      ) : null}
                      <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                        {recovery.action === 'find_id' ? '아이디 받을 곳' : '임시비밀번호 받을 곳'}
                        <select
                          value={recovery.sendMethod}
                          onChange={(e) => patchRecovery({ sendMethod: e.target.value === 'email' ? 'email' : 'mobile' })}
                          data-testid="dm-rec-sendmethod"
                          className={REC_INPUT}
                        >
                          <option value="mobile">휴대폰 문자</option>
                          <option value="email">이메일</option>
                        </select>
                      </label>
                      <button
                        type="submit"
                        disabled={recoveryBusy || (recovery.authType === 'mobile' && !recovery.stepInput.trim())}
                        data-testid="dm-rec-sms-submit"
                        className={`${REC_BTN} sm:col-span-2`}
                      >
                        {recoveryBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                        {recoveryBusy
                          ? '확인 중…'
                          : recovery.action === 'find_id'
                            ? '인증 확인 · 아이디 받기'
                            : '인증 확인 · 임시비밀번호 받기'}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={restartRecovery}
                      data-testid="dm-rec-restart"
                      className="mt-2 text-[11.5px] font-bold text-[#1957c2] underline"
                    >
                      정보 다시 입력
                    </button>
                  </form>
                ) : null}

                {recovery.stage === 'change' ? (
                  <form
                    autoComplete="off"
                    className="mt-2 min-w-0 rounded-xl border border-[#dbe6f5] bg-white p-2.5"
                    onSubmit={(e) => {
                      e.preventDefault()
                      submitRecovery('change')
                    }}
                  >
                    <p className="text-[11.5px] font-bold text-[#334155]">
                      문자·이메일로 받은 임시비밀번호와 새 비밀번호를 입력해 주세요.
                    </p>
                    <p className="mt-1 text-[11px] font-semibold text-[#64748b]">
                      아이디 <b className="text-[#0e1e3a]">{recovery.userId}</b> · 이 단계는 건너뛰어도 됩니다.
                    </p>
                    <div className="mt-2 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
                      <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                        임시비밀번호
                        <input
                          type="password"
                          value={recovery.tmpPw}
                          onChange={(e) => patchRecovery({ tmpPw: e.target.value })}
                          autoComplete="off"
                          spellCheck={false}
                          data-testid="dm-rec-tmp-pw"
                          className={REC_INPUT}
                        />
                      </label>
                      <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                        새 비밀번호
                        <input
                          type="password"
                          value={recovery.newPw}
                          onChange={(e) => patchRecovery({ newPw: e.target.value })}
                          autoComplete="off"
                          spellCheck={false}
                          data-testid="dm-rec-new-pw"
                          className={REC_INPUT}
                        />
                      </label>
                      <label className="min-w-0 text-[11.5px] font-bold text-[#475569]">
                        새 비밀번호 확인
                        <input
                          type="password"
                          value={recovery.newPwConfirm}
                          onChange={(e) => patchRecovery({ newPwConfirm: e.target.value })}
                          autoComplete="off"
                          spellCheck={false}
                          data-testid="dm-rec-new-pw2"
                          className={REC_INPUT}
                        />
                      </label>
                      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:col-span-3">
                        <button
                          type="submit"
                          disabled={recoveryBusy || !recovery.tmpPw.trim() || !recovery.newPw.trim()}
                          data-testid="dm-rec-change-submit"
                          className={REC_BTN}
                        >
                          {recoveryBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                          {recoveryBusy ? '변경 중…' : '비밀번호 변경'}
                        </button>
                        <button
                          type="button"
                          onClick={wipeRecovery}
                          data-testid="dm-rec-skip"
                          className="inline-flex min-h-10 items-center justify-center rounded-xl border border-[#cbd5e1] bg-white px-3.5 text-[12.5px] font-bold text-[#475569] hover:bg-[#f1f5f9]"
                        >
                          건너뛰고 로그인으로
                        </button>
                      </div>
                    </div>
                  </form>
                ) : null}

                {recovery.stage === 'done' ? (
                  <div data-testid="dm-rec-done" className="mt-2 min-w-0 rounded-xl border border-[#a7f3d0] bg-[#ecfdf5] p-2.5">
                    <p className="text-[12px] font-extrabold text-[#065f46]">
                      {recovery.guide ||
                        (recovery.action === 'find_id' ? '가입된 아이디를 발송했습니다.' : '비밀번호가 변경되었습니다.')}
                    </p>
                    {recovery.action === 'find_id' ? (
                      recovery.foundId ? (
                        <p className="mt-1 text-[12.5px] font-bold text-[#0e1e3a]">
                          아이디 <b data-testid="dm-rec-found-id">{recovery.foundId}</b>
                        </p>
                      ) : (
                        <label className="mt-2 block min-w-0 text-[11.5px] font-bold text-[#475569]">
                          문자·이메일로 받은 아이디
                          <input
                            type="text"
                            value={recovery.receivedId}
                            onChange={(e) => patchRecovery({ receivedId: e.target.value })}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="받은 아이디"
                            data-testid="dm-rec-received-id"
                            className={REC_INPUT}
                          />
                        </label>
                      )
                    ) : null}
                    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={fillLoginFromRecovery}
                        data-testid="dm-rec-fill"
                        disabled={recovery.action === 'find_pw' && (!recovery.userId.trim() || !recovery.newPw.trim())}
                        className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-3.5 text-[12.5px] font-extrabold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#64748b]"
                      >
                        로그인 화면으로 채우기
                      </button>
                      {recovery.action === 'find_pw' ? (
                        <span className="text-[11px] font-semibold text-[#64748b]">
                          아이디와 새 비밀번호를 로그인 칸에 채웁니다.
                        </span>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {recoveryError ? (
                  <p
                    role="alert"
                    data-testid="dm-rec-error"
                    className="mt-1.5 rounded-lg border border-[#fecdd3] bg-[#fff1f2] px-2.5 py-1.5 text-[12px] font-semibold text-[#be123c]"
                  >
                    {recoveryError}
                  </p>
                ) : null}
                <p data-testid="dm-rec-privacy" className="mt-2 text-[11.5px] font-bold text-[#065f46]">
                  입력한 정보는 저장되지 않고 요청에만 사용됩니다
                </p>
              </div>
            )}
            <p data-testid="dm-payout-notice" className="mt-1 text-[11.5px] leading-snug text-[#92400e]">
              {CREDIT4U_ONLY_NOTICE}
            </p>
            <p data-testid="dm-payout-disclaimer-drawer" className="mt-1 text-[11.5px] font-bold leading-snug text-[#92400e]">
              {CREDIT4U_PAYOUT_DISCLAIMER}
            </p>
            {payoutError ? (
              <div className="mt-1.5">
                <p role="alert" data-testid="dm-payout-error" className="rounded-lg border border-[#fecdd3] bg-[#fff1f2] px-2.5 py-1.5 text-[12px] font-semibold text-[#be123c]">
                  {payoutError}
                </p>
                <p data-testid="dm-payout-fallback" className="mt-1 text-[11.5px] font-bold leading-snug text-[#92400e]">
                  → {CREDIT4U_MANUAL_FALLBACK}
                </p>
              </div>
            ) : null}
          </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {payoutRecords !== null ? (
          <div
            data-testid="dm-payout-summary"
            className="mt-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] px-3.5 py-2.5"
          >
            <span className="rounded-full bg-[#0e1e3a] px-2 py-0.5 text-[11px] font-black text-white">실손 지급 대조 결과</span>
            <span className="text-[12.5px] font-bold text-[#0e1e3a]" data-testid="dm-payout-summary-counts">
              {describeCredit4uSummary(payoutMatch)}
            </span>
            <span className="text-[11.5px] font-semibold text-[#64748b]">
              지급내역 {payoutMatch.summary.entryCount}건 · 지급 상세 {payoutMatch.summary.detailCount}건
            </span>
            {payoutTestbed ? (
              <span data-testid="dm-payout-testbed" className="w-full text-[11.5px] font-bold text-[#92400e]">
                지금은 하이픈 시험 모드(HYPHEN_USE_TESTBED)입니다 — 이 결과는 실제 지급내역이 아닙니다.
              </span>
            ) : null}
            <span data-testid="dm-payout-disclaimer" className="w-full text-[11.5px] font-bold leading-snug text-[#92400e]">
              ⚠ {CREDIT4U_PAYOUT_DISCLAIMER}
            </span>
            {payoutNote ? (
              <span role="status" data-testid="dm-payout-note" className="w-full text-[11.5px] font-semibold text-[#065f46]">
                {payoutNote}
              </span>
            ) : null}
          </div>
        ) : null}

      {/* ── 2번 카드: 보험 들 수 있나요? (건강체 OK 초록 / 간편보험 추천해요 노랑) ── */}
      <section
        className={`min-w-0 rounded-[20px] border p-4 sm:p-5 ${
          simpleUw.tone === 'green' ? 'border-[#a7f3d0] bg-[#ecfdf5]' : 'border-[#fde68a] bg-[#fffbeb]'
        }`}
        aria-labelledby="dm-card2-title"
        data-testid="dm-card-uw"
        data-tone={simpleUw.tone}
      >
        <div className="flex items-center gap-2">
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-black text-white ${
              simpleUw.tone === 'green' ? 'bg-[#059669]' : 'bg-[#d97706]'
            }`}
            aria-hidden="true"
          >
            2
          </span>
          <h4 id="dm-card2-title" className="text-[17px] font-black leading-tight text-[#0e1e3a]">
            보험 들 수 있나요?
          </h4>
        </div>
        <p
          className={`mt-2.5 text-[19px] font-black leading-snug ${simpleUw.tone === 'green' ? 'text-[#065f46]' : 'text-[#b45309]'}`}
          data-testid="dm-uw-label"
        >
          {simpleUw.label}
        </p>
        <p className="mt-1 text-[13px] font-semibold leading-snug text-[#475569]" data-testid="dm-uw-reason">
          {simpleUw.reason}
        </p>
        <p className="mt-1 text-[11px] leading-snug text-[#94a3b8]">확정 아님 · 보험사 심사 결과에 따라 달라져요</p>
      </section>

      {/* ── 3번 코랄 카드: 꼭 말해야 할 병원 (줄을 누르면 💬 FC 바로 읽기) ── */}
      <section
        className="min-w-0 rounded-[20px] border border-[#fecdd3] bg-[#fff1f2] p-4 sm:p-5"
        aria-labelledby="dm-card3-title"
        data-testid="dm-card-hospitals"
      >
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#f43f5e] text-[13px] font-black text-white" aria-hidden="true">
            3
          </span>
          <h4 id="dm-card3-title" className="text-[17px] font-black leading-tight text-[#0e1e3a]">
            꼭 말해야 할 병원
          </h4>
        </div>
        <p className="mt-1 text-[11.5px] font-semibold text-[#9f1239]">병원을 누르면 바로 읽을 말이 나와요</p>
        {disclosureHospitals.length ? (
          <ul className="mt-1.5 divide-y divide-[#fecdd3]">
            {disclosureHospitals.map((h) => (
              <li key={h.key}>
                <button
                  type="button"
                  onClick={() => openFcScript(h)}
                  data-testid="dm-hospital-row"
                  aria-label={`${h.shortDate} ${h.hospital} FC 바로 읽기`}
                  className="flex min-h-12 w-full items-center justify-between gap-2 py-2.5 text-left hover:opacity-80"
                >
                  <span className="min-w-0 break-words text-[14px] font-bold text-[#0e1e3a]">
                    {h.shortDate} · {h.hospital}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="rounded-full bg-[#ffe4e6] px-2.5 py-1 text-[11.5px] font-extrabold text-[#be123c]">
                      {h.badge}
                    </span>
                    <span className="text-[15px] font-black text-[#fb7185]" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[13px] font-semibold text-[#64748b]">선택한 기간에 꼭 말할 병원이 없어요.</p>
        )}
      </section>

      {/* ── 맨 아래 접힘: 나머지 병원 N곳 더 보기 — 기존 질환 카드·진료표·확인 질문 원본 상세 보존 ── */}
      <details className="group min-w-0 rounded-[18px] border border-[#e2e8f0] bg-white p-1" data-testid="dm-more-details">
        <summary
          data-testid="dm-more-toggle"
          className="flex min-h-11 cursor-pointer list-none items-center justify-center gap-1.5 rounded-2xl bg-[#f1f5f9] px-3 text-[13.5px] font-bold text-[#475569] hover:bg-[#e8eef8] [&::-webkit-details-marker]:hidden"
        >
          {restHospitalCount > 0 ? `나머지 병원 ${restHospitalCount}곳 더 보기` : '진료 상세 더 보기'}
          <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>

        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px] font-bold">
          <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[#334155]">병원 {hero.hospitalCount}곳</span>
          {hero.inpatientCount > 0 ? (
            <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[#1957c2]">
              입원 {hero.inpatientCount}회{hero.inpatientDays > 0 ? ` (약 ${hero.inpatientDays}일)` : ''}
            </span>
          ) : null}
          {hero.surgeryCount > 0 ? (
            <span className="rounded-full bg-[#fef3c7] px-2.5 py-1 text-[#92400e]">수술 {hero.surgeryCount}회</span>
          ) : null}
          {hero.medicationCount > 0 ? (
            <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[#334155]">처방약 {hero.medicationCount}종</span>
          ) : null}
          {hero.disclosureDiseaseCount > 0 ? (
            <span className="rounded-full bg-[#ede9fe] px-2.5 py-1 text-[#5b21b6]">고지대상 {hero.disclosureDiseaseCount}개 질환</span>
          ) : null}
        </div>

        <p className="mt-2 text-[12px] font-semibold text-[#64748b]">
          최근 진료 <b className="text-[#0e1e3a]">{hero.latestDate ? fmtYmd(hero.latestDate) : '날짜 확인 필요'}</b>
          {hero.topDisease ? (
            <>
              {' · '}가장 많이 간 질환 <b className="text-[#0e1e3a]">{hero.topDisease.disease}</b>
              {hero.topDisease.code ? ` (${hero.topDisease.code})` : ''} · {hero.topDisease.visitCount}회
            </>
          ) : null}
        </p>

        {/* 상세 필터 — 기간은 맨 위 헤더에서 고르고, 여기엔 입원·수술 / 고지 후보만 */}
        <div
          className="mt-1 flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto pb-1"
          role="group"
          aria-label="상세 필터"
          data-testid="dm-detail-filter"
        >
          <span className="shrink-0 text-[11px] font-bold text-[#64748b]">필터</span>
          <button
            type="button"
            aria-pressed={filter.admissionSurgery}
            onClick={() => setFilter((f) => ({ ...f, admissionSurgery: !f.admissionSurgery }))}
            data-testid="dm-filter-admission"
            className={`inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[12.5px] font-bold ${
              filter.admissionSurgery
                ? 'border-[#0e1e3a] bg-[#0e1e3a] text-white'
                : 'border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f8fafc]'
            }`}
          >
            {filter.admissionSurgery ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
            입원·수술
          </button>
          <button
            type="button"
            aria-pressed={filter.disclosureOnly}
            onClick={() => setFilter((f) => ({ ...f, disclosureOnly: !f.disclosureOnly }))}
            data-testid="dm-filter-disclosure"
            className={`inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-3 text-[12.5px] font-bold ${
              filter.disclosureOnly
                ? 'border-[#5b21b6] bg-[#5b21b6] text-white'
                : 'border-[#cbd5e1] bg-white text-[#334155] hover:bg-[#f8fafc]'
            }`}
          >
            {filter.disclosureOnly ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
            고지 후보
          </button>
          {filterActive ? (
            <button
              type="button"
              onClick={resetFilter}
              data-testid="dm-filter-reset"
              className="min-h-9 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-bold text-[#1b64da] underline"
            >
              필터 초기화
            </button>
          ) : null}
        </div>

        {/* KPI 4칸 */}
        <div className="mt-3 grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4" data-testid="dm-top">
          <div className="min-w-0 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-3" data-testid="dm-kpi-total">
            <p className="text-[11.5px] font-bold text-[#64748b]">총 진료/질환</p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-1">
              <strong className="text-[20px] font-black leading-none tracking-[-0.01em] text-[#0e1e3a] sm:text-[22px]">
                {hero.totalVisits}건
              </strong>
              <span className="text-[13px] font-bold text-[#334155]">/ {hero.diseaseCount}질환</span>
            </p>
            <p className="mt-1.5 break-words text-[11px] font-semibold leading-snug text-[#64748b]">
              병원 {hero.hospitalCount}곳 · 입원 {hero.inpatientCount}회 · 수술 {hero.surgeryCount}회
            </p>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-3" data-testid="dm-kpi-cost">
            <p className="text-[11.5px] font-bold text-[#64748b]">본인부담 합계</p>
            <p className="mt-1">
              <strong className="text-[20px] font-black leading-none tracking-[-0.01em] text-[#1b64da] sm:text-[22px]" data-testid="dm-total-deductible">
                {won(hero.totalDeductible)}
              </strong>
            </p>
            <p className="mt-1.5 break-words text-[11px] font-semibold leading-snug text-[#64748b]">원본 진료내역 기준{filterActive ? ' · 필터 적용' : ''}</p>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-3" data-testid="dm-top-disclosure">
            <p className="text-[11.5px] font-bold text-[#64748b]">고지 후보</p>
            <p className="mt-1 flex items-baseline gap-x-1">
              <strong className="text-[20px] font-black leading-none tracking-[-0.01em] text-[#0e1e3a] sm:text-[22px]" data-testid="dm-need-count">
                {board.summary.disclosureNeedCount}
              </strong>
              <span className="text-[13px] font-bold text-[#334155]">건</span>
              <span className="ml-1 text-[11.5px] font-bold text-[#64748b]">확인 필요 {board.summary.disclosureCheckCount}건</span>
            </p>
            <p className="mt-1.5 break-words text-[11px] font-semibold leading-snug text-[#64748b]">고지 문항별 판정은 아래 칩 참고</p>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-3" data-testid="dm-top-confirm">
            <p className="text-[11.5px] font-bold text-[#64748b]">필수 확인</p>
            <p className="mt-1 flex items-baseline gap-x-1">
              <strong className="text-[20px] font-black leading-none tracking-[-0.01em] text-[#0e1e3a] sm:text-[22px]" data-testid="dm-pending-count">
                {gate.pendingCount}
              </strong>
              <span className="text-[13px] font-bold text-[#334155]">건 남음</span>
            </p>
            <p className="mt-1.5 break-words text-[11px] font-semibold leading-snug text-[#64748b]">
              총 {gate.totalBlocking}건 중 확인 {gate.confirmedCount}건
            </p>
          </div>
        </div>

        <div className="mt-2 flex min-w-0 flex-wrap gap-1.5" data-testid="dm-questions">
          {board.summary.questions.map((q) => (
            <span
              key={q.id}
              data-testid={`dm-question-${q.id}`}
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-bold ${
                q.status === 'need'
                  ? 'border-[#fecdd3] bg-[#fff1f2] text-[#be123c]'
                  : q.status === 'check'
                    ? 'border-[#fde68a] bg-[#fffbeb] text-[#92400e]'
                    : 'border-[#e2e8f0] bg-[#f8fafc] text-[#475569]'
              }`}
            >
              {q.title} · {q.statusLabel}
              {q.status !== 'none' ? ` ${q.needCount + q.checkCount}` : ''}
            </span>
          ))}
        </div>

        {/* 건강체·간편(3.x.5) 검토 후보 + 진행 바 */}
        <div
          className="mt-3 flex min-w-0 flex-col gap-2.5 rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] px-3.5 py-3 sm:flex-row sm:items-center sm:gap-4"
          data-testid="dm-top-review"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="text-[13px] font-extrabold text-[#0e1e3a]">건강체·간편(3.x.5) 검토 후보</h4>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-black text-white ${
                  rc.badge === '검토 후보' ? 'bg-[#2272eb]' : rc.badge === '확인 필요' ? 'bg-[#d97706]' : 'bg-[#64748b]'
                }`}
                data-testid="dm-review-badge"
              >
                {rc.badge}
              </span>
              <span className="text-[11.5px] font-bold text-[#64748b]">확정 아님</span>
            </div>
            <p className="mt-1 break-words text-[16px] font-black leading-snug text-[#0e1e3a]" data-testid="dm-review-grade">
              {rc.gradeLabel}
            </p>
            <p className="break-words text-[12.5px] font-bold text-[#1957c2]" data-testid="dm-review-plan">
              {rc.planLabel}
            </p>
            <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
              {rc.reasons.map((r) => (
                <li key={r} className="flex items-start gap-1 text-[11.5px] leading-snug text-[#334155]">
                  <Check className="mt-0.5 h-3 w-3 shrink-0 text-[#1d6fe2]" aria-hidden="true" />
                  <span className="min-w-0 break-words">{r}</span>
                </li>
              ))}
            </ul>
            <p className="mt-1.5 flex items-start gap-1 text-[11.5px] leading-snug text-[#92400e]" data-testid="dm-review-caution">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>확정 아님 · {rc.caution}.</span>
            </p>
          </div>
          <div className="w-full min-w-0 shrink-0 sm:w-44">
            <div className="flex items-baseline justify-between gap-2 text-[11.5px] font-bold text-[#475569]">
              <span>확인 진행</span>
              <span data-testid="dm-progress-label">
                {gate.confirmedCount}/{gate.totalBlocking}
              </span>
            </div>
            <div
              className="mt-1 h-2 w-full overflow-hidden rounded-full bg-[#dbe6f5]"
              role="progressbar"
              aria-label="필수 확인 진행률"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <div
                className={`h-full rounded-full transition-all ${gate.blocked ? 'bg-[#2272eb]' : 'bg-[#059669]'}`}
                style={{ width: `${progress}%` }}
              />
            </div>
            <p className="mt-1 text-[11px] font-semibold text-[#64748b]">
              {gate.blocked ? `확인 필요 ${gate.pendingCount}건 · 체크하면 바로 열림` : '전송 잠금 해제됨'}
            </p>
          </div>
        </div>

        <p className="mt-2.5 text-[11.5px] leading-snug text-[#64748b]">
          진료내역 원본만으로 정리했습니다. 원본에 없는 부상병·수술코드·검사수치는 추정하지 않고 ‘자료 없음’으로 표시합니다.
        </p>
        <p className="mt-1 text-[11.5px] leading-snug text-[#92400e]" data-testid="dm-payout-only-hint">
          ※ {CREDIT4U_ONLY_NOTICE}
        </p>

      {/* ── 보기 전환: 질환 카드(추천) / 전체 진료표(FC용) ── */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h4 className="text-[15px] font-extrabold text-[#0e1e3a]" data-testid="dm-section-title">
            {view === 'cards' ? '질환별 묶음' : '전체 진료표'}
          </h4>
          <span className="text-[12px] font-semibold text-[#64748b]">
            {view === 'cards'
              ? `상위 ${Math.min(6, filteredCards.length)}개 질환 · 카드를 누르면 처치·약·금액 상세가 펼쳐집니다`
              : `${tableRows.length}건 · 12열 표 · 열 제목을 누르면 정렬 · 빈칸은 — (원본에 없는 값)`}
          </span>
        </div>
        <div
          role="tablist"
          aria-label="보기 방식"
          className="flex shrink-0 rounded-xl bg-[#eef3fa] p-1"
          data-testid="dm-view-switch"
        >
          <button
            type="button"
            role="tab"
            aria-selected={view === 'cards'}
            onClick={() => setView('cards')}
            data-testid="dm-view-cards"
            className={`min-h-9 rounded-lg px-3 text-[12.5px] font-extrabold ${
              view === 'cards' ? 'bg-white text-[#0e1e3a] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'
            }`}
          >
            질환 카드 (추천)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'table'}
            onClick={() => setView('table')}
            data-testid="dm-view-table"
            className={`min-h-9 rounded-lg px-3 text-[12.5px] font-extrabold ${
              view === 'table' ? 'bg-white text-[#0e1e3a] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'
            }`}
          >
            전체 진료표 (FC용)
          </button>
        </div>
      </div>

      {/* ── 질환 카드 보기 ── */}
      {view === 'cards' ? (
        <section aria-labelledby="dm-cards-title" data-testid="dm-cards" className="min-w-0">
          <h4 id="dm-cards-title" className="sr-only">
            질환별 카드
          </h4>
          {board.cards.length === 0 ? (
            <p className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[13px] leading-relaxed text-[#64748b]">
              조회된 진료기록이 없습니다. 아래 ‘조회가 안 되거나 빠진 기록이 있을 때’에서 0원 PDF 업로드나 문답으로 상담을 이어갈 수 있습니다.
            </p>
          ) : filteredCards.length === 0 ? (
            <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[13px] text-[#64748b]">
              <p>선택한 조건에 맞는 진료기록이 없습니다.</p>
              <button
                type="button"
                onClick={resetFilter}
                data-testid="dm-filter-reset-empty"
                className="mt-2 inline-flex min-h-9 items-center rounded-lg border border-[#cfe3ff] bg-[#f5f9ff] px-3 text-[12px] font-extrabold text-[#1957c2]"
              >
                필터 초기화
              </button>
            </div>
          ) : (
            <>
              <div className="columns-1 gap-3 lg:columns-2">
                {visibleCards.map((c) => {
                  // 2026-12-28: '상병 정보 없음' 자동 펼침·자료 없음 줄 도배 제거 — 모든 카드 기본 접힘
                  const expanded = expandedCards[c.id] === true
                  return (
                    <div key={c.id} className="mb-3 break-inside-avoid">
                      <DiseaseCard
                        card={c}
                        expanded={expanded}
                        showAllVisits={showAllVisitsByCard[c.id] === true}
                        onToggle={() => toggleCard(c.id, expanded)}
                        onToggleVisits={() => toggleVisits(c.id)}
                        payout={payoutMatch.cards[c.id]}
                        visitPayouts={payoutMatch.visits}
                      />
                    </div>
                  )
                })}
              </div>
              {filteredCards.length > 6 ? (
                <div className="mt-3 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setShowAllCards((v) => !v)}
                    data-testid="dm-cards-more"
                    className="min-h-10 rounded-full border border-[#cfe3ff] bg-white px-4 text-[12.5px] font-extrabold text-[#1957c2] hover:bg-[#f5f9ff]"
                  >
                    {showAllCards ? '질환 카드 접기 ▲' : `전체 ${filteredCards.length}개 질환 보기 (${filteredCards.length - 6}개 더) →`}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </section>
      ) : (
        /* ── 전체 진료표 보기(FC용) ── */
        <section aria-labelledby="dm-table-title" data-testid="dm-table" className="min-w-0 max-w-full">
          <h4 id="dm-table-title" className="sr-only">
            전체 진료표 (FC용)
          </h4>
          <div className="min-w-0 max-w-full overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white" data-testid="dm-table-wrap">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-[#eef2f7] px-3 py-2.5">
              <p className="min-w-0 text-[12px] font-semibold text-[#64748b]">
                표시 {tableRows.length}건 · 진료일 최신순 기본 · 누르면 정렬 방향이 바뀝니다
              </p>
              <button
                type="button"
                onClick={downloadCsv}
                data-testid="dm-table-csv"
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[#cfe3ff] bg-[#f5f9ff] px-3 text-[12px] font-extrabold text-[#1957c2] hover:bg-[#e8f3ff]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                CSV 다운로드
              </button>
            </div>
            {csvNote ? (
              <p role="status" className="border-b border-[#eef2f7] px-3 py-1.5 text-[12px] font-semibold text-[#065f46]" data-testid="dm-csv-note">
                {csvNote}
              </p>
            ) : null}
            <div className="w-full max-w-full overflow-x-auto" data-testid="dm-table-scroll">
              <table className="w-full min-w-[1080px] border-collapse text-left text-[12px] text-[#334155]">
                <caption className="sr-only">전체 진료표 — 진료일·병원·진료과·구분·병명·처치/수술·처방일수·총진료비·본인부담금·공단부담금·고지상태·실손지급</caption>
                <thead>
                  <tr className="bg-[#f8fafc] text-[11.5px] font-bold text-[#475569]">
                    {TABLE_COLUMNS.map((col) => {
                      const active = sortKey === col.key
                      return (
                        <th
                          key={col.key}
                          scope="col"
                          aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                          className={`whitespace-nowrap border-b border-[#e2e8f0] px-2.5 py-2 font-bold ${
                            col.align === 'right' ? 'text-right' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSort(col.key)}
                            data-testid={`dm-sort-${col.key}`}
                            className={`inline-flex items-center gap-0.5 text-[11.5px] font-bold hover:text-[#1b64da] ${
                              active ? 'text-[#1b64da]' : ''
                            } ${col.align === 'right' ? 'flex-row-reverse' : ''}`}
                          >
                            {col.label}
                            <span aria-hidden="true">{active ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}</span>
                          </button>
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {tableRows.map((r) => (
                    <tr key={r.key} className="border-b border-[#f1f5f9] align-top last:border-b-0 hover:bg-[#f8fbff]" data-testid="dm-table-row">
                      <td className="whitespace-nowrap px-2.5 py-2 font-bold text-[#0e1e3a]">
                        {r.date ? r.dateLabel : '날짜 확인 필요'}
                      </td>
                      <td className="min-w-[100px] break-words px-2.5 py-2 font-semibold text-[#0e1e3a]">{r.hospital}</td>
                      <td className="whitespace-nowrap px-2.5 py-2">
                        {r.department ? <span>{r.department}</span> : <span className="text-[#94a3b8]">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2">
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${kindTone(r.kind)}`}>{r.kind}</span>
                      </td>
                      <td className="min-w-[105px] break-words px-2.5 py-2 font-bold text-[#0e1e3a]">
                        {r.disease}
                        {r.code ? <span className="block text-[11px] font-semibold text-[#64748b]">{r.code}</span> : null}
                      </td>
                      <td className="min-w-[105px] break-words px-2.5 py-2">
                        {r.proceduresText ? r.proceduresText : <span className="text-[#94a3b8]">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                        {r.medicationDays !== null ? `${r.medicationDays}일` : <span className="text-[#94a3b8]">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                        {r.total !== null ? won(r.total) : <span className="text-[#94a3b8]">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right font-bold tabular-nums text-[#1b64da]">
                        {r.hasCost ? won(r.deductible) : <span className="font-semibold text-[#94a3b8]">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                        {r.publicCharge !== null ? won(r.publicCharge) : <span className="text-[#94a3b8]">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2">
                        {r.disclosureStatus === '고지 후보' ? (
                          <span className="rounded-full bg-[#ede9fe] px-2 py-0.5 text-[11px] font-bold text-[#5b21b6]">
                            고지 후보
                            {r.disclosureLabel !== '—' ? ` · ${r.disclosureLabel}` : ''}
                          </span>
                        ) : (
                          <span className="text-[#94a3b8]">—</span>
                        )}
                      </td>
                      <td className="min-w-[150px] max-w-[200px] whitespace-normal px-2.5 py-2 align-top" data-testid="dm-table-payout">
                        {r.payoutStatus === 'not_checked' ? (
                          <span className="inline-block rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[11px] font-bold text-[#475569]">
                            {r.payoutLabel}
                          </span>
                        ) : (
                          <span
                            className={`inline-block whitespace-normal break-words rounded-full px-2 py-0.5 text-[11px] font-bold leading-snug ${
                              r.payoutStatus === 'paid'
                                ? r.payoutLabel.includes('근처 날짜 매칭')
                                  ? 'bg-[#fef3c7] text-[#92400e]'
                                  : 'bg-[#d1fae5] text-[#065f46]'
                                : 'bg-[#fee2e2] text-[#991b1b]'
                            }`}
                          >
                            {r.payoutStatus === 'paid'
                              ? r.payoutLabel.includes('근처 날짜 매칭')
                                ? `⚠️ ${r.payoutLabel}`
                                : `✅ ${r.payoutLabel}`
                              : `🔍 ${r.payoutLabel}`}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {tableRows.length === 0 ? (
                <p className="px-3 py-8 text-center text-[12.5px] text-[#64748b]">표시할 진료기록이 없습니다.</p>
              ) : null}
            </div>
            <p className="px-3 py-2 text-[11px] font-semibold text-[#64748b]">※ — 는 원본에 없는 값입니다(추정하지 않음). 실손지급은 실손형 보장 지급내역만 대조한 결과입니다(정액형 별도 확인).</p>
          </div>
        </section>
      )}

      {/* ── 하단: 인라인 확인 질문 + 액션 바 + 원본 + 조회 실패 대안 ── */}
      <section
        className="min-w-0 rounded-[20px] border border-[#dbe6f5] bg-white p-4 sm:p-5"
        aria-labelledby="dm-confirm-title"
        data-testid="dm-confirm"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#e8f3ff]">
            <ListChecks className="h-4 w-4 text-[#1d6fe2]" aria-hidden="true" />
          </span>
          <h4 id="dm-confirm-title" className="text-[15px] font-extrabold text-[#0e1e3a]">
            확인 질문
          </h4>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-black ${
              gate.blocked ? 'bg-[#fef3c7] text-[#92400e]' : 'bg-[#d1fae5] text-[#065f46]'
            }`}
            data-testid="dm-pending-pill"
          >
            {gate.blocked ? `남은 확인 ${gate.pendingCount}건` : '확인 완료'}
          </span>
          <span className="text-[12px] text-[#64748b]">고지에 영향 주는 항목만 체크하면 전송이 바로 열립니다.</span>
        </div>

        <p
          role="status"
          data-testid="dm-gate-banner"
          className={`mt-2.5 rounded-xl border px-3 py-2 text-[12.5px] font-semibold leading-snug ${
            gate.blocked ? 'border-[#fcd34d] bg-[#fffbeb] text-[#92400e]' : 'border-[#6ee7b7] bg-[#ecfdf5] text-[#065f46]'
          }`}
        >
          {gate.blocked
            ? `고지에 영향 주는 미확인 항목 ${gate.pendingCount}건이 있어 카톡 요약·확인값 복사를 잠갔습니다. 아래 항목을 체크하면 바로 열립니다.`
            : '필수 확인을 마쳤습니다 — 카톡 3줄 요약과 확인값 복사가 열렸습니다.'}
        </p>

        <ul id="dm-confirm-list" className="mt-2.5 grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
          {board.confirmItems.map((item) => {
            const on = checks[item.id] === true
            return (
              <li key={item.id} className="min-w-0">
                <label
                  className={`flex min-h-12 cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 ${
                    on ? 'border-[#93c5fd] bg-[#eff6ff]' : 'border-[#e2e8f0] bg-[#f8fafc] hover:border-[#93c5fd]'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-5 w-5 shrink-0 accent-[#2272eb]"
                    checked={on}
                    onChange={() => toggle(item.id)}
                    data-testid={`dm-confirm-${item.id}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[13px] font-bold leading-snug text-[#0e1e3a]">{item.label}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                          item.affectsDisclosure ? 'bg-[#fef3c7] text-[#92400e]' : 'bg-[#f1f5f9] text-[#475569]'
                        }`}
                      >
                        {item.affectsDisclosure ? '고지 영향 · 차단' : '참고 · 차단 아님'}
                      </span>
                      <span className="min-w-0 break-words text-[11.5px] leading-snug text-[#64748b]">{item.reason}</span>
                    </span>
                  </span>
                </label>
              </li>
            )
          })}
        </ul>

        {/* 액션 바 */}
        <div
          className="mt-3 flex min-w-0 flex-col gap-2 rounded-2xl border border-[#dbe6f5] bg-[#f8fbff] p-3 sm:flex-row sm:flex-wrap sm:items-center"
          data-testid="dm-action-bar"
        >
          <button
            type="button"
            onClick={copyKakao}
            disabled={gate.blocked}
            data-testid="dm-copy-kakao"
            className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-4 py-2 text-[13px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.24)] hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[#cbd5e1] disabled:text-[#64748b] disabled:shadow-none sm:w-auto"
          >
            {gate.blocked ? (
              <Lock className="h-4 w-4" aria-hidden="true" />
            ) : kakaoCopied ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            {kakaoCopied ? '복사됨!' : '카톡 3줄 요약 복사'}
          </button>
          <button
            type="button"
            onClick={copyHandoff}
            disabled={gate.blocked}
            data-testid="dm-copy-handoff"
            className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-[#cfe3ff] bg-white px-4 py-2 text-[13px] font-bold text-[#1957c2] hover:border-[#2272eb] disabled:cursor-not-allowed disabled:border-[#e2e8f0] disabled:bg-[#f1f5f9] disabled:text-[#94a3b8] sm:w-auto"
          >
            {gate.blocked ? (
              <Lock className="h-4 w-4" aria-hidden="true" />
            ) : handoffCopied ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            {handoffCopied ? '복사됨!' : '확인값 복사 (2단계 인계)'}
          </button>
          {onOpenClaimFinder ? (
            <button
              type="button"
              onClick={onOpenClaimFinder}
              data-testid="dm-open-claim-finder"
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-[#0e1e3a] bg-white px-4 py-2 text-[13px] font-extrabold text-[#0e1e3a] hover:bg-[#f8fafc] sm:ml-auto sm:w-auto"
            >
              ① 보험금 발굴·청구 검토
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {gate.blocked ? (
          <p className="mt-1.5 text-[11.5px] font-semibold text-[#92400e]" data-testid="dm-gate-note">
            미확인 {gate.pendingCount}건(고지 영향)을 확인하면 두 복사 버튼이 바로 열립니다. 참고 항목은 차단하지 않습니다.
          </p>
        ) : null}
        {copyNote ? (
          <p role="status" className="mt-1.5 text-[12px] font-semibold text-[#065f46]" data-testid="dm-copy-note">
            {copyNote}
          </p>
        ) : null}

        <div className="mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3">
          <p className="text-[11.5px] font-bold text-[#475569]">카톡 3줄 요약 미리보기 — 병명·약명·민감 진료내용 제외</p>
          <ol className="mt-1 space-y-0.5 text-[12.5px] leading-snug text-[#334155]" data-testid="dm-kakao-preview">
            {kakao.lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
        </div>

        <details className="mt-2 rounded-xl border border-[#e2e8f0] px-3" data-testid="dm-source">
          <summary className="flex min-h-11 cursor-pointer items-center gap-1.5 text-[13px] font-bold text-[#334155]">
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
            원본 펼치기 — 고지 문항별 근거 · 원본 자료
          </summary>
          <div className="space-y-2 pb-2">
            {board.summary.questions.map((q) => (
              <div key={q.id}>
                <p className="text-[12.5px] font-bold text-[#0e1e3a]">
                  {q.title} · {q.statusLabel}
                  {q.hits.length ? ` (${q.hits.length}건)` : ''}
                </p>
                {q.hits.length ? (
                  <ul className="mt-0.5 space-y-0.5">
                    {q.hits.map((h) => (
                      <li key={h.key} className="break-words text-[12px] leading-snug text-[#475569]">
                        {h.date ? fmtYmd(h.date) : '날짜 미확인'} · {h.hospital} · {h.disease} — {h.reason}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-[#64748b]">걸린 기록 없음</p>
                )}
              </div>
            ))}
            {rawText ? (
              <details>
                <summary className="min-h-9 cursor-pointer text-[12.5px] font-bold text-[#334155]">원본 JSON 펼치기</summary>
                <pre className="mt-1 max-h-80 overflow-auto rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2 text-[11.5px] leading-5 text-[#334155]">
                  {rawText}
                </pre>
              </details>
            ) : null}
          </div>
        </details>

        <div className="mt-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3" data-testid="dm-fallback">
          <p className="text-[12.5px] font-extrabold text-[#0e1e3a]">조회가 안 되거나 빠진 기록이 있을 때</p>
          <ul className="mt-1.5 space-y-2 text-[12px] leading-snug text-[#334155]">
            {board.fallback.map((f) => (
              <li key={f.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 flex-1">
                  <b className="text-[#0e1e3a]">{f.title}</b> — {f.description}
                </span>
                {f.id === 'pdf' && onOpenUploadFallback ? (
                  <button
                    type="button"
                    onClick={onOpenUploadFallback}
                    data-testid="dm-open-upload"
                    className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[12px] font-bold text-[#0e1e3a]"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    업로드로 이동
                  </button>
                ) : null}
                {f.id === 'qa' ? (
                  <button
                    type="button"
                    onClick={scrollToConfirm}
                    data-testid="dm-open-qa"
                    className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 text-[12px] font-bold text-[#0e1e3a]"
                  >
                    확인 질문으로 이동
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </section>

          <p className="px-1 text-[11.5px] leading-snug text-[#64748b]" data-testid="dm-disclaimer">
            {board.disclaimer}
          </p>
      </details>

      {/* ── 💬 FC 바로 읽기 시트 — 병원 줄 탭 → 증상 추정·질문·종수술비 참고·보험료 예시 ── */}
      {fcScript ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0e1e3a]/45 sm:items-center"
          data-testid="dm-fc-script"
          role="dialog"
          aria-modal="true"
          aria-label="FC 바로 읽기"
          onClick={(e) => {
            if (e.target === e.currentTarget) setFcScript(null)
          }}
        >
          <div className="max-h-[92vh] w-full max-w-[520px] overflow-y-auto rounded-t-[24px] bg-white p-4 shadow-2xl sm:rounded-[24px]">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="flex items-center gap-1.5 text-[16px] font-black text-[#0e1e3a]">
                  <MessageCircle className="h-4 w-4 text-[#2272eb]" aria-hidden="true" />
                  FC 바로 읽기
                </h3>
                <p className="mt-0.5 break-words text-[12px] font-semibold text-[#64748b]">
                  {fcScript.target.shortDate} · {fcScript.target.hospital}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="rounded-full bg-[#ffe4e6] px-2.5 py-1 text-[11px] font-extrabold text-[#be123c]">{fcScript.target.badge}</span>
                <button
                  type="button"
                  onClick={() => setFcScript(null)}
                  data-testid="dm-fc-close"
                  aria-label="FC 바로 읽기 닫기"
                  className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-[#cbd5e1] bg-white text-[#475569] hover:bg-[#f1f5f9]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="mt-3 rounded-2xl border border-[#dbe6f5] bg-[#f5f9ff] p-3.5">
              <p className="text-[11.5px] font-bold text-[#64748b]">증상 추정</p>
              <p className="mt-0.5 text-[13.5px] font-extrabold text-[#0e1e3a]" data-testid="dm-fc-symptoms">
                {fcScript.script.symptoms}
              </p>
              <p
                className="mt-2 rounded-xl bg-white px-3 py-2.5 text-[14px] font-extrabold leading-snug text-[#0e1e3a]"
                data-testid="dm-fc-question"
              >
                “{fcScript.script.question}”
              </p>
              <p className="mt-1.5 text-[11.5px] font-semibold leading-snug text-[#64748b]">{fcScript.script.followup}</p>
            </div>

            {fcScript.script.surgeryRef ? (
              <div
                className="mt-2 flex min-w-0 flex-wrap items-center gap-2 rounded-2xl border border-[#fde68a] bg-[#fffbeb] px-3.5 py-3"
                data-testid="dm-fc-surgery"
              >
                <span className="rounded-full bg-[#fef3c7] px-2 py-0.5 text-[11px] font-black text-[#92400e]">수술 참고</span>
                <p className="min-w-0 text-[13px] font-extrabold leading-snug text-[#92400e]">{fcScript.script.surgeryRef}</p>
              </div>
            ) : null}

            <div className="mt-2 rounded-2xl border border-[#dbe6f5] bg-white p-3.5">
              <p className="text-[11.5px] font-bold text-[#64748b]">추천 설계 · 보험료 예시</p>
              <label className="mt-1.5 block text-[11.5px] font-bold text-[#475569]">
                추천 설계
                <input
                  type="text"
                  value={fcScript.plan}
                  onChange={(e) => patchFcScript({ plan: e.target.value })}
                  data-testid="dm-fc-plan"
                  className="mt-1 block min-h-11 w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                />
              </label>
              <label className="mt-2 block text-[11.5px] font-bold text-[#475569]">
                월 보험료 예시 (원)
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={10000}
                  value={fcScript.premium}
                  onChange={(e) => patchFcScript({ premium: Math.max(0, Number(e.target.value) || 0) })}
                  data-testid="dm-fc-premium"
                  className="mt-1 block min-h-11 w-full rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold tabular-nums text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                />
              </label>
              <p
                className="mt-2.5 rounded-xl bg-[#eef6ff] px-3 py-2.5 text-[14px] font-extrabold leading-snug text-[#0e1e3a]"
                data-testid="dm-fc-quote"
              >
                {fcQuote}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={copyFcQuote}
                  data-testid="dm-fc-copy"
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[#cfe3ff] bg-[#f5f9ff] px-3.5 text-[12.5px] font-extrabold text-[#1957c2] hover:bg-[#e8f3ff]"
                >
                  {fcCopied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
                  {fcCopied ? '복사됨!' : '문구 복사'}
                </button>
                <span className="text-[11px] font-semibold text-[#64748b]" data-testid="dm-fc-saved">
                  이 기기에만 저장돼요
                </span>
              </div>
            </div>

            <p
              className="mt-2 inline-flex rounded-full bg-[#fff1f2] px-2.5 py-1 text-[10.5px] font-bold text-[#be123c]"
              data-testid="dm-fc-safety"
            >
              {fcScript.script.safety}
            </p>
          </div>
        </div>
      ) : null}
    </section>
  )
}
