/**
 * AI 전화 상담 일정 잡기 — 대화 규칙 (2026-12-21 대표 지시).
 *
 * 1차 DB 고객이 접수해 놓고 "안 한다"고 할 때 상담 약속을 다시 잡는 통화.
 * 지금은 '연습 통화'(직원이 고객 역할로 글자를 입력)용이고, 나중에 실제 전화(음성)를
 * 붙여도 같은 규칙을 쓴다.
 *
 * 지켜야 할 선 (대표 승인):
 *  - 첫마디에 AI 안내원임과 녹음 사실을 밝힌다.
 *  - 거절하면 딱 한 번만 다시 권한다(이유에 맞는 답 + 부담 없는 대안). 두 번째 거절이면 정중히 끝낸다.
 *  - "전화하지 마세요" 같은 연락 거부는 첫 번째라도 바로 끝내고 다시 걸지 않는다.
 *  - 보험 상품·보험료 얘기는 하지 않는다 (상담 때 설계사가 안내).
 *  - 거짓말·과장·겁주기 금지 — 문구는 아래 고정 문장과 '거절 대응 RP' 목록에서만 나온다.
 *
 * 화면·서버와 분리한 순수 함수라 테스트로 동작을 고정한다.
 */

export type CallPhase = 'ask' | 'confirm' | 'done'
export type CallOutcome = 'booked' | 'refused' | 'do-not-call' | 'recall'

export interface CallWhen {
  /** YYYY-MM-DD */
  date?: string
  /** HH:MM */
  time?: string
  /** 시간 없이 '오전/오후'만 말했을 때 */
  part?: 'am' | 'pm'
}

export interface CallState {
  phase: CallPhase
  /** 다시 권한 횟수 (최대 1) */
  rebutted: number
  /** 못 알아들은 횟수 — 3번이면 다음에 다시 전화 */
  unclear: number
  when: CallWhen
  outcome?: CallOutcome
}

export interface CallContext {
  today: Date
  customerName: string
  fcName: string
  brandName: string
  /** '거절 대응 RP' 목록 — 거절 이유에 맞는 답을 여기서 찾는다 */
  objections?: { objection: string; answer: string }[]
}

export interface CallStep {
  state: CallState
  reply: string
}

const WD = ['일', '월', '화', '수', '목', '금', '토']

export function initialCall(): CallState {
  return { phase: 'ask', rebutted: 0, unclear: 0, when: {} }
}

/** 첫마디 — AI 안내원·녹음 고지 + 용건 + 날짜 질문 */
export function openingLine(ctx: CallContext): string {
  const who = ctx.customerName.trim() ? `${ctx.customerName.trim()} 고객님` : '고객님'
  const fc = ctx.fcName.trim() ? `${ctx.fcName.trim()} 설계사` : '담당 설계사'
  return `안녕하세요, ${who}. ${ctx.brandName} ${fc} 대신 연락드린 AI 안내원입니다. 이 통화는 녹음됩니다. 신청해 주신 보험 점검 상담 일정을 잡으려고 연락드렸어요. 이번 주나 다음 주 중 언제가 편하세요?`
}

const norm = (s: string): string => s.replace(/\s+/g, '').toLowerCase()

