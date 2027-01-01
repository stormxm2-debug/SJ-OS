import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 고객용 공개 정적 페이지 — vite 웹 빌드의 public 폴더(src/renderer)에 두면 dist/check.html 로 그대로 복사된다.
const file = resolve('src/renderer/public/check.html')
const html = readFileSync(file, 'utf8')

test('1분 무료 점검 페이지 — 13문항이 번호·문구 그대로 들어 있다', () => {
  const questions = [
    ['①', '암 진단비, 얼마 나오시는지 아시나요?'],
    ['②', '5대골절 vs 골절진단비, 뭐가 더 좋나요?'],
    ['③', '숨은 보험금 찾기, 해 보셨나요?'],
    ['④', '월 20만원×20년 = 4,800만원, 아시나요?'],
    ['⑤', '상해후유장해, 80% 이상 vs 3% 이상 어느 쪽인가요?'],
    ['⑥', '기장비·조정료, 얼마나 내고 계신가요?'],
    ['⑦', '이월액 체크, 해 보셨나요?'],
    ['⑧', '경정청구 체크, 하셨나요?'],
    ['⑨', '경조사 혜택, 얼마나 받으시나요?'],
    ['⑩', '네이버·당근·인스타, 어디 하셨나요?'],
    ['⑪', '매달 광고비, 얼마나 지출하시나요?'],
    ['⑫', '매출 대비 효과, 보고 계신가요?'],
    ['⑬', 'AI시대 광고, AI 노출 시켜 놓으셨나요?']
  ]
  for (const [num, text] of questions) {
    assert.ok(html.includes(`num: '${num}'`), `번호 누락: ${num}`)
    assert.ok(html.includes(`text: '${text}'`), `문항 누락: ${text}`)
  }
  assert.equal(questions.length, 13)
  // 13문항 중 ②·⑤는 선택지별(3개) 카드 → trap/example/check 는 11 + 3 + 3 = 17개
  assert.equal((html.match(/\btrap:/g) || []).length, 17, '모든 문항·선택지에 현실 함정이 있어야 한다')
  assert.equal((html.match(/\bexample:/g) || []).length, 17, '모든 문항·선택지에 비교·예시가 있어야 한다')
  assert.equal((html.match(/\bcheck:/g) || []).length, 17, '모든 문항·선택지에 SJ INVEST 무료 점검이 있어야 한다')
  assert.equal((html.match(/why:/g) || []).length, 0, '기존 뻔한 1줄 일반론은 제거한다')
  assert.equal((html.match(/help:/g) || []).length, 0, '기존 뻔한 1줄 일반론은 제거한다')
  for (const tag of ['현실 함정', '비교 · 예시', 'SJ INVEST 무료 점검']) {
    assert.ok(html.includes(`>${tag}<`), `3단 라벨 누락: ${tag}`)
  }
})

test('② 5대골절 vs 골절진단비 — 양자택일(+모름) 3버튼과 선택지별 카드', () => {
  for (const label of ['5대골절', '골절진단비', '모름']) {
    assert.ok(html.includes(`label: '${label}'`), `버튼 라벨 누락: ${label}`)
  }
  assert.ok(html.includes("head: '확인: 지급 부위가 정해져 있습니다'"), '5대골절 안내 카드')
  assert.ok(html.includes('손목·발목·갈비뼈·손가락'), '5대골절 제외 부위 안내')
  assert.ok(html.includes('상품마다 달라 약관을 확인해야 합니다'), '상품마다 다르다는 안내')
  assert.ok(html.includes('치아파절 포함 여부까지 확인해 보세요'), '골절진단비 포인트')
  assert.ok(html.includes("cols: ['5대골절', '골절진단비']"), '모름 선택 시 핵심 차이 비교표')
  assert.equal((html.match(/key: 'major'/g) || []).length, 1)
  assert.equal((html.match(/key: 'fracture'/g) || []).length, 1)
})

test('⑤ 상해후유장해 — 80% 이상 vs 3% 이상 3버튼과 선택지별 카드', () => {
  for (const label of ['80% 이상', '3% 이상']) {
    assert.ok(html.includes(`label: '${label}'`), `버튼 라벨 누락: ${label}`)
  }
  assert.ok(html.includes("head: '확인: 지급 기준이 높은 편입니다'"), '80% 이상 안내 카드')
  assert.ok(html.includes('두 팔·두 다리'), '80% 이상 중증 장애 예시')
  assert.ok(html.includes('가입금액·지급률(장해율 × 가입금액)과 질병후유장해 포함 여부까지 확인해 보세요'), '3% 이상 포인트')
  assert.ok(html.includes("cols: ['80% 이상', '3% 이상']"), '모름 선택 시 80% vs 3% 비교표')
  assert.equal((html.match(/key: 'p80'/g) || []).length, 1)
  assert.equal((html.match(/key: 'p3'/g) || []).length, 1)
  // 3% 이상 카드의 예시 — 반복 청구 가능 안내
  assert.ok(html.includes('다시 청구할 수 있습니다'))
})

