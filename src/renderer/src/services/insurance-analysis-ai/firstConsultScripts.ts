import type { CoverageCategory, CoverageGap, GapSeverity } from './insuranceAnalysisAiService'

/**
 * 첫 상담 증권분석 — 공백 담보마다 고객에게 바로 던지는 3종 카드(순수 함수).
 *
 *  1) 🔥 강력한 화법   — 직설적·위기감 환기
 *  2) 💬 부드러운 화법 — 공감형·부담 낮게
 *  3) ⚠️ 위험 시나리오 — "이 보장이 없으면 심각해지는 상황" + 권장 보완 방향
 *
 * AI(insurance-analysis 엣지함수)가 gaps[].scripts 를 돌려주면 그 문장을 쓰고,
 * 아직 돌려주지 않아도(엣지함수 재배포 전·구버전 응답·일부 필드 누락) 카테고리별
 * 기본 템플릿으로 항상 카드가 떠야 한다. 그래서 여기는 렌더러·서버 어디서나
 * 돌아가는 순수 함수만 둔다 (2026-12-24 대표 지시).
 */

export interface ConsultScripts {
  /** 큰 제목 — "이 보장이 없으면 심각해지는 상황" 카드 머리글 (25자 내외) */
  headline: string
  /** 🔥 강력한 화법 — 직설적·위기감 환기 */
  strong: string
  /** 💬 부드러운 화법 — 공감형·부담 낮게 */
  soft: string
  /** ⚠️ 고객에게 화면으로 보여 줄 실제 치료·간병·소득 공백 시나리오 */
  scenario: string
  /** 권장 보완 방향 (담보·대략 가입금액 방향) */
  action: string
}

export interface ConsultTemplate extends ConsultScripts {
  key: string
  label: string
  pattern: RegExp
}

export interface FirstConsultCard extends ConsultScripts {
  id: string
  title: string
  severity: GapSeverity
  categoryKey: string
  categoryLabel: string
  /** AI 가 쓴 화법을 하나라도 썼으면 'ai', 템플릿만으로 만들었으면 'template' */
  source: 'ai' | 'template'
  /** AI 가 준 공백 이유·제안 (있으면 카드에 함께 표시) */
  why: string
  suggestion: string
}

export const CONSULT_LABELS = {
  strong: '강력한 화법',
  soft: '부드러운 화법',
  scenario: '이 보장이 없으면 심각해지는 상황'
} as const