/** 연락 자체를 거부 — 첫 번째라도 바로 끝낸다 */
const DO_NOT_CALL = ['전화하지마', '연락하지마', '전화하지말', '연락하지말', '다시는', '번호지워', '개인정보삭제', '신고', '그만하세요', '그만해', '전화그만', '연락그만']
/** 상담 거절 */
const REFUSE = ['안할', '안해', '안 해', '안받', '필요없', '필요 없', '관심없', '관심 없', '싫어', '싫습', '됐어', '됐습', '안하겠', '취소', '안 할', '생각없', '생각 없', '괜찮습니다', '괜찮아요', '다음에요', '나중에할', '안 받', '못하겠', '안되겠', '아니요', '아뇨', '아니에요', '실수로', '잘못눌', '잘못 눌', '그냥눌', '그냥 눌', '보험많', '보험 많', '보험있', '보험 있', '충분해', '바빠서', '시간없', '시간 없', '부담']
const BUSY_NOW = ['운전중', '운전 중', '회의중', '회의 중', '지금바빠', '지금 바빠', '이따', '나중에전화', '나중에 전화', '다시전화', '다시 전화', '근무중', '근무 중', '일하는중', '일하는 중']
const PRODUCT = ['보험료', '얼마', '무슨상품', '무슨 상품', '어떤상품', '어떤 상품', '가입해야', '가입시키', '팔려', '영업이', '판매', '수수료', '추천해']
const YES = ['네', '예', '응', '좋아요', '좋습니다', '그래요', '그렇게', '맞아요', '맞습니다', '괜찮아요', '오케이', 'ok', '콜', '네네', '좋아']
const NO = ['아니', '아뇨', '안돼', '안 돼', '다른', '바꿔', '말고']

const hasAny = (text: string, words: string[]): boolean => {
  const t = norm(text)
  return words.some((w) => t.includes(norm(w)))
}

/** 날짜·시간 말 알아듣기 — "다음 주 목요일 오후 2시", "내일 3시 반", "12월 24일 오전 10시" */
export function parseWhen(text: string, today: Date): CallWhen {
  const t = text.replace(/\s+/g, ' ')
  const base = new Date(today)
  base.setHours(0, 0, 0, 0)
  const out: CallWhen = {}
  const ymd = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const add = (n: number): Date => {
    const d = new Date(base)
    d.setDate(d.getDate() + n)
    return d
  }

  // 날짜
  const md = t.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/)
  const dOnly = t.match(/(?:^|[^\d월])(\d{1,2})\s*일(?!\s*(?:에|이|날)?\s*(?:정도|쯤)?\s*(?:후|뒤))/)
  const wdMatch = t.match(/(월|화|수|목|금|토|일)\s*요일/)
  if (/모레/.test(t) && !/글피/.test(t)) out.date = ymd(add(2))
  else if (/글피/.test(t)) out.date = ymd(add(3))
  else if (/내일/.test(t)) out.date = ymd(add(1))
  else if (/오늘/.test(t)) out.date = ymd(add(0))
  else if (md) {
    const m = Number(md[1]) - 1
    const d = Number(md[2])
    let y = base.getFullYear()
    if (new Date(y, m, d) < base) y += 1
    out.date = ymd(new Date(y, m, d))
  } else if (wdMatch) {
    const target = WD.indexOf(wdMatch[1])
    const cur = base.getDay()
    let diff = (target - cur + 7) % 7
    const nextWeek = /다음\s*주|담주|다음주/.test(t)
    if (nextWeek) {
      // 다음 주 = 다음 월요일부터 시작하는 주
      const toNextMon = ((1 - cur + 7) % 7) || 7
      const offsetInWeek = (target + 6) % 7 // 월=0 … 일=6
      diff = toNextMon + offsetInWeek
    } else if (diff === 0) diff = 7
    out.date = ymd(add(diff))
  } else if (dOnly) {
    const d = Number(dOnly[1])
    if (d >= 1 && d <= 31) {
      let cand = new Date(base.getFullYear(), base.getMonth(), d)
      if (cand < base) cand = new Date(base.getFullYear(), base.getMonth() + 1, d)
      out.date = ymd(cand)
    }
  }

  // 시간
  const pm = /오후|저녁|밤|점심/.test(t)
  const am = /오전|아침/.test(t)
  const hm = t.match(/(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분|(반))?/)
  if (hm) {
    let h = Number(hm[1])
    const m = hm[2] ? Number(hm[2]) : hm[3] ? 30 : 0
    if (pm && h < 12) h += 12
    else if (!am && !pm && h >= 1 && h <= 7) h += 12 // "3시" = 오후 3시 (상담 시간대)
    if (h >= 0 && h <= 23 && m >= 0 && m < 60) out.time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  } else if (pm) out.part = 'pm'
  else if (am) out.part = 'am'

  return out
}