test('진행률·요약·문자 링크가 13문항 기준으로 갱신되어 있다', () => {
  assert.ok(html.includes('0 / 13 확인'))
  assert.ok(html.includes('aria-valuemax="13"'))
  assert.ok(html.includes('id="summaryCount">0 / 13<'))
  assert.ok(html.includes('var TOTAL = QUESTIONS.length'))
  assert.equal(/12문항|12\s*확인|\/ 12/.test(html), false, '12문항 기준 문구가 남으면 안 된다')
  assert.ok(html.includes("lines.push(q.num + ' ' + q.short + ': ' + label + (value ? ' (' + value + ')' : ''));"), '문자 요약은 선택 라벨(5대골절 / 3% 이상 등)을 그대로 넣는다')
})

test('금액·내용 입력칸은 5개 항목(①·⑥·⑨·⑩·⑪)에만 있다', () => {
  const placeholders = ['예: 5,000만원', '예: 월 15만원 / 조정료 50만원', '예: 금액/내용 입력', '예: 네이버, 인스타', '예: 월 100만원']
  for (const p of placeholders) assert.ok(html.includes(`placeholder: '${p}'`), `입력 예시 누락: ${p}`)
  assert.equal((html.match(/\binput: \{/g) || []).length, 5, '입력칸은 5개 항목만')
  // 예 선택 시 입력칸이 열리는 동작 유지
  assert.ok(html.includes("var openInput = !!a && a.choice === 'yes';"))
})

test('상단 문구·마무리 문구·신청 액션', () => {
  assert.ok(html.includes('같은 보장, 같은 매출이라도'))
  assert.ok(html.includes('서로 다를 수 있습니다.'))
  assert.ok(html.includes('매달 나가는 돈,'))
  assert.ok(html.includes('지금이 더 낫다면, 그대로 두시면 됩니다.'))
  assert.ok(html.includes('이 결과로 무료 점검 신청 (문자)'))
  assert.ok(html.includes('내용 복사하기'))
  assert.ok(html.includes('바로 전화하기'))
  assert.ok(html.includes('개인정보 수집 없음'))
  assert.ok(html.includes("'sms:' + currentOwner.phoneDigits"), '문자 링크는 현재 담당자 번호로 만든다')
  assert.ok(html.includes("'tel:' + currentOwner.phoneDigits"), '전화 링크는 현재 담당자 번호로 만든다')
  assert.ok(html.includes('encodeURIComponent(smsBody)'))
})

test('근거를 댈 수 없는 단정·과장 표현을 쓰지 않는다', () => {
  for (const word of ['그냥 손해', '새고 있는', '한 푼도', '극히 어렵', '완벽합니다', '빈틈이 없', '끝납니다', '장식 특약', '무조건', '최저가', '업계 최고']) {
    assert.equal(html.includes(word), false, `센 표현이 남아 있다: ${word}`)
  }
})

test('보험 광고에 꼭 들어갈 안내와 심의 표시 자리가 바닥글에 있다', () => {
  const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'))
  assert.ok(footer.includes('상품설명서와 약관을 꼭 읽어 보시기 바랍니다'))
  assert.ok(footer.includes('기존 보험을 해지하고 새로 가입하면'))
  assert.ok(footer.includes('<!-- ad-review -->'))
  assert.ok(footer.includes('<!-- company-notice -->'))
})

test('외부 CDN·원격 요청 없음 — self-contained 정적 페이지', () => {
  assert.equal(/<script[^>]+\bsrc\s*=/.test(html), false, '외부 스크립트 없음')
  assert.equal(/<link[^>]+rel=["']?stylesheet/.test(html), false, '외부 스타일시트 없음')
  assert.equal(/@import\s+/.test(html), false, 'CSS @import 없음')
  assert.equal(/url\(\s*["']?https?:/i.test(html), false, '원격 폰트·이미지 없음')
  assert.equal(/<img[^>]+src=["']https?:/i.test(html), false)
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|new WebSocket/.test(html), false, '서버로 보내는 코드가 없다')
  assert.equal(/localStorage|sessionStorage|document\.cookie/.test(html), false, '입력값을 브라우저에 저장하지 않는다')
})

test('아이콘은 이모지가 아니라 페이지 안의 선 아이콘을 쓴다', () => {
  assert.equal(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F]/u.test(html), false, '이모지가 남으면 안 된다')
  const defined = new Set([...html.matchAll(/<symbol id="i-([a-z]+)"/g)].map((m) => m[1]))
  const used = [...html.matchAll(/href="#i-([a-z]+)"/g)].map((m) => m[1])
  // 자바스크립트로 그리는 아이콘: 선택지 카드의 tone(warn·good)과 복사 버튼(copy·check)
  for (const name of [...used, 'warn', 'good', 'copy', 'check']) assert.ok(defined.has(name), `정의되지 않은 아이콘: ${name}`)
})