/** 카테고리별 기본 템플릿 — 위에서부터 먼저 맞는 것이 선택된다(우선순위 순). */
export const FIRST_CONSULT_TEMPLATES: ConsultTemplate[] = [
  {
    key: 'cancer',
    label: '암',
    pattern: /암/,
    headline: '암 진단, 1년치 월급이 사라진다',
    strong:
      '암은 걸리는 순간보다 치료하는 3~5년이 더 무섭습니다. 지금 암 진단비가 비어 있다면 치료비는 통장에서 나가고 소득은 끊기죠. 다른 건 몰라도 암 진단비만큼은 먼저 채워 두셔야 합니다.',
    soft:
      '암 가족력 있으시면 한 번쯤 마음이 무거우셨을 것 같아요. 진단비가 넉넉하면 치료에만 집중하실 수 있어서요. 부족한 부분만 가볍게 채워 드릴까요?',
    scenario:
      '암 진단을 받으면 최소 1년은 일을 멈추게 됩니다. 항암·표적·면역 치료와 로봇수술 같은 비급여 치료비가 수천만 원씩 나가고, 그동안 월급은 끊깁니다. 진단비가 3천만 원이라면 치료비만으로도 이미 바닥나고, 생활비와 대출 이자는 고스란히 빚이 됩니다.',
    action: '암 진단비 5천만~1억 원 이상 · 갑상선암·유방암·폐암도 같은 한도로 맞추고, 암 수술비·항암치료비를 함께 얹는 방향.'
  },
  {
    key: 'brain',
    label: '뇌혈관',
    pattern: /뇌/,
    headline: '뇌졸중, 하루아침에 일상이 멈춘다',
    strong:
      '뇌졸중·뇌출혈은 하루아침에 일상을 멈춥니다. 뇌혈관 진단비가 없으면 재활 1년 내내 들어가는 돈을 고스란히 본인이 감당하셔야 합니다.',
    soft:
      '요즘 뇌 건강 얘기 많이들 하시잖아요. 혹시 모를 상황에 대비해 뇌혈관 쪽은 조금 더 든든하게 해 두시면 어떨까 싶어서요.',
    scenario:
      '뇌졸중으로 쓰러지면 응급수술과 재활치료에 수천만 원이 들고, 최소 6개월에서 1년 이상 일을 쉬게 됩니다. 진단비가 없다면 재활을 중간에 멈추거나 가족에게 생계 부담이 넘어갑니다.',
    action: '뇌혈관 진단비 2천만~5천만 원 이상, 뇌졸중·뇌출혈 후유장해까지 함께 보장하는 방향.'
  },
  {
    key: 'heart',
    label: '심장',
    pattern: /심근|심장|허혈|협심|심혈|부정맥|대동맥/,
    headline: '심근경색, 퇴원이 끝이 아니다',
    strong:
      '심근경색은 살아 나와도 끝이 아닙니다. 심장 진단비와 치료비가 비어 있으면 퇴원 후 5년의 약값과 재검사비를 다 본인이 냅니다.',
    soft:
      '심장은 평소엔 조용하다가 한 번 오면 크게 오더라고요. 가족력 있으시면 조금 더 챙겨 두시면 좋을 것 같아요.',
    scenario:
      '갑자기 심근경색으로 응급실에 실려 가면 스텐트 시술과 중환자실 치료비로 한 번에 수백만~수천만 원이 나옵니다. 이후에도 평생 약을 먹고 정기 검사를 받아야 해서 일과 소득이 함께 흔들립니다.',
    action: '심근경색·협심증 등 허혈성 심장질환 진단비 2천만~3천만 원 이상을 우선 채우는 방향.'
  },
  {
    key: 'death',
    label: '사망',
    pattern: /사망|종신|정기보험|정기 /,
    headline: '가장의 빈자리, 생활비는 누가 내나',
    strong:
      '가장으로서 사망보장이 0원이라는 건, 지금 가족의 생활비가 내가 살아 있을 때만 보장된다는 뜻입니다.',
    soft:
      '가족 걱정을 많이 하시는 분이라서요. 혹시 몰라 최소한의 사망보장만이라도 남겨 두시면 마음이 놓이실 것 같아요.',
    scenario:
      '가장이 갑자기 세상을 떠나면 남은 가족은 대출 상환·생활비·교육비를 한꺼번에 떠안습니다. 사망보장이 없으면 가족은 집을 처분하거나 아이 공부를 접어야 할 수도 있습니다.',
    action: '정기·종신보험으로 가족 생활비의 5~10년치에 해당하는 사망보장을 먼저 두는 방향.'
  },
  {
    key: 'caregiving',
    label: '간병',
    pattern: /간병|간호|요양|치매/,
    headline: '병원비는 실손이 주지만 간병비는 아무도 안 준다',
    strong:
      '병원비는 실손이 받아 주지만 간병비는 아무도 안 내 줍니다. 간병인 보험 없이 누워 계시면 하루 10만~20만 원이 그대로 고객님 통장에서 빠져나갑니다.',
    soft:
      '오래 간병을 생각하면 가족이 일을 그만둬야 할까 봐 걱정되시잖아요. 간병인 보험이 있으면 간병인을 부를 수 있어서 부담이 훨씬 줄어요.',
    scenario:
      '한 달 넘게 입원·재활을 하게 되면 간병인 비용이 월 300만~600만 원 나옵니다. 가족이 간병하겠다고 나서면 누군가는 일을 그만둬야 하고, 결국 소득과 생계가 함께 무너집니다.',
    action: '간병인(간호·간병통합서비스) 사용일당과 1인실 입원일당 등 간병 보장을 먼저 설계하는 방향.'
  },
  {
    key: 'disability',
    label: '후유장해',
    pattern: /후유장해|장해|장기요양/,
    headline: '장해가 남으면 평생 소득이 깎인다',
    strong:
      '후유장해는 죽지도 못하고 물어볼 곳도 없는 보장입니다. 장해가 남으면 그 뒤로 평생 일을 덜 하게 되고, 부족한 소득은 아무도 채워 주지 않습니다.',
    soft:
      '사고나 병이 지나간 뒤에 남는 장해까지 생각하면 좀 겁이 나시죠. 최소한 장해가 남았을 때의 보장만이라도 챙겨 둘까요?',
    scenario:
      '교통사고나 뇌졸중이 지나가고 장해가 남으면 1년 넘게 재활해야 하고, 원래 하던 일을 할 수 없게 됩니다. 장해보장이 없으면 그 뒤 10년 이상의 소득 공백을 가족이 메워야 합니다.',
    action: '후유장해 보장 5천만~1억 원 이상(3~100% 장해지급률 기준)을 진단비 담보에 함께 붙이는 방향.'
  },
  {
    key: 'inpatient',
    label: '입원',
    pattern: /입원|중환자실|상급병실/,
    headline: '입원할 때 하루 수십만 원, 누가 내나',
    strong:
      '입원하면 하루 수십만 원씩 빠지는 돈, 지금 입원일당으로는 감당이 안 됩니다. 병원에 누워 있는 동안 통장도 같이 나빠지게 두실 건가요?',
    soft:
      '병원 규모가 커지면 입원비도 같이 올라서요. 입원 쪽 보장을 조금 더 얹어 두시면 안심이 될 것 같아요.',
    scenario:
      '중환자실이나 2인실 이상 입원이 길어지면 하루 병원비가 수십만 원에서 백만 원을 넘어갑니다. 입원일당이 없으면 실손이 받아 주지 않는 차액과 간병비를 매일 현금으로 내야 합니다.',
    action: '질병·상해 입원일당을 1~5만 원 이상으로, 중환자실·상급병실 차액을 메우는 방향.'
  },
  {
    key: 'surgery',
    label: '수술',
    pattern: /수술/,
    headline: '수술비는 한 번으로 끝나지 않는다',
    strong:
      '수술비는 한 번 쓰고 끝이 아니라 수술 종류마다 계속 나갑니다. 수술 보장이 비어 있으면 수술할 때마다 통장이 열립니다.',
    soft:
      '작은 수술도 막상 받게 되면 생각보다 비용이 들어가더라고요. 수술비 담보를 가볍게 추가해 둘까요?',
    scenario:
      '관절·디스크·백내장·담석 같은 수술은 한 번에 수백만 원이 나오고, 재수술이거나 양쪽을 수술하면 배로 늘어납니다. 수술비 보장이 없으면 비급여 수술비를 전액 자기 돈으로 내야 합니다.',
    action: '질병·상해 수술비를 1회당 100만~300만 원 이상으로, 수술 종류별(암·심장·관절)로 나누어 설계하는 방향.'
  },
  {
    key: 'silson',
    label: '실손',
    pattern: /실손|실비|실비의료/,
    headline: '실손이 없으면 병원비 전액이 내 돈',
    strong:
      '실손보험이 없으면 작은 병원 한 번에도 진료비 전액이 고스란히 내 돈입니다. 지금 실비가 비어 있다면 가장 먼저 채워야 할 보장입니다.',
    soft:
      '부담 없이 매일 쓰는 보장이 실손이에요. 지금 빠져 있다면 아주 저렴하게라도 꼭 챙겨 두시는 게 좋아요.',
    scenario:
      '감기·검사·도수치료 같은 진료를 한 번 받을 때마다 진료비 전액을 본인이 냅니다. 크게 다쳐 입원하면 하루 수십만 원씩 나가는 병원비를 아무 보장 없이 감당해야 합니다.',
    action: '4세대 실손의료비(질병·상해 입원·통원 + 특약)를 기본으로 먼저 가입하는 방향.'
  },
  {
    key: 'liability',
    label: '배상책임',
    pattern: /배상|일배책|일상생활/,
    headline: '한순간의 실수, 합의금이 내 몫으로',
    strong:
      '바닥이 미끄러워 지나가던 분이 다치면, 배상책임이 없을 때 합의금 수천만 원을 고객님 통장에서 내셔야 합니다.',
    soft:
      '아이가 실수로 남의 물건을 망가뜨리거나 길에서 누가 다칠까 봐 걱정되시죠. 일상생활 배상책임은 한 달 몇 천 원으로 해결돼요.',
    scenario:
      '아이·자전거·반려견으로 남에게 상해를 입히면 치료비·위자료·합의금이 수천만 원까지 나옵니다. 배상책임 보장이 없으면 전액을 본인이 부담하고, 소송까지 가면 비용은 더 커집니다.',
    action: '일상생활배상책임(가족 포함) 1억 원 이상을 저렴하게 먼저 붙이는 방향.'
  },
  {
    key: 'driver',
    label: '운전자',
    pattern: /운전자|교통사고 처리|형사합의/,
    headline: '자동차보험은 나를 지켜 주지 않는다',
    strong:
      '자동차보험은 고객님을 지켜 주지 않습니다. 운전자보험 없이 교통사고가 나면 벌금·합의금·변호사비는 본인 몫입니다.',
    soft:
      '운전 자주 하시잖아요. 교통사고 때 내 몫으로 나가는 돈만 미리 준비해 두시면 부담이 확 줄어요.',
    scenario:
      '교통사고로 남을 다치게 하면 자동차보험 한도를 넘는 합의금과 형사합의금·벌금·변호사비가 본인 몫으로 남습니다. 운전자보험이 없으면 수천만 원을 한꺼번에 물게 됩니다.',
    action: '교통사고 처리지원금·변호사선임비·벌금·형사합의금을 담은 운전자보험을 월 1~3만 원대로 세팅하는 방향.'
  },
  {
    key: 'fracture',
    label: '골절·화상',
    pattern: /골절|화상|깁스/,
    headline: '골절·화상, 회복까지 몇 달이 걸린다',
    strong:
      '골절은 나이가 들수록 회복이 느리고 깁스·수술·재활까지 길게 이어집니다. 골절·화상 보장이 없으면 그 기간 통원비를 다 본인이 냅니다.',
    soft:
      '겨울철 빙판길이나 계단에서 넘어질까 걱정되시죠. 골절·화상 담보는 저렴하게 얹어 두기에 좋아요.',
    scenario:
      '계단이나 빙판에서 넘어져 골절·화상을 입으면 깁스·수술·도수치료로 수백만 원이 들고, 3~4개월 일을 쉬게 됩니다. 보장이 없으면 그 기간의 치료비와 소득 공백을 고스란히 떠안습니다.',
    action: '골절·화상 진단비와 깁스·수술비를 저렴하게 묶어 얹는 방향.'
  },
  {
    key: 'dental',
    label: '치아',
    pattern: /치아|임플란트|보철/,
    headline: '치료는 되는데 실손은 안 된다',
    strong:
      '치아는 실손도 받아 주지 않습니다. 임플란트 하나에 수백만 원, 치아 보장이 없으면 전액 현금입니다.',
    soft:
      '치료받으실 일 있으실 때 부담되셨을 것 같아요. 치아 담보는 금액 대비 챙기기 쉬워요.',
    scenario:
      '임플란트·브릿지·충치 치료는 보험 적용이 안 되는 비급여가 많아 한 번에 수백만 원이 나갑니다. 치아보장이 없으면 치료를 미루다 더 크게 나빠지게 됩니다.',
    action: '치아 임플란트·크라운·보철치료 담보를 1개당 100만~200만 원 수준으로 얹는 방향.'
  },
  {
    key: 'income',
    label: '소득보장',
    pattern: /소득|휴직|일실|상해후유/,
    headline: '병원비보다 무서운 건 끊긴 월급이다',
    strong:
      '병원비보다 더 큰 위험은 월급이 끊기는 것입니다. 소득보장이 없으면 회복하는 동안 생활비를 빚으로 메워야 합니다.',
    soft:
      '일 못 하는 기간이 길어지면 제일 무섭죠. 그 기간만 버텨 줄 소득보장을 같이 준비해 두시면 좋을 것 같아요.',
    scenario:
      '중병이나 상해로 3~6개월 입원·통원 치료를 받으면 월급이 멈춥니다. 소득보장이 없으면 그동안의 생활비·대출·교육비를 예금에서 꺼내 쓰거나 빚이 늘어납니다.',
    action: '질병·상해 입원 시 일당을 소득 수준에 맞춰 월 100만~200만 원 이상으로 보완하는 방향.'
  },
  {
    key: 'annuity',
    label: '연금',
    pattern: /연금|노후/,
    headline: '은퇴 후 20년, 다시 일해야 하나',
    strong:
      '살아 있는 동안 드는 돈은 병원비만이 아닙니다. 연금이 없으면 은퇴 후 20년을 다시 일해야 합니다.',
    soft:
      '노후 생활비 걱정 한 번쯤 해 보셨을 것 같아요. 지금 여유가 되는 만큼 조금씩 준비해 두시면 좋아요.',
    scenario:
      '은퇴 후 국민연금만으로는 생활비가 턱없이 부족합니다. 준비된 연금이 없으면 60대 이후에도 계속 일해야 하고, 건강이 나빠지면 곧바로 생계 위기로 이어집니다.',
    action: '월 10만~30만 원 수준에서 시작하는 연금저축·연금보험으로 노후 현금흐름을 만드는 방향.'
  },
  {
    key: 'savings',
    label: '저축',
    pattern: /저축|목돈/,
    headline: '목돈이 없으면 급할 때 무조건 대출',
    strong:
      '목돈이 없으면 급한 일이 생길 때 무조건 대출입니다. 저축·목돈 보장이 비어 있으면 지금 번 돈도 남지 않습니다.',
    soft:
      '매달 조금씩 모아 두면 나중에 큰 힘이 되더라고요. 부담 없는 금액으로 시작해 보실까요?',
    scenario:
      '갑자기 목돈이 필요할 때 저축이나 해지할 수 있는 보험이 없으면 고금리 대출로 돌려 막게 됩니다. 빚의 이자가 다시 생활비를 압박하는 악순환이 반복됩니다.',
    action: '월 부담이 적은 저축성 보험이나 목돈 마련 상품으로 비상자금을 먼저 만드는 방향.'
  },
  {
    key: 'diagnosis',
    label: '진단비',
    pattern: /진단비/,
    headline: '진단비가 비면, 병원 문턱에서 멈춘다',
    strong:
      '진단비는 치료를 시작할 수 있는 돈입니다. 진단비가 부족하면 검사와 치료를 미루게 되고, 미룰수록 병은 커집니다.',
    soft:
      '혹시 큰 병 진단을 받게 되면 얼마나 준비되셨는지 한 번쯤 점검해 보시면 좋겠어요. 부족한 만큼만 가볍게 채워 드릴게요.',
    scenario:
      '큰 병으로 진단을 받으면 치료비·수술비·재활비가 한꺼번에 몰립니다. 진단비가 없으면 치료를 시작하기도 전에 비용 걱정부터 하게 되고, 치료 시기를 놓치면 회복 기간과 비용이 모두 커집니다.',
    action: '가장 위험한 암·뇌·심장부터 진단비를 5천만 원 이상으로 맞추고, 나머지 질환은 우선순위대로 채우는 방향.'
  },
  {
    key: 'generic',
    label: '보장 공백',
    pattern: /$^/,
    headline: '지금 비어 있는 보장, 사고는 준비 안 된 순간에 온다',
    strong:
      '지금 이 보장이 비어 있습니다. 남들은 다 준비해 두는데 우리 고객님만 비워 두면, 사고는 꼭 준비 안 된 순간에 옵니다.',
    soft:
      '이 부분은 조금만 더 채워 두시면 마음이 놓일 것 같아요. 지금 가입하신 것만으로도 잘하고 계시고요, 빠진 것만 살짝 더해 드릴게요.',
    scenario:
      '이 보장이 빠진 채 병원비·치료비가 나오는 순간, 이 부분은 전액 자기 돈으로 메워야 합니다. 회복이 길어지면 치료비와 함께 소득까지 끊겨 가족의 생활까지 흔들립니다.',
    action: '필요한 금액과 기간을 먼저 정하고, 가장 저렴한 회사로 우선순위대로 채우는 방향.'
  }
]