/** 화면·문장용 — "12/24(목) 오후 2시" */
export function whenLabel(w: CallWhen): string {
  const parts: string[] = []
  if (w.date) {
    const [y, m, d] = w.date.split('-').map(Number)
    const dt = new Date(y, m - 1, d)
    parts.push(`${m}/${d}(${WD[dt.getDay()]})`)
  }
  if (w.time) {
    const [h, mi] = w.time.split(':').map(Number)
    const ap = h < 12 ? '오전' : '오후'
    const hh = h % 12 === 0 ? 12 : h % 12
    parts.push(`${ap} ${hh}시${mi ? ` ${mi}분` : ''}`)
  } else if (w.part) parts.push(w.part === 'am' ? '오전' : '오후')
  return parts.join(' ')
}

/** 거절 이유에 맞는 '다시 권하기' 한 마디 (거절 대응 RP 목록 → 없으면 기본 문장) */
export function rebuttalFor(text: string, objections: { objection: string; answer: string }[] = []): string {
  const grams = (s: string): Set<string> => {
    const n = norm(s)
    const g = new Set<string>()
    for (let i = 0; i < n.length - 1; i += 1) g.add(n.slice(i, i + 2))
    return g
  }
  const mine = grams(text)
  let best: { answer: string; score: number } | null = null
  for (const o of objections) {
    if (!o.answer?.trim()) continue
    let score = 0
    for (const g of grams(o.objection)) if (mine.has(g)) score += 1
    if (score >= 3 && (!best || score > best.score)) best = { answer: o.answer.trim(), score }
  }
  if (best) return best.answer

  if (hasAny(text, ['실수로', '잘못눌', '잘못 눌', '그냥눌', '그냥 눌', '모르고'])) {
    return '네, 그러실 수 있어요. 가입을 권하는 자리가 아니라, 지금 갖고 계신 보험이 잘 되어 있는지 무료로 확인만 해 드리는 거예요. 10분이면 됩니다.'
  }
  if (hasAny(text, ['보험많', '보험 많', '보험있', '보험 있', '충분', '다 있'])) {
    return '네, 잘 준비해 두셨어요. 그래서 새로 드는 게 아니라 겹치거나 빈 곳이 없는지만 봐 드리려는 거예요. 10분이면 됩니다.'
  }
  if (hasAny(text, ['바빠', '시간없', '시간 없', '여유'])) {
    return '바쁘신데 연락드려 죄송해요. 그래서 10분 정도로 짧게, 편하신 날로 맞춰 드리려고요.'
  }
  if (hasAny(text, ['부담', '가입안', '가입 안', '영업', '권유'])) {
    return '가입을 권하지 않으니 부담 갖지 않으셔도 돼요. 지금 보험이 얼마나 나오는지 확인만 해 드립니다.'
  }
  return '네, 부담 드리려는 건 아니에요. 신청해 주신 무료 점검이라, 10분 정도만 시간 내 주시면 지금 보험이 잘 되어 있는지 확인해 드려요.'
}

const ASK_DAY = '편하신 날을 말씀해 주시겠어요? 예를 들어 "목요일 오후 2시"처럼요.'
const BOOKED_TAIL = '설계사가 하루 전에 다시 연락드릴게요. 감사합니다. 좋은 하루 보내세요.'

/**
 * 고객 한 마디 → 다음 상태 + AI 대답.
 * 끝난 통화(phase 'done')에는 같은 상태를 돌려준다.
 */
