import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 고객용 공개 정적 페이지 — vite 웹 빌드의 public 폴더(src/renderer)에 두면 dist/check.html 로 그대로 복사된다.
const file = resolve('src/renderer/public/check.html')
const html = readFileSync(file, 'utf8')

test('1분 무료 점검 페이지 — 명함 v10의 12문항이 번호·문구 그대로 들어 있다', () => {
  const questions = [
    ['①', '암 진단비, 얼마 나오시는지 아시나요?'],
    ['②', '5대골절 vs 골절진단비, 뭐가 더 좋나요?'],
    ['③', '숨은 보험금 찾기, 해 보셨나요?'],
    ['④', '월 20만원×20년 = 4,800만원, 아시나요?'],
    ['⑤', '기장비·조정료, 얼마나 내고 계신가요?'],
    ['⑥', '이월액 체크, 해 보셨나요?'],
    ['⑦', '경정청구 체크, 하셨나요?'],
    ['⑧', '경조사 혜택, 얼마나 받으시나요?'],
    ['⑨', '네이버·당근·인스타, 어디 하셨나요?'],
    ['⑩', '매달 광고비, 얼마나 지출하시나요?'],
    ['⑪', '매출 대비 효과, 보고 계신가요?'],
    ['⑫', 'AI시대 광고, AI 노출 시켜 놓으셨나요?']
  ]
  for (const [num, text] of questions) {
    assert.ok(html.includes(`num: '${num}'`), `번호 누락: ${num}`)
    assert.ok(html.includes(`text: '${text}'`), `문항 누락: ${text}`)
  }
  assert.equal((html.match(/\bwhy:/g) || []).length, 12, '12문항 모두 미니 포트폴리오 문구가 있어야 한다')
  assert.equal((html.match(/\bhelp:/g) || []).length, 12)
})

test('금액·내용 입력칸은 5개 항목(①·⑤·⑧·⑨·⑩)에만 있다', () => {
  const placeholders = ['예: 5,000만원', '예: 월 15만원 / 조정료 50만원', '예: 금액/내용 입력', '예: 네이버, 인스타', '예: 월 100만원']
  for (const p of placeholders) assert.ok(html.includes(`placeholder: '${p}'`), `입력 예시 누락: ${p}`)
  assert.equal((html.match(/\binput: \{/g) || []).length, 5, '입력칸은 5개 항목만')
})

test('상단 문구·마무리 문구·신청 액션', () => {
  assert.ok(html.includes('같은 보장, 같은 매출인데'))
  assert.ok(html.includes('남들보다 매달 더 내고 있다면'))
  assert.ok(html.includes('그건 그냥 손해입니다.'))
  assert.ok(html.includes('지금 새고 있는 돈,'))
  assert.ok(html.includes('지금이 더 낫다면, 그대로 두시면 됩니다.'))
  assert.ok(html.includes('이 결과로 무료 점검 신청 (문자)'))
  assert.ok(html.includes('내용 복사하기'))
  assert.ok(html.includes('바로 전화하기'))
  assert.ok(html.includes('개인정보 수집 없음'))
  assert.ok(html.includes("sms:' + PHONE"), '문자 링크는 sms:01099458675 로 만든다')
  assert.ok(html.includes("var PHONE = '01099458675'"))
  assert.ok(html.includes('href="tel:01099458675"'))
  assert.ok(html.includes('encodeURIComponent(smsBody)'))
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