const GENERIC_TEMPLATE = FIRST_CONSULT_TEMPLATES[FIRST_CONSULT_TEMPLATES.length - 1]

/** 공백 제목·이유·제안 텍스트에서 가장 먼저 맞는 카테고리 템플릿을 고른다. */
export function matchConsultTemplate(text: string): ConsultTemplate {
  const s = String(text ?? '')
  for (const t of FIRST_CONSULT_TEMPLATES) if (t.pattern.test(s)) return t
  return GENERIC_TEMPLATE
}

/** 템플릿 문장에 공백 제목·제안을 자연스럽게 녹인다(제목이 있으면 한 줄 명시). */
export function fillTemplate(
  tpl: ConsultTemplate,
  ctx?: { title?: string; suggestion?: string }
): ConsultScripts {
  const title = (ctx?.title ?? '').trim()
  const suggestion = (ctx?.suggestion ?? '').trim()
  if (tpl.key !== 'generic') {
    return {
      headline: tpl.headline,
      strong: tpl.strong,
      soft: tpl.soft,
      scenario: title ? `${title} — ${tpl.scenario}` : tpl.scenario,
      action: suggestion || tpl.action
    }
  }
  const name = title || '이 보장'
  return {
    headline: tpl.headline,
    strong: `${name} — 지금 이 부분이 비어 있습니다. 남들은 다 준비해 두는데 우리 고객님만 비워 두면, 사고는 꼭 준비 안 된 순간에 옵니다.`,
    soft: `${name} 부분은 조금만 더 채워 두시면 마음이 놓일 것 같아요. 지금 가입하신 것만으로도 잘하고 계시고요, 빠진 것만 살짝 더해 드릴게요.`,
    scenario: `${name} 보장이 빠져 있습니다. 실제로 병원비·치료비가 나오는 순간 이 부분은 전액 자기 돈으로 메워야 하고, 회복이 길어지면 소득까지 함께 끊깁니다.`,
    action: suggestion || tpl.action
  }
}