export function nextTurn(state: CallState, customerText: string, ctx: CallContext): CallStep {
  if (state.phase === 'done') return { state, reply: '' }
  const text = customerText.trim()
  const s: CallState = { ...state, when: { ...state.when } }
  const end = (outcome: CallOutcome, reply: string): CallStep => ({ state: { ...s, phase: 'done', outcome }, reply })

  if (!text) {
    s.unclear += 1
    if (s.unclear >= 3) return end('recall', '통화가 잘 안 되는 것 같아요. 나중에 다시 연락드리겠습니다. 감사합니다.')
    return { state: s, reply: `여보세요? ${ASK_DAY}` }
  }

  // ① 연락 거부 — 바로 끝
  if (hasAny(text, DO_NOT_CALL)) {
    return end('do-not-call', '알겠습니다. 불편을 드려 죄송합니다. 앞으로 연락드리지 않겠습니다. 좋은 하루 보내세요.')
  }

  // ② 지금 통화가 어려움 — 나중에 다시
  if (hasAny(text, BUSY_NOW) && !Object.keys(parseWhen(text, ctx.today)).length) {
    return end('recall', '네, 알겠습니다. 편하실 때 다시 연락드리겠습니다. 감사합니다.')
  }

  const when = parseWhen(text, ctx.today)
  const gotWhen = Boolean(when.date || when.time || when.part)

  // ③ 확인 단계: "네" → 예약
  if (s.phase === 'confirm' && !gotWhen) {
    if (hasAny(text, YES) && !hasAny(text, NO)) {
      return end('booked', `${whenLabel(s.when)}로 상담 예약했습니다. ${BOOKED_TAIL}`)
    }
    if (hasAny(text, NO)) {
      s.phase = 'ask'
      s.when = {}
      return { state: s, reply: `그럼 언제가 편하실까요? ${ASK_DAY}` }
    }
  }

  // ④ 날짜·시간을 말함
  if (gotWhen) {
    if (when.date) s.when.date = when.date
    if (when.time) {
      s.when.time = when.time
      delete s.when.part
    } else if (when.part && !s.when.time) s.when.part = when.part
    if (s.when.date && s.when.time) {
      s.phase = 'confirm'
      return { state: s, reply: `${whenLabel(s.when)}에 상담 잡아 드릴까요?` }
    }
    s.phase = 'ask'
    if (s.when.date) return { state: s, reply: `${whenLabel(s.when)} 좋습니다. 몇 시쯤 편하세요? 예를 들어 "오후 2시"처럼요.` }
    return { state: s, reply: `${whenLabel(s.when) || '그 시간'} 좋습니다. 무슨 요일이 편하세요?` }
  }

  // ⑤ 거절 — 딱 한 번만 다시 권하고, 두 번째면 끝
  if (hasAny(text, REFUSE)) {
    if (s.rebutted >= 1) {
      return end('refused', '네, 알겠습니다. 시간 내 주셔서 감사합니다. 앞으로 따로 연락드리지 않겠습니다. 좋은 하루 보내세요.')
    }
    s.rebutted = 1
    s.phase = 'ask'
    return { state: s, reply: `${rebuttalFor(text, ctx.objections)} 이번 주나 다음 주 중 편하신 날이 있을까요?` }
  }

  // ⑥ 상품·보험료 질문 — 답하지 않고 일정으로
  if (hasAny(text, PRODUCT)) {
    return { state: s, reply: `상품이나 보험료는 상담 때 설계사가 직접 정확하게 안내드려요. 저는 일정만 잡아 드리고 있어요. ${ASK_DAY}` }
  }

  // ⑦ 못 알아들음
  s.unclear += 1
  if (s.unclear >= 3) return end('recall', '제가 잘 못 알아들어 죄송해요. 설계사가 직접 다시 연락드리겠습니다. 감사합니다.')
  return { state: s, reply: `죄송해요, 제가 잘 못 알아들었어요. ${ASK_DAY}` }
}

export const OUTCOME_LABEL: Record<CallOutcome, string> = {
  booked: '예약 완료',
  refused: '거절',
  'do-not-call': '연락 거부',
  recall: '다시 전화'
}