const SEV_RANK: Record<GapSeverity, number> = { high: 0, medium: 1, low: 2 }

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** 폭넓은 카테고리 이름(진단비·입원 등)이 이미 공백 목록에서 다뤄졌는지 판단하는 말들. */
const CATEGORY_COVER_HINT: Record<string, RegExp> = {
  사망: /사망|종신|정기/,
  진단비: /진단비|암|뇌|심장|심근|협심/,
  입원: /입원|간병|간호/,
  수술: /수술/,
  실손: /실손|실비/,
  후유장해: /후유장해|장해/,
  배상책임: /배상/,
  소득보장: /소득|휴직|일실/,
  연금: /연금/,
  저축: /저축|목돈/
}

function aiScriptsOf(gap: CoverageGap): Partial<ConsultScripts> | null {
  const raw = gap.scripts as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object') return null
  const out: Partial<ConsultScripts> = {}
  for (const k of ['headline', 'strong', 'soft', 'scenario', 'action'] as const) {
    const v = clean(raw[k])
    if (v) out[k] = v
  }
  return Object.keys(out).length > 0 ? out : null
}

/**
 * 분석 결과(공백 + 카테고리) → 공백 담보별 3종 카드.
 *
 * - 공백(gaps)마다 카드 하나. 카테고리 템플릿으로 문장을 만들고, AI 가 scripts 를
 *   주면 필드별로 그 문장을 우선 사용한다(없는 필드만 템플릿으로 채움).
 * - 공백에 아직 안 잡힌 '부족/미가입' 카테고리도 카드로 추가한다(구버전 응답 대비).
 * - 심각도 높은 순으로 정렬.
 */
export function buildFirstConsultCards(
  input: Pick<{ gaps?: CoverageGap[]; categories?: CoverageCategory[] }, 'gaps' | 'categories'>
): FirstConsultCard[] {
  const gaps = Array.isArray(input.gaps) ? input.gaps : []
  const categories = Array.isArray(input.categories) ? input.categories : []
  const cards: FirstConsultCard[] = []

  const coveredKeys = new Set<string>()
  const gapTexts: string[] = []

  gaps.forEach((g, i) => {
    if (!g || !clean(g.title)) return
    const text = [g.title, g.why, g.suggestion].map((v) => String(v ?? '')).join(' ')
    gapTexts.push(text)
    const tpl = matchConsultTemplate(text)
    const base = fillTemplate(tpl, { title: g.title, suggestion: g.suggestion })
    const ai = aiScriptsOf(g)
    const merged: ConsultScripts = {
      headline: ai?.headline ?? base.headline,
      strong: ai?.strong ?? base.strong,
      soft: ai?.soft ?? base.soft,
      scenario: ai?.scenario ?? base.scenario,
      action: ai?.action ?? base.action
    }
    if (tpl.key !== 'generic') coveredKeys.add(tpl.key)
    cards.push({
      id: `gap-${i}`,
      title: clean(g.title),
      severity: SEV_RANK[g.severity] !== undefined ? g.severity : 'medium',
      categoryKey: tpl.key,
      categoryLabel: tpl.label,
      source: ai ? 'ai' : 'template',
      why: clean(g.why),
      suggestion: clean(g.suggestion),
      ...merged
    })
  })

  categories.forEach((c, i) => {
    if (!c || c.adequacy === 'sufficient' || c.adequacy === 'partial') return
    const name = clean(c.category)
    if (!name) return
    const tpl = matchConsultTemplate(name)
    if (tpl.key !== 'generic' && coveredKeys.has(tpl.key)) return
    // '진단비'처럼 넓은 카테고리는 공백 설명에 이미 언급됐으면 따로 만들지 않는다.
    const hint = CATEGORY_COVER_HINT[name]
    if (hint && gapTexts.some((t) => hint.test(t))) return
    const title = c.adequacy === 'none' ? `${name} 미가입` : `${name} 부족`
    const base = fillTemplate(tpl, { title })
    cards.push({
      id: `cat-${i}`,
      title,
      severity: c.adequacy === 'none' ? 'high' : 'medium',
      categoryKey: tpl.key,
      categoryLabel: tpl.label,
      source: 'template',
      why: clean(c.note),
      suggestion: '',
      ...base
    })
  })

  // 심각도 높은 순(같은 심각도는 원래 순서 유지 — 안정 정렬).
  return cards
    .map((c, i) => ({ c, i }))
    .sort((a, b) => SEV_RANK[a.c.severity] - SEV_RANK[b.c.severity] || a.i - b.i)
    .map((x) => x.c)
}

/** 화면에 '고객에게 보여 줄 경고 카드'를 만들 때 쓰는 한 줄 경고 문구. */
export function riskSummary(card: FirstConsultCard): string {
  return `${card.title} — ${card.scenario}`
}
